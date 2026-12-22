import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTirionPrompt,
  callTirion,
  extractFileBlocks,
  fixAllDiagnosed,
  fixTest,
  safeTargetFile,
  type Diagnosis,
  type FixResult,
} from '../agents/fixer';
import {
  antiCheat,
  rollback,
  safeRelativePath,
  safeTargetPath,
  verifyAll,
  verifyFix,
  type VerificationResult,
} from '../agents/verifier';
import { createInitialState, loadCheckpoint, saveCheckpoint } from '../lib/checkpoint';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-agents-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.TIRION_BIN;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function diagnosis(overrides: Partial<Diagnosis> = {}): Diagnosis {
  return {
    testId: 'src_flaky_test_ts',
    testPath: 'src/flaky.test.ts',
    cause: 'randomness',
    confidence: 0.9,
    fixPattern: 'Mock Math.random',
    evidence: ['Math.random appears in the test'],
    ...overrides,
  };
}

function fixResult(overrides: Partial<FixResult> = {}): FixResult {
  return {
    testId: 'src_flaky_test_ts',
    testPath: 'src/flaky.test.ts',
    cause: 'randomness',
    fixApplied: true,
    filesChanged: ['src/flaky.test.ts'],
    attempts: 1,
    tirionPrompt: '',
    tirionOutput: '',
    status: 'fixed',
    fixedAt: new Date().toISOString(),
    ...overrides,
  };
}

function fixerEnv(): { root: string; runsDir: string; targetApp: string } {
  const root = tempDir();
  const runsDir = join(root, 'runs');
  const targetApp = join(root, 'target-app');
  mkdirSync(join(runsDir, 'fixes'), { recursive: true });
  mkdirSync(join(runsDir, 'logs'), { recursive: true });
  mkdirSync(join(targetApp, 'src'), { recursive: true });
  writeFileSync(
    join(targetApp, 'src', 'flaky.test.ts'),
    "import { helper } from './helper';\nit('x', () => expect(helper()).toBe(1));\n",
  );
  writeFileSync(join(targetApp, 'src', 'helper.ts'), 'export const helper = () => 1;\n');
  return { root, runsDir, targetApp };
}

function editBlock(content: string): string {
  return [
    '=== FILE: src/flaky.test.ts ===',
    '```typescript',
    content,
    '```',
    '=== END FILE ===',
    '=== FILE: src/missing.ts ===',
    'ignored because the file does not exist',
    '=== END FILE ===',
    '=== FILE: ../escape.ts ===',
    'ignored because it escapes target-app',
    '=== END FILE ===',
  ].join('\n');
}

function cleanTestApp(): { targetApp: string; runsDir: string } {
  const root = tempDir();
  const runsDir = join(root, 'runs');
  const targetApp = join(root, 'target-app');
  mkdirSync(join(runsDir, 'logs'), { recursive: true });
  mkdirSync(join(targetApp, 'src'), { recursive: true });
  writeFileSync(
    join(targetApp, 'src', 'good.test.ts'),
    "import { describe, it, expect } from 'vitest';\ndescribe('x', () => { it('a', () => expect(2 + 2).toBe(4)); });\n",
  );
  return { targetApp, runsDir };
}

function installFakeVitest(targetApp: string, exitCode: number): void {
  const bin = join(targetApp, 'node_modules', 'vitest', 'vitest.mjs');
  mkdirSync(join(bin, '..'), { recursive: true });
  writeFileSync(
    bin,
    `process.stdout.write('fake vitest ran\\n');\nprocess.stderr.write('fake vitest stderr\\n');\nprocess.exit(${exitCode});\n`,
  );
}

