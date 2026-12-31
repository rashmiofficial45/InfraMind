import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import {
  clearAccountDrafts,
  createDraftStore,
  draftScopeKey,
  type StorageLike,
} from '../client/src/chat-drafts.js';
import {
  createSyncBus,
  parseSyncEvent,
  type SyncEvent,
  type SyncTransport,
} from '../client/src/cross-tab-sync.js';
import { dedupeFiles, filesSignature, jobActive, jobsSettled } from '../client/src/upload-jobs.js';
import { readConfig } from './config.js';
import { Ollama } from './ollama.js';
import type { DocumentProgressRecord, DocumentRecord } from '../shared/contracts.js';

function memoryStorage(backing = new Map<string, string>()): StorageLike & { backing: Map<string, string> } {
  return {
    backing,
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => {
      if (value === null) backing.delete(key);
      else backing.set(key, value);
    },
  };
}

function fakeBusTransport(): SyncTransport & { emitRaw: (event: SyncEvent) => void; activeSubs: () => number } {
  const subs = new Set<(event: SyncEvent) => void>();
  return {
    post(event) {
      // Simulate cross-tab broadcast (sender dedupes via nonce).
      for (const sub of subs) sub(event);
    },
    subscribe(handler) {
      subs.add(handler);
      return () => { subs.delete(handler); };
    },
    emitRaw(event) {
      for (const sub of subs) sub(event);
    },
    activeSubs: () => subs.size,
  };
}

const SPACE_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const SPACE_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const CHAT_1 = '111111111111111111111111';
const CHAT_2 = '222222222222222222222222';
const FILE_1 = 'f11111111111111111111111';
const FILE_2 = 'f22222222222222222222222';

test('draft store preserves text and file tags across rapid switching and simulated page refreshes', () => {
  const storage = memoryStorage();
  const store1 = createDraftStore('acct-1', storage);
  const k1 = draftScopeKey(SPACE_A, CHAT_1);
  const k2 = draftScopeKey(SPACE_A, CHAT_2);
  const kNew = draftScopeKey(SPACE_A);

  store1.set(k1, { text: 'Who coordinates shifts?', fileId: FILE_1 });
  store1.set(k2, { text: 'Compare inspection times', fileId: FILE_2 });
  store1.set(kNew, { text: 'New question', fileId: FILE_1 });

  // Simulate rapid A -> B -> A -> new switching.
  assert.deepEqual(store1.get(k1)?.fileId, FILE_1);
  assert.deepEqual(store1.get(k2)?.fileId, FILE_2);
  assert.equal(store1.get(k1)?.text, 'Who coordinates shifts?');
  assert.equal(store1.get(kNew)?.fileId, FILE_1);

  // Simulate full browser reload: fresh store reads persisted sessionStorage.
  const reloaded = createDraftStore('acct-1', storage);
  assert.equal(reloaded.get(k1)?.text, 'Who coordinates shifts?');
  assert.equal(reloaded.get(k1)?.fileId, FILE_1);
  assert.equal(reloaded.get(k2)?.text, 'Compare inspection times');
  assert.equal(reloaded.get(k2)?.fileId, FILE_2);
  assert.equal(reloaded.get(kNew)?.text, 'New question');
  assert.equal(reloaded.get(kNew)?.fileId, FILE_1);

  // Empty text with a fileId is preserved; clearing both deletes the entry.
  reloaded.set(k1, { text: '', fileId: FILE_1 });
  assert.equal(reloaded.get(k1)?.fileId, FILE_1);
  reloaded.set(k1, { text: '', fileId: undefined });
  assert.equal(reloaded.get(k1), undefined);
});

test('draft store isolates accounts, spaces, and global chats and handles promotion safely', () => {
  const storage = memoryStorage();
  const acctA = createDraftStore('acct-a', storage);
  const acctB = createDraftStore('acct-b', storage);

  const spaceAChat = draftScopeKey(SPACE_A, CHAT_1);
  const spaceBChat = draftScopeKey(SPACE_B, CHAT_1);
  const globalKey = draftScopeKey(undefined, CHAT_1);

  acctA.set(spaceAChat, { text: 'Alpha draft', fileId: FILE_1 });
  acctA.set(globalKey, { text: 'Global draft', fileId: FILE_1 }); // fileId must be stripped for global
  assert.equal(acctA.get(globalKey)?.fileId, undefined);
  assert.equal(acctB.get(spaceAChat), undefined);

  // Cross-space promotion is rejected.
  acctA.promote(spaceAChat, spaceBChat, { keepFileId: true });
  assert.equal(acctA.get(spaceAChat)?.fileId, FILE_1);
  assert.equal(acctA.get(spaceBChat), undefined);

  // Same-space blank -> new conversation promotion clears blank draft and keeps fileId.
  const blankA = draftScopeKey(SPACE_A);
  const newChatKey = draftScopeKey(SPACE_A, CHAT_2);
  acctA.set(blankA, { text: 'First question', fileId: FILE_2 });
  acctA.promote(blankA, newChatKey, { clearText: true, keepFileId: true });
  assert.equal(acctA.get(blankA), undefined);
  assert.equal(acctA.get(newChatKey)?.text, '');
  assert.equal(acctA.get(newChatKey)?.fileId, FILE_2);

  // Clearing account A leaves account B intact.
  acctB.set(spaceBChat, { text: 'Beta draft', fileId: FILE_2 });
  clearAccountDrafts('acct-a', storage);
  assert.equal(createDraftStore('acct-a', storage).get(spaceAChat), undefined);
  assert.equal(createDraftStore('acct-b', storage).get(spaceBChat)?.text, 'Beta draft');
});

