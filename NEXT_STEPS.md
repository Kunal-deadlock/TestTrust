# Next steps: SonarQube Cloud and Tirion

This file lists what is left to connect before the Night Shift submission, in order.

## Where the project stands (checked 2026-12-21)

Working:

- Dashboard (`dashboard/`): read-only server on port 8787, Live and Demo modes, search, View all, refresh, error + retry. Typecheck and 15 tests pass.
- Agent code (`testtrust/`): typechecks with the Omega SDK types. Fixed this pass: a syntax error in `reporter.ts`, missing imports in `investigator.ts` and `lib/state.ts`, `require(...)` calls inside ES modules, a crash-log index bug in `fixer.ts`, `investigator.ts` and `verifier.ts`, `defineTeam(...)` called with the wrong argument shape in `team.ts`, and the Detector's zero-results parse bug (ANSI-colored Vitest output was not parsed).
- Live `runs/` data is still empty (`queue.json` is `[]`). The Detector will re-run on the next start because it now re-detects when the saved queue is empty.

Not connected yet (the "next" work):

1. SonarQube Cloud project, workflow and gate check.
2. Tirion install, model provider, Vortex (SonarQube checks) and headless use by the Fixer.
3. Several code gaps listed at the end.

---

## Part 1: SonarQube Cloud (step by step)

The dashboard's "SonarQube gate" card reads `sonarGate` from the last verification result. Today `verifier.ts` `checkSonarGate()` is a stub that always returns `PASSED`. The steps below make it real.

### 1. Put the project on GitHub

- Create a public GitHub repository started during the hackathon (default branch `main`) and push this folder. The folder is not a git repository yet.
- The GitHub Actions workflows must be at the repository root, in `.github/workflows/`:
  - `sonar.yml` is already there.
  - `test.yml` is in `target-app/.github/workflows/test.yml`. Move it to `.github/workflows/test.yml` (its steps already use `working-directory: ./target-app`).

### 2. Create the SonarQube Cloud project

1. Sign in at https://sonarcloud.io with GitHub and create (or reuse) the organization. `target-app/sonar-project.properties` sets `sonar.organization=testtrust`; either name the organization `testtrust` or change that line to your organization key.
2. Choose **Import your repository** -> select the GitHub repository -> **Set up** with GitHub Actions.
3. Set the project key to `testtrust-target-app` (matches `sonar-project.properties` and the dashboard card) and the main branch to `main`.
4. In SonarQube Cloud, open **My Account -> Security -> Generate token**, name it e.g. `testtrust-gh`, and copy it.
5. In GitHub, open the repository **Settings -> Secrets and variables -> Actions**, add a new secret `SONAR_TOKEN` with that token. You do not need `SONAR_ORGANIZATION` if the organization stays in `sonar-project.properties`.

### 3. Fix the scan workflow

`.github/workflows/sonar.yml` currently has three problems: the `npx sonarqube-scanner` package is not installed, the scan has `|| true` (failures are hidden), and no tests run for coverage (`lcov.info` is referenced in `sonar-project.properties`).

Use the official action instead. Replace the last step with something like:

```yaml
      - name: Run tests with coverage
        working-directory: ./target-app
        run: npx vitest run --coverage

      - name: Run SonarQube scan
        uses: SonarSource/sonarqube-scan-action@v5
        with:
          projectBaseDir: target-app
        env:
          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
```

Remove `|| true` so a failed scan fails the job. Add `@vitest/coverage-v8` to `target-app` devDependencies if Vitest asks for it.

### 4. Check the gate

Push a commit to `main`, wait for the SonarQube workflow to finish, then check the gate:

```powershell
$headers = @{ Authorization = "Bearer $env:SONAR_TOKEN" }
Invoke-RestMethod -Headers $headers "https://sonarcloud.io/api/qualitygates/project_status?projectKey=testtrust-target-app&branch=main"
```

- `projectStatus.status` is `OK` (pass), `ERROR` (fail) or `NONE` (no analysis yet).
- `projectStatus.conditions` lists each failing condition with `metricKey`, `actualValue`, `comparator` and `errorThreshold`.

Do not change or weaken the default "Sonar way" quality gate: the hackathon rules forbid it.

### 5. Connect the gate to the Verifier

In `testtrust/agents/verifier.ts`, replace the body of `checkSonarGate()` with a real HTTP call:

1. Read `SONAR_TOKEN` from the environment. If it is missing, return `{ status: 'UNKNOWN', conditions: ['SONAR_TOKEN not set'] }` instead of a fake pass.
2. `fetch('https://sonarcloud.io/api/qualitygates/project_status?projectKey=testtrust-target-app&branch=main', { headers: { Authorization: 'Bearer ' + token } })`.
3. Map `OK` -> `PASSED`, `ERROR` -> `FAILED`, anything else -> `UNKNOWN`.
4. Build `conditions` from every condition whose `status` is not `OK`, for example: `` `${metricKey}: ${actualValue} (threshold ${comparator} ${errorThreshold})` ``.
5. Run the scan after each fix (or wait for the CI run) before calling the gate, otherwise you read the previous commit's result.

The dashboard then shows the real gate state and failing conditions without any UI change.

Optional ("Better" tier): let the agents read SonarQube issues and act on them, e.g. `GET https://sonarcloud.io/api/issues/search?componentKeys=testtrust-target-app&branch=main&resolved=false` from the Investigator.

