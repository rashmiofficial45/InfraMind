import assert from 'node:assert/strict';
import test from 'node:test';
import { EmbeddingCache } from './embedding-cache.js';

const vec = (a: number, b = 1) => [a, b, 0, 0];

test('caches normalized inputs, isolates scopes/models, and never stores raw queries in keys', async () => {
  const cache = new EmbeddingCache({ maxEntries: 10, maxBytes: 1024 * 1024, ttlMs: 60_000 });
  let calls = 0;
  const load = async (missing: string[]) => {
    calls += missing.length;
    return missing.map((_, i) => vec(i + 1));
  };
  const r1 = await cache.getOrLoadMany(['  Harbor   east\ntimeout  '], { model: 'm1', scope: 'space:a' }, load);
  const r2 = await cache.getOrLoadMany(['Harbor east timeout'], { model: 'm1', scope: 'space:a' }, load);
  const r3 = await cache.getOrLoadMany(['Harbor east timeout'], { model: 'm1', scope: 'space:b' }, load);
  const r4 = await cache.getOrLoadMany(['Harbor east timeout'], { model: 'm2', scope: 'space:a' }, load);
  assert.equal(r1.misses, 1);
  assert.equal(r2.hits, 1);
  assert.equal(r3.misses, 1);
  assert.equal(r4.misses, 1);
  assert.equal(calls, 3);
  assert.deepEqual(r2.vectors, r1.vectors);
  // Case sensitivity preserved so acronyms stay distinct.
  await cache.getOrLoadMany(['harbor east timeout'], { model: 'm1', scope: 'space:a' }, load);
  assert.equal(calls, 4);
  const stats = cache.getStats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 4);
  assert.equal(stats.entries, 4);
  assert.ok(stats.bytes > 0);
});

test('coalesces identical concurrent in-flight requests and keeps shared work alive if one consumer cancels', async () => {
  const cache = new EmbeddingCache({ maxEntries: 10, maxBytes: 1024 * 1024, ttlMs: 60_000 });
  let upstreamCalls = 0;
  let upstreamAborted = false;
  let resolveBatch!: (value: number[][]) => void;
  const load = (missing: string[], signal: AbortSignal) => {
    upstreamCalls++;
    signal.addEventListener('abort', () => { upstreamAborted = true; }, { once: true });
    return new Promise<number[][]>(resolve => {
      resolveBatch = values => resolve(values.slice(0, missing.length));
    });
  };

  const c1 = new AbortController();
  const p1 = cache.getOrLoadMany(['shared query', 'extra part'], { model: 'm1', scope: 'space:a', signal: c1.signal }, load);
  const p2 = cache.getOrLoadMany(['shared query'], { model: 'm1', scope: 'space:a' }, load);

  assert.equal(upstreamCalls, 1);
  // Consumer 1 asked for [shared, extra]; aborting consumer 1 must NOT abort consumer 2's shared query.
  c1.abort(new Error('client-left'));
  await assert.rejects(p1, /client-left/);
  assert.equal(upstreamAborted, false);

  resolveBatch([vec(9), vec(10)]);
  const res2 = await p2;
  assert.deepEqual(res2.vectors, [vec(9)]);
  assert.equal(res2.coalesced, 1);
});

test('aborts upstream only when all consumers disconnect and cleans up failed entries', async () => {
  const cache = new EmbeddingCache({ maxEntries: 10, maxBytes: 1024 * 1024, ttlMs: 60_000 });
  let aborted = false;
  const c1 = new AbortController();
  const c2 = new AbortController();
  const pending1 = cache.getOrLoadMany(
    ['q'],
    { model: 'm1', scope: 's', signal: c1.signal },
    (_m, signal) => new Promise((_res, rej) => {
      signal.addEventListener('abort', () => { aborted = true; rej(signal.reason); }, { once: true });
    }),
  );
  const pending2 = cache.getOrLoadMany(['q'], { model: 'm1', scope: 's', signal: c2.signal }, async () => [vec(1)]);
  c1.abort(new Error('first'));
  await assert.rejects(pending1, /first/);
  assert.equal(aborted, false);
  c2.abort(new Error('second'));
  await assert.rejects(pending2, /second/);
  assert.equal(aborted, true);

  // Subsequent request must retry cleanly (never cached failure).
  const retried = await cache.getOrLoadMany(['q'], { model: 'm1', scope: 's' }, async () => [vec(42)]);
  assert.deepEqual(retried.vectors, [vec(42)]);
  assert.equal(cache.getStats().entries, 1);

  // Invalid vectors are never cached.
  await assert.rejects(
    cache.getOrLoadMany(['bad'], { model: 'm1', scope: 's' }, async () => [[0, 0, 0, 0]]),
    /Invalid embedding/,
  );
  assert.equal(cache.getStats().entries, 1);
});

test('evicts LRU entries by maxEntries, maxBytes, and TTL, and honors enabled: false', async () => {
  const byEntries = new EmbeddingCache({ maxEntries: 2, maxBytes: 1024 * 1024, ttlMs: 60_000 });
  const loader = async (m: string[]) => m.map((_, i) => vec(i + 1));
  await byEntries.getOrLoadMany(['a'], { model: 'm', scope: 's' }, loader);
  await byEntries.getOrLoadMany(['b'], { model: 'm', scope: 's' }, loader);
  await byEntries.getOrLoadMany(['a'], { model: 'm', scope: 's' }, loader); // refresh a
  await byEntries.getOrLoadMany(['c'], { model: 'm', scope: 's' }, loader); // evicts b
  const hitA = await byEntries.getOrLoadMany(['a'], { model: 'm', scope: 's' }, loader);
  const missB = await byEntries.getOrLoadMany(['b'], { model: 'm', scope: 's' }, loader);
  assert.equal(hitA.hits, 1);
  assert.equal(missB.misses, 1);
  assert.ok(byEntries.getStats().evictions >= 1);

  // Byte cap: 4 floats * 4 B + 128 B overhead = 144 B/entry -> maxBytes 300 fits 2 entries.
  const byBytes = new EmbeddingCache({ maxEntries: 100, maxBytes: 300, ttlMs: 60_000 });
  await byBytes.getOrLoadMany(['x', 'y', 'z'], { model: 'm', scope: 's' }, loader);
  assert.equal(byBytes.getStats().entries, 2);

  // TTL expiry.
  const shortTtl = new EmbeddingCache({ maxEntries: 10, maxBytes: 1024, ttlMs: 20 });
  await shortTtl.getOrLoadMany(['temp'], { model: 'm', scope: 's' }, loader);
  await new Promise(r => setTimeout(r, 35));
  const after = await shortTtl.getOrLoadMany(['temp'], { model: 'm', scope: 's' }, loader);
  assert.equal(after.misses, 1);
  assert.ok(shortTtl.getStats().expirations >= 1);

  // Feature flag off.
  const disabled = new EmbeddingCache({ enabled: false });
  const d1 = await disabled.getOrLoadMany(['q'], { model: 'm', scope: 's' }, loader);
  const d2 = await disabled.getOrLoadMany(['q'], { model: 'm', scope: 's' }, loader);
  assert.equal(d1.hits, 0);
  assert.equal(d2.hits, 0);
  assert.equal(disabled.getStats().enabled, false);
});
