import type {
  CrashLogEntry,
  Diagnosis,
  FixResult,
  PipelineStage,
  QueueItem,
  RunState,
  TestRow,
  VerificationResult,
} from './types.ts';

export function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function parseState(raw: string): RunState | null {
  const parsed = parseJsonSafe<unknown>(raw);
  const obj = asRecord(parsed);
  if (!obj) return null;
  const crashRaw = Array.isArray(obj.crashLog) ? obj.crashLog : [];
  const crashLog: CrashLogEntry[] = crashRaw
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => ({
      stoppedAt: asString(entry.stoppedAt),
      resumedAt: typeof entry.resumedAt === 'string' ? entry.resumedAt : null,
      resumedFrom: typeof entry.resumedFrom === 'string' ? entry.resumedFrom : null,
    }));
  const attemptsRaw = asRecord(obj.attempts) ?? {};
  const attempts: Record<string, number> = {};
  for (const [key, val] of Object.entries(attemptsRaw)) {
    attempts[key] = asNumber(val, 0);
  }
  return {
    runId: asString(obj.runId, 'unknown'),
    startedAt: asString(obj.startedAt),
    lastStep: asString(obj.lastStep, 'start'),
    currentTestId: typeof obj.currentTestId === 'string' ? obj.currentTestId : null,
    currentStep: typeof obj.currentStep === 'string' ? obj.currentStep : null,
    attempts,
    completedTests: asStringArray(obj.completedTests),
    failedTests: asStringArray(obj.failedTests),
    quarantinedTests: asStringArray(obj.quarantinedTests),
    crashLog,
    updatedAt: asString(obj.updatedAt),
  };
}

export function parseQueue(raw: string): QueueItem[] {
  const parsed = parseJsonSafe<unknown>(raw);
  if (!Array.isArray(parsed)) return [];
  const items: QueueItem[] = [];
  for (const item of parsed) {
    const obj = asRecord(item);
    if (!obj) continue;
    items.push({
      testId: asString(obj.testId),
      testPath: asString(obj.testPath),
      flipRate: asNumber(obj.flipRate),
      totalRuns: asNumber(obj.totalRuns),
      failedRuns: asNumber(obj.failedRuns),
      passedRuns: asNumber(obj.passedRuns),
      status: asString(obj.status, 'detected'),
      detectedAt: asString(obj.detectedAt),
    });
  }
  return items;
}

export function parseDiagnosis(raw: string): Diagnosis | null {
  const obj = asRecord(parseJsonSafe<unknown>(raw));
  if (!obj) return null;
  return {
    testId: asString(obj.testId),
    testPath: asString(obj.testPath),
    cause: asString(obj.cause, 'unknown'),
    confidence: asNumber(obj.confidence),
    evidence: asStringArray(obj.evidence),
    fixPattern: asString(obj.fixPattern),
    diagnosedAt: asString(obj.diagnosedAt),
  };
}

export function parseFix(raw: string): FixResult | null {
  const obj = asRecord(parseJsonSafe<unknown>(raw));
  if (!obj) return null;
  const statusRaw = asString(obj.status, 'skipped');
  const status: FixResult['status'] =
    statusRaw === 'fixed' || statusRaw === 'failed' || statusRaw === 'skipped'
      ? statusRaw
      : 'skipped';
  return {
    testId: asString(obj.testId),
    testPath: asString(obj.testPath),
    cause: asString(obj.cause, 'unknown'),
    fixApplied: obj.fixApplied === true,
    filesChanged: asStringArray(obj.filesChanged),
    attempts: asNumber(obj.attempts, 0),
    status,
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    fixedAt: asString(obj.fixedAt),
  };
}

