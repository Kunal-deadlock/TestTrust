#!/usr/bin/env node
/**
 * Genuine pull-the-plug test for TestTrust.
 *
 * Starts the Omega night-shift worker, waits until it has finished the
 * Detector, Investigator and Fixer steps and is inside the Verifier step,
 * kills the worker process, restarts it, and verifies from the real logs and
 * checkpoint that it resumed from the latest Omega checkpoint without
 * repeating completed steps.
 *
 * Evidence is written to runs/logs/pull-the-plug.log; the structured events
 * stay in runs/logs/night-shift.jsonl.
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPT_DIR, '..');
const TESTTRUST_DIR = join(ROOT, 'testtrust');
const RUNS_DIR = join(ROOT, 'runs');
const LOGS_DIR = join(RUNS_DIR, 'logs');
const NIGHT_LOG = join(LOGS_DIR, 'night-shift.jsonl');
const RUN_FILE = join(RUNS_DIR, 'omega-run.json');
const CHECKPOINT_FILE = join(RUNS_DIR, 'omega-checkpoint.json');
const STATE_FILE = join(RUNS_DIR, 'state.json');
const EVIDENCE_LOG = join(LOGS_DIR, 'pull-the-plug.log');
const TSX_CLI = join(TESTTRUST_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const DURATION_HOURS = Number(process.env.PULL_PLUG_HOURS ?? 0.012);

function log(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  appendFileSync(EVIDENCE_LOG, `${entry}\n`);
  console.log(entry);
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function readEvents(file = NIGHT_LOG) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function startWorker() {
  return spawn(process.execPath, [TSX_CLI, 'run-6-hour.ts'], {
    cwd: TESTTRUST_DIR,
    env: {
      ...process.env,
      NIGHT_SHIFT_HOURS: String(DURATION_HOURS),
      NIGHT_SHIFT_CYCLE_PAUSE_MS: '500',
      NIGHT_SHIFT_HEARTBEAT_MS: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function exited(child) {
  if (child.exitCode !== null) return Promise.resolve({ code: child.exitCode, signal: null });
  return new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
}

export function evaluateRecoveryEvidence(checkpointBefore, events, finalRun, state, runId) {
  const runEvents = events.filter((event) => event.runId === runId);
  const resumed = runEvents.find((event) => event.event === 'workflow.resumed');
  const runResumed = runEvents.find((event) => event.event === 'run.resumed');
  const completed = runEvents.find((event) => event.event === 'run.completed');
  const crashEntry = Array.isArray(state?.crashLog)
    ? state.crashLog.find(
        (entry) =>
          typeof entry.resumedFrom === 'string' &&
          entry.resumedFrom.includes('Omega checkpoint') &&
          entry.resumedFrom.includes(String(checkpointBefore.checkpoint.id)),
      )
    : null;

  const resumedCycle = resumed?.cycle;
  const finishedInResumedCycle = runEvents.filter(
    (event) =>
      event.event === 'omega.workflow.step.finished' &&
      event.cycle === resumedCycle &&
      event.ts > (resumed?.ts ?? ''),
  );
  const completedNodesBeforeCrash = checkpointBefore.checkpoint.completedNodeIds.filter(
    (nodeId) => !['input', 'final'].includes(nodeId),
  );
  const repeatedCompletedNodes = completedNodesBeforeCrash.filter((nodeId) =>
    finishedInResumedCycle.some((event) => event.nodeId === nodeId),
  );

  const checks = {
    resumedFromCheckpoint: Boolean(resumed) && resumed.checkpointId === checkpointBefore.checkpoint.id,
    recoveryLogged: Boolean(runResumed && crashEntry),
    completedWorkNotRepeated: repeatedCompletedNodes.length === 0,
    verifierFinishedAfterResume: finishedInResumedCycle.some((event) => event.nodeId === 'verifier'),
    runCompleted: Boolean(completed) && finalRun?.status === 'completed' && finalRun?.runId === runId,
  };
  return { resumed, crashEntry, resumedCycle, finishedInResumedCycle, repeatedCompletedNodes, checks };
}

async function main() {
  mkdirSync(LOGS_DIR, { recursive: true });
  // Each run of this script writes a fresh readable report of that run.
  writeFileSync(EVIDENCE_LOG, '');

  const existingRun = readJson(RUN_FILE);
  if (existingRun && existingRun.status === 'running' && Date.parse(existingRun.endsAt) > Date.now()) {
    console.error(
      'A night-shift run is already active. Do not interrupt the qualifying 6-hour run; stop it or wait for it to finish.',
    );
    process.exit(2);
  }
  const previousRunId = existingRun?.runId ?? null;
  if (existsSync(CHECKPOINT_FILE)) unlinkSync(CHECKPOINT_FILE);

  log('=== TestTrust pull-the-plug test ===');
  log(`short demo window: ${DURATION_HOURS}h (separate from the 6-hour qualifying run)`);

  // 1. Start a real worker.
  const child = startWorker();
  log(`started worker pid=${child.pid}`);
  let childStderr = '';
  child.stderr.on('data', (chunk) => {
    childStderr += String(chunk);
  });

  // 2. Wait for meaningful completed work and for the in-flight Verifier step.
  const runId = await waitFor(() => {
    const run = readJson(RUN_FILE);
    if (!run || run.status !== 'running' || run.runId === previousRunId) return null;
    if (Date.parse(run.endsAt) <= Date.now()) return null;
    const events = readEvents().filter((event) => event.runId === run.runId);
    const verifierStarted = events.some(
      (event) => event.event === 'omega.workflow.step.started' && event.nodeId === 'verifier',
    );
    return verifierStarted ? run.runId : null;
  }, 180_000, 'detector, investigator and fixer to complete and verifier to start');
  log(`runId=${runId}: detector, investigator and fixer finished; verifier is in progress`);

  // Let the verifier do some real work before the crash.
  await sleep(1500);

  // 3. Pull the plug.
  const checkpointBefore = readJson(CHECKPOINT_FILE);
  const killedAt = new Date().toISOString();
  if (!checkpointBefore?.checkpoint) throw new Error('No checkpoint was saved before the kill');
  child.kill('SIGKILL');
  const firstExit = await exited(child);
  log(`pulled the plug: worker pid=${child.pid} killed at ${killedAt} (exit code ${firstExit.code}, signal ${firstExit.signal})`);
  log(
    `checkpoint before restart: id=${checkpointBefore.checkpoint.id} phase=${checkpointBefore.checkpoint.phase} ` +
      `superstep=${checkpointBefore.checkpoint.superstep} completed=[${checkpointBefore.checkpoint.completedNodeIds.join(', ')}] ` +
      `next=[${checkpointBefore.checkpoint.nextNodeIds.join(', ')}]`,
  );

  // 4. Restart the worker.
  const child2 = startWorker();
  log(`restarted worker pid=${child2.pid}`);
  let secondStderr = '';
  child2.stderr.on('data', (chunk) => {
    secondStderr += String(chunk);
  });
  const secondExit = await waitFor(async () => {
    if (child2.exitCode === null) return null;
    return { code: child2.exitCode };
  }, 300_000, 'restarted worker to finish');
  log(`restarted worker exited with code ${secondExit.code}`);
  if (secondExit.code !== 0) {
    if (secondStderr) log(`worker stderr: ${secondStderr.trim().split(/\r?\n/).slice(-5).join(' | ')}`);
    if (childStderr) log(`first worker stderr: ${childStderr.trim().split(/\r?\n/).slice(-5).join(' | ')}`);
  }

  // 5. Verify the recovery from genuine persisted evidence.
  const events = readEvents().filter((event) => event.runId === runId);
  const finalRun = readJson(RUN_FILE);
  const state = readJson(STATE_FILE);
  const { resumed, crashEntry, resumedCycle, finishedInResumedCycle, repeatedCompletedNodes, checks } =
    evaluateRecoveryEvidence(checkpointBefore, events, finalRun, state, runId);

  log(`workflow.resumed event: ${resumed ? `checkpointId=${resumed.checkpointId} completed=[${resumed.completedNodes?.join(', ')}] next=[${resumed.nextNodes?.join(', ')}]` : 'MISSING'}`);
  log(`crashLog entry: ${crashEntry ? `stoppedAt=${crashEntry.stoppedAt} resumedAt=${crashEntry.resumedAt} resumedFrom=${crashEntry.resumedFrom}` : 'MISSING'}`);
  log(`steps finished after resume in cycle ${resumedCycle}: ${finishedInResumedCycle.map((event) => event.nodeId).join(', ') || 'none'}`);
  log(`completed steps re-run after resume: ${repeatedCompletedNodes.join(', ') || 'none'}`);
  log(`checks: ${JSON.stringify(checks)}`);

  writeFileSync(
    join(LOGS_DIR, 'pull-the-plug.json'),
    JSON.stringify(
      {
        runId,
        killedAt,
        checkpointBeforeRestart: checkpointBefore.checkpoint,
        resumedEvent: resumed ?? null,
        crashEntry: crashEntry ?? null,
        stepsAfterResume: finishedInResumedCycle.map((event) => event.nodeId),
        checks,
        passed: Object.values(checks).every(Boolean),
      },
      null,
      2,
    ),
  );

  const passed = Object.values(checks).every(Boolean);
  log(passed ? 'PULL-THE-PLUG TEST PASSED' : 'PULL-THE-PLUG TEST FAILED');
  process.exit(passed ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    log(`pull-the-plug test error: ${err.message}`);
    process.exit(1);
  });
}
