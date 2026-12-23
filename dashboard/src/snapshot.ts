import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildTestRows,
  flakeRates,
  formatHeadline,
  matchByIdOrPath,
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
  BeforeRate,
  Diagnosis,
  FixResult,
  HeartbeatPoint,
  LogCycle,
  NeedItem,
  ResumeMarker,
  Snapshot,
  SonarGate,
  TestEvidence,
  Timeline,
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

function parseBeforeRates(raw: string | null): BeforeRate[] {
  if (!raw) return [];
  const byPath = new Map<string, BeforeRate>();
  let repeats: number | null = null;
  let detectedAt: string | null = null;
  for (const line of raw.split(/\r?\n/)) {
    const start = line.match(/^\[([^\]]+)\]\s+Starting detection run \S+ with (\d+) repeats/);
    if (start) {
      repeats = Number.parseInt(start[2], 10);
      continue;
    }
    const complete = line.match(/^\[([^\]]+)\]\s+Detection complete:/);
    if (complete) {
      detectedAt = complete[1];
      continue;
    }
    const item = line.match(/^\[([^\]]+)\]\s+(\S+\.test\.ts) flipRate=([0-9.]+)%/);
    if (item) {
      byPath.set(item[2], {
        testPath: item[2],
        flipRate: Number.parseFloat(item[3]) / 100,
        repeats,
        at: detectedAt ?? item[1],
      });
    }
  }
  return Array.from(byPath.values()).sort((a, b) => a.testPath.localeCompare(b.testPath));
}

