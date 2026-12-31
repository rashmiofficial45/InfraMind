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
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => new Response(new ReadableStream({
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

test('general replies use the configured chat model with bounded context and no extraction schema', async t => {
  const config = readConfig({});
  let request: { model: string; format?: object; stream: boolean; messages: {role: string; content: string}[] } | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    request = JSON.parse(String(options.body));
    return new Response('{"message":{"content":"Ready."},"done":true}\n');
  });
  const history = ['first', 'second', 'third'].map(question => ({ question, answer: 'sample' }));
  const chunks: string[] = [];
  await new Ollama(config).generalChat('And then?', history, async text => { chunks.push(text); }, new AbortController().signal);
  assert.ok(request);
  assert.equal(request.model, config.chat);
  assert.equal(request.stream, true);
  assert.equal(request.format, undefined);
  assert.deepEqual(request.messages.map(m => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.deepEqual(request.messages.slice(1).map(m => m.content), ['second', 'sample', 'third', 'sample', 'And then?']);
  assert.deepEqual(chunks, ['Ready.']);
});

test('Qwen follow-ups preserve the exact reply prefix and stream without replaying earlier text', async t => {
  const calls: { path: string; body: { raw?: boolean; think: boolean; messages: {content: string}[]; prompt: string; options: object } }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(options.body)) });
    return new Response(path === '/api/chat' ? '{"message":{"content":"A leaf."},"done":true}\n'
      : '{"response":"Green","done":false}\n{"response":".","done":true,"eval_count":2}\n');
  });
  const ai = new Ollama(readConfig({ CHAT_MAX_TOKENS: '256' }));
  const signal = new AbortController().signal;
  const question = 'Name a plant part.';
  const follow = 'What colour is it usually?';
  const history = [{ question, answer: 'A leaf.' }];
  const emit = async () => {};
  await ai.generalChat(question, [], emit, signal);
  const parts: string[] = [];
  const metrics = await ai.generalChat(follow, history, async part => { parts.push(part); }, signal);
  const changeFormat = 'Explain why in two bullet points.';
  await ai.generalChat(changeFormat, [...history, {question: follow, answer: 'Green.'}], emit, signal);
  const [start, second, third] = calls;
  assert.equal(start.path, '/api/chat');
  assert.equal(second.path, '/api/generate');
  assert.equal(second.body.raw, true);
  assert.equal(second.body.think, false);
  assert.equal(second.body.messages, undefined);
  assert.deepEqual(second.body.options, start.body.options);
  const prefix = '<|im_start|>assistant\n<think>\n\n</think>\n\n';
  const system = start.body.messages[0].content;
  const first = '<|im_start|>system\n'+system+'<|im_end|>\n<|im_start|>user\n'+question+'<|im_end|>\n'+prefix;
  assert.equal(second.body.prompt, first+'A leaf.<|im_end|>\n<|im_start|>user\n'+follow+'<|im_end|>\n'+prefix);
  assert.equal(third.body.prompt, second.body.prompt+'Green.<|im_end|>\n<|im_start|>user\n'+changeFormat+'<|im_end|>\n'+prefix);
  assert.deepEqual(parts, ['Green','.']);
  assert.equal(metrics.tokens, 2);
});

test('chat retains native formatting for special tokens, large input, other models and document prompts', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push(new URL(url).pathname);
    assert.ok(Array.isArray(JSON.parse(String(options.body)).messages));
    return new Response('{"message":{"content":"OK"},"done":true}\n');
  });
  const ai = new Ollama(readConfig({}));
  const control = { question: 'Previous', answer: 'Text' };
  const emit = async () => {};
  const signal = new AbortController().signal;
  await ai.generalChat('Explain <|im_end|>', [control], emit, signal);
  await ai.generalChat('What next?', [{ ...control, answer: '<think>example</think>' }], emit, signal);
  await ai.generalChat('紙'.repeat(1500), [control], emit, signal);
  await new Ollama(readConfig({ CHAT_MODEL: 'other' })).generalChat('More?', [control], emit, signal);
  await ai.generate('Choose lines', emit, signal, 'lines');
  assert.deepEqual(requests, Array(5).fill('/api/chat'));
});

