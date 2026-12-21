import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CWD = join(import.meta.dirname, '..');
const RUNS_DIR = join(CWD, '..', 'runs');
const STATE_FILE = join(RUNS_DIR, 'orchestrator-state.json');

interface OrchestratorState {
  runId: string;
  startedAt: string;
  completedAt?: string;
  steps: Record<string, 'pending' | 'done' | 'failed'>;
}

const STEPS: { name: string; script: string }[] = [
  { name: 'detector', script: 'agents/detector.ts' },
  { name: 'investigator', script: 'agents/investigator.ts' },
  { name: 'fixer', script: 'agents/fixer.ts' },
  { name: 'verifier', script: 'agents/verifier.ts' },
  { name: 'sonar-gate', script: 'agents/sonar-gate.ts' },
  { name: 'reporter', script: 'agents/reporter.ts' },
];

function log(msg: string): void {
  process.stdout.write(`[orchestrator] ${msg}\n`);
}

function saveState(s: OrchestratorState): void {
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

function loadState(fresh: boolean): OrchestratorState {
  if (!fresh && existsSync(STATE_FILE)) {
    try {
      const s = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
      log(`Resuming run ${s.runId}`);
      return s;
    } catch {}
  }
  const s: OrchestratorState = {
    runId: `run-${Date.now()}`,
    startedAt: new Date().toISOString(),
    steps: Object.fromEntries(STEPS.map((x) => [x.name, 'pending'])),
  };
  saveState(s);
  log(`Starting new run ${s.runId}`);
  return s;
}

function runCycle(state: OrchestratorState): boolean {
  for (const step of STEPS) {
    if (state.steps[step.name] === 'done') {
      log(`Skip ${step.name} (already done)`);
      continue;
    }
    log(`Running ${step.name}...`);
    const res = spawnSync('npx', ['tsx', step.script], { stdio: 'inherit', cwd: CWD, shell: true });
    if (res.status !== 0) {
      state.steps[step.name] = 'failed';
      saveState(state);
      log(`${step.name} FAILED (exit ${res.status}). State saved; rerun to resume.`);
      return false;
    }
    state.steps[step.name] = 'done';
    saveState(state);
    log(`${step.name} done.`);
  }
  state.completedAt = new Date().toISOString();
  saveState(state);
  log(`Pipeline complete for run ${state.runId}.`);
  return true;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function main(): void {
  const args = process.argv.slice(2);
  const fresh = args.includes('--fresh');
  const hoursIdx = args.indexOf('--hours');
  const hours = hoursIdx >= 0 ? Number(args[hoursIdx + 1]) : 0;

  if (hours > 0) {
    const endAt = Date.now() + hours * 3600_000;
    let cycle = 0;
    while (Date.now() < endAt) {
      cycle++;
      log(`=== long-run mode: cycle ${cycle} ===`);
      runCycle(loadState(true));
      const remaining = endAt - Date.now();
      if (remaining <= 0) break;
      const waitMs = Math.min(60_000, remaining);
      log(`Sleeping ${Math.round(waitMs / 1000)}s before next cycle...`);
      sleep(waitMs);
    }
    log(`Finished ${hours}h run.`);
    return;
  }

  const ok = runCycle(loadState(fresh));
  process.exit(ok ? 0 : 1);
}

main();
