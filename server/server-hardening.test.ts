import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from './app.js';
import { readConfig } from './config.js';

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
