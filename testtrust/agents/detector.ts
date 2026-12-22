import { execSync } from 'node:child_process';
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCheckpoint, saveCheckpoint, createInitialState, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const TARGET_APP = join(ROOT, 'target-app');
const DEFAULT_REPEATS = 10;

// Vitest verbose markers: U+2713 (check) for pass, U+00D7 (times) for fail.
const PASS_MARK = '\u2713';
const FAIL_MARK = '\u00d7';

export interface TestResult {
  testPath: string;
  testName: string;
  pass: boolean;
  error?: string;
  runId: number;
}

export interface QueueItem {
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

export interface DetectOptions {
  runsDir?: string;
  targetApp?: string;
  runSuite?: (repeat: number) => TestResult[];
}

function ensureDirs(runsDir = RUNS_DIR): void {
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(join(runsDir, 'queue'), { recursive: true });
  mkdirSync(join(runsDir, 'diagnosis'), { recursive: true });
  mkdirSync(join(runsDir, 'fixes'), { recursive: true });
  mkdirSync(join(runsDir, 'verification'), { recursive: true });
  mkdirSync(join(runsDir, 'logs'), { recursive: true });
}

function log(msg: string, runsDir = RUNS_DIR): void {
  const ts = new Date().toISOString();
  try {
    writeFileSync(join(runsDir, 'logs', 'detector.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
  process.stdout.write(`[detector] ${msg}\n`);
}

function stripAnsi(text: string): string {
  // Vitest colors its verbose output; strip escape codes before parsing.
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

export function parseVitestOutput(raw: string, repeat: number): TestResult[] {
  const results: TestResult[] = [];
  for (const rawLine of stripAnsi(raw).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length < 4) continue;
    const mark = line[0];
    if (mark !== PASS_MARK && mark !== FAIL_MARK) continue;
    const rest = line.slice(1).trimStart();
    const sep = rest.indexOf(' > ');
    if (sep <= 0) continue;
    const testPath = rest.slice(0, sep).trim();
    let testName = rest.slice(sep + 3).trim();
    // Vitest verbose lines end with the duration, e.g. "12ms" or "0.5s".
    const space = testName.lastIndexOf(' ');
    if (space > 0) {
      const tail = testName.slice(space + 1);
      if (/^\d+(?:\.\d+)?m?s$/.test(tail)) testName = testName.slice(0, space).trim();
    }
    if (!testPath || !testName) continue;
    results.push({
      testPath,
      testName,
      pass: mark === PASS_MARK,
      runId: repeat,
    });
  }
  return results;
}

function runTestSuite(repeat: number, targetApp = TARGET_APP): TestResult[] {
  try {
    const output = execSync(`npx vitest run --reporter=verbose`, {
      cwd: targetApp,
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

export function computeFlipRate(results: TestResult[]): Map<string, QueueItem> {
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

function saveQueue(queue: QueueItem[], queueFile: string): void {
  writeFileSync(queueFile, JSON.stringify(queue, null, 2));
}

export async function detectFlakyTests(
  repeats = DEFAULT_REPEATS,
  options: DetectOptions = {},
): Promise<QueueItem[]> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const queueFile = join(runsDir, 'queue.json');
  const targetApp = options.targetApp ?? TARGET_APP;
  const runSuite = options.runSuite ?? ((repeat: number) => runTestSuite(repeat, targetApp));
  ensureDirs(runsDir);
  const runId = Date.now().toString();
  log(`Starting detection run ${runId} with ${repeats} repeats`, runsDir);

  // If the previous run was interrupted mid-step, close its crash entry.
  const state = loadCheckpoint(runsDir);
  if (state && state.crashLog.length > 0) {
    const lastCrash = state.crashLog[state.crashLog.length - 1];
    if (!lastCrash.resumedAt) {
      const resumedAt = new Date().toISOString();
      const resumedFrom = `recovery before detect (last step: ${state.lastStep})`;
      recordResume(runsDir, resumedAt, resumedFrom);
      lastCrash.resumedAt = resumedAt;
      lastCrash.resumedFrom = resumedFrom;
      log(`Recovery: resumed from the last saved step (${state.lastStep})`, runsDir);
    }
  }

  // Always scan fresh: the queue is rebuilt from this run's results.
  const allTestResults: TestResult[] = [];
  for (let i = 0; i < repeats; i++) {
    log(`Running suite iteration ${i + 1}/${repeats}`, runsDir);
    const results = runSuite(i + 1);
    allTestResults.push(...results);
    const passed = results.filter((r) => r.pass).length;
    log(
      `Iteration ${i + 1}: scanned ${results.length} test results ` +
        `(${passed} passed, ${results.length - passed} failed)`,
      runsDir,
    );
  }

  const queueMap = computeFlipRate(allTestResults);
  const queueItems = Array.from(queueMap.values()).sort((a, b) => b.flipRate - a.flipRate);

  const uniqueScanned = new Set(allTestResults.map((r) => `${r.testPath}::${r.testName}`)).size;
  if (uniqueScanned === 0) {
    log('Warning: parsed 0 test cases across all repeats. Detection cannot flag flaky tests.', runsDir);
  }
  saveQueue(queueItems, queueFile);

  // Update checkpoint, keeping any crash log and completed work intact.
  const newState = state ?? createInitialState(runId);
  newState.runId = runId;
  newState.lastStep = 'detect';
  newState.currentStep = 'detected';
  newState.completedTests = queueItems.map((q) => q.testId);
  saveCheckpoint(runsDir, newState);

  log(
    `Detection complete: ${allTestResults.length} test executions parsed across ${repeats} runs; ` +
      `${uniqueScanned} test cases scanned, ${queueItems.length} flaky flagged`,
    runsDir,
  );
  for (const item of queueItems) {
    log(
      `  ${item.testPath} flipRate=${(item.flipRate * 100).toFixed(1)}% ` +
        `(${item.failedRuns}/${item.totalRuns} runs failed)`,
      runsDir,
    );
  }

  return queueItems;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  const repeats = Number.parseInt(process.argv[2] || String(DEFAULT_REPEATS), 10);
  detectFlakyTests(repeats).catch((err) => {
    log(`Detector failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
