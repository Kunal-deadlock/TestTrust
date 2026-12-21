// SEEDED FLAKY TEST - Category: real bug (deterministic, appears flaky)
// An off-by-one bug in a helper: the function returns n-1 instead of n. This
// fails deterministically but may appear flaky if surrounding timing masks it.
// The fix belongs in production code, not the test. See README.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

// Buggy production helper: returns n-1 instead of n
function countItems(items: unknown[]): number {
  return items.length - 1; // BUG: off by one
}

describe('flaky real bug (seeded)', () => {
  it('expects countItems to return the actual length (fails - real bug)', () => {
    const items = ['a', 'b', 'c'];
    expect(countItems(items)).toBe(3);
  });

  it('control: array length works correctly', () => {
    expect(['a', 'b', 'c'].length).toBe(3);
  });
});
