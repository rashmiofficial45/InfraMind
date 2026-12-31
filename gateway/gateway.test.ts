import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig } from '../server/config.js';
import { Ollama } from '../server/ollama.js';
import { readGatewayConfig } from './config.js';
import { createGateway } from './server.js';

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  return `http://127.0.0.1:${addr.port}`;
}

async function close(server: http.Server) {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test('single interactive request propagates correlation ID and returns metrics', async () => {
  let seenReqId = '';
  const upstream = http.createServer((req, res) => {
    seenReqId = String(req.headers['x-request-id'] || '');
    req.resume();
    req.on('end', () => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen3.5:4b-q4_K_M' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: 'Hello ' }, done: false }) + '\n');
      res.end(JSON.stringify({ message: { content: 'world' }, done: true, eval_count: 2 }) + '\n');
    });
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({ GATEWAY_UPSTREAM_URL: upstreamUrl }));
  const gwUrl = await listen(gw.server);
  try {
    const res = await fetch(gwUrl + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'corr-test-123', 'X-InfraMind-Priority': 'interactive' },
      body: JSON.stringify({ model: 'qwen3.5:4b-q4_K_M', stream: true }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-request-id'), 'corr-test-123');
    assert.equal(seenReqId, 'corr-test-123');
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    const text = await res.text();
    assert.match(text, /Hello /);
    assert.match(text, /"done":true/);

    const metrics = await (await fetch(gwUrl + '/metrics')).json() as {
      active: number;
      counters: { admitted: number; completed: number };
      byPath: Record<string, number>;
    };
    assert.equal(metrics.active, 0);
    assert.equal(metrics.counters.admitted, 1);
    assert.equal(metrics.counters.completed, 1);
    assert.equal(metrics.byPath['/api/chat'], 1);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('concurrent requests serialize at maxConcurrency=1 with interactive priority and fairness', async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  const order: string[] = [];

  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}') as { tag?: string };
      order.push(body.tag || '?');
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await delay(body.tag === 'hold' ? 120 : 20);
      inFlight--;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, tag: body.tag }));
    });
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_MAX_CONCURRENCY: '1',
    GATEWAY_FAIRNESS_SKIPS: '2',
    GATEWAY_INTERACTIVE_QUEUE_LIMIT: '8',
    GATEWAY_BACKGROUND_QUEUE_LIMIT: '8',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const send = (tag: string, priority: 'interactive' | 'background') =>
      fetch(gwUrl + '/api/embed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-InfraMind-Priority': priority },
        body: JSON.stringify({ tag }),
      });

    const hold = send('hold', 'interactive');
    await delay(15);
    const bg1 = send('bg1', 'background');
    const bg2 = send('bg2', 'background');
    const i1 = send('i1', 'interactive');
    const i2 = send('i2', 'interactive');
    const i3 = send('i3', 'interactive');
    const responses = await Promise.all([hold, bg1, bg2, i1, i2, i3]);
    assert.ok(responses.every((r) => r.status === 200));
    assert.equal(peakInFlight, 1);
    // Expected: hold -> i1 -> i2 (2 skips) -> bg1 (fairness!) -> i3 -> bg2
    assert.deepEqual(order, ['hold', 'i1', 'i2', 'bg1', 'i3', 'bg2']);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('queue saturation returns 429 and queue deadline returns 503 with Retry-After', async () => {
  const upstream = http.createServer((_req, res) => {
    setTimeout(() => {
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }
    }, 250);
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_MAX_CONCURRENCY: '1',
    GATEWAY_INTERACTIVE_QUEUE_LIMIT: '1',
    GATEWAY_QUEUE_TIMEOUT_MS: '100',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const req1 = fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    await delay(15);
    const req2 = fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    await delay(15);
    const req3 = await fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    assert.equal(req3.status, 429);
    assert.ok(Number(req3.headers.get('retry-after')) >= 1);

    const r2 = await req2;
    assert.equal(r2.status, 503);
    assert.match(await r2.text(), /GATEWAY_QUEUE_TIMEOUT/);
    assert.equal((await req1).status, 200);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('circuit breaker opens after consecutive upstream failures and recovers via HALF_OPEN probe', async () => {
  let failMode = true;
  const upstream = http.createServer((_req, res) => {
    if (failMode) {
      res.writeHead(502);
      res.end('bad gateway');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_CIRCUIT_FAILURE_THRESHOLD: '2',
    GATEWAY_CIRCUIT_RESET_TIMEOUT_MS: '150',
  }));
  const gwUrl = await listen(gw.server);
  try {
    assert.equal((await fetch(gwUrl + '/api/embed', { method: 'POST', body: '{}' })).status, 502);
    assert.equal((await fetch(gwUrl + '/api/embed', { method: 'POST', body: '{}' })).status, 502);
    assert.equal(gw.breaker.currentState(), 'OPEN');

    const blocked = await fetch(gwUrl + '/api/embed', { method: 'POST', body: '{}' });
    assert.equal(blocked.status, 503);
    assert.match(await blocked.text(), /GATEWAY_CIRCUIT_OPEN/);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);

    failMode = false;
    await delay(180);
    const probe = await fetch(gwUrl + '/api/embed', { method: 'POST', body: '{}' });
    assert.equal(probe.status, 200);
    assert.equal(gw.breaker.currentState(), 'CLOSED');
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('security allowlist denies admin routes and enforces optional shared gateway token', async () => {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"models":[]}');
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_AUTH_TOKEN: 'secret-token-xyz',
  }));
  const gwUrl = await listen(gw.server);
  try {
    // Healthz exempt so container healthchecks work.
    assert.equal((await fetch(gwUrl + '/healthz')).status, 200);
    assert.equal((await fetch(gwUrl + '/api/tags')).status, 401);
    assert.equal((await fetch(gwUrl + '/api/tags', { headers: { 'X-InfraMind-Gateway-Token': 'wrong' } })).status, 401);
    assert.equal((await fetch(gwUrl + '/api/tags', { headers: { 'X-InfraMind-Gateway-Token': 'secret-token-xyz' } })).status, 200);
    const pull = await fetch(gwUrl + '/api/pull', {
      method: 'POST',
      headers: { 'X-InfraMind-Gateway-Token': 'secret-token-xyz' },
      body: '{}',
    });
    assert.equal(pull.status, 403);
    assert.match(await pull.text(), /GATEWAY_ROUTE_DENIED/);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('cancellation holds slot during upstream abort and upstream timeout returns 503', async () => {
  let reqCount = 0;
  let activeUpstream = 0;
  let peakUpstream = 0;
  const upstream = http.createServer((_req, res) => {
    reqCount++;
    activeUpstream++;
    peakUpstream = Math.max(peakUpstream, activeUpstream);
    const delayMs = reqCount === 1 ? 300 : 250;
    const t = setTimeout(() => {
      activeUpstream--;
      if (!res.destroyed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      }
    }, delayMs);
    res.on('close', () => {
      clearTimeout(t);
      if (activeUpstream > 0 && !res.writableEnded) activeUpstream--;
    });
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_MAX_CONCURRENCY: '1',
    GATEWAY_UPSTREAM_TIMEOUT_MS: '120',
    GATEWAY_CANCEL_GRACE_MS: '150',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const ac = new AbortController();
    const p1 = fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}', signal: ac.signal }).catch(() => null);
    await delay(25);
    ac.abort();
    await p1;
    // Wait briefly so the next request hits timeout cleanly.
    const r2 = await fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    assert.equal(r2.status, 503);
    assert.match(await r2.text(), /OLLAMA_TIMEOUT/);
    assert.equal(peakUpstream, 1);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('startup cooldown rejects early inference and graceful shutdown waits for in-flight request', async () => {
  const upstream = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }, 80);
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_STARTUP_COOLDOWN_MS: '150',
    GATEWAY_DRAIN_TIMEOUT_MS: '1000',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const early = await fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    assert.equal(early.status, 503);
    assert.match(await early.text(), /GATEWAY_COOLDOWN/);

    await delay(180);
    const inFlight = fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    await delay(20);
    const drainPromise = gw.shutdown();
    const rejected = await fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' }).catch(() => null);
    if (rejected) assert.equal(rejected.status, 503);
    assert.equal((await inFlight).status, 200);
    assert.equal(await drainPromise, true);
  } finally {
    await close(upstream);
  }
});

test('server Ollama client sends priority + auth token and propagates gateway 429 Retry-After', async () => {
  const upstream = http.createServer((req, res) => {
    // Verify gateway strips internal auth/priority headers before forwarding to Ollama.
    assert.equal(req.headers['x-inframind-gateway-token'], undefined);
    assert.equal(req.headers['x-inframind-priority'], undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ embeddings: [[1, 0]] }));
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_AUTH_TOKEN: 'gw-tok',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const ai = new Ollama(readConfig({
      OLLAMA_URL: gwUrl,
      GATEWAY_AUTH_TOKEN: 'gw-tok',
      AI_SERIALIZE_OLLAMA: '0',
    }));
    await ai.embed(['hello'], undefined, 'background');
    await ai.embed(['query'], undefined, 'interactive');
    // Confirm a client with the wrong token is rejected by the gateway.
    const bad = new Ollama(readConfig({
      OLLAMA_URL: gwUrl,
      GATEWAY_AUTH_TOKEN: 'wrong-tok',
      AI_SERIALIZE_OLLAMA: '0',
    }));
    await assert.rejects(() => bad.embed(['denied']), { status: 503 });
    // Confirm draining propagates 503 + Retry-After cleanly without blind retry.
    gw.scheduler.beginDrain();
    await assert.rejects(() => ai.embed(['later']), { status: 503, retryAfter: 5 });
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});


test('post-cancel cooldown holds the inference slot before admitting the next request', async () => {
  let reqCount = 0;
  let firstAbortAt = 0;
  let secondUpstreamAt = 0;
  const upstream = http.createServer((_req, res) => {
    reqCount++;
    if (reqCount === 1) {
      const t = setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        }
      }, 400);
      res.on('close', () => clearTimeout(t));
      return;
    }
    secondUpstreamAt = performance.now();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true,"n":2}');
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_MAX_CONCURRENCY: '1',
    GATEWAY_CANCEL_COOLDOWN_MS: '180',
    GATEWAY_CANCEL_GRACE_MS: '150',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const ac = new AbortController();
    const p1 = fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}', signal: ac.signal }).catch(() => null);
    await delay(25);
    firstAbortAt = performance.now();
    ac.abort();
    await p1;
    await delay(20);
    // While in post-cancel cooldown, slot remains held and metrics reflect cancelCooldownActive.
    const midMetrics = await (await fetch(gwUrl + '/metrics')).json() as {
      active: number;
      cancelCooldownActive: boolean;
      counters: { cancelCooldowns: number };
    };
    assert.equal(midMetrics.active, 1);
    assert.equal(midMetrics.cancelCooldownActive, true);
    assert.equal(midMetrics.counters.cancelCooldowns, 1);

    const r2 = await fetch(gwUrl + '/api/chat', { method: 'POST', body: '{}' });
    assert.equal(r2.status, 200);
    assert.ok(secondUpstreamAt - firstAbortAt >= 150, `expected cooldown gap >= 150ms, got ${secondUpstreamAt - firstAbortAt}ms`);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('startup cooldown marks /readyz 503 and unquarantined healthy upstream returns 200', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"models":[]}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_STARTUP_COOLDOWN_MS: '160',
  }));
  const gwUrl = await listen(gw.server);
  try {
    const rEarly = await fetch(gwUrl + '/readyz');
    assert.equal(rEarly.status, 503);
    const earlyBody = await rEarly.json() as { ready: boolean; coolingDown: boolean; upstreamQuarantined: boolean };
    assert.equal(earlyBody.ready, false);
    assert.equal(earlyBody.coolingDown, true);
    assert.equal(earlyBody.upstreamQuarantined, false);

    await delay(190);
    const rReady = await fetch(gwUrl + '/readyz');
    assert.equal(rReady.status, 200);
    const readyBody = await rReady.json() as { ready: boolean; coolingDown: boolean; upstreamQuarantined: boolean };
    assert.equal(readyBody.ready, true);
    assert.equal(readyBody.coolingDown, false);
    assert.equal(readyBody.upstreamQuarantined, false);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});

test('forceOpen trips circuit breaker immediately and rejects with Retry-After', async () => {
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  const upstreamUrl = await listen(upstream);
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: upstreamUrl,
    GATEWAY_CIRCUIT_RESET_TIMEOUT_MS: '150',
  }));
  const gwUrl = await listen(gw.server);
  try {
    gw.breaker.forceOpen();
    assert.equal(gw.breaker.currentState(), 'OPEN');
    const blocked = await fetch(gwUrl + '/api/embed', { method: 'POST', body: '{}' });
    assert.equal(blocked.status, 503);
    assert.match(await blocked.text(), /GATEWAY_CIRCUIT_OPEN/);
    assert.equal((await fetch(gwUrl + '/readyz')).status, 503);
  } finally {
    await gw.shutdown();
    await close(upstream);
  }
});
