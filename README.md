# TestTrust

**TestTrust** is a small team of Omega agents that hunts flaky tests overnight. It runs a test suite many times, ranks the tests that pass and fail at random, diagnoses each root cause, asks **Tirion** for a minimal fix, verifies the fix with anti-cheat checks, reads the **SonarQube Cloud** quality gate, and leaves a morning report. It runs unattended for six hours with Omega checkpointing and crash recovery.

Built for **Night Shift** (WeMakeDevs x Sonar x Future AGI), December 17-23, 2026.

---

## What it does

1. **Detector** runs the target-app Vitest suite repeatedly (10 repeats per cycle), parses every test result, computes flip rates, and writes a ranked `runs/queue.json`. A test that fails every run is flagged as a real bug, not a flake.
2. **Investigator** reads each queued test and classifies its root cause: randomness, date-time, shared-state, order, timing, network, race, or real-bug. It writes `runs/diagnosis/`.
3. **Fixer** builds a focused prompt for each diagnosis and runs **Tirion** headlessly in build mode (`tirion --prompt - --mode build --access workspace --format text -q`). It applies the edit, verifies the target test, restores the pre-edit snapshot on failure, and writes `runs/fixes/`. The prompt rules forbid deleting, skipping, or weakening tests.
4. **Verifier** applies anti-cheat checks (no `.skip`/`.todo`/`xit`, no trivial assertions, tests and assertions must remain), repeats the fixed test five times, runs git rollback on failure, and writes `runs/verification/`.
5. **Sonar gate** reads `target-app/sonar-project.properties` and queries the real **SonarQube Cloud** quality gate and open issue count for `Kunal-deadlock_TestTrust`. It writes `runs/sonar-gate.json`. When `SONAR_TOKEN` is not set, it uses the public read-only SonarCloud API for public projects.
6. **Reporter** writes `runs/report.json` and `runs/report.md`, including the headline `Suite flake rate: X% -> Y%`, per-test status, anti-cheat flags and the real Sonar status.

### How they work together

The agents are the steps of one **Omega workflow** (`testtrust/lib/night-shift.ts`):

```
input -> detector -> investigator -> fixer -> verifier -> sonarGate -> reporter -> final
```

The workflow is defined with Omega's `defineWorkflow` and `toolStep`, and executed by Omega's `AgentWorkflowRunner` (`@future-agi/omega-core`). Omega runs one step per superstep and calls `onCheckpoint` after every step; the checkpoint is written atomically to `runs/omega-checkpoint.json`. The Fixer hands every code change to **Tirion**, and nothing is marked verified until the Verifier passes its checks. The whole cycle repeats every 15 minutes for six hours, with a heartbeat written every five minutes.

The six-hour window, run id, iteration and status persist in `runs/omega-run.json`. Every event is appended to `runs/logs/night-shift.jsonl` (structured JSONL, one timestamped object per line) and to `runs/logs/step-log.txt` (human-readable, read by the dashboard).

### Crash recovery (pull the plug)

If the worker process is killed mid-cycle, the next start finds the last Omega checkpoint and resumes from its `nextNodeIds`. Completed steps are not run again. The recovery is recorded in `runs/state.json` (`crashLog`) and in the run log (`run.resumed`, `recovery.resumed`, `workflow.resumed`).

`scripts/pull-the-plug-test.mjs` proves this with real processes: it starts the worker, waits until the Detector, Investigator and Fixer have finished and the Verifier is running, kills the worker PID, restarts it, and checks the real logs. The latest run is in `runs/logs/pull-the-plug.log` and `runs/logs/pull-the-plug.json`.

---

## Verified results

- Detected 4 flaky tests in the 50-test suite: flake rate **8.0% -> 0.0%** (`runs/queue.json`, `runs/report.md`).
  - `src/flaky-randomness.test.ts` - randomness: seal `Math.random` with `vi.spyOn`
  - `src/flaky-date-time.test.ts` - date-time: pin the clock with `vi.useFakeTimers` + `vi.setSystemTime`
  - `src/flaky-shared-state.test.ts` - shared-state: reset the shared counter in `beforeEach`
  - `src/flaky-real-bug.test.ts` - real-bug: fix the off-by-one in `countItems`