test('draft store handles deleted files safely and survives malformed or restricted storage', () => {
  const storage = memoryStorage();
  const store = createDraftStore('acct-1', storage);
  const emptyWithTag = draftScopeKey(SPACE_A, CHAT_1);
  const textWithTag = draftScopeKey(SPACE_A, CHAT_2);
  const otherSpaceEmpty = draftScopeKey(SPACE_B);

  store.set(emptyWithTag, { text: '   ', fileId: FILE_1 });
  store.set(textWithTag, { text: 'Do not silently broaden this', fileId: FILE_1 });
  store.set(otherSpaceEmpty, { text: '', fileId: FILE_1 });

  const cleared = store.clearDeletedFileFromEmptyDrafts(FILE_1, SPACE_A);
  assert.deepEqual(cleared, [emptyWithTag]);
  assert.equal(store.get(emptyWithTag), undefined);
  assert.equal(store.get(textWithTag)?.fileId, FILE_1, 'non-empty draft stays locked for user resolution');
  assert.equal(store.get(otherSpaceEmpty)?.fileId, FILE_1, 'other space unaffected');

  // Malformed JSON and invalid fields are ignored safely.
  storage.setItem('inframind-chat-drafts-v1:bad', '{not-json');
  assert.equal(createDraftStore('bad', storage).get(emptyWithTag), undefined);
  assert.equal(storage.getItem('inframind-chat-drafts-v1:bad'), null);

  storage.setItem('inframind-chat-drafts-v1:dirty', JSON.stringify({
    'invalid-key': { text: 'nope', fileId: FILE_1, updatedAt: 1 },
    [emptyWithTag]: { text: 'ok', fileId: 'not-an-id', updatedAt: 2 },
  }));
  const dirty = createDraftStore('dirty', storage);
  assert.equal(dirty.get(emptyWithTag)?.text, 'ok');
  assert.equal(dirty.get(emptyWithTag)?.fileId, undefined);
});

test('cross-tab sync isolates accounts, strips private fields, deduplicates nonces, and cleans up', () => {
  const transport = fakeBusTransport();
  const bus = createSyncBus(transport);
  const seenA: SyncEvent[] = [];
  const seenB: SyncEvent[] = [];
  const unsubA = bus.subscribe('acct-a', e => seenA.push(e));
  const unsubB = bus.subscribe('acct-b', e => seenB.push(e));

  bus.publishConversation('acct-a', 'pinned', CHAT_1, SPACE_A);
  bus.publishSpaceFiles('acct-a', SPACE_A);
  // Sender should not see its own published events (deduped by nonce even if transport loops back).
  assert.equal(seenA.length, 0);
  assert.equal(seenB.length, 0);

  // Remote event from another tab arrives for acct-a only.
  const remote = parseSyncEvent({
    kind: 'conversation',
    action: 'renamed',
    accountId: 'acct-a',
    conversationId: CHAT_1,
    spaceId: SPACE_A,
    title: 'SECRET TITLE MUST BE DROPPED',
    text: 'SECRET BODY MUST BE DROPPED',
    at: Date.now(),
    nonce: 'remote-nonce-0001',
  })!;
  assert.ok(remote);
  assert.equal('title' in remote, false);
  assert.equal('text' in remote, false);
  transport.emitRaw(remote);
  transport.emitRaw(remote); // Duplicate delivery must be ignored.
  assert.equal(seenA.length, 1);
  assert.equal(seenA[0].kind === 'conversation' && seenA[0].action, 'renamed');
  assert.equal(seenB.length, 0);

  // Malformed payloads are rejected.
  assert.equal(parseSyncEvent({ kind: 'conversation', action: 'evil', accountId: 'acct-a', at: 1, nonce: 'abcd' }), null);
  assert.equal(parseSyncEvent({ kind: 'conversation', action: 'pinned', accountId: '', at: 1, nonce: 'abcd' }), null);

  unsubA();
  assert.equal(transport.activeSubs(), 1);
  unsubB();
  assert.equal(transport.activeSubs(), 0);
});

