---
name: verify-fix
owner: tirion
description: Verify a flaky test fix by rerunning the test 30-50 times, running the full suite, and checking the SonarQube quality gate. Pass only if all repeats pass and the gate is green. Used by the Verifier agent.
---

# Verify-Fix Skill

## Purpose

Verify that a fix for a flaky test actually resolves the flakiness without introducing regressions. Used by the Verifier agent in the TestTrust Omega team.

## Verification procedure

### Step 1: Repeat the fixed test 30-50 times
Run the fixed test in isolation 30-50 times (default 40). Count passes and failures.
- If any repetition fails → verification FAILED. Record each failure with error message and stack trace.
- If all repetitions pass → proceed to Step 2.

### Step 2: Run the full test suite
Run the entire target-app test suite once with the fix applied.
- If any test fails → verification FAILED. Record which tests failed and why.
- If all tests pass → proceed to Step 3.

### Step 3: Check the SonarQube quality gate
Run the SonarQube scan (or query the gate status via the SonarQube Cloud API).
- If gate is GREEN/PASSED → verification PASSED.
- If gate is RED/FAILED → verification FAILED. Record the failing conditions.

### Step 4: Roll back on failure
If verification fails at any step:
- Roll back the fix (restore the pre-fix file state from git or the checkpoint).
- Record the failure reason in `runs/verification/<testId>.json`.
- Increment the attempt counter for this test.
- If attempts < 3, return to the Fixer with the failure evidence.
- If attempts == 3, mark the test as "failed after max retries" and flag under "Needs you".

## Verification output schema

```json
{
  "testId": "string",
  "testPath": "string",
  "fixApplied": boolean,
  "repeats": { "total": 40, "passed": 40, "failed": 0 },
  "failures": [ { "run": 1, "error": "string", "stack": "string" } ],
  "fullSuite": { "passed": true, "failedTests": [] },
  "sonarGate": { "status": "PASSED|FAILED", "conditions": [] },
  "verdict": "PASS|FAIL",
  "attempt": 1,
  "rolledBack": boolean,
  "verifiedAt": "ISO-8601"
}
```

## Pass criteria

A fix is accepted only when ALL of the following are true:
1. All 30-50 repeats of the fixed test pass.
2. The full test suite passes.
3. The SonarQube quality gate is green.

## Rules

- Max 3 verification attempts per test.
- On failure, roll back before retrying.
- Never accept a fix that weakens assertions or deletes a test.
- Record every attempt, including failures, for the morning report.
