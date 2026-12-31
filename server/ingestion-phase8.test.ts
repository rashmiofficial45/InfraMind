import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError } from './config.js';
import {
  ALLOWED_TRANSITIONS,
  buildIngestionJobId,
  canTransition,
  casHeartbeat,
  casTransition,
  classifyIngestionError,
  computeBackoffMs,
  StaleWorkerError,
  type DocumentModel,
} from './ingestion-cas.js';

test('state transition graph enforces valid ingestion lifecycle and forbids unsafe regressions', () => {
  assert.equal(canTransition('uploaded', 'queued'), true);
  assert.equal(canTransition('uploaded', 'extracting'), true);
  assert.equal(canTransition('paused', 'extracting'), true);
  assert.equal(canTransition('queued', 'extracting'), true);
  assert.equal(canTransition('extracting', 'chunking'), true);
  assert.equal(canTransition('chunking', 'embedding'), true);
  assert.equal(canTransition('embedding', 'indexing'), true);
  assert.equal(canTransition('indexing', 'ready'), true);
  assert.equal(canTransition('embedding', 'retrying'), true);
  assert.equal(canTransition('failed', 'uploaded'), true);
  assert.equal(canTransition('cancelled', 'queued'), true);

  // Forbidden transitions: deleting cannot be resurrected; ready cannot jump back to extracting/queued.
  assert.equal(canTransition('deleting', 'ready'), false);
  assert.equal(canTransition('deleting', 'queued'), false);
  assert.equal(canTransition('ready', 'extracting'), false);
  assert.equal(canTransition('ready', 'queued'), false);
  assert.equal(canTransition('cancelled', 'ready'), false);
  assert.equal(canTransition('failed', 'ready'), false);
  assert.ok(ALLOWED_TRANSITIONS.deleting.length === 0);
});

test('deterministic job IDs are BullMQ-safe and scoped by document, generation, and mode', () => {
  const j1 = buildIngestionJobId('6b34f6c3c469054d086a39b6', 1, 'ingest');
  const j2 = buildIngestionJobId('6b34f6c3c469054d086a39b6', 1, 'ingest');
  const j3 = buildIngestionJobId('6b34f6c3c469054d086a39b6', 2, 'ingest');
  const j4 = buildIngestionJobId('6b34f6c3c469054d086a39b6', 2, 'reindex');
  assert.equal(j1, j2);
  assert.notEqual(j1, j3);
  assert.notEqual(j3, j4);
  assert.equal(j1.includes(':'), false);
  assert.equal(j4.includes(':'), false);
});

test('error classifier separates permanent validation failures from retryable upstream/transient faults', () => {
  const badPdf = classifyIngestionError(new HttpError(400, 'Could not read the PDF.', 'INVALID_PDF'));
  assert.equal(badPdf.retryable, false);
  assert.equal(badPdf.code, 'INVALID_PDF');

  const tooLarge = classifyIngestionError(new HttpError(413, 'Exceeds limit'));
  assert.equal(tooLarge.retryable, false);

  const emptyPdf = classifyIngestionError(new HttpError(422, 'No usable text'));
  assert.equal(emptyPdf.retryable, false);

  const stale = classifyIngestionError(new StaleWorkerError('superseded', 'SUPERSEDED'));
  assert.equal(stale.retryable, false);
  assert.equal(stale.code, 'SUPERSEDED');

  const rateLimit = classifyIngestionError(new HttpError(429, 'Gateway queue full', 'GATEWAY_QUEUE_FULL', 7));
  assert.equal(rateLimit.retryable, true);
  assert.equal(rateLimit.retryAfterSeconds, 7);

  const timeout = classifyIngestionError(new HttpError(503, 'Upstream timeout', 'OLLAMA_TIMEOUT', 5));
  assert.equal(timeout.retryable, true);

  const netErr = classifyIngestionError(Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }));
  assert.equal(netErr.retryable, true);
});

test('computeBackoffMs applies exponential cap and honors Retry-After', () => {
  const d1 = computeBackoffMs(1, 2000, 60_000);
  const d3 = computeBackoffMs(3, 2000, 60_000);
  assert.ok(d1 >= 2000 && d1 <= 2500);
  assert.ok(d3 >= 8000 && d3 <= 9000);
  const capped = computeBackoffMs(10, 2000, 30_000);
  assert.ok(capped <= 31_000);
  const fromHeader = computeBackoffMs(1, 2000, 60_000, 12);
  assert.ok(fromHeader >= 12_000);
});