test('file list helpers deduplicate rows, detect signature changes, and track active reindexing jobs', () => {
  const row = (id: string, extra: Partial<DocumentRecord> = {}): DocumentRecord => ({
    _id: id, title: 'Rill.pdf', parts: 3, embeddingModel: 'm', createdAt: '2026-12-30T00:00:00Z', indexState: 'current', ...extra,
  });
  const deduped = dedupeFiles([row(FILE_1), row(FILE_1, { title: 'Duplicate' }), row(FILE_2)]);
  assert.deepEqual(deduped.map(f => f._id), [FILE_1, FILE_2]);
  assert.equal(deduped[0].title, 'Rill.pdf');

  assert.equal(filesSignature([row(FILE_1)]), filesSignature([row(FILE_1)]));
  assert.notEqual(filesSignature([row(FILE_1)]), filesSignature([row(FILE_1, { indexState: 'reindexing' })]));

  const reindexingJob = { _id: FILE_1, title: 'Rill.pdf', status: 'ready', reindexing: true, parts: 3 } as DocumentProgressRecord;
  const plainReady = { _id: FILE_1, title: 'Rill.pdf', status: 'ready', parts: 3 } as DocumentProgressRecord;
  assert.equal(jobActive(reindexingJob), true);
  assert.equal(jobActive(plainReady), false);
  assert.equal(jobsSettled(new Set([FILE_1]), [plainReady]), true);
  assert.equal(jobsSettled(new Set([FILE_1]), [reindexingJob]), false);
});

test('Ollama.exclusive triggers onQueued only when waiting and captures gateway queue wait header', async t => {
  const ai = new Ollama(readConfig({ AI_QUEUE_LIMIT: '1', OLLAMA_URL: 'http://127.0.0.1:1' }));
  let queuedCalls = 0;
  let immediateQueued = 0;
  let releaseFirst!: () => void;
  const firstStarted = new Promise<void>(resolve => {
    void ai.exclusive(async () => {
      resolve();
      await new Promise<void>(r => { releaseFirst = r; });
    }, undefined, 'chat', () => { immediateQueued++; });
  });
  await firstStarted;
  assert.equal(immediateQueued, 0);

  const second = ai.exclusive(async () => 'done', undefined, 'chat', () => { queuedCalls++; });
  assert.equal(queuedCalls, 1);
  // Queue limit is 1; a 3rd waiter rejects with 429 WITHOUT invoking onQueued.
  await assert.rejects(
    ai.exclusive(async () => 'full', undefined, 'chat', () => { queuedCalls++; }),
    { status: 429, code: 'AI_QUEUE_FULL' },
  );
  assert.equal(queuedCalls, 1);
  releaseFirst();
  assert.equal(await second, 'done');

  // Verify X-InfraMind-Queue-Wait-Ms is surfaced on GenerationMetrics.
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson',
      'X-InfraMind-Queue-Wait-Ms': '142',
    });
    res.end(JSON.stringify({ message: { content: '{"lines":[1]}' }, done: true, prompt_eval_count: 100, eval_count: 5, done_reason: 'stop' }) + '\n');
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => srv.close());
  const { port } = srv.address() as import('node:net').AddressInfo;
  const client = new Ollama(readConfig({ OLLAMA_URL: `http://127.0.0.1:${port}` }));
  const metrics = await client.generate('prompt', async () => {}, new AbortController().signal, 'lines', { lineCount: 2, maxLineId: 2 });
  assert.equal(metrics.gatewayQueueMs, 142);
  assert.equal(metrics.promptTokens, 100);
  assert.equal(metrics.tokens, 5);
});

test('Ollama drains trailing EOF after done frame so gateway never triggers a spurious cancelCooldown', async t => {
  const { createGateway } = await import('../gateway/server.js');
  const { readGatewayConfig } = await import('../gateway/config.js');
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { content: '{"lines":[1]}' }, done: true, prompt_eval_count: 42, eval_count: 4, done_reason: 'stop' }) + '\n');
    // Delay EOF by 25ms to mimic Ollama flushing the HTTP chunked trailer after done:true.
    setTimeout(() => res.end(), 25);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upPort = (upstream.address() as import('node:net').AddressInfo).port;
  const gw = createGateway(readGatewayConfig({
    GATEWAY_UPSTREAM_URL: `http://127.0.0.1:${upPort}`,
    GATEWAY_STARTUP_COOLDOWN_MS: '0',
    GATEWAY_CANCEL_COOLDOWN_MS: '2500',
  }));
  gw.server.listen(0, '127.0.0.1');
  await once(gw.server, 'listening');
  const gwPort = (gw.server.address() as import('node:net').AddressInfo).port;
  t.after(async () => {
    await gw.shutdown();
    upstream.close();
  });
  const client = new Ollama(readConfig({ OLLAMA_URL: `http://127.0.0.1:${gwPort}`, AI_SERIALIZE_OLLAMA: '0' }));
  const m1 = await client.generate('p1', async () => {}, new AbortController().signal, 'lines', { lineCount: 2, maxLineId: 2 });
  assert.equal(m1.promptTokens, 42);
  const t0 = performance.now();
  const m2 = await client.generate('p2', async () => {}, new AbortController().signal, 'lines', { lineCount: 2, maxLineId: 2 });
  assert.equal(m2.gatewayQueueMs, 0);
  assert.ok(performance.now() - t0 < 500, 'second request must not wait for a 2.5s cancelCooldown');
  const snap = gw.metricsSnapshot() as { counters: { completed: number; cancelled: number; cancelCooldowns: number } };
  assert.equal(snap.counters.completed, 2);
  assert.equal(snap.counters.cancelled, 0);
  assert.equal(snap.counters.cancelCooldowns, 0);
});
