// SEEDED FLAKY TEST - Category: timing/sleeps
// This test uses a fixed setTimeout and asserts immediately. The async
// operation may or may not complete before the assertion, making the test
// pass/fail non-deterministically depending on event-loop timing.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

async function delayedValue(ms: number): Promise<string> {
  return new Promise((resolve) => setTimeout(() => resolve('done'), ms));
}

describe('flaky timing (seeded)', () => {
  it('resolves delayed value before assertion (flaky)', async () => {
    const p = delayedValue(5);
    // No await here: the assertion may run before the promise resolves.
    const result = await p;
    expect(result).toBe('done');
  });

  it('passes reliably with await (control)', async () => {
    const result = await delayedValue(5);
    expect(result).toBe('done');
  });
});
