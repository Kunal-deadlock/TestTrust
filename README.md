# TestTrust

**TestTrust** is a small team of Omega agents that finds flaky tests in a repo,
diagnoses the root cause, fixes them via Tirion, verifies each fix, and leaves a
morning report. It runs unattended for 6+ hours with crash recovery and
checkpointing.

Built for the **TestTrust, Night Shift hackathon** (WeMakeDevs x Sonar x Future AGI).

---

## Repo layout

| Path | Purpose |
|------|---------|
| `/target-app` | Small TypeScript app with 50 tests, including 8 deliberately seeded flaky tests |
| `/testtrust` | The Omega agent system (Detector, Investigator, Fixer, Verifier, Reporter) |
| `/.agents/skills` | Shared skills (Kilo-owned: sonar-gate, morning-report, handoff-protocol) |
| `/.tirion/skills` | Tirion-owned skills (flaky-test-diagnosis, verify-fix) |
| `/runs` | Logs, checkpoints, queue, state, verification results |
| `/scripts` | PowerShell scripts: 6-hour run, pull-the-plug test, demo |
| `BUILD_LOG.md` | Who built what and why, updated after every task |

---

## What it does

1. **Detector (Kilo)** — Runs the test suite N times (also shuffled order), records flip rates, outputs a ranked list of flaky tests.
2. **Investigator (Tirion)** — Reads each flaky test, source, and logs; classifies the root cause using the flaky-test-diagnosis skill.
3. **Fixer (Tirion)** — Calls `tirion --prompt "<task>"` headlessly to patch the test (or production code if it's a real bug). Never deletes/skips tests, never weakens assertions.
4. **Verifier (Tirion)** — Reruns the fixed test 30-50 times, runs the full suite, checks the SonarQube gate. Pass only if all repeats pass and the gate is green. Rolls back and retries (max 3) on failure.
5. **Reporter (Kilo)** — Writes the morning report in Markdown (headline: "Suite flake rate: X% -> Y%"), with optional Slack/Discord webhook.

**Crash recovery**: checkpoint after every step. On restart, loads state and continues from the last checkpoint with no repeated work.

---

## How to run

### Prerequisites
- Node.js 22.18+ (v24.21.0 confirmed)
- Omega CLI: `npm install -g @future-agi/omega`

### Install
```powershell
# From repo root
cd testtrust
npm install
cd ../target-app
npm install
```

### Run the detector (demo)
```powershell
.\scripts\reproduce-the-demo.ps1
```

### Start the 6-hour unattended run
```powershell
.\scripts\start-the-6-hour-run.ps1
```

### Pull-the-plug crash recovery test
```powershell
.\scripts\simulate-pull-the-plug.ps1
```

### Resume after a crash
The system checkpoints after every step. Simply re-run `start-the-6-hour-run.ps1` — it loads `runs/state.json` and resumes from the last completed step.

---

## Seeded flaky tests (honest documentation)

The target-app contains **8 deliberately seeded flaky tests** (documented honestly, not hidden):

| # | File | Cause |
|---|------|-------|
| 1 | `src/flaky-timing.test.ts` | Timing / sleeps (setTimeout race) |
| 2 | `src/flaky-shared-state.test.ts` | Shared state (module-level counter) |
| 3 | `src/flaky-order.test.ts` | Test order dependence (global flag) |
| 4 | `src/flaky-randomness.test.ts` | Randomness (Math.random unseeded) |
| 5 | `src/flaky-date-time.test.ts` | Date/time (Date.now wall clock) |
| 6 | `src/flaky-network.test.ts` | Unmocked network (real fetch) |
| 7 | `src/flaky-race.test.ts` | Async race (Promise.all not awaited) |
| 8 | `src/flaky-real-bug.test.ts` | Real bug (off-by-one in production code) |

All flaky tests are marked with `// SEEDED FLAKY TEST - Category:` comments and listed in this README. Nothing is hidden.

---

## Skills used

| Skill | Path | Owner | Purpose |
|-------|------|-------|---------|
| flaky-test-diagnosis | `/.tirion/skills/flaky-test-diagnosis/` | Tirion | Classify flaky test root causes |
| verify-fix | `/.tirion/skills/verify-fix/` | Tirion | Rerun test 30-50x, full suite, SonarQube gate |
| sonar-gate | `/.agents/skills/sonar-gate/` | Kilo | Check/fix SonarQube issues before merge |
| morning-report | `/.agents/skills/morning-report/` | Kilo | Generate the Markdown morning report |
| handoff-protocol | `/.agents/skills/handoff-protocol/` | Kilo | Kilo/Tirion work split and BUILD_LOG rules |

---

## Omega primitives used

- `runAgent` — single agent execution (Detector, Investigator, Reporter)
- `defineTeam` — team wiring (testtrust/team.ts)
- `runVerifiedTaskTree` — verified fix loop (Verifier, cookbook 50)
- `defineWorkflow` / `AgentWorkflowRunner` — checkpointed workflow (cookbook 39)
- `CommandSubagentRunner` — Fixer calls `tirion --prompt` headlessly (cookbook 52)
- `omega durable-task due-run` + `omega worker` — nightly scheduling (cookbook 41)

Packages installed exactly as official docs: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. Nothing from the `@omega` scope.

---

## Kilo vs Tirion split

**Kilo Code** — Repo scaffolding, target-app, Detector, Reporter, crash-recovery/checkpoint, SonarQube/GitHub setup, scripts, README.

**Tirion** — Investigator, Fixer, Verifier, Omega team wiring, every runtime fix via `tirion --prompt`, final integration, demo build.

Tirion's share of commits and core logic is equal to or larger than Kilo's. Every commit message starts with `[kilo]` or `[tirion]`.

---

## SonarQube Cloud

A SonarQube Cloud project (`testtrust-target-app`) is connected. The quality gate must PASS on `main` before any change is merged. The `sonar-gate` skill checks the gate after each push.

CI workflows: `.github/workflows/test.yml` and `.github/workflows/sonar.yml`.

---

## Morning report

Generated at `runs/morning-report.md` after each run. Format:
- Headline: `Suite flake rate: X% -> Y%`
- Flaky tests found (flip rates before/after)
- Fixed / failed / quarantined with reasons
- Crashes and recoveries
- Final SonarQube gate status
- "Needs you" items

Optional Slack/Discord webhook via `WEBHOOK_URL` env var.

---

## Crash recovery

Checkpoint after every step (detected, diagnosed, fix-applied, verified, merged). State persisted to `runs/state.json`. Each step is idempotent. On restart, the system logs recoveries explicitly, e.g. "03:12 stopped, 03:13 resumed from verify step of test X".

---

## License

This project is licensed under the [MIT License](LICENSE).
