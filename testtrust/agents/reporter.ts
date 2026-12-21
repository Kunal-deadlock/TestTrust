import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const DIAGNOSIS_DIR = join(RUNS_DIR, 'diagnosis');
const FIXES_DIR = join(RUNS_DIR, 'fixes');
const VERIFY_DIR = join(RUNS_DIR, 'verification');

function log(msg: string): void {
  process.stdout.write(`[reporter] ${msg}\n`);
}

function readDirJson(dir: string): Record<string, any> {
  const map: Record<string, any> = {};
  if (!existsSync(dir)) return map;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const id = f.replace(/\.json$/, '');
    try {
      map[id] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {}
  }
  return map;
}

function main(): void {
  const diagnoses = readDirJson(DIAGNOSIS_DIR);
  const fixes = readDirJson(FIXES_DIR);
  const verifications = readDirJson(VERIFY_DIR);

  const ids = new Set([...Object.keys(diagnoses), ...Object.keys(fixes), ...Object.keys(verifications)]);

  const tests = [...ids].map((id) => {
    const d = diagnoses[id] || {};
    const f = fixes[id] || {};
    const v = verifications[id] || {};
    return {
      testId: id,
      testPath: d.testPath || f.testPath || '(unknown)',
      cause: d.cause || f.cause || '(unknown)',
      fixed: f.status === 'fixed',
      filesChanged: f.filesChanged || [],
      verified: v.status === 'verified',
      runs: v.runs ?? 0,
      failures: v.failures ?? 0,
      antiCheat: v.antiCheat ?? { ok: true, violations: [] },
      status: v.status === 'verified' ? 'fixed+verified' : f.status === 'fixed' ? 'fixed-unverified' : 'failed',
    };
  }).sort((a, b) => a.testPath.localeCompare(b.testPath));

  const totals = {
    tests: tests.length,
    fixed: tests.filter((t) => t.fixed).length,
    verified: tests.filter((t) => t.verified).length,
    failed: tests.filter((t) => !t.verified).length,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    totals,
    tests,
  };

  writeFileSync(join(RUNS_DIR, 'report.json'), JSON.stringify(report, null, 2));

  const lines: string[] = [];
  lines.push('# TestTrust Flaky Test Report');
  lines.push('');
  lines.push(`Generated: ${report.generatedAt}`);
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

  writeFileSync(join(RUNS_DIR, 'report.md'), lines.join('\n'));
  log(`Report written: ${totals.verified}/${totals.tests} verified`);
}

main();