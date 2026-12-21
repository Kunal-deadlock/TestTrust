import { describe, it, expect } from 'vitest';
import { fetchJson } from './api';

describe('api.fetchJson (good - mocked)', () => {
  it('parses JSON response', async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }) as Response;
    try {
      const data = await fetchJson<{ ok: boolean }>({ url: 'https://example.com/data' });
      expect(data.ok).toBe(true);
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('throws on non-ok response', async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response('Not found', { status: 404 }) as Response;
    try {
      await expect(fetchJson({ url: 'https://example.com/missing' })).rejects.toThrow('HTTP 404');
    } finally {
      globalThis.fetch = orig;
    }
  });
});
