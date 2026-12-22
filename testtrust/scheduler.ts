import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { generateMorningReport } from './agents/reporter.ts';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const SCHEDULE_FILE = join(RUNS_DIR, 'nightly.schedule.json');
const RUN_STORE = join(RUNS_DIR, 'runs.sqlite');
const LOG_FILE = join(RUNS_DIR, 'logs', 'scheduler.log');

interface Schedule {
  scheduleId: string;
  taskId: string;
  cadence: string;
  lastRunAt: string;
}

function log(msg: string): void {
  const ts = new Date().toISOString();
  const line = `[${ts}] ${msg}\n`;
  try {
    writeFileSync(LOG_FILE, line, { flag: 'a' });
  } catch {}
  process.stdout.write(line);
}

function ensureDirs(): void {
  mkdirSync(RUNS_DIR, { recursive: true });
  mkdirSync(join(RUNS_DIR, 'logs'), { recursive: true });
}

function readSchedule(): Schedule {
  if (!existsSync(SCHEDULE_FILE)) {
    const initial: Schedule = {
      scheduleId: 'testtrust-nightly',
      taskId: 'flaky-test-hunt',
      cadence: 'daily',
      lastRunAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    };
    writeFileSync(SCHEDULE_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  return JSON.parse(readFileSync(SCHEDULE_FILE, 'utf8')) as Schedule;
}

function writeSchedule(sched: Schedule): void {
  writeFileSync(SCHEDULE_FILE, JSON.stringify(sched, null, 2));
}

function resolveOmegaCli(): string | null {
  const appData = process.env.APPDATA;
  const candidates = [
    appData ? join(appData, 'npm', 'node_modules', '@future-agi', 'omega', 'omega-launch.cjs') : '',
    join(ROOT, 'testtrust', 'node_modules', '@future-agi', 'omega', 'omega-launch.cjs'),
  ].filter((candidate) => candidate.length > 0);
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

function omega(args: string[]): { status: number; stdout: string; stderr: string } {
  // Use the globally installed Omega CLI (`npm install -g @future-agi/omega`) via
  // Node directly: no shell, so arguments cannot be interpreted as commands.
  const cli = resolveOmegaCli();
  if (!cli) {
    return {
      status: 127,
      stdout: '',
      stderr: 'Omega CLI not found. Install it with: npm install -g @future-agi/omega',
    };
  }
  const run = spawnSync(process.execPath, [cli, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  const stderr = run.error ? run.error.message : String(run.stderr ?? '');
  return { status: run.status ?? 0, stdout: String(run.stdout ?? ''), stderr };
}

/**
 * Queue tonight's run if due (cookbook 41: durable-task due-run).
 * Returns whether a run was queued.
 */
function scheduleDue(now?: string): boolean {
  const sched = readSchedule();
  const args = [
    'durable-task', 'due-run',
    '--spec', 'omega.config.json',
    '--schedule-file', SCHEDULE_FILE,
    '--run-store', RUN_STORE,
    '--input-template', 'Run the TestTrust flaky-test hunt for {epochId}.',
    '--json',
  ];
  if (now) {
    // Accept only an ISO-8601 timestamp; anything else is ignored.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(now)) {
      log(`Ignoring invalid --now value: ${now}`);
      return false;
    }
    args.push('--now', now);
  }

  const result = omega(args);
  if (result.status !== 0) {
    log(`due-run exited ${result.status}: ${result.stderr}`);
    return false;
  }

  try {
    const json = JSON.parse(result.stdout);
    const queued = json.queued || 0;
    const alreadyQueued = json.alreadyQueued || 0;
    log(`due-run: queued=${queued} alreadyQueued=${alreadyQueued} reason=${json.reason || 'n/a'}`);
    return queued > 0;
  } catch {
    log(`due-run output: ${result.stdout}`);
    return false;
  }
}

/**
 * Drain the queue (cookbook 41: omega worker).
 * Advances lastRunAt after successful runs.
 */
function drain(): void {
  const result = omega(['worker', '--run-store', RUN_STORE, '--max-runs', '10', '--json']);
  log(`worker: exit=${result.status}`);

  try {
    const json = JSON.parse(result.stdout);
    const runs = json.worker?.runs || [];
    const succeeded = runs.filter((r: any) => r.status === 'succeeded');
    if (succeeded.length > 0) {
      const sched = readSchedule();
      const lastRun = succeeded[succeeded.length - 1];
      const nextRunAt = lastRun.metadata?.durableTaskScheduleDueState?.nextRunAt;
      if (nextRunAt && nextRunAt > (sched.lastRunAt || '')) {
        writeSchedule({ ...sched, lastRunAt: nextRunAt });
        log(`Advanced lastRunAt to ${nextRunAt}`);
      }
    }
  } catch {
    log('Could not parse worker output');
  }
}

/**
 * One tick from cron: schedule then drain.
 */
export function tick(now?: string): void {
  ensureDirs();
  log('=== Scheduler tick ===');
  const queued = scheduleDue(now);
  if (queued) {
    drain();
  } else {
    log('Not due or already queued, skipping drain');
  }
  log('=== Scheduler tick complete ===');
}

/**
 * Run the 6-hour unattended loop.
 * Runs the team night loop continuously for 6 hours with timestamped step logs.
 */
export async function runSixHour(): Promise<void> {
  ensureDirs();
  log('Starting 6-hour unattended TestTrust run (Omega workflow)');
  const { runNightShift } = await import('./lib/night-shift');
  await runNightShift();
  generateFinalReport();
}

function generateFinalReport(): void {
  try {
    const report = generateMorningReport();
    log('Final morning report generated');
    process.stdout.write(report);
  } catch (err) {
    log(`Final report generation failed: ${(err as Error).message}`);
  }
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/')) {
  const cmd = process.argv[2];
  if (cmd === 'tick') {
    tick(process.argv[3]);
  } else if (cmd === 'run-6-hour') {
    runSixHour().catch((err) => {
      log(`6-hour run failed: ${(err as Error).message}`);
      process.exit(1);
    });
  } else {
    console.log('Usage: tsx scheduler.ts [tick|run-6-hour] [now-iso]');
  }
}
