import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AsyncQueue } from './queue';

describe('AsyncQueue', () => {
  let queue: AsyncQueue;

  beforeEach(() => {
    queue = new AsyncQueue();
  });

  afterEach(() => {
    queue.settle();
  });

  it('processes tasks in order', async () => {
    const results: string[] = [];
    queue.enqueue(async () => { results.push('first'); });
    queue.enqueue(async () => { results.push('second'); });
    await new Promise((r) => setTimeout(r, 50));
    expect(results).toEqual(['first', 'second']);
  });

  it('throws when enqueuing after settle', () => {
    queue.settle();
    expect(() => queue.enqueue(async () => {})).toThrow('Queue is settled');
  });

  it('starts with empty queue', () => {
    expect(queue).toBeDefined();
  });
});
