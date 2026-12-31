import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { generateKeyPair, SignJWT } from 'jose';
import mongoose from 'mongoose';
import { account, requireAccount } from './auth.js';
import { clerkAuth, visitorBoundary } from './clerk.js';
import { Conversation } from './models.js';
import { conversationRoutes } from './workflows.js';

const uri = process.env.INFRAMIND_TEST_MONGODB_URI;

test('Clerk chat history survives a new session, isolates accounts and handles pre-pin records', {
  skip: !uri && 'Requires a disposable MongoDB instance.',
}, async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const issuer = 'https://issuer.example.test';
  const origin = 'https://app.example.test';
  // Issue a fresh session ID on every login. History should follow the provider subject across
  // sessions.
  const sign = (sub: string) => new SignJWT({ sub, azp: origin, sid: 'sess_' + randomUUID() })
    .setProtectedHeader({ alg: 'RS256' }).setIssuedAt().setExpirationTime('5m').setIssuer(issuer).sign(privateKey);
  const app = express();
  app.use(express.json(), clerkAuth({ key: 'fixture', issuer, origins: [origin] }, async () => publicKey),
    visitorBoundary, requireAccount);
  app.get('/auth/session', (req, res) => { res.json(account(req)); });
  app.use('/conversations', conversationRoutes);
  app.use(((error, _req, res, _next) => res.sendStatus(error.status || 500)) as express.ErrorRequestHandler);
  await mongoose.connect(uri!, { dbName: 'inframind_history_' + randomUUID().replaceAll('-', '') });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const call = (token: string, path: string, method = 'GET', data?: object) =>
      fetch('http://127.0.0.1:' + addr.port + path, {
        method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
    const owner = await sign('user_first');
    const other = await sign('user_second');
    const ownerId = (await (await call(owner, '/auth/session')).json())._id;
    const saved = await Conversation.create({ ownerId, title: 'Old [TLS] record',
      turns: [{ question: 'What expires?', answer: 'The certificate.', state: 'answered', sources: [] }] });
    const path = '/conversations/' + saved._id;
    // Push the original record past the first page so filtering only the visible results cannot
    // satisfy the search assertion.
    await Conversation.insertMany(Array.from({ length: 51 }, (_, i) => ({ ownerId, title: 'Example ' + i })));
    const recent = await (await call(owner, '/conversations')).json();
    assert.equal(recent.length, 50);
    assert.ok(!recent.some((chat: { _id: string }) => chat._id === String(saved._id)));
    const older = await (await call(owner, '/conversations?offset=50')).json();
    assert.equal(older.length, 2);
    assert.equal(older[1]._id, String(saved._id));
    // The brackets in [TLS] would match a character class if the API treated the title query as a
    // regular expression.
    const filtered = await (await call(owner, '/conversations?q=%5Btls%5D')).json();
    assert.deepEqual(filtered.map((item: { title: string }) => item.title), ['Old [TLS] record']);
    assert.equal((await call(owner, '/conversations?offset=-1')).status, 400);
    assert.equal((await call(owner, path, 'PATCH', { ownerId: other })).status, 400);
    assert.equal((await call(owner, path, 'PATCH', { title: '  ' })).status, 400);
    assert.equal((await call(owner, path, 'PATCH', { pinned: 'false' })).status, 400);
    assert.equal((await call(owner, path, 'PATCH', { title: '  New title  ', pinned: true })).status, 200);
    assert.deepEqual(await (await call(other, '/conversations?q=New')).json(), []);
    assert.equal((await call(other, path)).status, 404);
    assert.equal((await call(other, path, 'PATCH', { title: 'Unrelated', pinned: false })).status, 404);
    assert.equal((await call(other, path, 'DELETE')).status, 404);
    const nextSession = await sign('user_first');
    const [first] = await (await call(nextSession, '/conversations')).json();
    assert.equal(first.title, 'New title');
    assert.equal(first.pinned, true);
    assert.equal(first.updatedAt, saved.updatedAt.toISOString());
    assert.equal(first.turns, undefined);
    assert.equal((await (await call(nextSession, path)).json()).turns[0].answer, 'The certificate.');
    assert.equal((await call(nextSession, path, 'PATCH', { pinned: false })).status, 200);
    assert.equal((await (await call(nextSession, '/conversations?offset=50')).json())[1]._id, String(saved._id));
    assert.equal((await call(nextSession, path, 'DELETE')).status, 204);
    assert.equal((await call(nextSession, path)).status, 404);
  } finally {
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
