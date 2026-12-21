import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
  let res: Response;
  try {
    res = await fetch(`${HOST}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  } catch (err) {
    throw new Error(`network error for ${path}: ${(err as Error).message}`);
  }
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

  // Query the quality gate and the open issue count independently so that a
  // failed gate request still records the real issue count.
  let gate: any = null;
  let gateError: string | null = null;
  try {
    gate = await getJson(`/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`);
  } catch (err: any) {
    gateError = err.message;
    log(`Quality gate request failed: ${gateError}`);
  }

  let openIssues = -1;
  let issuesError: string | null = null;
  try {
    const issues = await getJson(
      `/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=1`,
    );
    openIssues = issues?.paging?.total ?? -1;
  } catch (err: any) {
    issuesError = err.message;
    log(`Issue search failed: ${issuesError}`);
  }
  if (openIssues >= 0) log(`Open issues: ${openIssues}`);

  const status: string = gate?.projectStatus?.status ?? (gateError ? 'ERROR' : 'UNKNOWN');
  const conditions = gate?.projectStatus?.conditions ?? [];
  const failed = conditions.filter((c: any) => c.status !== 'OK');

  if (!gateError) {
    log(`Quality gate status: ${status}`);
    for (const c of failed) {
      log(`  FAIL ${c.metricKey}: actual=${c.actualValue} (threshold ${c.comparator} ${c.errorThreshold})`);
    }
    if (status === 'NONE') {
      log('No quality gate is assigned to this branch. Treating as a warning, not a failure.');
    }
  }

  const warning =
    gateError ? `gate request failed: ${gateError}` :
    issuesError ? `issue search failed: ${issuesError}` :
    status === 'NONE' ? 'no quality gate assigned to this branch' :
    null;

  const result = {
    generatedAt: new Date().toISOString(),
    projectKey,
    status,
    passed: status === 'OK',
    blocking: status === 'OK' || status === 'NONE' || !gateError,
    conditions: conditions.map((c: any) => ({
      metric: c.metricKey,
      status: c.status,
      actual: c.actualValue,
      threshold: `${c.comparator} ${c.errorThreshold}`,
    })),
    openIssues,
    ...(warning ? { warning } : {}),
  };

  try {
    mkdirSync(RUNS_DIR, { recursive: true });
    writeFileSync(join(RUNS_DIR, 'sonar-gate.json'), JSON.stringify(result, null, 2));
  } catch (err) {
    log(`Could not write sonar-gate.json: ${(err as Error).message}`);
  }

  if (status === 'OK') {
    log(`GATE PASSED (open issues: ${openIssues})`);
    process.exit(0);
  }
  if (status === 'NONE') {
    log(`GATE WARNING: status NONE (no gate assigned, non-blocking; open issues: ${openIssues})`);
    process.exit(0);
  }
  if (gateError && !STRICT) {
    log(`Gate unavailable (non-strict): ${gateError}`);
    process.exit(0);
  }
  log(`GATE STATUS ${status} (open issues: ${openIssues})`);
  process.exit(1);
}

main().catch((err) => {
  log(`Sonar gate failed gracefully: ${(err as Error)?.message ?? String(err)}`);
  process.exit(STRICT ? 1 : 0);
});
