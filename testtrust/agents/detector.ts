import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent } from '@future-agi/omega-core';
import { loadCheckpoint, saveCheckpoint, createInitialState, recordCrash, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const QUEUE_FILE = join(RUNS_DIR, 'queue.json');
const TARGET_APP = join(ROOT, 'target-app');
const DEFAULT_REPEATS = 10;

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
  writeFileSync(join(RUNS_DIR, 'logs', 'detector.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  process.stdout.write(`[detector] ${msg}\n`);
}

function stripAnsi(text: string): string {
  // Vitest colors its verbose output; strip escape codes before parsing.
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function parseVitestOutput(raw: string, repeat: number): TestResult[] {
  const results: TestResult[] = [];
  for (const line of stripAnsi(raw).split(/\r?\n/)) {
    const match = line.match(/^\s*([âœ“Ã—])\s+(.+?)\s+>\s+(.+?)(?:\s+\d+(?:\.\d+)?\s*m?s)?\s*$/);
    if (!match) continue;
    results.push({
      testPath: match[2],
      testName: match[3],
      pass: match[1] === 'âœ“',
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
    log(`Test suite run ${repeat} exited with code: ${e.status}`);
    return parseVitestOutput(String(e.stdout || e.stderr || ''), repeat);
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
    // Flip rate: runs where result differed from the majority result
    const majorityPass = passed >= failed;
    const flips = majorityPass ? failed : passed;
    const flipRate = total > 0 ? flips / total : 0;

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

function loadExistingQueue(): QueueItem[] {
  if (!existsSync(QUEUE_FILE)) return [];
  try {
    return JSON.parse(readFileSync(QUEUE_FILE, 'utf8')) as QueueItem[];
  } catch {
    return [];
  }
}

function saveQueue(queue: QueueItem[]): void {
  writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2));
}

export async function detectFlakyTests(repeats = DEFAULT_REPEATS): Promise<QueueItem[]> {
  ensureDirs();
  const runId = Date.now().toString();
  log(`Starting detection run ${runId} with ${repeats} repeats`);

  // Check for existing checkpoint (crash recovery)
  const state = loadCheckpoint(RUNS_DIR);
  const existingQueue = loadExistingQueue();
  if (state && state.lastStep === 'detect' && existingQueue.length > 0) {
    log(`Resuming from checkpoint: detection already completed for run ${state.runId}`);
    return existingQueue;
  }

  // Record crash recovery if we have an incomplete previous run
  if (state && state.crashLog.length > 0 && !state.crashLog[state.crashLog.length - 1].resumedAt) {
    recordCrash(RUNS_DIR, new Date().toISOString());
    log(`Recovery: previous run stopped at ${state.lastStep}, resuming`);
  }

  // Run the suite `repeats` times and keep every result for flip-rate computation.
  const allTestResults: TestResult[] = [];
  for (let i = 0; i < repeats; i++) {
    log(`Running suite iteration ${i + 1}/${repeats}`);
    const results = runTestSuite(i + 1);
    allTestResults.push(...results);
    log(`Iteration ${i + 1}: ${results.length} test results recorded`);
  }

  const queueMap = computeFlipRate(allTestResults);
  const newQueueItems = Array.from(queueMap.values());

  // Merge with existing queue (idempotent: skip tests already detected with same flip rate)
  const existing = loadExistingQueue();
  const merged = [...newQueueItems];
  for (const item of newQueueItems) {
    const existingIdx = merged.findIndex((q) => q.testId === item.testId);
    if (existingIdx >= 0) {
      // Update flip rate if changed
      merged[existingIdx] = { ...merged[existingIdx], flipRate: item.flipRate, runs: item.runs };
    } else {
      merged.push(item);
    }
  }

  // Sort by flip rate descending
  merged.sort((a, b) => b.flipRate - a.flipRate);

  saveQueue(merged);

  // Update checkpoint
  const newState = createInitialState(runId);
  newState.lastStep = 'detect';
  newState.completedTests = merged.map((q) => q.testId);
  saveCheckpoint(RUNS_DIR, newState);

  recordResume(RUNS_DIR, new Date().toISOString(), 'detect step');

  log(`Detection complete: ${merged.length} flaky tests detected`);
  for (const item of merged) {
    log(`  ${item.testPath} flipRate=${(item.flipRate * 100).toFixed(1)}%`);
  }

  return merged;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/')) {
  const repeats = parseInt(process.argv[2] || String(DEFAULT_REPEATS), 10);
  detectFlakyTests(repeats).catch((err) => {
    log(`Detector failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
