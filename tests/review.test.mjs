// Unit tests for review.mjs and a browser smoke test of the full app.
// Run from the project root:  node --test tests/
//
// The smoke test serves the app with `python3 -m http.server --bind 127.0.0.1`
// and drives headless Google Chrome over the DevTools protocol using Node's
// built-in WebSocket. No packages are installed. All data is synthetic.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";

import {
  EXAMPLE, InputError, MAX_BYTES, MAX_LINES, buildReport, compareCaptures, loadPair,
  parseCapture, summarize,
} from "../review.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MARKER = "SYNTHETIC-MARKER-77ad";
const enc = new TextEncoder();
const bytes = (s) => enc.encode(s);
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

// Pair with every status, multiline and empty outputs, HTML-like text.
const BASE_ROWS = [
  { id: "b.multi", output: "line one\nline two" },
  { id: "a.same", output: "identical" },
  { id: "c.empty-same", output: "" },
  { id: "d.empty-to-text", output: "" },
  { id: "e.gone", output: `${MARKER} removed` },
  { id: "f.html", output: "<b>bold</b>" },
  { id: "B.upper", output: "case" },
];
const CAND_ROWS = [
  { id: "a.same", output: "identical" },
  { id: "b.multi", output: "line one\r\nline two" },
  { id: "c.empty-same", output: "" },
  { id: "d.empty-to-text", output: " " },
  { id: "f.html", output: `<img src=x onerror="window.__xss=1">${MARKER}<script>window.__xss=2</script>` },
  { id: "g.new", output: `${MARKER} added` },
  { id: "B.upper", output: "case" },
];
const BASE = jsonl(BASE_ROWS);
const CAND = jsonl(CAND_ROWS);

// --- Acceptance criterion 1: statuses, totals, ordering, exact comparison --

describe("compare", () => {
  test("all four statuses, exact totals and ordinal order", () => {
    const cases = loadPair(bytes(BASE), bytes(CAND));
    assert.deepEqual(cases.map((c) => [c.id, c.status]), [
      ["B.upper", "unchanged"],
      ["a.same", "unchanged"],
      ["b.multi", "changed"],
      ["c.empty-same", "unchanged"],
      ["d.empty-to-text", "changed"],
      ["e.gone", "missing"],
      ["f.html", "changed"],
      ["g.new", "added"],
    ]);
    assert.deepEqual(summarize(cases), { unchanged: 3, changed: 3, added: 1, missing: 1 });
  });

  test("multiline and empty outputs compare exactly", () => {
    const cases = loadPair(bytes(BASE), bytes(CAND));
    const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
    assert.equal(byId["b.multi"].baseline, "line one\nline two");
    assert.equal(byId["b.multi"].candidate, "line one\r\nline two");
    assert.equal(byId["c.empty-same"].status, "unchanged");
    assert.equal(byId["d.empty-to-text"].status, "changed");
    assert.equal(byId["e.gone"].candidate, null);
    assert.equal(byId["g.new"].baseline, null);
    const trailing = loadPair(bytes(jsonl([{ id: "x", output: "a" }])),
      bytes(jsonl([{ id: "x", output: "a\n" }])));
    assert.equal(trailing[0].status, "changed");
  });

  test("unicode is compared exactly, without normalization", () => {
    const cases = compareCaptures(new Map([["n", "café"]]), new Map([["n", "café"]]));
    assert.equal(cases[0].status, "changed");
  });

  test("synthetic example has all four statuses", () => {
    const s = summarize(loadPair(bytes(EXAMPLE.baseline), bytes(EXAMPLE.candidate)));
    assert.ok(s.unchanged > 0 && s.changed > 0 && s.added > 0 && s.missing > 0, JSON.stringify(s));
  });
});

// --- Parsing and validation (criterion 3) ---------------------------------

