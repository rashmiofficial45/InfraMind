import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { EmbeddingCache } from './embedding-cache.js';
import { DistributedRateLimiter } from './rate-limit.js';
import { decodeEmbeddingPayload, encodeEmbeddingPayload, RedisEmbeddingCache } from './redis-cache.js';
import { parseRespFrame, RedisClient } from './redis-client.js';

// Minimal in-memory RESP2 mock server so unit tests run locally with zero Docker/Redis binaries.
function createMockRedis() {
  const store = new Map<string, { value: Buffer; expiresAt: number | null }>();
  const sockets = new Set<net.Socket>();
  let authToken: string | undefined;
  let stallNextMs = 0;

  const isExpired = (key: string) => {
    const entry = store.get(key);
    if (!entry) return true;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      store.delete(key);
      return true;
    }
    return false;
  };

  function encodeBulk(val: Buffer | string | null): Buffer {
    if (val === null) return Buffer.from('$-1\r\n');
    const b = Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8');
    return Buffer.concat([Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n')]);
  }

  function decodeRespArray(buf: Buffer): { args: Buffer[]; consumed: number } | undefined {
    if (buf.length < 4 || buf[0] !== 0x2a) return undefined;
    const headerEnd = buf.indexOf('\r\n');
    if (headerEnd === -1) return undefined;
    const count = Number(buf.subarray(1, headerEnd).toString('utf8'));
    let cursor = headerEnd + 2;
    const args: Buffer[] = [];
    for (let i = 0; i < count; i++) {
      if (cursor >= buf.length || buf[cursor] !== 0x24) return undefined;
      const lenEnd = buf.indexOf('\r\n', cursor + 1);
      if (lenEnd === -1) return undefined;
      const len = Number(buf.subarray(cursor + 1, lenEnd).toString('utf8'));
      const dataStart = lenEnd + 2;
      const dataEnd = dataStart + len;
      if (buf.length < dataEnd + 2) return undefined;
      args.push(Buffer.from(buf.subarray(dataStart, dataEnd)));
      cursor = dataEnd + 2;
    }
    return { args, consumed: cursor };
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let recv = Buffer.alloc(0);
    socket.on('data', async (chunk) => {
      recv = Buffer.concat([recv, chunk]);
      while (recv.length) {
        const parsed = decodeRespArray(recv);
        if (!parsed) break;
        recv = recv.subarray(parsed.consumed);
        const cmd = parsed.args[0].toString('utf8').toUpperCase();
        if (stallNextMs > 0 && cmd !== 'AUTH' && cmd !== 'QUIT') {
          const wait = stallNextMs;
          stallNextMs = 0;
          await delay(wait);
          if (socket.destroyed) return;
        }
        if (cmd === 'AUTH') {
          const supplied = parsed.args.length === 3 ? parsed.args[2].toString('utf8') : parsed.args[1]?.toString('utf8');
          if (authToken && supplied !== authToken) {
            socket.write('-WRONGPASS invalid password\r\n');
          } else {
            socket.write('+OK\r\n');
          }
        } else if (cmd === 'PING') {
          socket.write('+PONG\r\n');
        } else if (cmd === 'QUIT') {
          socket.write('+OK\r\n');
          socket.end();
        } else if (cmd === 'GET') {
          const k = parsed.args[1].toString('utf8');
          if (isExpired(k)) socket.write('$-1\r\n');
          else socket.write(encodeBulk(store.get(k)!.value));
        } else if (cmd === 'SET') {
          const k = parsed.args[1].toString('utf8');
          const v = parsed.args[2];
          let ttlMs: number | null = null;
          let nx = false;
          for (let i = 3; i < parsed.args.length; i++) {
            const flag = parsed.args[i].toString('utf8').toUpperCase();
            if (flag === 'PX') { ttlMs = Number(parsed.args[++i].toString('utf8')); }
            else if (flag === 'NX') nx = true;
          }
          if (nx && !isExpired(k)) {
            socket.write('$-1\r\n');
          } else {
            store.set(k, { value: Buffer.from(v), expiresAt: ttlMs ? Date.now() + ttlMs : null });
            socket.write('+OK\r\n');
          }
        } else if (cmd === 'INCR') {
          const k = parsed.args[1].toString('utf8');
          const current = isExpired(k) ? 0 : Number(store.get(k)!.value.toString('utf8'));
          const next = current + 1;
          const prevExp = store.get(k)?.expiresAt ?? null;
          store.set(k, { value: Buffer.from(String(next)), expiresAt: prevExp });
          socket.write(`:${next}\r\n`);
        } else if (cmd === 'EVAL') {
          const script = parsed.args[1].toString('utf8');
          const numKeys = Number(parsed.args[2].toString('utf8'));
          const keys = parsed.args.slice(3, 3 + numKeys).map(b => b.toString('utf8'));
          const argv = parsed.args.slice(3 + numKeys).map(b => b.toString('utf8'));
          if (script.includes('redis.call(\'DEL\'')) {
            const k = keys[0];
            if (!isExpired(k) && store.get(k)!.value.toString('utf8') === argv[0]) {
              store.delete(k);
              socket.write(':1\r\n');
            } else {
              socket.write(':0\r\n');
            }
          } else if (script.includes('windowMs')) {
            const [currKey, prevKey] = keys;
            const limit = Number(argv[0]);
            const windowMs = Number(argv[1]);
            const elapsedMs = Number(argv[2]);
            const curr = isExpired(currKey) ? 0 : Number(store.get(currKey)!.value.toString('utf8'));
            const prev = isExpired(prevKey) ? 0 : Number(store.get(prevKey)!.value.toString('utf8'));
            const weight = Math.max(0, (windowMs - elapsedMs) / windowMs);
            const estimate = prev * weight + curr;
            if (estimate + 1 > limit) {
              const remaining = Math.max(1000, windowMs - elapsedMs);
              socket.write(`*3\r\n:0\r\n:${Math.floor(estimate)}\r\n:${Math.ceil(remaining / 1000)}\r\n`);
            } else {
              const updated = curr + 1;
              store.set(currKey, {
                value: Buffer.from(String(updated)),
                expiresAt: curr === 0 ? Date.now() + windowMs * 2 : (store.get(currKey)?.expiresAt ?? Date.now() + windowMs * 2),
              });
              const left = Math.max(0, Math.floor(limit - (prev * weight + updated)));
              socket.write(`*3\r\n:1\r\n:${left}\r\n:${Math.ceil(Math.max(1, windowMs - elapsedMs) / 1000)}\r\n`);
            }
          } else {
            socket.write('-ERR unsupported script\r\n');
          }
        } else if (cmd === 'INFO') {
          const section = parsed.args[1]?.toString('utf8') || '';
          const body = section === 'memory'
            ? 'used_memory:1048576\r\nmaxmemory:67108864\r\n'
            : 'evicted_keys:2\r\nkeyspace_hits:10\r\nkeyspace_misses:3\r\n';
          socket.write(encodeBulk(body));
        } else {
          socket.write(`-ERR unknown command ${cmd}\r\n`);
        }
      }
    });
  });

  return {
    store,
    setAuth(token: string) { authToken = token; },
    stallNext(ms: number) { stallNextMs = ms; },
    async listen() {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      assert(addr && typeof addr === 'object');
      return `redis://127.0.0.1:${addr.port}/0`;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('RESP2 parser handles fragmented binary bulk frames and CRLF inside payload', () => {
  const binary = Buffer.from([0x00, 0x0d, 0x0a, 0xff, 0x0d, 0x0a, 0x42]);
  const full = Buffer.concat([Buffer.from(`$${binary.length}\r\n`), binary, Buffer.from('\r\n')]);
  assert.equal(parseRespFrame(full.subarray(0, 6)), undefined);
  const parsed = parseRespFrame(full);
  assert(parsed && Buffer.isBuffer(parsed.value));
  assert.deepEqual(parsed.value, binary);
  assert.equal(parsed.bytes, full.length);
});

test('embedding payload encoder/decoder validates magic, length, finite values, and non-zero', () => {
  const vec = [0.25, -0.5, 1.0, 0.0];
  const encoded = encodeEmbeddingPayload(vec);
  assert.equal(encoded.length, 8 + vec.length * 4);
  const decoded = decodeEmbeddingPayload(encoded, 4);
  assert(decoded);
  assert.deepEqual(Array.from(decoded), vec);
  assert.equal(decodeEmbeddingPayload(encoded, 3), null);
  assert.equal(decodeEmbeddingPayload(Buffer.from('BAD!12345678'), 4), null);
  assert.equal(decodeEmbeddingPayload(encodeEmbeddingPayload([0, 0, 0, 0])), null);
  assert.throws(() => encodeEmbeddingPayload([1, Number.NaN, 0]));
  assert.throws(() => encodeEmbeddingPayload([]));
});

test('L1 -> L2 Redis embedding reuse, tenant isolation, epoch invalidation, and corrupt rejection', async () => {
  const mock = createMockRedis();
  mock.setAuth('pw-123');
  const url = await mock.listen();
  const c1 = new RedisClient({ url, username: 'inframind_app', password: 'pw-123', commandTimeoutMs: 100 });
  const c2 = new RedisClient({ url, username: 'inframind_app', password: 'pw-123', commandTimeoutMs: 100 });
  assert.equal(await c1.connect(), true);
  assert.equal(await c2.connect(), true);
  try {
    const l2a = new RedisEmbeddingCache(c1, { ttlMs: 60_000, enableLease: true });
    const l2b = new RedisEmbeddingCache(c2, { ttlMs: 60_000, enableLease: true });
    const cacheA = new EmbeddingCache({ l2: l2a, maxEntries: 16 });
    const cacheB = new EmbeddingCache({ l2: l2b, maxEntries: 16 });

    let loads = 0;
    const loader = async (missing: string[]) => {
      loads += missing.length;
      return missing.map(() => [0.1, 0.2, 0.3, 0.4]);
    };

    // Process A cold miss populates L1 + L2.
    const r1 = await cacheA.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:alpha' }, loader);
    assert.equal(loads, 1);
    assert.equal(r1.misses, 1);

    // Process B has empty L1 -> must hit L2 with ZERO upstream load calls.
    const r2 = await cacheB.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:alpha' }, loader);
    assert.equal(loads, 1);
    assert.equal(r2.hits, 1);
    assert.equal(l2b.getStats().hits, 1);

    // Different tenant scope must NOT hit L2 cache.
    const r3 = await cacheB.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:beta' }, loader);
    assert.equal(loads, 2);
    assert.equal(r3.misses, 1);

    // No raw query strings in Redis keys.
    for (const k of mock.store.keys()) {
      assert.equal(k.includes('latency'), false);
      assert.equal(k.includes('alpha'), false);
    }

    // Epoch invalidation forces immediate miss in the invalidating process AND in any fresh-L1 peer via Redis without SCAN.
    // (Peer B's already-warm L1 stays bounded by the short L1 TTL; MongoDB auth remains authoritative.)
    await cacheA.invalidateScope('space:alpha');
    const r4a = await cacheA.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:alpha' }, loader);
    assert.equal(loads, 3);
    assert.equal(r4a.misses, 1);
    const cacheD = new EmbeddingCache({ l2: new RedisEmbeddingCache(c2), maxEntries: 16 });
    const r4b = await cacheD.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:alpha' }, loader);
    assert.equal(loads, 3);
    assert.equal(r4b.hits, 1);

    // Corrupt Redis value is safely rejected as miss.
    for (const [k, entry] of mock.store) {
      if (k.startsWith('im:v1:emb:') && !k.includes(':epoch:') && !k.includes(':lock:')) {
        entry.value = Buffer.from('corrupt-bytes');
      }
    }
    const cacheC = new EmbeddingCache({ l2: new RedisEmbeddingCache(c2), maxEntries: 16 });
    const r5 = await cacheC.getOrLoadMany(['latency budget'], { model: 'qwen3-emb', scope: 'space:alpha' }, loader);
    assert.equal(loads, 4);
    assert.equal(r5.misses, 1);

    await l2a.refreshRedisInfo(true);
    const stats = l2a.getStats();
    assert.equal(stats.redisMemoryUsedBytes, 1048576);
    assert.equal(stats.redisEvictedKeys, 2);
  } finally {
    await c1.quit();
    await c2.quit();
    await mock.close();
  }
});

test('distributed lease uses unique owner tokens so stale owner cannot delete another lock', async () => {
  const mock = createMockRedis();
  const url = await mock.listen();
  const client = new RedisClient({ url, commandTimeoutMs: 100 });
  assert.equal(await client.connect(), true);
  try {
    const l2 = new RedisEmbeddingCache(client, { leaseMs: 5_000, leaseWaitMs: 300, leasePollMs: 25 });
    const key = 'im:v1:emb:test:key';
    const owner1 = await l2.tryAcquireLease(key);
    assert.ok(owner1);
    const owner2 = await l2.tryAcquireLease(key);
    assert.equal(owner2, null);
    assert.equal(await l2.releaseLease(key, 'wrong-owner-token'), false);
    assert.equal(await l2.releaseLease(key, owner1), true);
    const owner3 = await l2.tryAcquireLease(key);
    assert.ok(owner3);
    assert.equal(await l2.releaseLease(key, owner3), true);
  } finally {
    await client.quit();
    await mock.close();
  }
});

test('Redis command timeout tears down socket cleanly and falls back without hanging', async () => {
  const mock = createMockRedis();
  const url = await mock.listen();
  const client = new RedisClient({ url, commandTimeoutMs: 40, baseReconnectMs: 500 });
  assert.equal(await client.connect(), true);
  try {
    mock.stallNext(200);
    await assert.rejects(() => client.ping(), { code: 'REDIS_TIMEOUT' });
    assert.equal(client.getStats().timeouts, 1);
    assert.equal(client.isReady(), false);
  } finally {
    await client.quit();
    await mock.close();
  }
});

test('atomic sliding-window rate limiter enforces shared limits across processes and stricter outage fallback', async () => {
  const mock = createMockRedis();
  const url = await mock.listen();
  const c1 = new RedisClient({ url, commandTimeoutMs: 100 });
  const c2 = new RedisClient({ url, commandTimeoutMs: 100 });
  assert.equal(await c1.connect(), true);
  assert.equal(await c2.connect(), true);
  try {
    const limiter1 = new DistributedRateLimiter(c1);
    const limiter2 = new DistributedRateLimiter(c2);
    const policy = { name: 'demo', limit: 4, fallbackLimit: 2, windowMs: 60_000, message: 'Slow down.' };
    const now = 1_800_000_000_000;

    // 4 requests across two distinct processes hit the shared cap accurately.
    assert.equal((await limiter1.check(policy, 'ip:203.0.113.10', now)).allowed, true);
    assert.equal((await limiter2.check(policy, 'ip:203.0.113.10', now)).allowed, true);
    assert.equal((await limiter1.check(policy, 'ip:203.0.113.10', now)).allowed, true);
    assert.equal((await limiter2.check(policy, 'ip:203.0.113.10', now)).allowed, true);
    const fifth = await limiter1.check(policy, 'ip:203.0.113.10', now);
    assert.equal(fifth.allowed, false);
    assert.equal(fifth.source, 'redis');
    assert.ok(fifth.retryAfterSeconds >= 1);

    // Different IP is unaffected.
    assert.equal((await limiter1.check(policy, 'ip:203.0.113.20', now)).allowed, true);

    // Redis outage switches to conservative fallbackLimit (2 instead of 4) — never silently unlimited!
    await c1.quit();
    assert.equal((await limiter1.check(policy, 'ip:198.51.100.1', now)).allowed, true);
    assert.equal((await limiter1.check(policy, 'ip:198.51.100.1', now)).allowed, true);
    const thirdOutage = await limiter1.check(policy, 'ip:198.51.100.1', now);
    assert.equal(thirdOutage.allowed, false);
    assert.equal(thirdOutage.source, 'local');
    assert.ok(limiter1.getStats().fallbackActivations >= 3);
  } finally {
    await c1.quit();
    await c2.quit();
    await mock.close();
  }
});