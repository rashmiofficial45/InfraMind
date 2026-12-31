import { createHash } from 'node:crypto';
import type { RedisEmbeddingCache, RedisL2Stats } from './redis-cache.js';
import { validVector } from './rag.js';

const PREPROCESSING_VERSION = 'v1';
const ENTRY_OVERHEAD_BYTES = 128;

export interface EmbeddingCacheOptions {
  enabled?: boolean;
  maxEntries?: number;
  maxBytes?: number;
  ttlMs?: number;
  l2?: RedisEmbeddingCache;
}

export interface EmbeddingCacheKey {
  model: string;
  scope: string;
  input: string;
  truncate?: boolean;
}

export interface EmbeddingCacheStats {
  enabled: boolean;
  entries: number;
  maxEntries: number;
  bytes: number;
  maxBytes: number;
  ttlMs: number;
  hits: number;
  misses: number;
  coalesced: number;
  evictions: number;
  expirations: number;
  errors: number;
  l2?: RedisL2Stats;
}

interface CacheEntry {
  vector: Float32Array;
  bytes: number;
  expiresAt: number;
}

interface BatchFlight {
  controller: AbortController;
  refCount: number;
  settled: boolean;
}

interface InFlight {
  batch: BatchFlight;
  promise: Promise<Float32Array>;
}

export function normalizeEmbeddingInput(input: string): string {
  return input.trim().replace(/[ \t\r\n]+/g, ' ');
}

function digestKey({ model, scope, input, truncate = false }: EmbeddingCacheKey): string {
  // Hash key components so raw user queries are never retained in memory keys or logs.
  return createHash('sha256')
    .update(JSON.stringify([PREPROCESSING_VERSION, model, scope, truncate, normalizeEmbeddingInput(input)]))
    .digest('hex');
}

function entryBytes(vector: Float32Array): number {
  return vector.byteLength + ENTRY_OVERHEAD_BYTES;
}

function waitForShared(flight: InFlight, signal?: AbortSignal): Promise<Float32Array> {
  const { batch } = flight;
  if (!signal) {
    batch.refCount++;
    return flight.promise.finally(() => { batch.refCount--; });
  }
  if (signal.aborted) return Promise.reject(signal.reason);
  batch.refCount++;
  return new Promise<Float32Array>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      batch.refCount--;
      // Cancel the shared upstream batch only when every waiting consumer across all keys disconnects.
      if (batch.refCount === 0 && !batch.settled) {
        batch.controller.abort(signal.reason);
      }
      reject(signal.reason);
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      value => {
        cleanup();
        batch.refCount--;
        resolve(value);
      },
      error => {
        cleanup();
        batch.refCount--;
        reject(error);
      },
    );
  });
}

export class EmbeddingCache {
  readonly enabled: boolean;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly ttlMs: number;
  private readonly store = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlight>();
  private readonly l2?: RedisEmbeddingCache;
  private readonly localScopeEpochs = new Map<string, number>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private coalesced = 0;
  private evictions = 0;
  private expirations = 0;
  private errors = 0;

  constructor(options: EmbeddingCacheOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.maxEntries = options.maxEntries ?? 256;
    this.maxBytes = options.maxBytes ?? 4 * 1024 * 1024; // 4 MiB default budget
    this.ttlMs = options.ttlMs ?? 10 * 60 * 1000; // 10 min default TTL
    this.l2 = options.l2;
  }

  private scopedKey(scope: string): string {
    const epoch = this.localScopeEpochs.get(scope);
    return epoch ? `${scope}#e${epoch}` : scope;
  }

  async invalidateScope(scope: string): Promise<void> {
    this.localScopeEpochs.set(scope, (this.localScopeEpochs.get(scope) ?? 0) + 1);
    if (this.l2) await this.l2.bumpScopeEpoch(scope);
  }

  private isActive() {
    return this.enabled && this.maxEntries > 0 && this.maxBytes > 0 && this.ttlMs > 0;
  }

  private deleteKey(key: string, entry: CacheEntry) {
    this.store.delete(key);
    this.bytes = Math.max(0, this.bytes - entry.bytes);
  }

  private evictIfNeeded() {
    const now = Date.now();
    for (const [k, entry] of this.store) {
      if (entry.expiresAt <= now) {
        this.deleteKey(k, entry);
        this.expirations++;
      } else break;
    }
    while (this.store.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.store.entries().next();
      if (oldest.done) break;
      this.deleteKey(oldest.value[0], oldest.value[1]);
      this.evictions++;
    }
  }

