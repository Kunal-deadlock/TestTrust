import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCheckpoint, saveCheckpoint, createInitialState, recordCrash, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const QUEUE_FILE = join(RUNS_DIR, 'queue.json');
const TARGET_APP = join(ROOT, 'target-app');
const DEFAULT_REPEATS = 10;

// Vitest verbose markers: U+2713 (check) for pass, U+00D7 (times) for fail.
const PASS_MARK = '\u2713';
const FAIL_MARK = '\u00d7';

interface TestResult {
  testPath: string;
  testName: string;
  pass: boolean;
  error?: string;
  runId: number;
}

interface QueueItem {
  testId: string;
  testPath: string;
  flipRate: number;
  totalRuns: number;
  failedRuns: number;
  passedRuns: number;
  runs: TestResult[];
  status: 'detected';
  detectedAt: string;
  cause?: string;
}

function ensureDirs(): void {
  mkdirSync(RUNS_DIR, { recursive: true });
  mkdirSync(join(RUNS_DIR, 'queue'), { recursive: true });
  mkdirSync(join(RUNS_DIR, 'diagnosis'), { recursive: true });
  mkdirSync(join(RUNS_DIR, 'fixes'), { recursive: true });
  mkdirSync(join(RUNS_DIR, 'verification'), { recursive: true });
  mkdirSync(join(RUNS_DIR, 'logs'), { recursive: true });
}

function log(msg: string): void {
  const ts = new Date().toISOString();
  try {
    writeFileSync(join(RUNS_DIR, 'logs', 'detector.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
  process.stdout.write(`[detector] ${msg}\n`);
}

function stripAnsi(text: string): string {
  // Vitest colors its verbose output; strip escape codes before parsing.
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function parseVitestOutput(raw: string, repeat: number): TestResult[] {
  const results: TestResult[] = [];
  const lineRe = new RegExp(
    `^\\s*([${PASS_MARK}${FAIL_MARK}])\\s+(.+?)\\s+>\\s+(.+?)(?:\\s+\\d+(?:\\.\\d+)?\\s*m?s)?\\s*$`,
  );
  for (const line of stripAnsi(raw).split(/\r?\n/)) {
    const match = line.match(lineRe);
    if (!match) continue;
    results.push({
      testPath: match[2],
      testName: match[3],
      pass: match[1] === PASS_MARK,
      runId: repeat,
    });
  }
  return results;
}

function runTestSuite(repeat: number): TestResult[] {
  try {
    const output = execSync(`npx vitest run --reporter=verbose`, {
      cwd: TARGET_APP,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    return parseVitestOutput(output, repeat);
  } catch (err) {
    const e = err as any;
    log(`Test suite run ${repeat} exited with code: ${e.status ?? 'unknown'} (some tests failed or timed out)`);
    const raw = `${e.stdout || ''}\n${e.stderr || ''}`;
    const results = parseVitestOutput(raw, repeat);
    if (results.length === 0) {
      log(`Warning: could not parse any test lines from run ${repeat}. Check the vitest output format.`);
    }
    return results;
  }
}

function computeFlipRate(results: TestResult[]): Map<string, QueueItem> {
  const byTest = new Map<string, TestResult[]>();
  for (const r of results) {
    const key = `${r.testPath}::${r.testName}`;
    if (!byTest.has(key)) byTest.set(key, []);
    byTest.get(key)!.push(r);
  }

  const queue = new Map<string, QueueItem>();
  for (const [key, testRuns] of byTest) {
    const [first] = testRuns;
    const total = testRuns.length;
    const passed = testRuns.filter((r) => r.pass).length;
    const failed = total - passed;
    // Flip rate: runs where the result differed from the majority result.
    const majorityPass = passed >= failed;
    const flips = majorityPass ? failed : passed;
    const flipRate = total > 0 ? flips / total : 0;

    // A test that fails every run is not flaky, but it is still a real bug.
    const alwaysFails = failed === total && total > 0;
    if (flipRate > 0 || alwaysFails) {
      queue.set(key, {
        testId: key.replace(/[^a-zA-Z0-9]/g, '_'),
        testPath: first.testPath,
        flipRate,
        totalRuns: total,
        failedRuns: failed,
        passedRuns: passed,
        runs: testRuns,
        status: 'detected',
        detectedAt: new Date().toISOString(),
        ...(alwaysFails ? { cause: 'real-bug' } : {}),
      });
    }
  }
  return queue;
}

function saveQueue(queue: QueueItem[]): void {
  writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2));
}

export async function detectFlakyTests(repeats = DEFAULT_REPEATS): Promise<QueueItem[]> {
  ensureDirs();
  const runId = Date.now().toString();
  log(`Starting detection run ${runId} with ${repeats} repeats`);

  // Record crash recovery if a previous run was interrupted mid-step.
  const state = loadCheckpoint(RUNS_DIR);
  if (state && state.crashLog.length > 0 && !state.crashLog[state.crashLog.length - 1].resumedAt) {
    recordCrash(RUNS_DIR, new Date().toISOString());
    log(`Recovery: previous run stopped at ${state.lastStep}, resuming`);
  }

  // Always scan fresh: the queue is rebuilt from this run's results.
  const allTestResults: TestResult[] = [];
  for (let i = 0; i < repeats; i++) {
    log(`Running suite iteration ${i + 1}/${repeats}`);
    const results = runTestSuite(i + 1);
    allTestResults.push(...results);
    const passed = results.filter((r) => r.pass).length;
    log(
      `Iteration ${i + 1}: scanned ${results.length} test results ` +
        `(${passed} passed, ${results.length - passed} failed)`,
    );
  }

  const queueMap = computeFlipRate(allTestResults);
  const queueItems = Array.from(queueMap.values()).sort((a, b) => b.flipRate - a.flipRate);

  const uniqueScanned = new Set(allTestResults.map((r) => `${r.testPath}::${r.testName}`)).size;
  if (uniqueScanned === 0) {
    log('Warning: parsed 0 test cases across all repeats. Detection cannot flag flaky tests.');
  }
  saveQueue(queueItems);

  // Update checkpoint
  const newState = state ?? createInitialState(runId);
  newState.runId = runId;
  newState.lastStep = 'detect';
  newState.completedTests = queueItems.map((q) => q.testId);
  saveCheckpoint(RUNS_DIR, newState);
  recordResume(RUNS_DIR, new Date().toISOString(), 'detect step');

  log(
    `Detection complete: ${allTestResults.length} test executions parsed across ${repeats} runs; ` +
      `${uniqueScanned} test cases scanned, ${queueItems.length} flaky flagged`,
  );
  for (const item of queueItems) {
    log(
      `  ${item.testPath} flipRate=${(item.flipRate * 100).toFixed(1)}% ` +
        `(${item.failedRuns}/${item.totalRuns} runs failed)`,
    );
  }

  return queueItems;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  const repeats = parseInt(process.argv[2] || String(DEFAULT_REPEATS), 10);
  detectFlakyTests(repeats).catch((err) => {
    log(`Detector failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
