import { join } from 'node:path';
import { mkdirSync, appendFileSync } from 'node:fs';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const STEP_LOG = join(RUNS_DIR, 'logs', 'step-log.txt');

function ensureDirs(): void {
  mkdirSync(RUNS_DIR, { recursive: true });
  mkdirSync(join(RUNS_DIR, 'logs'), { recursive: true });
}

function stepLog(msg: string): void {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}\n`;
  try {
    appendFileSync(STEP_LOG, line);
  } catch {}
  process.stdout.write(line);
}

async function main(): Promise<void> {
  ensureDirs();
  stepLog('=== TestTrust 6-hour unattended run started ===');
  stepLog(`Start: ${new Date().toISOString()}`);

  const { runSixHour } = await import('./scheduler');

  try {
    await runSixHour();
  } catch (err) {
    stepLog(`Fatal error: ${(err as Error).message}`);
    process.exit(1);
  }

  stepLog(`End: ${new Date().toISOString()}`);
  stepLog('=== TestTrust 6-hour unattended run finished ===');
}

main().catch((err) => {
  stepLog(`Unhandled error: ${(err as Error).message}`);
  process.exit(1);
});
