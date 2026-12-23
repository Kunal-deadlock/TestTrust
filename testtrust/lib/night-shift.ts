import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStreamEvent,
} from '@future-agi/omega-core';
import { detectFlakyTests } from '../agents/detector';
import { investigateFlakyTests } from '../agents/investigator';
import { fixAllDiagnosed } from '../agents/fixer';
import { verifyAll } from '../agents/verifier';
import { generateMorningReport } from '../agents/reporter';
import { runSonarGate } from '../agents/sonar-gate';
import { createInitialState, loadCheckpoint, saveCheckpoint } from './checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');

const DEFAULT_HOURS = 6;
const DEFAULT_CYCLE_PAUSE_MS = 15 * 60 * 1000;
const DEFAULT_HEARTBEAT_MS = 5 * 60 * 1000;
const DETECT_REPEATS = 10;

interface NightRun {
  runId: string;
  startedAt: string;
  endsAt: string;
  targetHours: number;
  iteration: number;
  status: 'running' | 'completed';
  updatedAt: string;
  completedAt?: string;
}

interface SavedCheckpoint {
  runId: string;
  cycle: number;
  workflowId: string;
  workflowRunId: string;
  savedAt: string;
  checkpoint: AgentWorkflowCheckpoint;
}

interface NightShiftOptions {
  hours?: number;
  cyclePauseMs?: number;
  heartbeatMs?: number;
  runsDir?: string;
}

interface NightShiftPaths {
  runsDir: string;
  logsDir: string;
  nightLog: string;
  stepLog: string;
  runFile: string;
  checkpointFile: string;
}

function pathsFor(runsDir = RUNS_DIR): NightShiftPaths {
  const logsDir = join(runsDir, 'logs');
  return {
    runsDir,
    logsDir,
    nightLog: join(logsDir, 'night-shift.jsonl'),
    stepLog: join(logsDir, 'step-log.txt'),
    runFile: join(runsDir, 'omega-run.json'),
    checkpointFile: join(runsDir, 'omega-checkpoint.json'),
  };
}

function ensureDirs(paths: NightShiftPaths): void {
  mkdirSync(paths.runsDir, { recursive: true });
  mkdirSync(paths.logsDir, { recursive: true });
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * Append one structured event to runs/logs/night-shift.jsonl and a readable
 * line to runs/logs/step-log.txt (the dashboard reads step-log.txt).
 */
function logEvent(
  event: string,
  fields: Record<string, unknown> = {},
  paths: NightShiftPaths = pathsFor(),
): void {
  const ts = new Date().toISOString();
  const entry = { ts, event, ...fields };
  try {
    appendFileSync(paths.nightLog, `${JSON.stringify(entry)}\n`);
  } catch {}
  const summaryKeys = ['runId', 'cycle', 'nodeId', 'status', 'checkpointId', 'nextNodes', 'message', 'error'];
  const summary = summaryKeys
    .filter((key) => fields[key] !== undefined)
    .map((key) => `${key}=${typeof fields[key] === 'string' ? fields[key] : JSON.stringify(fields[key])}`)
    .join(' ');
  const line = `[${ts}] [night] ${event}${summary ? ` ${summary}` : ''}\n`;
  try {
    appendFileSync(paths.stepLog, line);
  } catch {}
  process.stdout.write(line);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastLogTimestamp(paths: NightShiftPaths): string | null {
  try {
    if (!existsSync(paths.nightLog)) return null;
    const lines = readFileSync(paths.nightLog, 'utf8').trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]) as { ts?: string };
        if (parsed.ts) return parsed.ts;
      } catch {
        // skip malformed line
      }
    }
  } catch {}
  return null;
}

