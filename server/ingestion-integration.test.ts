import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { bootstrapAdmin } from './auth.js';
import { HttpError, readConfig, type Config } from './config.js';
import { currentIndexVersion } from './document-index.js';
import { buildIngestionJobId } from './ingestion-cas.js';
import { createQueueRedisConnection, IngestionQueueProducer } from './ingestion-queue.js';
import { IngestionWorkerRuntime } from './ingestion-worker.js';
import { Chunk, Document, Session, SpaceChunk, SpaceFile, User } from './models.js';
import type { Ollama } from './ollama.js';

// These tests run the real BullMQ queue, the real worker and the real HTTP routes. Only the
// embedding model is replaced. Both servers must be disposable: the suite writes to them freely.
const mongoUri = process.env.INFRAMIND_TEST_MONGODB_URI;
const redisUrl = process.env.INFRAMIND_TEST_REDIS_QUEUE_URL;
const password = 'synthetic-ingestion-test-password';

type Embed = (texts: string[], signal?: AbortSignal, priority?: string) => Promise<number[][]>;
const vectors: Embed = async texts => texts.map(() => [1, 0]);

// One passage per heading, so 20 sections need three embedding batches of eight.
const runbook = (name: string, sections = 20) => Array.from({ length: sections }, (_, i) =>
  `# ${name} section ${i + 1}\n\n${`The ${name} service number ${i + 1} restarts after ${i + 10} seconds of silence. `.repeat(6)}`).join('\n\n');