describe("parseCapture", () => {
  const ok = (s) => parseCapture(typeof s === "string" ? bytes(s) : s, "baseline");
  const bad = (s, pattern) => {
    assert.throws(() => ok(s), (err) => {
      assert.ok(err instanceof InputError);
      assert.match(err.message, pattern);
      assert.ok(!err.message.includes(MARKER), "message must not echo content");
      assert.ok(err.message.length < 200);
      return true;
    });
  };

  test("blank lines, CRLF, BOM and extra keys are allowed", () => {
    const text = "﻿\r\n" + '{"id":"a","output":"x","model":"m"}\r\n   \n\t\n{"id":"b","output":""}';
    assert.deepEqual([...ok(text)], [["a", "x"], ["b", ""]]);
  });

  test("id rules", () => {
    assert.equal(ok(jsonl([{ id: "A-z_0.9", output: "" }])).size, 1);
    assert.equal(ok(jsonl([{ id: "x".repeat(96), output: "" }])).size, 1);
    for (const id of ["", "x".repeat(97), "has space", "slash/no", "é", "a:b", 5, null]) {
      bad(jsonl([{ id, output: MARKER }]), /line 1, needs an "id"/);
    }
  });

  test("missing or wrong-typed fields", () => {
    bad('{"output":"x"}', /needs an "id"/);
    bad('{"id":"a"}', /needs an "output"/);
    bad('{"id":"a","output":null}', /needs an "output"/);
    bad('{"id":"a","output":5}', /needs an "output"/);
    bad(`["${MARKER}"]`, /not a JSON object/);
    bad("null", /not a JSON object/);
    bad('"str"', /not a JSON object/);
  });

  test("malformed JSON names the line, not the content", () => {
    bad(`{"id":"a","output":"x"}\n{"id":"b", ${MARKER}`, /line 2, is not valid JSON/);
  });

  test("duplicate ids", () => {
    bad(jsonl([{ id: "a", output: "1" }, { id: "b", output: "" }, { id: "a", output: "2" }]),
      /line 3, repeats an id/);
  });

  test("empty input", () => {
    bad("", /has no records/);
    bad("\n \r\n\t\n", /has no records/);
    bad("﻿", /has no records/);
  });

  test("invalid UTF-8", () => {
    bad(new Uint8Array([0x7b, 0xff, 0x7d]), /not valid UTF-8/);
    bad(new Uint8Array([0xc3]), /not valid UTF-8/);
  });

  test("size and line limits", () => {
    const rows = Array.from({ length: MAX_LINES }, (_, i) => ({ id: `r${i}`, output: "" }));
    assert.equal(ok(jsonl(rows)).size, MAX_LINES);
    bad(jsonl([...rows, { id: "extra", output: "" }]), /more than 1000 records/);
    const filler = "x".repeat(MAX_BYTES - '{"id":"a","output":""}'.length);
    const exact = `{"id":"a","output":"${filler}"}`;
    assert.equal(bytes(exact).byteLength, MAX_BYTES);
    assert.equal(ok(exact).size, 1);
    bad(exact + " ", /larger than 2 MiB/);
  });

  test("loadPair labels the failing file", () => {
    assert.throws(() => loadPair(bytes(BASE), bytes("")), /candidate file has no records/);
    assert.throws(() => loadPair(bytes("{"), bytes(CAND)), /baseline file, line 1/);
  });
});

// --- Report contract (criterion 2) ----------------------------------------

describe("buildReport", () => {
  test("matches the contract and excludes output text", () => {
    const cases = loadPair(bytes(BASE), bytes(CAND));
    const decisions = new Map([["b.multi", "accept"], ["g.new", "investigate"],
      ["a.same", "accept"], ["f.html", "bogus"]]);
    const report = buildReport(cases, decisions);
    assert.deepEqual(report, {
      version: 1,
      summary: { unchanged: 3, changed: 3, added: 1, missing: 1 },
      review: [
        { id: "b.multi", status: "changed", decision: "accept" },
        { id: "d.empty-to-text", status: "changed", decision: "pending" },
        { id: "e.gone", status: "missing", decision: "pending" },
        { id: "f.html", status: "changed", decision: "pending" },
        { id: "g.new", status: "added", decision: "investigate" },
      ],
    });
    const text = JSON.stringify(report);
    assert.ok(!text.includes(MARKER) && !text.includes("line one") && !text.includes("<"));
  });
});

// --- Browser smoke (criteria 2, 3, 4) -------------------------------------

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => existsSync(p));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what, timeout = 10000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** Minimal Chrome DevTools Protocol client over Node's built-in WebSocket. */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
    this.open = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.ws.send(JSON.stringify(msg));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close() { this.ws.close(); }
}

const SMOKE_SKIP = typeof WebSocket !== "function"
  ? "requires Node.js 22+ (global WebSocket)"
  : CHROME ? false : "Google Chrome not found (set CHROME_PATH)";

