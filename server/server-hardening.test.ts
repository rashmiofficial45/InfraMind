import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { Operation } from './models.js';

test('public sign-in returns the configured development key and scopes Clerk resources to enabled instances', async () => {
  const development = 'pk_test_' + Buffer.from('auth.example.test$').toString('base64url');
  for (const key of ['', development]) {
    const server = createApp(readConfig({ CLERK_PUBLISHABLE_KEY: key })).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/sign-in`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), key ? { publishableKey: key } : {});
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      const policy = response.headers.get('content-security-policy') ?? '';
      if (!key) {
        assert.doesNotMatch(policy, /clerk|blob:|challenges\.cloudflare/);
        continue;
      }
      assert.match(policy, /script-src 'self' https:\/\/auth\.example\.test /);
      assert.match(policy, /worker-src 'self' blob:;/);
      assert.match(policy, /connect-src [^;]*https:\/\/\*\.protect\.clerk\.com:\*;/);
      assert.doesNotMatch(policy, /script-src [^;]*('unsafe-inline'|blob:)/);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});

test('request IDs are generated locally and cross-site writes are rejected before account handling', {
  skip: !process.env.INFRAMIND_TEST_MONGODB_URI && 'Runs with the isolated API integration suite.',
}, async () => {
  const server = createApp(readConfig({ PUBLIC_ORIGIN: 'https://inframind.example' })).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const rejected = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site', 'X-Request-Id': 'client-request-id' },
    });
    assert.equal(rejected.status, 403);
    const body = await rejected.json();
    assert.equal(body.code, 'ORIGIN_DENIED');
    assert.equal(body.requestId, rejected.headers.get('X-Request-Id'));
    assert.match(body.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(rejected.headers.get('Strict-Transport-Security'), 'max-age=31536000');
    const ready = await fetch(base + '/api/readyz');
    assert.equal(ready.status, 503);
    assert.deepEqual(await ready.json(), { ready: false, database: false, models: false });
    assert.notEqual(ready.headers.get('X-Request-Id'), body.requestId);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('readiness reports draining immediately during graceful shutdown without calling Ollama', async t => {
  const nativeFetch = globalThis.fetch;
  let fetched = false;
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('11434')) {
      fetched = true;
      throw new Error('unexpected Ollama fetch');
    }
    return nativeFetch(url, init);
  });
  let draining = true;
  const server = createApp(readConfig({}), { isShuttingDown: () => draining }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/readyz`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { ready: false, database: false, models: false, draining: true });
    assert.equal(fetched, false);
    draining = false;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('overload and unavailable AI responses emit Retry-After header', async t => {
  const nativeFetch = globalThis.fetch;
  t.mock.method(Operation, 'create', async () => ({}));
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:11434/')) {
      throw new TypeError('fetch failed');
    }
    return nativeFetch(url, init);
  });
  const server = createApp(readConfig({})).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ index: 0 }),
    });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
    const body = await res.json();
    assert.equal(body.code, 'OLLAMA_UNAVAILABLE');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