function loadOrCreateRun(hours: number, paths: NightShiftPaths): { run: NightRun; resumed: boolean; windowExtendedMs: number } {
  if (existsSync(paths.runFile)) {
    try {
      const existing = JSON.parse(readFileSync(paths.runFile, 'utf8')) as NightRun;
      const now = Date.now();
      if (existing && typeof existing.runId === 'string' && existing.status === 'running') {
        const endsAtMs = Date.parse(existing.endsAt);
        if (endsAtMs > now) {
          return { run: existing, resumed: true, windowExtendedMs: 0 };
        }
        // The six-hour window ran out while the worker was dead. Continue the
        // same run id and move the end time forward by the time the worker was
        // not running, so the paused time is not counted as run time.
        const lastTs = lastLogTimestamp(paths);
        const stoppedMs = lastTs ? Date.parse(lastTs) : endsAtMs;
        const downMs = Number.isFinite(stoppedMs) ? Math.max(0, now - stoppedMs) : 0;
        existing.endsAt = new Date(endsAtMs + downMs).toISOString();
        existing.updatedAt = new Date(now).toISOString();
        writeAtomic(paths.runFile, JSON.stringify(existing, null, 2));
        return { run: existing, resumed: true, windowExtendedMs: downMs };
      }
    } catch {
      // fall through and start a new run
    }
  }
  const now = Date.now();
  const run: NightRun = {
    runId: `night-${now}`,
    startedAt: new Date(now).toISOString(),
    endsAt: new Date(now + hours * 3600_000).toISOString(),
    targetHours: hours,
    iteration: 0,
    status: 'running',
    updatedAt: new Date(now).toISOString(),
  };
  writeAtomic(paths.runFile, JSON.stringify(run, null, 2));
  return { run, resumed: false, windowExtendedMs: 0 };
}

function saveRun(run: NightRun, paths: NightShiftPaths): void {
  run.updatedAt = new Date().toISOString();
  writeAtomic(paths.runFile, JSON.stringify(run, null, 2));
}

function loadSavedCheckpoint(run: NightRun, paths: NightShiftPaths): SavedCheckpoint | null {
  if (!existsSync(paths.checkpointFile)) return null;
  try {
    const saved = JSON.parse(readFileSync(paths.checkpointFile, 'utf8')) as SavedCheckpoint;
    if (!saved?.checkpoint || saved.runId !== run.runId || saved.cycle !== run.iteration) return null;
    if (saved.checkpoint.phase === 'finished') return null;
    if (!saved.checkpoint.nextNodeIds || saved.checkpoint.nextNodeIds.length === 0) return null;
    return saved;
  } catch {
    return null;
  }
}

function clearSavedCheckpoint(paths: NightShiftPaths): void {
  try {
    if (existsSync(paths.checkpointFile)) unlinkSync(paths.checkpointFile);
  } catch {}
}

/**
 * Record an interruption in runs/state.json so the dashboard crash timeline
 * and the run log both show the stop and the resume.
 */
function recordRecovery(
  run: NightRun,
  resumedFrom: string,
  lastEventBeforeRestart: string | null | undefined,
  paths: NightShiftPaths,
): void {
  const nowIso = new Date().toISOString();
  const state = loadCheckpoint(paths.runsDir) ?? createInitialState(run.runId);
  if (!state.crashLog) state.crashLog = [];
  const stoppedAt = lastEventBeforeRestart ?? state.updatedAt ?? nowIso;
  state.crashLog.push({ stoppedAt, resumedAt: nowIso, resumedFrom });
  state.updatedAt = nowIso;
  saveCheckpoint(paths.runsDir, state);
  logEvent('recovery.resumed', {
    runId: run.runId,
    stoppedAt,
    resumedAt: nowIso,
    resumedFrom,
    message: 'worker restarted and resumed from the persisted checkpoint',
  }, paths);
}

function logOmegaEvent(
  event: AgentWorkflowStreamEvent,
  runId: string,
  cycle: number,
  paths: NightShiftPaths,
): void {
  if (event.kind === 'workflow.model.stream') return;
  if (event.kind === 'workflow.checkpointed') return; // logged with the saved checkpoint
  const fields: Record<string, unknown> = {
    runId,
    cycle,
    workflowId: event.workflowId,
    workflowRunId: event.workflowRunId,
    superstep: event.superstep,
  };
  if (event.nodeId) fields.nodeId = event.nodeId;
  if (event.error) fields.error = event.error;
  logEvent(`omega.${event.kind}`, fields, paths);
}

