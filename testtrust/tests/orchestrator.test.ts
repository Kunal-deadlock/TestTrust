import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearStaleArtifacts,
  loadState,
  runCli,
  runCycle,
  saveState,
  STEPS,
  type OrchestratorState,
} from '../agents/orchestrator';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-orchestrator-'));
  tempDirs.push(dir);
  return dir;
}

function pendingState(): OrchestratorState {
  return {
    runId: 'run-test',
    startedAt: new Date().toISOString(),
    steps: Object.fromEntries(STEPS.map((s) => [s.name, 'pending' as const])),
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('orchestrator pipeline control', () => {
  it('skips completed steps and persists completion when every step succeeds', () => {
    const dir = tempDir();
    const stateFile = join(dir, 'orchestrator-state.json');
    const state = pendingState();
    state.steps.detector = 'done';
    const scripts: string[] = [];

    const ok = runCycle(state, {
      stateFile,
      runner: (script) => {
        scripts.push(script);
        return { status: 0 };
      },
    });

    expect(ok).toBe(true);
    expect(scripts).toEqual(STEPS.slice(1).map((s) => s.script));
    expect(Object.values(state.steps).every((s) => s === 'done')).toBe(true);
    expect(state.completedAt).toBeTruthy();
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).completedAt).toBeTruthy();
  });

  it('records spawn errors and thrown exceptions as failed steps and stops the cycle', () => {
    const dir = tempDir();
    const stateFile = join(dir, 'orchestrator-state.json');
    const state = pendingState();

    const spawnError = runCycle(state, {
      stateFile,
      runner: () => ({ status: null, error: new Error('spawn failed') }),
    });
    expect(spawnError).toBe(false);
    expect(state.steps.detector).toBe('failed');

    const thrownState = pendingState();
    thrownState.steps.detector = 'done';
    const thrown = runCycle(thrownState, {
      stateFile,
      runner: () => {
        throw new Error('runner exploded');
      },
    });
    expect(thrown).toBe(false);
    expect(thrownState.steps.investigator).toBe('failed');
  });

  it('clears stale artifacts and starts a fresh run on --fresh', () => {
    const dir = tempDir();
    const runsDir = join(dir, 'runs');
    mkdirSync(join(runsDir, 'diagnosis'), { recursive: true });
    mkdirSync(join(runsDir, 'fixes'), { recursive: true });
    mkdirSync(join(runsDir, 'verification'), { recursive: true });
    writeFileSync(join(runsDir, 'queue.json'), '[]');
    writeFileSync(join(runsDir, 'report.json'), '{}');
    writeFileSync(join(runsDir, 'report.md'), '# report');
    writeFileSync(join(runsDir, 'sonar-gate.json'), '{}');
    const stateFile = join(runsDir, 'orchestrator-state.json');

    const exitCode = runCli(['--fresh'], {
      runsDir,
      stateFile,
      runner: () => ({ status: 0 }),
    });

    expect(exitCode).toBe(0);
    expect(existsSync(join(runsDir, 'queue.json'))).toBe(false);
    expect(existsSync(join(runsDir, 'report.md'))).toBe(false);
    expect(existsSync(join(runsDir, 'sonar-gate.json'))).toBe(false);
    expect(existsSync(stateFile)).toBe(true);
  });

  it('resumes a saved state and returns 1 when a step fails', () => {
    const dir = tempDir();
    const stateFile = join(dir, 'orchestrator-state.json');
    const saved = pendingState();
    saved.steps.detector = 'done';
    saveState(saved, stateFile);

    const loaded = loadState(false, stateFile);
    expect(loaded.runId).toBe('run-test');

    const exitCode = runCli([], {
      runsDir: dir,
      stateFile,
      runner: (script) => ({ status: script === 'agents/investigator.ts' ? 1 : 0 }),
    });
    expect(exitCode).toBe(1);
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).steps.investigator).toBe('failed');
  });

  it('starts a new run when the saved state is corrupt', () => {
    const dir = tempDir();
    const stateFile = join(dir, 'orchestrator-state.json');
    writeFileSync(stateFile, '{broken');
    const state = loadState(false, stateFile);
    expect(state.runId).toMatch(/^run-\d+$/);
    expect(state.steps.detector).toBe('pending');
  });

  it('runs a short long-run soak loop and waits briefly between cycles', () => {
    const dir = tempDir();
    const runsDir = join(dir, 'runs');
    mkdirSync(join(runsDir, 'diagnosis'), { recursive: true });
    writeFileSync(join(runsDir, 'queue.json'), '[]');
    const stateFile = join(runsDir, 'orchestrator-state.json');
    let calls = 0;

    const exitCode = runCli(['--hours', '0.00001'], {
      runsDir,
      stateFile,
      maxWaitMs: 1,
      runner: () => {
        calls++;
        return { status: calls === 7 ? 1 : 0 };
      },
    });

    expect(exitCode).toBe(0);
    expect(calls).toBeGreaterThan(0);
  });

  it('clears an existing runs directory without throwing when artifacts are absent', () => {
    const dir = tempDir();
    expect(() => clearStaleArtifacts(dir)).not.toThrow();
  });
});
