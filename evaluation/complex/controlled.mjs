// Transport and citation smoke test ONLY. Never score as a model benchmark.
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { createApp } from '../../server/app.ts';
import { bootstrapAdmin } from '../../server/auth.ts';
import { readConfig } from '../../server/config.ts';

const uri = process.env.INFRAMIND_TEST_MONGODB_URI ?? '';
if (!/^mongodb:\/\/127\.0\.0\.1:\d+$/.test(uri)) throw new Error('Use disposable loopback MongoDB.');
await mongoose.connect(uri, { dbName: 'inframind_test_' + randomUUID().replaceAll('-', '') });
const email = 'controlled@example.test';
const password = randomUUID();
const config = readConfig({});
const server = createApp(config).listen(0, '127.0.0.1');
const original = globalThis.fetch;
try {
  await once(server, 'listening');
  await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: email, INFRAMIND_ADMIN_PASSWORD: password });
  const origin = 'http://127.0.0.1:' + server.address().port;
  Object.assign(process.env, { INFRAMIND_CONTROLLED: "1", INFRAMIND_REPLAY_ORIGIN: origin, INFRAMIND_REPLAY_EMAIL: email, INFRAMIND_REPLAY_PASSWORD: password });
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin === origin) return original(input, options);
    if (url.origin === config.ollama) {
      if (url.pathname === '/api/embed') return Response.json({ embeddings: JSON.parse(options.body).input.map(() => [1,0]) });
      return new Response(JSON.stringify({ message: { content: '{"lines":[1]}' }, done: true }) + '\n');
    }
    if (url.hostname === 'geocoding-api.open-meteo.com') return Response.json({ results: [] });
    if (url.hostname === 'en.wikipedia.org') return Response.json({ batchcomplete: true });
    throw new Error('Unexpected outbound request');
  };
  await import('./replay.mjs');
} finally {
  globalThis.fetch = original;
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
