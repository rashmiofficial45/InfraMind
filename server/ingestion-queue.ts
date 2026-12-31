import { once } from 'node:events';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { Config } from './config.js';
import { buildIngestionJobId, type IngestionJobPayload } from './ingestion-cas.js';

export interface QueueRedisHealth {
  enabled: boolean;
  ready: boolean;
  status: string;
  usedMemoryBytes: number | null;
  maxMemoryBytes: number | null;
  maxMemoryPolicy: string | null;
  aofEnabled: boolean | null;
  aofLastWriteStatus: string | null;
  aofLastRewriteStatus: string | null;
  aofCurrentSizeBytes: number | null;
}

export interface QueueDepthCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

export function createQueueRedisConnection(config: Config, purpose: 'producer' | 'worker'): Redis {
  if (!config.redisQueueUrl) throw new Error('REDIS_QUEUE_URL is required when QUEUE_ENABLED=1.');
  const url = new URL(config.redisQueueUrl);
  const password = config.redisQueuePassword || (url.password ? decodeURIComponent(url.password) : undefined);
  const username = config.redisQueueUsername || (url.username ? decodeURIComponent(url.username) : undefined);
  const db = url.pathname.replace(/^\/+/, '');
  return new Redis({
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    username: username || undefined,
    password: password || undefined,
    db: db ? Number(db) : 0,
    ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}),
    // BullMQ workers require maxRetriesPerRequest: null for blocking commands.
    // Producers fail fast so API uploads can fall back to the MongoDB outbox immediately.
    maxRetriesPerRequest: purpose === 'worker' ? null : 1,
    enableOfflineQueue: purpose === 'worker',
    connectTimeout: 3000,
    commandTimeout: purpose === 'worker' ? undefined : 2000,
    retryStrategy: (times: number) => Math.min(10_000, 200 * 2 ** Math.min(times, 6)),
    lazyConnect: true,
    connectionName: `inframind-queue-${purpose}`,
  });
}

function parseInfo(text: string, key: string): string | null {
  const m = new RegExp(`^${key}:([^\\r\\n]+)$`, 'm').exec(text);
  return m ? m[1].trim() : null;
}

export class IngestionQueueProducer {
  readonly queueName: string;
  readonly maxAttempts: number;
  readonly backoffMs: number;
  private readonly connection: Redis;
  private readonly queue: Queue<IngestionJobPayload, unknown, string>;
  private duplicatesPrevented = 0;
  private enqueueErrors = 0;
  private enqueued = 0;
  private closed = false;

  constructor(private readonly config: Config, existingConnection?: Redis) {
    this.queueName = config.queueName;
    this.maxAttempts = config.queueMaxAttempts;
    this.backoffMs = config.queueBackoffMs;
    this.connection = existingConnection ?? createQueueRedisConnection(config, 'producer');
    this.connection.on('error', () => { /* handled via health/enqueue fallback */ });
    this.queue = new Queue<IngestionJobPayload, unknown, string>(this.queueName, {
      connection: this.connection,
      prefix: 'im:bull',
      defaultJobOptions: {
        attempts: this.maxAttempts,
        // The worker computes the delay so it can honor Retry-After from the gateway.
        backoff: { type: 'custom' },
        removeOnComplete: { count: 100, age: 86_400 },
        removeOnFail: { count: 200, age: 7 * 86_400 },
      },
    });
    // Without a listener BullMQ prints a stack trace for every failed reconnect.
    this.queue.on('error', () => undefined);
  }

  async connect(): Promise<boolean> {
    try {
      if (this.connection.status === 'wait') await this.connection.connect();
      // BullMQ may already have opened this connection. Wait briefly for that attempt to finish
      // instead of reporting a healthy queue as unavailable.
      else if (this.connection.status === 'connecting' || this.connection.status === 'connect') {
        await once(this.connection, 'ready', { signal: AbortSignal.timeout(1000) });
      }
      return this.connection.status === 'ready';
    } catch {
      return false;
    }
  }

  isReady(): boolean {
    return !this.closed && this.connection.status === 'ready';
  }

