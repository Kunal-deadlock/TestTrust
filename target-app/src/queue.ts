type Task = () => Promise<void>;

export class AsyncQueue {
  private running = false;
  private queue: Task[] = [];
  private settled = false;

  enqueue(task: Task): void {
    if (this.settled) throw new Error('Queue is settled');
    this.queue.push(task);
    this.process().catch((err) => {
      this.running = false;
      console.error('AsyncQueue task failed:', err);
    });
  }

  private async process(): Promise<void> {
    if (this.running || this.queue.length === 0) return;
    this.running = true;
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      if (task) await task();
    }
    this.running = false;
  }

  settle(): void {
    this.settled = true;
    this.queue = [];
  }
}
