# IMPOSSIBLE.md

This file records work an agent attempted on this project that failed verification. For each attempt it lists the task, the prompt and context, and the check that failed, so the attempt can be retried with a better input, a better check or a newer model.

## Current entries

### 2026-12-04: browser smoke with Homebrew Python 3.12 as the static server

- **Task:** run the full suite (`node --test tests/`) with a maintained Python serving the app, by setting `PYTHON` to a Homebrew-installed python3.12.
- **Context:** macOS, Node.js 26.14.0, headless Google Chrome. No installed software or firewall settings were changed.
- **Failing check:** the smoke test's server readiness check timed out because `python3.12 -m http.server --bind 127.0.0.1` never answered on loopback, so both browser tests were cancelled. The 17 non-browser tests passed. QA reproduced this independently.
- **Resolution:** the macOS system Python (3.9.6) served the same files and all 19 tests passed. The README documents it as the fallback. No application defect was found. Retry with a maintained Python on another machine, or once the cause on this Mac is understood.

Everything else in the MVP spec was implemented and passed its checks.

## Not attempted (out of scope, not failed)

None of these were tried. They aren't failures:
- semantic or fuzzy equivalence between outputs
- model-as-judge scoring
- provider calls
- automatic cutover

If a future iteration tries any of them and the check fails, add an entry here with the date, task, context and failing check.
