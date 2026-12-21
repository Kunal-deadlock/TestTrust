# TestTrust

An autonomous agent pipeline that detects flaky tests, diagnoses their cause, fixes them safely, verifies stability, checks the SonarCloud quality gate, and reports the outcome. Built for the seeded flaky suite in `target-app` (Vitest).

## Architecture

The pipeline lives in `testtrust/` and writes all artifacts to `<repo-root>/runs/`.

| Agent | File | Role |
|-------|------|------|
| Detector | `testtrust/agents/detector.ts` | Runs the suite N times with Vitest verbose output, parses each test result, computes flip rate, flags flaky tests and always-failing real bugs, and writes a fresh `runs/queue.json`. |
| Investigator | `testtrust/agents/investigator.ts` | Classifies the root cause per queued test (randomness, date-time, shared-state, order, timing, network, race, real-bug) and writes `runs/diagnosis/`. |
| Fixer | `testtrust/agents/fixer.ts` | Asks the Tirion build-mode model for a minimal edit, applies it, runs the target test 3x, and restores the pre-edit snapshot if verification fails. Writes `runs/fixes/`. |
| Verifier | `testtrust/agents/verifier.ts` | Anti-cheat rejects `.skip`/`.todo`/`xit`/trivial assertions and removed tests. Runs the fixed test 5x, rolls back via `git checkout` if unstable, and writes `runs/verification/`. |
| Sonar gate | `testtrust/agents/sonar-gate.ts` | Reads `sonar.projectKey` from `target-app/sonar-project.properties`, calls the SonarCloud quality-gate and issue-search APIs, and writes `runs/sonar-gate.json`. |
| Reporter | `testtrust/agents/reporter.ts` | Always writes both `runs/report.json` and `runs/report.md`, including the flake-rate headline, per-test status, anti-cheat flags and the honest Sonar status + open-issue count. |
| Orchestrator | `testtrust/agents/orchestrator.ts` | Runs the six agents in order, saves `runs/orchestrator-state.json` after each step, supports resume and a `--hours N` soak mode. |

There is also a read-only dashboard in `dashboard/` that serves live state from `runs/` (it never writes to `runs/`).

## Results

- 4/4 seeded flaky tests fixed and verified stable across 5 runs each:
  - `src/flaky-randomness.test.ts` — seeded `Math.random` via `vi.spyOn` (randomness)
  - `src/flaky-date-time.test.ts` — pinned time via fake timers + `setSystemTime` (date-time)
  - `src/flaky-shared-state.test.ts` — reset shared counter in `beforeEach` (shared-state)
  - `src/flaky-real-bug.test.ts` — fixed off-by-one in production `countItems` (real-bug)
- Full suite: 13 files, 50 tests passing.
- Soak mode (`--hours 6`) runs clean with 0 flaky tests detected (expected, since the seeded flakes are fixed).
- Sonar gate connects to `Kunal-deadlock_TestTrust` (org `kunal-deadlock`) and reports real open issues (29 at last check). The quality-gate status is `NONE` because no gate is assigned to the branch; the gate treats this as a warning, not a failure, and still surfaces the true issue count.

## Usage

Prerequisites: Node.js 22+, `SONAR_TOKEN` set in the environment for the Sonar gate, and `tirion` on PATH only when a fix must be generated.

Run from `testtrust/`:

    npx tsx agents/orchestrator.ts --fresh      # one full pass: clear stale artifacts, detect -> fix -> verify -> gate -> report
    npx tsx agents/orchestrator.ts              # resume an interrupted run
    npx tsx agents/orchestrator.ts --hours 6    # six-hour soak (cycles every 60s)
    npx tsx agents/orchestrator.ts --hours 6    # long-run mode clears stale artifacts each cycle

Individual agents:

    npx tsx agents/detector.ts 10
    npx tsx agents/investigator.ts
    npx tsx agents/fixer.ts
    npx tsx agents/verifier.ts
    npx tsx agents/sonar-gate.ts      # add --strict to fail when the token is missing
    npx tsx agents/reporter.ts

On a clean suite (the current state) detection scans all 50 tests per iteration and flags 0 flaky tests; the final line prints the number of test cases scanned and flaky tests flagged separately.

## Dashboard

    cd dashboard
    npm install
    npm start        # http://127.0.0.1:8787  (reads ../runs, read-only)

Every panel is driven by files in `runs/`: `queue.json`, `diagnosis/`, `fixes/`, `verification/`, `sonar-gate.json`, `report.json`/`report.md`, `state.json` and logs. Set `RUNS_DIR` to point at another runs directory, `SUITE_SIZE` (default 50), `TARGET_HOURS` (default 6) and `GIT_BRANCH` (shown on the gate panel).

## Sonar gate and CI

`target-app/sonar-project.properties` sets:

    sonar.projectKey=Kunal-deadlock_TestTrust
    sonar.organization=kunal-deadlock

The GitHub workflow `.github/workflows/sonar.yml` runs `npx sonarqube-scanner` from `target-app/` so it reads those same properties; the CI analysis destination and the gate agent therefore use the same project.

To point at a different Sonar project, edit `sonar.projectKey` and `sonar.organization` in `target-app/sonar-project.properties`. Both the scanner and `agents/sonar-gate.ts` read that file, so no other change is needed.

Gate behavior in `agents/sonar-gate.ts`:

- `OK` -> passes and logs open issues.
- `ERROR` or another failing status -> exits non-zero.
- `NONE` (no gate assigned to the branch) -> logs a warning, exits 0 (non-blocking), and still records the open-issue count.
- Missing token or unreachable API -> logs an actionable line and does not crash the orchestrator (unless `--strict`).

## Crash-safe resume

The orchestrator writes `runs/orchestrator-state.json` after each step. Kill a run mid-pipeline and rerun without `--fresh`: completed steps are skipped and the run continues from the interrupted step. `--fresh` clears stale `runs/` artifacts before the new pass.

## Repo layout

    TestTrust/
      target-app/    Vitest suite under test (branch demo-flaky)
      testtrust/     Agent pipeline
      dashboard/     Read-only dashboard over runs/
      runs/          Queue, diagnosis, fixes, verification, reports, logs

## Known limitations

- Anti-cheat detects structural weakening (`.skip`, `.todo`, `xit/xdescribe`, trivial assertions, removed tests) but not a changed numeric expectation.
- The seeded tests are fixed now, so a fresh run correctly reports zero flaky tests.