- All 4 fixes verified stable across 5 repeats each with no anti-cheat violations (`runs/verification/`).
- Full target-app suite: 13 files, 50 tests passing.
- Dashboard: 14 tests passing.
- The target-app fixture documents 8 deliberately seeded flake categories; the recorded run above queued and fixed the 4 that actually flipped.
- SonarQube Cloud project: `Kunal-deadlock_TestTrust` (org `kunal-deadlock`), https://sonarcloud.io/project/overview?id=Kunal-deadlock_TestTrust. The latest real gate result is written to `runs/sonar-gate.json` on every cycle.

---

## Install

Prerequisites: Node.js 22.18+ (tested on v24.21.0), npm, and Git.

```bash
# 1. TestTrust agent team
cd testtrust
npm install

# 2. Target app under test
cd ../target-app
npm install

# 3. Read-only dashboard
cd ../dashboard
npm install
```

Optional tools used by the pipeline:

- **Tirion** (Sonar's coding agent) must be on `PATH` for the Fixer. Install from https://www.tirioncode.com/docs/ and configure a model (this repo was developed with a local Ollama model; `tirion doctor` shows the active provider).
- **Omega CLI** (`npm install -g @future-agi/omega`) is optional; the night shift runs through `@future-agi/omega-core` from `testtrust/node_modules`. Install the CLI only for the durable-task scheduler commands.
- **Ollama** is only needed if Tirion uses a local model.

Other AI tools used while building this project: Tirion (main coding agent), Kilo and Buffy/FreeBuff (assistant agents used for parts of the agents and dashboard, as recorded in `BUILD_LOG.md`).

---

## Run

### Six-hour unattended night shift

```bash
cd testtrust
npx tsx run-6-hour.ts          # default 6 hours; safe to restart after a crash
```

Or from the repo root in PowerShell:

```powershell
.\scripts\start-the-6-hour-run.ps1
```

The worker writes:

- `runs/omega-run.json` - run id, start/end timestamps, target hours, iteration, status
- `runs/omega-checkpoint.json` - latest Omega checkpoint (removed when a cycle finishes)
- `runs/logs/night-shift.jsonl` - timestamped JSONL events (run, cycle, step, checkpoint, heartbeat, recovery)
- `runs/logs/step-log.txt` - readable timestamped log
- `runs/queue.json`, `runs/diagnosis/`, `runs/fixes/`, `runs/verification/`, `runs/sonar-gate.json`, `runs/report.json`, `runs/report.md`

Environment overrides (intended for tests and demos):

| Variable | Default | Meaning |
|----------|---------|---------|
| `NIGHT_SHIFT_HOURS` | `6` | Window length in hours |
| `NIGHT_SHIFT_CYCLE_PAUSE_MS` | `900000` | Sleep between cycles (15 minutes) |
| `NIGHT_SHIFT_HEARTBEAT_MS` | `300000` | Heartbeat period while sleeping (5 minutes) |
| `SONAR_TOKEN` | unset | Authenticated SonarCloud read; public API is used when unset |
| `TIRION_BIN` | per-user Tirion install | Override the Tirion executable path used by the Fixer |

### Pull-the-plug test

```powershell
.\scripts\simulate-pull-the-plug.ps1
```

or directly:

```bash
node scripts/pull-the-plug-test.mjs
```

This runs a short demo window (default 0.012h) so it does not touch a qualifying six-hour run. It kills the worker during the Verifier step, restarts it and verifies the checkpoint resume. Set `PULL_PLUG_HOURS` to change the demo window.

### Dashboard

```bash
cd dashboard
npm start        # http://127.0.0.1:8787 (reads ../runs, read-only)
```

Set `PORT`, `RUNS_DIR`, `SUITE_SIZE`, `TARGET_HOURS` or `GIT_BRANCH` as needed (see `dashboard/.env.example`).

### Tests and coverage

```bash
cd target-app && npm run test:coverage     # 50 tests, writes coverage/lcov.info
cd dashboard && npm run test:coverage      # read-only dashboard tests
cd testtrust && npm run test:coverage      # agent helper tests, writes coverage/lcov.info
```

The SonarQube workflow runs all three suites with coverage and passes the lcov reports to the scanner.

### Individual agents

```bash
cd testtrust
npx tsx agents/detector.ts 10      # rank flaky tests
npx tsx agents/investigator.ts     # classify root causes
npx tsx agents/fixer.ts            # call Tirion for each diagnosis
npx tsx agents/verifier.ts         # anti-cheat + repeat runs
npx tsx agents/sonar-gate.ts       # read the real SonarQube Cloud gate
npx tsx agents/reporter.ts         # write runs/report.md and report.json
npx tsx agents/orchestrator.ts     # one pass with per-step resume state
```

---

## Tirion integration

- The Fixer calls Tirion headlessly with a prompt on stdin and workspace access limited to the repo (`--access workspace`, build mode). Tirion edits files directly; the Fixer records the changed files, runs the target test, and rolls back on failure.
- Project skills live in `.tirion/skills/` (`flaky-test-diagnosis`, `verify-fix`); shared team skills live in `.agents/skills/`.
- Most of the implementation was written with Tirion; `BUILD_LOG.md` records the build steps and `tirion sessions list` shows the build sessions.

## Omega integration

- `testtrust/lib/night-shift.ts` defines and runs the real Omega workflow with `AgentWorkflowRunner`, `defineWorkflow`, `toolStep`, `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry` and `tool` from `@future-agi/omega-core`.
- `testtrust/omega.config.json` is a valid Omega agent spec that describes the night-shift team.
- `testtrust/team.ts` keeps the `defineTeam` role definitions (Detector, Investigator, Fixer, Verifier, Reporter) for Omega's team model.
- `testtrust/scheduler.ts` uses Omega's durable-task CLI (`omega durable-task due-run`, `omega worker`) for nightly scheduling.

## SonarQube Cloud integration

- Project: `Kunal-deadlock_TestTrust`, organization `kunal-deadlock`.
- `sonar-project.properties` (root) and `target-app/sonar-project.properties` point at the same project key.
- `.github/workflows/sonar.yml` scans on pushes to `main` and `demo-flaky` with the repository `SONAR_TOKEN` secret.
- `testtrust/agents/sonar-gate.ts` reads the real gate status and open-issue count on every night-shift cycle. `NONE` means no gate result is available for the branch; `OK` means passing; `ERROR` means failing.

## Repo layout

```
TestTrust/
  target-app/    Vitest app with 50 tests (seeded flaky-test fixtures)
  testtrust/     Omega agent workflow, agents, checkpoint helpers, scheduler
  dashboard/     Read-only dashboard over runs/
  runs/          Run state, checkpoints, logs, queue, diagnosis, fixes, verification, reports
  scripts/       Start the 6-hour run, pull-the-plug test, demo reproduction
  .tirion/       Tirion skills
  .agents/       Shared agent skills
  .github/       CI workflows (tests and SonarQube scan)
```

## Known limitations

- Anti-cheat detects structural weakening (`.skip`, `.todo`, `xit`/`xdescribe`, trivial assertions, removed tests or assertions) and checks for git rollback, but it does not judge whether a changed numeric expectation is still meaningful.
- The Investigator is rule-based against test source, not an LLM classifier.
- The `NONE` Sonar gate result is a warning, not a failure; it is surfaced honestly in the report and dashboard.
- The target-app fixture is intentionally small; the pipeline is designed to point at another repo by changing `TARGET_APP`/config paths.

## License

MIT. See `LICENSE`.
