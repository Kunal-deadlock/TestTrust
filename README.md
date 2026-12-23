# TestTrust — AI agents that fix flaky tests overnight.

Built with Tirion · runs on Omega.

TestTrust is a team of Omega agents that hunts flaky tests overnight. It runs a test suite many times, ranks the tests that pass and fail at random, diagnoses each root cause, asks Tirion for a minimal fix, verifies the fix with anti-cheat checks, reads the SonarQube Cloud quality gate, and leaves a morning report. It runs unattended for six hours with Omega checkpointing and crash recovery.

Built for Night Shift (WeMakeDevs x Sonar x Future AGI), December 17-23, 2026.

---

## What it does

1. **Detector** runs the target-app Vitest suite repeatedly (10 repeats per cycle), parses every test result, computes flip rates, and writes a ranked `runs/queue.json`. A test that fails every run is flagged as a real bug, not a flake.
2. **Investigator** reads each queued test and classifies its root cause: randomness, date-time, shared-state, order, timing, network, race, or real-bug. It writes `runs/diagnosis/`.
3. **Fixer** builds a focused prompt for each diagnosis and runs Tirion headlessly in build mode (`tirion --prompt - --mode build --access workspace --format text -q`). It applies the edit, verifies the target test, restores the pre-edit snapshot on failure, and writes `runs/fixes/`. The prompt rules forbid deleting, skipping, or weakening tests.
4. **Verifier** applies anti-cheat checks (no `.skip`/`.todo`/`xit`, no trivial assertions, tests and assertions must remain), repeats the fixed test five times, runs git rollback on failure, and writes `runs/verification/`.
5. **Sonar gate** reads `target-app/sonar-project.properties` and queries the real SonarQube Cloud quality gate and open issue count for `Kunal-deadlock_TestTrust`. It writes `runs/sonar-gate.json`. When `SONAR_TOKEN` is not set, it uses the public read-only SonarCloud API for public projects.
6. **Reporter** writes `runs/report.json` and `runs/report.md`, including the headline `Suite flake rate: X% -> Y%`, per-test status, anti-cheat flags and the real Sonar status.

### How they work together

The agents are the steps of one Omega workflow (`testtrust/lib/night-shift.ts`):

```
input -> detector -> investigator -> fixer -> verifier -> sonarGate -> reporter -> final
```

The workflow is defined with Omega's `defineWorkflow` and `toolStep`, and executed by Omega's `AgentWorkflowRunner` (`@future-agi/omega-core`). Omega runs one step per superstep and calls `onCheckpoint` after every step; the checkpoint is written atomically to `runs/omega-checkpoint.json`. The Fixer hands every code change to Tirion, and nothing is marked verified until the Verifier passes its checks. The whole cycle repeats every 15 minutes for six hours, with a heartbeat written every five minutes.

The six-hour window, run id, iteration and status persist in `runs/omega-run.json`. Every event is appended to `runs/logs/night-shift.jsonl` (structured JSONL, one timestamped object per line) and to `runs/logs/step-log.txt` (human-readable, read by the dashboard).

### Crash recovery (pull the plug)

If the worker process is killed mid-cycle, the next start finds the last Omega checkpoint and resumes from its `nextNodeIds`. Completed steps are not run again. The recovery is recorded in `runs/state.json` (`crashLog`) and in the run log (`run.resumed`, `recovery.resumed`, `workflow.resumed`).

`scripts/pull-the-plug-test.mjs` proves this with real processes: it starts the worker, waits until the Detector, Investigator and Fixer have finished and the Verifier is running, kills the worker PID, restarts it, and checks the real logs. The latest run is in `runs/logs/pull-the-plug.log` and `runs/logs/pull-the-plug.json`.

---

## The result

Suite flake rate: 8.0% -> 0.0% (4 flaky out of 50 tests, all fixed and verified).

- All 4 fixes verified stable across 5 repeats each with no anti-cheat violations (`runs/verification/`).
- Full target-app suite: 13 files, 50 tests passing.
- Dashboard: 14 tests passing.
- The target-app fixture documents 8 deliberately seeded flake categories; the recorded run above queued and fixed the 4 that actually flipped.

