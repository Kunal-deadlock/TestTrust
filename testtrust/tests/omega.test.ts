import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
} from '@future-agi/omega-core';
import type { AgentWorkflowCheckpoint } from '@future-agi/omega-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OmegaRunner } from '../lib/omega-runner';
import { buildWorkflow, runNightShift } from '../lib/night-shift';
import { createInitialState, saveCheckpoint } from '../lib/checkpoint';

const agentStubs = vi.hoisted(() => ({
  detect: vi.fn(),
  investigate: vi.fn(),
  fix: vi.fn(),
  verify: vi.fn(),
  report: vi.fn(),
  sonar: vi.fn(),
}));

const tempDirs: string[] = [];
const originalNightShiftEnv = {
  hours: process.env.NIGHT_SHIFT_HOURS,
  cyclePauseMs: process.env.NIGHT_SHIFT_CYCLE_PAUSE_MS,
  heartbeatMs: process.env.NIGHT_SHIFT_HEARTBEAT_MS,
};

vi.mock('../agents/detector', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/detector')>()),
  detectFlakyTests: agentStubs.detect,
}));
vi.mock('../agents/investigator', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/investigator')>()),
  investigateFlakyTests: agentStubs.investigate,
}));
vi.mock('../agents/fixer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/fixer')>()),
  fixAllDiagnosed: agentStubs.fix,
}));
vi.mock('../agents/verifier', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/verifier')>()),
  verifyAll: agentStubs.verify,
}));
vi.mock('../agents/reporter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/reporter')>()),
  generateMorningReport: agentStubs.report,
}));
vi.mock('../agents/sonar-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/sonar-gate')>()),
  runSonarGate: agentStubs.sonar,
}));

function createRunner(tools: ReturnType<typeof buildWorkflow>['tools'], onCheckpoint?: (checkpoint: AgentWorkflowCheckpoint) => void) {
  const registry = new ToolRegistry();
  for (const definition of tools) registry.register(definition);
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry, providers: new ProviderRegistry() }),
    journal: false,
    onCheckpoint,
  });
}

function makeTempRunsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-omega-'));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  delete process.env.NIGHT_SHIFT_HOURS;
  delete process.env.NIGHT_SHIFT_CYCLE_PAUSE_MS;
  delete process.env.NIGHT_SHIFT_HEARTBEAT_MS;
  agentStubs.detect.mockReset().mockResolvedValue([]);
  agentStubs.investigate.mockReset().mockResolvedValue([]);
  agentStubs.fix.mockReset().mockResolvedValue([]);
  agentStubs.verify.mockReset().mockResolvedValue([]);
  agentStubs.report.mockReset().mockReturnValue('# report');
  agentStubs.sonar.mockReset().mockResolvedValue({
    status: 'OK',
    passed: true,
    openIssues: 0,
    projectKey: 'example',
    exitCode: 0,
  });
});