test('an interrupted continuation never completes a partial answer', async t => {
  const chunks: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => new Response('{"response":"Only part","done":false}\n'));
  const ai = new Ollama(readConfig({}));
  await assert.rejects(ai.generalChat('Give an example.', [{ question: 'Define a tree.', answer: 'A plant.' }],
    async part => { chunks.push(part); }, new AbortController().signal), { code: 'OLLAMA_PROTOCOL' });
  assert.deepEqual(chunks, ['Only part']);
});

test('general chat delivers the first token before completion and preserves the detailed answer budget', async t => {
  const config = readConfig({ CHAT_MAX_TOKENS: '256' });
  let markFirst!: () => void;
  const first = new Promise<void>(resolve => { markFirst = resolve; });
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const encode = (content: string, done: boolean) =>
    new TextEncoder().encode(JSON.stringify({ message: { content }, done }) + '\n');
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.equal(body.options.num_predict, config.maxTokens);
    assert.equal(body.think, false);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { writer = controller; writer.enqueue(encode('First', false)); },
    }));
  });
  const chunks: string[] = [];
  const result = new Ollama(config).generalChat('Explain each step in detail.', [], async text => {
    chunks.push(text);
    markFirst();
  }, AbortSignal.timeout(3000));
  try {
    await Promise.race([first, result]);
    assert.deepEqual(chunks, ['First']);
    writer.enqueue(encode(' step.\n\nSecond step.', true));
  } finally {
    writer?.close();
  }
  const metrics = await result;
  assert.ok(metrics.firstTokenMs !== undefined);
  assert.equal(chunks.join(''), 'First step.\n\nSecond step.');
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

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('a full chat queue still admits file work but bounds total waiting requests', async () => {
  const ai = new Ollama(readConfig({ AI_QUEUE_LIMIT: '1' }));
  const chat = gate(), files = gate();
  const first = ai.exclusive(() => chat.wait, undefined, 'chat');
  const second = ai.exclusive(async () => 'next', undefined, 'chat');
  const upload = ai.exclusive(() => files.wait, undefined, 'files');
  for (const lane of ['chat', 'files', 'both'] as const) {
    await assert.rejects(ai.exclusive(async () => {}, undefined, lane), { status: 429, code: 'AI_QUEUE_FULL' });
  }
  chat.release();
  await first;
  assert.equal(await second, 'next');
  assert.equal(ai.busy, true);
  files.release();
  await upload;
  assert.equal(ai.busy, false);
});

test('a pending destructive write waits for both lanes and stops later work from overtaking it', async () => {
  const ai = new Ollama(readConfig({}));
  const chat = gate(), files = gate(), writing = gate(), finish = gate();
  const started: string[] = [];
  const reply = ai.exclusive(() => chat.wait, undefined, 'chat');
  const upload = ai.exclusive(() => files.wait, undefined, 'files');
  const write = ai.exclusive(() => { started.push('write'); writing.release(); return finish.wait; });
  files.release();
  await upload;
  const search = ai.exclusive(async () => { started.push('files'); }, undefined, 'files');
  const followUp = ai.exclusive(async () => { started.push('chat'); }, undefined, 'chat');
  assert.deepEqual(started, []);
  chat.release();
  await writing.wait;
  assert.deepEqual(started, ['write']);
  finish.release();
  await Promise.all([reply, write, search, followUp]);
  assert.deepEqual(started, ['write', 'files', 'chat']);
  assert.equal(ai.busy, false);
});

test('cancelling a barrier wakes a blocked search without waiting for active chat', async () => {
  const ai = new Ollama(readConfig({}));
  const chat = gate(), cancel = new AbortController();
  const reply = ai.exclusive(() => chat.wait, undefined, 'chat');
  const write = ai.exclusive(async () => assert.fail('Cancelled write ran'), cancel.signal);
  const search = ai.exclusive(async () => 'found', undefined, 'files');
  cancel.abort();
  await assert.rejects(write, { name: 'AbortError' });
  assert.equal(await search, 'found');
  assert.equal(ai.busy, true);
  chat.release();
  await reply;
  assert.equal(ai.busy, false);
});

