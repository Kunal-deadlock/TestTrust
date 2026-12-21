import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { demoSnapshot } from './demo-data.ts';
import {
  buildTestRows,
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
import type {
  Diagnosis,
  FixResult,
  NeedItem,
  Snapshot,
  VerificationResult,
} from './types.ts';

export interface LoadOptions {
  runsDir: string;
  suiteSize: number;
  targetHours: number;
  nowMs?: number;
}

function readText(path: string, warnings: string[], label: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') warnings.push(`${label}: ${(err as Error).message}`);
    return null;
  }
}

function listJsonFiles(dir: string, warnings: string[]): string[] {
  try {
    if (!statSync(dir).isDirectory()) return [];
    return readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') warnings.push(`list ${dir}: ${(err as Error).message}`);
    return [];
  }
}

export function loadSnapshot(options: LoadOptions): Snapshot {
  const warnings: string[] = [];
  const { runsDir, suiteSize, targetHours } = options;
  const nowMs = options.nowMs ?? Date.now();

  const stateRaw = readText(join(runsDir, 'state.json'), warnings, 'state.json');
  const queueRaw = readText(join(runsDir, 'queue.json'), warnings, 'queue.json');
  const reportRaw = readText(join(runsDir, 'morning-report.md'), warnings, 'morning-report.md');
  const stepRaw =
    readText(join(runsDir, 'logs', 'step-log.txt'), warnings, 'step-log.txt') ??
    readText(join(runsDir, 'logs', 'detector.log'), warnings, 'detector.log');

  const state = stateRaw ? parseState(stateRaw) : null;
  if (stateRaw && !state) warnings.push('state.json was truncated or invalid JSON; ignored');
  let queue = parseQueue(queueRaw ?? '[]');
  if (queueRaw && parseJsonSafe(queueRaw) === null) {
    warnings.push('queue.json was truncated or invalid JSON; treated as empty');
    queue = [];
  }

  const diagnoses: Diagnosis[] = [];
  for (const file of listJsonFiles(join(runsDir, 'diagnosis'), warnings)) {
    const raw = readText(join(runsDir, 'diagnosis', file), warnings, file);
    if (!raw) continue;
    const parsed = parseDiagnosis(raw);
    if (parsed) diagnoses.push(parsed);
    else warnings.push(`diagnosis/${file} ignored (invalid JSON)`);
  }

  const fixes: FixResult[] = [];
  for (const file of listJsonFiles(join(runsDir, 'fixes'), warnings)) {
    const raw = readText(join(runsDir, 'fixes', file), warnings, file);
    if (!raw) continue;
    const parsed = parseFix(raw);
    if (parsed) fixes.push(parsed);
    else warnings.push(`fixes/${file} ignored (invalid JSON)`);
  }

  const verifications: VerificationResult[] = [];
  for (const file of listJsonFiles(join(runsDir, 'verification'), warnings)) {
    const raw = readText(join(runsDir, 'verification', file), warnings, file);
    if (!raw) continue;
    const parsed = parseVerification(raw);
    if (parsed) verifications.push(parsed);
    else warnings.push(`verification/${file} ignored (invalid JSON)`);
  }

  const tests = buildTestRows(queue, diagnoses, fixes, verifications, state);
  const flakyBefore = tests.length;
  const stillFlaky = tests.filter((t) => t.stage !== 'verified' && t.stage !== 'merged').length;
  const rates = flakeRates(flakyBefore, stillFlaky, suiteSize);
  const reportHeadline = reportRaw ? parseHeadlineFromReport(reportRaw) : null;

  const lastGate = verifications[verifications.length - 1]?.sonarGate;
  const needsYou: NeedItem[] = [];
  for (const fix of fixes.filter((f) => f.status === 'failed')) {
    needsYou.push({
      testPath: fix.testPath,
      message: `fix exhausted ${fix.attempts} attempts, reason: ${fix.reason ?? 'unknown'}`,
    });
  }
  for (const q of state?.quarantinedTests ?? []) {
    const row = tests.find((t) => t.testId === q);
    needsYou.push({
      testPath: row?.testPath ?? q,
      message: 'quarantined, requires human decision',
    });
  }
  if (lastGate && lastGate.status !== 'PASSED') {
    needsYou.push({
      testPath: 'SonarQube',
      message: `gate ${lastGate.status}; review failing conditions before merge`,
    });
  }

  const started = state?.startedAt ? Date.parse(state.startedAt) : NaN;
  const elapsedMs = Number.isFinite(started) ? Math.max(0, nowMs - started) : 0;

  return {
    demo: false,
    generatedAt: new Date(nowMs).toISOString(),
    suiteSize,
    targetHours,
    elapsedMs,
    flakeRateBefore: rates.before,
    flakeRateAfter: rates.after,
    headline: reportHeadline ?? formatHeadline(rates.before, rates.after),
    state,
    tests,
    counts: {
      detected: tests.length,
      diagnosed: tests.filter((t) => t.stage !== 'detected').length,
      fixApplied: tests.filter((t) =>
        ['fix-applied', 'verified', 'merged', 'failed', 'quarantined'].includes(t.stage),
      ).length,
      verified: tests.filter((t) => t.stage === 'verified' || t.stage === 'merged').length,
      failed: tests.filter((t) => t.stage === 'failed').length,
      quarantined: tests.filter((t) => t.stage === 'quarantined').length,
    },
    sonarGate: {
      status: lastGate?.status ?? 'UNKNOWN',
      conditions: lastGate?.conditions ?? [],
      project: 'testtrust-target-app',
      branch: 'main',
    },
    crashLog: state?.crashLog ?? [],
    needsYou,
    stepLog: stepRaw ? parseStepLog(stepRaw) : [],
    parseWarnings: warnings,
  };
}

export function snapshotForMode(mode: 'live' | 'demo', options: LoadOptions): Snapshot {
  if (mode === 'demo') return demoSnapshot();
  return loadSnapshot(options);
}
