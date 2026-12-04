# Model swap review

> **Experimental.** This is a two-day prototype being piloted until **2026-12-18**. See [Pilot decision](#pilot-decision) for what decides whether it stays.

Before you switch an AI feature to a new model, you want to know which responses change. Model swap review is a local browser app. You give it two captures of outputs for the same inputs, one from the current model (**baseline**) and one from the replacement (**candidate**). It shows every case that changed, was added or went missing, lets you compare old and new text side by side, and records whether each case is fine (**accept**) or needs a closer look (**investigate**). When you're done, you download a small decisions-only JSON report to hand to a teammate before cutover.

There is no setup with any model provider. Everything runs in your browser on your machine: the files are read locally and nothing is sent anywhere.

## Run it

Requirements: a modern browser and Python, used only for its standard-library static file server. Use a maintained Python (3.11 or newer) where it works.

```sh
git clone https://github.com/RyanShi0118/model-swap-review.git
cd model-swap-review
python3 -m http.server 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000/> in your browser. There is nothing to install, no build step, and there are no environment variables.

**macOS fallback.** On the Mac this was verified on, the server started by Homebrew Python 3.12 never answered requests on 127.0.0.1, so the page could not load. If that happens to you, run the same command with the Python that ships with macOS (3.9.6 on the verified machine). This works because the app only needs a static file server:

```sh
/usr/bin/python3 -m http.server 8000 --bind 127.0.0.1
```

## Load your outputs

Each input is a **JSONL** file: one JSON object per line, with a string `id` and a string `output`:

```jsonl
{"id": "faq.shipping", "output": "Orders ship within 2 business days."}
{"id": "summarize.release-notes", "output": "- Faster sync\n- Bug fixes"}
```

- `id`: 1–96 characters, using only ASCII letters, digits, `.`, `_` or `-`. It must be unique within a file. The same `id` in both files means the same input.
- `output`: any string, including an empty one. Other keys (prompt, model, latency…) are ignored.
- Limits: at most 2 MiB and 1,000 records per file. Blank lines, CRLF line endings and a UTF-8 BOM are fine.

Choose the baseline and candidate files and click **Compare files**, or click **Load synthetic example** to try it without your own data.

If a file is invalid, you get a short message naming the file and line number. Invalid means one of: not UTF-8, not JSON, a missing or wrong-typed field, a duplicate id, an empty file, or a file over a limit. The review you already had open stays exactly as it was. A successful load starts a fresh review.

## Read the results

| Status | Meaning |
| --- | --- |
| `changed` | The id is in both files and the outputs differ |
| `added` | The id is only in the candidate |
| `missing` | The id is only in the baseline |
| `unchanged` | The id is in both files and the outputs are identical |

Outputs are compared **exactly**: whitespace, line endings and Unicode form all count, so `"a"` and `"a\n"` are different. There is no fuzzy or semantic matching.

The totals show all four statuses. By default the case list shows only the cases to review (changed, added and missing). Use **Show** to look at unchanged cases or at everything. Cases are listed in ordinal (byte) order of their ids.

Select a case to see the baseline and candidate side by side. Outputs are shown literally as text, so HTML in an output is displayed, never rendered. An output missing from one file is marked **Absent**, and an empty string is labeled as one. In the case list, ↑/↓ (or Home/End) move between cases.

## Decide and download

For each review case, choose **Accept** or **Investigate**. You can change it at any time, and cases you don't decide stay `pending`. Decisions are kept in memory only: reloading the page or loading another pair clears them.

**Download decisions (JSON)** saves `model-swap-review-decisions.json`:

```json
{
  "version": 1,
  "summary": { "unchanged": 3, "changed": 3, "added": 1, "missing": 1 },
  "review": [
    { "id": "faq.shipping", "status": "changed", "decision": "accept" },
    { "id": "safety.new-probe", "status": "added", "decision": "investigate" },
    { "id": "translate.greeting", "status": "missing", "decision": "pending" }
  ]
}
```

Each review case appears once, in ordinal order. The report never includes output text or file names. A decision is a reviewer's note, not an automated verdict.

## What it doesn't do

It doesn't call any model provider, generate evals, use a model as a judge or check semantic equivalence. It also doesn't collect telemetry, create accounts, sync, store anything in the browser, integrate with other tools, deploy anything or perform the cutover. If you need a full evaluation framework, look at tools like promptfoo. This tool is for the narrower job of reviewing outputs you have already captured.

## Tests

Requirements:
- **Node.js 22 or newer.** The tests use the built-in test runner and the global `WebSocket`, which Node enables by default from version 22.
- **Python** to serve the app for the browser smoke test. Use a maintained Python (3.11+) where it works. The verified runtime is the macOS fallback above (`/usr/bin/python3`, 3.9.6).
- **Google Chrome or Chromium**, for the browser smoke test.

No packages are installed.

```sh
node --test tests/
```

The smoke test starts the server with `python3` from your `PATH`. To use a specific interpreter, set `PYTHON`:

```sh
PYTHON=/path/to/python3.12 node --test tests/
```

On macOS, if the smoke test times out waiting for the server, use the system Python:

```sh
PYTHON=/usr/bin/python3 node --test tests/
```

**Verified runtime:** all 19 tests pass on macOS with Node.js 26.14.0, headless Google Chrome and `/usr/bin/python3` 3.9.6. On the same Mac, Homebrew Python 3.12 timed out waiting for the server, so its two browser tests did not run. See [IMPOSSIBLE.md](IMPOSSIBLE.md).

- **Unit tests** cover parsing, validation, comparison and the report contract.
- **Browser smoke test** serves the app with `python3 -m http.server` on 127.0.0.1 and drives headless Chrome over the DevTools protocol. It runs the whole flow:
  - loading files and checking the totals and order
  - keyboard navigation, the side-by-side view and literal HTML
  - setting and revising a decision, then the download contract
  - six failed imports that each keep the current review
  - a successful import that resets the decisions
  - an older file load that finishes after a newer load and is ignored, whether it succeeds or fails
  - an oversized file that is rejected from its size without being read
  - a check that no network request is made after the initial same-origin page load

Set `CHROME_PATH` if Chrome isn't in a standard location. All test data is synthetic.

## Pilot decision

- **Dogfood:** run the synthetic example and one authorized local pair of real captures.
- **Baseline:** before the pilot, record how long it takes to review ten paired outputs manually.
- **Keep** on **2026-12-18** if at least **three of the first five pilots** complete one actual review and report at least **25% less time** than their own comparable manual pass.
- **Otherwise stop** the experiment on 2026-12-18 and record what failed.
- Feedback is collected only through channels Ryan authorizes.

Attempts that failed verification are recorded in [IMPOSSIBLE.md](IMPOSSIBLE.md).