function createAgentTools() {
  const detector = tool({
    name: 'detector',
    description:
      'Detector agent: runs the target-app suite repeatedly, parses every test result, computes flip rates and writes runs/queue.json.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const queue = await detectFlakyTests(DETECT_REPEATS);
      return { agent: 'detector', queued: queue.length, testIds: queue.map((item) => item.testId) };
    },
  });

  const investigator = tool({
    name: 'investigator',
    description:
      'Investigator agent: classifies the root cause of each queued flaky test and writes runs/diagnosis/.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const diagnoses = await investigateFlakyTests();
      return { agent: 'investigator', diagnosed: diagnoses.length };
    },
  });

  const fixer = tool({
    name: 'fixer',
    description:
      'Fixer agent: asks Tirion for a minimal edit for each diagnosis, verifies it and rolls back on failure.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const fixes = await fixAllDiagnosed();
      return {
        agent: 'fixer',
        total: fixes.length,
        fixed: fixes.filter((fix) => fix.status === 'fixed').length,
      };
    },
  });

  const verifier = tool({
    name: 'verifier',
    description:
      'Verifier agent: applies anti-cheat checks, repeats each fixed test, rolls back unstable edits and writes runs/verification/.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const verifications = await verifyAll();
      return {
        agent: 'verifier',
        total: verifications.length,
        verified: verifications.filter((item) => item.status === 'verified').length,
      };
    },
  });

  const sonarGate = tool({
    name: 'sonar_gate',
    description:
      'Sonar gate agent: reads the SonarQube Cloud quality gate and the open issue count and writes runs/sonar-gate.json.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const outcome = await runSonarGate();
      return {
        agent: 'sonar-gate',
        status: outcome.status,
        passed: outcome.passed,
        openIssues: outcome.openIssues,
        projectKey: outcome.projectKey,
      };
    },
  });

  const reporter = tool({
    name: 'reporter',
    description:
      'Reporter agent: writes runs/report.json and runs/report.md with the flake-rate headline, per-test status and Sonar result.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const markdown = generateMorningReport();
      return { agent: 'reporter', reportChars: markdown.length };
    },
  });

  return { detector, investigator, fixer, verifier, sonarGate, reporter };
}

export function buildWorkflow() {
  const agents = createAgentTools();
  const definition = defineWorkflow({
    id: 'testtrust-night-shift',
    name: 'TestTrust night shift',
    steps: [
      inputStep('input'),
      toolStep('detector', agents.detector, {
        label: 'Detector',
        description: 'Find flaky tests and rank them by flip rate',
      }),
      toolStep('investigator', agents.investigator, {
        label: 'Investigator',
        description: 'Diagnose the root cause of each flaky test',
      }),
      toolStep('fixer', agents.fixer, {
        label: 'Fixer',
        description: 'Apply a minimal Tirion fix for each diagnosis',
      }),
      toolStep('verifier', agents.verifier, {
        label: 'Verifier',
        description: 'Anti-cheat, repeat runs and rollback if unstable',
      }),
      toolStep('sonarGate', agents.sonarGate, {
        label: 'Sonar gate',
        description: 'Read the SonarQube Cloud quality gate and open issues',
      }),
      toolStep('reporter', agents.reporter, {
        label: 'Reporter',
        description: 'Write the morning report',
      }),
      outputStep('final', { inputFrom: 'nodes.reporter.content' }),
    ],
  });
  return { workflow: definition.workflow, tools: definition.tools };
}