describe('verifier coverage paths', () => {
  it('flags every anti-cheat rule', () => {
    const violations = antiCheat(
      "xdescribe('x', () => { it.todo('a'); it('b', () => expect(1).toBe(1)); });",
    );
    expect(violations).toEqual(
      expect.arrayContaining([
        '.todo() used',
        'xit/xdescribe used',
        'trivial 1===1 assertion',
      ]),
    );
    expect(antiCheat('xit("x", () => {})')).toEqual(
      expect.arrayContaining(['xit/xdescribe used', 'no it() tests remain', 'no expect() assertions remain']),
    );
  });

  it('rejects null-byte paths and accepts custom target directories', () => {
    const root = tempDir();
    expect(safeTargetPath('src/\0bad.test.ts')).toBeNull();
    expect(safeRelativePath('src/\0bad.test.ts')).toBeNull();
    expect(safeTargetPath('src/a.test.ts', root)).toBe(join(root, 'src', 'a.test.ts'));
    expect(safeRelativePath('src/a.test.ts', root)).toBe('src/a.test.ts');
  });

  it('rolls back tracked files, refuses escapes, and reports missing files', () => {
    const repo = tempDir();
    const runsDir = tempDir();
    mkdirSync(join(repo, 'src'), { recursive: true });
    const tracked = join(repo, 'src', 'a.ts');
    writeFileSync(tracked, 'original');
    for (const args of [
      ['init'],
      ['config', 'user.email', 'test@example.com'],
      ['config', 'user.name', 'Test'],
      ['add', 'src/a.ts'],
      ['commit', '-m', 'init'],
    ]) {
      spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    }
    writeFileSync(tracked, 'changed');
    const fixedPath = '/usr/local/bin:/usr/bin:/bin;C:\\Windows\\System32;C:\\Program Files\\Git\\cmd';
    const gitAvailable = spawnSync('git', ['--version'], { env: { ...process.env, PATH: fixedPath } }).status === 0;

    rollback(['../escape.ts', 'src/a.ts', 'src/missing.ts'], repo, runsDir);

    expect(readFileSync(tracked, 'utf8')).toBe(gitAvailable ? 'original' : 'changed');
    expect(existsSync(join(runsDir, 'logs', 'verifier.log'))).toBe(false);
  });

  it('fails anti-cheat edits and calls rollback', async () => {
    const root = tempDir();
    const runsDir = join(root, 'runs');
    const targetApp = join(root, 'target-app');
    mkdirSync(join(targetApp, 'src'), { recursive: true });
    mkdirSync(join(runsDir, 'logs'), { recursive: true });
    writeFileSync(join(targetApp, 'src', 'cheat.test.ts'), "it.skip('x', () => expect(true).toBe(true));\n");
    const rollbackFn = vi.fn();

    const result = await verifyFix(
      diagnosis({ testId: 'cheat', testPath: 'src/cheat.test.ts' }),
      fixResult({ filesChanged: ['src/cheat.test.ts'] }),
      { runsDir, targetApp, rollbackFn },
    );

    expect(result).toMatchObject({
      passed: false,
      status: 'failed',
      runs: 0,
      failures: 0,
      antiCheat: { ok: false },
    });
    expect(result.reason).toContain('Anti-cheat');
    expect(rollbackFn).toHaveBeenCalledWith(['src/cheat.test.ts']);
  });

  it('verifies stable tests, retries failures, and reports the last output', async () => {
    const { targetApp, runsDir } = cleanTestApp();
    const d = diagnosis({ testId: 'good', testPath: 'src/good.test.ts' });
    const f = fixResult({ testId: 'good', testPath: 'src/good.test.ts', filesChanged: [] });

    const runTestFn = vi.fn().mockReturnValue({ passed: true, output: 'all good' });
    const passed = await verifyFix(d, f, { runsDir, targetApp, repeats: 2, runTestFn });
    expect(passed).toMatchObject({ status: 'verified', passed: true, runs: 2, failures: 0 });
    expect(runTestFn).toHaveBeenCalledTimes(2);

    const failRun = vi.fn().mockReturnValue({ passed: false, output: 'boom output' });
    const rollbackFn = vi.fn();
    const failed = await verifyFix(d, f, {
      runsDir,
      targetApp,
      repeats: 3,
      runTestFn: failRun,
      rollbackFn,
    });
    expect(failed).toMatchObject({
      status: 'failed',
      passed: false,
      runs: 3,
      failures: 1,
      lastOutput: 'boom output',
      reason: 'Test still flaky or broken',
    });
    expect(failRun).toHaveBeenCalledTimes(1);
    expect(rollbackFn).toHaveBeenCalledTimes(1);
  });

  it('uses the real vitest spawn path for pass and fail results', async () => {
    const passEnv = cleanTestApp();
    installFakeVitest(passEnv.targetApp, 0);
    const good = await verifyFix(
      diagnosis({ testId: 'good', testPath: 'src/good.test.ts' }),
      fixResult({ testId: 'good', testPath: 'src/good.test.ts', filesChanged: [] }),
      { runsDir: passEnv.runsDir, targetApp: passEnv.targetApp, repeats: 1 },
    );
    expect(good.status).toBe('verified');

    const failEnv = cleanTestApp();
    installFakeVitest(failEnv.targetApp, 1);
    const bad = await verifyFix(
      diagnosis({ testId: 'good', testPath: 'src/good.test.ts' }),
      fixResult({ testId: 'good', testPath: 'src/good.test.ts', filesChanged: [] }),
      { runsDir: failEnv.runsDir, targetApp: failEnv.targetApp, repeats: 1 },
    );
    expect(bad.status).toBe('failed');
    expect(bad.lastOutput).toContain('fake vitest stderr');
  });

  it('runs verifyAll over fixed records and updates the checkpoint', async () => {
    const empty = tempDir();
    await expect(verifyAll({ runsDir: empty })).resolves.toEqual([]);

    const root = tempDir();
    const runsDir = join(root, 'runs');
    mkdirSync(join(runsDir, 'diagnosis'), { recursive: true });
    mkdirSync(join(runsDir, 'fixes'), { recursive: true });
    writeFileSync(join(runsDir, 'fixes', 'id1.json'), JSON.stringify(fixResult()));
    writeFileSync(join(runsDir, 'diagnosis', 'src_flaky_test_ts.json'), JSON.stringify(diagnosis()));
    writeFileSync(join(runsDir, 'fixes', 'id2.json'), JSON.stringify(fixResult({ status: 'failed' })));
    writeFileSync(join(runsDir, 'fixes', 'id3.json'), JSON.stringify(fixResult({ testId: 'id3' })));
    saveCheckpoint(runsDir, createInitialState('run-verify'));

    const verified: VerificationResult = {
      testId: 'src_flaky_test_ts',
      testPath: 'src/flaky.test.ts',
      cause: 'randomness',
      passed: true,
      runs: 5,
      failures: 0,
      antiCheat: { ok: true, violations: [] },
      status: 'verified',
      verifiedAt: new Date().toISOString(),
    };
    const verifyFixFn = vi.fn().mockResolvedValue(verified);

    const results = await verifyAll({ runsDir, targetApp: tempDir(), verifyFixFn });
    expect(results).toEqual([verified]);
    expect(verifyFixFn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(runsDir, 'verification', 'src_flaky_test_ts.json'), 'utf8')).status).toBe('verified');
    expect(loadCheckpoint(runsDir)).toMatchObject({
      lastStep: 'verify',
      currentStep: 'verified',
      currentTestId: null,
    });

    const noStateRoot = tempDir();
    mkdirSync(join(noStateRoot, 'diagnosis'), { recursive: true });
    mkdirSync(join(noStateRoot, 'fixes'), { recursive: true });
    writeFileSync(join(noStateRoot, 'fixes', 'id1.json'), JSON.stringify(fixResult()));
    writeFileSync(join(noStateRoot, 'diagnosis', 'src_flaky_test_ts.json'), JSON.stringify(diagnosis()));
    const noState = await verifyAll({
      runsDir: noStateRoot,
      targetApp: tempDir(),
      verifyFixFn: vi.fn().mockResolvedValue(verified),
    });
    expect(noState).toHaveLength(1);
    expect(loadCheckpoint(noStateRoot)).toBeNull();
  });
});

