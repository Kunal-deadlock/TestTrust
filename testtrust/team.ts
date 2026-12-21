import { defineTeam, runAgent } from '@future-agi/omega-core';
import { detectFlakyTests } from './agents/detector';
import { investigateFlakyTests } from './agents/investigator';
import { fixAllDiagnosed } from './agents/fixer';
import { verifyAllDiagnoses } from './agents/verifier';
import { generateMorningReport } from './agents/reporter';
import { RunStateManager } from './lib/state';
import { join } from 'node:path';
import { appendFileSync, mkdirSync } from 'node:fs';

const ROOT = join(import.meta.dirname, '../..');
const RUNS_DIR = join(ROOT, 'runs');
const STEP_LOG = join(RUNS_DIR, 'logs', 'step-log.txt');

const stateMgr = new RunStateManager(RUNS_DIR);

/** Write one timestamped line to runs/logs/step-log.txt (read by the dashboard). */
function stepLog(msg: string): void {
  const line = `[${new Date().toISOString()}] [team] ${msg}\n`;
  try {
    mkdirSync(join(RUNS_DIR, 'logs'), { recursive: true });
    appendFileSync(STEP_LOG, line);
  } catch {}
  console.log(`[team] ${msg}`);
}

/**
 * Omega team wiring (Tirion owns).
 * Wires Detector -> Investigator -> Fixer -> Verifier -> Reporter using defineTeam
 * (Omega cookbook 46 pattern). Each agent runs headlessly via runAgent.
 * The Fixer calls `tirion --prompt` at runtime for every fix.
 */

export interface TeamConfig {
  model: string;
  maxTestsPerNight: number;
  maxAttemptsPerTest: number;
  testRepeats: number;
}

export class TestTrustTeam {
  private config: TeamConfig;

  constructor(config: Partial<TeamConfig> = {}) {
    this.config = {
      model: 'echo',
      maxTestsPerNight: 20,
      maxAttemptsPerTest: 3,
      testRepeats: 40,
      ...config,
    };
  }

  /**
   * Define the Omega team with all 5 agents.
   */
  createTeam() {
    return defineTeam({
      name: 'TestTrust',
      agents: [
      {
        id: 'detector',
        name: 'Detector',
        instructions:
          'Run the target-app test suite N times (default 10), also with shuffled order. Record pass/fail per test per run, compute flip rates, and output a ranked list of flaky tests as queue items. Do not modify any test files. Only observe and report.',
        model: this.config.model,
      },
      {
        id: 'investigator',
        name: 'Investigator',
        instructions:
          'Read each flaky test, its source code, and test logs. Classify the root cause using the flaky-test-diagnosis skill (timing, order, shared state, randomness, date/time, network, race, real bug). Output a diagnosis with cause, confidence, evidence, and fix pattern. Do not modify any files.',
        model: this.config.model,
      },
      {
        id: 'fixer',
        name: 'Fixer',
        instructions:
          'For each diagnosed flaky test, call `tirion --prompt "<task with test, logs, diagnosis>"` headlessly. Patch the test, or the production code if the cause is a real bug. Never delete or skip a test. Never weaken assertions. Make the smallest change possible. Record each fix.',
        model: this.config.model,
      },
      {
        id: 'verifier',
        name: 'Verifier',
        instructions:
          'For each fix, rerun the test 30-50 times, run the full suite, and check the SonarQube quality gate (verify-fix skill). Pass only if ALL repeats pass AND the gate is green. On failure, roll back, record why, retry (max 3). Use runVerifiedTaskTree pattern.',
        model: this.config.model,
      },
      {
        id: 'reporter',
        name: 'Reporter',
        instructions:
          'Write the morning report in Markdown using the morning-report skill. Include flaky tests found (flip rates before/after), fixed/failed/quarantined with reasons, crashes and recoveries, final SonarQube gate status, "Needs you" items, and the headline "Suite flake rate: X% -> Y%". Optionally POST to Slack/Discord webhook.',
        model: this.config.model,
      },
      ],
    });
  }

  /**
   * Run the full team loop: detect -> investigate -> fix -> verify -> report.
   * Idempotent: skips already-completed steps/tests via checkpoint state.
   */
  async runNight(): Promise<void> {
    const state = stateMgr.load();
    const runId = state?.runId || `run-${Date.now()}`;

    const recoveryMsg = stateMgr.getRecoveryMessage(state);
    if (recoveryMsg) {
      stepLog(`Recovery: ${recoveryMsg}`);
    }

    stepLog(`Starting night run ${runId}`);

    // Step 1: Detect (Kilo's Detector)
    stepLog('Step 1: Detect flaky tests');
    const queue = await detectFlakyTests(this.config.testRepeats);
    stepLog(`Detection complete: ${queue.length} flaky tests`);

    // Step 2: Investigate (Tirion's Investigator)
    stepLog('Step 2: Investigate root causes');
    const diagnoses = await investigateFlakyTests();
    stepLog(`Investigation complete: ${diagnoses.length} diagnosed`);

    // Step 3: Fix (Tirion's Fixer - calls tirion --prompt)
    const testsToFix = diagnoses.slice(0, this.config.maxTestsPerNight);
    stepLog(`Step 3: Fix up to ${testsToFix.length} tests`);
    const fixes = await fixAllDiagnosed();
    stepLog(`Fixing complete: ${fixes.filter((f) => f.status === 'fixed').length} fixed`);

    // Step 4: Verify (Tirion's Verifier)
    stepLog('Step 4: Verify fixes');
    const verifications = await verifyAllDiagnoses();
    stepLog(`Verification complete: ${verifications.filter((v) => v.verdict === 'PASS').length}/${verifications.length} passed`);

    // Step 5: Report (Kilo's Reporter)
    stepLog('Step 5: Generate morning report');
    const report = generateMorningReport();
    console.log(report);

    // Save final state without losing the crash log or attempts
    const finalState = stateMgr.load() ?? stateMgr.createInitial(runId);
    finalState.lastStep = 'merged';
    finalState.completedTests = queue.map((q) => q.testId);
    stateMgr.save(finalState);

    stepLog(`Night run ${runId} complete`);
  }
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/')) {
  const team = new TestTrustTeam();
  team.runNight().catch((err) => {
    console.error(`[team] Fatal: ${err.message}`);
    process.exit(1);
  });
}
