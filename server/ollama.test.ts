import test from 'node:test';
import assert from 'node:assert/strict';
import { Ollama, readNdjson } from './ollama.js';
import { readConfig } from './config.js';

test('NDJSON keeps split UTF-8 characters and reads the final unterminated frame', async () => {
  const bytes = new TextEncoder().encode('{"stage":"café"}\n{"done":true}');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 14));
      controller.enqueue(bytes.slice(14));
      controller.close();
    },
  });
  const frames = [];
  for await (const frame of readNdjson(stream)) frames.push(frame);
  assert.deepEqual(frames, [{ stage: 'café' }, { done: true }]);
});

test('NDJSON rejects malformed frames instead of silently claiming success', async () => {
  const stream = new Response('{"status":\n').body!;
  await assert.rejects(async () => {
    for await (const _frame of readNdjson(stream)) { /* Consume the stream. */ }
  }, SyntaxError);
});

test('an incomplete Ollama stream rejects generation without a terminal done frame', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"done":false}\n'));
  const ollama = new Ollama(readConfig({}));
  await assert.rejects(ollama.generate('', async () => {}, new AbortController().signal), /before generation finished/);
});

test('the inference slot is released after failure', async () => {
  const ollama = new Ollama(readConfig({}));
  await assert.rejects(ollama.exclusive(async () => {
    assert.equal(ollama.busy, true);
    await assert.rejects(ollama.exclusive(async () => {}), { status: 429 });
    throw new Error('interrupted');
  }), /interrupted/);
  assert.equal(ollama.busy, false);
  assert.equal(await ollama.exclusive(async () => 42), 42);
});
