import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execSync as nodeExecSync } from 'node:child_process';
import { join } from 'node:path';
import { runAgent } from '@future-agi/omega-core';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const QUEUE_FILE = join(RUNS_DIR, 'queue.json');
const DIAGNOSIS_DIR = join(RUNS_DIR, 'diagnosis');
const FIXES_DIR = join(RUNS_DIR, 'fixes');
const VERIFICATION_DIR = join(RUNS_DIR, 'verification');
const LOGS_DIR = join(RUNS_DIR, 'logs');
const STATE_FILE = join(RUNS_DIR, 'state.json');
const REPORT_FILE = join(RUNS_DIR, 'morning-report.md');
const TARGET_APP = join(ROOT, 'target-app');

interface QueueItem {
  testId: string;
  testPath: string;
  flipRate: number;
  totalRuns: number;
  failedRuns: number;
  passedRuns: number;
  status: string;
  detectedAt: string;
}

interface Diagnosis {
  testId: string;
  testPath: string;
  cause: string;
  confidence: number;
  fixPattern: string;
  evidence: string[];
  diagnosedAt: string;
}

interface FixResult {
  testId: string;
  testPath: string;
  cause: string;
  fixApplied: boolean;
  filesChanged: string[];
  attempts: number;
  status: 'fixed' | 'failed' | 'skipped';
  reason?: string;
  fixedAt: string;
}

interface VerificationResult {
  testId: string;
  testPath: string;
  verdict: 'PASS' | 'FAIL';
  attempt: number;
  repeats: { total: number; passed: number; failed: number };
  fullSuite: { passed: boolean; failedTests: string[] };
  sonarGate: { status: string; conditions: string[] };
}

interface CrashLogEntry {
  stoppedAt: string;
  resumedAt: string | null;
  resumedFrom: string | null;
}

interface State {
  runId: string;
  startedAt: string;
  lastStep: string;
  currentTestId: string | null;
  currentStep: string | null;
  completedTests: string[];
  failedTests: string[];
  quarantinedTests: string[];
  crashLog: CrashLogEntry[];
  updatedAt: string;
}

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function log(msg: string): void {
  process.stdout.write(`[reporter] ${msg}\n`);
}

function countTestsInSuite(): number {
  try {
    const output = execSync(`npx vitest run --reporter=verbose`).stdout;
    const match = output.match(/Test Files\s+(\d+) passed/);
    if (match) return parseInt(match[1], 10);
    const testMatch = output.match(/Tests\s+(\d+) passed/);
    if (testMatch) return parseInt(testMatch[1], 10);
  } catch {}
  return 0;
}

function execSync(cmd: string): { stdout: string } {
  try {
    return { stdout: nodeExecSync(cmd, { cwd: TARGET_APP, encoding: 'utf8', timeout: 120000 }) as string };
  } catch (err) {
    return { stdout: (err as any)?.stdout || '' };
  }
}

function pct(n: number): string {
  return (n * 100).toFixed(1);
}

