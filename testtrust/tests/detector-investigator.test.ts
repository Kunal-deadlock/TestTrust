import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeFlipRate, detectFlakyTests, parseVitestOutput } from '../agents/detector';
import { classifyCause, investigateFlakyTests } from '../agents/investigator';
import { createInitialState, loadCheckpoint, saveCheckpoint } from '../lib/checkpoint';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-detect-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('detector full run', () => {
  it('resumes a crash entry, writes the queue, and updates the checkpoint', async () => {
    const runsDir = tempDir();
    const state = createInitialState('old-run');
    state.lastStep = 'detect';
    state.crashLog.push({ stoppedAt: 'earlier', resumedAt: null, resumedFrom: null });
    saveCheckpoint(runsDir, state);

    const queue = await detectFlakyTests(2, {
      runsDir,
      runSuite: (repeat) => [
        { testPath: 'src/a.test.ts', testName: 'flips', pass: repeat === 1, runId: repeat },
        { testPath: 'src/b.test.ts', testName: 'stable', pass: true, runId: repeat },
      ],
    });

    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ testPath: 'src/a.test.ts', failedRuns: 1, passedRuns: 1 });
    const savedQueue = JSON.parse(readFileSync(join(runsDir, 'queue.json'), 'utf8'));
    expect(savedQueue).toHaveLength(1);
    const savedState = loadCheckpoint(runsDir);
    expect(savedState).toMatchObject({ lastStep: 'detect', currentStep: 'detected' });
    expect(savedState?.completedTests).toEqual([queue[0].testId]);
    expect(savedState?.crashLog[0].resumedAt).toBeTruthy();
  });

  it('warns when no test lines are parsed and flags always-failing tests', async () => {
    const runsDir = tempDir();
    const queue = await detectFlakyTests(1, {
      runsDir,
      runSuite: () => [],
    });
    expect(queue).toEqual([]);
    expect(loadCheckpoint(runsDir)?.lastStep).toBe('detect');

    const bugQueue = await detectFlakyTests(2, {
      runsDir: tempDir(),
      runSuite: (repeat) => [
        { testPath: 'src/bug.test.ts', testName: 'always fails', pass: false, runId: repeat },
      ],
    });
    expect(bugQueue[0]).toMatchObject({ cause: 'real-bug', failedRuns: 2, passedRuns: 0 });
  });

  it('parses edge-case Vitest lines and computes minority flips', () => {
    const parsed = parseVitestOutput(
      [
        '✓ src/a.test.ts > no duration',
        '✓ src/a.test.ts > with duration 1.5s',
        '✓ tooShort',
        'X src/a.test.ts > wrong mark',
        '✓ > missing path',
        '',
      ].join('\n'),
      1,
    );
    expect(parsed).toEqual([
      { testPath: 'src/a.test.ts', testName: 'no duration', pass: true, runId: 1 },
      { testPath: 'src/a.test.ts', testName: 'with duration', pass: true, runId: 1 },
    ]);

    const queue = computeFlipRate([
      { testPath: 'src/minority.test.ts', testName: 'mostly fails', pass: true, runId: 1 },
      { testPath: 'src/minority.test.ts', testName: 'mostly fails', pass: false, runId: 2 },
      { testPath: 'src/minority.test.ts', testName: 'mostly fails', pass: false, runId: 3 },
    ]);
    expect([...queue.values()][0]).toMatchObject({
      flipRate: 1 / 3,
      failedRuns: 2,
      passedRuns: 1,
    });
  });
});

describe('investigator full run and causes', () => {
  it('returns early when no queue exists', async () => {
    await expect(investigateFlakyTests({ runsDir: tempDir() })).resolves.toEqual([]);
  });

  it('diagnoses queue items from source files, resumes crashes, and reloads a completed checkpoint', async () => {
    const runsDir = tempDir();
    const targetApp = tempDir();
    mkdirSync(join(runsDir, 'diagnosis', 'nested'), { recursive: true });
    mkdirSync(join(targetApp, 'src'), { recursive: true });
    writeFileSync(join(targetApp, 'src', 'flaky-timing.test.ts'), 'setTimeout(() => {}, 10);');
    writeFileSync(join(targetApp, 'src', 'flaky-randomness.test.ts'), 'Math.random();');
    writeFileSync(
      join(runsDir, 'queue.json'),
      JSON.stringify([
        { testId: 'src_flaky_timing_test_ts', testPath: 'src/flaky-timing.test.ts', flipRate: 0.2, status: 'detected', runs: [] },
        { testId: 'src_flaky_randomness_test_ts', testPath: 'src/flaky-randomness.test.ts', flipRate: 0.3, status: 'detected', runs: [] },
        { testId: 'src_missing_test_ts', testPath: 'src/missing.test.ts', flipRate: 0.1, status: 'detected', runs: [] },
      ]),
    );
    const state = createInitialState('run-1');
    state.lastStep = 'detect';
    state.crashLog.push({ stoppedAt: 'stop', resumedAt: null, resumedFrom: null });
    saveCheckpoint(runsDir, state);

    const diagnoses = await investigateFlakyTests({ runsDir, targetApp });
    expect(diagnoses).toHaveLength(3);
    expect(diagnoses[0]).toMatchObject({ cause: 'timing', testId: 'src_flaky_timing_test_ts' });
    expect(diagnoses[1]).toMatchObject({ cause: 'randomness', testId: 'src_flaky_randomness_test_ts' });
    expect(diagnoses[2]).toMatchObject({ cause: 'real-bug', testId: 'src_missing_test_ts' });
    expect(JSON.parse(readFileSync(join(runsDir, 'diagnosis', 'src_flaky_timing_test_ts.json'), 'utf8')).cause).toBe('timing');

    const saved = loadCheckpoint(runsDir);
    expect(saved).toMatchObject({ lastStep: 'diagnose', currentStep: 'diagnosed' });
    expect(saved?.crashLog[0].resumedAt).toBeTruthy();
    expect(saved?.completedTests).toEqual([
      'src_flaky_timing_test_ts',
      'src_flaky_randomness_test_ts',
      'src_missing_test_ts',
    ]);

    const resumed = await investigateFlakyTests({ runsDir, targetApp });
    expect(resumed).toHaveLength(3);
    expect(resumed.map((d) => d.testId)).toEqual([
      'src_flaky_timing_test_ts',
      'src_flaky_randomness_test_ts',
      'src_missing_test_ts',
    ]);
  });

  it('classifies shared state, date-time, network, and race causes', () => {
    expect(classifyCause('src/a.test.ts', 'let shared = 1; sharedCounter();')).toMatchObject({
      cause: 'shared-state',
      confidence: 0.9,
    });
    expect(classifyCause('src/flaky-date-time.test.ts', 'new Date()')).toMatchObject({
      cause: 'date-time',
      confidence: 0.85,
    });
    expect(classifyCause('src/flaky-network.test.ts', "fetch('https://example.com')")).toMatchObject({
      cause: 'network',
      confidence: 0.8,
    });
    expect(classifyCause('src/flaky-race.test.ts', 'void run(); Promise.all([])')).toMatchObject({
      cause: 'race',
      confidence: 0.8,
    });
    expect(classifyCause('src/order.test.ts', 'const x = 1;')).toMatchObject({
      cause: 'order',
    });
  });
});
