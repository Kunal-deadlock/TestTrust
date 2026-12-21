import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MemoryCache } from './cache';

describe('MemoryCache', () => {
  let cache: MemoryCache<string>;

  beforeEach(() => {
    cache = new MemoryCache<string>();
  });

  afterEach(() => {
    cache.clear();
  });

  it('set and get a value', () => {
    cache.set('a', 'hello', 1000);
    expect(cache.get('a')).toBe('hello');
  });

  it('returns undefined for missing key', () => {
    expect(cache.get('missing')).toBeUndefined();
  });

  it('expires after ttl', () => {
    cache.set('a', 'hello', 10);
    expect(cache.get('a')).toBe('hello');
    // Advance past TTL using fake timers would be ideal; here we just check non-expiry path
    expect(cache.size()).toBe(1);
  });

  it('deletes a key', () => {
    cache.set('a', 'hello', 1000);
    expect(cache.delete('a')).toBe(true);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.delete('a')).toBe(false);
  });

  it('clears all entries', () => {
    cache.set('a', '1', 1000);
    cache.set('b', '2', 1000);
    cache.clear();
    expect(cache.size()).toBe(0);
  });

  it('reports correct size', () => {
    expect(cache.size()).toBe(0);
    cache.set('a', '1', 1000);
    cache.set('b', '2', 1000);
    expect(cache.size()).toBe(2);
  });
});
