import { join } from 'node:path';
import {
  loadCheckpoint,
  saveCheckpoint,
  createInitialState,
  recordCrash,
  recordResume,
  CheckpointState,
} from './checkpoint';

const RUNS_DIR = join(import.meta.dirname, '../..', 'runs');

/**
 * Higher-level run state manager for crash recovery.
 * Each step (detected, diagnosed, fix-applied, verified, merged) is idempotent
 * and checkpoints to disk after every step.
 */

export type Step = 'start' | 'detected' | 'diagnosed' | 'fix-applied' | 'verified' | 'merged';

export interface RunState {
  runId: string;
  startedAt: string;
  lastStep: string;
  currentTestId: string | null;
  currentStep: string | null;
  attempts: Record<string, number>;
  completedTests: string[];
  failedTests: string[];
  quarantinedTests: string[];
  crashLog: Array<{ stoppedAt: string; resumedAt: string | null; resumedFrom: string | null }>;
  updatedAt: string;
}

export class RunStateManager {
  private dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  load(): RunState | null {
    return loadCheckpoint(this.dir);
  }

  save(state: RunState): void {
    saveCheckpoint(this.dir, state as any);
  }

  createInitial(runId: string): RunState {
    return createInitialState(runId);
  }

  recordCrash(stoppedAt: string): void {
    recordCrash(this.dir, stoppedAt);
  }

  recordResume(resumedAt: string, resumedFrom: string): void {
    recordResume(this.dir, resumedAt, resumedFrom);
  }

  /**
   * Check if a step for a given test is already completed (idempotent skip).
   */
  isTestCompleted(state: RunState | null, testId: string): boolean {
    return !!state?.completedTests.includes(testId);
  }

  /**
   * Get recovery message for logging.
   */
  getRecoveryMessage(state: RunState | null): string | null {
    if (!state || state.crashLog.length === 0) return null;
    const last = state.crashLog[state.crashLog.length - 1];
    if (!last.resumedAt) return null;
    return `${last.stoppedAt} stopped, ${last.resumedAt} resumed from ${last.resumedFrom}`;
  }
}