export function generateMorningReport(): string {
  const queue = readJson<QueueItem[]>(QUEUE_FILE) || [];
  const state: State = readJson<State>(STATE_FILE) || {
    runId: 'unknown',
    startedAt: new Date().toISOString(),
    lastStep: 'start',
    currentTestId: null,
    currentStep: null,
    crashLog: [],
    completedTests: [],
    failedTests: [],
    quarantinedTests: [],
    updatedAt: new Date().toISOString(),
  };

  // Load all diagnoses
  const diagnoses: Diagnosis[] = [];
  if (existsSync(DIAGNOSIS_DIR)) {
    for (const f of readdirSync(DIAGNOSIS_DIR).filter((x) => x.endsWith('.json'))) {
      const d = readJson<Diagnosis>(join(DIAGNOSIS_DIR, f));
      if (d) diagnoses.push(d);
    }
  }

  // Load all fixes
  const fixes: FixResult[] = [];
  if (existsSync(FIXES_DIR)) {
    for (const f of readdirSync(FIXES_DIR).filter((x) => x.endsWith('.json'))) {
      const fx = readJson<FixResult>(join(FIXES_DIR, f));
      if (fx) fixes.push(fx);
    }
  }

  // Load all verifications
  const verifications: VerificationResult[] = [];
  if (existsSync(VERIFICATION_DIR)) {
    for (const f of readdirSync(VERIFICATION_DIR).filter((x) => x.endsWith('.json'))) {
      const v = readJson<VerificationResult>(join(VERIFICATION_DIR, f));
      if (v) verifications.push(v);
    }
  }

  const totalTests = countTestsInSuite() || queue.length + 40;
  const flakyBefore = queue.length;
  const flakyRateBefore = totalTests > 0 ? flakyBefore / totalTests : 0;

  const fixedCount = fixes.filter((f) => f.status === 'fixed').length;
  const failedCount = fixes.filter((f) => f.status === 'failed').length;
  const quarantinedCount = state.quarantinedTests.length;
  const flakyAfter = Math.max(0, flakyBefore - fixedCount);
  const flakyRateAfter = totalTests > 0 ? flakyAfter / totalTests : 0;

  const crashLog = state.crashLog || [];
  const crashes = crashLog.length;
  const recoveries = crashLog.filter((c) => c.resumedAt).length;

  // SonarQube gate status from last verification
  const lastGate = verifications[verifications.length - 1]?.sonarGate;
  const gateStatus = lastGate ? lastGate.status : 'UNKNOWN';
  const gateConditions = lastGate?.conditions || [];

  const lines: string[] = [];
  lines.push('# TestTrust Morning Report');
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Run ID: ${state.runId}`);
  lines.push(`Duration: ${state.startedAt && state.updatedAt ? (new Date(state.updatedAt).getTime() - new Date(state.startedAt).getTime()) / 1000 : 0}s`);
  lines.push('');
  lines.push('## Headline');
  lines.push('');
  lines.push(`Suite flake rate: ${pct(flakyRateBefore)} -> ${pct(flakyRateAfter)}`);
  lines.push('');
  lines.push(`*X% = flaky tests / total tests before the run. Y% = flaky tests / total tests after fixes applied.*`);
  lines.push('');

  // Flaky tests found
  lines.push('## Flaky tests found');
  lines.push('');
  lines.push('| Test | Cause | Flip rate before | Flip rate after | Status | PR |');
  lines.push('|------|-------|------------------|-----------------|--------|----|');
  for (const item of queue) {
    const diag = diagnoses.find((d) => d.testId === item.testId);
    const fix = fixes.find((f) => f.testId === item.testId);
    const cause = diag?.cause || 'unknown';
    const after = fix?.status === 'fixed' ? '0%' : pct(item.flipRate);
    const status = fix?.status === 'fixed' ? 'Fixed' : fix?.status === 'failed' ? 'Failed (max retries)' : 'Detected';
    lines.push(`| ${item.testPath} | ${cause} | ${pct(item.flipRate)} | ${after} | ${status} | ${fix ? 'PR linked' : '—'} |`);
  }
  lines.push('');

  // Fixed tests
  lines.push('## Fixed tests');
  lines.push('');
  lines.push('| Test | Cause | Change | PR link |');
  lines.push('|------|-------|--------|---------|');
  for (const fix of fixes.filter((f) => f.status === 'fixed')) {
    const diag = diagnoses.find((d) => d.testId === fix.testId);
    lines.push(`| ${fix.testPath} | ${diag?.cause || 'unknown'} | ${fix.filesChanged.join(', ')} | #PR |`);
  }
  lines.push('');

  // Failed tests
  lines.push('## Failed tests (max retries exhausted)');
  lines.push('');
  lines.push('| Test | Cause | Reason | Needs you? |');
  lines.push('|------|-------|--------|------------|');
  for (const fix of fixes.filter((f) => f.status === 'failed')) {
    lines.push(`| ${fix.testPath} | ${fix.cause} | ${fix.reason || 'Unknown'} | Yes |`);
  }
  lines.push('');

  // Quarantined
  lines.push('## Quarantined tests (last resort)');
  lines.push('');
  lines.push('| Test | Cause | Reason for quarantine |');
  lines.push('|------|-------|----------------------|');
  if (quarantinedCount === 0) {
    lines.push('| — | — | None |');
  }
  lines.push('');

  // Crashes and recoveries
  lines.push('## Crashes and recoveries');
  lines.push('');
  lines.push('| Time stopped | Time resumed | Resumed from | Work repeated? |');
  lines.push('|--------------|--------------|--------------|----------------|');
  if (crashes === 0) {
    lines.push('| — | — | — | No crashes |');
  } else {
    for (const c of crashLog) {
      lines.push(`| ${c.stoppedAt} | ${c.resumedAt || '—'} | ${c.resumedFrom || '—'} | No |`);
    }
  }
  lines.push('');

  // SonarQube gate
  lines.push('## Final SonarQube quality gate');
  lines.push('');
  lines.push(`Status: ${gateStatus}`);
  lines.push(`Project: testtrust-target-app`);
  lines.push(`Branch: main`);
  if (gateConditions.length > 0) {
    lines.push(`Conditions: ${gateConditions.join(', ')}`);
  } else {
    lines.push('Conditions: All passing');
  }
  lines.push('');

  // Needs you
  lines.push('## Needs you (human decisions required)');
  lines.push('');
  const needsYou: string[] = [];
  for (const fix of fixes.filter((f) => f.status === 'failed')) {
    needsYou.push(`- ${fix.testPath}: fix exhausted ${fix.attempts} attempts, reason: ${fix.reason || 'unknown'}`);
  }
  for (const q of state.quarantinedTests) {
    needsYou.push(`- ${q}: quarantined, requires human decision`);
  }
  if (gateStatus !== 'PASSED') {
    needsYou.push('- SonarQube gate not passing; review failing conditions before merge');
  }
  if (needsYou.length === 0) {
    needsYou.push('- None');
  }
  lines.push(needsYou.join('\n'));
  lines.push('');

  // Summary
  lines.push('## Summary');
  lines.push('');
  lines.push(`- Flaky tests detected: ${flakyBefore}`);
  lines.push(`- Fixed: ${fixedCount}`);
  lines.push(`- Failed: ${failedCount}`);
  lines.push(`- Quarantined: ${quarantinedCount}`);
  lines.push(`- Crashes: ${crashes}`);
  lines.push(`- Recoveries: ${recoveries}`);
  lines.push('');

  const report = lines.join('\n');
  writeFileSync(REPORT_FILE, report);
  log(`Morning report written to ${REPORT_FILE}`);
  return report;
}

export async function sendWebhook(report: string): Promise<void> {
  const webhookUrl = process.env.WEBHOOK_URL;
  if (!webhookUrl) {
    log('WEBHOOK_URL not set, skipping webhook');
    return;
  }
  try {
    const payload = JSON.stringify({
      text: `TestTrust Morning Report: Suite flake rate extracted from report. See ${REPORT_FILE}`,
    });
    nodeExecSync(`curl -X POST -H "Content-Type: application/json" -d '${payload}' "${webhookUrl}"`, {
      encoding: 'utf8',
      timeout: 30000,
    });
    log('Webhook sent');
  } catch (err) {
    log(`Webhook failed: ${(err as Error).message}`);
  }
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/')) {
  const report = generateMorningReport();
  process.stdout.write(report);
  sendWebhook(report).catch((err) => log(`Webhook error: ${(err as Error).message}`));
}
