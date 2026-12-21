---
name: flaky-test-diagnosis
owner: tirion
description: Classify flaky test root causes (timing, order, shared state, randomness, date/time, network, race, real bug) and the fix pattern for each cause. Used by the Investigator agent.
---

# Flaky Test Diagnosis Skill

## Purpose

Classify the root cause of a flaky test and select the matching fix pattern. Used by the Investigator agent in the TestTrust Omega team.

## Cause categories and fix patterns

### 1. Timing / sleeps
**Symptoms:** Test passes when run alone, fails under load or on slow CI; uses `setTimeout`, `sleep`, `await new Promise(resolve => setTimeout(resolve, ms))`, or hard-coded waits.
**Root cause:** The test asserts before an async operation completes, or relies on wall-clock timing.
**Fix pattern:** Replace fixed sleeps with condition-based waiting (poll for the expected state with a timeout). Use `waitFor` / `waitForElement` / `await expect().toBe()` style polling. Never assert on a fixed delay.

### 2. Test order dependence
**Symptoms:** Test passes in isolation but fails when run after another specific test; passes when the suite order changes.
**Root cause:** A previous test mutates shared module-level state, global objects, singletons, or environment variables that this test reads.
**Fix pattern:** Isolate state per test. Use `beforeEach`/`afterEach` to reset shared state. Do not rely on execution order. If state cannot be reset, quarantine and flag under "Needs you".

### 3. Shared state
**Symptoms:** Non-deterministic failures across runs; tests that modify a global cache, static variable, singleton, process.env, or in-memory store without cleanup.
**Root cause:** Mutable shared state leaks between tests.
**Fix pattern:** Give each test its own instance / fresh state. Mock or stub shared dependencies. Clean up in `afterEach`. Never mutate module-level state from a test.

### 4. Randomness
**Symptoms:** Test fails intermittently with different inputs each time; uses `Math.random()`, `Date.now()` as entropy, or unseeded random data generators.
**Root cause:** Test data or behavior depends on non-deterministic values.
**Fix pattern:** Seed the random generator or use deterministic fixtures. Replace `Math.random()` with a seeded PRNG or fixed test data. Do not assert on random values directly.

### 5. Date / time dependence
**Symptoms:** Test fails at certain times of day, near midnight, at month/year boundaries, or when run across DST changes; uses `new Date()`, `Date.now()`, or real clock.
**Root cause:** Test behavior depends on wall-clock time.
**Fix pattern:** Mock the clock (use `vi.useFakeTimers` / `jest.useFakeTimers` or inject a clock provider). Test with fixed dates. Never assert on the current date/time in a test.

### 6. Unmocked network
**Symptoms:** Test fails when offline, on slow networks, or when an external endpoint is down; uses `fetch`, `axios`, `http` without mocking.
**Root cause:** Test depends on external network availability or response.
**Fix pattern:** Mock all network calls with `vi.mock` / `jest.mock` or a test server. Assert on request shape, not live responses. Never hit real endpoints in unit tests.

### 7. Async race
**Symptoms:** Test passes most of the time but intermittently fails with "callback not called" or missing data; uses `Promise.all`, `setImmediate`, `process.nextTick`, or fire-and-forget promises without await.
**Root cause:** The test does not await all async operations before asserting, or races between concurrent promises.
**Fix pattern:** Await every promise the test depends on. Use `await Promise.all(...)` for parallel ops. Ensure the event loop drains before assertions. Add explicit `await` on async setup/teardown.

### 8. Real bug (non-flaky root cause)
**Symptoms:** The test fails consistently for a deterministic reason that looks intermittent due to timing; e.g. off-by-one, null dereference, unhandled rejection.
**Root cause:** A genuine defect in production code, not flakiness.
**Fix pattern:** Fix the production code, not the test. The Fixer should patch source code. Do not weaken assertions or skip the test.

## Diagnosis output schema

```json
{
  "testPath": "string",
  "cause": "timing|order|shared-state|randomness|date-time|network|race|real-bug",
  "confidence": 0.0,
  "evidence": ["string"],
  "fixPattern": "string",
  "diagnosedAt": "ISO-8601"
}
```

## Rules

- Never delete or skip a test just to make it pass.
- Never weaken assertions.
- Quarantine only as a last resort, flagged under "Needs you".
- If confidence < 0.7, flag for human review under "Needs you".
