import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadCheckpoint, saveCheckpoint, createInitialState, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const TARGET_APP = join(ROOT, 'target-app');

interface QueueItem {
  testId: string;
  testPath: string;
  flipRate: number;
  status: string;
  runs: unknown[];
}

interface Diagnosis {
  testId: string;
  testPath: string;
  cause: 'timing' | 'order' | 'shared-state' | 'randomness' | 'date-time' | 'network' | 'race' | 'real-bug';
  confidence: number;
  evidence: string[];
  fixPattern: string;
  diagnosedAt: string;
}

export interface InvestigateOptions {
  runsDir?: string;
  targetApp?: string;
}

function log(msg: string, runsDir = RUNS_DIR): void {
  const ts = new Date().toISOString();
  process.stdout.write(`[investigator] ${msg}\n`);
  try {
    writeFileSync(join(runsDir, 'logs', 'investigator.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
}

function readTestFile(testPath: string, targetApp = TARGET_APP): string {
  const full = join(targetApp, testPath);
  if (existsSync(full)) return readFileSync(full, 'utf8');
  return '';
}

export function classifyCause(testPath: string, testSource: string): Diagnosis {
  const evidence: string[] = [];
  let cause: Diagnosis['cause'] = 'real-bug';
  let confidence = 0.5;
  let fixPattern = 'Investigate manually';

  const lower = testSource.toLowerCase();
  const name = testPath.toLowerCase();

  // Timing/sleeps
  if (lower.includes('settimeout') || lower.includes('setinterval') || lower.includes('delay')) {
    cause = 'timing';
    confidence = 0.85;
    evidence.push('Test uses setTimeout/setInterval or fixed delays');
    fixPattern = 'Replace fixed sleeps with condition-based waiting (poll for expected state)';
  }
  // Shared state
  if (lower.includes('sharedcounter') || lower.includes('globalflag') || lower.includes('let shared')) {
    cause = 'shared-state';
    confidence = 0.9;
    evidence.push('Test mutates module-level shared state');
    fixPattern = 'Isolate state per test; reset in beforeEach/afterEach';
  }
  // Test order
  if (name.includes('order') || lower.includes('globalflag')) {
    cause = 'order';
    confidence = 0.8;
    evidence.push('Test depends on execution order or global state set by another test');
    fixPattern = 'Make tests independent; do not rely on execution order';
  }
  // Randomness
  if (lower.includes('math.random') || lower.includes('random')) {
    cause = 'randomness';
    confidence = 0.9;
    evidence.push('Test uses Math.random() without seeding');
    fixPattern = 'Use deterministic fixtures or seeded PRNG';
  }
  // Date/time
  if (name.includes('date-time') || lower.includes('new date()') || lower.includes('getseconds')) {
    cause = 'date-time';
    confidence = 0.85;
    evidence.push('Test depends on wall-clock time (Date.now, new Date, getSeconds)');
    fixPattern = 'Mock the clock (vi.useFakeTimers) or inject a clock provider';
  }
  // Network
  if (name.includes('network') || lower.includes('fetch(') || lower.includes('axios')) {
    cause = 'network';
    confidence = 0.8;
    evidence.push('Test makes unmocked network calls');
    fixPattern = 'Mock all network calls with vi.mock or a test server';
  }
  // Async race
  if (name.includes('race') || lower.includes('promise.all') || lower.includes('void ')) {
    cause = 'race';
    confidence = 0.8;
    evidence.push('Test does not await all async operations before asserting');
    fixPattern = 'Await every promise; use await Promise.all() for parallel ops';
  }

  return {
    testId: testPath.replace(/[^a-zA-Z0-9]/g, '_'),
    testPath,
    cause,
    confidence,
    evidence,
    fixPattern,
    diagnosedAt: new Date().toISOString(),
  };
}

export async function investigateFlakyTests(options: InvestigateOptions = {}): Promise<Diagnosis[]> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const targetApp = options.targetApp ?? TARGET_APP;
  const queueFile = join(runsDir, 'queue.json');
  const diagnosisDir = join(runsDir, 'diagnosis');

  if (!existsSync(queueFile)) {
    log('No queue file found. Run detector first.', runsDir);
    return [];
  }

  const queue = JSON.parse(readFileSync(queueFile, 'utf8')) as QueueItem[];

  // Check checkpoint for crash recovery
  const state = loadCheckpoint(runsDir);
  if (state && state.lastStep === 'diagnose') {
    log('Diagnosis already completed (checkpoint). Loading results.', runsDir);
    const results: Diagnosis[] = [];
    for (const item of queue) {
      const diagFile = join(diagnosisDir, `${item.testId}.json`);
      if (existsSync(diagFile)) {
        results.push(JSON.parse(readFileSync(diagFile, 'utf8')) as Diagnosis);
      }
    }
    return results;
  }

  if (state && state.crashLog.length > 0) {
    const lastCrash = state.crashLog[state.crashLog.length - 1];
    if (!lastCrash.resumedAt) {
      const resumedAt = new Date().toISOString();
      const resumedFrom = `recovery before investigate (last step: ${state.lastStep})`;
      recordResume(runsDir, resumedAt, resumedFrom);
      lastCrash.resumedAt = resumedAt;
      lastCrash.resumedFrom = resumedFrom;
      log(`Recovery: resuming from the last saved step (${state.lastStep})`, runsDir);
    }
  }

  const diagnoses: Diagnosis[] = [];

  for (const item of queue) {
    log(`Investigating ${item.testPath} (flipRate=${(item.flipRate * 100).toFixed(1)}%)`, runsDir);

    // Classify the root cause from the test source using rule-based evidence.
    const testSource = readTestFile(item.testPath, targetApp);
    const diagnosis = classifyCause(item.testPath, testSource);

    // Write diagnosis to disk
    writeFileSync(join(diagnosisDir, `${diagnosis.testId}.json`), JSON.stringify(diagnosis, null, 2));
    diagnoses.push(diagnosis);

    log(`  Cause: ${diagnosis.cause} (confidence=${(diagnosis.confidence * 100).toFixed(0)}%)`, runsDir);
  }

  // Update checkpoint without losing crash history or earlier completed work.
  const newState = state ?? createInitialState(Date.now().toString());
  newState.lastStep = 'diagnose';
  newState.currentStep = 'diagnosed';
  newState.completedTests = Array.from(new Set([...newState.completedTests, ...queue.map((q) => q.testId)]));
  saveCheckpoint(runsDir, newState);

  log(`Investigation complete: ${diagnoses.length} tests diagnosed`, runsDir);
  return diagnoses;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  investigateFlakyTests().catch((err) => {
    log(`Investigator failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
