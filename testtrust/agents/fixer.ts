import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent } from '@future-agi/omega-core';
import { loadCheckpoint, saveCheckpoint, recordCrash, recordResume } from '../lib/checkpoint';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const DIAGNOSIS_DIR = join(RUNS_DIR, 'diagnosis');
const FIXES_DIR = join(RUNS_DIR, 'fixes');
const TARGET_APP = join(ROOT, 'target-app');
const MAX_ATTEMPTS = 3;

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
  patch?: string;
  filesChanged: string[];
  attempts: number;
  tirionPrompt: string;
  tirionOutput: string;
  status: 'fixed' | 'failed' | 'skipped';
  reason?: string;
  fixedAt: string;
}

function log(msg: string): void {
  const ts = new Date().toISOString();
  process.stdout.write(`[fixer] ${msg}\n`);
  try {
    writeFileSync(join(RUNS_DIR, 'logs', 'fixer.log'), `[${ts}] ${msg}\n`, { flag: 'a' });
  } catch {}
}

function runCommand(cmd: string): { stdout: string; success: boolean } {
  try {
    const stdout = execSync(cmd, { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    return { stdout, success: true };
  } catch (err) {
    return { stdout: (err as any)?.stdout || (err as Error).message, success: false };
  }
}

function readFileSafe(p: string): string {
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

/**
 * Build the prompt that the Fixer sends to tirion headlessly.
 * Includes the test, source, diagnosis, and safety guardrails.
 */
function buildTirionPrompt(diagnosis: Diagnosis, testSource: string, sourceFiles: Record<string, string>): string {
  const sourceList = Object.entries(sourceFiles)
    .map(([path, content]) => `### File: ${path}\n\`\`\`typescript\n${content}\n\`\`\``)
    .join('\n\n');

  return `You are the Fixer agent in the TestTrust flaky-test hunting team.

TASK: Fix the flaky test at ${diagnosis.testPath}.

DIAGNOSIS:
- Cause: ${diagnosis.cause}
- Confidence: ${(diagnosis.confidence * 100).toFixed(0)}%
- Evidence: ${diagnosis.evidence.join('; ')}
- Fix pattern: ${diagnosis.fixPattern}

TEST SOURCE:
\`\`\`typescript
${testSource}
\`\`\`

RELEVANT SOURCE FILES:
${sourceList}

SAFETY GUARDRAILS (non-negotiable):
1. NEVER delete or skip a test just to make it pass.
2. NEVER weaken assertions.
3. If the cause is a real bug, fix the PRODUCTION code, not the test.
4. Otherwise fix the TEST to be deterministic (mock networks, seed randomness, mock clocks, isolate shared state, await all promises).
5. Make the SMALLEST change possible.

OUTPUT FORMAT:
Return a unified diff patch. Begin with "--- a/<file>" and "+++ b/<file>". Include @@ hunks.
End with a line: PATCH_END

Only output files you actually changed. Do not output unchanged files.
`;
}

/**
 * Apply a unified diff patch to files in target-app.
 */
function applyPatch(patch: string): string[] {
  const changedFiles: string[] = [];
  const hunks = patch.split(/^--- a\//m);
  for (const hunk of hunks) {
    if (!hunk.trim()) continue;
    const firstLine = hunk.split('\n')[0];
    const filePath = firstLine.trim();
    const fullPath = join(TARGET_APP, filePath);

    if (!existsSync(fullPath)) {
      log(`WARNING: patch targets missing file ${filePath}, skipping`);
      continue;
    }

    const original = readFileSafe(fullPath);
    // Simple line-based patch application: find context lines and replace
    const lines = original.split('\n');
    const patchLines = hunk.split('\n').slice(1); // skip the --- line
    let inHunk = false;
    let newLines: string[] = [];
    let i = 0;

    // Very simple patch application for add/remove lines
    while (i < patchLines.length) {
      const pl = patchLines[i];
      if (pl.startsWith('+++ b/')) {
        i++;
        continue;
      }
      if (pl.startsWith('@@')) {
        inHunk = true;
        i++;
        continue;
      }
      if (inHunk) {
        if (pl.startsWith(' ')) {
          newLines.push(pl.slice(1));
        } else if (pl.startsWith('-')) {
          // removal - skip (don't add to newLines)
        } else if (pl.startsWith('+')) {
          newLines.push(pl.slice(1));
        } else if (pl.startsWith('---') || pl.startsWith('+++')) {
          break;
        } else {
          newLines.push(pl);
        }
      }
      i++;
    }

    if (newLines.length > 0) {
      writeFileSync(fullPath, newLines.join('\n'));
      changedFiles.push(fullPath);
      log(`Patched ${filePath}`);
    }
  }
  return changedFiles;
}

/**
 * Call tirion headlessly with a prompt. Returns stdout.
 */
function callTirion(prompt: string): string {
  // tirion CLI: tirion --prompt "<task>"
  // We pass the prompt via stdin to avoid shell escaping issues
  try {
    const result = execSync(`tirion --prompt "${prompt.replace(/"/g, '\\"')}"`, {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return result as string;
  } catch (err) {
    return (err as any)?.stdout || (err as Error).message;
  }
}

export async function fixTest(diagnosis: Diagnosis): Promise<FixResult> {
  // Crash recovery checkpoint
  const state = loadCheckpoint(RUNS_DIR);
  const existingFile = join(FIXES_DIR, `${diagnosis.testId}.json`);
  if (existsSync(existingFile)) {
    const existing = JSON.parse(readFileSync(existingFile, 'utf8')) as FixResult;
    if (existing.status === 'fixed') {
      log(`Fix already applied for ${diagnosis.testPath} (checkpoint). Skipping.`);
      return existing;
    }
  }

  if (state && state.crashLog.length > 0 && !state.crashLog[state.crashLog.length - 1].resumedAt) {
    recordCrash(RUNS_DIR, new Date().toISOString());
    log(`Recovery: resuming fix step for ${diagnosis.testPath}`);
  }

  const testSource = readFileSafe(join(TARGET_APP, diagnosis.testPath));
  // Load related source files (same directory, non-test)
  const sourceFiles: Record<string, string> = {};
  try {
    const dir = join(TARGET_APP, diagnosis.testPath.replace(/\/[^/]*$/, ''));
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    for (const f of files) {
      sourceFiles[`src/${f}`] = readFileSafe(join(dir, f));
    }
  } catch {}

  let result: FixResult | null = null;
  let attempt = 0;

  while (attempt < MAX_ATTEMPTS) {
    attempt++;
    log(`Fix attempt ${attempt}/${MAX_ATTEMPTS} for ${diagnosis.testPath} (cause: ${diagnosis.cause})`);

    const prompt = buildTirionPrompt(diagnosis, testSource, sourceFiles);
    const tirionOutput = callTirion(prompt);

    // Extract patch from tirion output
    const patchMatch = tirionOutput.match(/--- a\/[\s\S]*?PATCH_END/);
    if (!patchMatch) {
      log(`No valid patch returned by tirion on attempt ${attempt}`);
      if (attempt >= MAX_ATTEMPTS) {
        result = {
          testId: diagnosis.testId,
          testPath: diagnosis.testPath,
          cause: diagnosis.cause,
          fixApplied: false,
          filesChanged: [],
          attempts: attempt,
          tirionPrompt: prompt,
          tirionOutput,
          status: 'failed',
          reason: 'No valid patch returned by tirion',
          fixedAt: new Date().toISOString(),
        };
        break;
      }
      continue;
    }

    const patchText = patchMatch[0];
    const filesChanged = applyPatch(patchText);

    if (filesChanged.length === 0) {
      log(`Patch applied but no files changed on attempt ${attempt}`);
      if (attempt >= MAX_ATTEMPTS) {
        result = {
          testId: diagnosis.testId,
          testPath: diagnosis.testPath,
          cause: diagnosis.cause,
          fixApplied: false,
          filesChanged: [],
          attempts: attempt,
          tirionPrompt: prompt,
          tirionOutput,
          status: 'failed',
          reason: 'Patch applied but no files changed',
          fixedAt: new Date().toISOString(),
        };
        break;
      }
      continue;
    }

    log(`Fix applied: ${filesChanged.join(', ')}`);
    result = {
      testId: diagnosis.testId,
      testPath: diagnosis.testPath,
      cause: diagnosis.cause,
      fixApplied: true,
      patch: patchText,
      filesChanged,
      attempts: attempt,
      tirionPrompt: prompt,
      tirionOutput,
      status: 'fixed',
      fixedAt: new Date().toISOString(),
    };
    break;
  }

  if (!result) {
    result = {
      testId: diagnosis.testId,
      testPath: diagnosis.testPath,
      cause: diagnosis.cause,
      fixApplied: false,
      filesChanged: [],
      attempts: MAX_ATTEMPTS,
      tirionPrompt: '',
      tirionOutput: '',
      status: 'failed',
      reason: 'Exhausted all attempts',
      fixedAt: new Date().toISOString(),
    };
  }

  // Write fix result to disk (checkpoint)
  writeFileSync(join(FIXES_DIR, `${diagnosis.testId}.json`), JSON.stringify(result, null, 2));

  // Update checkpoint
  const newState = createInitialStateWithRun(state);
  newState.lastStep = 'fix';
  newState.currentTestId = diagnosis.testId;
  saveCheckpoint(RUNS_DIR, newState);

  recordResume(RUNS_DIR, new Date().toISOString(), `fix step of ${diagnosis.testPath}`);

  log(`Fix ${result.status} for ${diagnosis.testPath} after ${result.attempts} attempt(s)`);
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

export async function fixAllDiagnosed(): Promise<FixResult[]> {
  if (!existsSync(DIAGNOSIS_DIR)) {
    log('No diagnosis directory found. Run investigator first.');
    return [];
  }

  const files = (() => {
    try {
      return readdirSync(DIAGNOSIS_DIR).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  })();

  const results: FixResult[] = [];

  for (const file of files) {
    const diagnosis = JSON.parse(readFileSync(join(DIAGNOSIS_DIR, file), 'utf8')) as Diagnosis;
    log(`Fixing ${diagnosis.testPath}`);
    const result = await fixTest(diagnosis);
    results.push(result);
  }

  log(`Fixing complete: ${results.filter((r) => r.status === 'fixed').length}/${results.length} fixed`);
  return results;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/')) {
  const testId = process.argv[2];
  if (testId) {
    const diagFile = join(DIAGNOSIS_DIR, `${testId}.json`);
    if (!existsSync(diagFile)) {
      log(`No diagnosis found for ${testId}`);
      process.exit(1);
    }
    const diagnosis = JSON.parse(readFileSync(diagFile, 'utf8')) as Diagnosis;
    fixTest(diagnosis).catch((err) => {
      log(`Fixer failed: ${(err as Error).message}`);
      process.exit(1);
    });
  } else {
    fixAllDiagnosed().catch((err) => {
      log(`Fixer failed: ${(err as Error).message}`);
      process.exit(1);
    });
  }
}