  /**
   * Enqueue a durable ingestion job carrying ONLY IDs/metadata (ZERO PDF bytes or raw text).
   * Uses a deterministic jobId scoped to document + generation + mode so duplicate enqueue calls
   * or lost acknowledgments never create duplicate queued jobs.
   */
  async enqueue(payload: IngestionJobPayload): Promise<{ jobId: string; duplicate: boolean }> {
    const jobId = buildIngestionJobId(payload.documentId, payload.generation, payload.mode);
    if (!this.isReady()) {
      const ok = await this.connect();
      if (!ok) {
        this.enqueueErrors++;
        throw new Error('Queue Redis is temporarily unavailable.');
      }
    }
    try {
      const existing = await this.queue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (state !== 'failed' && state !== 'completed') {
          this.duplicatesPrevented++;
          return { jobId, duplicate: true };
        }
        // Explicitly remove terminal job before re-adding ONLY if caller bumped generation? No,
        // callers bump generation on retry; if same jobId already completed/failed, treat as duplicate.
        this.duplicatesPrevented++;
        return { jobId, duplicate: true };
      }
      await this.queue.add(payload.mode, payload, {
        jobId,
        attempts: this.maxAttempts,
        // The worker computes the delay so it can honor Retry-After from the gateway.
        backoff: { type: 'custom' },
      });
      this.enqueued++;
      return { jobId, duplicate: false };
    } catch (err) {
      this.enqueueErrors++;
      throw err;
    }
  }

  async getJobState(jobId: string): Promise<{ exists: boolean; unknown?: boolean; state?: string; attemptsMade?: number; failedReason?: string }> {
    // An unreachable queue says nothing about the job. Callers must not treat it as lost.
    if (!this.isReady()) return { exists: false, unknown: true };
    try {
      const job = await this.queue.getJob(jobId);
      if (!job) return { exists: false };
      const state = await job.getState();
      return {
        exists: true,
        state,
        attemptsMade: job.attemptsMade,
        failedReason: job.failedReason ? String(job.failedReason).slice(0, 160) : undefined,
      };
    } catch {
      return { exists: false, unknown: true };
    }
  }

  async removeJob(jobId: string): Promise<boolean> {
    if (!this.isReady()) return false;
    try {
      const job = await this.queue.getJob(jobId);
      if (!job) return false;
      const state = await job.getState();
      if (state === 'active') return false; // Active worker observes CAS cancellation.
      await job.remove();
      return true;
    } catch {
      return false;
    }
  }

  async getCounts(): Promise<QueueDepthCounts | null> {
    if (!this.isReady()) return null;
    try {
      const c = await this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
      return {
        waiting: c.waiting ?? 0,
        active: c.active ?? 0,
        delayed: c.delayed ?? 0,
        failed: c.failed ?? 0,
        completed: c.completed ?? 0,
      };
    } catch {
      return null;
    }
  }

  async getRedisHealth(): Promise<QueueRedisHealth> {
    const base: QueueRedisHealth = {
      enabled: this.config.queueEnabled,
      ready: this.isReady(),
      status: this.connection.status,
      usedMemoryBytes: null,
      maxMemoryBytes: null,
      maxMemoryPolicy: null,
      aofEnabled: null,
      aofLastWriteStatus: null,
      aofLastRewriteStatus: null,
      aofCurrentSizeBytes: null,
    };
    if (!this.isReady()) return base;
    try {
      const [mem, pers] = await Promise.all([
        this.connection.info('memory'),
        this.connection.info('persistence'),
      ]);
      const num = (t: string, k: string) => {
        const v = parseInfo(t, k);
        return v !== null && /^\d+$/.test(v) ? Number(v) : null;
      };
      return {
        ...base,
        usedMemoryBytes: num(mem, 'used_memory'),
        maxMemoryBytes: num(mem, 'maxmemory'),
        maxMemoryPolicy: parseInfo(mem, 'maxmemory_policy'),
        aofEnabled: parseInfo(pers, 'aof_enabled') === '1',
        aofLastWriteStatus: parseInfo(pers, 'aof_last_write_status'),
        aofLastRewriteStatus: parseInfo(pers, 'aof_last_bgrewrite_status'),
        aofCurrentSizeBytes: num(pers, 'aof_current_size'),
      };
    } catch {
      return base;
    }
  }

  getStats() {
    return {
      enabled: this.config.queueEnabled,
      ready: this.isReady(),
      enqueued: this.enqueued,
      duplicatesPrevented: this.duplicatesPrevented,
      enqueueErrors: this.enqueueErrors,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.queue.close().catch(() => undefined);
    await this.connection.quit().catch(() => this.connection.disconnect());
  }
}
