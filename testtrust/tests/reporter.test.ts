import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateMorningReport } from '../agents/reporter';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-reporter-'));
  tempDirs.push(dir);
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('morning report generation', () => {
  it('builds report.json and report.md from mixed artifact states and Sonar data', () => {
    const runsDir = tempDir();
    writeJson(join(runsDir, 'diagnosis', 'id1.json'), {
      testPath: 'src/a.test.ts',
      cause: 'randomness',
    });
    writeJson(join(runsDir, 'fixes', 'id1.json'), {
      status: 'fixed',
      testPath: 'src/a.test.ts',
      cause: 'randomness',
      filesChanged: ['src/a.test.ts'],
    });
    writeJson(join(runsDir, 'verification', 'id1.json'), {
      status: 'verified',
      runs: 5,
      failures: 0,
      antiCheat: { ok: true, violations: [] },
    });

    writeJson(join(runsDir, 'fixes', 'id2.json'), {
      status: 'fixed',
      testPath: 'src/b.test.ts',
      cause: 'time',
      filesChanged: [],
    });

    writeJson(join(runsDir, 'verification', 'id3.json'), {
      verdict: 'PASS',
      testPath: 'src/c.test.ts',
      cause: 'order',
      repeats: { total: 7, failed: 1 },
      antiCheat: { ok: false, violations: ['weakened assertion'] },
    });

    writeFileSync(join(runsDir, 'diagnosis', 'broken.json'), '{bad');
    writeFileSync(join(runsDir, 'diagnosis', 'notes.txt'), 'ignored');
    writeJson(join(runsDir, 'sonar-gate.json'), {
      projectKey: 'org_project',
      status: 'OK',
      passed: true,
      openIssues: 0,
      conditions: [],
      warning: 'cached',
      generatedAt: '2026-01-01T00:00:00.000Z',
    });

    const markdown = generateMorningReport(runsDir);
    const report = JSON.parse(readFileSync(join(runsDir, 'report.json'), 'utf8'));

    expect(report.totals).toEqual({ tests: 3, fixed: 2, verified: 2, failed: 1 });
    expect(report.tests.find((t: any) => t.testId === 'id1')).toMatchObject({
      status: 'fixed+verified',
      runs: 5,
      failures: 0,
    });
    expect(report.tests.find((t: any) => t.testId === 'id2')).toMatchObject({
      status: 'fixed-unverified',
      testPath: 'src/b.test.ts',
      cause: 'time',
    });
    expect(report.tests.find((t: any) => t.testId === 'id3')).toMatchObject({
      status: 'fixed+verified',
      runs: 7,
      failures: 1,
      antiCheat: { ok: false, violations: ['weakened assertion'] },
    });
    expect(report.sonar).toMatchObject({
      projectKey: 'org_project',
      status: 'OK',
      passed: true,
      warning: 'cached',
    });
    expect(markdown).toContain('Quality gate status: `OK` (passing)');
    expect(markdown).toContain('Anti-cheat flags');
    expect(markdown).toContain('weakened assertion');
    expect(markdown).toContain('src/a.test.ts');
  });

  it('handles absent artifacts, missing Sonar data, and unknown test details', () => {
    const runsDir = tempDir();
    writeJson(join(runsDir, 'fixes', 'only-fix.json'), { status: 'failed' });

    const markdown = generateMorningReport(runsDir);
    const report = JSON.parse(readFileSync(join(runsDir, 'report.json'), 'utf8'));

    expect(report.tests[0]).toMatchObject({
      testId: 'only-fix',
      testPath: '(unknown)',
      cause: '(unknown)',
      status: 'failed',
    });
    expect(report.sonar).toBeNull();
    expect(markdown).toContain('No Sonar gate result recorded');
    expect(markdown).toContain('_No anti-cheat violations detected._');
  });

  it('handles invalid Sonar JSON and the NONE, ERROR, and UNKNOWN gate statuses', () => {
    const invalidDir = tempDir();
    writeFileSync(join(invalidDir, 'sonar-gate.json'), '{bad');
    const invalidMarkdown = generateMorningReport(invalidDir);
    expect(invalidMarkdown).toContain('No Sonar gate result recorded');

    const noneDir = tempDir();
    writeJson(join(noneDir, 'sonar-gate.json'), { status: 'NONE', openIssues: -1 });
    const none = generateMorningReport(noneDir);
    expect(none).toContain('Quality gate status: `NONE`');
    expect(none).toContain('Open issues: unknown');
    const noneReport = JSON.parse(readFileSync(join(noneDir, 'report.json'), 'utf8'));
    expect(noneReport.sonar.projectKey).toBe('(unknown)');

    const errorDir = tempDir();
    writeJson(join(errorDir, 'sonar-gate.json'), {
      status: 'ERROR',
      passed: false,
      openIssues: 4,
      generatedAt: null,
    });
    const err = generateMorningReport(errorDir);
    expect(err).toContain('Quality gate status: `ERROR` (not passing)');
    expect(err).toContain('Open issues: 4');

    const unknownDir = tempDir();
    writeJson(join(unknownDir, 'sonar-gate.json'), { openIssues: 'many' });
    const unknown = generateMorningReport(unknownDir);
    expect(unknown).toContain('Quality gate status: `UNKNOWN` (not passing)');
    expect(unknown).toContain('Open issues: unknown');
  });
});
