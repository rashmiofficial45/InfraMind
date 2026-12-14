import test from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError, indexFile } from '../client/src/api.js';

test('unreachable backend gives a clear message instead of Failed to fetch', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(api('/auth/login'), error =>
    error instanceof ApiError && /can.t reach the InfraMind server/i.test(error.message));
});

test('a rejected password retains the server message', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Email or password is incorrect.' }, { status: 401 }));
  await assert.rejects(api('/auth/login'), { status: 401, message: 'Email or password is incorrect.' });
});

test('an upstream outage page is reported as a connectivity problem', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Bad gateway', { status: 502 }));
  await assert.rejects(api('/auth/login'), error =>
    error instanceof ApiError && error.status === 502 && /can.t reach the InfraMind server/i.test(error.message));
});

test('a server failure exposes the request ID for support', async t => {
  const requestId = '91f88a38-a5c1-4894-933d-96b8eb08e776';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Ollama timed out.' }, {
    status: 503, headers: { 'X-Request-Id': requestId },
  }));
  await assert.rejects(api('/chat'), { status: 503, message: `Ollama timed out. Request ID ${requestId}.` });
});

test('upload progress and a split UTF-8 record survive arbitrary frame boundaries', async t => {
  const bytes = new TextEncoder().encode([
    '{"type":"progress","completed":8,"total":12}', '{"type":"heartbeat"}',
    '{"type":"done","record":{"_id":"doc","title":"Résumé"}}', '',
  ].join('\n'));
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'application/x-ndjson' } }));
  const updates: number[][] = [];
  const result = await indexFile('/files', new FormData(), new AbortController().signal,
    (done,total) => updates.push([done,total]));
  assert.deepEqual(updates, [[8,12]]);
  assert.deepEqual(result, {_id:'doc',title:'Résumé'});
});

test('progress reaching 100 percent without a final publication record is a failure', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"type":"progress","completed":1,"total":1}\n',
    {headers:{'Content-Type':'application/x-ndjson'}}));
  await assert.rejects(indexFile('/files', new FormData(), new AbortController().signal, () => {}), /interrupted/);
});