export function parseVerification(raw: string): VerificationResult | null {
  const obj = asRecord(parseJsonSafe<unknown>(raw));
  if (!obj) return null;
  const repeats = asRecord(obj.repeats);
  const fullSuite = asRecord(obj.fullSuite);
  const sonar = asRecord(obj.sonarGate);
  const anti = asRecord(obj.antiCheat);
  // Accept both the agent verifier shape (status/passed/runs/failures) and the
  // older morning-report shape (verdict/repeats).
  const verdict: 'PASS' | 'FAIL' =
    obj.verdict === 'PASS' || obj.status === 'verified' || obj.passed === true
      ? 'PASS'
      : 'FAIL';
  const runs = asNumber(obj.runs, asNumber(repeats?.total, 0));
  const failures = asNumber(obj.failures, asNumber(repeats?.failed, 0));
  return {
    testId: asString(obj.testId),
    testPath: asString(obj.testPath),
    verdict,
    attempt: asNumber(obj.attempt, 1),
    repeats: {
      total: runs,
      passed: asNumber(repeats?.passed, Math.max(0, runs - failures)),
      failed: failures,
    },
    fullSuite: {
      passed: fullSuite?.passed === true,
      failedTests: asStringArray(fullSuite?.failedTests),
    },
    sonarGate: {
      status: asString(sonar?.status, 'UNKNOWN'),
      conditions: asStringArray(sonar?.conditions),
    },
    antiCheat: {
      ok: anti ? anti.ok !== false : true,
      violations: asStringArray(anti?.violations),
    },
    rolledBack: obj.rolledBack === true,
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    verifiedAt: asString(obj.verifiedAt),
  };
}

export function parseHeadlineFromReport(markdown: string): string | null {
  const match = markdown.match(/Suite flake rate:\s*[^\n*]+/i);
  return match ? match[0].trim() : null;
}

export function parseStepLog(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function deriveStage(
  testId: string,
  state: RunState | null,
  diagnosis: Diagnosis | undefined,
  fix: FixResult | undefined,
  verification: VerificationResult | undefined,
): PipelineStage {
  if (state?.quarantinedTests.includes(testId)) return 'quarantined';
  if (state?.failedTests.includes(testId) || fix?.status === 'failed') return 'failed';
  if (verification?.verdict === 'PASS') {
    return state?.lastStep === 'merged' ? 'merged' : 'verified';
  }
  if (fix?.status === 'fixed' || fix?.fixApplied) return 'fix-applied';
  if (diagnosis) return 'diagnosed';
  return 'detected';
}

export function matchByIdOrPath<T extends { testId: string; testPath: string }>(
  items: T[],
  testId: string,
  testPath: string,
): T | undefined {
  return items.find((item) => item.testId === testId || item.testPath === testPath);
}

export function buildTestRows(
  queue: QueueItem[],
  diagnoses: Diagnosis[],
  fixes: FixResult[],
  verifications: VerificationResult[],
  state: RunState | null,
): TestRow[] {
  const rows: TestRow[] = [];
  const seen = new Set<string>();
  const knownPaths = new Set<string>();
  const toRow = (
    testId: string,
    testPath: string,
    flipRate: number,
    totalRuns: number,
    failedRuns: number,
  ): TestRow => {
    const diagnosis = matchByIdOrPath(diagnoses, testId, testPath);
    const fix = matchByIdOrPath(fixes, testId, testPath);
    const verification = matchByIdOrPath(verifications, testId, testPath);
    const stage = deriveStage(testId, state, diagnosis, fix, verification);
    const succeeded = stage === 'verified' || stage === 'merged';
    return {
      testId,
      testPath,
      cause: diagnosis?.cause ?? 'unknown',
      stage,
      flipRateBefore: flipRate,
      flipRateAfter: succeeded ? 0 : flipRate,
      totalRuns,
      failedRuns,
      attempts: fix?.attempts ?? verification?.attempt ?? state?.attempts[testId] ?? 0,
      reason: fix?.reason ?? verification?.reason,
    };
  };
  for (const item of queue) {
    rows.push(toRow(item.testId, item.testPath, item.flipRate, item.totalRuns, item.failedRuns));
    seen.add(item.testId);
    knownPaths.add(item.testPath);
  }
  // Include already-processed tests from diagnosis/fix/verification artifacts
  // even when the current queue is empty (for example after a clean rescan).
  for (const source of [...diagnoses, ...fixes, ...verifications]) {
    if (seen.has(source.testId) || knownPaths.has(source.testPath)) continue;
    rows.push(toRow(source.testId, source.testPath, 0, 0, 0));
    seen.add(source.testId);
    knownPaths.add(source.testPath);
  }
  return rows.sort((a, b) => a.testPath.localeCompare(b.testPath));
}

export function formatHeadline(before: number, after: number): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return `Suite flake rate: ${pct(before)} -> ${pct(after)}`;
}

export function flakeRates(flakyBefore: number, flakyAfter: number, suiteSize: number): {
  before: number;
  after: number;
} {
  const denom = suiteSize > 0 ? suiteSize : 1;
  return { before: flakyBefore / denom, after: Math.max(0, flakyAfter) / denom };
}
