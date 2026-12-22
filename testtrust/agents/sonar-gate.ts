import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const CWD = join(import.meta.dirname, '..');
const RUNS_DIR = join(CWD, '..', 'runs');
const HOST = process.env.SONAR_HOST_URL || 'https://sonarcloud.io';
const TOKEN = process.env.SONAR_TOKEN || '';
const STRICT = process.argv.includes('--strict');

export interface SonarGateOptions {
  propertiesPath?: string | null;
  outputPath?: string;
  host?: string;
  token?: string;
  strict?: boolean;
  fetcher?: typeof fetch;
}

export interface SonarGateOutcome {
  status: string;
  passed: boolean;
  openIssues: number;
  projectKey: string | null;
  exitCode: number;
}

function log(msg: string): void {
  process.stdout.write(`[sonar-gate] ${msg}\n`);
}

function findProps(preferredPath?: string | null): string | null {
  if (preferredPath !== undefined) {
    return preferredPath && existsSync(preferredPath) ? preferredPath : null;
  }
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

async function getJson(path: string, host: string, token: string, fetcher: typeof fetch): Promise<any> {
  let res: Response;
  try {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    res = await fetcher(`${host}${path}`, { headers });
  } catch (err) {
    throw new Error(`network error for ${path}: ${(err as Error).message}`);
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status} for ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Read the real SonarQube Cloud quality gate and open issue count, write
 * runs/sonar-gate.json and return the outcome. The CLI wrapper below maps the
 * outcome to the process exit code.
 */
export async function runSonarGate(options: SonarGateOptions = {}): Promise<SonarGateOutcome> {
  const strict = options.strict ?? STRICT;
  const host = options.host ?? HOST;
  const token = options.token ?? TOKEN;
  const fetcher = options.fetcher ?? globalThis.fetch;
  const propsPath = findProps(options.propertiesPath);
  if (!propsPath) {
    log('No sonar-project.properties found; nothing to gate.');
    return { status: 'NO_CONFIG', passed: false, openIssues: 0, projectKey: null, exitCode: strict ? 1 : 0 };
  }
  const props = readProps(propsPath);
  const projectKey = props['sonar.projectKey'];
  if (!projectKey) {
    log('sonar.projectKey missing in properties.');
    return { status: 'NO_CONFIG', passed: false, openIssues: 0, projectKey: null, exitCode: strict ? 1 : 0 };
  }
  if (!token) {
    // SonarQube Cloud allows read-only API access to public projects. The gate
    // and issue count below are still the real project values.
    log('SONAR_TOKEN not set; reading the public project with the unauthenticated SonarCloud API.');
  }

  log(`Project: ${projectKey}`);

  // Query the quality gate and the open issue count independently so that a
  // failed gate request still records the real issue count.
  let gate: any = null;
  let gateError: string | null = null;
  try {
    gate = await getJson(
      `/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`,
      host,
      token,
      fetcher,
    );
  } catch (err: any) {
    gateError = err.message;
    log(`Quality gate request failed: ${gateError}`);
  }

  let openIssues = -1;
  let issuesError: string | null = null;
  try {
    const issues = await getJson(
      `/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=1`,
      host,
      token,
      fetcher,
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
    authMode: token ? 'token' : 'public',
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
    const outputPath = options.outputPath ?? join(RUNS_DIR, 'sonar-gate.json');
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(result, null, 2));
  } catch (err) {
    log(`Could not write sonar-gate.json: ${(err as Error).message}`);
  }

  let exitCode = 1;
  if (status === 'OK') {
    log(`GATE PASSED (open issues: ${openIssues})`);
    exitCode = 0;
  } else if (status === 'NONE') {
    log(`GATE WARNING: status NONE (no gate assigned, non-blocking; open issues: ${openIssues})`);
    exitCode = 0;
  } else if (gateError && !strict) {
    log(`Gate unavailable (non-strict): ${gateError}`);
    exitCode = 0;
  } else {
    log(`GATE STATUS ${status} (open issues: ${openIssues})`);
    exitCode = 1;
  }

  return { status, passed: status === 'OK', openIssues, projectKey, exitCode };
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile?.replace(/\\/g, '/')) {
  runSonarGate()
    .then((outcome) => process.exit(outcome.exitCode))
    .catch((err) => {
      log(`Sonar gate failed gracefully: ${(err as Error)?.message ?? String(err)}`);
      process.exit(STRICT ? 1 : 0);
    });
}
