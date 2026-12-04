# Model swap review

**Experimental · Two-day MVP, including verification**

## User outcome and evidence

A small AI product team can identify changed or missing responses before switching models, then hand a teammate a portable record of the reviewed cases. Arvid Kahl described testing each affected prompt during a Podscan migration. Marcos Placona described wanting to diff a week of outputs before trusting a replacement. Promptfoo already covers a broader evaluation workflow. The narrower hypothesis is that developers who already captured outputs want a local two-file review with no provider setup. [Podscan migration](https://x.com/arvidkahl/status/2128145047367319707) · [Corroborating reply](https://x.com/marcos_placona/status/2128158472214630521) · [Promptfoo export docs](https://www.promptfoo.dev/docs/configuration/outputs/)

## Core flow

1. Choose two JSONL files containing outputs captured for the same inputs, or load the synthetic example.
2. Open the queue of changed, added, and missing cases. Review old and new text side by side.
3. Mark each review case accept or investigate. Download a decisions-only JSON report for cutover review.

## Scope and stack

In scope: local static browser app served by Python 3.11+ standard-library web server on loopback (or, as a verified fallback for this static server only, the macOS system Python 3.9.6 when a maintained Python server does not answer on loopback), HTML/CSS/JavaScript ES modules, Node's built-in test runner for pure logic, synthetic example and offline input processing. Reuse installed tooling. The README explains starting the app, loading inputs, interpreting statuses, and running tests.

Out of scope: provider calls, generating evals, model-as-judge, semantic equivalence, telemetry, account creation, sync, local storage, integrations, deployment, and automatic cutover.

```text
model-swap-review/
├── .gitignore
├── 02_SPEC.md
├── IMPOSSIBLE.md
├── README.md
├── index.html
├── styles.css
├── app.mjs
├── review.mjs
└── tests/
    └── review.test.mjs
```

## Interfaces

- Each input is a local UTF-8 JSONL file at most 2 MiB, up to 1,000 nonblank lines. Each line is an object with string `id` (1–96 characters matching ASCII letters, digits, dot, underscore or hyphen) and string `output` (empty allowed). Ignore other keys. Reject missing or wrong-typed fields, invalid UTF-8 or JSON, duplicate IDs and empty input. Allow blank lines and a UTF-8 BOM. Do not echo file contents or paths in errors. No payload goes over HTTP.
- Join exact IDs and sort in ordinal order. Compare output strings exactly. Status is `unchanged`, `changed`, `added` (candidate only), or `missing` (baseline only). Case details show each output literally as text, or an explicit absent state. Inputs and examples must never render as markup.
- Render totals for all four statuses. Default filter shows only review cases, with a way to inspect unchanged cases. For a review case, user can set or revise `accept` or `investigate`. Leave unresolved cases as `pending`. Decisions stay in memory until reload or loading another pair. Failed import retains the current loaded review. Successful import resets decisions.
- Download JSON shaped as `{ "version": 1, "summary": { "unchanged": n, "changed": n, "added": n, "missing": n }, "review": [{"id": "...", "status": "changed|added|missing", "decision": "pending|accept|investigate"}] }`. Include each review case once in ordinal order. Nothing in the download identifies paths or reproduces output text. Disable download until a pair is loaded. A decision is a reviewer annotation.
- Serve locally with `python3 -m http.server 8000 --bind 127.0.0.1`. The README documents the verified macOS system-Python fallback and which runtime was verified. Use only same-origin static resources for the initial load and no external resources. Both inputs are processed locally by browser File APIs.

## Five acceptance criteria

1. Synthetic pairs containing all four statuses render the exact totals and ordering. Multiline and empty output strings compare exactly. No external model or credential is needed.
2. The default review queue shows changed, added and missing cases. After viewing a side-by-side case and recording or revising a decision, the downloaded JSON matches the contract and excludes output values and file names.
3. A failed import for invalid UTF-8, malformed JSONL, duplicate IDs, empty input or input over either limit gives a visible bounded error and preserves the prior report and decisions. A successful import resets them.
4. HTML-like text in synthetic outputs is displayed literally. In a browser smoke test over loopback, file loading, review and download work without third-party or payload network requests. Screen-reader labels and keyboard navigation support the main flow.
5. The documented unit suite and browser smoke pass. The exact tree and publication files contain synthetic data only. README includes the experimental status, pilot criterion and decision date. IMPOSSIBLE.md records attempted work that failed verification, or states there were none.

## Pilot decision

Dogfood the synthetic example and one authorized local pair. Before launch, record the baseline time for reviewing ten paired outputs manually. Keep on 2026-12-18 if at least three of the first five pilots complete one actual review and report at least 25% less time than their own comparable manual pass. Otherwise stop the experiment on that date and record what failed. Collect feedback only through channels Ryan authorizes.
