import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { bootstrapAdmin } from './auth.js';
import { readConfig } from './config.js';
import { Chunk, Document, Incident, Session, User } from './models.js';

const uri = process.env.INFRAMIND_TEST_MONGODB_URI;
const password = 'synthetic-ci-password-only';

test('private workspace authorization, retrieval, MongoDB persistence and incident rules', {
  skip: !uri && 'Set INFRAMIND_TEST_MONGODB_URI to run with disposable MongoDB data.',
}, async () => {
  await mongoose.connect(uri!, {
    dbName: 'inframind_test_' + randomUUID().replace(/-/g, ''), serverSelectionTimeoutMS: 5000,
  });
  const config = readConfig({});
  const server = createApp(config).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await Promise.all([User.init(), Session.init(), Document.init()]);
    await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: 'admin@example.test', INFRAMIND_ADMIN_PASSWORD: password });
    await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: 'unused@example.test', INFRAMIND_ADMIN_PASSWORD: password });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    function request(path: string, method = 'GET', data?: object, cookie?: string) {
      return fetch(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api${path}`, {
        method,
        headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
        body: data ? JSON.stringify(data) : undefined,
      });
    }
    async function login(email: string) {
      const response = await request('/auth/login', 'POST', { email, password });
      assert.equal(response.status, 200);
      const header = response.headers.get('set-cookie');
      assert.ok(header?.includes('HttpOnly'));
      assert.ok(header?.includes('SameSite=Strict'));
      return header!.split(';')[0];
    }

    assert.equal((await request('/documents')).status, 401);
    const admin = await login('admin@example.test');
    assert.notEqual((await User.findOne().lean())?.passwordHash, password);
    const adminList = await (await request('/admin/users', 'GET', undefined, admin)).json();
    assert.equal(adminList.length, 1);
    assert.equal(Object.hasOwn(adminList[0], 'passwordHash'), false);
    const newUser = await request('/admin/users', 'POST', { email: 'viewer@example.test', password, role: 'viewer' }, admin);
    assert.equal(newUser.status, 201);
    const viewerId = (await newUser.json())._id;
    const viewer = await login('viewer@example.test');
    assert.equal((await request('/admin/users', 'GET', undefined, viewer)).status, 403);
    assert.equal((await request('/documents', 'POST', { text: 'synthetic' }, viewer)).status, 403);

    for (const visibility of ['workspace', 'admin'] as const) {
      const doc = await Document.create({ title: `Synthetic queue ${visibility}`, parts: 1, status: 'ready', embeddingModel: config.embed, visibility });
      await Chunk.create({ documentId: doc._id, title: doc.title, text: 'queue backlog', part: 1, embeddingModel: config.embed, embedding: [1, 0] });
    }
    const search = { query: 'queue backlog', strategy: 'keyword', corpus: 'documents' };
    assert.equal((await (await request('/retrieve', 'POST', search, viewer)).json()).sources.length, 1);
    assert.equal((await (await request('/retrieve', 'POST', search, admin)).json()).sources.length, 2);
    assert.equal((await (await request('/overview', 'GET', undefined, viewer)).json()).documents, 1);

    const incident = { title: 'Synthetic queue alert', description: 'The test queue backed up.' };
    assert.equal((await request('/incidents', 'POST', { ...incident, status: 'Resolved' }, admin)).status, 400);
    const created = await request('/incidents', 'POST', incident, admin);
    assert.equal(created.status, 201);
    const record = await created.json();
    assert.equal(await Incident.countDocuments(), 1);
    assert.equal((await request('/incidents/' + record._id, 'PATCH', { status: 'Resolved', resolution: 'Synthetic depth returned to normal.' }, admin)).status, 200);

    await Chunk.deleteMany({});
    await Document.deleteMany({});
    await Incident.deleteMany({});
    const chat = await request('/chat', 'POST', { question: 'Synthetic question' }, admin);
    const body = await chat.text();
    assert.equal(chat.status, 200);
    const done = body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(frame => frame.type === 'done');
    assert.equal(done.state, 'insufficient');
    assert.equal((await request('/conversations/' + done.conversationId, 'GET', undefined, viewer)).status, 404);
    assert.equal((await request('/conversations/' + done.conversationId, 'GET', undefined, admin)).status, 200);
    assert.equal((await request('/admin/users/' + viewerId, 'PATCH', { role: 'viewer', disabled: true }, admin)).status, 200);
    assert.equal((await request('/auth/session', 'GET', undefined, viewer)).status, 401);
    assert.equal((await request('/auth/logout', 'POST', {}, admin)).status, 204);
    assert.equal((await request('/auth/session', 'GET', undefined, admin)).status, 401);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
