import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateRecoveryEvidence,
  readEvents,
  readJson,
  waitFor,
} from '../../scripts/pull-the-plug-test.mjs';

const tempDirs = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'pull-the-plug-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('pull-the-plug harness helpers', () => {
  it('handles absent, malformed, and valid evidence files', () => {
    const dir = tempDir();
    const missing = join(dir, 'missing.json');
    const malformed = join(dir, 'malformed.json');
    const events = join(dir, 'events.jsonl');
    writeFileSync(malformed, '{bad');
    writeFileSync(events, '{"event":"one"}\nnot-json\n{"event":"two"}\n');

    expect(readJson(missing)).toBeNull();
    expect(readJson(malformed)).toBeNull();
    expect(readEvents(missing)).toEqual([]);
    expect(readEvents(events)).toEqual([{ event: 'one' }, { event: 'two' }]);
  });

  it('waits for a predicate and reports a clear timeout', async () => {
    await expect(waitFor(async () => 'ready', 50, 'worker')).resolves.toBe('ready');
    await expect(waitFor(async () => null, 1, 'checkpoint')).rejects.toThrow(
      'Timed out waiting for checkpoint',
    );
  });

  it('accepts a complete resume and rejects empty or repeated-run evidence', () => {
    const checkpointBefore = {
      checkpoint: { id: 'cp-4', completedNodeIds: ['input', 'detector', 'investigator'] },
    };
    const events = [
      { runId: 'run-1', event: 'run.resumed', ts: '2026-01-01T00:00:00.000Z' },
      {
        runId: 'run-1',
        event: 'workflow.resumed',
        checkpointId: 'cp-4',
        cycle: 2,
        ts: '2026-01-01T00:00:01.000Z',
      },
      {
        runId: 'run-1',
        event: 'omega.workflow.step.finished',
        nodeId: 'verifier',
        cycle: 2,
        ts: '2026-01-01T00:00:02.000Z',
      },
      { runId: 'run-1', event: 'run.completed', ts: '2026-01-01T00:00:03.000Z' },
    ];
    const state = {
      crashLog: [{ resumedFrom: 'Omega checkpoint cp-4' }],
    };

    const result = evaluateRecoveryEvidence(
      checkpointBefore,
      events,
      { runId: 'run-1', status: 'completed' },
      state,
      'run-1',
    );
    expect(Object.values(result.checks).every(Boolean)).toBe(true);

    const empty = evaluateRecoveryEvidence(checkpointBefore, [], null, null, 'run-1');
    expect(Object.values(empty.checks).every(Boolean)).toBe(false);

    const repeated = evaluateRecoveryEvidence(
      checkpointBefore,
      [
        ...events,
        {
          runId: 'run-1',
          event: 'omega.workflow.step.finished',
          nodeId: 'detector',
          cycle: 2,
          ts: '2026-01-01T00:00:02.500Z',
        },
      ],
      { runId: 'run-1', status: 'completed' },
      state,
      'run-1',
    );
    expect(repeated.checks.completedWorkNotRepeated).toBe(false);
  });
});