describe('fixer coverage paths', () => {
  it('handles prompt, block parser, path, and Tirion edge cases', () => {
    expect(safeTargetFile('src/\0bad.ts')).toBeNull();
    expect(safeTargetFile('src/flaky.test.ts', tempDir())).not.toBeNull();
    expect(buildTirionPrompt(diagnosis({ evidence: [] }), 'it("x", () => {});', {})).not.toContain(
      'RELATED SOURCE FILES',
    );
    expect(extractFileBlocks(['=== FILE: src/a.ts ===', '```', '=== END FILE ==='].join('\n'))).toEqual({
      'src/a.ts': '',
    });
    process.env.TIRION_BIN = join(tempDir(), 'missing-tirion');
    expect(typeof callTirion('hello')).toBe('string');
  });

  it('returns an existing fixed record without calling Tirion again', async () => {
    const env = fixerEnv();
    writeFileSync(
      join(env.runsDir, 'fixes', 'src_flaky_test_ts.json'),
      JSON.stringify(fixResult()),
    );
    const callTirionFn = vi.fn();
    const verifyTestFn = vi.fn();

    const result = await fixTest(diagnosis(), {
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      callTirionFn,
      verifyTestFn,
    });

    expect(result.status).toBe('fixed');
    expect(callTirionFn).not.toHaveBeenCalled();
    expect(verifyTestFn).not.toHaveBeenCalled();
  });

  it('ignores a corrupt fix record and fails when Tirion makes no changes', async () => {
    const env = fixerEnv();
    writeFileSync(join(env.runsDir, 'fixes', 'src_flaky_test_ts.json'), '{broken');
    const callTirionFn = vi.fn().mockReturnValue('no file blocks here');
    const verifyTestFn = vi.fn();

    const result = await fixTest(diagnosis(), {
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      maxAttempts: 2,
      callTirionFn,
      verifyTestFn,
    });

    expect(result).toMatchObject({
      status: 'failed',
      fixApplied: false,
      attempts: 2,
      reason: 'No file changes detected',
      filesChanged: [],
    });
    expect(callTirionFn).toHaveBeenCalledTimes(2);
    expect(verifyTestFn).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(join(env.runsDir, 'fixes', 'src_flaky_test_ts.json'), 'utf8')).status).toBe(
      'failed',
    );
    expect(loadCheckpoint(env.runsDir)).toMatchObject({
      lastStep: 'fix',
      currentTestId: 'src_flaky_test_ts',
      currentStep: 'fix-applied',
    });
  });

  it('rolls back a failed edit and succeeds on a later attempt', async () => {
    const env = fixerEnv();
    const testFile = join(env.targetApp, 'src', 'flaky.test.ts');
    const original = readFileSync(testFile, 'utf8');
    const edited = `${original}it('extra', () => expect(true).not.toBe(false));\n`;
    saveCheckpoint(env.runsDir, createInitialState('run-fix'));
    const callTirionFn = vi.fn().mockReturnValue(editBlock(edited));
    const verifyTestFn = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);

    const result = await fixTest(diagnosis(), {
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      maxAttempts: 2,
      callTirionFn,
      verifyTestFn,
    });

    expect(result).toMatchObject({
      status: 'fixed',
      fixApplied: true,
      attempts: 2,
      filesChanged: ['src/flaky.test.ts'],
    });
    expect(verifyTestFn).toHaveBeenCalledTimes(2);
    expect(readFileSync(testFile, 'utf8')).toBe(edited);
    expect(loadCheckpoint(env.runsDir)?.currentTestId).toBe('src_flaky_test_ts');
  });

  it('fails and rolls back when every edit fails verification', async () => {
    const env = fixerEnv();
    const testFile = join(env.targetApp, 'src', 'flaky.test.ts');
    const original = readFileSync(testFile, 'utf8');

    const result = await fixTest(diagnosis(), {
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      maxAttempts: 1,
      callTirionFn: () => editBlock(`${original}// bad edit\n`),
      verifyTestFn: () => false,
    });

    expect(result).toMatchObject({
      status: 'failed',
      reason: 'Edit failed verification',
      attempts: 1,
      filesChanged: [],
    });
    expect(readFileSync(testFile, 'utf8')).toBe(original);
  });

  it('returns an exhausted result when no attempts are allowed', async () => {
    const env = fixerEnv();
    const result = await fixTest(diagnosis(), {
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      maxAttempts: 0,
    });
    expect(result).toMatchObject({
      status: 'failed',
      reason: 'Exhausted all attempts',
      attempts: 0,
      fixApplied: false,
    });
  });

  it('uses the real verification spawn path for successful and failed fixes', async () => {
    const passEnv = fixerEnv();
    installFakeVitest(passEnv.targetApp, 0);
    const testFile = join(passEnv.targetApp, 'src', 'flaky.test.ts');
    const edited = `${readFileSync(testFile, 'utf8')}// fixed\n`;
    const pass = await fixTest(diagnosis(), {
      runsDir: passEnv.runsDir,
      targetApp: passEnv.targetApp,
      maxAttempts: 1,
      callTirionFn: () => editBlock(edited),
    });
    expect(pass.status).toBe('fixed');

    const failEnv = fixerEnv();
    installFakeVitest(failEnv.targetApp, 1);
    const fail = await fixTest(diagnosis(), {
      runsDir: failEnv.runsDir,
      targetApp: failEnv.targetApp,
      maxAttempts: 1,
      callTirionFn: () => editBlock('// broken edit\n'),
    });
    expect(fail.status).toBe('failed');
    expect(fail.reason).toBe('Edit failed verification');
  });

  it('fixes all diagnosis files and handles a missing diagnosis directory', async () => {
    await expect(fixAllDiagnosed({ runsDir: tempDir() })).resolves.toEqual([]);

    const env = fixerEnv();
    mkdirSync(join(env.runsDir, 'diagnosis'), { recursive: true });
    writeFileSync(join(env.runsDir, 'diagnosis', 'src_flaky_test_ts.json'), JSON.stringify(diagnosis()));

    const results = await fixAllDiagnosed({
      runsDir: env.runsDir,
      targetApp: env.targetApp,
      maxAttempts: 1,
      callTirionFn: () => 'no changes',
      verifyTestFn: () => true,
    });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('failed');
  });
});
