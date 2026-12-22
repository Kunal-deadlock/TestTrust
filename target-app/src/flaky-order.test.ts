// SEEDED FLAKY TEST - Category: test order dependence
// Test B reads a global flag set by Test A. If Test A runs before Test B, the
// flag is set and Test B passes. If Test B runs first, the flag is unset and
// Test B fails. Order dependence makes this non-deterministic.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

let globalFlag: boolean | null = null;

describe('flaky test order (seeded)', () => {
  it('sets the global flag (Test A)', () => {
    globalFlag = true;
    expect(globalFlag).toBe(true);
  });

  it('reads the global flag set by Test A (flaky - order dependent)', () => {
    expect(globalFlag).toBe(true);
  });

  it('control: sets flag to null', () => {
    globalFlag = null;
    expect(globalFlag).toBe(null);
  });
});
