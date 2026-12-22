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
  parseWarnings: string[];
}
