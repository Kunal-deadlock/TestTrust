import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTestRows,
  deriveStage,
  flakeRates,
  formatHeadline,
  parseDiagnosis,
  parseFix,
  parseHeadlineFromReport,
  parseJsonSafe,
  parseQueue,
  parseState,
  parseStepLog,
  parseVerification,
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

  it('defaults malformed optional collections and ignores non-object crash entries', () => {
    const state = parseState(JSON.stringify({
      crashLog: [null, { stoppedAt: 4, resumedAt: 3, resumedFrom: null }],
      attempts: { bad: '2', good: 2 },
      currentTestId: 7,
      completedTests: ['valid', 2],
    }));

    expect(state?.crashLog).toEqual([{ stoppedAt: '', resumedAt: null, resumedFrom: null }]);
    expect(state?.attempts).toEqual({ bad: 0, good: 2 });
    expect(state?.currentTestId).toBeNull();
    expect(state?.completedTests).toEqual(['valid']);
    expect(parseState(JSON.stringify({ crashLog: {}, attempts: [] }))?.crashLog).toEqual([]);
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
    expect(rows[0]?.failedRuns).toBe(4);
    expect(rows[0]?.totalRuns).toBe(10);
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

  it('normalizes all fix statuses and rejects malformed diagnoses', () => {
    expect(parseFix('null')).toBeNull();
    expect(parseFix(JSON.stringify({ status: 'fixed', fixApplied: true }))?.status).toBe('fixed');
    expect(parseFix(JSON.stringify({ status: 'skipped' }))?.status).toBe('skipped');
    expect(parseFix(JSON.stringify({ status: 'unexpected', reason: 7 }))?.reason).toBeUndefined();
    expect(parseDiagnosis('null')).toBeNull();
    expect(parseDiagnosis(JSON.stringify({ evidence: ['one', 2] }))?.evidence).toEqual(['one']);
  });

  it('accepts legacy and agent verification shapes, including failed anti-cheat', () => {
    expect(parseVerification('null')).toBeNull();
    expect(parseVerification(JSON.stringify({
      verdict: 'PASS',
      repeats: { total: 4, failed: 1, passed: 3 },
      antiCheat: null,
    }))).toMatchObject({
      verdict: 'PASS',
      repeats: { total: 4, passed: 3, failed: 1 },
      antiCheat: { ok: true, violations: [] },
    });
    expect(parseVerification(JSON.stringify({ passed: true, antiCheat: { ok: false, violations: ['skip'] } })))
      .toMatchObject({ verdict: 'PASS', antiCheat: { ok: false, violations: ['skip'] } });
    expect(parseVerification(JSON.stringify({ verdict: 'FAIL' }))?.verdict).toBe('FAIL');
  });

  it('derives merged, fix-applied, and detected stages from their independent signals', () => {
    const passed = parseVerification(JSON.stringify({ passed: true }));
    expect(deriveStage('n', { ...parseState('{}')!, lastStep: 'merged' }, undefined, undefined, passed ?? undefined))
      .toBe('merged');
    expect(deriveStage('n', null, undefined, {
      testId: 'n', testPath: 'x', cause: '', fixApplied: true, filesChanged: [],
      attempts: 1, status: 'skipped', fixedAt: '',
    }, undefined)).toBe('fix-applied');
    expect(deriveStage('n', null, undefined, undefined, undefined)).toBe('detected');
  });
});

