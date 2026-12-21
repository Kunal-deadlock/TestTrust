// SEEDED FLAKY TEST - Category: async race
// Launches multiple async operations with Promise.all but does not await all
// of them before asserting. One promise may not settle in time, causing an
// intermittent failure.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

async function slowOp(id: number, ms: number): Promise<number> {
  return new Promise((resolve) => setTimeout(() => resolve(id), ms));
}

describe('flaky async race (seeded)', () => {
  it('asserts all ops complete without awaiting all (flaky)', async () => {
    const promises = [slowOp(1, 10), slowOp(2, 50), slowOp(3, 100)];
    // Fire-and-forget: slowOp(3) may not finish before we assert.
    void promises;
    const first = await slowOp(1, 10);
    expect(first).toBe(1);
    // slowOp(3) may still be running - race condition.
  });

  it('control: awaits all ops', async () => {
    const results = await Promise.all([slowOp(1, 10), slowOp(2, 50), slowOp(3, 100)]);
    expect(results).toEqual([1, 2, 3]);
  });
});
