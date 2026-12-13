import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { Ollama } from './ollama.js';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { Conversation } from './models.js';
import { demoQuestions } from '../shared/demo.js';

const uri = process.env.INFRAMIND_TEST_MONGODB_URI;
test('guest demo streams preset requests only and never persists turns', { skip: !uri }, async t => {
  await mongoose.connect(uri!, { dbName: 'inframind_test_' + randomUUID().replace(/-/g, '') });
  t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  const config = readConfig({});
  const real = globalThis.fetch;
  let offline = false;
  let embeddingOffline = false;
  const queries: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith(config.ollama)) {
      if (String(url).endsWith('/api/embed')) {
        if (embeddingOffline) throw new Error('Embedding service offline');
        return Response.json({ embeddings: JSON.parse(String(init?.body)).input.map(() => [1, 0]) });
      }
      return new Response(JSON.stringify({ message: { content: '{"lines":[1]}' }, done: true }) + '\n');
    }
    const target = new URL(String(url));
    if (target.hostname === '127.0.0.1') return real(url, init);
    if (offline) throw new Error('Provider offline');
    if (target.hostname === 'geocoding-api.open-meteo.com') {
      const name = target.searchParams.get('name');
      return Response.json({ results: [{ name, latitude: 30, longitude: 80, timezone: name === 'Tokyo' ? 'Asia/Tokyo' : 'Asia/Kolkata' }] });
    }
    assert.equal(target.hostname, 'en.wikipedia.org');
    const term = target.searchParams.get('gsrsearch')!;
    queries.push(term);
    return Response.json({ batchcomplete: true, query: { pages: [{ pageid: 7, index: 1, title: term,
      extract: term + ' is a synthetic example for provider verification.' }] } });
  });
  for (let round = 0; round < 5; round++) {
    const server = createApp(config).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const post = (body: object, path = 'demo/chat') => real('http://127.0.0.1:' + address.port + '/api/' + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      for (const payload of [{ index: -1 }, { index: 0, spaceId: 'hidden' }, { index: 1, question: 'override' }, { index: 1, conversationId: 'hidden' }]) {
        assert.equal((await post(payload)).status, 400);
      }
      assert.equal((await post({}, 'demo/retrieve')).status, 404);
      assert.equal((await post({}, 'chat')).status, 401);
      async function run(index: number) {
        const response = await post({ index });
        const frames = (await response.text()).split('\n').filter(row => row.startsWith('data: ')).map(row => JSON.parse(row.slice(6)));
        const done = frames.at(-1);
        assert.equal(done?.type, 'done', JSON.stringify({ index, status: response.status, done }));
        assert.equal(done.conversationId, undefined);
        assert.ok(done.execution.stages.length);
        assert.equal(frames.filter(event => event.type === 'token').map(event => event.text).join(''), done.answer);
        for (const marker of done.citations) {
          const source = done.sources.find((s: {id:number}) => s.id === marker.sourceId);
          assert.ok(source && done.answer.slice(marker.at).startsWith('[' + source.id + ']'));
          for (const r of marker.ranges) assert.ok(r.start >= 0 && r.end > r.start && r.end <= source.text.length);
        }
        return done;
      }
      for (const index of demoQuestions.keys()) {
        const done = await run(index);
        assert.equal(done.state, index === 8 ? 'abstained' : 'answered', index + ' ' + done.answer);
        if (index === 0) assert.equal(done.sources[0].page, 2);
        if (index === 2) assert.match(done.answer, /15 minutes/);
        if (index === 4) assert.match(done.answer, /18/);
        if (index === 7) assert.ok(done.citations.length && done.tool.links.length);
      }
      offline = true;
      const partial = await run(7);
      assert.equal(partial.state, 'partial');
      assert.ok(partial.citations.length);
      offline = false;
      embeddingOffline = true;
      const publicOnly = await run(7);
      assert.equal(publicOnly.state, 'partial');
      assert.match(publicOnly.answer, /Document processing is temporarily unavailable/);
      assert.ok(publicOnly.tool.links.length && !publicOnly.citations.length);
      embeddingOffline = false;
      await Promise.all([run(8), run(3)]);
      const busy = t.mock.method(Ollama.prototype, 'exclusive', () => { throw Error('No available model slot'); });
      try {
        assert.equal((await run(8)).state, 'abstained');
        assert.equal(busy.mock.callCount(), 0);
      } finally { busy.mock.restore(); }
      await run(8);
      assert.equal((await post({ index: 8 })).status, 429);
      assert.equal(await Conversation.countDocuments(), 0);
    } finally { server.close(); }
  }
  assert.equal(queries.length, 15);
  assert.ok(queries.every(query => !/harbor|cedar/i.test(query)));
});
