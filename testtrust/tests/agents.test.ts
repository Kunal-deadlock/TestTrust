import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildTirionPrompt,
  callTirion,
  extractFileBlocks,
  safeTargetFile,
  tirionBinary,
} from '../agents/fixer';
import { antiCheat, safeRelativePath, safeTargetPath, verifyFix } from '../agents/verifier';
import { runStep } from '../agents/orchestrator';

const tempDirs: string[] = [];

afterEach(() => {
  delete process.env.TIRION_BIN;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('fixer helpers', () => {
  it('parses file blocks with code fences and normalizes paths', () => {
    const output = [
      'Sure, here is the edit:',
      '=== FILE: target-app\\src\\flaky-randomness.test.ts ===',
      '```typescript',
      "import { it, expect } from 'vitest';",
      'it("works", () => expect(1 + 1).toBe(2));',
      '```',
      '=== END FILE ===',
      '=== FILE: src/flaky-real-bug.test.ts ===',
      '=== END FILE ===',
      'DONE',
    ].join('\r\n');

    const files = extractFileBlocks(output);
    expect(Object.keys(files)).toEqual(['src/flaky-randomness.test.ts', 'src/flaky-real-bug.test.ts']);
    expect(files['src/flaky-randomness.test.ts']).toBe(
      "import { it, expect } from 'vitest';\nit(\"works\", () => expect(1 + 1).toBe(2));",
    );
    expect(files['src/flaky-real-bug.test.ts']).toBe('');
  });

  it('ignores malformed markers and unclosed blocks', () => {
    const output = [
      '=== FILE: ===',
      'noise',
      '=== NOT A FILE ===',
      '=== FILE: src/open.test.ts ===',
      "it('unclosed', () => expect(true).toBe(true));",
    ].join('\n');
    expect(extractFileBlocks(output)).toEqual({});
  });

  it('keeps indentation and handles a body without a trailing fence', () => {
    const output = ['=== FILE: src/plain.test.ts ===', '  expect(1).toBe(1);', '=== END FILE ==='].join('\n');
    const files = extractFileBlocks(output);
    expect(files['src/plain.test.ts']).toBe('  expect(1).toBe(1);');
  });

  it('builds a prompt with diagnosis, source files and hard rules', () => {
    const prompt = buildTirionPrompt(
      {
        testId: 'src_flaky_randomness_test_ts',
        testPath: 'src/flaky-randomness.test.ts',
        cause: 'randomness',
        confidence: 0.99,
        fixPattern: 'Mock Math.random with vi.spyOn',
        evidence: ['Math.random appears in the test'],
      },
      "it('random', () => expect(Math.random()).toBeGreaterThan(0.5));",
      { 'src/index.ts': 'export const value = 1;' },
    );
    expect(prompt).toContain('src/flaky-randomness.test.ts');
    expect(prompt).toContain('Cause: randomness');
    expect(prompt).toContain('### File: src/index.ts');
    expect(prompt).toContain('Do NOT weaken or change assertions');
  });

  it('only accepts TypeScript files inside target-app', () => {
    expect(safeTargetFile('src/flaky-order.test.ts')).toMatch(/flaky-order\.test\.ts$/);
    expect(safeTargetFile('../outside.ts')).toBeNull();
    expect(safeTargetFile('src/not-a-test.txt')).toBeNull();
    expect(safeTargetFile('src\\flaky-order.test.ts')).toBeNull();
    expect(safeTargetFile('')).toBeNull();
  });

  it('resolves the Tirion binary from TIRION_BIN or the per-user install path', () => {
    process.env.TIRION_BIN = '/custom/tirion';
    expect(tirionBinary()).toBe('/custom/tirion');
    delete process.env.TIRION_BIN;
    expect(tirionBinary().toLowerCase()).toContain('tirion');
  });

  it('spawns the configured binary and returns its output', () => {
    process.env.TIRION_BIN = process.execPath;
    expect(typeof callTirion('hello')).toBe('string');
  });
});

describe('verifier helpers', () => {
  it('resolves paths inside target-app and rejects escapes', () => {
    expect(safeTargetPath('src/flaky-order.test.ts')).toMatch(/src[\\/]+flaky-order\.test\.ts$/);
    expect(safeTargetPath('../package.json')).toBeNull();
    expect(safeTargetPath('')).toBeNull();
    expect(safeRelativePath('src/flaky-order.test.ts')).toBe('src/flaky-order.test.ts');
    expect(safeRelativePath('../../outside.ts')).toBeNull();
  });

  it('passes clean tests and flags cheating edits', () => {
    const clean = "import { describe, it, expect } from 'vitest';\ndescribe('x', () => { it('a', () => { expect(2 + 2).toBe(4); }); });";
    expect(antiCheat(clean)).toEqual([]);

    const skipped = "it.skip('x', () => expect(true).toBe(true));";
    expect(antiCheat(skipped)).toEqual(
      expect.arrayContaining(['.skip() used', 'trivial true===true assertion']),
    );
    expect(antiCheat('xit("x", () => {})')).toEqual(
      expect.arrayContaining(['xit/xdescribe used', 'no it() tests remain', 'no expect() assertions remain']),
    );
    expect(antiCheat('it("x", () => {})')).toContain('no expect() assertions remain');
  });

  it('rejects a missing or out-of-scope test without attempting to run it', async () => {
    const result = await verifyFix(
      {
        testId: 'outside',
        testPath: '../package.json',
        cause: 'unknown',
        confidence: 0,
        fixPattern: '',
        evidence: [],
      },
      {
        testId: 'outside',
        testPath: '../package.json',
        cause: 'unknown',
        fixApplied: false,
        filesChanged: [],
        status: 'failed',
      },
    );

    expect(result).toMatchObject({
      passed: false,
      status: 'failed',
      runs: 0,
      reason: 'test file missing or outside target-app',
    });
  });
});

describe('orchestrator runStep', () => {
  it('runs a TypeScript step script with the current node and tsx', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tt-step-'));
    tempDirs.push(dir);
    const script = join(dir, 'step.ts');
    writeFileSync(script, 'process.exit(0);\n');

    const result = runStep(script);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  });
});
