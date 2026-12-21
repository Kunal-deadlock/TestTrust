import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CWD = join(import.meta.dirname, '..');
const RUNS_DIR = join(CWD, '..', 'runs');
const HOST = process.env.SONAR_HOST_URL || 'https://sonarcloud.io';
const TOKEN = process.env.SONAR_TOKEN || '';
const STRICT = process.argv.includes('--strict');

function log(msg: string): void {
  process.stdout.write(`[sonar-gate] ${msg}\n`);
}

function findProps(): string | null {
  const candidates = [
    join(CWD, '..', 'target-app', 'sonar-project.properties'),
    join(CWD, '..', 'sonar-project.properties'),
    join(CWD, 'sonar-project.properties'),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

function readProps(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

async function getJson(path: string): Promise<any> {
  const res = await fetch(`${HOST}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status} for ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function main(): Promise<void> {
  const propsPath = findProps();
  if (!propsPath) {
    log('No sonar-project.properties found; nothing to gate.');
    if (STRICT) process.exit(1);
    return;
  }
  const props = readProps(propsPath);
  const projectKey = props['sonar.projectKey'];
  if (!projectKey) {
    log('sonar.projectKey missing in properties.');
    if (STRICT) process.exit(1);
    return;
  }
  if (!TOKEN) {
    log('SONAR_TOKEN not set. Set it, or run without --strict to skip.');
    if (STRICT) process.exit(1);
    return;
  }

  log(`Project: ${projectKey}`);

  let gate: any;
  try {
    gate = await getJson(`/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`);
  } catch (e: any) {
    log(`Quality gate request failed: ${e.message}`);
    if (STRICT) process.exit(1);
    return;
  }

  const status = gate?.projectStatus?.status ?? 'UNKNOWN';
  const conditions = gate?.projectStatus?.conditions ?? [];
  const failed = conditions.filter((c: any) => c.status !== 'OK');

  log(`Quality gate status: ${status}`);
  for (const c of failed) {
    log(`  FAIL ${c.metricKey}: actual=${c.actualValue} (threshold ${c.comparator} ${c.errorThreshold})`);
  }

  let openIssues = -1;
  try {
    const issues = await getJson(`/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=1`);
    openIssues = issues?.paging?.total ?? -1;
    log(`Open issues: ${openIssues}`);
  } catch (e: any) {
    log(`Issue search failed: ${e.message}`);
  }

  const result = {
    generatedAt: new Date().toISOString(),
    projectKey,
    status,
    passed: status === 'OK',
    conditions: conditions.map((c: any) => ({ metric: c.metricKey, status: c.status, actual: c.actualValue, threshold: `${c.comparator} ${c.errorThreshold}` })),
    openIssues,
  };
  writeFileSync(join(RUNS_DIR, 'sonar-gate.json'), JSON.stringify(result, null, 2));

  const ok = status === 'OK' || status === 'NONE';
  log(ok ? 'GATE PASSED' : 'GATE FAILED');
  process.exit(ok ? 0 : 1);
}

main();
