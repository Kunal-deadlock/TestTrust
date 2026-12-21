import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { demoSnapshot } from './demo-data.ts';
import {
  buildTestRows,
  deriveStage,
  flakeRates,
  formatHeadline,
  parseFix,
  parseHeadlineFromReport,
  parseJsonSafe,
  parseQueue,
  parseState,
  parseStepLog,
} from './parse.ts';
import { loadSnapshot } from './snapshot.ts';

describe('parseJsonSafe', () => {
  it('returns parsed objects', () => {
    expect(parseJsonSafe<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
  });

  it('returns null for truncated or empty JSON without throwing', () => {
    expect(parseJsonSafe('{ "runId": "x"')).toBeNull();
    expect(parseJsonSafe('')).toBeNull();
    expect(parseJsonSafe('   ')).toBeNull();
  });
});

describe('parseState', () => {
  it('accepts a complete checkpoint', () => {
    const state = parseState(
      JSON.stringify({
        runId: 'r1',
        startedAt: '2026-12-20T00:00:00.000Z',
        lastStep: 'detect',
        currentTestId: null,
        currentStep: null,
        attempts: { t: 2 },
        completedTests: ['t'],
        failedTests: [],
        quarantinedTests: ['q'],
        crashLog: [
          {
            stoppedAt: '2026-12-20T03:12:00.000Z',
            resumedAt: '2026-12-20T03:13:00.000Z',
            resumedFrom: 'verify step of test X',
          },
        ],
        updatedAt: '2026-12-20T00:01:00.000Z',
      }),
    );
    expect(state?.quarantinedTests).toEqual(['q']);
    expect(state?.crashLog[0]?.resumedFrom).toContain('verify step');
  });

  it('returns null for half-written state', () => {
    expect(parseState('{"runId":')).toBeNull();
  });
});

describe('parseQueue', () => {
  it('skips malformed entries', () => {
    const queue = parseQueue(
      JSON.stringify([{ testId: 'a', testPath: 'src/a.test.ts', flipRate: 0.4 }, 'nope', { testId: 1 }]),
    );
    expect(queue).toHaveLength(2);
    expect(queue[0]?.testPath).toBe('src/a.test.ts');
    expect(queue[1]?.testId).toBe('');
  });
});

describe('deriveStage and rows', () => {
  it('joins diagnosis by path when testId differs', () => {
    const rows = buildTestRows(
      [{ testId: 'path_name', testPath: 'src/flaky-timing.test.ts', flipRate: 0.4, totalRuns: 10, failedRuns: 4, passedRuns: 6, status: 'detected', detectedAt: '' }],
      [{ testId: 'src_flaky_timing_test_ts', testPath: 'src/flaky-timing.test.ts', cause: 'timing', confidence: 0.8, evidence: [], fixPattern: '', diagnosedAt: '' }],
      [],
      [],
      null,
    );
    expect(rows[0]?.cause).toBe('timing');
    expect(rows[0]?.stage).toBe('diagnosed');
  });

  it('marks failed and quarantined honestly', () => {
    expect(
      deriveStage(
        'n',
        { runId: '', startedAt: '', lastStep: 'fix', currentTestId: null, currentStep: null, attempts: {}, completedTests: [], failedTests: [], quarantinedTests: ['n'], crashLog: [], updatedAt: '' },
        undefined,
        undefined,
        undefined,
      ),
    ).toBe('quarantined');
    expect(
      deriveStage('n', null, undefined, {
        testId: 'n',
        testPath: 'x',
        cause: 'network',
        fixApplied: false,
        filesChanged: [],
        attempts: 3,
        status: 'failed',
        fixedAt: '',
      }, undefined),
    ).toBe('failed');
  });
});

describe('report helpers', () => {
  it('extracts the required headline line', () => {
    const md = '# Report\n\nSuite flake rate: 16.0% -> 4.0%\n';
    expect(parseHeadlineFromReport(md)).toBe('Suite flake rate: 16.0% -> 4.0%');
  });

  it('formats flake rates against suite size 50', () => {
    const rates = flakeRates(8, 2, 50);
    expect(formatHeadline(rates.before, rates.after)).toBe('Suite flake rate: 16.0% -> 4.0%');
  });

  it('splits step logs on newlines', () => {
    expect(parseStepLog('[t] a\n[t] b\n')).toEqual(['[t] a', '[t] b']);
  });

  it('parses failed fixes', () => {
    const fix = parseFix(JSON.stringify({ testId: 'n', testPath: 'src/n.test.ts', status: 'failed', attempts: 3, reason: 'no patch', filesChanged: [] }));
    expect(fix?.status).toBe('failed');
    expect(fix?.reason).toBe('no patch');
  });
});

describe('loadSnapshot', () => {
  it('handles an empty runs directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-empty-'));
    const snap = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6, nowMs: Date.parse('2026-12-20T18:00:00.000Z') });
    expect(snap.tests).toEqual([]);
    expect(snap.headline).toBe('Suite flake rate: 0.0% -> 0.0%');
    expect(snap.demo).toBe(false);
    expect(snap.sonarGate.status).toBe('UNKNOWN');
  });

  it('ignores truncated JSON files and still returns a snapshot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-partial-'));
    writeFileSync(join(dir, 'state.json'), '{"runId":"partial"');
    writeFileSync(join(dir, 'queue.json'), '[{"testId":');
    mkdirSync(join(dir, 'diagnosis'));
    writeFileSync(join(dir, 'diagnosis', 'a.json'), '{"testId":"a"');
    const snap = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6 });
    expect(snap.state).toBeNull();
    expect(snap.tests).toEqual([]);
    expect(snap.parseWarnings.length).toBeGreaterThan(0);
  });

  it('loads a live-shaped run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-live-'));
    mkdirSync(join(dir, 'diagnosis'));
    mkdirSync(join(dir, 'fixes'));
    mkdirSync(join(dir, 'verification'));
    mkdirSync(join(dir, 'logs'));
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({
        runId: 'live-1',
        startedAt: '2026-12-20T17:00:00.000Z',
        lastStep: 'verify',
        currentTestId: 'a',
        currentStep: 'verified',
        attempts: {},
        completedTests: ['a'],
        failedTests: ['b'],
        quarantinedTests: [],
        crashLog: [],
        updatedAt: '2026-12-20T17:30:00.000Z',
      }),
    );
    writeFileSync(
      join(dir, 'queue.json'),
      JSON.stringify([
        { testId: 'a', testPath: 'src/a.test.ts', flipRate: 0.5, totalRuns: 10, failedRuns: 5, passedRuns: 5, status: 'detected', detectedAt: '' },
        { testId: 'b', testPath: 'src/b.test.ts', flipRate: 0.3, totalRuns: 10, failedRuns: 3, passedRuns: 7, status: 'detected', detectedAt: '' },
      ]),
    );
    writeFileSync(join(dir, 'diagnosis', 'a.json'), JSON.stringify({ testId: 'a', testPath: 'src/a.test.ts', cause: 'timing' }));
    writeFileSync(join(dir, 'fixes', 'a.json'), JSON.stringify({ testId: 'a', testPath: 'src/a.test.ts', status: 'fixed', fixApplied: true, attempts: 1, filesChanged: ['src/a.test.ts'] }));
    writeFileSync(join(dir, 'fixes', 'b.json'), JSON.stringify({ testId: 'b', testPath: 'src/b.test.ts', status: 'failed', fixApplied: false, attempts: 3, reason: 'exhausted' }));
    writeFileSync(
      join(dir, 'verification', 'a.json'),
      JSON.stringify({
        testId: 'a',
        testPath: 'src/a.test.ts',
        verdict: 'PASS',
        attempt: 1,
        repeats: { total: 40, passed: 40, failed: 0 },
        fullSuite: { passed: true, failedTests: [] },
        sonarGate: { status: 'PASSED', conditions: [] },
        rolledBack: false,
      }),
    );
    writeFileSync(join(dir, 'logs', 'step-log.txt'), '[t] detect\n[t] verify\n');

    const snap = loadSnapshot({
      runsDir: dir,
      suiteSize: 50,
      targetHours: 6,
      nowMs: Date.parse('2026-12-20T18:00:00.000Z'),
    });
    expect(snap.tests).toHaveLength(2);
    expect(snap.tests.find((t) => t.testId === 'a')?.stage).toBe('verified');
    expect(snap.tests.find((t) => t.testId === 'b')?.stage).toBe('failed');
    expect(snap.needsYou[0]?.testPath).toBe('src/b.test.ts');
    expect(snap.elapsedMs).toBe(3600000);
    expect(snap.sonarGate.status).toBe('PASSED');
    expect(snap.stepLog).toHaveLength(2);
  });
});

describe('demoSnapshot', () => {
  it('is labeled demo and includes failures, retries, quarantine, and a crash recovery', () => {
    const demo = demoSnapshot();
    expect(demo.demo).toBe(true);
    expect(demo.headline.startsWith('Suite flake rate:')).toBe(true);
    expect(demo.tests.some((t) => t.stage === 'failed')).toBe(true);
    expect(demo.tests.some((t) => t.stage === 'quarantined')).toBe(true);
    expect(demo.crashLog[0]?.resumedFrom).toMatch(/verify step/);
    expect(demo.needsYou.length).toBeGreaterThan(0);
  });
});
