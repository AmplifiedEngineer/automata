export class Semaphore {
  private active = 0;
  private waiters: Array<(release: () => void) => void> = [];
  private limit: number;

  constructor(limit: number) {
    this.limit = limit;
    if (!Number.isInteger(limit) || limit < 1)
      throw Error("Semaphore limit must be a positive integer");
  }

  get activeCount() {
    return this.active;
  }
  get waitingCount() {
    return this.waiters.length;
  }
  get capacity() {
    return this.limit;
  }

  private acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.releaseHandle());
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private releaseHandle() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next(this.releaseHandle());
      else this.active -= 1;
    };
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }
}
