// SEEDED FLAKY TEST - Category: date/time
// Asserts that the current second equals a fixed value. This fails almost
// every time except during one specific second per minute. Wall-clock
// dependence makes this flaky.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('flaky date/time (seeded)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('asserts current second equals 0 (flaky)', () => {
    const second = new Date().getSeconds();
    expect(second).toBe(0);
  });

  it('control: checks Date API works', () => {
    expect(typeof new Date().getSeconds).toBe('function');
  });
});
