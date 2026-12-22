import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const CWD = join(import.meta.dirname, '..');
const RUNS_DIR = join(CWD, '..', 'runs');
const STATE_FILE = join(RUNS_DIR, 'orchestrator-state.json');
const TSX_CLI = join(CWD, 'node_modules', 'tsx', 'dist', 'cli.mjs');

export interface OrchestratorState {
  runId: string;
  startedAt: string;
  completedAt?: string;
  steps: Record<string, 'pending' | 'done' | 'failed'>;
}

export interface StepResult {
  status: number | null;
  error?: Error;
}

export type StepRunner = (script: string) => StepResult;

export interface RunCycleOptions {
  runner?: StepRunner;
  stateFile?: string;
}

export interface RunCliOptions extends RunCycleOptions {
  runsDir?: string;
  maxWaitMs?: number;
}

export const STEPS: { name: string; script: string }[] = [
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

export function saveState(s: OrchestratorState, stateFile = STATE_FILE): void {
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(s, null, 2));
  } catch (err) {
    log(`Warning: could not save orchestrator state: ${(err as Error).message}`);
  }
}

/**
 * Remove artifacts from prior runs so a fresh run never mixes old results with
 * new ones. The detector always writes a new queue; this also clears diagnosis,
 * fixes, verification, sonar gate and reports.
 */
export function clearStaleArtifacts(runsDir = RUNS_DIR): void {
  const targets = [
    join(runsDir, 'queue.json'),
    join(runsDir, 'report.json'),
    join(runsDir, 'report.md'),
    join(runsDir, 'sonar-gate.json'),
    join(runsDir, 'diagnosis'),
    join(runsDir, 'fixes'),
    join(runsDir, 'verification'),
  ];
  for (const target of targets) {
    try {
      if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    } catch (err) {
      log(`Warning: could not clear ${target}: ${(err as Error).message}`);
    }
  }
  log('Cleared stale artifacts from runs/.');
}

export function loadState(fresh: boolean, stateFile = STATE_FILE): OrchestratorState {
  if (!fresh && existsSync(stateFile)) {
    try {
      const s = JSON.parse(readFileSync(stateFile, 'utf8'));
      log(`Resuming run ${s.runId}`);
      return s;
    } catch (err) {
      log(`Could not read orchestrator state (${(err as Error).message}); starting a new run.`);
    }
  }
  const s: OrchestratorState = {
    runId: `run-${Date.now()}`,
    startedAt: new Date().toISOString(),
    steps: Object.fromEntries(STEPS.map((x) => [x.name, 'pending'])),
  };
  saveState(s, stateFile);
  log(`Starting new run ${s.runId}`);
  return s;
}

export function runStep(script: string) {
  return spawnSync(process.execPath, [TSX_CLI, script], { stdio: 'inherit', cwd: CWD });
}

export function runCycle(state: OrchestratorState, options: RunCycleOptions = {}): boolean {
  const runner = options.runner ?? runStep;
  const persist = (s: OrchestratorState) => saveState(s, options.stateFile);
  for (const step of STEPS) {
    if (state.steps[step.name] === 'done') {
      log(`Skip ${step.name} (already done)`);
      continue;
    }
    log(`Running ${step.name}...`);
    let status: number | null = null;
    try {
      const res = runner(step.script);
      if (res.error) log(`${step.name} spawn error: ${res.error.message}`);
      status = res.status;
    } catch (err) {
      log(`${step.name} threw: ${(err as Error).message}`);
    }
    if (status !== 0) {
      state.steps[step.name] = 'failed';
      persist(state);
      log(
        `${step.name} FAILED (exit ${status ?? 'unknown'}). State saved; rerun with no --fresh flag to resume.`,
      );
      return false;
    }
    state.steps[step.name] = 'done';
    persist(state);
    log(`${step.name} done.`);
  }
  state.completedAt = new Date().toISOString();
  persist(state);
  log(`Pipeline complete for run ${state.runId}.`);
  return true;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function runCli(args: string[], options: RunCliOptions = {}): number {
  const freshFlag = args.includes('--fresh');
  const hoursIdx = args.indexOf('--hours');
  const hours = hoursIdx >= 0 ? Number(args[hoursIdx + 1]) : 0;
  const stateFile = options.stateFile ?? STATE_FILE;
  const runsDir = options.runsDir ?? RUNS_DIR;
  const runner = options.runner;

  if (hours > 0) {
    const endAt = Date.now() + hours * 3600_000;
    let cycle = 0;
    while (Date.now() < endAt) {
      cycle++;
      log(`=== long-run mode: cycle ${cycle} ===`);
      clearStaleArtifacts(runsDir);
      const ok = runCycle(loadState(true, stateFile), { runner, stateFile });
      if (!ok) log(`Cycle ${cycle} ended with a failed step; continuing soak loop.`);
      const remaining = endAt - Date.now();
      if (remaining <= 0) break;
      const waitMs = Math.min(options.maxWaitMs ?? 60_000, remaining);
      log(`Sleeping ${Math.round(waitMs / 1000)}s before next cycle...`);
      sleep(waitMs);
    }
    log(`Finished ${hours}h run.`);
    return 0;
  }

  // A run is fresh when --fresh is passed or no saved state exists.
  const fresh = freshFlag || !existsSync(stateFile);
  if (fresh) clearStaleArtifacts(runsDir);
  const ok = runCycle(loadState(freshFlag, stateFile), { runner, stateFile });
  return ok ? 0 : 1;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  process.exit(runCli(process.argv.slice(2)));
}
