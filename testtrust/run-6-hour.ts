import { runNightShift } from './lib/night-shift';

/**
 * Entry point for the unattended TestTrust night shift.
 *
 * The agents run as steps of an Omega workflow executed by Omega's
 * AgentWorkflowRunner (see lib/night-shift.ts). The default duration is six
 * hours; the window, checkpoints and logs persist across restarts.
 *
 *   npx tsx run-6-hour.ts
 */
runNightShift().catch((err) => {
  process.stderr.write(`[night] fatal: ${(err as Error).message}\n`);
  process.exit(1);
});
