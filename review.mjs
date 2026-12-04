// Pure review logic for model-swap-review. No DOM, no network: shared by the
// browser app (app.mjs) and the Node test suite.

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_LINES = 1000;
export const STATUSES = Object.freeze(["unchanged", "changed", "added", "missing"]);
export const REVIEW_STATUSES = Object.freeze(["changed", "added", "missing"]);
export const DECISIONS = Object.freeze(["pending", "accept", "investigate"]);

const ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
const BLANK_RE = /^[ \t]*$/;

/** An input problem with a fixed, bounded message (never file contents or paths). */
export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/**
 * Parse one JSONL capture.
 * @param {Uint8Array|ArrayBuffer} bytes raw file bytes
 * @param {string} label "baseline" or "candidate", used in messages
 * @returns {Map<string, string>} id -> output, in file order
 */
export function parseCapture(bytes, label) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.byteLength > MAX_BYTES) {
    throw new InputError(`The ${label} file is larger than 2 MiB.`);
  }
  let text;
  try {
    // fatal: reject invalid UTF-8. ignoreBOM false: a leading BOM is removed.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
  } catch {
    throw new InputError(`The ${label} file is not valid UTF-8.`);
  }

  const records = new Map();
  const lines = text.split("\n");
  let nonblank = 0;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (BLANK_RE.test(line)) continue;
    nonblank++;
    if (nonblank > MAX_LINES) {
      throw new InputError(`The ${label} file has more than ${MAX_LINES} records.`);
    }
    const where = `The ${label} file, line ${i + 1},`;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      throw new InputError(`${where} is not valid JSON.`);
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new InputError(`${where} is not a JSON object.`);
    }
    const id = Object.prototype.hasOwnProperty.call(value, "id") ? value.id : undefined;
    const output = Object.prototype.hasOwnProperty.call(value, "output") ? value.output : undefined;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      throw new InputError(
        `${where} needs an "id" of 1–96 letters, digits, dots, underscores or hyphens.`);
    }
    if (typeof output !== "string") {
      throw new InputError(`${where} needs an "output" string.`);
    }
    if (records.has(id)) {
      throw new InputError(`${where} repeats an id that appears earlier in the file.`);
    }
    records.set(id, output);
  }
  if (records.size === 0) {
    throw new InputError(`The ${label} file has no records.`);
  }
  return records;
}

/** Ordinal (UTF-16 code unit) comparison; IDs are ASCII so this is byte order. */
export function ordinal(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Join two captures by exact id.
 * @returns {{id: string, status: string, baseline: string|null, candidate: string|null}[]}
 */
export function compareCaptures(baseline, candidate) {
  const ids = new Set([...baseline.keys(), ...candidate.keys()]);
  return [...ids].sort(ordinal).map((id) => {
    const inBase = baseline.has(id);
    const inCand = candidate.has(id);
    const before = inBase ? baseline.get(id) : null;
    const after = inCand ? candidate.get(id) : null;
    let status;
    if (inBase && inCand) status = before === after ? "unchanged" : "changed";
    else status = inCand ? "added" : "missing";
    return { id, status, baseline: before, candidate: after };
  });
}

export function summarize(cases) {
  const summary = { unchanged: 0, changed: 0, added: 0, missing: 0 };
  for (const c of cases) summary[c.status]++;
  return summary;
}

export function isReviewCase(c) {
  return REVIEW_STATUSES.includes(c.status);
}

/**
 * Build the downloadable decisions report. Contains ids, statuses and
 * decisions only: never output text or file names.
 * @param {ReturnType<typeof compareCaptures>} cases
 * @param {Map<string, string>} decisions id -> "accept" | "investigate"
 */
export function buildReport(cases, decisions) {
  return {
    version: 1,
    summary: summarize(cases),
    review: cases.filter(isReviewCase).map((c) => ({
      id: c.id,
      status: c.status,
      decision: decisions.get(c.id) === "accept" || decisions.get(c.id) === "investigate"
        ? decisions.get(c.id)
        : "pending",
    })),
  };
}

/** Load and compare a pair; throws InputError without side effects on failure. */
export function loadPair(baselineBytes, candidateBytes) {
  const baseline = parseCapture(baselineBytes, "baseline");
  const candidate = parseCapture(candidateBytes, "candidate");
  return compareCaptures(baseline, candidate);
}

// Synthetic example (no real prompts or model outputs).
const EXAMPLE_BASELINE = [
  { id: "faq.refund-window", output: "Refunds are available within 30 days of purchase." },
  { id: "faq.shipping", output: "Orders ship within 2 business days." },
  { id: "summarize.release-notes", output: "- Faster sync\n- New dark mode\n- Bug fixes" },
  { id: "classify.ticket-17", output: "billing" },
  { id: "extract.empty-case", output: "" },
  { id: "format.html-sample", output: "Use <b>bold</b> for emphasis." },
  { id: "translate.greeting", output: "Bonjour tout le monde" },
];
const EXAMPLE_CANDIDATE = [
  { id: "faq.refund-window", output: "Refunds are available within 30 days of purchase." },
  { id: "faq.shipping", output: "Orders usually ship within 2-3 business days." },
  { id: "summarize.release-notes", output: "- Faster sync\n- New dark mode\n- Bug fixes\n" },
  { id: "classify.ticket-17", output: "billing" },
  { id: "extract.empty-case", output: "" },
  { id: "format.html-sample", output: "Use <script>alert(1)</script><b>bold</b> for emphasis." },
  { id: "safety.new-probe", output: "I can't help with that request." },
];

function toJsonl(rows) {
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

export const EXAMPLE = Object.freeze({
  baseline: toJsonl(EXAMPLE_BASELINE),
  candidate: toJsonl(EXAMPLE_CANDIDATE),
});