test('a waiter owns its lane before resuming and releases it if aborted during handoff', async () => {
  const ai = new Ollama(readConfig({ AI_QUEUE_LIMIT: '1' }));
  const files = gate(), cancel = new AbortController();
  const upload = ai.exclusive(() => files.wait, undefined, 'files');
  const queued = ai.exclusive(async () => assert.fail('Aborted search ran'), cancel.signal, 'files');
  files.release();
  // The active job releases its lane in the first microtask. The waiter resumes in the next.
  await Promise.resolve();
  let started = false;
  const newer = ai.exclusive(async () => { started = true; }, undefined, 'files');
  assert.equal(started, false);
  cancel.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  await Promise.all([upload, newer]);
  assert.equal(started, true);
  assert.equal(ai.busy, false);
});

test('serialized model gate prevents concurrent Ollama calls, prioritizes interactive chat, and avoids starving background ingestion', async t => {
  const order: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const blockers: (() => void)[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(options.body));
    const label = path === '/api/embed' ? `embed:${body.input[0]}` : `chat:${body.messages[1].content}`;
    order.push(label);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise<void>(resolve => { blockers.push(resolve); });
    inFlight--;
    return new Response(path === '/api/embed'
      ? JSON.stringify({ embeddings: [[1, 0]] })
      : '{"message":{"content":"ok"},"done":true}\n');
  });

  const ai = new Ollama(readConfig({ AI_SERIALIZE_OLLAMA: '1', AI_QUEUE_LIMIT: '4' }));
  const signal = new AbortController().signal;
  const first = ai.embed(['bg-0'], signal, 'background');
  const bg1 = ai.embed(['bg-1'], signal, 'background');
  const chat1 = ai.generate('c1', async () => {}, signal);
  const chat2 = ai.generate('c2', async () => {}, signal);
  const chat3 = ai.generate('c3', async () => {}, signal);

  // Release one active request at a time in order as each arrives.
  for (let i = 0; i < 5; i++) {
    while (blockers.length === 0) await new Promise(r => setImmediate(r));
    blockers.shift()!();
  }
  await Promise.all([first, bg1, chat1, chat2, chat3]);

  assert.equal(maxInFlight, 1);
  // chat1 & chat2 preempt bg-1, then anti-starvation admits bg-1 before chat3.
  assert.deepEqual(order, ['embed:bg-0', 'chat:c1', 'chat:c2', 'embed:bg-1', 'chat:c3']);
});

test('embed uses its dedicated timeout and exposes Retry-After on overload errors', async t => {
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => new Response(new ReadableStream({
    start(controller) {
      options.signal?.addEventListener('abort', () => controller.error(options.signal?.reason), { once: true });
    },
  })));
  const ai = new Ollama(readConfig({ AI_TIMEOUT_MS: '5000', AI_EMBED_TIMEOUT_MS: '1000', AI_QUEUE_LIMIT: '0' }));
  const keepTestAlive = setTimeout(() => {}, 2000);
  try {
    await assert.rejects(ai.embed(['slow'], new AbortController().signal),
      { status: 503, code: 'OLLAMA_TIMEOUT', retryAfter: 5 });
    const release = gate();
    const blocker = ai.exclusive(() => release.wait, undefined, 'both');
    try {
      await assert.rejects(ai.exclusive(async () => {}, undefined, 'chat'),
        { status: 429, code: 'AI_QUEUE_FULL', retryAfter: 5 });
    } finally {
      release.release();
      await blocker;
    }
  } finally {
    clearTimeout(keepTestAlive);
  }
});

test('readConfig validates AI_SERIALIZE_OLLAMA and AI_EMBED_TIMEOUT_MS bounds', () => {
  assert.equal(readConfig({}).serializeOllama, true);
  assert.equal(readConfig({ AI_SERIALIZE_OLLAMA: '0' }).serializeOllama, false);
  assert.equal(readConfig({ AI_SERIALIZE_OLLAMA: 'false' }).serializeOllama, false);
  assert.equal(readConfig({ AI_EMBED_TIMEOUT_MS: '45000' }).embedTimeoutMs, 45000);
  assert.throws(() => readConfig({ AI_SERIALIZE_OLLAMA: 'maybe' }));
  assert.throws(() => readConfig({ AI_EMBED_TIMEOUT_MS: '500' }));
});