---

## Part 2: Tirion (step by step)

Tirion is Sonar's coding agent. It edits files in the workspace itself. The current Fixer expects a unified diff on stdout and applies it with a simple patch function. That needs to change.

### 1. Install Tirion (Windows)

In PowerShell without administrator rights:

```powershell
$installer = (iwr -UseBasicParsing -ErrorAction Stop 'https://raw.githubusercontent.com/tirioncode/tirion/main/install.ps1').Content; & ([scriptblock]::Create([string] $installer))
```

Open a new terminal, then run:

```powershell
tirion doctor
```

### 2. Connect a model provider

- Run `tirion`, open `/config` (or the settings menu), add a provider profile and its API key (or point it to a local Ollama model).
- For headless/CI runs, put the key in an environment variable named in the provider profile, or write the profile to `%TIRION_HOME%\config\user-settings.toml` / point `TIRION_SETTINGS_PATH` at a settings file. `tirion --prompt` reads the same settings as the app.

### 3. Connect SonarQube (Vortex)

So Tirion follows the project's guidelines and SonarQube checks its edits:

- Terminal: run `tirion vortex setup` or `/config vortex` in a session, choose **SonarQube Cloud** (EU or US), pick the organization, then the project `testtrust-target-app`.
- Headless/CI: set these environment variables instead of saving a setup:
  - `TIRION_VORTEX_TOKEN` (the SonarQube token)
  - `TIRION_VORTEX_CLOUD` (`eu` or `us`)
  - `TIRION_VORTEX_ORGANIZATION`
  - `TIRION_VORTEX_PROJECT=testtrust-target-app`
- Check it: `tirion vortex status` exits 0 only when Vortex is ready.

### 4. Try a headless run

```powershell
tirion --prompt "Fix the flaky timing test in src/flaky-timing.test.ts. Do not skip it or weaken assertions." --cd target-app --access workspace --prompt-permission-mode fail-on-ask --timeout 600 --format result-json
```

- `--cd` picks the workspace, so Tirion edits `target-app/` directly.
- `--access workspace` allows edits and test commands inside the workspace.
- `--prompt-permission-mode fail-on-ask` makes an unattended run exit `1` if it needs a permission nobody can give.
- `--format result-json` returns one JSON object: `final_text`, `outcome`, `session_id`, `usage`.
- Exit codes: `0` done, `1` stopped or failed, `2` bad arguments, `3` unknown session/command, `75` provider connection lost (safe to retry), `130`/`143` cancelled or timed out.

### 5. Change the Fixer to use Tirion correctly

In `testtrust/agents/fixer.ts`:

1. Call Tirion with `--cd <target-app>`, `--access workspace`, `--prompt-permission-mode fail-on-ask`, `--timeout 600`, `--format result-json`. Pass the prompt through a temp file (`--prompt @file`) or stdin to avoid Windows quoting problems.
2. Do not parse a diff from stdout and do not call `applyPatch()`: let Tirion edit the files. To record what changed, snapshot the test/source files before the run and compare (or use `git diff -- target-app` when the repo is under git).
3. Check the exit code and `outcome.status` from the JSON. On failure or no file change, retry up to 3 times and write the same `FixResult` JSON to `runs/fixes/`.
4. Keep the safety rules in the prompt: never delete or skip a test, never weaken assertions, fix production code for real bugs, smallest change.
5. Optional: save `session_id` in the fix result and pass `--resume <session_id>` on the next attempt.
6. Optional: add a deny rule for `git push` in Tirion settings and pass `--allow-network=deny` unless a test needs a host.

### 6. Verify the loop end to end

1. `cd testtrust && npx tsx agents/detector.ts 5` — about 5 suite runs, writes `runs/queue.json` (expect the 8 seeded flaky tests).
2. `npx tsx agents/investigator.ts` — writes `runs/diagnosis/*.json`.
3. `npx tsx agents/fixer.ts` — calls Tirion per test, writes `runs/fixes/*.json`.
4. `npx tsx agents/verifier.ts` — 40 repeats, full suite, real SonarQube gate, writes `runs/verification/*.json`.
5. `npx tsx agents/reporter.ts` — writes `runs/morning-report.md`.
6. Start the dashboard (`cd dashboard && npm start`) and open http://127.0.0.1:8787: Live mode should show the queue, stages, gate result, step log and morning report headline.

---

## Known gaps to close

- `testtrust/lib/omega-runner.ts` is not imported anywhere and does not typecheck against the installed `@future-agi/omega-core` API. Fix or delete it.
- `fixer.ts` `applyPatch()` keeps only hunk lines and can wipe the rest of a file when it writes `newLines`. Remove it when switching to Tirion (step 5).
- `verifier.ts` rollback only sets `rolledBack: true`; it does not restore the previous file contents. Save a copy before a fix and restore it on FAIL.
- `sonar.yml` placement, `|| true`, and missing coverage run (see Part 1, step 3).
- `.agents/skills/` duplicates the Tirion-owned skills that also live in `.tirion/skills/` (`flaky-test-diagnosis`, `verify-fix`). Keep one copy or document why both exist.
- The repository is not under git yet. The submission needs a public GitHub repo with the hackathon commit history and a `LICENSE` file.
