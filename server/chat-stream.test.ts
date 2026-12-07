import test from 'node:test';
import assert from 'node:assert/strict';
import { streamChat } from '../client/src/api.js';

test('a terminal browser stream event finishes even if the underlying stream is slow to cancel', { timeout: 2000 }, async t => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"done","state":"insufficient"}\n\n'));
    },
    cancel() {
      return new Promise<void>(() => {});
    },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream));
  const events: string[] = [];
  await streamChat({ question: 'Synthetic request' }, new AbortController().signal, event => { events.push(event.type); });
  assert.deepEqual(events, ['done']);
});

test('browser stream treats EOF without a terminal event as a failed answer', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('data: {"type":"sources","sources":[]}\n\n'));
  const events: string[] = [];
  await assert.rejects(streamChat(
    { question: 'Synthetic request' }, new AbortController().signal, event => { events.push(event.type); },
  ), /before the answer finished/);
  assert.deepEqual(events, ['sources']);
});
