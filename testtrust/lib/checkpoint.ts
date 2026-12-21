import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Checkpoint persistence layer using the write-to-temp-then-rename pattern
 * (Omega cookbook 39: crash-safe workflow). Ensures a kill mid-write never
 * leaves a corrupted checkpoint on disk.
 */

export interface CheckpointState {
  runId: string;
  startedAt: string;
  lastStep: string;
  currentTestId: string | null;
  currentStep: 'detected' | 'diagnosed' | 'fix-applied' | 'verified' | 'merged' | null;
  attempts: Record<string, number>;
  completedTests: string[];
  failedTests: string[];
  quarantinedTests: string[];
  crashLog: Array<{ stoppedAt: string; resumedAt: string | null; resumedFrom: string | null }>;
  updatedAt: string;
}

export function checkpointFilePath(dir: string): string {
  return join(dir, 'state.json');
}

export function loadCheckpoint(dir: string): CheckpointState | null {
  const file = checkpointFilePath(dir);
  if (!existsSync(file)) return null;
  try {
    const raw = readFileSync(file, 'utf8');
    return JSON.parse(raw) as CheckpointState;
  } catch {
    return null;
  }
}

export function saveCheckpoint(dir: string, state: CheckpointState): void {
  const file = checkpointFilePath(dir);
  const tmp = `${file}.tmp`;
  state.updatedAt = new Date().toISOString();
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, file); // atomic on same filesystem
}

export function createInitialState(runId: string): CheckpointState {
  return {
    runId,
    startedAt: new Date().toISOString(),
    lastStep: 'start',
    currentTestId: null,
    currentStep: null,
    attempts: {},
    completedTests: [],
    failedTests: [],
    quarantinedTests: [],
    crashLog: [],
    updatedAt: new Date().toISOString(),
  };
}

export function recordCrash(dir: string, stoppedAt: string): void {
  const state = loadCheckpoint(dir);
  if (!state) return;
  state.crashLog.push({ stoppedAt, resumedAt: null, resumedFrom: null });
  saveCheckpoint(dir, state);
}

export function recordResume(dir: string, resumedAt: string, resumedFrom: string): void {
  const state = loadCheckpoint(dir);
  if (!state) return;
  const last = state.crashLog[state.crashLog.length - 1];
  if (last) {
    last.resumedAt = resumedAt;
    last.resumedFrom = resumedFrom;
  }
  saveCheckpoint(dir, state);
}