describe('loadSnapshot', () => {
  it('builds timeline, evidence, and before-flake rates from live artifacts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-timeline-'));
    mkdirSync(join(dir, 'logs'));
    mkdirSync(join(dir, 'diagnosis'));
    mkdirSync(join(dir, 'fixes'));
    mkdirSync(join(dir, 'verification'));
    writeFileSync(join(dir, 'omega-run.json'), JSON.stringify({
      runId: 'run-1',
      startedAt: '2026-12-20T17:00:00.000Z',
      endsAt: '2026-12-20T23:00:00.000Z',
      targetHours: 6,
      status: 'running',
      iteration: 2,
    }));
    writeFileSync(join(dir, 'queue.json'), JSON.stringify([
      { testId: 'a', testPath: 'src/a.test.ts', flipRate: 0.4 },
    ]));
    writeFileSync(join(dir, 'diagnosis', 'a.json'), JSON.stringify({
      testId: 'a',
      testPath: 'src/a.test.ts',
      cause: 'timing',
      diagnosedAt: '2026-12-20T17:05:00.000Z',
    }));
    writeFileSync(join(dir, 'fixes', 'a.json'), JSON.stringify({
      testId: 'a',
      testPath: 'src/a.test.ts',
      status: 'fixed',
      fixedAt: '2026-12-20T17:10:00.000Z',
    }));
    writeFileSync(join(dir, 'verification', 'a.json'), JSON.stringify({
      testId: 'a',
      testPath: 'src/a.test.ts',
      passed: true,
      runs: 20,
      failures: 0,
      verifiedAt: '2026-12-20T17:20:00.000Z',
    }));
    writeFileSync(join(dir, 'logs', 'night-shift.jsonl'), [
      JSON.stringify({ ts: '2026-12-20T17:00:00.000Z', runId: 'run-1', event: 'cycle.started', cycle: 1 }),
      JSON.stringify({ ts: '2026-12-20T17:01:00.000Z', runId: 'run-1', event: 'heartbeat', cycle: 1, elapsedMs: 60000 }),
      JSON.stringify({ ts: '2026-12-20T17:02:00.000Z', runId: 'run-1', event: 'omega.workflow.step.started', cycle: 1, nodeId: 'detector', workflowRunId: 'workflow-1' }),
      JSON.stringify({ ts: '2026-12-20T17:03:00.000Z', runId: 'run-1', event: 'omega.workflow.step.finished', cycle: 1, nodeId: 'detector', workflowRunId: 'workflow-1' }),
      JSON.stringify({ ts: '2026-12-20T17:04:00.000Z', runId: 'run-1', event: 'recovery.resumed', stoppedAt: '2026-12-20T17:03:30.000Z', resumedAt: '2026-12-20T17:04:00.000Z', cycle: 1 }),
      JSON.stringify({ ts: '2026-12-20T17:05:00.000Z', runId: 'run-1', event: 'cycle.completed', cycle: 1, status: 'succeeded' }),
      'not json',
    ].join('\n'));
    writeFileSync(join(dir, 'logs', 'detector.log'), [
      '[2026-12-20T17:00:00.000Z] Starting detection run r1 with 20 repeats',
      '[2026-12-20T17:01:00.000Z] src/a.test.ts flipRate=40.0%',
      '[2026-12-20T17:02:00.000Z] Detection complete:',
    ].join('\n'));

    const snap = loadSnapshot({
      runsDir: dir,
      suiteSize: 50,
      targetHours: 6,
      nowMs: Date.parse('2026-12-20T17:30:00.000Z'),
    });

    expect(snap.timeline).toMatchObject({
      runId: 'run-1',
      targetHours: 6,
      status: 'running',
      iteration: 2,
      eventCount: 6,
    });
    expect(snap.timeline?.cycles).toHaveLength(1);
    expect(snap.timeline?.cycles[0]?.steps[0]).toMatchObject({ nodeId: 'detector' });
    expect(snap.timeline?.heartbeats).toHaveLength(1);
    expect(snap.timeline?.resumes).toHaveLength(1);
    expect(snap.evidence[0]).toMatchObject({
      testId: 'a',
      cause: 'timing',
      fixStatus: 'fixed',
      runs: 20,
      failures: 0,
      passed: true,
    });
    expect(snap.beforeRates).toEqual([
      { testPath: 'src/a.test.ts', flipRate: 0.4, repeats: 20, at: '2026-12-20T17:01:00.000Z' },
    ]);
  });

  it('handles an empty runs directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-empty-'));
    const snap = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6, nowMs: Date.parse('2026-12-20T18:00:00.000Z') });
    expect(snap.tests).toEqual([]);
    expect(snap.headline).toBe('Suite flake rate: 0.0% -> 0.0%');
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

  it('loads a live-shaped run including the real verifier and sonar formats', () => {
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
        { testId: 'a', testPath: 'src/a.test.ts', flipRate: 0.5, totalRuns: 10, failedRuns: 5, passedRuns: 5, status: 'detected', detectedAt: '2026-12-20T17:01:00.000Z' },
        { testId: 'b', testPath: 'src/b.test.ts', flipRate: 0.3, totalRuns: 10, failedRuns: 3, passedRuns: 7, status: 'detected', detectedAt: '2026-12-20T17:01:00.000Z' },
      ]),
    );
    writeFileSync(join(dir, 'diagnosis', 'a.json'), JSON.stringify({ testId: 'a', testPath: 'src/a.test.ts', cause: 'timing' }));
    writeFileSync(join(dir, 'fixes', 'a.json'), JSON.stringify({ testId: 'a', testPath: 'src/a.test.ts', status: 'fixed', fixApplied: true, attempts: 1, filesChanged: ['src/a.test.ts'] }));
    writeFileSync(join(dir, 'fixes', 'b.json'), JSON.stringify({ testId: 'b', testPath: 'src/b.test.ts', status: 'failed', fixApplied: false, attempts: 3, reason: 'exhausted' }));
    // Real verifier output shape.
    writeFileSync(
      join(dir, 'verification', 'a.json'),
      JSON.stringify({
        testId: 'a',
        testPath: 'src/a.test.ts',
        cause: 'timing',
        passed: true,
        runs: 5,
        failures: 0,
        antiCheat: { ok: true, violations: [] },
        status: 'verified',
        verifiedAt: '2026-12-20T17:20:00.000Z',
      }),
    );
    writeFileSync(
      join(dir, 'sonar-gate.json'),
      JSON.stringify({
        generatedAt: '2026-12-20T17:25:00.000Z',
        projectKey: 'Kunal-deadlock_TestTrust',
        status: 'NONE',
        passed: false,
        conditions: [],
        openIssues: 29,
      }),
    );
    writeFileSync(join(dir, 'report.md'), '# Report\n\n**Suite flake rate: 4.0% -> 2.0%**\n');
    writeFileSync(join(dir, 'logs', 'step-log.txt'), '[t] detect\n[t] verify\n');

    const snap = loadSnapshot({
      runsDir: dir,
      suiteSize: 50,
      targetHours: 6,
      branch: 'demo-flaky',
      nowMs: Date.parse('2026-12-20T18:00:00.000Z'),
    });
    expect(snap.tests).toHaveLength(2);
    expect(snap.tests.find((t) => t.testId === 'a')?.stage).toBe('verified');
    expect(snap.tests.find((t) => t.testId === 'b')?.stage).toBe('failed');
    expect(snap.needsYou[0]?.testPath).toBe('src/b.test.ts');
    expect(snap.elapsedMs).toBe(3600000);
    expect(snap.headline).toBe('Suite flake rate: 4.0% -> 2.0%');
    expect(snap.sonarGate.status).toBe('NONE');
    expect(snap.sonarGate.project).toBe('Kunal-deadlock_TestTrust');
    expect(snap.sonarGate.openIssues).toBe(29);
    expect(snap.sonarGate.branch).toBe('demo-flaky');
    expect(snap.stepLog).toHaveLength(2);
    expect(snap.lastRunAt).toBe('2026-12-20T17:30:00.000Z');
  });

  it('handles malformed artifacts, fallback files, and Sonar conditions without touching runs/', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-edge-'));
    mkdirSync(join(dir, 'state.json'));
    writeFileSync(join(dir, 'queue.json'), '[]');
    writeFileSync(join(dir, 'morning-report.md'), 'Suite flake rate: 10% -> 0%');
    writeFileSync(join(dir, 'report.json'), JSON.stringify({ generatedAt: '2026-12-20T17:45:00.000Z' }));
    writeFileSync(join(dir, 'sonar-gate.json'), JSON.stringify({
      status: 'error',
      projectKey: '',
      conditions: ['passed', null, { actual: 80, threshold: 85 }],
      openIssues: 'unknown',
      generatedAt: '2026-12-20T17:50:00.000Z',
      warning: 'Sonar endpoint timed out',
    }));
    mkdirSync(join(dir, 'diagnosis'));
    writeFileSync(join(dir, 'diagnosis', 'bad.json'), 'not json');
    writeFileSync(join(dir, 'diagnosis', 'empty.json'), '');
    writeFileSync(join(dir, 'fixes'), 'not a directory');
    mkdirSync(join(dir, 'verification'));
    writeFileSync(join(dir, 'verification', 'v.json'), JSON.stringify({
      testId: 'v',
      testPath: 'src/v.test.ts',
      antiCheat: { ok: false, violations: ['skip'] },
      status: 'failed',
    }));
    mkdirSync(join(dir, 'logs'));
    writeFileSync(join(dir, 'logs', 'detector.log'), '[t] detector fallback');

    const snap = loadSnapshot({
      runsDir: dir,
      suiteSize: 50,
      targetHours: 6,
      nowMs: Date.parse('2026-12-20T18:00:00.000Z'),
    });

    expect(snap.state).toBeNull();
    expect(snap.headline).toBe('Suite flake rate: 10% -> 0%');
    expect(snap.stepLog).toEqual(['[t] detector fallback']);
    expect(snap.sonarGate).toMatchObject({
      status: 'ERROR',
      conditions: ['passed', 'condition: actual=80 (threshold 85)'],
      project: '—',
      openIssues: null,
      warning: 'Sonar endpoint timed out',
    });
    expect(snap.needsYou).toEqual([
      { testPath: 'src/v.test.ts', message: 'anti-cheat violation: skip' },
      { testPath: '—', message: 'quality gate ERROR; review failing conditions before merge' },
    ]);
    expect(snap.parseWarnings).toEqual(expect.arrayContaining([
      expect.stringContaining('state.json:'),
      'diagnosis/bad.json ignored (invalid JSON)',
    ]));

    writeFileSync(join(dir, 'sonar-gate.json'), JSON.stringify({
      status: 'OK',
      projectKey: 'project',
      conditions: [''],
      openIssues: 0,
      generatedAt: 4,
      warning: 'recovered',
    }));
    const okayGate = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6, branch: 'main' });
    expect(okayGate.sonarGate).toMatchObject({
      status: 'OK',
      project: 'project',
      branch: 'main',
      conditions: [],
      openIssues: 0,
      generatedAt: null,
      warning: 'recovered',
    });

    writeFileSync(join(dir, 'sonar-gate.json'), JSON.stringify({ conditions: 'not-an-array' }));
    const invalidConditions = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6 });
    expect(invalidConditions.sonarGate.conditions).toEqual([]);
    expect(invalidConditions.sonarGate.status).toBe('UNKNOWN');
  });

  it('warns when an artifact directory cannot be inspected and Sonar JSON is invalid', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-broken-dir-'));
    symlinkSync('diagnosis', join(dir, 'diagnosis'));
    writeFileSync(join(dir, 'sonar-gate.json'), '{');

    const snapshot = loadSnapshot({ runsDir: dir, suiteSize: 50, targetHours: 6 });

    expect(snapshot.parseWarnings).toEqual(expect.arrayContaining([
      expect.stringContaining('list '),
      'sonar-gate.json ignored (invalid JSON)',
    ]));
  });
});
