import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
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
  SonarGate,
  VerificationResult,
} from './types.ts';

export interface LoadOptions {
  runsDir: string;
  suiteSize: number;
  targetHours: number;
  branch?: string;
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

function latestIso(values: Array<string | null | undefined>): string {
  let best = '';
  let bestMs = -Infinity;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best || new Date(0).toISOString();
}

function parseSonarGate(raw: string | null, branch: string, warnings: string[]): SonarGate {
  const fallback: SonarGate = {
    status: 'UNKNOWN',
    conditions: [],
    project: '—',
    branch: branch || '—',
    openIssues: null,
    generatedAt: null,
  };
  if (!raw) return fallback;
  const obj = parseJsonSafe<Record<string, unknown>>(raw);
  if (!obj) {
    warnings.push('sonar-gate.json ignored (invalid JSON)');
    return fallback;
  }
  const rawStatus = typeof obj.status === 'string' ? obj.status.toUpperCase() : 'UNKNOWN';
  // Sonar API uses OK/ERROR/NONE; older verification files used PASSED/FAILED.
  const status =
    rawStatus === 'OK' ? 'OK' : rawStatus === 'ERROR' ? 'ERROR' : rawStatus;
  const conditions = Array.isArray(obj.conditions)
    ? obj.conditions
        .map((c) => {
          if (typeof c === 'string') return c;
          const rec = c as Record<string, unknown>;
          if (!rec || typeof rec !== 'object') return null;
          const metric = typeof rec.metric === 'string' ? rec.metric : 'condition';
          return `${metric}: actual=${String(rec.actual ?? '?')} (threshold ${String(rec.threshold ?? '?')})`;
        })
        .filter((c): c is string => typeof c === 'string' && c.length > 0)
    : [];
  return {
    status,
    conditions,
    project: typeof obj.projectKey === 'string' && obj.projectKey ? obj.projectKey : '—',
    branch: branch || '—',
    openIssues: typeof obj.openIssues === 'number' ? obj.openIssues : null,
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : null,
    warning: typeof obj.warning === 'string' ? obj.warning : undefined,
  };
}

export function loadSnapshot(options: LoadOptions): Snapshot {
  const warnings: string[] = [];
  const { runsDir, suiteSize, targetHours, branch = '' } = options;
  const nowMs = options.nowMs ?? Date.now();

  const stateRaw = readText(join(runsDir, 'state.json'), warnings, 'state.json');
  const queueRaw = readText(join(runsDir, 'queue.json'), warnings, 'queue.json');
  const reportRaw =
    readText(join(runsDir, 'report.md'), warnings, 'report.md') ??
    readText(join(runsDir, 'morning-report.md'), warnings, 'morning-report.md');
  const reportJsonRaw = readText(join(runsDir, 'report.json'), warnings, 'report.json');
  const sonarRaw = readText(join(runsDir, 'sonar-gate.json'), warnings, 'sonar-gate.json');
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

  const reportJson = reportJsonRaw ? parseJsonSafe<Record<string, any>>(reportJsonRaw) : null;
  const tests = buildTestRows(queue, diagnoses, fixes, verifications, state);
  const flakyBefore = tests.length;
  const stillFlaky = tests.filter((t) => t.stage !== 'verified' && t.stage !== 'merged').length;
  const rates = flakeRates(flakyBefore, stillFlaky, suiteSize);
  const reportHeadline = reportRaw ? parseHeadlineFromReport(reportRaw) : null;

  const sonarGate = parseSonarGate(sonarRaw, branch, warnings);
  const needsYou: NeedItem[] = [];
  for (const fix of fixes.filter((f) => f.status === 'failed')) {
    needsYou.push({
      testPath: fix.testPath,
      message: `fix exhausted ${fix.attempts} attempts, reason: ${fix.reason ?? 'unknown'}`,
    });
  }
  for (const v of verifications.filter((x) => !x.antiCheat.ok)) {
    needsYou.push({
      testPath: v.testPath,
      message: `anti-cheat violation: ${v.antiCheat.violations.join(', ') || v.reason || 'rejected'}`,
    });
  }
  for (const q of state?.quarantinedTests ?? []) {
    const row = tests.find((t) => t.testId === q);
    needsYou.push({
      testPath: row?.testPath ?? q,
      message: 'quarantined, requires human decision',
    });
  }
  if (sonarGate.status !== 'UNKNOWN' && sonarGate.status !== 'OK' && sonarGate.status !== 'NONE') {
    needsYou.push({
      testPath: sonarGate.project,
      message: `quality gate ${sonarGate.status}; review failing conditions before merge`,
    });
  }

  const started = state?.startedAt ? Date.parse(state.startedAt) : Number.NaN;
  const elapsedMs = Number.isFinite(started) ? Math.max(0, nowMs - started) : 0;

  const lastRunAt = latestIso([
    state?.updatedAt,
    reportJson && typeof reportJson.generatedAt === 'string' ? reportJson.generatedAt : null,
    sonarGate.generatedAt,
    ...queue.map((q) => q.detectedAt),
  ]);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    lastRunAt,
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
    sonarGate,
    crashLog: state?.crashLog ?? [],
    needsYou,
    stepLog: stepRaw ? parseStepLog(stepRaw) : [],
    parseWarnings: warnings,
  };
}

export function liveSnapshot(options: LoadOptions): Snapshot {
  return loadSnapshot(options);
}
