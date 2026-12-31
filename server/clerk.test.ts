import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import express from 'express';
import { once } from 'node:events';
import { clerkConfig, clerkAuth, visitorBoundary } from './clerk.js';
import { requireAccount } from './auth.js';
import { Retrieval } from './retrieval.js';
import type { Ollama } from './ollama.js';

const key = 'pk_live_' + Buffer.from('clerk.example.com$').toString('base64url');
const origin = 'https://app.example.com';
const config = clerkConfig(key, origin)!;

test('Clerk config refuses development instances on HTTPS production', () => {
  assert.throws(() => clerkConfig(key.replace('live', 'test'), origin));
  assert.throws(() => clerkConfig('bad', origin));
  assert.equal(config.issuer, 'https://clerk.example.com');
});

test('Clerk sessions are verified, isolated, and denied private operations', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const sign = (azp = origin, sub = 'user_one', exp = '1m', issuer = config.issuer) =>
    new SignJWT({ sub, azp, sid: 'sess_demo', role: 'admin' }).setProtectedHeader({ alg: 'RS256' })
      .setIssuedAt().setIssuer(issuer).setExpirationTime(exp).sign(privateKey);
  const app = express();
  app.use(express.json(), clerkAuth(config, async () => publicKey), visitorBoundary, requireAccount);
  app.use((req, res) => { res.json(req.account); });
  app.use((err: {status: number}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.sendStatus(err.status || 500);
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const token = await sign();
    const call = (path: string, bearer = token, data?: object) => fetch('http://127.0.0.1:' + addr.port + path, {
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    });
    const first = await (await call('/auth/session')).json();
    assert.equal(first.role, 'guest');
    assert.match(first._id, /^[a-f0-9]{24}$/);
    assert.equal((await (await call('/chat', token, { question: 'CPU?' })).json())._id, first._id);
    assert.notEqual((await (await call('/auth/session', await sign(origin, 'user_two'))).json())._id, first._id);
    for (const bad of ['invalid', await sign('https://wrong.example'), await sign(origin,'user_one','-1m'),
      await sign(origin,'user_one','1m','https://other.example')]) assert.equal((await call('/health', bad)).status, 401);
    for (const path of ['/admin/users', '/documents', '/incidents', '/overview', '/observability', '/retrieve', '/evaluation'])
      assert.equal((await call(path)).status, 403);
    assert.equal((await call('/chat', token, { incidentId: 'private' })).status, 403);
    assert.equal((await call('/chat/cancel', token, { cancelId: '00000000-0000-4000-8000-000000000001' })).status, 200);
    assert.equal((await call('/chat/cancel', token)).status, 403);
    // Upload controls belong to the owner of a personal space. The route checks that ownership.
    const upload = '/spaces/' + 'a'.repeat(24) + '/files/' + 'b'.repeat(24);
    for (const action of ['cancel', 'retry', 'reindex']) assert.equal((await call(upload + '/' + action, token, {})).status, 200, action);
    assert.equal((await call(upload + '/status')).status, 200);
    for (const path of [upload + '/samples', upload + '/cancel/extra', '/documents/' + 'b'.repeat(24) + '/cancel'])
      assert.equal((await call(path, token, {})).status, 403, path);
    assert.equal((await call(upload + '/cancel')).status, 403);
  } finally { server.close(); }
});

test('guest retrieval searches bundled runbooks without a database or incident query', async () => {
  const ai = { embed: async (texts: string[]) => texts.map(() => [1,0]) } as unknown as Ollama;
  const sources = await new Retrieval(ai, 'demo').retrieve('How do I troubleshoot an HTTP 502 Bad Gateway?', 'guest', 'hybrid', 'all');
  assert.ok(sources.some(s => s.recordId === 'http-502'));
  assert.ok(sources.every(s => s.kind === 'document' && s.title.includes('synthetic runbook')));
});
