import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from './app.js';
import { readConfig } from './config.js';

test('only an explicitly trusted peer can separate login rate buckets by client address', async () => {
  assert.throws(() => readConfig({ INFRAMIND_TRUSTED_PROXY: '0.0.0.0/0' }));
  for (const peer of [undefined, '127.0.0.1']) {
    const app = createApp(
      readConfig({ PUBLIC_ORIGIN: 'https://example.test', INFRAMIND_TRUSTED_PROXY: peer }),
    );
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      async function request(ip: string) {
        const res = await fetch('http://127.0.0.1:' + address.port + '/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/json' },
          body: '{}',
        });
        await res.text();
        assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000');
        return res.status;
      }
      for (let i = 0; i < 8; i++) assert.equal(await request('192.0.2.5'), 400);
      assert.equal(await request('192.0.2.5'), 429);
      assert.equal(await request('192.0.2.6'), peer ? 400 : 429);
    } finally {
      server.close();
    }
  }
});
