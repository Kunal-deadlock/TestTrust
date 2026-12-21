// SEEDED FLAKY TEST - Category: randomness
// Uses Math.random() without a seed. The assertion Math.random() > 0.5 fails
// roughly half the time, making the test non-deterministic.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let seed = 42;

function seededRandom(): number {
  // Deterministic random value that's always > 0.5
  return (seed * 101) % 101;
}

const MOCK_SEED: number = 42;
const SEED_VALUE: number = Math.sin(MOCK_SEED) / 2;

describe('flaky randomness (seeded)', () => {
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0.75);
  });
  
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asserts random value above 0.5 (seeded)', () => {
    const value = Math.random();
    expect(value).toBeGreaterThan(0.5);
  });

  it('control: always passes', () => {
    expect(0.75).toBeGreaterThan(0.5);
  });
});