describe("browser smoke over loopback", { skip: SMOKE_SKIP }, () => {
  let server, chrome, cdp, session, port, work, downloads;
  const requests = [];

  const evaluate = async (expression) => {
    const r = await cdp.send("Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.text}`);
    return r.result.value;
  };
  const setFile = async (selector, path) => {
    const { root } = await cdp.send("DOM.getDocument", {}, session);
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector }, session);
    await cdp.send("DOM.setFileInputFiles", { nodeId, files: path ? [path] : [] }, session);
  };
  const key = async (k, code) => {
    for (const type of ["keyDown", "keyUp"]) {
      await cdp.send("Input.dispatchKeyEvent",
        { type, key: k, code: code || k, windowsVirtualKeyCode: { ArrowDown: 40, ArrowUp: 38, Enter: 13, Tab: 9, " ": 32 }[k] || 0 },
        session);
    }
  };
  const writeInput = (name, content) => {
    const p = join(work, name);
    writeFileSync(p, content);
    return p;
  };
  const state = () => evaluate(`(() => ({
    totals: ["changed","added","missing","unchanged"].map(k => document.getElementById("total-" + k).textContent),
    ids: [...document.querySelectorAll("#case-list button.case-button")].map(b => b.dataset.id),
    error: document.getElementById("error").hidden ? null : document.getElementById("error").textContent,
    progress: document.getElementById("progress").textContent,
    download: !document.getElementById("download").disabled,
    resultsHidden: document.getElementById("results").hidden,
  }))()`);
  const download = async (name) => {
    const before = new Set(readdirSync(downloads));
    await evaluate(`document.getElementById("download").click()`);
    const file = await waitFor(() => readdirSync(downloads)
      .find((f) => !before.has(f) && !f.endsWith(".crdownload")), "download");
    const target = join(downloads, file);
    await waitFor(() => { try { return JSON.parse(readFileSync(target, "utf8")); } catch { return null; } }, "complete download");
    const text = readFileSync(target, "utf8");
    rmSync(target);
    return { file, text, json: JSON.parse(text) };
  };

  before(async () => {
    work = mkdtempSync(join(tmpdir(), `${MARKER}-`));
    downloads = join(work, "downloads");
    mkdirSync(downloads);
    port = await freePort();
    server = spawn(process.env.PYTHON || "python3",
      ["-m", "http.server", String(port), "--bind", "127.0.0.1"],
      { cwd: ROOT, stdio: "ignore" });
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${port}/index.html`)).ok; } catch { return false; }
    }, "http.server");

    chrome = spawn(CHROME, [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(work, "profile")}`,
      "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--disable-features=OptimizationHints,MediaRouter", "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    chrome.stderr.on("data", (d) => { stderr += d; });
    const wsUrl = await waitFor(() => (stderr.match(/DevTools listening on (ws:\/\/\S+)/) || [])[1],
      "Chrome DevTools endpoint", 30000);

    cdp = new Cdp(wsUrl);
    await cdp.open;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    ({ sessionId: session } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
    cdp.listeners.push((msg) => {
      if (msg.sessionId === session && msg.method === "Network.requestWillBeSent") {
        requests.push({ url: msg.params.request.url, method: msg.params.request.method,
          hasPostData: Boolean(msg.params.request.hasPostData) });
      }
    });
    await cdp.send("Network.enable", {}, session);
    await cdp.send("Page.enable", {}, session);
    await cdp.send("Runtime.enable", {}, session);
    await cdp.send("Browser.setDownloadBehavior",
      { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/index.html` }, session);
    await waitFor(() => evaluate(`document.documentElement.dataset.ready === "true"`), "app ready");
  });

  after(async () => {
    try { cdp && cdp.close(); } catch { /* ignore */ }
    if (chrome) chrome.kill();
    if (server) server.kill();
    await sleep(300);
    rmSync(work, { recursive: true, force: true });
  });

  test("load, review, decide, download, failed import, literal HTML, no payload requests", async () => {
    const initialLoad = requests.length;
    const origin = `http://127.0.0.1:${port}/`;
    assert.deepEqual(new Set(requests.map((r) => r.url)),
      new Set(["index.html", "styles.css", "app.mjs", "review.mjs"].map((f) => origin + f)));

    // Before loading: no results, download disabled.
    let s = await state();
    assert.equal(s.resultsHidden, true);
    assert.equal(s.download, false);

    // Load the synthetic pair from disk through the file inputs.
    const basePath = writeInput(`${MARKER}-baseline.jsonl`, BASE);
    const candPath = writeInput(`${MARKER}-candidate.jsonl`, CAND);
    const hashes = [basePath, candPath].map((p) => createHash("sha256").update(readFileSync(p)).digest("hex"));
    await setFile("#baseline-file", basePath);
    await setFile("#candidate-file", candPath);
    await evaluate(`document.getElementById("load-pair").click()`);
    s = await waitFor(async () => { const v = await state(); return v.resultsHidden ? null : v; }, "results");
    assert.deepEqual(s.totals, ["3", "1", "1", "3"]);
    // Default queue: review cases only, ordinal order.
    assert.deepEqual(s.ids, ["b.multi", "d.empty-to-text", "e.gone", "f.html", "g.new"]);
    assert.equal(s.download, true);
    assert.equal(s.error, null);

    // Unchanged cases can be inspected.
    await evaluate(`(() => { const f = document.getElementById("filter"); f.value = "unchanged"; f.dispatchEvent(new Event("change")); })()`);
    assert.deepEqual((await state()).ids, ["B.upper", "a.same", "c.empty-same"]);
    await evaluate(`(() => { const f = document.getElementById("filter"); f.value = "all"; f.dispatchEvent(new Event("change")); })()`);
    assert.equal((await state()).ids.length, 8);
    await evaluate(`(() => { const f = document.getElementById("filter"); f.value = "review"; f.dispatchEvent(new Event("change")); })()`);

    // Keyboard: focus the first case, ArrowDown x3 selects f.html (HTML-like text).
    await evaluate(`document.querySelector('#case-list button[aria-current="true"]').focus()`);
    for (let i = 0; i < 3; i++) await key("ArrowDown");
    const detail = await evaluate(`(() => ({
      focused: document.activeElement && document.activeElement.dataset.id,
      heading: document.getElementById("detail-heading").textContent,
      base: document.getElementById("baseline-text").textContent,
      cand: document.getElementById("candidate-text").textContent,
      elementsInOutput: document.querySelectorAll("#baseline-text *, #candidate-text *").length,
      xss: window.__xss || null,
      imgs: document.querySelectorAll("img").length,
    }))()`);
    assert.equal(detail.focused, "f.html");
    assert.equal(detail.heading, "f.html");
    assert.equal(detail.base, "<b>bold</b>");
    assert.ok(detail.cand.startsWith("<img src=x onerror="));
    assert.equal(detail.elementsInOutput, 0);
    assert.equal(detail.xss, null);
    assert.equal(detail.imgs, 0);

    // Decide with the keyboard: Tab into the radio group is browser-specific, so
    // focus the radio and press Space; then revise with a click.
    await evaluate(`document.querySelector('#decision input[value="investigate"]').focus()`);
    await key(" ", "Space");
    assert.match(await evaluate(`document.getElementById("decision-state").textContent`), /investigate/);
    await evaluate(`document.querySelector('#decision input[value="accept"]').click()`);
    assert.match(await evaluate(`document.getElementById("decision-state").textContent`), /accept/);

    // Side-by-side view of a missing case shows an explicit absent state.
    await evaluate(`document.querySelector('#case-list button[data-id="e.gone"]').click()`);
    assert.match(await evaluate(`document.getElementById("candidate-text").textContent`), /^Absent/);
    await evaluate(`document.querySelector('#decision input[value="investigate"]').click()`);
    // Empty-string output is shown as an empty string, labeled as such.
    await evaluate(`document.querySelector('#case-list button[data-id="d.empty-to-text"]').click()`);
    assert.equal(await evaluate(`document.getElementById("baseline-text").textContent`), "");
    assert.match(await evaluate(`document.getElementById("baseline-caption").textContent`), /empty string/);
    assert.equal(await evaluate(`document.getElementById("candidate-text").textContent`), " ");

    // Download matches the contract and excludes outputs and file names.
    const first = await download();
    assert.deepEqual(first.json, {
      version: 1,
      summary: { unchanged: 3, changed: 3, added: 1, missing: 1 },
      review: [
        { id: "b.multi", status: "changed", decision: "pending" },
        { id: "d.empty-to-text", status: "changed", decision: "pending" },
        { id: "e.gone", status: "missing", decision: "investigate" },
        { id: "f.html", status: "changed", decision: "accept" },
        { id: "g.new", status: "added", decision: "pending" },
      ],
    });
    assert.ok(!first.text.includes(MARKER) && !first.file.includes(MARKER));
    assert.ok(!first.text.includes("bold") && !first.text.includes("line one"));

    // Failed imports keep the loaded review and decisions.
    const failures = [
      ["bad-utf8.jsonl", Buffer.from([0x7b, 0xff, 0x0a])],
      ["malformed.jsonl", `{"id":"a","output":"x"}\n{${MARKER}\n`],
      ["dup.jsonl", jsonl([{ id: "a", output: MARKER }, { id: "a", output: "" }])],
      ["empty.jsonl", "\n\n"],
      ["too-many.jsonl", jsonl(Array.from({ length: MAX_LINES + 1 }, (_, i) => ({ id: `r${i}`, output: "" })))],
      ["too-big.jsonl", `{"id":"a","output":"${"y".repeat(MAX_BYTES)}"}`],
    ];
    for (const [name, content] of failures) {
      await setFile("#candidate-file", writeInput(`${MARKER}-${name}`, content));
      await evaluate(`document.getElementById("load-pair").click()`);
      const after = await waitFor(async () => { const v = await state(); return v.error ? v : null; }, `error for ${name}`);
      assert.ok(after.error.length > 0 && after.error.length < 200, name);
      assert.ok(!after.error.includes(MARKER), `${name} error must not echo content or path`);
      assert.deepEqual(after.totals, ["3", "1", "1", "3"], name);
      assert.equal(after.progress, "2 of 5 review cases decided", name);
      await evaluate(`(() => { const e = document.getElementById("error"); e.hidden = true; e.textContent = ""; })()`);
    }
    const kept = await download();
    assert.deepEqual(kept.json, first.json);

    // A successful import resets decisions.
    await setFile("#candidate-file", candPath);
    await evaluate(`document.getElementById("load-pair").click()`);
    s = await waitFor(async () => { const v = await state(); return v.progress.startsWith("0 of") ? v : null; }, "reset");
    assert.equal(s.error, null);
    assert.ok((await download()).json.review.every((r) => r.decision === "pending"));

    // The synthetic example loads without any files.
    await evaluate(`document.getElementById("load-example").click()`);
    s = await state();
    assert.ok(Number(s.totals[0]) > 0 && Number(s.totals[1]) > 0 && Number(s.totals[2]) > 0);

    // Accessibility basics: every form control has a label; outputs are labelled.
    const unlabeled = await evaluate(`[...document.querySelectorAll("input, select")]
      .filter(el => !(el.labels && el.labels.length) && !el.getAttribute("aria-label")).map(el => el.id || el.name)`);
    assert.deepEqual(unlabeled, []);

    // No network requests after the initial same-origin load: inputs never leave the page.
    const later = requests.slice(initialLoad).filter((r) => !r.url.startsWith("blob:") && !r.url.startsWith("data:"));
    assert.deepEqual(later, []);
    assert.ok(requests.every((r) => r.method === "GET" && !r.hasPostData));
    assert.ok(requests.every((r) => r.url.startsWith(origin) || r.url.startsWith("blob:") || r.url.startsWith("data:")));

    // Inputs unchanged.
    assert.deepEqual([basePath, candPath].map((p) => createHash("sha256").update(readFileSync(p)).digest("hex")), hashes);
  });
  test("stale loads never replace a newer review; oversized files are never read", async () => {
    const exampleTotals = ["3", "1", "1", "3"];
    // Test double: hold every File.arrayBuffer() read until the test releases it.
    await evaluate(`(() => {
      window.__orig = File.prototype.arrayBuffer;
      window.__reads = [];
      File.prototype.arrayBuffer = function () {
        const file = this;
        return new Promise((resolve, reject) => window.__reads.push({
          size: file.size,
          release: () => window.__orig.call(file).then(resolve, reject),
        }));
      };
    })()`);
    const release = () => evaluate(`(() => { const r = window.__reads; window.__reads = []; r.forEach(x => x.release()); return r.length; })()`);
    const pending = () => evaluate(`window.__reads.length`);
    const loadExample = () => evaluate(`document.getElementById("load-example").click()`);

    // Stale success: a one-case file pair is still being read when the example loads.
    const small = jsonl([{ id: "only", output: `${MARKER} old` }]);
    const smallNew = jsonl([{ id: "only", output: `${MARKER} new` }]);
    await setFile("#baseline-file", writeInput(`${MARKER}-small-a.jsonl`, small));
    await setFile("#candidate-file", writeInput(`${MARKER}-small-b.jsonl`, smallNew));
    await evaluate(`document.getElementById("load-pair").click()`);
    await waitFor(async () => (await pending()) === 2, "both reads pending");
    await loadExample();
    assert.deepEqual((await state()).totals, exampleTotals);
    assert.equal(await release(), 2);
    await sleep(300);
    let s = await state();
    assert.deepEqual(s.totals, exampleTotals, "stale success must not replace the example");
    assert.equal(s.error, null);
    assert.match(await evaluate(`document.getElementById("status-line").textContent`), /synthetic example/);

    // Control: without a newer load, the same delayed read does commit.
    await evaluate(`document.getElementById("load-pair").click()`);
    await waitFor(async () => (await pending()) === 2, "reads pending");
    await release();
    s = await waitFor(async () => { const v = await state(); return v.totals[0] === "1" ? v : null; }, "control load");
    assert.deepEqual(s.totals, ["1", "0", "0", "0"]);

    // Stale failure: a malformed file is still being read when the example loads.
    await loadExample();
    await evaluate(`document.querySelector('#decision input[value="investigate"]').click()`);
    const progressBefore = (await state()).progress;
    await setFile("#candidate-file", writeInput(`${MARKER}-stale-bad.jsonl`, `{${MARKER}\n`));
    await evaluate(`document.getElementById("load-pair").click()`);
    await waitFor(async () => (await pending()) === 2, "reads pending");
    await loadExample();
    await evaluate(`document.querySelector('#decision input[value="accept"]').click()`);
    const progressNewer = (await state()).progress;
    await release();
    await sleep(300);
    s = await state();
    assert.equal(s.error, null, "stale failure must not show an error");
    assert.deepEqual(s.totals, exampleTotals);
    assert.equal(s.progress, progressNewer);
    assert.notEqual(progressBefore, undefined);

    // Oversized file: rejected from File.size, arrayBuffer() never called,
    // and the active review and decisions stay intact.
    const before = await state();
    const reportBefore = await download();
    await setFile("#candidate-file", writeInput(`${MARKER}-oversize.jsonl`, "z".repeat(MAX_BYTES + 1)));
    await evaluate(`document.getElementById("load-pair").click()`);
    s = await waitFor(async () => { const v = await state(); return v.error ? v : null; }, "oversize error");
    assert.match(s.error, /candidate file is larger than 2 MiB/);
    assert.ok(!s.error.includes(MARKER));
    assert.equal(await pending(), 0, "no read may start for an oversized file");
    assert.deepEqual(s.totals, before.totals);
    assert.equal(s.progress, before.progress);
    assert.deepEqual((await download()).json, reportBefore.json);

    await evaluate(`File.prototype.arrayBuffer = window.__orig`);
  });
});

// --- Criterion 5: tree and publication files ------------------------------

describe("project tree", () => {
  test("contains exactly the specified files", () => {
    const found = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const p = join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else found.push(relative(ROOT, p));
      }
    };
    walk(ROOT);
    assert.deepEqual(found.sort(), [".gitignore", "02_SPEC.md", "IMPOSSIBLE.md", "README.md",
      "app.mjs", "index.html", "review.mjs", "styles.css", join("tests", "review.test.mjs")].sort());
  });

  test("README states experimental status, pilot criterion and decision date", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    assert.match(readme, /experimental/i);
    assert.match(readme, /2026-12-18/);
    assert.match(readme, /25%/);
  });

  test("no external resources referenced by the app", () => {
    for (const f of ["index.html", "app.mjs", "review.mjs", "styles.css"]) {
      const text = readFileSync(join(ROOT, f), "utf8");
      assert.ok(!/(?:src|href)=["']?(?:https?:)?\/\//i.test(text), f);
      assert.ok(!/@import|url\(\s*["']?https?:/i.test(text), f);
      assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|indexedDB/.test(text), f);
    }
  });
});
