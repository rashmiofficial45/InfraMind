import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { RedisClient, RedisLatencyStats } from './redis-client.js';
import { RedisError } from './redis-client.js';

const CACHE_SCHEMA_VERSION = 'v1';
const VECTOR_MAGIC = Buffer.from('IMV1', 'ascii');
const HEADER_BYTES = 8; // 4-byte magic + 4-byte uint32 LE dimension
const MAX_DIMENSION = 8192;
const INFO_REFRESH_MS = 10_000;

// Atomic ownership-checked lease release: stale owners can never delete another owner's lock.
const RELEASE_LEASE_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
`;

export interface RedisEmbeddingCacheOptions {
  ttlMs?: number;
  maxValueBytes?: number;
  leaseMs?: number;
  leaseWaitMs?: number;
  leasePollMs?: number;
  enableLease?: boolean;
}

export interface RedisL2Stats {
  enabled: boolean;
  ready: boolean;
  hits: number;
  misses: number;
  writes: number;
  errors: number;
  timeouts: number;
  corruptPayloads: number;
  epochBumps: number;
  distributedWaits: number;
  distributedHits: number;
  distributedTimeouts: number;
  hitRatio: number;
  latencyMs: RedisLatencyStats;
  redisMemoryUsedBytes: number | null;
  redisMaxMemoryBytes: number | null;
  redisEvictedKeys: number | null;
  redisKeyspaceHits: number | null;
  redisKeyspaceMisses: number | null;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

export function encodeEmbeddingPayload(vector: number[] | Float32Array): Buffer {
  const dim = vector.length;
  if (dim < 1 || dim > MAX_DIMENSION) throw new Error('Embedding dimension out of bounds.');
  const buf = Buffer.allocUnsafe(HEADER_BYTES + dim * 4);
  VECTOR_MAGIC.copy(buf, 0);
  buf.writeUInt32LE(dim, 4);
  for (let i = 0; i < dim; i++) {
    const v = vector[i];
    if (!Number.isFinite(v)) throw new Error('Embedding contains non-finite value.');
    buf.writeFloatLE(v, HEADER_BYTES + i * 4);
  }
  return buf;
}

export function decodeEmbeddingPayload(buf: Buffer, expectedDim?: number): Float32Array | null {
  if (!buf || buf.length < HEADER_BYTES + 4) return null;
  if (!buf.subarray(0, 4).equals(VECTOR_MAGIC)) return null;
  const dim = buf.readUInt32LE(4);
  if (dim < 1 || dim > MAX_DIMENSION) return null;
  if (expectedDim !== undefined && dim !== expectedDim) return null;
  if (buf.length !== HEADER_BYTES + dim * 4) return null;
  const vec = new Float32Array(dim);
  let nonZero = false;
  for (let i = 0; i < dim; i++) {
    const v = buf.readFloatLE(HEADER_BYTES + i * 4);
    if (!Number.isFinite(v)) return null;
    if (v !== 0) nonZero = true;
    vec[i] = v;
  }
  return nonZero ? vec : null;
}

function parseInfoNumber(info: string, key: string): number | null {
  const match = new RegExp(`^${key}:(\\d+)\\r?$`, 'm').exec(info);
  return match ? Number(match[1]) : null;
}

export class RedisEmbeddingCache {
  readonly ttlMs: number;
  readonly maxValueBytes: number;
  readonly leaseMs: number;
  readonly leaseWaitMs: number;
  readonly leasePollMs: number;
  readonly enableLease: boolean;

  private hits = 0;
  private misses = 0;
  private writes = 0;
  private errors = 0;
  private timeouts = 0;
  private corruptPayloads = 0;
  private epochBumps = 0;
  private distributedWaits = 0;
  private distributedHits = 0;
  private distributedTimeouts = 0;

  private lastInfoAt = 0;
  private redisMemoryUsedBytes: number | null = null;
  private redisMaxMemoryBytes: number | null = null;
  private redisEvictedKeys: number | null = null;
  private redisKeyspaceHits: number | null = null;
  private redisKeyspaceMisses: number | null = null;

  constructor(private readonly client: RedisClient, options: RedisEmbeddingCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000; // 24 h default L2 TTL
    this.maxValueBytes = options.maxValueBytes ?? 64 * 1024;
    this.leaseMs = options.leaseMs ?? 15_000;
    this.leaseWaitMs = options.leaseWaitMs ?? 1_500;
    this.leasePollMs = options.leasePollMs ?? 50;
    this.enableLease = options.enableLease ?? true;
  }

  private recordError(err: unknown) {
    if (err instanceof RedisError && err.code === 'REDIS_TIMEOUT') this.timeouts++;
    else this.errors++;
  }

  private epochKey(scope: string): string {
    return `im:${CACHE_SCHEMA_VERSION}:emb:epoch:${shortHash(scope)}`;
  }

  dataKey(model: string, scope: string, epoch: number, inputHash: string): string {
    return `im:${CACHE_SCHEMA_VERSION}:emb:${shortHash(model)}:${shortHash(scope)}:e${epoch}:${inputHash.slice(0, 32)}`;
  }

  private lockKey(dataKey: string): string {
    return `im:${CACHE_SCHEMA_VERSION}:emb:lock:${shortHash(dataKey)}`;
  }

  async getScopeEpoch(scope: string): Promise<number> {
    if (!this.client.isReady()) return 0;
    try {
      const raw = await this.client.getString(this.epochKey(scope));
      const parsed = raw ? Number(raw) : 0;
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    } catch (err) {
      this.recordError(err);
      return 0;
    }
  }

  // O(1) tenant/space cache invalidation without SCAN or KEYS.
  async bumpScopeEpoch(scope: string): Promise<number | null> {
    if (!this.client.isReady()) return null;
    try {
      const next = await this.client.incr(this.epochKey(scope));
      this.epochBumps++;
      return next;
    } catch (err) {
      this.recordError(err);
      return null;
    }
  }

  async get(model: string, scope: string, inputHash: string, expectedDim?: number, epoch?: number): Promise<{ vector: Float32Array; key: string } | null> {
    if (!this.client.isReady()) return null;
    try {
      const activeEpoch = epoch ?? await this.getScopeEpoch(scope);
      const key = this.dataKey(model, scope, activeEpoch, inputHash);
      const buf = await this.client.getBuffer(key);
      if (!buf) {
        this.misses++;
        return null;
      }
      const vec = decodeEmbeddingPayload(buf, expectedDim);
      if (!vec) {
        this.corruptPayloads++;
        this.misses++;
        return null;
      }
      this.hits++;
      return { vector: vec, key };
    } catch (err) {
      this.recordError(err);
      this.misses++;
      return null;
    }
  }

  async set(model: string, scope: string, inputHash: string, vector: number[] | Float32Array, epoch?: number): Promise<boolean> {
    if (!this.client.isReady() || this.ttlMs <= 0) return false;
    try {
      const payload = encodeEmbeddingPayload(vector);
      if (payload.length > this.maxValueBytes) return false;
      const activeEpoch = epoch ?? await this.getScopeEpoch(scope);
      const key = this.dataKey(model, scope, activeEpoch, inputHash);
      const ok = await this.client.setBuffer(key, payload, this.ttlMs);
      if (ok) this.writes++;
      return ok;
    } catch (err) {
      this.recordError(err);
      return false;
    }
  }

  async tryAcquireLease(dataKey: string): Promise<string | null> {
    if (!this.enableLease || !this.client.isReady()) return null;
    const token = randomBytes(16).toString('hex');
    try {
      const acquired = await this.client.setString(this.lockKey(dataKey), token, this.leaseMs, true);
      return acquired ? token : null;
    } catch (err) {
      this.recordError(err);
      return null;
    }
  }

  async releaseLease(dataKey: string, token: string): Promise<boolean> {
    if (!token || !this.client.isReady()) return false;
    try {
      const deleted = await this.client.eval(RELEASE_LEASE_LUA, [this.lockKey(dataKey)], [token]);
      return deleted === 1;
    } catch (err) {
      this.recordError(err);
      return false;
    }
  }

  // Wait briefly for another process holding the lease to populate L2.
  // Bounded by leaseWaitMs and AbortSignal; never blocks indefinitely or claims exactly-once.
  async waitForPeerFill(dataKey: string, signal?: AbortSignal, expectedDim?: number): Promise<Float32Array | null> {
    if (!this.enableLease || !this.client.isReady() || this.leaseWaitMs <= 0) return null;
    this.distributedWaits++;
    const deadline = Date.now() + this.leaseWaitMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason;
      const remaining = Math.max(1, Math.min(this.leasePollMs, deadline - Date.now()));
      try {
        await delay(remaining, undefined, { signal });
      } catch {
        throw signal?.reason ?? new Error('Aborted while waiting for Redis embedding fill.');
      }
      if (!this.client.isReady()) break;
      try {
        const buf = await this.client.getBuffer(dataKey);
        if (buf) {
          const vec = decodeEmbeddingPayload(buf, expectedDim);
          if (vec) {
            this.distributedHits++;
            this.hits++;
            return vec;
          }
          this.corruptPayloads++;
          return null;
        }
      } catch (err) {
        this.recordError(err);
        return null;
      }
    }
    this.distributedTimeouts++;
    return null;
  }

  async refreshRedisInfo(force = false): Promise<void> {
    if (!this.client.isReady()) return;
    const now = Date.now();
    if (!force && now - this.lastInfoAt < INFO_REFRESH_MS) return;
    this.lastInfoAt = now;
    try {
      const [mem, stats] = await Promise.all([
        this.client.info('memory'),
        this.client.info('stats'),
      ]);
      this.redisMemoryUsedBytes = parseInfoNumber(mem, 'used_memory');
      this.redisMaxMemoryBytes = parseInfoNumber(mem, 'maxmemory');
      this.redisEvictedKeys = parseInfoNumber(stats, 'evicted_keys');
      this.redisKeyspaceHits = parseInfoNumber(stats, 'keyspace_hits');
      this.redisKeyspaceMisses = parseInfoNumber(stats, 'keyspace_misses');
    } catch {
      // Keep previous cached values on transient errors.
    }
  }

  getStats(): RedisL2Stats {
    const clientStats = this.client.getStats();
    const totalLookups = this.hits + this.misses;
    return {
      enabled: clientStats.enabled,
      ready: clientStats.ready,
      hits: this.hits,
      misses: this.misses,
      writes: this.writes,
      errors: this.errors,
      timeouts: this.timeouts,
      corruptPayloads: this.corruptPayloads,
      epochBumps: this.epochBumps,
      distributedWaits: this.distributedWaits,
      distributedHits: this.distributedHits,
      distributedTimeouts: this.distributedTimeouts,
      hitRatio: totalLookups ? Math.round((this.hits / totalLookups) * 10_000) / 10_000 : 0,
      latencyMs: clientStats.latencyMs,
      redisMemoryUsedBytes: this.redisMemoryUsedBytes,
      redisMaxMemoryBytes: this.redisMaxMemoryBytes,
      redisEvictedKeys: this.redisEvictedKeys,
      redisKeyspaceHits: this.redisKeyspaceHits,
      redisKeyspaceMisses: this.redisKeyspaceMisses,
    };
  }
}