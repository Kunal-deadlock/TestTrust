export type PipelineStage =
  | 'detected'
  | 'diagnosed'
  | 'fix-applied'
  | 'verified'
  | 'merged'
  | 'failed'
  | 'quarantined';

export interface CrashLogEntry {
  stoppedAt: string;
  resumedAt: string | null;
  resumedFrom: string | null;
}

export interface RunState {
  runId: string;
  startedAt: string;
  lastStep: string;
  currentTestId: string | null;
  currentStep: string | null;
  attempts: Record<string, number>;
  completedTests: string[];
  failedTests: string[];
  quarantinedTests: string[];
  crashLog: CrashLogEntry[];
  updatedAt: string;
}

export interface QueueItem {
  testId: string;
  testPath: string;
  flipRate: number;
  totalRuns: number;
  failedRuns: number;
  passedRuns: number;
  status: string;
  detectedAt: string;
}

export interface Diagnosis {
  testId: string;
  testPath: string;
  cause: string;
  confidence: number;
  evidence: string[];
  fixPattern: string;
  diagnosedAt: string;
}

export interface FixResult {
  testId: string;
  testPath: string;
  cause: string;
  fixApplied: boolean;
  filesChanged: string[];
  attempts: number;
  status: 'fixed' | 'failed' | 'skipped';
  reason?: string;
  fixedAt: string;
}

export interface VerificationResult {
  testId: string;
  testPath: string;
  verdict: 'PASS' | 'FAIL';
  attempt: number;
  repeats: { total: number; passed: number; failed: number };
  fullSuite: { passed: boolean; failedTests: string[] };
  sonarGate: { status: string; conditions: string[] };
  antiCheat: { ok: boolean; violations: string[] };
  rolledBack: boolean;
  reason?: string;
  verifiedAt: string;
}

export interface TestRow {
  testId: string;
  testPath: string;
  cause: string;
  stage: PipelineStage;
  flipRateBefore: number;
  flipRateAfter: number | null;
  totalRuns: number;
  failedRuns: number;
  attempts: number;
  reason?: string;
}

export interface NeedItem {
  testPath: string;
  message: string;
}

export interface SonarGate {
  status: string;
  conditions: string[];
  project: string;
  branch: string;
  openIssues: number | null;
  generatedAt: string | null;
  warning?: string;
}

export interface LogStep {
  nodeId: string;
  startedAt: string;
  endedAt: string;
}

export interface LogCycle {
  cycle: number;
  startedAt: string;
  completedAt: string | null;
  status: string;
  heartbeats: number;
  steps: LogStep[];
}

export interface HeartbeatPoint {
  ts: string;
  cycle: number;
  elapsedMs: number | null;
}

export interface ResumeMarker {
  ts: string;
  event: string;
  cycle: number | null;
  checkpointId?: string;
}

export interface Timeline {
  runId: string;
  startedAt: string;
  endsAt: string;
  targetHours: number;
  status: string;
  iteration: number | null;
  cycles: LogCycle[];
  heartbeats: HeartbeatPoint[];
  resumes: ResumeMarker[];
  elapsedMsFromLog: number;
  interruptedMs: number;
  lastLogAt: string | null;
  eventCount: number;
}

export interface TestEvidence {
  testId: string;
  testPath: string;
  cause: string;
  diagnosedAt: string | null;
  fixedAt: string | null;
  fixStatus: string | null;
  verifiedAt: string | null;
  runs: number | null;
  failures: number | null;
  passed: boolean | null;
}

export interface BeforeRate {
  testPath: string;
  flipRate: number;
  repeats: number | null;
  at: string;
}

export interface Snapshot {
  generatedAt: string;
  lastRunAt: string;
  suiteSize: number;
  targetHours: number;
  elapsedMs: number;
  flakeRateBefore: number;
  flakeRateAfter: number;
  headline: string;
  state: RunState | null;
  tests: TestRow[];
  counts: {
    detected: number;
    diagnosed: number;
    fixApplied: number;
    verified: number;
    failed: number;
    quarantined: number;
  };
  sonarGate: SonarGate;
  crashLog: CrashLogEntry[];
  needsYou: NeedItem[];
  stepLog: string[];
  timeline: Timeline | null;
  evidence: TestEvidence[];
  beforeRates: BeforeRate[];
  parseWarnings: string[];
}
