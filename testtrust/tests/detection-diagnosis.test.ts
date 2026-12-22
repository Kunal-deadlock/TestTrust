import { describe, expect, it } from 'vitest';
import { computeFlipRate, parseVitestOutput } from '../agents/detector';
import { classifyCause } from '../agents/investigator';

describe('flaky-test detection helpers', () => {
  it('parses verbose pass/fail output while ignoring noise and ANSI color codes', () => {
    const results = parseVitestOutput(
      '\u001b[32m✓\u001b[0m src/a.test.ts > stable case 12ms\n' +
        '× src/a.test.ts > failing case 0.5s\n' +
        'noise that is not a test result\n',
      3,
    );

    expect(results).toEqual([
      { testPath: 'src/a.test.ts', testName: 'stable case', pass: true, runId: 3 },
      { testPath: 'src/a.test.ts', testName: 'failing case', pass: false, runId: 3 },
    ]);
  });

  it('queues inconsistent and always-failing tests but omits stable tests and handles empty runs', () => {
    const results = [
      { testPath: 'src/flaky.test.ts', testName: 'flips', pass: true, runId: 1 },
      { testPath: 'src/flaky.test.ts', testName: 'flips', pass: false, runId: 2 },
      { testPath: 'src/bug.test.ts', testName: 'always fails', pass: false, runId: 1 },
      { testPath: 'src/bug.test.ts', testName: 'always fails', pass: false, runId: 2 },
      { testPath: 'src/stable.test.ts', testName: 'stable', pass: true, runId: 1 },
    ];

    const queue = computeFlipRate(results);
    const queued = [...queue.values()];
    expect(queued.find((item) => item.testPath === 'src/flaky.test.ts')).toMatchObject({
      flipRate: 0.5,
      failedRuns: 1,
      passedRuns: 1,
    });
    expect(queued.find((item) => item.testPath === 'src/bug.test.ts')).toMatchObject({
      flipRate: 0,
      cause: 'real-bug',
    });
    expect(queue.size).toBe(2);
    expect(computeFlipRate([]).size).toBe(0);
  });
});

describe('diagnosis', () => {
  it('classifies known causes and falls back to a low-confidence real-bug diagnosis', () => {
    expect(classifyCause('src/flaky-timing.test.ts', 'setTimeout(() => {}, 10)')).toMatchObject({
      cause: 'timing',
      confidence: 0.85,
    });
    expect(classifyCause('src/flaky-order.test.ts', 'let globalFlag = false')).toMatchObject({
      cause: 'order',
      confidence: 0.8,
    });
    expect(classifyCause('src/unknown.test.ts', 'expect(value).toBeDefined()')).toMatchObject({
      cause: 'real-bug',
      confidence: 0.5,
      evidence: [],
      fixPattern: 'Investigate manually',
    });
  });
});