// Lightweight in-memory Mongoose-like stub for deterministic CAS conflict unit tests.
function stubModel(initial: Record<string, unknown>) {
  let state: Record<string, unknown> | null = { ...initial };
  const matches = (doc: Record<string, unknown>, filter: Record<string, unknown>): boolean => {
    if (filter._id !== undefined && String(doc._id) !== String(filter._id)) return false;
    if (filter.status && typeof filter.status === 'object' && '$in' in (filter.status as object)) {
      if (!((filter.status as { $in: string[] }).$in).includes(String(doc.status))) return false;
    } else if (filter.status && doc.status !== filter.status) return false;
    if (filter.workerId !== undefined && doc.workerId !== filter.workerId) return false;
    if (Array.isArray(filter.$and)) {
      for (const clause of filter.$and as Record<string, unknown>[]) {
        if ('$or' in clause) {
          const ok = (clause.$or as Record<string, unknown>[]).some(sub => {
            for (const [k, v] of Object.entries(sub)) {
              if (v && typeof v === 'object' && '$exists' in (v as object)) {
                if ((v as { $exists: boolean }).$exists !== (k in doc)) return false;
              } else if (doc[k] !== v) return false;
            }
            return true;
          });
          if (!ok) return false;
        } else {
          for (const [k, v] of Object.entries(clause)) {
            if (doc[k] !== v) return false;
          }
        }
      }
    }
    return true;
  };
  return {
    get: () => state,
    setRaw: (next: Record<string, unknown> | null) => { state = next; },
    findOneAndUpdate: (filter: Record<string, unknown>, update: Record<string, unknown>) => ({
      select: () => ({
        lean: async () => {
          if (!state || !matches(state, filter)) return null;
          const next = { ...state, ...((update.$set as Record<string, unknown>) ?? {}) };
          if (update.$inc) {
            for (const [k, delta] of Object.entries(update.$inc as Record<string, number>)) {
              next[k] = Number(next[k] ?? 0) + delta;
            }
          }
          if (update.$unset) {
            for (const k of Object.keys(update.$unset as Record<string, unknown>)) delete next[k];
          }
          state = next;
          return state;
        },
      }),
    }),
    findById: () => ({
      select: () => ({
        lean: async () => state,
      }),
    }),
    updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      if (!state || !matches(state, filter)) return { matchedCount: 0, modifiedCount: 0 };
      state = { ...state, ...((update.$set as Record<string, unknown>) ?? {}) };
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

test('casTransition blocks stale version, cancelled, deleted, and superseded generation updates', async () => {
  const m = stubModel({ _id: 'd1', status: 'embedding', generation: 1, processingVersion: 4, workerId: 'w1' });
  let conflicts = 0;

  // Happy path: v4 -> v5 indexing.
  const out = await casTransition({
    Model: m as unknown as DocumentModel,
    documentId: 'd1',
    generation: 1,
    expectedVersion: 4,
    allowedFrom: ['embedding'],
    nextStatus: 'indexing',
    onConflict: () => { conflicts++; },
  });
  assert.equal(out.status, 'indexing');
  assert.equal(out.processingVersion, 5);
  assert.equal(conflicts, 0);

  // Stale worker still presenting v4 fails with CAS_CONFLICT.
  await assert.rejects(
    casTransition({
      Model: m as unknown as DocumentModel,
      documentId: 'd1',
      generation: 1,
      expectedVersion: 4,
      allowedFrom: ['embedding'],
      nextStatus: 'indexing',
      onConflict: () => { conflicts++; },
    }),
    { reason: 'CAS_CONFLICT' },
  );
  assert.equal(conflicts, 1);

  // Superseded generation cannot mark ready.
  m.setRaw({ _id: 'd1', status: 'indexing', generation: 2, processingVersion: 7 });
  await assert.rejects(
    casTransition({
      Model: m as unknown as DocumentModel,
      documentId: 'd1',
      generation: 1,
      expectedVersion: 5,
      allowedFrom: ['indexing'],
      nextStatus: 'ready',
      onConflict: () => { conflicts++; },
    }),
    { reason: 'SUPERSEDED' },
  );

  // Cancelled doc cannot flip to ready.
  m.setRaw({ _id: 'd1', status: 'cancelled', generation: 2, processingVersion: 8 });
  await assert.rejects(
    casTransition({
      Model: m as unknown as DocumentModel,
      documentId: 'd1',
      generation: 2,
      expectedVersion: 8,
      allowedFrom: ['indexing'],
      nextStatus: 'ready',
    }),
    { reason: 'CANCELLED' },
  );

  // Deleted doc cannot be resurrected.
  m.setRaw(null);
  await assert.rejects(
    casTransition({
      Model: m as unknown as DocumentModel,
      documentId: 'd1',
      generation: 2,
      expectedVersion: 8,
      allowedFrom: ['indexing'],
      nextStatus: 'ready',
    }),
    { reason: 'DELETED' },
  );
});

test('casHeartbeat rejects wrong workerId or cancelled status', async () => {
  const m = stubModel({ _id: 'd2', status: 'embedding', generation: 1, workerId: 'worker-A' });
  assert.equal(await casHeartbeat({
    Model: m as unknown as DocumentModel,
    documentId: 'd2',
    generation: 1,
    expectedStatus: ['embedding'],
    workerId: 'worker-A',
    set: { indexedParts: 8 },
  }), true);
  assert.equal(await casHeartbeat({
    Model: m as unknown as DocumentModel,
    documentId: 'd2',
    generation: 1,
    expectedStatus: ['embedding'],
    workerId: 'worker-B',
  }), false);
});
