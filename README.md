# TestTrust

An autonomous agent pipeline that detects flaky tests, diagnoses their cause, fixes them safely, verifies stability, and gates on code quality — then reports the outcome.

Built for the seeded flaky suite in `target-app` (Vitest), driven by a local Tirion build-mode model for edits.

## Architecture

| Agent | File | Role |
|-------|------|------|
| Detector | `agents/detector.ts` | Runs the suite N times, flags tests that flip (flaky) or fail every run (real bugs). |
| Investigator | `agents/investigator.ts` | Classifies cause: randomness, date-time, real-bug, shared-state. |
| Fixer | `agents/fixer.ts` | Applies a Tirion build-mode edit, verifies 3x, rolls back on failure. |
| Verifier | `agents/verifier.ts` | Runs each fixed test 5x; anti-cheat rejects `.skip`, `.todo`, trivial assertions. |
| Sonar gate | `agents/sonar-gate.ts` | Reads the SonarCloud quality-gate API; blocks on a red gate. |
| Reporter | `agents/reporter.ts` | Writes `runs/report.md` and `runs/report.json`. |
| Orchestrator | `agents/orchestrator.ts` | One-command pipeline with checkpoint resume and long-run mode. |

## Results

All four seeded flaky tests fixed and verified stable across 5 runs each:

- `src/flaky-randomness.test.ts` — seeded `Math.random` via `vi.spyOn` (randomness)
- `src/flaky-date-time.test.ts` — pinned time via fake timers + `setSystemTime` (date-time)
- `src/flaky-shared-state.test.ts` — reset shared counter in `beforeEach` (shared-state)
- `src/flaky-real-bug.test.ts` — fixed off-by-one in production `countItems` (real-bug)

Full suite: 13 files, 50 tests passing.

## Usage

Run from `testtrust/`:

    npx tsx agents\orchestrator.ts --fresh     # full pipeline
    npx tsx agents\orchestrator.ts             # resume an interrupted run
    npx tsx agents\orchestrator.ts --hours 6   # six-hour soak (cycles every 60s)
    Get-Content ..\runs\report.md              # view the report

Individual agents:

    npx tsx agents\detector.ts 10
    npx tsx agents\investigator.ts
    npm run fix
    npx tsx agents\verifier.ts
    npx tsx agents\sonar-gate.ts
    npx tsx agents\reporter.ts

## Sonar gate

Set a SonarCloud token before running the gate:

    $env:SONAR_TOKEN = "<token>"
    npx tsx agents\sonar-gate.ts

The gate passes on `OK`, fails on `ERROR`, and (until the project has been scanned) treats `NONE` as a warning rather than a block.

## Crash-safe resume

The orchestrator writes `runs/orchestrator-state.json` after each step. Kill a run mid-pipeline and restart it: completed steps are skipped and the run continues from the interrupted step.

## Repo layout

    TestTrust/
      target-app/    Vitest suite under test (branch demo-flaky)
      testtrust/     Agent pipeline
      runs/          Queue, diagnosis, fixes, verification, reports, logs

## Known limitations

- The detector's resume checkpoint reuses the last queue, so a normal rerun does not re-scan unless `runs/queue.json` is cleared.
- Anti-cheat detects structural weakening (`.skip`, `.todo`, trivial assertions) but not a changed numeric expectation.
- The seeded tests are fixed now, so a fresh run correctly reports zero flaky tests.