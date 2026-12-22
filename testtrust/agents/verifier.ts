import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { loadCheckpoint, saveCheckpoint } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const DIAGNOSIS_DIR = join(RUNS_DIR, 'diagnosis');
const FIXES_DIR = join(RUNS_DIR, 'fixes');
const VERIFY_DIR = join(RUNS_DIR, 'verification');
const TARGET_APP = join(ROOT, 'target-app');
const VITEST_BIN = join(TARGET_APP, 'node_modules', 'vitest', 'vitest.mjs');
const REPEATS = 5;

/** Resolve a path inside target-app; returns null for anything outside it. */
export function safeTargetPath(relPath: string): string | null {
  if (!relPath || relPath.includes('\0')) return null;
  const full = resolve(TARGET_APP, relPath);
  const inside = relative(TARGET_APP, full);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null;
  return full;
}

/** Normalize a repo-relative path for git, or null when it escapes target-app. */
export function safeRelativePath(relPath: string): string | null {
  const full = safeTargetPath(relPath);
  if (!full) return null;
  return relative(TARGET_APP, full).split(sep).join('/');
}

interface Diagnosis {
  testId: string;
  testPath: string;
  cause: string;
  confidence: number;
  fixPattern: string;
  evidence: string[];
}

interface FixResult {
  testId: string;
  testPath: string;
  cause: string;
  fixApplied: boolean;
  filesChanged: string[];
  status: 'fixed' | 'failed' | 'skipped';
}

interface VerificationResult {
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

function log(msg: string): void {
  const ts = new Date().toISOString();
  process.stdout.write(`[verifier] ${msg}\n`);
  try {
    writeFileSync(join(RUNS_DIR, 'logs', 'verifier.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
}

function runTest(testPath: string): { passed: boolean; output: string } {
  try {
    const safePath = safeRelativePath(testPath);
    if (!safePath) {
      log(`Refusing to run vitest outside target-app: ${testPath}`);
      return { passed: false, output: '' };
    }
    const r = spawnSync(process.execPath, [VITEST_BIN, 'run', safePath, '--reporter=dot'], {
      cwd: TARGET_APP,
      encoding: 'utf8',
      timeout: 120000,
    });
    const output = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
    if (r.error) {
      log(`Could not run vitest for ${testPath}: ${r.error.message}`);
      return { passed: false, output };
    }
    return { passed: r.status === 0, output };
  } catch (err) {
    log(`Could not run vitest for ${testPath}: ${(err as Error).message}`);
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
function rollback(files: string[]): void {
  for (const f of files) {
    try {
      const safeFile = safeRelativePath(f);
      if (!safeFile) {
        log(`WARNING: refusing git rollback outside target-app: ${f}`);
        continue;
      }
      const r = spawnSync('git', ['-C', TARGET_APP, 'checkout', '--', safeFile], { encoding: 'utf8', env: { ...process.env, PATH: '/usr/local/bin:/usr/bin:/bin;C:\\Windows\\System32;C:\\Program Files\\Git\\cmd' } });
      if (r.error || r.status !== 0) {
        log(
                      `WARNING: git rollback failed for ${safeFile}: ` +
            `${r.error?.message || (r.stderr || '').trim() || `exit ${r.status}`}`,
        );
      } else {
        log(`Rolled back ${safeFile}`);
      }
    } catch (err) {
      log(`WARNING: git rollback threw for ${f}: ${(err as Error).message}`);
    }
  }
}

export async function verifyFix(diagnosis: Diagnosis, fix: FixResult): Promise<VerificationResult> {
  const testPath = diagnosis.testPath;
  const absPath = safeTargetPath(testPath);

  if (!absPath || !existsSync(absPath)) {
    return failedResult(diagnosis, 'test file missing or outside target-app');
  }

  const source = readFileSync(absPath, 'utf8');
  const violations = antiCheat(source);
  if (violations.length > 0) {
    log(`Anti-cheat FAILED for ${testPath}: ${violations.join(', ')}`);
    rollback(fix.filesChanged);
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
  for (let i = 0; i < REPEATS; i++) {
    const r = runTest(testPath);
    lastOutput = r.output;
    if (!r.passed) {
      failures++;
      log(`Run ${i + 1}/${REPEATS} FAILED for ${testPath}`);
      break;
    }
    log(`Run ${i + 1}/${REPEATS} passed for ${testPath}`);
  }

  if (failures > 0) {
    rollback(fix.filesChanged);
    return {
      testId: diagnosis.testId, testPath, cause: diagnosis.cause,
      passed: false, runs: REPEATS, failures,
      antiCheat: { ok: true, violations: [] },
      status: 'failed', reason: 'Test still flaky or broken',
      lastOutput, verifiedAt: new Date().toISOString(),
    };
  }

  log(`VERIFIED ${testPath} stable across ${REPEATS} runs`);
  return {
    testId: diagnosis.testId, testPath, cause: diagnosis.cause,
    passed: true, runs: REPEATS, failures: 0,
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

export async function verifyAll(): Promise<VerificationResult[]> {
  if (!existsSync(VERIFY_DIR)) mkdirSync(VERIFY_DIR, { recursive: true });
  if (!existsSync(FIXES_DIR)) {
    log('No fixes found. Run fixer first.');
    return [];
  }

  const files = readdirSync(FIXES_DIR).filter((f) => f.endsWith('.json'));
  const results: VerificationResult[] = [];

  for (const file of files) {
    const fix = JSON.parse(readFileSync(join(FIXES_DIR, file), 'utf8')) as FixResult;
    if (fix.status !== 'fixed') continue;

    const diagFile = join(DIAGNOSIS_DIR, `${fix.testId}.json`);
    if (!existsSync(diagFile)) {
      log(`No diagnosis for ${fix.testId}, skipping`);
      continue;
    }
    const diagnosis = JSON.parse(readFileSync(diagFile, 'utf8')) as Diagnosis;
    log(`Verifying ${fix.testPath}`);
    const result = await verifyFix(diagnosis, fix);
    writeFileSync(join(VERIFY_DIR, `${fix.testId}.json`), JSON.stringify(result, null, 2));
    results.push(result);
  }

  const passed = results.filter((r) => r.status === 'verified').length;
  log(`Verification complete: ${passed}/${results.length} verified`);

  const state = loadCheckpoint(RUNS_DIR);
  if (state) {
    state.lastStep = 'verify';
    state.currentStep = 'verified';
    state.currentTestId = null;
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(RUNS_DIR, state);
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