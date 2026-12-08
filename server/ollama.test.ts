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

test('the inference deadline applies after upstream headers have arrived', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, options: RequestInit) => new Response(new ReadableStream({
    start(controller) {
      options.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true });
    },
  })));
  const ollama = new Ollama(readConfig({ AI_TIMEOUT_MS: '1000' }));
  const keepTestAlive = setTimeout(() => {}, 2000);
  try {
    await assert.rejects(ollama.generate('', async () => {}, new AbortController().signal),
      { status: 503, code: 'OLLAMA_TIMEOUT' });
  } finally {
    clearTimeout(keepTestAlive);
  }
});

test('Ollama usage includes prompt and generated tokens when provided', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"done":true,"prompt_eval_count":23,"eval_count":4}\n'));
  const result = await new Ollama(readConfig({})).generate('', async () => {}, new AbortController().signal);
  assert.equal(result.promptTokens, 23);
  assert.equal(result.tokens, 4);
});

test('generation retries one provider availability failure before any answer is consumed', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts === 1) return new Response('restarting', { status: 503 });
    return new Response('{"message":{"content":"answer"}}\n{"done":true}\n');
  });
  const output: string[] = [];
  await new Ollama(readConfig({})).generate('', async text => { output.push(text); }, new AbortController().signal);
  assert.deepEqual(output, ['answer']);
  assert.equal(attempts, 2);
});

test('the inference slot is released after failure', async () => {
  const ollama = new Ollama(readConfig({ AI_QUEUE_LIMIT: '0' }));
  await assert.rejects(ollama.exclusive(async () => {
    assert.equal(ollama.busy, true);
    await assert.rejects(ollama.exclusive(async () => {}), { status: 429 });
    throw new Error('interrupted');
  }), /interrupted/);
  assert.equal(ollama.busy, false);
  assert.equal(await ollama.exclusive(async () => 42), 42);
});

test('the queue removes a cancelled waiter and admits the next waiter in order', async () => {
  const ai = new Ollama(readConfig({ AI_QUEUE_LIMIT: '2' }));
  let release!: () => void;
  const blocker = ai.exclusive(() => new Promise<void>(resolve => { release = resolve; }));
  const abort = new AbortController();
  const discarded = ai.exclusive(async () => assert.fail('Cancelled work was started.'), abort.signal);
  const completed = ai.exclusive(async () => 'next');
  await assert.rejects(ai.exclusive(async () => {}), { status: 429 });
  abort.abort();
  await assert.rejects(discarded, { name: 'AbortError' });
  release();
  await blocker;
  assert.equal(await completed, 'next');
  assert.equal(ai.busy, false);
});
