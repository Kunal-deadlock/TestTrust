import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const SUITE_SIZE = 50;

function log(msg: string): void {
  process.stdout.write(`[reporter] ${msg}\n`);
}

function readDirJson(dir: string): Record<string, any> {
  const map: Record<string, any> = {};
  if (!existsSync(dir)) return map;
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (err) {
    log(`Could not list ${dir}: ${(err as Error).message}`);
    return map;
  }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const id = f.replace(/\.json$/, '');
    try {
      map[id] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (err) {
      log(`Skipping unreadable ${dir}/${f}: ${(err as Error).message}`);
    }
  }
  return map;
}

function readSonar(sonarFile: string): any | null {
  if (!existsSync(sonarFile)) return null;
  try {
    return JSON.parse(readFileSync(sonarFile, 'utf8'));
  } catch (err) {
    log(`Could not parse sonar-gate.json: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Build and write runs/report.json and runs/report.md, then return the
 * Markdown as a string. Always writes both files.
 */
export function generateMorningReport(runsDir = RUNS_DIR): string {
  const diagnosisDir = join(runsDir, 'diagnosis');
  const fixesDir = join(runsDir, 'fixes');
  const verifyDir = join(runsDir, 'verification');
  const sonarFile = join(runsDir, 'sonar-gate.json');

  const diagnoses = readDirJson(diagnosisDir);
  const fixes = readDirJson(fixesDir);
  const verifications = readDirJson(verifyDir);
  const sonar = readSonar(sonarFile);

  const ids = new Set([...Object.keys(diagnoses), ...Object.keys(fixes), ...Object.keys(verifications)]);

  const tests = [...ids].map((id) => {
    const d = diagnoses[id] || {};
    const f = fixes[id] || {};
    const v = verifications[id] || {};
    const verified = v.status === 'verified' || v.verdict === 'PASS';
    const fixed = f.status === 'fixed';
    return {
      testId: id,
      testPath: d.testPath || f.testPath || v.testPath || '(unknown)',
      cause: d.cause || f.cause || v.cause || '(unknown)',
      fixed,
      filesChanged: f.filesChanged || [],
      verified,
      runs: v.runs ?? v.repeats?.total ?? 0,
      failures: v.failures ?? v.repeats?.failed ?? 0,
      antiCheat: v.antiCheat ?? { ok: true, violations: [] },
      status: verified ? 'fixed+verified' : fixed ? 'fixed-unverified' : 'failed',
    };
  }).sort((a, b) => a.testPath.localeCompare(b.testPath));

  const totals = {
    tests: tests.length,
    fixed: tests.filter((t) => t.fixed).length,
    verified: tests.filter((t) => t.verified).length,
    failed: tests.filter((t) => !t.verified).length,
  };

  const remaining = tests.length - totals.verified;
  const pct = (n: number) => `${((n / SUITE_SIZE) * 100).toFixed(1)}%`;
  const headline = `Suite flake rate: ${pct(tests.length)} -> ${pct(remaining)}`;

  const sonarSummary = sonar
    ? {
        projectKey: sonar.projectKey ?? '(unknown)',
        status: sonar.status ?? 'UNKNOWN',
        passed: sonar.passed === true,
        openIssues: typeof sonar.openIssues === 'number' ? sonar.openIssues : -1,
        conditions: sonar.conditions ?? [],
        ...(sonar.warning ? { warning: sonar.warning } : {}),
        generatedAt: sonar.generatedAt ?? null,
      }
    : null;

  const report = {
    generatedAt: new Date().toISOString(),
    headline,
    totals,
    tests,
    sonar: sonarSummary,
  };

  try {
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, 'report.json'), JSON.stringify(report, null, 2));
  } catch (err) {
    log(`Could not write report.json: ${(err as Error).message}`);
  }

  const lines: string[] = [];
  lines.push('# TestTrust Flaky Test Report');
  lines.push('');
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push('');
  lines.push(`**${headline}**`);
  lines.push('');
  lines.push(`**${totals.verified}/${totals.tests} tests fixed and verified.**`);
  lines.push('');
  lines.push('| Test | Cause | Status | Runs | Files changed |');
  lines.push('|------|-------|--------|------|---------------|');
  for (const t of tests) {
    lines.push(`| ${t.testPath} | ${t.cause} | ${t.status} | ${t.runs} | ${t.filesChanged.join(', ') || '-'} |`);
  }
  lines.push('');
  const cheats = tests.filter((t) => !t.antiCheat.ok);
  if (cheats.length) {
    lines.push('## Anti-cheat flags');
    for (const c of cheats) {
      lines.push(`- ${c.testPath}: ${c.antiCheat.violations.join(', ')}`);
    }
  } else {
    lines.push('_No anti-cheat violations detected._');
  }
  lines.push('');
  lines.push('## SonarQube gate');
  lines.push('');
  if (!sonarSummary) {
    lines.push('_No Sonar gate result recorded (run agents/sonar-gate.ts with SONAR_TOKEN set)._');
  } else {
    lines.push(`- Project: \`${sonarSummary.projectKey}\``);
    if (sonarSummary.status === 'NONE') {
      lines.push('- Quality gate status: `NONE` (no gate assigned to this branch — warning, not a failure)');
    } else if (sonarSummary.status === 'OK') {
      lines.push('- Quality gate status: `OK` (passing)');
    } else {
      lines.push(`- Quality gate status: \`${sonarSummary.status}\` (not passing)`);
    }
    lines.push(`- Open issues: ${sonarSummary.openIssues >= 0 ? sonarSummary.openIssues : 'unknown'}`);
    if (sonarSummary.warning) lines.push(`- Warning: ${sonarSummary.warning}`);
  }
  lines.push('');

  const markdown = lines.join('\n');
  try {
    writeFileSync(join(runsDir, 'report.md'), markdown);
  } catch (err) {
    log(`Could not write report.md: ${(err as Error).message}`);
  }

  log(
    `Report written: ${totals.verified}/${totals.tests} verified` +
      (sonarSummary ? `; sonar=${sonarSummary.status}, open issues=${sonarSummary.openIssues}` : '; no sonar result'),
  );
  return markdown;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  try {
    generateMorningReport();
  } catch (err) {
    log(`Reporter failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
