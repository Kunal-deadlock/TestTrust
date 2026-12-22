import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { loadCheckpoint, saveCheckpoint } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const TARGET_APP = join(ROOT, 'target-app');
const REPEATS = 5;

/** Resolve a path inside target-app; returns null for anything outside it. */
export function safeTargetPath(relPath: string, targetApp = TARGET_APP): string | null {
  if (!relPath || relPath.includes('\0')) return null;
  const full = resolve(targetApp, relPath);
  const inside = relative(targetApp, full);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null;
  return full;
}

/** Normalize a repo-relative path for git, or null when it escapes target-app. */
export function safeRelativePath(relPath: string, targetApp = TARGET_APP): string | null {
  const full = safeTargetPath(relPath, targetApp);
  if (!full) return null;
  return relative(targetApp, full).split(sep).join('/');
}

export interface Diagnosis {
  testId: string;
  testPath: string;
  cause: string;
  confidence: number;
  fixPattern: string;
  evidence: string[];
}

export interface FixResult {
  testId: string;
  testPath: string;
  cause: string;
  fixApplied: boolean;
  filesChanged: string[];
  status: 'fixed' | 'failed' | 'skipped';
}

export interface VerificationResult {
  testId: string;
  testPath: string;
  cause: string;
  passed: boolean;
  runs: number;
  failures: number;
  antiCheat: { ok: boolean; violations: string[] };
  status: 'verified' | 'failed';
  reason?: string;
  lastOutput?: string;
  verifiedAt: string;
}

export interface VerifyFixOptions {
  runsDir?: string;
  targetApp?: string;
  repeats?: number;
  runTestFn?: (testPath: string) => { passed: boolean; output: string };
  rollbackFn?: (files: string[]) => void;
}

export interface VerifyAllOptions {
  runsDir?: string;
  targetApp?: string;
  verifyFixFn?: (diagnosis: Diagnosis, fix: FixResult) => Promise<VerificationResult>;
}