function createRunner(
  run: NightRun,
  cycle: number,
  tools: ReturnType<typeof buildWorkflow>['tools'],
  paths: NightShiftPaths,
) {
  const registry = new ToolRegistry();
  for (const definition of tools) registry.register(definition);
  const runtime = new OmegaRuntime({ tools: registry, providers: new ProviderRegistry() });
  return new AgentWorkflowRunner({
    runtime,
    journal: false,
    onCheckpoint: (checkpoint, context) => {
      const savedAt = new Date().toISOString();
      const record: SavedCheckpoint = {
        runId: run.runId,
        cycle,
        workflowId: context.workflowId,
        workflowRunId: context.workflowRunId,
        savedAt,
        checkpoint,
      };
      writeAtomic(paths.checkpointFile, JSON.stringify(record, null, 2));
      logEvent('checkpoint.saved', {
        runId: run.runId,
        cycle,
        checkpointId: checkpoint.id,
        phase: checkpoint.phase,
        superstep: checkpoint.superstep,
        completedNodes: checkpoint.completedNodeIds,
        nextNodes: checkpoint.nextNodeIds,
        workflowRunId: context.workflowRunId,
      }, paths);
    },
    onEvent: (event) => logOmegaEvent(event, run.runId, cycle, paths),
  });
}

async function runCycle(run: NightRun, paths: NightShiftPaths): Promise<void> {
  const cycle = run.iteration;
  const { workflow, tools } = buildWorkflow();
  const runner = createRunner(run, cycle, tools, paths);
  const saved = loadSavedCheckpoint(run, paths);
  const input = { runId: run.runId, cycle, repeats: DETECT_REPEATS };

  let output;
  if (saved) {
    logEvent('workflow.resumed', {
      runId: run.runId,
      cycle,
      checkpointId: saved.checkpoint.id,
      fromSuperstep: saved.checkpoint.superstep,
      completedNodes: saved.checkpoint.completedNodeIds,
      nextNodes: saved.checkpoint.nextNodeIds,
      workflowRunId: saved.workflowRunId,
      message: 'resuming from Omega checkpoint; completed nodes are not repeated',
    }, paths);
    output = await runner.resume(workflow, { input }, { checkpoint: saved.checkpoint });
  } else {
    logEvent('workflow.started', {
      runId: run.runId,
      cycle,
      workflowId: workflow.id,
      input,
    }, paths);
    output = await runner.run(workflow, { input });
  }

  if (output.status === 'succeeded') {
    clearSavedCheckpoint(paths);
    const state = loadCheckpoint(paths.runsDir);
    if (state) {
      state.lastStep = 'merged';
      state.currentStep = null;
      state.currentTestId = null;
      state.updatedAt = new Date().toISOString();
      saveCheckpoint(paths.runsDir, state);
    }
    logEvent('cycle.completed', {
      runId: run.runId,
      cycle,
      status: output.status,
      workflowRunId: output.id,
      supersteps: output.supersteps,
      output: output.output,
    }, paths);
  } else {
    logEvent('cycle.failed', {
      runId: run.runId,
      cycle,
      status: output.status,
      statusReason: output.statusReason ?? null,
      error: output.refusal?.cause ?? output.statusReason ?? null,
    }, paths);
    clearSavedCheckpoint(paths);
  }
}

async function sleepWithHeartbeats(
  ms: number,
  run: NightRun,
  heartbeatMs: number,
  paths: NightShiftPaths,
): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const step = Math.min(heartbeatMs, until - Date.now());
    await sleep(Math.max(1, step));
    const now = Date.now();
    logEvent('heartbeat', {
      runId: run.runId,
      cycle: run.iteration,
      status: 'unattended',
      elapsedMs: now - Date.parse(run.startedAt),
      remainingMs: Math.max(0, Date.parse(run.endsAt) - now),
    }, paths);
  }
}

/**
 * Genuine Omega night shift.
 *
 * The five role agents plus the Sonar gate and reporter run as steps of an
 * Omega workflow (defineWorkflow + toolStep) executed by Omega's
 * AgentWorkflowRunner. Omega checkpoints every superstep through onCheckpoint;
 * a killed process resumes from the saved checkpoint and does not repeat
 * completed steps. The six-hour window, iteration and heartbeats persist in
 * runs/omega-run.json and runs/logs/night-shift.jsonl.
 */
