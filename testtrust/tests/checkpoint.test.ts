import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkpointFilePath,
  createInitialState,
  loadCheckpoint,
  recordCrash,
  recordResume,
  saveCheckpoint,
} from '../lib/checkpoint';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-checkpoint-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('checkpoint persistence', () => {
  it('creates, atomically saves, and reloads an initial run state', () => {
    const dir = tempDir();
    const state = createInitialState('run-1');

    expect(checkpointFilePath(dir)).toBe(join(dir, 'state.json'));
    expect(state.currentStep).toBeNull();
    saveCheckpoint(dir, state);

    const loaded = loadCheckpoint(dir);
    expect(loaded).toMatchObject({ runId: 'run-1', lastStep: 'start', completedTests: [] });
    expect(Date.parse(loaded!.updatedAt)).not.toBeNaN();
    expect(loadCheckpoint(join(dir, 'missing'))).toBeNull();
  });

  it('treats a corrupt checkpoint as absent', () => {
    const dir = tempDir();
    writeFileSync(checkpointFilePath(dir), '{broken json');
    expect(loadCheckpoint(dir)).toBeNull();
  });

  it('records a crash and resumes the most recent crash entry', () => {
    const dir = tempDir();
    const state = createInitialState('run-2');
    saveCheckpoint(dir, state);

    recordCrash(dir, 'stopped');
    expect(loadCheckpoint(dir)?.crashLog).toEqual([
      { stoppedAt: 'stopped', resumedAt: null, resumedFrom: null },
    ]);

    recordResume(dir, 'restarted', 'Omega checkpoint cp-1');
    expect(loadCheckpoint(dir)?.crashLog).toEqual([
      { stoppedAt: 'stopped', resumedAt: 'restarted', resumedFrom: 'Omega checkpoint cp-1' },
    ]);
  });

  it('does not create state when recording a crash or resume without a checkpoint', () => {
    const dir = tempDir();
    recordCrash(dir, 'stopped');
    recordResume(dir, 'restarted', 'start');
    expect(loadCheckpoint(dir)).toBeNull();
  });
});
