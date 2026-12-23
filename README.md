# TestTrust

**AI agents that fix flaky tests overnight.**

[![CI](https://github.com/Kunal-deadlock/TestTrust/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Kunal-deadlock/TestTrust/actions/workflows/ci.yml)
[![SonarQube Gate](https://sonarcloud.io/api/project_badges/measure?project=Kunal-deadlock_TestTrust&metric=alert_status)](https://sonarcloud.io/project/overview?id=Kunal-deadlock_TestTrust)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

TestTrust is a team of Omega agents that finds flaky tests, diagnoses the root
cause, asks Tirion for a minimal fix, verifies the fix with anti-cheat checks,
reads the SonarQube Cloud quality gate, and writes a morning report. It runs
unattended for six hours and resumes after a crash without repeating completed
steps.

![TestTrust workflow showing overnight flaky test detection, investigation, automated fixes, verification, and rollback.](docs/assets/testtrust-workflow.png)

## Why flaky tests matter

Flaky tests erode trust in the test suite: a red build may mean a real bug or
just noise, so teams stop acting on failures. TestTrust removes that noise by
detecting unstable tests, fixing their root cause, and verifying the fix across
repeated runs before reporting.

## How TestTrust works

The pipeline runs one cycle every 15 minutes for six hours:

```
detect -> investigate -> fix -> verify -> report
```

1. **Detect** runs the `target-app` Vitest suite 10 times per cycle, parses
   every result, and ranks flaky tests in `runs/queue.json`. A test that fails
   every run is flagged as a real bug, not a flake.
2. **Investigate** classifies each queued test in `runs/diagnosis/` as
   randomness, date-time, shared-state, order, timing, network, race, or
   real-bug.
3. **Fix** sends a focused prompt to Tirion in build mode. The prompt forbids
   deleting, skipping, or weakening tests. Failed edits are rolled back.
4. **Verify** runs anti-cheat checks (no `.skip`, `.todo`, or `xit`, no
   trivial assertions, tests and assertions must remain), repeats each fixed
   test five times, and writes `runs/verification/`.
5. **Report** writes `runs/report.json` and `runs/report.md` with the
   flake-rate headline, per-test status, anti-cheat flags, and the Sonar gate
   result.

## Architecture

- **Omega** (`@future-agi/omega-core`) runs the agents as one workflow in
  `testtrust/lib/night-shift.ts` (`defineWorkflow` + `toolStep` +
  `AgentWorkflowRunner`) and checkpoints every superstep through
  `onCheckpoint`.
- **Tirion** applies the code edits for the Fixer.
- **SonarQube Cloud** provides the quality gate and open issue count, written
  to `runs/sonar-gate.json`.
- The dashboard (`dashboard/`) is read-only over `runs/`.

See [docs/architecture.md](docs/architecture.md) for the full component and
data-flow design.

## Verified results

| Metric | Result |
| --- | --- |
| Tests in suite | 50 |
| Flaky tests fixed | 4 |
| Stable tests | 46 |
| Suite flake rate | 8.0% -> 0.0% |
| Dashboard test coverage | 96.81% |
| SonarQube new-code coverage | 84.9% |
| SonarQube gate | PASS |
| SonarQube issues | 0 bugs / 0 vulnerabilities / 0 code smells |
| Unattended run | 6 hours |
| Crash resume | verified |

The four flaky tests fixed:

| Test | Cause | Fix |
| --- | --- | --- |
| `src/flaky-date-time.test.ts` | date-time | Pin the clock with `vi.useFakeTimers` + `vi.setSystemTime` |
| `src/flaky-randomness.test.ts` | randomness | Seal `Math.random` with `vi.spyOn` |
| `src/flaky-shared-state.test.ts` | shared-state | Reset the shared counter in `beforeEach` |
| `src/flaky-real-bug.test.ts` | real-bug | Fix the off-by-one in `countItems` |

Per-test detail is in [runs/report.md](runs/report.md). The recorded run has a
full stop and resume: the worker stopped at 11:15:17 PM, resumed at 2:30:11 AM,
and continued from the start of cycle 13. See [runs/morning-report.md](runs/morning-report.md).

## Quick start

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
npm run run
```

The default window is six hours. Do not delete `runs/omega-run.json`,
`runs/omega-checkpoint.json`, or `runs/state.json` if you want crash recovery.
For a detached PowerShell window, see [docs/runbook.md](docs/runbook.md).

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

## Repository layout

```
assets/       Dashboard screenshot placeholder
dashboard/    Read-only dashboard server and UI over runs/
docs/         Architecture notes, runbook, and demo script
runs/         Recorded run evidence (read-only)
runs_backup/  Backup copy of run artifacts
scripts/      Start script, demo script, and pull-the-plug test
target-app/   50-test Vitest app with seeded flaky tests
testtrust/    Omega workflow, agents, checkpoint helpers, scheduler, tests
.github/      CI workflow, pull request template, and issue templates
```

## Demo

- Demo video: not recorded yet (placeholder).
- Demo script outline: [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).
- Morning report: [runs/morning-report.md](runs/morning-report.md).

## Rubric mapping

| Category | Points | Evidence |
| --- | --- | --- |
| Tirion + SonarQube | 25 | Fixer calls Tirion in build mode; Sonar gate reads the real SonarQube Cloud gate; `runs/sonar-gate.json` shows PASS, 84.9% coverage, 0 issues |
| Omega | 25 | Workflow in `testtrust/lib/night-shift.ts` (`defineWorkflow` + `toolStep` + `AgentWorkflowRunner`); checkpoints via `onCheckpoint`; `runs/omega-checkpoint.json` |
| Integration | 20 | Detect -> investigate -> fix -> verify -> report loop; dashboard reads `runs/`; CI workflow in `.github/workflows/ci.yml` |
| Real-team unattended viability | 20 | 6-hour unattended run; crash resume verified; heartbeats and morning report recorded |
| Demo video | 10 | Demo script outline in `docs/DEMO_SCRIPT.md`; demo video not recorded yet |

## Safety and reproducibility

- `runs/` is preserved as read-only evidence. Do not edit, move, delete, or
  regenerate files under `runs/`.
- Do not pass `--fresh` during demos; it would discard the recorded run state.
- The dashboard is read-only over `runs/`.
- Commands are the scripts defined in `package.json`.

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
