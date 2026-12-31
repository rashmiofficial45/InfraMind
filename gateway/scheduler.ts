export type Priority = 'interactive' | 'background';

export class GatewayRejectError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterSeconds = 5,
  ) {
    super(message);
  }
}

interface Waiter {
  priority: Priority;
  enqueuedAt: number;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
  admit: (queueWaitMs: number) => void;
  reject: (err: unknown) => void;
}

export interface Lease {
  queueWaitMs: number;
  // Marks that the downstream client cancelled while upstream may still be active.
  // The slot remains held until release() is called after upstream finishes or times out.
  release: () => void;
}

export class AdmissionScheduler {
  private active = 0;
  private backgroundSkipped = 0;
  private readonly interactiveQueue: Waiter[] = [];
  private readonly backgroundQueue: Waiter[] = [];
  private draining = false;
  private readonly idleResolvers: (() => void)[] = [];

  constructor(
    private readonly options: {
      maxConcurrency: number;
      interactiveQueueLimit: number;
      backgroundQueueLimit: number;
      fairnessSkips: number;
      queueTimeoutMs: number;
    },
    private readonly now: () => number = () => performance.now(),
  ) {}

  get activeCount() { return this.active; }
  get isDraining() { return this.draining; }
  get queueDepth() {
    return {
      interactive: this.interactiveQueue.length,
      background: this.backgroundQueue.length,
    };
  }

  beginDrain() {
    this.draining = true;
    const err = new GatewayRejectError(503, 'GATEWAY_DRAINING', 'Inference gateway is shutting down.', 5);
    for (const q of [this.interactiveQueue, this.backgroundQueue]) {
      while (q.length) {
        const w = q.shift()!;
        this.cleanupWaiter(w);
        w.reject(err);
      }
    }
    this.notifyIdleIfEmpty();
  }

  waitForIdle(timeoutMs: number): Promise<boolean> {
    if (this.active === 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const done = (idle: boolean) => {
        clearTimeout(timer);
        resolve(idle);
      };
      const timer = setTimeout(() => {
        const idx = this.idleResolvers.indexOf(onIdle);
        if (idx !== -1) this.idleResolvers.splice(idx, 1);
        done(false);
      }, timeoutMs);
      const onIdle = () => done(true);
      this.idleResolvers.push(onIdle);
    });
  }

  private notifyIdleIfEmpty() {
    if (this.active > 0) return;
    while (this.idleResolvers.length) {
      this.idleResolvers.shift()!();
    }
  }

  private cleanupWaiter(w: Waiter) {
    clearTimeout(w.timer);
    if (w.signal && w.onAbort) {
      w.signal.removeEventListener('abort', w.onAbort);
    }
  }

  private nextWaiter(): Waiter | undefined {
    const hasInteractive = this.interactiveQueue.length > 0;
    const hasBackground = this.backgroundQueue.length > 0;
    if (!hasInteractive && !hasBackground) return undefined;
    if (!hasInteractive) {
      this.backgroundSkipped = 0;
      return this.backgroundQueue.shift();
    }
    if (!hasBackground) {
      return this.interactiveQueue.shift();
    }
    // Anti-starvation: after N consecutive interactive admissions while background waits,
    // admit exactly one background job.
    if (this.backgroundSkipped >= this.options.fairnessSkips) {
      this.backgroundSkipped = 0;
      return this.backgroundQueue.shift();
    }
    this.backgroundSkipped++;
    return this.interactiveQueue.shift();
  }

  private releaseSlot() {
    this.active = Math.max(0, this.active - 1);
    while (this.active < this.options.maxConcurrency && !this.draining) {
      const waiter = this.nextWaiter();
      if (!waiter) break;
      this.cleanupWaiter(waiter);
      if (waiter.signal?.aborted) {
        waiter.reject(new GatewayRejectError(499, 'CLIENT_CANCELLED', 'Client cancelled while queued.', 1));
        continue;
      }
      this.active++;
      waiter.admit(Math.max(0, this.now() - waiter.enqueuedAt));
    }
    if (this.interactiveQueue.length === 0 && this.backgroundQueue.length === 0) {
      this.backgroundSkipped = 0;
    }
    this.notifyIdleIfEmpty();
  }

  private makeLease(queueWaitMs: number): Lease {
    let released = false;
    return {
      queueWaitMs,
      release: () => {
        if (released) return;
        released = true;
        this.releaseSlot();
      },
    };
  }

  async acquire(priority: Priority, signal?: AbortSignal): Promise<Lease> {
    if (this.draining) {
      throw new GatewayRejectError(503, 'GATEWAY_DRAINING', 'Inference gateway is shutting down.', 5);
    }
    if (signal?.aborted) {
      throw new GatewayRejectError(499, 'CLIENT_CANCELLED', 'Client cancelled before queuing.', 1);
    }
    if (this.active < this.options.maxConcurrency) {
      this.active++;
      if (priority === 'background') this.backgroundSkipped = 0;
      return this.makeLease(0);
    }
    const queue = priority === 'interactive' ? this.interactiveQueue : this.backgroundQueue;
    const limit = priority === 'interactive' ? this.options.interactiveQueueLimit : this.options.backgroundQueueLimit;
    if (queue.length >= limit) {
      throw new GatewayRejectError(429, 'GATEWAY_QUEUE_FULL', `Inference ${priority} queue is full.`, 5);
    }
    const enqueuedAt = this.now();
    const queueWaitMs = await new Promise<number>((resolve, reject) => {
      const remove = () => {
        const idx = queue.indexOf(waiter);
        if (idx !== -1) queue.splice(idx, 1);
      };
      const onAbort = () => {
        remove();
        this.cleanupWaiter(waiter);
        reject(new GatewayRejectError(499, 'CLIENT_CANCELLED', 'Client cancelled while queued.', 1));
      };
      const timer = setTimeout(() => {
        remove();
        this.cleanupWaiter(waiter);
        reject(new GatewayRejectError(503, 'GATEWAY_QUEUE_TIMEOUT', 'Inference queue wait timed out.', 5));
      }, this.options.queueTimeoutMs);
      const waiter: Waiter = {
        priority,
        enqueuedAt,
        timer,
        signal,
        onAbort,
        admit: resolve,
        reject,
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
    return this.makeLease(queueWaitMs);
  }
}
