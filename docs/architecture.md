# Architecture

TestTrust has three parts: a worker that runs an Omega workflow, a read-only
dashboard that shows the run, and a `runs/` directory that stores evidence.

## Components

### Worker (`testtrust/`)

| Component | File | Role |
| --- | --- | --- |
| Night-shift workflow | `lib/night-shift.ts` | Defines and runs the Omega workflow. Manages the run window, cycles, heartbeats, checkpoints, and resume. |
| Checkpoint store | `lib/checkpoint.ts` | Loads and saves `runs/state.json` with an atomic write-then-rename pattern. |
| Detector | `agents/detector.ts` | Runs the `target-app` suite repeatedly, parses results, ranks flaky tests, and writes `runs/queue.json`. |
| Investigator | `agents/investigator.ts` | Classifies each queued test and writes `runs/diagnosis/<test>.json`. |
| Fixer | `agents/fixer.ts` | Calls Tirion in build mode, applies edits, checks the target test, rolls back on failure, and writes `runs/fixes/<test>.json`. |
| Verifier | `agents/verifier.ts` | Runs anti-cheat checks, repeats each fixed test five times, rolls back unstable edits, and writes `runs/verification/<test>.json`. |
| Sonar gate | `agents/sonar-gate.ts` | Reads the SonarQube Cloud quality gate and open issue count, then writes `runs/sonar-gate.json`. |
| Reporter | `agents/reporter.ts` | Writes `runs/report.json` and `runs/report.md`. |
| Scheduler | `scheduler.ts` | Uses the Omega durable-task CLI for nightly scheduling. |
| Entry point | `run-6-hour.ts` | Calls `runNightShift()`. |

`target-app/` is the fixture under test. It has 50 Vitest tests, including 8
seeded flaky categories. `scripts/` contains the start script, the demo script,
and the pull-the-plug test.

### Dashboard (`dashboard/`)

| Component | File | Role |
| --- | --- | --- |
| HTTP server | `src/server.ts` | Serves the UI, `/api/snapshot`, `/api/live`, `/health`, and two Markdown reports read from `runs/`. |
| Snapshot builder | `src/snapshot.ts` | Reads files in `runs/` and builds one snapshot object for the UI. |
| Parsers | `src/parse.ts` | Parses state, queue, diagnosis, fix, verification, step log, and report data. |
| UI | `public/index.html` | Renders the timeline, heartbeat chart, test list, Sonar card, and report links. |
| Tests | `src/parse.test.ts` | Unit tests for the parsers and snapshot data. |

### Shared services

- **Omega** (`@future-agi/omega-core`) runs the workflow steps and calls
  `onCheckpoint` after every superstep.
- **Tirion** is the coding agent that edits files for the Fixer.
- **SonarQube Cloud** provides the quality gate and open issue count.

## Data flow

```
target-app tests
      |
      v
  Detector  --> runs/queue.json
      |
      v
 Investigator --> runs/diagnosis/*.json
      |
      v
   Fixer (Tirion) --> target-app/src/* + runs/fixes/*.json
      |
      v
  Verifier --> runs/verification/*.json
      |
      v
 Sonar gate --> runs/sonar-gate.json
      |
      v
  Reporter --> runs/report.json + runs/report.md

Dashboard reads runs/ (only) --> /api/snapshot --> index.html
```

The workflow steps are:

```
input -> detector -> investigator -> fixer -> verifier -> sonarGate -> reporter -> final
```

The loop repeats every 15 minutes for six hours. A heartbeat is written every
five minutes during the sleep between cycles. Each event is appended to
`runs/logs/night-shift.jsonl` as one JSON object per line, and a summary line is
appended to `runs/logs/step-log.txt`.

## Checkpoint and resume design

The worker keeps two kinds of state:

1. **Run state** (`runs/omega-run.json`): run ID, start time, end time, target
   hours, iteration, and status (`running` or `completed`).
2. **Omega checkpoint** (`runs/omega-checkpoint.json`): the latest workflow
   checkpoint from `AgentWorkflowRunner.onCheckpoint`. It stores `runId`,
   `cycle`, `workflowId`, `workflowRunId`, `savedAt`, and the Omega checkpoint
   (`id`, `phase`, `superstep`, `completedNodeIds`, `nextNodeIds`).

