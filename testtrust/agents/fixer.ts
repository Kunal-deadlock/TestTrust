import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { loadCheckpoint, saveCheckpoint } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const TARGET_APP = join(ROOT, 'target-app');
const MAX_ATTEMPTS = 3;
const VERIFY_REPEATS = 3;

/** Returns true if any path component from root to full is a symlink. */
function hasSymlink(full: string, root: string): boolean {
  const rel = relative(root, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return true;
  const parts = rel.split(sep);
  let cur = root;
  for (const part of parts) {
    cur = join(cur, part);
    try {
      if (lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      // Component does not exist yet; stop checking deeper components.
      break;
    }
  }
  return false;
}

/** Resolve an existing TypeScript file inside target-app; null for anything else. */
export function safeTargetFile(relPath: string, targetApp = TARGET_APP): string | null {
  if (!relPath || relPath.includes('\0') || relPath.includes('..')) return null;
  if (!/^[A-Za-z0-9_./-]+\.ts$/.test(relPath)) return null;
  const full = resolve(targetApp, relPath);
  const inside = relative(targetApp, full);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null;
  if (hasSymlink(full, targetApp)) return null;
  return full;
}

export interface Diagnosis {
  testId: string;
  testPath: string;
  cause: string;
  confidence: number;
  fixPattern: string;
  evidence: string[];
}

export interface FixResult {
  testId: string;
  testPath: string;
  cause: string;
  fixApplied: boolean;
  filesChanged: string[];
  attempts: number;
  tirionPrompt: string;
  tirionOutput: string;
  status: 'fixed' | 'failed' | 'skipped';
  reason?: string;
  fixedAt: string;
}

export interface FixTestOptions {
  runsDir?: string;
  targetApp?: string;
  maxAttempts?: number;
  callTirionFn?: (prompt: string) => string;
  verifyTestFn?: (testPath: string) => boolean;
}

export type FixAllOptions = FixTestOptions;

function log(msg: string, runsDir = RUNS_DIR): void {
  const ts = new Date().toISOString();
  process.stdout.write(`[fixer] ${msg}\n`);
  try {
    writeFileSync(join(runsDir, 'logs', 'fixer.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
}

function readFileSafe(p: string): string {
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function snapshotSrc(srcDir = join(TARGET_APP, 'src')): Record<string, string> {
  const map: Record<string, string> = {};
  try {
    for (const f of readdirSync(srcDir)) {
      if (f.endsWith('.ts')) {
        const full = join(srcDir, f);
        map[full] = readFileSafe(full);
      }
    }
  } catch {}
  return map;
}

function relPath(abs: string, targetApp = TARGET_APP): string {
  return relative(targetApp, abs).split(sep).join('/');
}

function localImportedFiles(
  testPath: string,
  testSource: string,
  targetApp = TARGET_APP,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!safeTargetFile(testPath, targetApp)) return out;
  const testDir = join(targetApp, testPath.replace(/\/[^/]*$/, ''));
  const re = /from\s+['"](\.[^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(testSource)) !== null) {
    let p = join(testDir, m[1]);
    if (!p.endsWith('.ts')) p += '.ts';
    const rel = relative(targetApp, p).split(sep).join('/');
    if (!safeTargetFile(rel, targetApp)) continue;
    if (hasSymlink(p, targetApp)) continue;
    if (existsSync(p)) out[rel] = readFileSafe(p);
  }
  return out;
}

export function buildTirionPrompt(diagnosis: Diagnosis, testSource: string, sourceFiles: Record<string, string>): string {
  const sourceList = Object.entries(sourceFiles)
    .map(([path, content]) => `### File: ${path}\n\`\`\`typescript\n${content}\n\`\`\``)
    .join('\n\n');

  return `You are the Fixer agent in the TestTrust flaky-test hunting team. You run unattended in build mode with file-editing tools.

TASK: Make the flaky test at ${diagnosis.testPath} deterministic by EDITING THE FILE DIRECTLY.

DIAGNOSIS:
- Cause: ${diagnosis.cause}
- Evidence: ${diagnosis.evidence.join('; ')}
- Fix pattern: ${diagnosis.fixPattern}

CURRENT TEST FILE (target-app/${diagnosis.testPath}):
\`\`\`typescript
${testSource}
\`\`\`

${sourceList ? `RELATED SOURCE FILES:\n${sourceList}\n` : ''}
HOW TO FIX EACH CAUSE:
- randomness: add \`import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';\` and a \`beforeEach(() => { vi.spyOn(Math, 'random').mockReturnValue(0.75); });\` plus \`afterEach(() => { vi.restoreAllMocks(); });\`. Keep the existing \`expect(Math.random()).toBeGreaterThan(0.5)\` assertion unchanged.
- time: use \`vi.useFakeTimers()\` and \`vi.setSystemTime(new Date('2024-01-01'))\` in beforeEach, \`vi.useRealTimers()\` in afterEach.
- shared state: reset the shared variable in a \`beforeEach\`.
- real bug: fix the production source file, not the test.

HARD RULES:
- Keep the original tests. Do NOT duplicate describe/it blocks.
- Do NOT weaken or change assertions. Do NOT delete or skip tests.
- Make the smallest correct change. The file must remain valid TypeScript that imports everything it uses.
- Do NOT ask questions. Edit the file now, then reply with one line: DONE
`;
}

export function extractFileBlocks(output: string): Record<string, string> {
  const files: Record<string, string> = {};
  const lines = output.replace(/\r\n/g, '\n').split('\n');
  let name: string | null = null;
  let body: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (name === null) {
      if (trimmed.startsWith('===') && trimmed.endsWith('===')) {
        const inner = trimmed.slice(3, -3).trim();
        if (inner.startsWith('FILE:')) {
          const rel = inner
            .slice(5)
            .trim()
            .replace(/^target-app[\\/]+/, '')
            .replace(/^\.?[\\/]+/, '')
            .replace(/[\\/]+/g, '/');
          if (rel && /^[A-Za-z0-9_./-]+\.ts$/.test(rel) && !rel.includes('..')) {
            name = rel;
            body = [];
          }
        }
      }
      continue;
    }
    if (trimmed === '=== END FILE ===') {
      let content = body.join('\n');
      if (content.startsWith('```')) {
        const nl = content.indexOf('\n');
        content = nl === -1 ? '' : content.slice(nl + 1);
      }
      const endFence = content.lastIndexOf('```');
      if (endFence !== -1 && content.slice(endFence + 3).trim() === '') {
        content = content.slice(0, endFence).replace(/\n$/, '');
      }
      files[name] = content;
      name = null;
      body = [];
      continue;
    }
    body.push(line);
  }
  return files;
}

function writeFiles(files: Record<string, string>, targetApp: string, runsDir: string): void {
  for (const [rel, content] of Object.entries(files)) {
    const fullPath = safeTargetFile(rel, targetApp);
    if (!fullPath || !existsSync(fullPath)) continue;
    if (hasSymlink(fullPath, targetApp)) {
      log(`Refusing to write through a symlinked path: ${rel}`, runsDir);
      continue;
    }
    try {
      if (lstatSync(fullPath).isSymbolicLink()) {
        log(`Refusing to write a symlinked file: ${rel}`, runsDir);
        continue;
      }
    } catch {}
    if (readFileSafe(fullPath) !== content) {
      writeFileSync(fullPath, content);
      log(`Wrote ${rel}`, runsDir);
    }
  }
}

export function tirionBinary(): string {
  const override = process.env.TIRION_BIN;
  if (override) return override;
  const home = homedir();
  if (process.platform === 'win32') return join(home, 'AppData', 'Local', 'Programs', 'tirion', 'tirion.exe');
  return join(home, '.local', 'bin', 'tirion');
}

export function callTirion(prompt: string): string {
  const result = spawnSync(
    tirionBinary(),
    ['--prompt', '-', '--mode', 'build', '--access', 'workspace', '--format', 'text', '-q'],
    {
      cwd: TARGET_APP,
      input: prompt,
      encoding: 'utf8',
      timeout: 300000,
      maxBuffer: 20 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: '/usr/local/bin:/usr/bin:/bin;C:\\Windows\\System32;C:\\Program Files\\Git\\cmd',
      },
    },
  );
  if (result.error) return result.error.message;
  return (result.stdout || '').trim() || (result.stderr || '').trim();
}

function verifyTest(testPath: string, targetApp = TARGET_APP, runsDir = RUNS_DIR): boolean {
  const safePath = safeTargetFile(testPath, targetApp);
  if (!safePath) {
    log(`Refusing to verify a path outside target-app: ${testPath}`, runsDir);
    return false;
  }
  const rel = relative(targetApp, safePath).split(sep).join('/');
  const vitestBin = join(targetApp, 'node_modules', 'vitest', 'vitest.mjs');
  for (let i = 0; i < VERIFY_REPEATS; i++) {
    const r = spawnSync(process.execPath, [vitestBin, 'run', rel, '--reporter=dot'], {
      cwd: targetApp,
      encoding: 'utf8',
      timeout: 120000,
    });
    if (r.status !== 0) return false;
  }
  return true;
}

export async function fixTest(diagnosis: Diagnosis, options: FixTestOptions = {}): Promise<FixResult> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const targetApp = options.targetApp ?? TARGET_APP;
  if (!safeTargetFile(diagnosis.testPath, targetApp)) {
    log(`Refusing unsafe test path: ${diagnosis.testPath}`, runsDir);
    return {
      testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
      fixApplied: false, filesChanged: [], attempts: 0, tirionPrompt: '',
      tirionOutput: '', status: 'skipped', reason: 'Unsafe or out-of-bounds test path',
      fixedAt: new Date().toISOString(),
    };
  }
  const fixesDir = join(runsDir, 'fixes');
  const srcDir = join(targetApp, 'src');
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const callTirionFn = options.callTirionFn ?? callTirion;
  const verifyTestFn = options.verifyTestFn ?? ((testPath: string) => verifyTest(testPath, targetApp, runsDir));

  const state = loadCheckpoint(runsDir);
  // Resume safety: if a previous run already fixed this test, keep that result.
  const existingFile = join(fixesDir, `${diagnosis.testId}.json`);
  if (existsSync(existingFile)) {
    try {
      const existing = JSON.parse(readFileSync(existingFile, 'utf8')) as FixResult;
      if (existing.status === 'fixed') {
        log(`Fix already applied for ${diagnosis.testPath} (checkpoint). Skipping.`, runsDir);
        return existing;
      }
    } catch (err) {
      log(`Ignoring unreadable prior fix record: ${(err as Error).message}`, runsDir);
    }
  }

  const testSource = readFileSafe(join(targetApp, diagnosis.testPath));
  const sourceFiles = localImportedFiles(diagnosis.testPath, testSource, targetApp);

  let result: FixResult | null = null;
  let attempt = 0;

  while (attempt < maxAttempts) {
    attempt++;
    log(`Fix attempt ${attempt}/${maxAttempts} for ${diagnosis.testPath} (cause: ${diagnosis.cause})`, runsDir);

    const before = snapshotSrc(srcDir);
    const prompt = buildTirionPrompt(diagnosis, testSource, sourceFiles);
    const tirionOutput = callTirionFn(prompt);

    const blocks = extractFileBlocks(tirionOutput);
    if (Object.keys(blocks).length > 0) writeFiles(blocks, targetApp, runsDir);

    const after = snapshotSrc(srcDir);
    const changedAbs = Object.keys(after).filter((k) => before[k] !== after[k]);

    if (changedAbs.length === 0) {
      log(`No file changes detected on attempt ${attempt}`, runsDir);
      if (attempt >= maxAttempts) {
        result = {
          testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
          fixApplied: false, filesChanged: [], attempts: attempt, tirionPrompt: prompt,
          tirionOutput, status: 'failed', reason: 'No file changes detected',
          fixedAt: new Date().toISOString(),
        };
        break;
      }
      continue;
    }

    const filesChanged = changedAbs.map((abs) => relPath(abs, targetApp));
    log(`Edit touched: ${filesChanged.join(', ')} ; verifying...`, runsDir);

    if (!verifyTestFn(diagnosis.testPath)) {
      log(`Verification FAILED on attempt ${attempt}; rolling back`, runsDir);
      // Rollback safety: restore the exact pre-edit snapshot for every file the
      // model touched. Files with no prior snapshot are never overwritten here.
      for (const abs of changedAbs) {
        if (before[abs] !== undefined) writeFileSync(abs, before[abs]);
      }
      if (attempt >= maxAttempts) {
        result = {
          testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
          fixApplied: false, filesChanged: [], attempts: attempt, tirionPrompt: prompt,
          tirionOutput, status: 'failed', reason: 'Edit failed verification',
          fixedAt: new Date().toISOString(),
        };
        break;
      }
      continue;
    }

    log(`Verified passing ${VERIFY_REPEATS}x: ${filesChanged.join(', ')}`, runsDir);
    result = {
      testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
      fixApplied: true, filesChanged, attempts: attempt, tirionPrompt: prompt,
      tirionOutput, status: 'fixed', fixedAt: new Date().toISOString(),
    };
    break;
  }

  if (!result) {
    result = {
      testId: diagnosis.testId, testPath: diagnosis.testPath, cause: diagnosis.cause,
      fixApplied: false, filesChanged: [], attempts: maxAttempts, tirionPrompt: '',
      tirionOutput: '', status: 'failed', reason: 'Exhausted all attempts',
      fixedAt: new Date().toISOString(),
    };
  }

  writeFileSync(existingFile, JSON.stringify(result, null, 2));

  const newState = createInitialStateWithRun(state);
  newState.lastStep = 'fix';
  newState.currentTestId = diagnosis.testId;
  saveCheckpoint(runsDir, newState);

  log(`Fix ${result.status} for ${diagnosis.testPath} after ${result.attempts} attempt(s)`, runsDir);
  return result;
}

function createInitialStateWithRun(state: any): any {
  return {
    runId: state?.runId || Date.now().toString(),
    startedAt: state?.startedAt || new Date().toISOString(),
    lastStep: 'fix',
    currentTestId: state?.currentTestId || null,
    currentStep: 'fix-applied',
    attempts: state?.attempts || {},
    completedTests: state?.completedTests || [],
    failedTests: state?.failedTests || [],
    quarantinedTests: state?.quarantinedTests || [],
    crashLog: state?.crashLog || [],
    updatedAt: new Date().toISOString(),
  };
}

export async function fixAllDiagnosed(options: FixAllOptions = {}): Promise<FixResult[]> {
  const runsDir = options.runsDir ?? RUNS_DIR;
  const diagnosisDir = join(runsDir, 'diagnosis');
  if (!existsSync(diagnosisDir)) {
    log('No diagnosis directory found. Run investigator first.', runsDir);
    return [];
  }
  const files = (() => {
    try {
      return readdirSync(diagnosisDir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  })();

  const results: FixResult[] = [];
  for (const file of files) {
    const diagnosis = JSON.parse(readFileSync(join(diagnosisDir, file), 'utf8')) as Diagnosis;
    log(`Fixing ${diagnosis.testPath}`, runsDir);
    results.push(await fixTest(diagnosis, options));
  }
  log(`Fixing complete: ${results.filter((r) => r.status === 'fixed').length}/${results.length} fixed`, runsDir);
  return results;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  fixAllDiagnosed().catch((err) => {
    log(`Fixer failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
