# TestTrust

**AI agents that fix flaky tests overnight.**

[![CI](https://github.com/Kunal-deadlock/TestTrust/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Kunal-deadlock/TestTrust/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-see%20LICENSE-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.18.0-339933?logo=node.js&logoColor=white)](#prerequisites)

TestTrust is a team of Omega agents that finds flaky tests, diagnoses the root
cause, asks Tirion for a minimal fix, verifies the fix with anti-cheat checks,
reads the SonarQube Cloud quality gate, and writes a morning report. It runs
unattended for six hours and resumes after a crash without repeating completed
steps.

> **Dashboard screenshot placeholder:** add a screenshot or GIF at
> `assets/dashboard-screenshot.png`. See [`assets/README.md`](assets/README.md)
> for how to capture it.

## Results

From the recorded six-hour run. Sources: [`runs/morning-report.md`](runs/morning-report.md),
`runs/logs/night-shift.jsonl`, `runs/verification/`, `runs/sonar-gate.json`, and
`runs/report.json`.

| Metric | Result |
| --- | --- |
| Tests in suite | 50 |
| Flaky tests | 4 -> 0 |
| Suite flake rate | 8.0% -> 0.0% |
| Fixed and verified | 4 / 4 (5 repeats each, no anti-cheat violations) |
| Failed | 0 |
| Run cycles | 24 |
| Heartbeats | 69 |
| Active runtime | 6h 0m |
| Interrupted | 194m 54s (3h 14m 54s) |
| Recovery | Resumed at the start of cycle 13; no work repeated |
| SonarQube Cloud gate | PASS (status `OK`), 84.9% coverage, 0 bugs / vulnerabilities / code smells |

### The four flaky tests fixed

| Test | Cause | Fix |
| --- | --- | --- |
| `src/flaky-date-time.test.ts` | date-time | Pin the clock with `vi.useFakeTimers` + `vi.setSystemTime` |
| `src/flaky-randomness.test.ts` | randomness | Seal `Math.random` with `vi.spyOn` |
| `src/flaky-shared-state.test.ts` | shared-state | Reset the shared counter in `beforeEach` |
| `src/flaky-real-bug.test.ts` | real-bug | Fix the off-by-one in `countItems` |

Per-test detail is in [`runs/report.md`](runs/report.md). The recorded run has a
full stop and resume: the worker stopped at 11:15:17 PM, resumed at 2:30:11 AM,
and continued from the start of cycle 13.

## Quickstart

### Prerequisites

- Node.js 22.18.0 or newer and npm (see `.nvmrc`).
- Tirion CLI on `PATH`, or set `TIRION_BIN` to its path. The Fixer calls Tirion
  to apply edits.
- Optional: `SONAR_TOKEN` for the authenticated SonarQube Cloud API. Without
  it, the gate reads public read-only project data for public projects.

### Install

```bash
cd target-app && npm ci
cd ../dashboard && npm ci
cd ../testtrust && npm ci
```

### Environment

[`.env.example`](.env.example) lists the variables that the code reads. Copy it
for reference:

```bash
cp .env.example .env
```

The code reads values from the process environment. Set the values in your
shell, or pass them to the process. `SONAR_TOKEN` is optional. Default values
are safe for a local run.

### Run the dashboard

```bash
cd dashboard
npm run dev
```

Open http://127.0.0.1:8787/. The dashboard is read-only over `runs/`.

### Run the worker

```bash
cd testtrust
npx tsx run-6-hour.ts
```

The default window is six hours. Do not delete `runs/omega-run.json`,
`runs/omega-checkpoint.json`, or `runs/state.json` if you want crash recovery.
For a detached PowerShell window, see [`docs/runbook.md`](docs/runbook.md).

### Run the tests

From the repository root, after installing each package:

```bash
npm run typecheck
npm test
```

Or per package:

```bash
cd target-app && npm run typecheck && npm test
cd ../dashboard && npm run typecheck && npm test
cd ../testtrust && npm test
```

## How it works

```
Detect -> Diagnose -> Fix -> Verify -> Report
```

1. **Detect** runs the `target-app` Vitest suite 10 times per cycle, parses every
   result, and ranks flaky tests in `runs/queue.json`. A test that fails every
   run is flagged as a real bug, not a flake.
2. **Diagnose** classifies each queued test in `runs/diagnosis/` as randomness,
   date-time, shared-state, order, timing, network, race, or real-bug.
3. **Fix** sends a focused prompt to Tirion in build mode. The prompt forbids
   deleting, skipping, or weakening tests. Failed edits are rolled back.
4. **Verify** runs anti-cheat checks (no `.skip`, `.todo`, or `xit`, no trivial
   assertions, tests and assertions must remain), repeats each fixed test five
   times, and writes `runs/verification/`.
5. **Report** writes `runs/report.json` and `runs/report.md` with the flake-rate
   headline, per-test status, anti-cheat flags, and the Sonar gate result.

**Omega** (`@future-agi/omega-core`) runs the agents as one workflow in
`testtrust/lib/night-shift.ts` (`defineWorkflow` + `toolStep` +
`AgentWorkflowRunner`). Omega checkpoints every superstep through
`onCheckpoint`. **Tirion** applies the code edits for the Fixer. The **Sonar
gate** reads the real SonarQube Cloud quality gate and open issue count and
writes `runs/sonar-gate.json`.

### Crash recovery

The worker writes checkpoints after every workflow step to
`runs/omega-checkpoint.json` and keeps crash history in `runs/state.json`.
When the worker starts again:

- If the run is still `running`, it continues the same run ID and moves the end
  time forward by the time the worker was down.
- If a saved Omega checkpoint matches the run ID and cycle, it resumes from the
  checkpoint's `nextNodeIds`. Completed steps are not run again.
- The recovery is logged as `run.resumed`, `recovery.resumed`, and
  `workflow.resumed` in `runs/logs/night-shift.jsonl`.

`scripts/pull-the-plug-test.mjs` proves this with real processes. It starts the
worker, kills it during the Verifier step, restarts it, and checks the logs and
checkpoint. The steps after resume are Verifier, Sonar gate, and Reporter.

## Repository structure

```
assets/       Dashboard screenshot placeholder (add assets/dashboard-screenshot.png)
dashboard/    Read-only dashboard server and UI over runs/
docs/         Architecture notes and runbook
runs/         Recorded run evidence: logs, reports, queue, fixes, verification
scripts/      Start script, demo script, pull-the-plug test
target-app/   50-test Vitest app with seeded flaky tests
testtrust/    Omega workflow, agents, checkpoint helpers, scheduler, tests
.github/      CI workflow, pull request template, issue templates
```

## Docs

- [Architecture](docs/architecture.md): components, data flow, checkpoint and
  resume design, dashboard read-only guarantee, and where `runs/` fits.
- [Runbook](docs/runbook.md): start the worker, monitor heartbeats, check the
  dashboard, resume after a crash, and find reports.
- [Morning report](runs/morning-report.md): executive summary of the recorded
  run.
- [Per-test report](runs/report.md): test results, causes, verification runs,
  and anti-cheat status.
- [Build log](BUILD_LOG.md): chronological record of the build.
- SonarQube Cloud project: https://sonarcloud.io/project/overview?id=Kunal-deadlock_TestTrust
- Demo video: not recorded yet.

## Limitations

- The recorded run fixed 4 flaky tests. `target-app` has 8 seeded flaky
  categories; only 4 actually flipped and entered the queue in that run.
- The Fixer needs Tirion and a configured model provider. Without Tirion, the
  pipeline can still detect and diagnose, but it cannot apply fixes.
- Without `SONAR_TOKEN`, the Sonar gate reads only public project data through
  the unauthenticated API. Authenticated private-project checks are not tested.
- The dashboard is read-only. It cannot start agents, change queue items, or
  edit run artifacts.
- The evidence comes from one Windows run on a small fixture repository. Broader
  repositories and platforms are not tested yet.
- The dashboard screenshot and demo video are not recorded yet.
