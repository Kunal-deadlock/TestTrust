import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isWeekend, daysUntilYearEnd, formatTimestamp, nowIso } from './timer';

describe('timer.isWeekend', () => {
  it('returns true for Saturday', () => {
    const sat = new Date('2026-12-19T10:00:00Z');
    expect(isWeekend(sat)).toBe(true);
  });

  it('returns true for Sunday', () => {
    const sun = new Date('2026-12-20T10:00:00Z');
    expect(isWeekend(sun)).toBe(true);
  });

  it('returns false for weekday', () => {
    const mon = new Date('2026-12-21T10:00:00Z');
    expect(isWeekend(mon)).toBe(false);
  });
});

describe('timer.daysUntilYearEnd', () => {
  it('returns positive days early in year', () => {
    const d = new Date('2026-01-15T00:00:00Z');
    expect(daysUntilYearEnd(d)).toBeGreaterThan(300);
  });

  it('returns a non-negative number near year end', () => {
    const d = new Date('2026-12-31T23:59:59Z');
    const result = daysUntilYearEnd(d);
    expect(Number.isInteger(result)).toBe(true);
    expect(result).toBeGreaterThanOrEqual(0);
  });
});

describe('timer.formatTimestamp', () => {
  it('returns a string', () => {
    expect(typeof formatTimestamp()).toBe('string');
  });
});

describe('timer.nowIso', () => {
  it('returns an ISO string', () => {
    expect(nowIso()).toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe('timer with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('isWeekend uses injected date', () => {
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
    expect(isWeekend()).toBe(true);
  });
});