function log(msg: string, runsDir = RUNS_DIR): void {
  const ts = new Date().toISOString();
  process.stdout.write(`[verifier] ${msg}\n`);
  try {
    writeFileSync(join(runsDir, 'logs', 'verifier.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
}

function runTest(testPath: string, targetApp = TARGET_APP, runsDir = RUNS_DIR): { passed: boolean; output: string } {
  try {
    const safePath = safeRelativePath(testPath, targetApp);
    if (!safePath) {
      log(`Refusing to run vitest outside target-app: ${testPath}`, runsDir);
      return { passed: false, output: '' };
    }
    const vitestBin = join(targetApp, 'node_modules', 'vitest', 'vitest.mjs');
    const r = spawnSync(process.execPath, [vitestBin, 'run', safePath, '--reporter=dot'], {
      cwd: targetApp,
      encoding: 'utf8',
      timeout: 120000,
    });
    const output = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
    if (r.error) {
      log(`Could not run vitest for ${testPath}: ${r.error.message}`, runsDir);
      return { passed: false, output };
    }
    return { passed: r.status === 0, output };
  } catch (err) {
    log(`Could not run vitest for ${testPath}: ${(err as Error).message}`, runsDir);
    return { passed: false, output: '' };
  }
}

/**
 * Anti-cheat checks. These rules must not be weakened: a fix that skips tests,
 * removes tests, or replaces real assertions with trivial ones is rejected and
 * the fixer's changes are rolled back.
 */
export function antiCheat(source: string): string[] {
  const v: string[] = [];
  const compact = source.replace(/\s+/g, '');
  if (compact.includes('.skip(')) v.push('.skip() used');
  if (compact.includes('.todo(')) v.push('.todo() used');
  if (/\bxit\(/.test(compact) || /\bxdescribe\(/.test(compact)) v.push('xit/xdescribe used');
  if (compact.includes('expect(true).toBe(true)')) v.push('trivial true===true assertion');
  if (compact.includes('expect(1).toBe(1)')) v.push('trivial 1===1 assertion');
  if ((compact.match(/\bit\(/g) || []).length === 0) v.push('no it() tests remain');
  if ((compact.match(/\bexpect\(/g) || []).length === 0) v.push('no expect() assertions remain');
  return v;
}

/**
 * Git rollback safety: restore every file the fixer touched from the last
 * committed state (`git checkout -- <file>`). Only files reported by the fixer
 * are restored. If git cannot restore a file we log it loudly and fail the fix.
 */
export function rollback(files: string[], targetApp = TARGET_APP, runsDir = RUNS_DIR): void {
  for (const f of files) {
    try {
      const safeFile = safeRelativePath(f, targetApp);
      if (!safeFile) {
        log(`WARNING: refusing git rollback outside target-app: ${f}`, runsDir);
        continue;
      }
      const r = spawnSync('git', ['-C', targetApp, 'checkout', '--', safeFile], { encoding: 'utf8', env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin;C:\\Windows\\System32;C:\\Program Files\\Git\\cmd' } });
      if (r.error || r.status !== 0) {
        log(
          `WARNING: git rollback failed for ${safeFile}: ` +
            `${r.error?.message || (r.stderr || '').trim() || `exit ${r.status}`}`,
          runsDir,
        );
      } else {
        log(`Rolled back ${safeFile}`, runsDir);
      }
    } catch (err) {
      log(`WARNING: git rollback threw for ${f}: ${(err as Error).message}`, runsDir);
    }
  }
}

export async function verifyFix(
  diagnosis: Diagnosis,
  fix: FixResult,
  options: VerifyFixOptions = {},
): Promise<VerificationResult> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const targetApp = options.targetApp ?? TARGET_APP;
  const repeats = options.repeats ?? REPEATS;
  const runTestFn = options.runTestFn ?? ((testPath: string) => runTest(testPath, targetApp, runsDir));
  const rollbackFn = options.rollbackFn ?? ((files: string[]) => rollback(files, targetApp, runsDir));
  const testPath = diagnosis.testPath;
  const absPath = safeTargetPath(testPath, targetApp);

  if (!absPath || !existsSync(absPath)) {
    return failedResult(diagnosis, 'test file missing or outside target-app');
  }

  const source = readFileSync(absPath, 'utf8');
  const violations = antiCheat(source);
  if (violations.length > 0) {
    log(`Anti-cheat FAILED for ${testPath}: ${violations.join(', ')}`, runsDir);
    rollbackFn(fix.filesChanged);
    return {
      testId: diagnosis.testId, testPath, cause: diagnosis.cause,
      passed: false, runs: 0, failures: 0,
      antiCheat: { ok: false, violations },
      status: 'failed', reason: `Anti-cheat: ${violations.join(', ')}`,
      verifiedAt: new Date().toISOString(),
    };
  }

  let failures = 0;
  let lastOutput = '';
  for (let i = 0; i < repeats; i++) {
    const r = runTestFn(testPath);
    lastOutput = r.output;
    if (!r.passed) {
      failures++;
      log(`Run ${i + 1}/${repeats} FAILED for ${testPath}`, runsDir);
      break;
    }
    log(`Run ${i + 1}/${repeats} passed for ${testPath}`, runsDir);
  }

  if (failures > 0) {
    rollbackFn(fix.filesChanged);
    return {
      testId: diagnosis.testId, testPath, cause: diagnosis.cause,
      passed: false, runs: repeats, failures,
      antiCheat: { ok: true, violations: [] },
      status: 'failed', reason: 'Test still flaky or broken',
      lastOutput, verifiedAt: new Date().toISOString(),
    };
  }

  log(`VERIFIED ${testPath} stable across ${repeats} runs`, runsDir);
  return {
    testId: diagnosis.testId, testPath, cause: diagnosis.cause,
    passed: true, runs: repeats, failures: 0,
    antiCheat: { ok: true, violations: [] },
    status: 'verified', verifiedAt: new Date().toISOString(),
  };
}

function failedResult(diagnosis: Diagnosis, reason: string): VerificationResult {
  return {
    testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
    passed: false, runs: 0, failures: 0, antiCheat: { ok: false, violations: [] },
    status: 'failed', reason, verifiedAt: new Date().toISOString(),
  };
}

export async function verifyAll(options: VerifyAllOptions = {}): Promise<VerificationResult[]> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const targetApp = options.targetApp ?? TARGET_APP;
  const diagnosisDir = join(runsDir, 'diagnosis');
  const fixesDir = join(runsDir, 'fixes');
  const verifyDir = join(runsDir, 'verification');
  const verifyFixFn = options.verifyFixFn ?? ((d: Diagnosis, f: FixResult) => verifyFix(d, f, { runsDir, targetApp }));

  if (!existsSync(verifyDir)) mkdirSync(verifyDir, { recursive: true });
  if (!existsSync(fixesDir)) {
    log('No fixes found. Run fixer first.', runsDir);
    return [];
  }

  const files = readdirSync(fixesDir).filter((f) => f.endsWith('.json'));
  const results: VerificationResult[] = [];

  for (const file of files) {
    const fix = JSON.parse(readFileSync(join(fixesDir, file), 'utf8')) as FixResult;
    if (fix.status !== 'fixed') continue;

    const diagFile = join(diagnosisDir, `${fix.testId}.json`);
    if (!existsSync(diagFile)) {
      log(`No diagnosis for ${fix.testId}, skipping`, runsDir);
      continue;
    }
    const diagnosis = JSON.parse(readFileSync(diagFile, 'utf8')) as Diagnosis;
    log(`Verifying ${fix.testPath}`, runsDir);
    const result = await verifyFixFn(diagnosis, fix);
    writeFileSync(join(verifyDir, `${fix.testId}.json`), JSON.stringify(result, null, 2));
    results.push(result);
  }

  const passed = results.filter((r) => r.status === 'verified').length;
  log(`Verification complete: ${passed}/${results.length} verified`, runsDir);

  const state = loadCheckpoint(runsDir);
  if (state) {
    state.lastStep = 'verify';
    state.currentStep = 'verified';
    state.currentTestId = null;
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(runsDir, state);
  }

  return results;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  verifyAll().catch((err) => {
    log(`Verifier failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