export async function runNightShift(options: NightShiftOptions = {}): Promise<void> {
  const paths = pathsFor(options.runsDir);
  ensureDirs(paths);
  const hours = Number(process.env.NIGHT_SHIFT_HOURS ?? options.hours ?? DEFAULT_HOURS);
  const cyclePauseMs = Number(
    process.env.NIGHT_SHIFT_CYCLE_PAUSE_MS ?? options.cyclePauseMs ?? DEFAULT_CYCLE_PAUSE_MS,
  );
  const heartbeatMs = Number(
    process.env.NIGHT_SHIFT_HEARTBEAT_MS ?? options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
  );

  const { run, resumed, windowExtendedMs } = loadOrCreateRun(hours, paths);

  if (resumed) {
    // Read the last persisted timestamp before writing the resume records, so
    // stoppedAt is the last event of the dead worker, not this log line.
    const lastEventBeforeRestart = lastLogTimestamp(paths);
    logEvent('run.resumed', {
      runId: run.runId,
      startedAt: run.startedAt,
      endsAt: run.endsAt,
      targetHours: run.targetHours,
      iteration: run.iteration,
      stoppedAt: lastEventBeforeRestart,
      windowExtendedMs,
      message: 'previous worker stopped; continuing the same 6-hour window',
    }, paths);
    const saved = loadSavedCheckpoint(run, paths);
    const resumedFrom = saved
      ? `Omega checkpoint ${saved.checkpoint.id} (next: ${saved.checkpoint.nextNodeIds.join(', ')})`
      : `start of cycle ${run.iteration + 1}`;
    recordRecovery(run, resumedFrom, lastEventBeforeRestart, paths);
    if (saved) {
      // Resume the interrupted cycle from its Omega checkpoint right away.
      try {
        await runCycle(run, paths);
      } catch (err) {
        logEvent('cycle.error', {
          runId: run.runId,
          cycle: run.iteration,
          error: (err as Error).message,
        }, paths);
      }
      saveRun(run, paths);
    }
  } else {
    // A new night run starts with fresh checkpoint state for this run id.
    const freshState = createInitialState(run.runId);
    freshState.startedAt = run.startedAt;
    freshState.lastStep = 'start';
    saveCheckpoint(paths.runsDir, freshState);
    logEvent('run.started', {
      runId: run.runId,
      startedAt: run.startedAt,
      endsAt: run.endsAt,
      targetHours: run.targetHours,
      model: 'omega AgentWorkflowRunner (tool steps)',
      message: 'unattended night shift started',
    }, paths);
  }

  while (Date.now() < Date.parse(run.endsAt)) {
    run.iteration += 1;
    saveRun(run, paths);
    logEvent('cycle.started', {
      runId: run.runId,
      cycle: run.iteration,
      elapsedMs: Date.now() - Date.parse(run.startedAt),
      remainingMs: Math.max(0, Date.parse(run.endsAt) - Date.now()),
    }, paths);
    try {
      await runCycle(run, paths);
    } catch (err) {
      logEvent('cycle.error', {
        runId: run.runId,
        cycle: run.iteration,
        error: (err as Error).message,
      }, paths);
    }
    saveRun(run, paths);

    const remaining = Date.parse(run.endsAt) - Date.now();
    if (remaining <= 0) break;
    const waitMs = Math.min(cyclePauseMs, remaining);
    logEvent('cycle.sleeping', {
      runId: run.runId,
      cycle: run.iteration,
      sleepMs: waitMs,
      nextCycleAt: new Date(Date.now() + waitMs).toISOString(),
    }, paths);
    await sleepWithHeartbeats(waitMs, run, heartbeatMs, paths);
  }

  const completedAt = new Date().toISOString();
  run.status = 'completed';
  run.completedAt = completedAt;
  saveRun(run, paths);
  logEvent('run.completed', {
    runId: run.runId,
    startedAt: run.startedAt,
    completedAt,
    elapsedMs: Date.parse(completedAt) - Date.parse(run.startedAt),
    targetHours: run.targetHours,
    cycles: run.iteration,
    status: 'completed',
  }, paths);
}
