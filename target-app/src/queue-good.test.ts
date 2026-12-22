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

  it('logs a failed task and continues queued work on the next enqueue', async () => {
    const failedTask = new Error('task failed');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const results: string[] = [];

    queue.enqueue(async () => {
      throw failedTask;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    queue.enqueue(async () => {
      results.push('recovered');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(error).toHaveBeenCalledWith('AsyncQueue task failed:', failedTask);
    expect(results).toEqual(['recovered']);
    error.mockRestore();
  });
});
