// Browser UI for model-swap-review. All processing is local: files are read
// with the File API, nothing is sent over the network, and every output is
// rendered with textContent so HTML-like text is never interpreted.

import {
  EXAMPLE, InputError, MAX_BYTES, buildReport, isReviewCase, loadPair, summarize,
} from "./review.mjs";

const $ = (id) => document.getElementById(id);

const state = {
  cases: null,          // array from compareCaptures, or null before the first load
  decisions: new Map(), // id -> "accept" | "investigate"
  selectedId: null,
  filter: "review",
  generation: 0,        // bumped by every load attempt; only the latest may commit
};

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function chosenFile(input, label) {
  const file = input.files && input.files[0];
  if (!file) throw new InputError(`Choose a ${label} file.`);
  // Check the size before reading so an oversized file is never loaded into memory.
  if (file.size > MAX_BYTES) throw new InputError(`The ${label} file is larger than 2 MiB.`);
  return file;
}

async function readFile(file) {
  return new Uint8Array(await file.arrayBuffer());
}

function applyLoad(cases, sourceLabel) {
  state.cases = cases;
  state.decisions = new Map();
  state.filter = "review";
  $("filter").value = "review";
  const first = visibleCases()[0];
  state.selectedId = first ? first.id : null;
  showError(null);
  const s = summarize(cases);
  $("status-line").textContent =
    `Loaded ${sourceLabel}: ${cases.length} cases, ${s.changed + s.added + s.missing} to review.`;
  render();
}

async function onLoadPair(event) {
  event.preventDefault();
  const generation = ++state.generation;
  try {
    const baselineFile = chosenFile($("baseline-file"), "baseline");
    const candidateFile = chosenFile($("candidate-file"), "candidate");
    const [baseline, candidate] = await Promise.all([readFile(baselineFile), readFile(candidateFile)]);
    // A newer load (files or example) started while these were being read: drop this one.
    if (generation !== state.generation) return;
    applyLoad(loadPair(baseline, candidate), "your files");
  } catch (err) {
    if (generation !== state.generation) return;
    // A failed import keeps the current review and decisions untouched.
    showError(err instanceof InputError ? err.message : "The files could not be read.");
  }
}

function onLoadExample() {
  ++state.generation;
  const enc = new TextEncoder();
  applyLoad(loadPair(enc.encode(EXAMPLE.baseline), enc.encode(EXAMPLE.candidate)),
    "the synthetic example");
}