Both files are written to a temporary file and renamed into place, so a kill
during a write does not leave a corrupt file. `runs/state.json` also uses the
same atomic write pattern and stores `crashLog`, step progress, completed and
failed tests, attempts, and quarantined tests.

### Startup and resume

On start, `runNightShift()` calls `loadOrCreateRun()`:

- If `runs/omega-run.json` has status `running` and `endsAt` is in the future,
  the worker reuses the run and logs `run.resumed`.
- If `endsAt` is in the past, the worker extends `endsAt` by the downtime
  measured from the last log event. The same run ID continues.
- If no active run exists, a new run starts and writes fresh state.

Then `loadSavedCheckpoint()` accepts a checkpoint only when all of these hold:

- the checkpoint's `runId` matches the active run,
- the checkpoint's `cycle` matches the current iteration,
- the checkpoint phase is not `finished`,
- `nextNodeIds` is not empty.

When a checkpoint is accepted, `runCycle()` logs `workflow.resumed` and calls
`runner.resume(workflow, { input }, { checkpoint })`. Omega runs only the nodes
in `nextNodeIds` and later nodes; completed steps are not repeated. When a cycle
succeeds, the saved checkpoint is cleared. The crash is recorded in
`runs/state.json` (`crashLog`) and in the log as `run.resumed` and
`recovery.resumed`.

In the recorded run, the worker stopped at 11:15:17 PM and resumed at 2:30:11 AM.
It resumed at the start of cycle 13, with 194m 54s of interrupted time and no
repeated work. `scripts/pull-the-plug-test.mjs` tests the mid-cycle path: it
kills the worker while the Verifier step is running, restarts it, and checks
that the resumed workflow starts from the saved checkpoint and does not rerun
the completed Detector, Investigator, or Fixer steps.

## Dashboard read-only guarantee

The dashboard server (`dashboard/src/server.ts`) is read-only by construction:

- It imports only `readFileSync` and `statSync` from `node:fs`. It has no write
  functions, no delete functions, and no shell calls.
- `handle()` accepts only `GET` and `HEAD`. Every other method returns
  `405 Dashboard is read-only`.
- The routes are read-only: `/api/snapshot`, `/api/live`, `/health`, static
  files from `dashboard/public/`, and two fixed Markdown documents from
  `runs/` (`morning-report.md` and `report.md`). There is no mutation endpoint.
- The only files the server reads from `runs/` are the fixed names in
  `RUN_DOCS` and the snapshot inputs read by `loadSnapshot()`. Relative paths
  for static files are checked so they cannot escape `public/`.
- The server listens on `127.0.0.1` by default, not on all interfaces.

The UI only calls `GET /api/snapshot`. It cannot start agents, change a queue
item, or edit evidence.

## Where `runs/` fits

`runs/` is the evidence store and the contract between the worker and the
dashboard.

```
runs/
  morning-report.md       Executive summary (created for the final recorded run)
  report.md               Per-test report written by the Reporter
  report.json             Machine-readable report written by the Reporter
  sonar-gate.json         Latest SonarQube Cloud gate result
  queue.json              Ranked flaky tests from the Detector
  state.json              Worker state and crashLog
  omega-run.json          Active or completed run window
  omega-checkpoint.json   Latest Omega checkpoint (local, gitignored)
  diagnosis/              One JSON file per diagnosed test
  fixes/                  One JSON file per fix attempt
  verification/           One JSON file per verified test
  logs/
    night-shift.jsonl     Structured event log (one JSON object per line)
    step-log.txt          Human-readable event summary (local, gitignored)
    detector.log, fixer.log, investigator.log, verifier.log
    pull-the-plug.log, pull-the-plug.json (local, gitignored)
```

`runs/` files are an audit record. Do not edit them by hand. New evidence comes
from running the agents. Local-only files such as checkpoints and
pull-the-plug logs are gitignored; the recorded report files and structured
logs are tracked.