function pdf(lines: string[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${lines.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...lines.flatMap((text, i) => {
      const code = `BT /F1 11 Tf 52 740 Td (${text}) Tj ET`;
      return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${code.length} >>\nstream\n${code}\nendstream`];
    }),
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${value}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) body += `${String(at).padStart(10, '0')} 00000 n \n`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function until<T>(label: string, read: () => Promise<T | null | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${label}`);
    await pause(25);
  }
}

test('background ingestion runs through the real queue, worker and API', {
  skip: (!mongoUri || !redisUrl) && 'Set INFRAMIND_TEST_MONGODB_URI and INFRAMIND_TEST_REDIS_QUEUE_URL to disposable servers.',
}, async t => {
  const dbName = 'inframind_ingestion_' + randomUUID().replaceAll('-', '');
  await mongoose.connect(mongoUri!, { dbName, serverSelectionTimeoutMS: 5000 });
  t.after(async () => {
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  await Promise.all([User.init(), Session.init(), Document.init(), Chunk.init(), SpaceFile.init(), SpaceChunk.init()]);
  await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: 'admin@example.test', INFRAMIND_ADMIN_PASSWORD: password });

  const settings = (extra: Record<string, string> = {}): Config => readConfig({
    OLLAMA_URL: 'http://127.0.0.1:1', QUEUE_ENABLED: '1', REDIS_QUEUE_URL: redisUrl,
    REDIS_QUEUE_USERNAME: process.env.INFRAMIND_TEST_REDIS_QUEUE_USERNAME,
    REDIS_QUEUE_PASSWORD: process.env.INFRAMIND_TEST_REDIS_QUEUE_PASSWORD,
    // A private queue per case keeps one case's worker away from another case's jobs.
    INGESTION_QUEUE_NAME: 'test-' + randomUUID(), INGESTION_BACKOFF_MS: '200', ...extra,
  });

  type Bench = Awaited<ReturnType<typeof bench>>;
  async function bench(c: { after(fn: () => Promise<void>): void }, options: { env?: Record<string, string>; queueUrl?: string } = {}) {
    const config = settings(options.env);
    const producer = new IngestionQueueProducer(options.queueUrl ? { ...config, redisQueueUrl: options.queueUrl } : config);
    await producer.connect();
    const server = createApp(config, { ingestionQueue: producer }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}/api`;
    const login = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const workers: IngestionWorkerRuntime[] = [];
    const call = async (path: string, method = 'GET', data?: object | FormData) => {
      const form = data instanceof FormData;
      const response = await fetch(base + path, {
        method, headers: { cookie, ...(data && !form ? { 'content-type': 'application/json' } : {}) },
        body: form ? data : data ? JSON.stringify(data) : undefined,
      });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    const worker = (embed: Embed = vectors, overrides: Partial<Config> = {}) => {
      const runtime = new IngestionWorkerRuntime({ ...config, ...overrides }, { embed } as unknown as Ollama);
      workers.push(runtime);
      return runtime;
    };
    const upload = async (title: string, text: string) => {
      const response = await call('/documents', 'POST', { title, text });
      assert.equal(response.status, 202, JSON.stringify(response.body));
      return response.body as { documentId: string; jobId: string; generation: number; status: string; enqueueState: string };
    };
    c.after(async () => {
      await Promise.all(workers.map(w => w.shutdown()));
      server.closeAllConnections();
      server.close();
      await producer.close();
    });
    return { config, producer, call, worker, upload };
  }
  const state = (id: string) => Document.findById(id).lean();
  const reaches = (id: string, status: string, timeoutMs?: number) => until(`${id} to become ${status}`, async () => {
    const doc = await state(id);
    return doc?.status === status && doc;
  }, timeoutMs);
  // A published document must expose exactly the passages it advertises, once each.
  async function assertPublished(id: string) {
    const doc = await state(id);
    assert.equal(doc?.status, 'ready');
    const chunks = await Chunk.find({ documentId: id }).sort({ part: 1 }).lean();
    assert.ok(chunks.length > 0);
    assert.deepEqual(chunks.map(c => c.part), chunks.map((_, i) => i + 1));
    assert.equal(chunks.length, doc!.parts);
    assert.ok(chunks.every(c => c.revision === doc!.activeRevision));
    return doc!;
  }
  // Pretend that a document last changed long ago without letting timestamps bump updatedAt.
  const age = (id: string, set: Record<string, unknown> = {}) => Document.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { updatedAt: new Date(Date.now() - 600_000), heartbeatAt: new Date(Date.now() - 600_000), ...set } });
  // Holds the embedding call until released, so a case can act while a job is mid-flight.
  function gate(from = 1) {
    let release!: () => void;
    let entered!: () => void;
    const opened = new Promise<void>(r => { release = r; });
    const reached = new Promise<void>(r => { entered = r; });
    let calls = 0;
    const embed: Embed = async texts => {
      if (++calls === from) { entered(); await opened; }
      return vectors(texts);
    };
    return { embed, reached, release };
  }

  await t.test('a PDF upload returns 202, is indexed by the worker and is not indexed twice', async c => {
    const b = await bench(c);
    const form = () => {
      const data = new FormData();
      data.set('file', new Blob([new Uint8Array(pdf(['First page index metadata.', 'The resolver cache refreshes every 28 seconds.']))]), 'cache.pdf');
      return data;
    };
    const accepted = await b.call('/documents', 'POST', form());
    assert.equal(accepted.status, 202);
    assert.equal(accepted.body.status, 'queued');
    const id = accepted.body.documentId;
    assert.equal(accepted.body.jobId, buildIngestionJobId(id, 1));
    assert.equal((await b.call('/documents')).body.some((d: { _id: string }) => d._id === id), false);
    const again = await b.call('/documents', 'POST', form());
    assert.equal(again.status, 202);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.documentId, id);

    // The queue carries identifiers only. File bytes and text stay in MongoDB.
    const redis = createQueueRedisConnection(b.config, 'producer');
    await redis.connect();
    const stored = JSON.stringify(await redis.hgetall(`im:bull:${b.config.queueName}:${accepted.body.jobId}`));
    await redis.quit();
    assert.match(stored, new RegExp(id));
    assert.doesNotMatch(stored, /resolver|%PDF|cache\.pdf/);

    const priorities: unknown[] = [];
    await b.worker(async (texts, _signal, priority) => { priorities.push(priority); return vectors(texts); }).start();
    await reaches(id, 'ready');
    const doc = await assertPublished(id);
    assert.equal(doc.pages, 2);
    assert.equal(doc.attempt, 1);
    assert.ok(priorities.length && priorities.every(p => p === 'background'));
    assert.deepEqual((await Chunk.find({ documentId: id }).sort({ part: 1 }).lean()).map(x => x.page), [1, 2]);
    assert.equal((await b.call('/documents')).body.some((d: { _id: string }) => d._id === id), true);
    const ready = await b.call('/documents', 'POST', form());
    assert.equal(ready.status, 200);
    assert.equal(ready.body.alreadyIndexed, true);
  });

  await t.test('a temporary embedding failure is shown as retrying and then recovers', async c => {
    const b = await bench(c);
    const { documentId: id } = await b.upload('Retry', runbook('retry'));
    const texts: string[] = [];
    let calls = 0;
    const w = b.worker(async input => {
      if (++calls === 2) throw new HttpError(503, 'Gateway busy', 'GATEWAY_BUSY');
      texts.push(...input);
      return vectors(input);
    });
    const seen = new Set<string>();
    await w.start();
    await until('retry to finish', async () => {
      const doc = await state(id);
      if (doc) seen.add(doc.status);
      return doc?.status === 'ready';
    });
    const doc = await assertPublished(id);
    assert.ok(seen.has('retrying'), `saw only ${[...seen].join(', ')}`);
    assert.equal(doc.attempt, 2);
    assert.equal(doc.lastErrorCode, undefined);
    assert.equal(new Set(texts).size, texts.length, 'finished batches are not embedded again');
    assert.equal(w.getMetrics().retried, 1);
  });

  await t.test('an unreadable PDF fails once, with a reason and no retries', async c => {
    const b = await bench(c);
    const data = new FormData();
    data.set('file', new Blob(['%PDF-1.4\nnot really a pdf']), 'broken.pdf');
    const { body } = await b.call('/documents', 'POST', data);
    const w = b.worker();
    await w.start();
    const doc = await reaches(body.documentId, 'failed');
    assert.equal(doc.attempt, 1);
    assert.match(doc.lastErrorMessage!, /Could not read the PDF/);
    await pause(500);
    assert.equal(w.getMetrics().processed, 1);
    assert.equal(await Chunk.countDocuments({ documentId: body.documentId }), 0);
  });

  await t.test('exhausted retries fail cleanly and a manual retry succeeds', async c => {
    const b = await bench(c, { env: { INGESTION_MAX_ATTEMPTS: '3' } });
    const { documentId: id } = await b.upload('Exhausted', runbook('exhausted'));
    let down = true;
    let calls = 0;
    const w = b.worker(async texts => {
      calls++;
      if (down && calls > 1) throw new HttpError(503, 'Model unavailable', 'OLLAMA_TIMEOUT');
      return vectors(texts);
    });
    await w.start();
    const failed = await reaches(id, 'failed', 15_000);
    assert.equal(failed.attempt, 3);
    assert.equal(failed.lastErrorCode, 'OLLAMA_TIMEOUT');
    // The worker records the failure first and removes the partial passages right after.
    await until('partial passages to be removed', async () => await Chunk.countDocuments({ documentId: id }) === 0, 5000);
    down = false;
    const retried = await b.call(`/documents/${id}/retry`, 'POST', {});
    assert.equal(retried.status, 202);
    assert.equal(retried.body.generation, 2);
    await reaches(id, 'ready');
    await assertPublished(id);
  });

  await t.test('the retry delay respects Retry-After from the gateway', async c => {
    const b = await bench(c);
    const { documentId: id } = await b.upload('Retry after', runbook('patience', 2));
    const at: number[] = [];
    await b.worker(async texts => {
      at.push(Date.now());
      if (at.length === 1) throw new HttpError(429, 'Slow down', 'GATEWAY_QUEUE_FULL', 2);
      return vectors(texts);
    }).start();
    await reaches(id, 'ready');
    assert.ok(at[1] - at[0] >= 1900, `retried after ${at[1] - at[0]} ms`);
  });

  await t.test('cancelling mid-job stops it, and a retry during the old run keeps every passage', async c => {
    const b = await bench(c);
    const { documentId: id } = await b.upload('Cancel', runbook('cancel'));
    const old = gate(2);
    const first = b.worker(old.embed);
    await first.start();
    await old.reached;
    assert.equal((await b.call(`/documents/${id}/cancel`, 'POST', {})).status, 200);
    assert.equal((await state(id))!.status, 'cancelled');
    assert.equal(await Chunk.countDocuments({ documentId: id }), 0);

    // A second worker finishes the retry while the first is still inside its old embedding call.
    assert.equal((await b.call(`/documents/${id}/retry`, 'POST', {})).status, 202);
    await b.worker().start();
    await reaches(id, 'ready');
    old.release();
    await until('the old run to stop', async () => first.getMetrics().activeJobs === 0);
    await assertPublished(id);
  });

  await t.test('cancelling without a retry leaves nothing behind', async c => {
    const b = await bench(c);
    const { documentId: id } = await b.upload('Cancel only', runbook('cancelonly'));
    const held = gate(2);
    const w = b.worker(held.embed);
    await w.start();
    await held.reached;
    await b.call(`/documents/${id}/cancel`, 'POST', {});
    held.release();
    await until('the run to stop', async () => w.getMetrics().activeJobs === 0);
    assert.equal((await state(id))!.status, 'cancelled');
    assert.equal(await Chunk.countDocuments({ documentId: id }), 0);
  });

  await t.test('deleting mid-job removes the document and its passages for good', async c => {
    const b = await bench(c);
    const { documentId: id } = await b.upload('Delete', runbook('delete'));
    const held = gate(2);
    const w = b.worker(held.embed);
    await w.start();
    await held.reached;
    assert.equal((await b.call(`/documents/${id}`, 'DELETE')).status, 204);
    held.release();
    await until('the run to stop', async () => w.getMetrics().activeJobs === 0);
    assert.equal(await state(id), null);
    assert.equal(await Chunk.countDocuments({ documentId: id }), 0);
  });

  await t.test('uploads made while the queue is down are stored and picked up later', async c => {
    const b = await bench(c, { queueUrl: 'redis://127.0.0.1:1/0' });
    const accepted = await b.upload('Outage', runbook('outage', 3));
    assert.equal(accepted.enqueueState, 'pending');
    assert.equal(accepted.status, 'uploaded');
    const w = b.worker();
    await w.start();
    await w.reconcile();
    await reaches(accepted.documentId, 'ready');
    await assertPublished(accepted.documentId);
  });

  await t.test('a queued job lost by Redis is queued again', async c => {
    const b = await bench(c);
    const { documentId: id, jobId } = await b.upload('Lost', runbook('lost', 3));
    assert.equal(await b.producer.removeJob(jobId), true);
    await age(id);
    const w = b.worker();
    await w.start();
    await w.reconcile();
    await reaches(id, 'ready');
    await assertPublished(id);
  });

  await t.test('a document abandoned mid-job with no queue entry is recovered', async c => {
    const b = await bench(c);
    const { documentId: id, jobId } = await b.upload('Abandoned', runbook('abandoned', 3));
    await b.producer.removeJob(jobId);
    await age(id, { status: 'embedding', workerId: 'worker-gone', attempt: 1, processingVersion: 5 });
    const w = b.worker();
    await w.start();
    await w.reconcile();
    await w.reconcile();
    await reaches(id, 'ready');
    assert.equal((await assertPublished(id)).attempt, 2);
  });

  await t.test('a document that keeps killing its worker is failed instead of retried forever', async c => {
    const b = await bench(c);
    const { documentId: id, jobId } = await b.upload('Poison', runbook('poison', 3));
    await b.producer.removeJob(jobId);
    await age(id, { status: 'embedding', workerId: 'worker-gone', attempt: b.config.queueMaxAttempts, processingVersion: 5 });
    const w = b.worker();
    await w.start();
    await w.reconcile();
    const doc = await reaches(id, 'failed');
    assert.equal(doc.lastErrorCode, 'WORKER_STALLED');
  });

  await t.test('a job already waiting for its turn is not treated as stalled', async c => {
    const b = await bench(c, { env: { INGESTION_BACKOFF_MS: '60000' } });
    const { documentId: id } = await b.upload('Waiting', runbook('waiting', 3));
    const w = b.worker(async () => { throw new HttpError(503, 'Busy', 'GATEWAY_BUSY'); });
    await w.start();
    await reaches(id, 'retrying');
    await age(id);
    await w.reconcile();
    const doc = await state(id);
    assert.equal(doc!.status, 'retrying');
    assert.equal(doc!.generation, 1);
  });

  async function indexed(b: Bench, name: string) {
    const { documentId: id } = await b.upload(name, runbook(name));
    const w = b.worker();
    await w.start();
    const doc = await reaches(id, 'ready');
    await w.shutdown();
    return { id, revision: doc.activeRevision! };
  }

  await t.test('re-indexing keeps the old index readable and swaps it once complete', async c => {
    const b = await bench(c);
    const { id, revision } = await indexed(b, 'reindex');
    assert.equal((await b.call(`/documents/${id}/reindex`, 'POST', {})).status, 202);
    let calls = 0;
    const held = gate();
    const w = b.worker(async texts => {
      if (++calls === 2) throw new HttpError(503, 'Busy', 'GATEWAY_BUSY');
      return calls === 3 ? held.embed(texts) : vectors(texts);
    });
    await w.start();
    await held.reached;
    const during = await state(id);
    assert.equal(during!.status, 'ready');
    assert.equal(during!.activeRevision, revision);
    assert.equal(await Chunk.countDocuments({ documentId: id, revision }), during!.parts);
    held.release();
    await until('the swap', async () => (await state(id))!.activeRevision !== revision);
    await until('old passages to go', async () => !await Chunk.exists({ documentId: id, revision }));
    const doc = await assertPublished(id);
    assert.equal(doc.reindex, undefined);
    assert.equal(doc.indexVersion, currentIndexVersion);
  });

  await t.test('a re-index that cannot read its file keeps the old index and can be tried again', async c => {
    const b = await bench(c);
    const { id, revision } = await indexed(b, 'reindexbroken');
    const original = await Document.findById(id).select('+sourceBytes');
    await Document.updateOne({ _id: id }, { $set: { sourceKind: 'pdf', sourceBytes: Buffer.from('%PDF-1.4 broken') } });
    await b.call(`/documents/${id}/reindex`, 'POST', {});
    await b.worker().start();
    const doc = await until('the failed re-index to clear', async () => {
      const d = await state(id);
      return d?.reindexFailed && d;
    });
    assert.equal(doc.reindex, undefined);
    assert.equal(doc.activeRevision, revision);
    assert.equal(await Chunk.countDocuments({ documentId: id, revision }), doc.parts);
    await Document.updateOne({ _id: id }, { $set: { sourceKind: 'text', sourceBytes: original!.sourceBytes } });
    assert.equal((await b.call(`/documents/${id}/reindex`, 'POST', {})).status, 202);
    await until('the second re-index', async () => (await state(id))!.activeRevision !== revision);
  });

  await t.test('a re-index job lost by Redis is queued again', async c => {
    const b = await bench(c);
    const { id, revision } = await indexed(b, 'reindexlost');
    const { body } = await b.call(`/documents/${id}/reindex`, 'POST', {});
    assert.equal(await b.producer.removeJob(body.jobId), true);
    await age(id);
    const w = b.worker();
    await w.start();
    await w.reconcile();
    await until('the re-index', async () => (await state(id))!.activeRevision !== revision);
    await until('old passages to go', async () => !await Chunk.exists({ documentId: id, revision }));
    await assertPublished(id);
  });

  // BullMQ delivers at least once. Run two deliveries of one job by hand so an old attempt is still
  // alive when a newer attempt of the same generation takes over.
  type Delivery = { processJob(job: object): Promise<{ status: string }> };
  const deliver = (w: IngestionWorkerRuntime, id: string, generation: number, mode: 'ingest' | 'reindex', attemptsMade: number) =>
    (w as unknown as Delivery).processJob({
      id: buildIngestionJobId(id, generation, mode), attemptsMade, opts: { attempts: 5 },
      data: { target: 'team', documentId: id, generation, mode },
    });

  for (const mode of ['ingest', 'reindex'] as const) {
    await t.test(`an old ${mode} attempt that fails late cannot delete what a newer attempt published`, async c => {
      const b = await bench(c);
      let id: string;
      let generation = 1;
      if (mode === 'ingest') {
        const uploaded = await b.upload('Late ingest', runbook('lateingest'));
        id = uploaded.documentId;
        await b.producer.removeJob(uploaded.jobId);
      } else {
        id = (await indexed(b, 'latereindex')).id;
        const { body } = await b.call(`/documents/${id}/reindex`, 'POST', {});
        generation = body.generation;
        await b.producer.removeJob(body.jobId);
      }
      let fail!: (error: Error) => void;
      let entered!: () => void;
      const reached = new Promise<void>(r => { entered = r; });
      let calls = 0;
      const old = b.worker(async texts => {
        if (++calls === 1) return vectors(texts);
        entered();
        return new Promise<number[][]>((_, reject) => { fail = reject; });
      });
      const first = deliver(old, id, generation, mode, 0).catch(() => undefined);
      await reached;
      assert.equal((await deliver(b.worker(), id, generation, mode, 1)).status, 'ready');
      const published = await assertPublished(id);
      fail(new HttpError(422, 'Permanent failure', 'HTTP_422'));
      await first;
      assert.equal((await assertPublished(id)).activeRevision, published.activeRevision);
      assert.equal((await state(id))!.lastErrorCode, undefined);
    });
  }

  await t.test('two attempts of one re-index inside the same process do not share ownership', async c => {
    const b = await bench(c);
    const { id } = await indexed(b, 'sameprocess');
    const { body } = await b.call(`/documents/${id}/reindex`, 'POST', {});
    await b.producer.removeJob(body.jobId);
    const held = gate(2);
    const w = b.worker(held.embed);
    const first = deliver(w, id, body.generation, 'reindex', 0);
    await held.reached;
    const newer = gate(1);
    (w as unknown as { ai: { embed: Embed } }).ai = { embed: newer.embed };
    const second = deliver(w, id, body.generation, 'reindex', 1);
    await newer.reached;
    held.release();
    assert.equal((await first).status, 'superseded');
    newer.release();
    assert.equal((await second).status, 'ready');
    await assertPublished(id);
  });

  await t.test('delivering a finished job again changes nothing', async c => {
    const b = await bench(c);
    const { id, revision } = await indexed(b, 'duplicate');
    assert.equal((await deliver(b.worker(), id, 1, 'ingest', 1)).status, 'ready');
    assert.equal((await assertPublished(id)).activeRevision, revision);
  });

  await t.test('private space files use the same queue and stay separate from team documents', async c => {
    const b = await bench(c);
    const spaceId = new mongoose.Types.ObjectId();
    const text = runbook('space', 4);
    const file = await SpaceFile.create({
      spaceId, title: 'Space file', parts: 0, status: 'uploaded', embeddingModel: b.config.embed, sourceKind: 'text',
      sourceBytes: Buffer.from(text), sourceDigest: randomUUID(), generation: 1, processingVersion: 1, enqueueState: 'pending',
    });
    const w = b.worker();
    await w.start();
    await w.reconcile();
    await until('the space file', async () => (await SpaceFile.findById(file._id).lean())?.status === 'ready');
    assert.ok(await SpaceChunk.countDocuments({ documentId: file._id }) > 0);
    assert.equal(await Chunk.countDocuments({ documentId: file._id }), 0);
  });

  await t.test('the worker process survives a crash and a deploy without losing the job', async c => {
    const b = await bench(c, { env: { INGESTION_LOCK_MS: '5000' } });
    // Stand in for the gateway: answer the first batch, then hang until told otherwise.
    let hang = true;
    let requests = 0;
    const gateway = http.createServer(async (req, res) => {
      let raw = '';
      for await (const part of req) raw += part;
      // Security software may probe a new local port. Only embedding calls count as work.
      if (req.method !== 'POST' || !raw.startsWith('{')) { res.statusCode = 404; res.end(); return; }
      requests++;
      if (hang && requests % 2 === 0) return;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ embeddings: JSON.parse(raw).input.map(() => [1, 0]) }));
    }).listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const children = new Set<ChildProcess>();
    c.after(async () => {
      for (const child of children) child.kill('SIGKILL');
      gateway.closeAllConnections();
      gateway.close();
    });
    const uri = new URL(mongoUri!);
    uri.pathname = '/' + dbName;
    const start = () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'worker/index.ts'], {
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH, MONGODB_URI: uri.toString(), OLLAMA_URL: `http://127.0.0.1:${(gateway.address() as { port: number }).port}`,
          QUEUE_ENABLED: '1', REDIS_QUEUE_URL: redisUrl, INGESTION_QUEUE_NAME: b.config.queueName,
          ...(b.config.redisQueueUsername && { REDIS_QUEUE_USERNAME: b.config.redisQueueUsername }),
          ...(b.config.redisQueuePassword && { REDIS_QUEUE_PASSWORD: b.config.redisQueuePassword }),
          INGESTION_BACKOFF_MS: '200', INGESTION_LOCK_MS: '5000', INGESTION_RECONCILE_INTERVAL_MS: '2000',
          WORKER_METRICS_PORT: String(20_000 + Math.floor(Math.random() * 20_000)),
        },
      });
      children.add(child);
      child.once('exit', () => children.delete(child));
      return child;
    };
    const { documentId: id } = await b.upload('Crash', runbook('crash'));
    const first = start();
    await until('the first worker to hang', async () => requests === 2, 20_000);
    first.kill('SIGKILL');
    await once(first, 'exit');
    assert.equal((await state(id))!.status, 'embedding');

    const second = start();
    await until('the second worker to take over', async () => requests >= 4, 30_000);
    // Docker allows 25 seconds before it kills the worker. A hung batch must not use that up.
    const signalled = Date.now();
    second.kill('SIGTERM');
    const [code] = await once(second, 'exit');
    assert.equal(code, 0);
    assert.ok(Date.now() - signalled < 20_000, `took ${Date.now() - signalled} ms to stop`);
    assert.notEqual((await state(id))!.status, 'failed');

    hang = false;
    start();
    await reaches(id, 'ready', 30_000);
    await assertPublished(id);
  });
});