function parseNightLog(
  raw: string | null,
  runId: string,
): {
  cycles: LogCycle[];
  heartbeats: HeartbeatPoint[];
  resumes: ResumeMarker[];
  firstAt: string | null;
  lastAt: string | null;
  eventCount: number;
  elapsedMsFromLog: number;
  interruptedMs: number;
} {
  const empty = {
    cycles: [] as LogCycle[],
    heartbeats: [] as HeartbeatPoint[],
    resumes: [] as ResumeMarker[],
    firstAt: null as string | null,
    lastAt: null as string | null,
    eventCount: 0,
    elapsedMsFromLog: 0,
    interruptedMs: 0,
  };
  if (!raw) return empty;
  const cycles = new Map<number, LogCycle & { steps: LogCycle['steps'] }>();
  const openSteps = new Map<string, { startedAt: string; nodeId: string }>();
  const heartbeats: HeartbeatPoint[] = [];
  const resumes: ResumeMarker[] = [];
  const pauses: Array<{ stoppedMs: number; resumedMs: number }> = [];
  let firstMs = Infinity;
  let lastMs = -Infinity;
  let firstAt: string | null = null;
  let lastAt: string | null = null;
  let maxElapsed = 0;
  let eventCount = 0;

  function ensureCycle(cycle: number): LogCycle & { steps: LogCycle['steps'] } {
    let entry = cycles.get(cycle);
    if (!entry) {
      entry = { cycle, startedAt: '', completedAt: null, status: 'unknown', heartbeats: 0, steps: [] };
      cycles.set(cycle, entry);
    }
    return entry;
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const ev = parseJsonSafe<Record<string, unknown>>(trimmed);
    if (!ev || typeof ev.ts !== 'string') continue;
    if (runId && ev.runId !== runId) continue;
    eventCount++;
    const ms = Date.parse(ev.ts);
    if (Number.isFinite(ms)) {
      if (ms < firstMs) {
        firstMs = ms;
        firstAt = ev.ts;
      }
      if (ms > lastMs) {
        lastMs = ms;
        lastAt = ev.ts;
      }
    }
    const cycle = typeof ev.cycle === 'number' ? ev.cycle : null;
    switch (ev.event) {
      case 'cycle.started': {
        if (cycle === null) break;
        const entry = ensureCycle(cycle);
        entry.startedAt = ev.ts;
        break;
      }
      case 'cycle.completed': {
        if (cycle === null) break;
        const entry = ensureCycle(cycle);
        entry.completedAt = ev.ts;
        if (typeof ev.status === 'string') entry.status = ev.status;
        break;
      }
      case 'heartbeat': {
        const elapsed = typeof ev.elapsedMs === 'number' && Number.isFinite(ev.elapsedMs) ? ev.elapsedMs : null;
        if (elapsed !== null && elapsed > maxElapsed) maxElapsed = elapsed;
        heartbeats.push({ ts: ev.ts, cycle: cycle ?? 0, elapsedMs: elapsed });
        if (cycle !== null) ensureCycle(cycle).heartbeats++;
        break;
      }
      case 'omega.workflow.step.started': {
        if (typeof ev.nodeId !== 'string' || cycle === null) break;
        const runKey = typeof ev.workflowRunId === 'string' ? ev.workflowRunId : String(cycle);
        openSteps.set(`${runKey}:${ev.nodeId}`, { startedAt: ev.ts, nodeId: ev.nodeId });
        break;
      }
      case 'omega.workflow.step.finished': {
        if (typeof ev.nodeId !== 'string' || cycle === null) break;
        const runKey = typeof ev.workflowRunId === 'string' ? ev.workflowRunId : String(cycle);
        const key = `${runKey}:${ev.nodeId}`;
        const open = openSteps.get(key);
        if (!open) break;
        openSteps.delete(key);
        ensureCycle(cycle).steps.push({ nodeId: ev.nodeId, startedAt: open.startedAt, endedAt: ev.ts });
        break;
      }
      case 'workflow.resumed':
      case 'run.resumed':
      case 'recovery.resumed': {
        resumes.push({
          ts: ev.ts,
          event: String(ev.event),
          cycle,
          checkpointId: typeof ev.checkpointId === 'string' ? ev.checkpointId : undefined,
        });
        if (ev.event === 'recovery.resumed') {
          const stoppedMs = typeof ev.stoppedAt === 'string' ? Date.parse(ev.stoppedAt) : Number.NaN;
          const resumedRaw = typeof ev.resumedAt === 'string' ? ev.resumedAt : ev.ts;
          const resumedMs = Date.parse(resumedRaw);
          if (Number.isFinite(stoppedMs) && Number.isFinite(resumedMs) && resumedMs > stoppedMs) {
            pauses.push({ stoppedMs, resumedMs });
          }
        }
        break;
      }
      default:
        break;
    }
  }

  const list = Array.from(cycles.values())
    .map((c) => ({ ...c, steps: c.steps.slice().sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)) }))
    .sort((a, b) => a.cycle - b.cycle);

  // Heartbeat elapsedMs is wall time since the run started. Remove the time
  // the worker was dead (stoppedAt to resumedAt) so elapsed is active run time.
  function pausedBefore(tMs: number): number {
    let total = 0;
    for (const p of pauses) {
      if (tMs >= p.resumedMs) total += p.resumedMs - p.stoppedMs;
      else if (tMs > p.stoppedMs) total += tMs - p.stoppedMs;
    }
    return total;
  }
  for (const hb of heartbeats) {
    if (hb.elapsedMs !== null) {
      const hbMs = Date.parse(hb.ts);
      if (Number.isFinite(hbMs)) hb.elapsedMs = Math.max(0, hb.elapsedMs - pausedBefore(hbMs));
    }
  }
  const interruptedMs = firstMs !== Infinity && lastMs !== -Infinity ? Math.min(lastMs - firstMs, pausedBefore(lastMs)) : 0;
  if (firstMs !== Infinity && lastMs !== -Infinity) {
    maxElapsed = Math.max(0, lastMs - firstMs - pausedBefore(lastMs));
  }
  return {
    cycles: list,
    heartbeats: heartbeats.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)),
    resumes: resumes.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)),
    firstAt,
    lastAt,
    eventCount,
    elapsedMsFromLog: maxElapsed,
    interruptedMs,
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

  const reportJson = reportJsonRaw ? parseJsonSafe<Record<string, unknown>>(reportJsonRaw) : null;
  const omegaRaw = readText(join(runsDir, 'omega-run.json'), warnings, 'omega-run.json');
  const omega = omegaRaw ? parseJsonSafe<Record<string, unknown>>(omegaRaw) : null;
  const nightRaw = readText(join(runsDir, 'logs', 'night-shift.jsonl'), warnings, 'night-shift.jsonl');
  const detectorRaw = readText(join(runsDir, 'logs', 'detector.log'), warnings, 'detector.log');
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

  const logRunId =
    omega && typeof omega.runId === 'string' && omega.runId
      ? omega.runId
      : (nightRaw?.match(/"runId":"([^"]+)"/g)?.slice(-1)[0]?.match(/"runId":"([^"]+)"/)?.[1] ?? '');
  const logData = parseNightLog(nightRaw, logRunId);
  const tlTargetHours =
    omega && typeof omega.targetHours === 'number' && Number.isFinite(omega.targetHours)
      ? omega.targetHours
      : targetHours;
  const tlStartedAt =
    omega && typeof omega.startedAt === 'string' && omega.startedAt
      ? omega.startedAt
      : (logData.cycles.find((c) => c.startedAt)?.startedAt ?? logData.firstAt ?? '');
  const tlEndsAt =
    omega && typeof omega.endsAt === 'string' && omega.endsAt
      ? omega.endsAt
      : (() => {
          const s = Date.parse(tlStartedAt);
          return Number.isFinite(s) ? new Date(s + tlTargetHours * 3600_000).toISOString() : '';
        })();
  const timeline: Timeline | null =
    logRunId && (logData.eventCount > 0 || tlStartedAt)
      ? {
          runId: logRunId,
          startedAt: tlStartedAt,
          endsAt: tlEndsAt,
          targetHours: tlTargetHours,
          status: omega && typeof omega.status === 'string' ? omega.status : 'unknown',
          iteration: omega && typeof omega.iteration === 'number' ? omega.iteration : null,
          cycles: logData.cycles,
          heartbeats: logData.heartbeats,
          resumes: logData.resumes,
          elapsedMsFromLog: logData.elapsedMsFromLog,
          interruptedMs: logData.interruptedMs,
          lastLogAt: logData.lastAt,
          eventCount: logData.eventCount,
        }
      : null;

  const evidence: TestEvidence[] = tests.map((row) => {
    const diagnosis = matchByIdOrPath(diagnoses, row.testId, row.testPath);
    const fix = matchByIdOrPath(fixes, row.testId, row.testPath);
    const verification = matchByIdOrPath(verifications, row.testId, row.testPath);
    return {
      testId: row.testId,
      testPath: row.testPath,
      cause: row.cause,
      diagnosedAt: diagnosis?.diagnosedAt || null,
      fixedAt: fix?.fixedAt || null,
      fixStatus: fix?.status ?? null,
      verifiedAt: verification?.verifiedAt || null,
      runs: verification ? verification.repeats.total : null,
      failures: verification ? verification.repeats.failed : null,
      passed: verification ? verification.verdict === 'PASS' : null,
    };
  });

  const beforeRates = parseBeforeRates(detectorRaw);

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
    timeline,
    evidence,
    beforeRates,
    parseWarnings: warnings,
  };
}

export function liveSnapshot(options: LoadOptions): Snapshot {
  return loadSnapshot(options);
}
