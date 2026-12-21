// SEEDED FLAKY TEST - Category: unmocked network
// Calls fetch() against a real public endpoint without mocking. The test
// fails when offline, on slow networks, or when the endpoint is unreachable.
// Honest seeding: see README for the full list of seeded flakes.
import { describe, it, expect } from 'vitest';

describe('flaky unmocked network (seeded)', () => {
  it('fetches real JSON from example.com (flaky)', async () => {
    const response = await fetch('https://example.com', { signal: AbortSignal.timeout(3000) });
    expect(response.ok).toBe(true);
  });

  it('control: fetch is defined', () => {
    expect(typeof fetch).toBe('function');
  });
});