---

## The 4 flaky tests fixed

| Test | Cause | Fix |
|------|-------|-----|
| `src/flaky-date-time.test.ts` | date-time (time-dependence) | Pin the clock with `vi.useFakeTimers` + `vi.setSystemTime` |
| `src/flaky-randomness.test.ts` | randomness | Seal `Math.random` with `vi.spyOn` |
| `src/flaky-shared-state.test.ts` | shared-state | Reset the shared counter in `beforeEach` |
| `src/flaky-real-bug.test.ts` | real-bug | Fix the off-by-one in `countItems` |

---

## How it uses Tirion and Omega

**Tirion** (Sonar's coding agent) is the Fixer's hands. The Fixer calls Tirion headlessly with a prompt on stdin and workspace access limited to the repo (`--access workspace`, build mode). Tirion edits files directly; the Fixer records the changed files, runs the target test, and rolls back on failure. Project skills live in `.tirion/skills/` (`flaky-test-diagnosis`, `verify-fix`); shared team skills live in `.agents/skills/`.

**Omega** (`@future-agi/omega-core`) is the runtime. `testtrust/lib/night-shift.ts` defines and runs the real Omega workflow with `AgentWorkflowRunner`, `defineWorkflow`, `toolStep`, `OmegaRuntime`, `ProviderRegistry`, `ToolRegistry` and `tool`. `testtrust/omega.config.json` is a valid Omega agent spec that describes the night-shift team. `testtrust/team.ts` keeps the `defineTeam` role definitions (Detector, Investigator, Fixer, Verifier, Reporter) for Omega's team model. `testtrust/scheduler.ts` uses Omega's durable-task CLI (`omega durable-task due-run`, `omega worker`) for nightly scheduling. Omega runs one step per superstep and calls `onCheckpoint` after every step; the checkpoint is written atomically to `runs/omega-checkpoint.json`.

---

## Crash-safe design

If the worker process is killed mid-cycle, the next start finds the last Omega checkpoint and resumes from its `nextNodeIds`. Completed steps are not run again. The recovery is recorded in `runs/state.json` (`crashLog`) and in the run log (`run.resumed`, `recovery.resumed`, `workflow.resumed`).

`scripts/pull-the-plug-test.mjs` proves this with real processes: it starts the worker, waits until the Detector, Investigator and Fixer have finished and the Verifier is running, kills the worker PID, restarts it, and checks the real logs. The latest run is in `runs/logs/pull-the-plug.log` and `runs/logs/pull-the-plug.json`.

---

## Quality

- SonarQube gate: PASS (status `OK`).
- New-code coverage: ~84.9% (threshold 80%).
- Open issues: 0 bugs, 0 vulnerabilities, 0 code smells.
- Latest analysis revision: `7d85ab62a973ae9489b69dc56979f44f2bbcc37a` (branch `main`).

---

## Project structure

- `dashboard/` — web UI, read-only over `runs/`.
- `target-app/` — 50-test suite (Vitest).
- `runs/` — night-shift log + morning-report.md and all run artifacts.
- `scripts/` — start the 6-hour run, pull-the-plug test, demo reproduction.
- `testtrust/` — Omega agent workflow, agents, checkpoint helpers, scheduler.

---

## Quickstart

Dashboard (read-only over `runs/`):

```bash
cd dashboard
npm install
npm run dev
```

Dashboard at http://127.0.0.1:8787/.

Six-hour unattended night shift (no `--fresh`):

```bash
cd testtrust
npm install
npx tsx run-6-hour.ts
```

Or from the repo root in PowerShell:

```powershell
.\scripts\start-the-6-hour-run.ps1
```

---

## Links

- SonarQube Cloud project: https://sonarcloud.io/project/overview?id=Kunal-deadlock_TestTrust
- Demo video: (placeholder)
- License: MIT (see `LICENSE`).
