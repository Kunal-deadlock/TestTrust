// Network fixture uses a deterministic response to avoid depending on DNS.
import { afterEach, describe, it, expect, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('network fixture (mocked)', () => {
  it('fetches JSON from a mocked public endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = await fetch('https://example.com', { signal: AbortSignal.timeout(3000) });

    expect(response.ok).toBe(true);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com');
  });

  it('control: fetch is defined', () => {
    expect(typeof fetch).toBe('function');
  });
});
