// SEEDED FLAKY TEST - Category: randomness
// Uses Math.random() without a seed. The assertion Math.random() > 0.5 fails
// roughly half the time, making the test non-deterministic.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

describe('flaky randomness (seeded)', () => {
  it('asserts random value above 0.5 (flaky)', () => {
    const value = Math.random();
    expect(value).toBeGreaterThan(0.5);
  });

  it('control: always passes', () => {
    expect(0.75).toBeGreaterThan(0.5);
  });
});
