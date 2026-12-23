# Runbook

How to start the worker, monitor it, check the dashboard, resume after a crash,
and find the reports.

## Before you start

Install dependencies once:

```bash
cd target-app && npm ci
cd ../dashboard && npm ci
cd ../testtrust && npm ci
```

Check that Tirion is available (`TIRION_BIN` or the default per-user install
path). See `.env.example` for the environment variables the code reads.

Do not delete files in `runs/` between starts. They hold the checkpoint, the
run window, and the evidence needed for resume.

## Start the worker

### Foreground

```powershell
Set-Location testtrust
npx tsx run-6-hour.ts
```

### Detached PowerShell window

Use `Start-Process` so the worker keeps running on its own:

```powershell
$repo = "C:\path\to\TestTrust"
Start-Process powershell -ArgumentList '-NoExit','-Command',"Set-Location '$repo\testtrust'; npx tsx run-6-hour.ts"
```

The default window is 6 hours. `NIGHT_SHIFT_HOURS`,
`NIGHT_SHIFT_CYCLE_PAUSE_MS`, and `NIGHT_SHIFT_HEARTBEAT_MS` override the
defaults. Keep the defaults for a qualifying overnight run.

If an active run already exists, the worker continues that run instead of
starting a new one. If you want a new run after a completed run, just start the
worker again.

## Monitor heartbeats

The run window is in `runs/omega-run.json`:

```powershell
Get-Content runs/omega-run.json
```

Look for `status`, `iteration`, `startedAt`, and `endsAt`.

Recent events are in `runs/logs/night-shift.jsonl`:

```powershell
Get-Content runs/logs/night-shift.jsonl -Tail 20
```

Count heartbeats and check the last one:

```powershell
(Select-String -Path runs/logs/night-shift.jsonl -Pattern '"event":"heartbeat"').Count
Select-String -Path runs/logs/night-shift.jsonl -Pattern '"event":"heartbeat"' | Select-Object -Last 1
```

Each heartbeat has `ts`, `cycle`, `elapsedMs`, and `remainingMs`. During the
six-hour run, a heartbeat is written every five minutes while the worker waits
between cycles. A readable summary is in `runs/logs/step-log.txt` (local,
gitignored) and in `runs/logs/detector.log`, `fixer.log`,
`investigator.log`, and `verifier.log`.

## Check the dashboard

Start it:

```powershell
Set-Location dashboard
npm run dev
```

Open http://127.0.0.1:8787/. On another terminal, check health:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health
```

The response is `ok` with `write: false`. The dashboard reads `runs/` and never
writes to it. The bottom bar links to `/runs/morning-report.md`, and the test
detail links to `/runs/report.md`.

Useful dashboard variables (all optional):

- `PORT` (default `8787`) and `HOST` (default `127.0.0.1`)
- `RUNS_DIR` (default `../runs` from `dashboard/`)
- `SUITE_SIZE` (default `50`), `TARGET_HOURS` (default `6`), `GIT_BRANCH`

## Resume after a crash

1. Check the logs and files in `runs/` to confirm what was running. Do not
   delete `runs/omega-run.json`, `runs/omega-checkpoint.json`, or
   `runs/state.json`.
2. Start the worker again with the same command:

   ```powershell
   Set-Location testtrust
   npx tsx run-6-hour.ts
   ```

3. The worker finds the active run, extends the end time by the downtime, and
   logs `run.resumed` and `recovery.resumed`.
4. If a saved Omega checkpoint matches the run ID and cycle, the worker logs
   `workflow.resumed` and continues from `nextNodeIds`. Completed steps are not
   repeated. If no checkpoint exists, it continues from the start of the current
   cycle.
5. Check the recovery:

   ```powershell
   Select-String -Path runs/logs/night-shift.jsonl -Pattern 'run.resumed|recovery.resumed|workflow.resumed' | Select-Object -Last 6
   Get-Content runs/state.json
   ```

   `state.json` contains the `crashLog` entries with `stoppedAt`, `resumedAt`,
   and `resumedFrom`.

The pull-the-plug test proves this path with real processes:

```powershell
Set-Location testtrust && npx tsx ../scripts/pull-the-plug-test.mjs
```

Run it only when no qualifying run is active. It starts its own short worker,
kills it during the Verifier step, restarts it, and writes checks to
`runs/logs/pull-the-plug.log` and `runs/logs/pull-the-plug.json` (both local
and gitignored).

## Where reports land

| File | Written by | Contents |
| --- | --- | --- |
| `runs/report.md` | Reporter | Per-test results, causes, verification runs, anti-cheat status, Sonar gate |
| `runs/report.json` | Reporter | Machine-readable version of the report |
| `runs/morning-report.md` | Executive summary | Run facts, totals, Sonar gate, provenance, link to `report.md` |
| `runs/sonar-gate.json` | Sonar gate agent | Gate status, coverage condition, open issue count |
| `runs/verification/*.json` | Verifier | Repeat runs, anti-cheat result, full-suite result per test |
| `runs/diagnosis/*.json` | Investigator | Root cause and evidence per test |
| `runs/fixes/*.json` | Fixer | Changed files, attempts, and status per test |
| `runs/queue.json` | Detector | Ranked flaky tests for the current queue |

The dashboard shows the report headline and links to the full reports. Do not
edit any of these files by hand; they are the run evidence.