function showError(message) {
  const el = $("error");
  if (message) {
    el.textContent = message;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function visibleCases() {
  if (!state.cases) return [];
  if (state.filter === "all") return state.cases;
  if (state.filter === "unchanged") return state.cases.filter((c) => c.status === "unchanged");
  return state.cases.filter(isReviewCase);
}

function selectedCase() {
  return state.cases ? state.cases.find((c) => c.id === state.selectedId) || null : null;
}

function render() {
  const loaded = state.cases !== null;
  $("results").hidden = !loaded;
  $("download").disabled = !loaded;
  if (!loaded) return;

  const s = summarize(state.cases);
  for (const key of ["changed", "added", "missing", "unchanged"]) {
    $(`total-${key}`).textContent = String(s[key]);
  }
  const reviewCount = s.changed + s.added + s.missing;
  const decided = state.cases.filter((c) => isReviewCase(c) && state.decisions.has(c.id)).length;
  $("progress").textContent = `${decided} of ${reviewCount} review cases decided`;

  renderList();
  renderDetail();
}

function decisionLabel(c) {
  if (!isReviewCase(c)) return null;
  const d = state.decisions.get(c.id);
  return d === "accept" ? "accepted" : d === "investigate" ? "investigate" : "pending";
}

function renderList() {
  const list = $("case-list");
  const cases = visibleCases();
  list.replaceChildren();
  $("empty-queue").hidden = cases.length > 0;
  for (const c of cases) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "case-button";
    button.dataset.id = c.id;
    const selected = c.id === state.selectedId;
    button.setAttribute("aria-current", selected ? "true" : "false");
    button.tabIndex = selected || (!cases.some((x) => x.id === state.selectedId) && c === cases[0])
      ? 0 : -1;

    const idSpan = document.createElement("span");
    idSpan.className = "case-id";
    idSpan.textContent = c.id;
    const badges = document.createElement("span");
    badges.className = "badges";
    const status = document.createElement("span");
    status.className = `badge ${c.status}`;
    status.textContent = c.status;
    badges.append(status);
    const decision = decisionLabel(c);
    if (decision) {
      const d = document.createElement("span");
      d.className = "badge decision";
      d.textContent = decision;
      badges.append(d);
    }
    button.append(idSpan, badges);
    button.setAttribute("aria-label", `${c.id}, ${c.status}${decision ? `, ${decision}` : ""}`);
    li.append(button);
    list.append(li);
  }
}

function setOutput(preId, captionId, side, value) {
  const pre = $(preId);
  const caption = $(captionId);
  pre.classList.remove("absent", "empty");
  if (value === null) {
    pre.textContent = `Absent: no ${side} output for this id.`;
    pre.classList.add("absent");
    caption.textContent = `${side === "baseline" ? "Baseline" : "Candidate"} (absent)`;
  } else {
    pre.textContent = value; // textContent: never parsed as markup
    if (value === "") pre.classList.add("empty");
    caption.textContent = `${side === "baseline" ? "Baseline" : "Candidate"}${value === "" ? " (empty string)" : ""}`;
  }
}

function renderDetail() {
  const c = selectedCase();
  const fieldset = $("decision");
  const radios = fieldset.querySelectorAll('input[name="decision"]');
  if (!c) {
    $("detail-heading").textContent = "Select a case";
    $("detail-status").textContent = "";
    $("baseline-text").textContent = "";
    $("candidate-text").textContent = "";
    fieldset.disabled = true;
    radios.forEach((r) => { r.checked = false; });
    $("decision-state").textContent = "";
    return;
  }
  $("detail-heading").textContent = c.id;
  $("detail-status").textContent = `Status: ${c.status}`;
  setOutput("baseline-text", "baseline-caption", "baseline", c.baseline);
  setOutput("candidate-text", "candidate-caption", "candidate", c.candidate);

  const review = isReviewCase(c);
  fieldset.disabled = !review;
  const d = state.decisions.get(c.id);
  radios.forEach((r) => { r.checked = review && r.value === d; });
  $("decision-state").textContent = review
    ? (d ? `Decision: ${d}` : "Decision: pending")
    : "Unchanged cases need no decision.";
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

function select(id, focus) {
  state.selectedId = id;
  renderList();
  renderDetail();
  if (focus) {
    const button = $("case-list").querySelector(`button[data-id="${CSS.escape(id)}"]`);
    if (button) button.focus();
  }
}

function onListClick(event) {
  const button = event.target.closest("button.case-button");
  if (button) select(button.dataset.id, true);
}

function onListKey(event) {
  const buttons = [...$("case-list").querySelectorAll("button.case-button")];
  if (!buttons.length) return;
  const index = buttons.indexOf(document.activeElement);
  let next = null;
  if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
  else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = buttons.length - 1;
  if (next === null) return;
  event.preventDefault();
  select(buttons[next].dataset.id, true);
}

function onDecision(event) {
  const c = selectedCase();
  if (!c || !isReviewCase(c)) return;
  if (event.target.value === "accept" || event.target.value === "investigate") {
    state.decisions.set(c.id, event.target.value);
    render();
  }
}

function onFilter() {
  state.filter = $("filter").value;
  const cases = visibleCases();
  if (!cases.some((c) => c.id === state.selectedId)) {
    state.selectedId = cases.length ? cases[0].id : null;
  }
  renderList();
  renderDetail();
}

function onDownload() {
  if (!state.cases) return;
  const report = buildReport(state.cases, state.decisions);
  const blob = new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "model-swap-review-decisions.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function init() {
  $("load-form").addEventListener("submit", onLoadPair);
  $("load-example").addEventListener("click", onLoadExample);
  $("case-list").addEventListener("click", onListClick);
  $("case-list").addEventListener("keydown", onListKey);
  $("decision").addEventListener("change", onDecision);
  $("filter").addEventListener("change", onFilter);
  $("download").addEventListener("click", onDownload);
  render();
  document.documentElement.dataset.ready = "true";
}

init();
