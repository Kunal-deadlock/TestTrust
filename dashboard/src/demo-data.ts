import type { Snapshot } from './types.ts';
import { formatHeadline } from './parse.ts';

const startedAt = '2026-12-20T21:00:00.000Z';
const updatedAt = '2026-12-20T22:14:00.000Z';

/** Recorded sample night for the 3-minute demo. Not live agent output. */
export function demoSnapshot(): Snapshot {
  const tests: Snapshot['tests'] = [
    {
      testId: 'timing',
      testPath: 'src/flaky-timing.test.ts',
      cause: 'timing',
      stage: 'verified',
      flipRateBefore: 0.4,
      flipRateAfter: 0,
      attempts: 1,
    },
    {
      testId: 'shared',
      testPath: 'src/flaky-shared-state.test.ts',
      cause: 'shared-state',
      stage: 'verified',
      flipRateBefore: 0.5,
      flipRateAfter: 0,
      attempts: 1,
    },
    {
      testId: 'order',
      testPath: 'src/flaky-order.test.ts',
      cause: 'order',
      stage: 'verified',
      flipRateBefore: 0.35,
      flipRateAfter: 0,
      attempts: 2,
    },
    {
      testId: 'random',
      testPath: 'src/flaky-randomness.test.ts',
      cause: 'randomness',
      stage: 'verified',
      flipRateBefore: 0.48,
      flipRateAfter: 0,
      attempts: 1,
    },
    {
      testId: 'datetime',
      testPath: 'src/flaky-date-time.test.ts',
      cause: 'date-time',
      stage: 'fix-applied',
      flipRateBefore: 0.97,
      flipRateAfter: 0.97,
      attempts: 1,
    },
    {
      testId: 'network',
      testPath: 'src/flaky-network.test.ts',
      cause: 'network',
      stage: 'failed',
      flipRateBefore: 0.6,
      flipRateAfter: 0.6,
      attempts: 3,
      reason: 'No valid patch returned by tirion',
    },
    {
      testId: 'race',
      testPath: 'src/flaky-race.test.ts',
      cause: 'race',
      stage: 'diagnosed',
      flipRateBefore: 0.22,
      flipRateAfter: 0.22,
      attempts: 0,
    },
    {
      testId: 'bug',
      testPath: 'src/flaky-real-bug.test.ts',
      cause: 'real-bug',
      stage: 'quarantined',
      flipRateBefore: 1,
      flipRateAfter: 1,
      attempts: 3,
      reason: 'Quarantined after max retries — production helper lives in the test file',
    },
  ];

  const flakyBefore = tests.length;
  const stillFlaky = tests.filter((t) => t.stage !== 'verified' && t.stage !== 'merged').length;
  const rates = { before: flakyBefore / 50, after: stillFlaky / 50 };

  return {
    demo: true,
    generatedAt: updatedAt,
    suiteSize: 50,
    targetHours: 6,
    elapsedMs: Date.parse(updatedAt) - Date.parse(startedAt),
    flakeRateBefore: rates.before,
    flakeRateAfter: rates.after,
    headline: formatHeadline(rates.before, rates.after),
    state: {
      runId: 'demo-night-2026-12-20',
      startedAt,
      lastStep: 'verify',
      currentTestId: 'datetime',
      currentStep: 'fix-applied',
      attempts: { network: 3, bug: 3, order: 2 },
      completedTests: ['timing', 'shared', 'order', 'random'],
      failedTests: ['network'],
      quarantinedTests: ['bug'],
      crashLog: [
        {
          stoppedAt: '2026-12-20T21:12:00.000Z',
          resumedAt: '2026-12-20T21:13:00.000Z',
          resumedFrom: 'verify step of src/flaky-timing.test.ts',
        },
      ],
      updatedAt,
    },
    tests,
    counts: {
      detected: tests.length,
      diagnosed: tests.filter((t) => t.stage !== 'detected').length,
      fixApplied: tests.filter((t) =>
        ['fix-applied', 'verified', 'merged', 'failed', 'quarantined'].includes(t.stage),
      ).length,
      verified: tests.filter((t) => t.stage === 'verified' || t.stage === 'merged').length,
      failed: 1,
      quarantined: 1,
    },
    sonarGate: {
      status: 'PASSED',
      conditions: [],
      project: 'testtrust-target-app',
      branch: 'main',
    },
    crashLog: [
      {
        stoppedAt: '2026-12-20T21:12:00.000Z',
        resumedAt: '2026-12-20T21:13:00.000Z',
        resumedFrom: 'verify step of src/flaky-timing.test.ts',
      },
    ],
    needsYou: [
      {
        testPath: 'src/flaky-network.test.ts',
        message: 'fix exhausted 3 attempts, reason: No valid patch returned by tirion',
      },
      {
        testPath: 'src/flaky-real-bug.test.ts',
        message: 'quarantined, requires human decision',
      },
    ],
    stepLog: [
      '[2026-12-20T21:00:00.000Z] === TestTrust 6-hour unattended run started ===',
      '[2026-12-20T21:00:04.000Z] [team] Step 1: Detect flaky tests',
      '[2026-12-20T21:08:11.000Z] [detector] Detection complete: 8 flaky tests detected',
      '[2026-12-20T21:08:12.000Z] [team] Step 2: Investigate root causes',
      '[2026-12-20T21:09:40.000Z] [investigator] Investigation complete: 8 tests diagnosed',
      '[2026-12-20T21:09:41.000Z] [team] Step 3: Fix up to 8 tests',
      '[2026-12-20T21:12:00.000Z] 21:12 stopped',
      '[2026-12-20T21:13:00.000Z] 21:13 resumed from verify step of src/flaky-timing.test.ts',
      '[2026-12-20T22:14:00.000Z] [verifier] Verification complete: 4/6 passed',
    ],
    parseWarnings: [],
  };
}