  private read(key: string): Float32Array | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.deleteKey(key, entry);
      this.expirations++;
      return undefined;
    }
    // Refresh LRU order.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.vector;
  }

  private write(key: string, vector: number[]) {
    if (!this.isActive() || !validVector(vector)) return;
    const packed = Float32Array.from(vector);
    const bytes = entryBytes(packed);
    if (bytes > this.maxBytes) return;
    const existing = this.store.get(key);
    if (existing) this.deleteKey(key, existing);
    this.store.set(key, { vector: packed, bytes, expiresAt: Date.now() + this.ttlMs });
    this.bytes += bytes;
    this.evictIfNeeded();
  }

  async getOrLoadMany(
    inputs: string[],
    meta: { model: string; scope: string; truncate?: boolean; signal?: AbortSignal },
    loadBatch: (missing: string[], signal: AbortSignal) => Promise<number[][]>,
  ): Promise<{ vectors: number[][]; hits: number; misses: number; coalesced: number }> {
    if (!inputs.length) return { vectors: [], hits: 0, misses: 0, coalesced: 0 };
    if (!this.isActive()) {
      const signal = meta.signal ?? new AbortController().signal;
      const vectors = await loadBatch(inputs, signal);
      this.misses += inputs.length;
      return { vectors, hits: 0, misses: inputs.length, coalesced: 0 };
    }

    const localScope = this.scopedKey(meta.scope);
    const keys = inputs.map(input => digestKey({ model: meta.model, scope: localScope, input, truncate: meta.truncate }));
    const l2Hashes = this.l2
      ? inputs.map((input, i) => localScope === meta.scope
          ? keys[i]
          : digestKey({ model: meta.model, scope: meta.scope, input, truncate: meta.truncate }))
      : keys;
    const l2HashByKey = new Map<string, string>();
    for (let i = 0; i < keys.length; i++) l2HashByKey.set(keys[i], l2Hashes[i]);
    const results: (number[] | undefined)[] = new Array(inputs.length);
    const waiters: { index: number; promise: Promise<Float32Array> }[] = [];
    const missIndicesByKey = new Map<string, { input: string; indices: number[] }>();
    let hits = 0;
    let misses = 0;
    let coalesced = 0;

    for (let i = 0; i < inputs.length; i++) {
      const key = keys[i];
      const cached = this.read(key);
      if (cached) {
        hits++;
        this.hits++;
        results[i] = Array.from(cached);
        continue;
      }
      const existing = this.inFlight.get(key);
      if (existing) {
        coalesced++;
        this.coalesced++;
        waiters.push({ index: i, promise: waitForShared(existing, meta.signal) });
        continue;
      }
      const entry = missIndicesByKey.get(key);
      if (entry) {
        coalesced++;
        this.coalesced++;
        entry.indices.push(i);
      } else {
        misses++;
        this.misses++;
        missIndicesByKey.set(key, { input: inputs[i], indices: [i] });
      }
    }

    // L2 lookup + cross-process lease path runs ONLY when Redis L2 is configured and ready,
    // preserving the synchronous fast-path for local-only mode and Redis outages.
    let l2Epoch: number | undefined;
    const heldLeases: { dataKey: string; token: string }[] = [];
    const l2DataKeys = new Map<string, string>();
    const l2Active = Boolean(this.l2 && missIndicesByKey.size > 0);
    if (l2Active && this.l2) {
      l2Epoch = await this.l2.getScopeEpoch(meta.scope);
      const pendingEntries = [...missIndicesByKey.entries()];
      await Promise.all(pendingEntries.map(async ([key, { indices }]) => {
        // Another in-process request may have entered inFlight while awaiting epoch.
        const existing = this.inFlight.get(key);
        if (existing) {
          missIndicesByKey.delete(key);
          misses--;
          this.misses--;
          coalesced++;
          this.coalesced++;
          for (const index of indices) {
            waiters.push({ index, promise: waitForShared(existing, meta.signal) });
          }
          return;
        }
        const l2Hash = l2HashByKey.get(key) ?? key;
        const hit = await this.l2!.get(meta.model, meta.scope, l2Hash, undefined, l2Epoch);
        if (hit) {
          const arr = Array.from(hit.vector);
          this.write(key, arr);
          missIndicesByKey.delete(key);
          misses--;
          this.misses--;
          hits++;
          this.hits++;
          for (const index of indices) results[index] = arr;
          return;
        }
        const dataKey = this.l2!.dataKey(meta.model, meta.scope, l2Epoch ?? 0, l2Hash);
        l2DataKeys.set(key, dataKey);
      }));

      // Cross-process stampede protection: try to acquire a bounded Redis lease per missing key.
      // Callers that miss the lease wait briefly for the peer to fill L2, falling back to gateway on timeout.
      if (missIndicesByKey.size > 0 && this.l2.enableLease) {
        const afterL2 = [...missIndicesByKey.entries()];
        await Promise.all(afterL2.map(async ([key, { indices }]) => {
          const existing = this.inFlight.get(key);
          if (existing) {
            missIndicesByKey.delete(key);
            misses--;
            this.misses--;
            coalesced++;
            this.coalesced++;
            for (const index of indices) {
              waiters.push({ index, promise: waitForShared(existing, meta.signal) });
            }
            return;
          }
          const dataKey = l2DataKeys.get(key);
          if (!dataKey) return;
          const token = await this.l2!.tryAcquireLease(dataKey);
          if (token) {
            heldLeases.push({ dataKey, token });
            return;
          }
          // Only wait if Redis actually answered (ready). On Redis outage, fall through directly.
          const peerVec = await this.l2!.waitForPeerFill(dataKey, meta.signal);
          if (peerVec) {
            const arr = Array.from(peerVec);
            this.write(key, arr);
            missIndicesByKey.delete(key);
            misses--;
            this.misses--;
            hits++;
            this.hits++;
            coalesced++;
            this.coalesced++;
            for (const index of indices) results[index] = arr;
          }
        }));
      }
    }

    if (missIndicesByKey.size > 0) {
      const entries = [...missIndicesByKey.entries()];
      const batchInputs = entries.map(([, v]) => v.input);
      const batch: BatchFlight = { controller: new AbortController(), refCount: 0, settled: false };
      const batchPromise = loadBatch(batchInputs, batch.controller.signal);
      const leaseByKey = new Map(heldLeases.map(l => [l.dataKey, l.token]));
      batchPromise.then(
        () => { batch.settled = true; },
        () => { batch.settled = true; },
      );

      // Publish per-key singleflight promises so concurrent requests coalesce immediately.
      for (let b = 0; b < entries.length; b++) {
        const [key, { indices }] = entries[b];
        const dataKey = l2DataKeys.get(key);
        const leaseToken = dataKey ? leaseByKey.get(dataKey) : undefined;
        const perKeyPromise = batchPromise.then(async vectors => {
          const vector = vectors[b];
          if (!validVector(vector)) throw new Error('Invalid embedding vector returned.');
          this.write(key, vector);
          // Populate L2 BEFORE releasing the lease so waiting peers immediately read the fill.
          if (this.l2) {
            const l2Hash = l2HashByKey.get(key) ?? key;
            await this.l2.set(meta.model, meta.scope, l2Hash, vector, l2Epoch).catch(() => undefined);
          }
          return Float32Array.from(vector);
        });
        const flight: InFlight = { batch, promise: perKeyPromise };
        this.inFlight.set(key, flight);
        perKeyPromise.then(
          undefined,
          () => { this.errors++; },
        ).finally(() => {
          if (this.inFlight.get(key) === flight) this.inFlight.delete(key);
          if (this.l2 && dataKey && leaseToken) {
            void this.l2.releaseLease(dataKey, leaseToken).catch(() => undefined);
          }
        });
        // Prevent unhandled rejection when caller aborts before batch settles.
        perKeyPromise.catch(() => undefined);
        for (const index of indices) {
          waiters.push({ index, promise: waitForShared(flight, meta.signal) });
        }
      }
    } else if (this.l2 && heldLeases.length) {
      // Release any leases acquired for keys that resolved via another in-process flight.
      for (const lease of heldLeases) {
        void this.l2.releaseLease(lease.dataKey, lease.token).catch(() => undefined);
      }
    }

    const resolved = await Promise.all(waiters.map(async ({ index, promise }) => ({ index, vector: await promise })));
    for (const { index, vector } of resolved) {
      results[index] = Array.from(vector);
    }
    return { vectors: results as number[][], hits, misses, coalesced };
  }

  getStats(): EmbeddingCacheStats {
    return {
      enabled: this.isActive(),
      entries: this.store.size,
      maxEntries: this.maxEntries,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
      evictions: this.evictions,
      expirations: this.expirations,
      errors: this.errors,
      ...(this.l2 ? { l2: this.l2.getStats() } : {}),
    };
  }

  clear() {
    this.store.clear();
    this.bytes = 0;
  }
}
