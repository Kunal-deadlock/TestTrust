import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCheckpoint, saveCheckpoint, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const DIAGNOSIS_DIR = join(RUNS_DIR, 'diagnosis');
const FIXES_DIR = join(RUNS_DIR, 'fixes');
const VERIFY_DIR = join(RUNS_DIR, 'verification');
const TARGET_APP = join(ROOT, 'target-app');
const REPEATS = 5;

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
    const r = spawnSync('npx', ['vitest', 'run', testPath, '--reporter=dot'], {
      cwd: TARGET_APP,
      encoding: 'utf8',
      timeout: 120000,
      shell: true,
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
function antiCheat(source: string): string[] {
  const v: string[] = [];
  if (/\.skip\s*\(/.test(source)) v.push('.skip() used');
  if (/\.todo\s*\(/.test(source)) v.push('.todo() used');
  if (/\bxit\s*\(/.test(source) || /\bxdescribe\s*\(/.test(source)) v.push('xit/xdescribe used');
  if (/expect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)/.test(source)) v.push('trivial true===true assertion');
  if (/expect\s*\(\s*1\s*\)\s*\.toBe\s*\(\s*1\s*\)/.test(source)) v.push('trivial 1===1 assertion');
  if ((source.match(/\bit\s*\(/g) || []).length === 0) v.push('no it() tests remain');
  if ((source.match(/\bexpect\s*\(/g) || []).length === 0) v.push('no expect() assertions remain');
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
      const r = spawnSync('git', ['-C', TARGET_APP, 'checkout', '--', f], { encoding: 'utf8' });
      if (r.error || r.status !== 0) {
        log(
          `WARNING: git rollback failed for ${f}: ` +
            `${r.error?.message || (r.stderr || '').trim() || `exit ${r.status}`}`,
        );
      } else {
        log(`Rolled back ${f}`);
      }
    } catch (err) {
      log(`WARNING: git rollback threw for ${f}: ${(err as Error).message}`);
    }
  }
}

export async function verifyFix(diagnosis: Diagnosis, fix: FixResult): Promise<VerificationResult> {
  const testPath = diagnosis.testPath;
  const absPath = join(TARGET_APP, testPath);

  if (!existsSync(absPath)) {
    return failedResult(diagnosis, 'test file missing');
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
    state.updatedAt = new Date().toISOString();
    saveCheckpoint(RUNS_DIR, state);
  }
  recordResume(RUNS_DIR, new Date().toISOString(), 'verify step');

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