afterEach(() => {
  for (const [key, value] of Object.entries({
    NIGHT_SHIFT_HOURS: originalNightShiftEnv.hours,
    NIGHT_SHIFT_CYCLE_PAUSE_MS: originalNightShiftEnv.cyclePauseMs,
    NIGHT_SHIFT_HEARTBEAT_MS: originalNightShiftEnv.heartbeatMs,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('TestTrust Omega workflow', () => {
  it('defines and runs all seven agent steps in order', async () => {
    const { workflow, tools } = buildWorkflow();
    expect(workflow.nodes.map((node) => node.id)).toEqual([
      'input',
      'detector',
      'investigator',
      'fixer',
      'verifier',
      'sonarGate',
      'reporter',
      'final',
    ]);

    const result = await createRunner(tools).run(workflow, {
      input: { runId: 'run-steps', cycle: 1, repeats: 10 },
    });

    expect(result.status).toBe('succeeded');
    expect(agentStubs.detect).toHaveBeenCalledOnce();
    expect(agentStubs.investigate).toHaveBeenCalledOnce();
    expect(agentStubs.fix).toHaveBeenCalledOnce();
    expect(agentStubs.verify).toHaveBeenCalledOnce();
    expect(agentStubs.sonar).toHaveBeenCalledOnce();
    expect(agentStubs.report).toHaveBeenCalledOnce();
  });

  it('resumes from a saved Omega checkpoint without repeating completed steps', async () => {
    const { workflow, tools } = buildWorkflow();
    let checkpoint: AgentWorkflowCheckpoint | undefined;
    const interruptedRunner = createRunner(tools, (saved) => {
      if (saved.completedNodeIds.includes('detector')) {
        checkpoint = saved;
        throw new Error('simulated process interruption');
      }
    });
    const input = { runId: 'run-resume', cycle: 2, repeats: 10 };

    await expect(interruptedRunner.run(workflow, { input })).rejects.toThrow('simulated process interruption');
    expect(checkpoint?.nextNodeIds).toContain('investigator');
    expect(agentStubs.detect).toHaveBeenCalledOnce();

    const resumed = await createRunner(tools).resume(workflow, { input }, { checkpoint: checkpoint! });

    expect(resumed.status).toBe('succeeded');
    expect(agentStubs.detect).toHaveBeenCalledOnce();
    expect(agentStubs.investigate).toHaveBeenCalledOnce();
    expect(agentStubs.fix).toHaveBeenCalledOnce();
    expect(agentStubs.verify).toHaveBeenCalledOnce();
    expect(agentStubs.sonar).toHaveBeenCalledOnce();
    expect(agentStubs.report).toHaveBeenCalledOnce();
  });

  it('persists each cycle checkpoint and completes a short run in an isolated directory', async () => {
    const runsDir = makeTempRunsDir();

    await runNightShift({
      hours: 0.00005,
      cyclePauseMs: 1000,
      heartbeatMs: 1000,
      runsDir,
    });

    const events = readFileSync(join(runsDir, 'logs', 'night-shift.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const run = JSON.parse(readFileSync(join(runsDir, 'omega-run.json'), 'utf8'));
    const finishedTools = events
      .filter((event) => event.event === 'omega.workflow.step.finished')
      .map((event) => event.nodeId);

    expect(finishedTools).toEqual(expect.arrayContaining([
      'detector',
      'investigator',
      'fixer',
      'verifier',
      'sonarGate',
      'reporter',
    ]));
    expect(events.some((event) => event.event === 'checkpoint.saved')).toBe(true);
    expect(run.status).toBe('completed');
    expect(() => readFileSync(join(runsDir, 'omega-checkpoint.json'))).toThrow();
  });

  it('resumes an interrupted night shift from its durable checkpoint', async () => {
    const runsDir = makeTempRunsDir();
    const { workflow, tools } = buildWorkflow();
    let checkpoint: AgentWorkflowCheckpoint | undefined;
    const input = { runId: 'run-durable', cycle: 0, repeats: 10 };
    const interruptedRunner = createRunner(tools, (saved) => {
      if (saved.completedNodeIds.includes('detector')) {
        checkpoint = saved;
        throw new Error('simulated process interruption');
      }
    });

    await expect(interruptedRunner.run(workflow, { input })).rejects.toThrow('simulated process interruption');
    expect(checkpoint).toBeDefined();
    saveCheckpoint(runsDir, createInitialState('run-durable'));
    writeFileSync(join(runsDir, 'omega-run.json'), JSON.stringify({
      runId: 'run-durable',
      startedAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 120).toISOString(),
      targetHours: 6,
      iteration: 0,
      status: 'running',
      updatedAt: new Date().toISOString(),
    }));
    writeFileSync(join(runsDir, 'omega-checkpoint.json'), JSON.stringify({
      runId: 'run-durable',
      cycle: 0,
      workflowId: workflow.id,
      workflowRunId: 'workflow-run-1',
      savedAt: new Date().toISOString(),
      checkpoint,
    }));
    agentStubs.detect.mockClear();

    await runNightShift({
      hours: 1,
      cyclePauseMs: 1000,
      heartbeatMs: 1000,
      runsDir,
    });

    const events = readFileSync(join(runsDir, 'logs', 'night-shift.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const resumedEvent = events.find((event) => event.event === 'workflow.resumed');
    const completedAfterResume = events
      .filter(
        (event) =>
          event.event === 'omega.workflow.step.finished' &&
          event.cycle === resumedEvent?.cycle &&
          event.ts > (resumedEvent?.ts ?? ''),
      )
      .map((event) => event.nodeId);

    expect(resumedEvent?.checkpointId).toBe(checkpoint?.id);
    expect(completedAfterResume).not.toContain('detector');
    expect(completedAfterResume).toContain('verifier');
    expect(agentStubs.detect).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(runsDir, 'state.json'), 'utf8')).crashLog).toHaveLength(1);
  });
});

describe('OmegaRunner wrapper', () => {
  it('creates an agent team and a verified task tree with default depth and retry limits', async () => {
    const runner = new OmegaRunner();
    const team = runner.createTeam([{ name: 'Detector', instructions: 'Find flaky tests.' }]);
    const verified = await runner.createVerifiedTaskTree({
      solve: async (node) => ({ output: node.goal }),
      certify: async () => ({ verdict: 'pass', evidence: 'checks passed', certificateKind: 'execute' }),
    });
    const rejected = await runner.createVerifiedTaskTree({
      solve: async (node) => ({ output: node.goal }),
      certify: async () => ({ verdict: 'fail', evidence: 'check failed', certificateKind: 'execute' }),
    });

    expect(team.nodes.some((node) => node.id === 'agent_1_detector')).toBe(true);
    expect(verified.verified).toBe(true);
    expect(rejected.verified).toBe(false);
  });

  it('runs an agent with the echo provider and rejects an unregistered custom provider', async () => {
    const output = await new OmegaRunner().runAgent({
      name: 'Echo helper',
      instructions: 'Repeat the input.',
      input: 'checkpoint ready',
    });

    expect(output.content).toContain('checkpoint ready');
    expect(() => new OmegaRunner({ model: 'custom:model' }).createWorkflowRunner({ dir: 'unused', steps: [] }))
      .toThrow('No model provider registered for custom:model');
  });

  it('registers and executes each configured tool step', async () => {
    const steps = Array.from({ length: 7 }, (_, index) => ({
      id: `step-${index + 1}`,
      name: `Step ${index + 1}`,
      tool: `tool-${index + 1}`,
    }));
    const definition = defineWorkflow({
      id: 'wrapper-seven-steps',
      name: 'Wrapper seven steps',
      steps: [
        inputStep('input'),
        ...steps.map((step) => toolStep(step.id, tool({
          name: step.tool,
          description: step.name,
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ ok: true, content: { step: step.id } }),
        }))),
        outputStep('final', { inputFrom: 'nodes.step-7.content' }),
      ],
    });
    const runner = new OmegaRunner().createWorkflowRunner({ dir: 'unused', steps });

    const result = await runner.run(definition.workflow, { input: {} });

    expect(result.status).toBe('succeeded');
    expect(result.output).toMatchObject({ ok: true, content: { step: 'step-7' } });
  });
});
