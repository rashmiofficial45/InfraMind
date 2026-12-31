import { randomUUID } from 'node:crypto';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { DocumentStatus } from '../shared/contracts.js';
import type { Config } from './config.js';
import { HttpError } from './config.js';
import { currentIndexVersion, prepareIndex, type DocumentSource, type IndexPlan } from './document-index.js';
import {
  ACTIVE_STATUSES,
  buildIngestionJobId,
  canTransition,
  casHeartbeat,
  casTransition,
  classifyIngestionError,
  computeBackoffMs,
  StaleWorkerError,
  type DocumentModel,
  type IngestionJobPayload,
} from './ingestion-cas.js';
import { createQueueRedisConnection, IngestionQueueProducer } from './ingestion-queue.js';
import { Chunk as TeamChunk, Document as TeamDocument, Space, SpaceChunk, SpaceFile } from './models.js';
import type { Ollama } from './ollama.js';
import { squaredNorm } from './rag.js';
import { logEvent, runWithRequestId } from './request-context.js';
import { runbooks } from './samples.js';

const SAMPLE_CAP = 256;
// Compose allows 25 seconds before it kills the container. Leave time to hand unfinished work back.
const SHUTDOWN_GRACE_MS = 10_000;
const IN_PROGRESS: readonly DocumentStatus[] = ['extracting', 'chunking', 'embedding', 'indexing'];
const CLAIMABLE: readonly DocumentStatus[] = ['uploaded', 'queued', 'retrying', 'paused'];

class DurationWindow {
  private readonly samples: number[] = [];
  private cursor = 0;

  push(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.samples.length < SAMPLE_CAP) this.samples.push(ms);
    else {
      this.samples[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % SAMPLE_CAP;
    }
  }

  stats() {
    if (!this.samples.length) return { count: 0, p50Ms: null, p95Ms: null };
    const s = [...this.samples].sort((a, b) => a - b);
    const p = (q: number) => Math.round(s[Math.max(0, Math.ceil(s.length * q) - 1)] * 100) / 100;
    return { count: s.length, p50Ms: p(0.5), p95Ms: p(0.95) };
  }
}

function modelFor(target: 'team' | 'space'): { Document: DocumentModel; Chunk: typeof TeamChunk | typeof SpaceChunk } {
  return target === 'space' ? { Document: SpaceFile, Chunk: SpaceChunk } : { Document: TeamDocument, Chunk: TeamChunk };
}

function bundledSource(sampleKey?: string | null): DocumentSource | undefined {
  const sample = runbooks.find(s => s.key === sampleKey);
  return sample ? { kind: 'text', bytes: Buffer.from(sample.text, 'utf8') } : undefined;
}

export interface IngestionWorkerMetrics {
  workerId: string;
  running: boolean;
  concurrency: number;
  activeJobs: number;
  processed: number;
  succeeded: number;
  failed: number;
  retried: number;
  stalled: number;
  casConflicts: number;
  reconciliationRecoveries: number;
  orphanedRevisionsCleaned: number;
  queueWaitMs: { count: number; p50Ms: number | null; p95Ms: number | null };
  processingMs: { count: number; p50Ms: number | null; p95Ms: number | null };
  extractMs: { count: number; p50Ms: number | null; p95Ms: number | null };
  embedMs: { count: number; p50Ms: number | null; p95Ms: number | null };
  indexMs: { count: number; p50Ms: number | null; p95Ms: number | null };
}

export class IngestionWorkerRuntime {
  readonly workerId = `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly connection: Redis;
  private readonly worker: Worker<IngestionJobPayload, unknown, string>;
  private readonly producer: IngestionQueueProducer;
  private reconcileTimer?: NodeJS.Timeout;
  private activeAbort = new Set<AbortController>();
  private shuttingDown = false;
  private activeJobs = 0;

  // Bounded low-cardinality counters & latency windows.
  private processed = 0;
  private succeeded = 0;
  private failed = 0;
  private retried = 0;
  private stalled = 0;
  private casConflicts = 0;
  private reconciliationRecoveries = 0;
  private orphanedRevisionsCleaned = 0;
  private readonly queueWaitW = new DurationWindow();
  private readonly processingW = new DurationWindow();
  private readonly extractW = new DurationWindow();
  private readonly embedW = new DurationWindow();
  private readonly indexW = new DurationWindow();

  constructor(
    private readonly config: Config,
    private readonly ai: Ollama,
    producer?: IngestionQueueProducer,
  ) {
    this.producer = producer ?? new IngestionQueueProducer(config);
    this.connection = createQueueRedisConnection(config, 'worker');
    this.connection.on('error', () => { /* BullMQ handles reconnects */ });

    this.worker = new Worker<IngestionJobPayload, unknown, string>(
      config.queueName,
      async (job) => {
        const correlationId = job.data.correlationId || job.id || randomUUID();
        return runWithRequestId(correlationId, () => this.processJob(job));
      },
      {
        connection: this.connection,
        prefix: 'im:bull',
        concurrency: config.workerConcurrency,
        lockDuration: config.workerLockMs,
        stalledInterval: Math.min(30_000, config.workerLockMs / 2),
        maxStalledCount: 2,
        settings: {
          backoffStrategy: (attemptsMade, _type, err) =>
            computeBackoffMs(attemptsMade, config.queueBackoffMs, 60_000, classifyIngestionError(err).retryAfterSeconds),
        },
      },
    );

    this.worker.on('stalled', (jobId) => {
      this.stalled++;
      logEvent('warn', 'ingestion_job_stalled', { jobId, workerId: this.workerId });
    });
    this.worker.on('error', (err) => {
      logEvent('warn', 'ingestion_worker_error', { workerId: this.workerId, errorName: err?.name || 'Error' });
    });
  }

  private bumpCasConflict = () => {
    this.casConflicts++;
  };

  async start(): Promise<void> {
    await this.producer.connect().catch(() => false);
    // Run bounded reconciliation periodically (with small jitter to avoid thundering herd).
    const tick = () => {
      if (this.shuttingDown) return;
      void this.reconcile().catch((err) => {
        logEvent('warn', 'ingestion_reconcile_error', {
          workerId: this.workerId,
          errorName: err instanceof Error ? err.name : 'Error',
        });
      });
    };
    const initial = setTimeout(tick, 1000);
    initial.unref?.();
    this.reconcileTimer = setInterval(tick, this.config.reconcileIntervalMs);
    this.reconcileTimer.unref?.();
    logEvent('info', 'ingestion_worker_started', {
      workerId: this.workerId,
      queueName: this.config.queueName,
      concurrency: this.config.workerConcurrency,
    });
  }

  private async processJob(job: Job<IngestionJobPayload>): Promise<{ status: string; revision?: string }> {
    const { target, documentId, generation, mode } = job.data;
    const { Document, Chunk } = modelFor(target);
    let attempt = (job.attemptsMade ?? 0) + 1;
    const maxAttempts = job.opts.attempts ?? this.config.queueMaxAttempts;
    const jobStart = performance.now();
    const ac = new AbortController();
    this.activeAbort.add(ac);
    this.activeJobs++;
    this.processed++;

    let expectedVersion = 0;
    let attemptOwner = `${this.workerId}:a${attempt}-${randomUUID().slice(0, 6)}`;
    let currentStatus: 'queued' | 'extracting' | 'chunking' | 'embedding' | 'indexing' | 'retrying' | 'ready' = 'queued';
    let stagedRevision: string | undefined;
    let reindexRevision: string | undefined;
    let extractMs = 0;
    let chunkMs = 0;
    let embedMs = 0;
    let indexMs = 0;

    try {
      // Omit .lean() so Mongoose returns a genuine Node Buffer for sourceBytes (instead of BSON Binary).
      const doc = await (Document as typeof TeamDocument).findById(documentId)
        .select('+sourceBytes +sourceDigest title spaceId status parts sourceKind sampleKey indexVersion activeRevision pendingRevision indexedParts reindex embeddingModel generation processingVersion attempt queuedAt startedAt');

      if (!doc) {
        logEvent('info', 'ingestion_skip_missing', { documentId, generation, mode, jobId: job.id });
        return { status: 'deleted' };
      }
      if (doc.status === 'deleting' || doc.status === 'cancelled') {
        logEvent('info', 'ingestion_skip_terminal', { documentId, generation, status: doc.status, jobId: job.id });
        return { status: doc.status };
      }
      if ((doc.generation ?? 1) !== generation) {
        this.casConflicts++;
        logEvent('warn', 'ingestion_skip_superseded', {
          documentId, jobGeneration: generation, dbGeneration: doc.generation ?? 1, jobId: job.id,
        });
        return { status: 'superseded' };
      }
      if (mode === 'ingest' && doc.status === 'ready') {
        return { status: 'ready', revision: doc.activeRevision ?? undefined };
      }
      if (mode === 'reindex' && doc.status === 'ready' && (!doc.reindex || doc.reindex.revision !== (doc.pendingRevision ?? doc.reindex.revision))) {
        if (!doc.reindex) return { status: 'ready', revision: doc.activeRevision ?? undefined };
      }

      const queueWaitMs = doc.queuedAt ? Math.max(0, Date.now() - new Date(doc.queuedAt).getTime()) : 0;
      this.queueWaitW.push(queueWaitMs);
      expectedVersion = doc.processingVersion ?? 0;
      reindexRevision = doc.reindex?.revision;
      // The document keeps count across queue jobs, so one that repeatedly kills its worker is
      // eventually failed even though each recovery starts a new job.
      attempt = Math.max(attempt, (doc.attempt ?? 0) + 1);
      // Scope ownership to this specific attempt invocation so even a same-process stalled retry
      // cannot collide with or overwrite a newer attempt of the same generation.
      attemptOwner = `${this.workerId}:a${attempt}-${randomUUID().slice(0, 6)}`;
      if (attempt > maxAttempts) {
        throw new HttpError(422, 'Processing stalled repeatedly and failed.', 'WORKER_STALLED');
      }
      if (mode === 'ingest' && IN_PROGRESS.includes(doc.status as DocumentStatus)) {
        // BullMQ gives a job to one worker at a time, so the run that left this state is gone. Take
        // it over. If that run is alive after all, the version bump stops it.
        const reclaimed = await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          allowedFrom: IN_PROGRESS,
          nextStatus: 'retrying',
          unset: { workerId: 1 },
          onConflict: this.bumpCasConflict,
        });
        expectedVersion = reclaimed.processingVersion ?? expectedVersion + 1;
      }

      const source: DocumentSource | undefined = doc.sourceKind && doc.sourceBytes
        ? { kind: doc.sourceKind, bytes: Buffer.isBuffer(doc.sourceBytes) ? doc.sourceBytes : Buffer.from(doc.sourceBytes as unknown as ArrayBuffer) }
        : bundledSource(doc.sampleKey);
      if (!source) {
        throw new HttpError(422, 'The original file bytes are unavailable for processing.', 'SOURCE_UNAVAILABLE');
      }

      if (mode === 'ingest') {
        // CAS claim: queued / retrying / uploaded -> extracting.
        // If the API wins the microsecond post-enqueue race (uploaded v1 -> queued v2), re-read & retry once!
        let claimed;
        for (let claimTry = 0; claimTry < 3; claimTry++) {
          try {
            claimed = await casTransition({
              Model: Document,
              documentId,
              generation,
              expectedVersion,
              allowedFrom: CLAIMABLE,
              nextStatus: 'extracting',
              set: {
                workerId: attemptOwner,
                attempt,
                maxAttempts,
                startedAt: doc.startedAt ?? new Date(),
                heartbeatAt: new Date(),
                enqueueState: 'enqueued',
              },
              unset: { lastErrorCode: 1, lastErrorMessage: 1 },
              onConflict: this.bumpCasConflict,
            });
            break;
          } catch (claimErr) {
            if (!(claimErr instanceof StaleWorkerError) || claimErr.reason !== 'CAS_CONFLICT' || claimTry === 2) {
              throw claimErr;
            }
            const fresh = await (Document as typeof TeamDocument).findById(documentId)
              .select('status generation processingVersion').lean();
            if (!fresh) throw new StaleWorkerError('Document was deleted.', 'DELETED');
            if ((fresh.generation ?? 1) !== generation) throw new StaleWorkerError('Superseded generation.', 'SUPERSEDED');
            if (fresh.status === 'cancelled' || fresh.status === 'deleting') throw new StaleWorkerError('Stopped.', fresh.status === 'cancelled' ? 'CANCELLED' : 'DELETED');
            if (!CLAIMABLE.includes(fresh.status as DocumentStatus)) throw claimErr;
            expectedVersion = fresh.processingVersion ?? 0;
          }
        }
        expectedVersion = claimed!.processingVersion ?? expectedVersion + 1;
        currentStatus = 'extracting';
      } else {
        // Reindex keeps status: 'ready' and activeRevision untouched for readers throughout processing.
        // Fence claim strictly by generation AND (unowned | same attemptOwner | older attempt) so a
        // stale worker from an earlier attempt of the same generation can never steal ownership back.
        const generationFilter = generation === 1
          ? { $or: [{ generation: 1 }, { generation: { $exists: false } }] }
          : { generation };
        const initClaim = await (Document as typeof TeamDocument).updateOne(
          {
            _id: documentId,
            status: 'ready',
            'reindex.revision': doc.reindex?.revision,
            $and: [
              generationFilter,
              {
                $or: [
                  { workerId: { $exists: false } },
                  { workerId: null },
                  { workerId: attemptOwner },
                  { attempt: { $lt: attempt } },
                  { attempt: { $exists: false } },
                ],
              },
            ],
          },
          { $set: { workerId: attemptOwner, attempt, maxAttempts, heartbeatAt: new Date() } },
        );
        if (!initClaim.matchedCount) {
          this.casConflicts++;
          throw new StaleWorkerError('Reindex generation or attempt superseded.', 'SUPERSEDED');
        }
        currentStatus = 'ready';
      }

      // Stage: Extract + Chunk (reuses prepareIndex with inter-page setImmediate yielding).
      const extractStart = performance.now();
      const plan: IndexPlan = await prepareIndex(source, ac.signal);
      extractMs = Math.round(performance.now() - extractStart);
      chunkMs = 0; // structurePages runs inside prepareIndex per page to stay memory-bounded.
      this.extractW.push(extractMs);

      if (target === 'space' && doc.spaceId) {
        const [usage] = await SpaceFile.aggregate<{ parts: number }>([
          {
            $match: {
              spaceId: doc.spaceId,
              status: { $in: ['ready', 'paused'] },
              _id: { $ne: doc._id },
            },
          },
          { $group: { _id: null, parts: { $sum: '$parts' } } },
        ]);
        if ((usage?.parts ?? 0) + plan.chunks.length > 12_000) {
          throw new HttpError(422, 'This space would exceed 12,000 passages. Remove a file first.', 'SPACE_CAPACITY_EXCEEDED');
        }
      } else if (target === 'team' && plan.chunks.length > 5000) {
        throw new HttpError(413, 'The team index cannot fit this document.', 'TEAM_CAPACITY_EXCEEDED');
      }

      stagedRevision = mode === 'reindex'
        ? (doc.reindex?.revision ?? randomUUID())
        : (doc.pendingRevision ?? randomUUID());

      if (mode === 'ingest') {
        const chunked = await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          allowedFrom: ['extracting'],
          nextStatus: 'chunking',
          set: {
            parts: plan.chunks.length,
            pendingRevision: stagedRevision,
            indexVersion: currentIndexVersion,
            pages: plan.pages,
            ocrPages: plan.ocrPages,
            ocrEnabled: plan.ocrEnabled,
            unindexedPages: plan.unindexedPages,
            heartbeatAt: new Date(),
          },
          onConflict: this.bumpCasConflict,
        });
        expectedVersion = chunked.processingVersion ?? expectedVersion + 1;
        currentStatus = 'chunking';

        const embeddingState = await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          allowedFrom: ['chunking'],
          nextStatus: 'embedding',
          set: { indexedParts: 0, heartbeatAt: new Date() },
          onConflict: this.bumpCasConflict,
        });
        expectedVersion = embeddingState.processingVersion ?? expectedVersion + 1;
        currentStatus = 'embedding';
      } else {
        await casHeartbeat({
          Model: Document,
          documentId,
          generation,
          expectedStatus: ['ready'],
          workerId: attemptOwner,
          extraFilter: { 'reindex.revision': stagedRevision },
          set: { 'reindex.total': plan.chunks.length, 'reindex.completed': 0 },
          onConflict: this.bumpCasConflict,
        });
      }

      // Check existing verified chunks for idempotent replay on the same stagedRevision.
      let resume = 0;
      const existingChunks = await Chunk.find({ documentId, revision: stagedRevision })
        .sort({ part: 1 })
        .select('part embeddingModel text page section')
        .lean();
      for (const c of existingChunks) {
        const expected = plan.chunks[resume];
        if (!expected || c.part !== resume + 1 || c.text !== expected.text || c.page !== expected.page || c.section !== expected.section || c.embeddingModel !== this.config.embed) {
          break;
        }
        resume++;
      }
      if (resume < existingChunks.length) {
        await Chunk.deleteMany({ documentId, revision: stagedRevision, part: { $gt: resume } });
      }

      let dimensions: number | undefined;
      for (let offset = resume; offset < plan.chunks.length; offset += 8) {
        ac.signal.throwIfAborted();
        await new Promise<void>(resolve => setImmediate(resolve));

        // Verify ownership before every embedding batch so cancelled/deleted/superseded jobs stop immediately.
        const stillOwned = await casHeartbeat({
          Model: Document,
          documentId,
          generation,
          expectedStatus: mode === 'reindex' ? ['ready'] : ['embedding'],
          workerId: attemptOwner,
          extraFilter: mode === 'reindex' ? { 'reindex.revision': stagedRevision } : undefined,
          onConflict: this.bumpCasConflict,
        });
        if (!stillOwned) throw new StaleWorkerError('Worker lost document ownership during embedding.', 'SUPERSEDED');

        const batch = plan.chunks.slice(offset, offset + 8);
        const embedStart = performance.now();
        // Route 100% of worker embeddings through centralized inference gateway with background priority!
        const vectors = await this.ai.embed(
          batch.map(ch => ch.section && !ch.text.startsWith('#') ? ch.section + '\n' + ch.text : ch.text),
          ac.signal,
          'background',
        ).finally(() => {
          embedMs += performance.now() - embedStart;
        });

        dimensions ??= vectors[0]?.length;
        if (!dimensions || vectors.length !== batch.length || vectors.some(v => v.length !== dimensions || !v.every(Number.isFinite) || !v.some(Boolean))) {
          throw new HttpError(502, 'Incomplete or invalid embedding batch from gateway.', 'INVALID_EMBEDDING_BATCH');
        }

        // Idempotent upsert keyed by (documentId, revision, part) so replays never duplicate chunks!
        const ops = batch.map((ch, idx) => ({
          updateOne: {
            filter: { documentId, revision: stagedRevision, part: offset + idx + 1 },
            update: {
              $setOnInsert: {
                ...ch,
                documentId,
                title: doc.title,
                revision: stagedRevision,
                part: offset + idx + 1,
                embedding: vectors[idx],
                embeddingNorm: squaredNorm(vectors[idx]),
                embeddingModel: this.config.embed,
              },
            },
            upsert: true,
          },
        }));
        await (Chunk as typeof TeamChunk).bulkWrite(ops, { ordered: true });

        const completed = offset + batch.length;
        const progressUpdate = mode === 'reindex'
          ? { 'reindex.completed': completed }
          : { indexedParts: completed, indexedPage: plan.chunks[completed - 1]?.page };
        const updated = await casHeartbeat({
          Model: Document,
          documentId,
          generation,
          expectedStatus: mode === 'reindex' ? ['ready'] : ['embedding'],
          workerId: attemptOwner,
          extraFilter: mode === 'reindex' ? { 'reindex.revision': stagedRevision } : undefined,
          set: progressUpdate,
          onConflict: this.bumpCasConflict,
        });
        if (!updated) throw new StaleWorkerError('Worker lost document ownership after writing chunks.', 'SUPERSEDED');
      }

      // Never publish an index with missing passages, whatever removed them.
      if (await Chunk.countDocuments({ documentId, revision: stagedRevision }) !== plan.chunks.length) {
        throw new HttpError(503, 'Some passages were not saved. Retrying.', 'INDEX_INCOMPLETE');
      }

      const roundedEmbedMs = Math.round(embedMs);
      this.embedW.push(roundedEmbedMs);

      // Stage: Indexing (atomic CAS activation!).
      const indexStart = performance.now();
      const publishedFields = {
        parts: plan.chunks.length,
        activeRevision: stagedRevision,
        indexVersion: currentIndexVersion,
        embeddingModel: this.config.embed,
        ...(plan.pages === undefined ? {} : {
          pages: plan.pages,
          ocrPages: plan.ocrPages,
          ocrEnabled: plan.ocrEnabled,
          unindexedPages: plan.unindexedPages,
        }),
      };

      const totalMs = Math.round(performance.now() - jobStart);
      if (mode === 'ingest') {
        const indexingState = await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          allowedFrom: ['embedding'],
          nextStatus: 'indexing',
          set: { heartbeatAt: new Date() },
          onConflict: this.bumpCasConflict,
        });
        expectedVersion = indexingState.processingVersion ?? expectedVersion + 1;
        currentStatus = 'indexing';

        indexMs = Math.round(performance.now() - indexStart);
        await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          allowedFrom: ['indexing'],
          nextStatus: 'ready',
          set: {
            ...publishedFields,
            finishedAt: new Date(),
            heartbeatAt: new Date(),
            enqueueState: 'not_needed',
            stageTimings: { queueWaitMs, extractMs, chunkMs, embedMs: roundedEmbedMs, indexMs, totalMs },
          },
          unset: { indexedParts: 1, pendingRevision: 1, indexedPage: 1, workerId: 1, lastErrorCode: 1, lastErrorMessage: 1 },
          onConflict: this.bumpCasConflict,
        });
      } else {
        // Atomic pointer swap for reindex while keeping previous activeRevision readable until now!
        const generationFilter = generation === 1
          ? { $or: [{ generation: 1 }, { generation: { $exists: false } }] }
          : { generation };
        const swapped = await (Document as typeof TeamDocument).findOneAndUpdate(
          {
            _id: documentId,
            status: 'ready',
            workerId: attemptOwner,
            'reindex.revision': stagedRevision,
            $and: [generationFilter],
          },
          {
            $set: {
              ...publishedFields,
              finishedAt: new Date(),
              heartbeatAt: new Date(),
              enqueueState: 'not_needed',
              stageTimings: { queueWaitMs, extractMs, chunkMs, embedMs: roundedEmbedMs, indexMs: Math.round(performance.now() - indexStart), totalMs },
            },
            $unset: { reindex: 1, reindexFailed: 1, workerId: 1, lastErrorCode: 1, lastErrorMessage: 1 },
            $inc: { processingVersion: 1 },
          },
          { returnDocument: 'after' },
        ).select('_id activeRevision').lean();
        if (!swapped) {
          this.casConflicts++;
          throw new StaleWorkerError('Reindex swap conflicted with concurrent modification.', 'CAS_CONFLICT');
        }
        // Clean up retired revision asynchronously AFTER successful pointer swap.
        if (doc.activeRevision && doc.activeRevision !== stagedRevision) {
          await Chunk.deleteMany({ documentId, revision: doc.activeRevision }).catch(() => undefined);
          this.orphanedRevisionsCleaned++;
        }
      }

      this.indexW.push(indexMs);
      this.processingW.push(totalMs);
      this.succeeded++;
      logEvent('info', 'ingestion_completed', {
        documentId, generation, mode, jobId: job.id, target,
        parts: plan.chunks.length, queueWaitMs, extractMs, embedMs: roundedEmbedMs, indexMs, totalMs, attempt,
      });
      return { status: 'ready', revision: stagedRevision };
    } catch (err) {
      const classified = classifyIngestionError(err);
      if (err instanceof StaleWorkerError) {
        logEvent('info', 'ingestion_stale_stopped', { documentId, generation, mode, jobId: job.id, reason: err.reason });
        if (stagedRevision) await this.discardUnused(target, documentId, stagedRevision);
        return { status: err.reason.toLowerCase() };
      }
      if (this.shuttingDown && ac.signal.aborted) {
        // A deploy is not the document's fault. Hand it to the next worker without using an attempt.
        await this.renew(target, {
          _id: documentId, generation, processingVersion: expectedVersion, attempt: attempt - 1, reindexRevision,
          mode, allowedFrom: [...IN_PROGRESS, 'queued', 'retrying'],
        }).catch(() => false);
        logEvent('info', 'ingestion_handed_back', { documentId, generation, mode, jobId: job.id });
        return { status: 'interrupted' };
      }

      const exhausted = !classified.retryable || attempt >= maxAttempts;
      if (mode === 'ingest') {
        const nextStatus = exhausted ? 'failed' : 'retrying';
        let transitioned = false;
        await casTransition({
          Model: Document,
          documentId,
          generation,
          expectedVersion,
          // casTransition rejects the whole list if any entry cannot reach nextStatus.
          allowedFrom: (['uploaded', 'queued', ...IN_PROGRESS, 'retrying'] as const).filter(from => canTransition(from, nextStatus)),
          nextStatus,
          set: {
            lastErrorCode: classified.code,
            lastErrorMessage: classified.message,
            attempt,
            heartbeatAt: new Date(),
            ...(exhausted ? { finishedAt: new Date(), enqueueState: 'not_needed' } : {}),
          },
          unset: { workerId: 1 },
        }).then(() => { transitioned = true; }).catch(() => undefined);
        // Only count & delete staged chunks if THIS attempt actually won the CAS transition!
        // A stale worker whose CAS lost must never wipe chunks owned by a newer attempt.
        if (transitioned) {
          if (exhausted) this.failed++;
          else this.retried++;
          if (exhausted && stagedRevision) {
            await Chunk.deleteMany({ documentId, revision: stagedRevision }).catch(() => undefined);
          }
        } else {
          this.casConflicts++;
          logEvent('info', 'ingestion_stale_error_ignored', { documentId, generation, mode, jobId: job.id, attempt });
        }
      } else if (exhausted) {
        const generationFilter = generation === 1
          ? { $or: [{ generation: 1 }, { generation: { $exists: false } }] }
          : { generation };
        const cleared = await (Document as typeof TeamDocument).updateOne(
          {
            _id: documentId,
            status: 'ready',
            workerId: attemptOwner,
            'reindex.revision': reindexRevision,
            $and: [generationFilter],
          },
          {
            $unset: { reindex: 1, workerId: 1 },
            $set: { reindexFailed: true, lastErrorCode: classified.code, lastErrorMessage: classified.message },
            $inc: { processingVersion: 1 },
          },
        ).catch(() => ({ matchedCount: 0 }));
        if (cleared.matchedCount) {
          this.failed++;
          if (stagedRevision) {
            await Chunk.deleteMany({ documentId, revision: stagedRevision }).catch(() => undefined);
          }
        } else {
          this.casConflicts++;
          logEvent('info', 'ingestion_stale_error_ignored', { documentId, generation, mode, jobId: job.id, attempt });
        }
      } else {
        this.retried++;
      }

      logEvent(exhausted ? 'error' : 'warn', exhausted ? 'ingestion_failed' : 'ingestion_retrying', {
        documentId, generation, mode, jobId: job.id, attempt, maxAttempts,
        code: classified.code, retryable: classified.retryable, currentStatus,
      });

      if (exhausted) {
        throw new UnrecoverableError(`${classified.code}: ${classified.message}`);
      }
      throw err;
    } finally {
      this.activeAbort.delete(ac);
      this.activeJobs = Math.max(0, this.activeJobs - 1);
    }
  }

  /** Remove a stopped run's staged passages, unless a newer run has taken the same revision over. */
  private async discardUnused(target: 'team' | 'space', documentId: string, revision: string) {
    const { Document, Chunk } = modelFor(target);
    try {
      const doc = await (Document as typeof TeamDocument).findById(documentId)
        .select('status pendingRevision activeRevision reindex').lean();
      const stopped = !doc || ['cancelled', 'failed', 'deleting'].includes(doc.status);
      if (!stopped && [doc.pendingRevision, doc.activeRevision, doc.reindex?.revision].includes(revision)) return;
      if (doc?.activeRevision === revision) return;
      await Chunk.deleteMany({ documentId, revision });
    } catch { /* Best effort: unpublished passages are never visible to readers. */ }
  }

  /**
   * Move a document to a new generation and leave it in the outbox. A new generation is required
   * because BullMQ ignores a job whose ID it has already finished.
   */
  private async renew(target: 'team' | 'space', doc: {
    _id: unknown; generation: number; processingVersion: number; attempt: number;
    mode: 'ingest' | 'reindex'; reindexRevision?: string; allowedFrom: readonly DocumentStatus[]; error?: [string, string];
  }): Promise<boolean> {
    const { Document } = modelFor(target);
    const documentId = String(doc._id);
    const generation = doc.generation + 1;
    const now = new Date();
    const set = {
      generation,
      jobId: buildIngestionJobId(documentId, generation, doc.mode),
      attempt: doc.attempt,
      heartbeatAt: now,
      enqueueState: 'pending' as const,
      enqueueAttempts: 0,
      nextEnqueueAt: now,
      ...(doc.error ? { lastErrorCode: doc.error[0], lastErrorMessage: doc.error[1] } : {}),
    };
    if (doc.mode === 'reindex') {
      const moved = await (Document as typeof TeamDocument).updateOne(
        { _id: documentId, status: 'ready', generation: doc.generation, 'reindex.revision': doc.reindexRevision },
        { $set: set, $unset: { workerId: 1 }, $inc: { processingVersion: 1 } },
      );
      return moved.modifiedCount === 1;
    }
    try {
      await casTransition({
        Model: Document, documentId, generation: doc.generation, expectedVersion: doc.processingVersion,
        allowedFrom: doc.allowedFrom, nextStatus: 'retrying', set, unset: { workerId: 1 },
      });
      return true;
    } catch (err) {
      if (err instanceof StaleWorkerError) return false;
      throw err;
    }
  }

  /**
   * Bounded MongoDB outbox & stale-job reconciliation sweeper.
   * Recovers cleanly from:
   *  1) DB write succeeded but Redis enqueue failed (enqueueState: 'pending')
   *  2) Redis lost queued job (status: 'queued' with job missing in BullMQ)
   *  3) Worker crashed mid-processing (heartbeatAt older than workerStaleMs)
   *  4) Orphaned retired/abandoned chunks after crash before cleanup
   */
  async reconcile(): Promise<{ reenqueued: number; stalledRecovered: number; orphansCleaned: number }> {
    let reenqueued = 0;
    let stalledRecovered = 0;
    let orphansCleaned = 0;
    if (this.shuttingDown || !this.producer.isReady()) {
      return { reenqueued, stalledRecovered, orphansCleaned };
    }
    const now = new Date();
    const staleBefore = new Date(now.getTime() - this.config.workerStaleMs);

    for (const target of ['space', 'team'] as const) {
      const { Document, Chunk } = modelFor(target);

      // 1. Outbox pending enqueue retries (bounded batch of 20).
      const pending = await (Document as typeof TeamDocument).find({
        enqueueState: 'pending',
        status: { $in: ['uploaded', 'queued', 'retrying', 'ready'] },
        $or: [{ nextEnqueueAt: { $lte: now } }, { nextEnqueueAt: { $exists: false } }],
      }).select('_id spaceId generation processingVersion status reindex correlationId enqueueAttempts').limit(20).lean();

      for (const doc of pending) {
        const mode = doc.status === 'ready' && doc.reindex ? 'reindex' : 'ingest';
        const generation = doc.generation ?? 1;
        const jobId = buildIngestionJobId(String(doc._id), generation, mode);
        try {
          await this.producer.enqueue({
            target,
            documentId: String(doc._id),
            ...(doc.spaceId ? { spaceId: String(doc.spaceId) } : {}),
            generation,
            correlationId: doc.correlationId ?? undefined,
            mode,
          });
          if (doc.status === 'uploaded' || doc.status === 'retrying') {
            await casTransition({
              Model: Document,
              documentId: String(doc._id),
              generation,
              expectedVersion: doc.processingVersion ?? 0,
              allowedFrom: [doc.status],
              nextStatus: 'queued',
              set: { jobId, enqueueState: 'enqueued', queuedAt: now },
              unset: { nextEnqueueAt: 1, outboxLastError: 1 },
            }).catch(() => undefined);
          } else {
            await (Document as typeof TeamDocument).updateOne(
              { _id: doc._id, enqueueState: 'pending' },
              { $set: { jobId, enqueueState: 'enqueued' }, $unset: { nextEnqueueAt: 1, outboxLastError: 1 } },
            );
          }
          reenqueued++;
          this.reconciliationRecoveries++;
        } catch (err) {
          const attempts = (doc.enqueueAttempts ?? 0) + 1;
          const wait = computeBackoffMs(attempts, 2000, 60_000);
          await (Document as typeof TeamDocument).updateOne(
            { _id: doc._id, enqueueState: 'pending' },
            {
              $set: {
                enqueueAttempts: attempts,
                nextEnqueueAt: new Date(Date.now() + wait),
                outboxLastError: err instanceof Error ? err.name : 'ENQUEUE_FAILED',
              },
            },
          );
        }
      }

      // 2. Recover queued documents and re-indexes whose Redis job disappeared (e.g., queue Redis
      // flush/loss) or ended without updating the document.
      const queuedDocs = await (Document as typeof TeamDocument).find({
        $or: [{ status: 'queued' }, { status: 'ready', 'reindex.revision': { $exists: true } }],
        enqueueState: 'enqueued',
        updatedAt: { $lte: new Date(now.getTime() - 10_000) },
      }).select('_id status spaceId generation processingVersion jobId correlationId attempt reindex').limit(20).lean();

      for (const doc of queuedDocs) {
        const mode = doc.status === 'ready' ? 'reindex' : 'ingest';
        const jobId = doc.jobId ?? buildIngestionJobId(String(doc._id), doc.generation ?? 1, mode);
        const state = await this.producer.getJobState(jobId);
        if (state.unknown) continue;
        if (state.state === 'completed' || state.state === 'failed') {
          if (await this.renew(target, {
            _id: doc._id, generation: doc.generation ?? 1, processingVersion: doc.processingVersion ?? 0,
            attempt: (doc.attempt ?? 0) + 1, mode, reindexRevision: doc.reindex?.revision, allowedFrom: ['queued'],
          })) {
            stalledRecovered++;
            this.reconciliationRecoveries++;
          }
        } else if (!state.exists) {
          await this.producer.enqueue({
            target,
            documentId: String(doc._id),
            ...(doc.spaceId ? { spaceId: String(doc.spaceId) } : {}),
            generation: doc.generation ?? 1,
            correlationId: doc.correlationId ?? undefined,
            mode,
          }).catch(() => undefined);
          reenqueued++;
          this.reconciliationRecoveries++;
        }
      }

      // 3. Recover stalled active documents whose heartbeat expired and have no active worker lock.
      const stalledDocs = await (Document as typeof TeamDocument).find({
        status: { $in: ['extracting', 'chunking', 'embedding', 'indexing', 'retrying'] },
        $or: [{ heartbeatAt: { $lte: staleBefore } }, { heartbeatAt: { $exists: false }, updatedAt: { $lte: staleBefore } }],
      }).select('_id spaceId generation processingVersion status jobId pendingRevision attempt maxAttempts').limit(10).lean();

      for (const doc of stalledDocs) {
        const jobId = doc.jobId ?? buildIngestionJobId(String(doc._id), doc.generation ?? 1, 'ingest');
        const jobState = await this.producer.getJobState(jobId);
        // Anything but a missing or finished job still has a run ahead of it.
        if (jobState.unknown || (jobState.exists && jobState.state !== 'completed' && jobState.state !== 'failed')) continue;
        const attempt = doc.attempt ?? 0;
        const maxAttempts = doc.maxAttempts ?? this.config.queueMaxAttempts;
        const version = { generation: doc.generation ?? 1, processingVersion: doc.processingVersion ?? 0 };
        let recovered: boolean;
        if (attempt < maxAttempts) {
          recovered = await this.renew(target, {
            _id: doc._id, ...version, attempt, mode: 'ingest', allowedFrom: [doc.status],
            error: ['WORKER_STALLED', 'Worker restarted during processing. Automatically retrying.'],
          });
        } else {
          recovered = await casTransition({
            Model: Document,
            documentId: String(doc._id),
            generation: version.generation,
            expectedVersion: version.processingVersion,
            allowedFrom: [doc.status],
            nextStatus: 'failed',
            set: {
              heartbeatAt: now,
              finishedAt: now,
              enqueueState: 'not_needed',
              lastErrorCode: 'WORKER_STALLED',
              lastErrorMessage: 'Processing stalled repeatedly and failed.',
            },
            unset: { workerId: 1 },
          }).then(() => true, () => false);
          if (recovered && doc.pendingRevision) await this.discardUnused(target, String(doc._id), doc.pendingRevision);
        }
        if (recovered) {
          stalledRecovered++;
          this.reconciliationRecoveries++;
        }
      }

      // 4. Delete chunks for documents stuck in 'deleting' state past stale window.
      const deleting = await (Document as typeof TeamDocument).find({ status: 'deleting', updatedAt: { $lte: staleBefore } }).select('_id').limit(10).lean();
      for (const doc of deleting) {
        await Chunk.deleteMany({ documentId: doc._id });
        await (Document as typeof TeamDocument).deleteOne({ _id: doc._id, status: 'deleting' });
        orphansCleaned++;
        this.orphanedRevisionsCleaned++;
      }
    }

    if (reenqueued || stalledRecovered || orphansCleaned) {
      logEvent('info', 'ingestion_reconciled', {
        workerId: this.workerId, reenqueued, stalledRecovered, orphansCleaned,
      });
    }
    return { reenqueued, stalledRecovered, orphansCleaned };
  }

  getMetrics(): IngestionWorkerMetrics {
    return {
      workerId: this.workerId,
      running: !this.shuttingDown,
      concurrency: this.config.workerConcurrency,
      activeJobs: this.activeJobs,
      processed: this.processed,
      succeeded: this.succeeded,
      failed: this.failed,
      retried: this.retried,
      stalled: this.stalled,
      casConflicts: this.casConflicts,
      reconciliationRecoveries: this.reconciliationRecoveries,
      orphanedRevisionsCleaned: this.orphanedRevisionsCleaned,
      queueWaitMs: this.queueWaitW.stats(),
      processingMs: this.processingW.stats(),
      extractMs: this.extractW.stats(),
      embedMs: this.embedW.stats(),
      indexMs: this.indexW.stats(),
    };
  }

  async getSnapshot() {
    const [counts, redisQueue] = await Promise.all([
      this.producer.getCounts(),
      this.producer.getRedisHealth(),
    ]);
    return {
      worker: this.getMetrics(),
      queue: counts,
      redisQueue,
      memory: {
        rssBytes: process.memoryUsage().rss,
        heapUsedBytes: process.memoryUsage().heapUsed,
      },
    };
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    logEvent('info', 'ingestion_worker_draining', { workerId: this.workerId, activeJobs: this.activeJobs });
    // Closing stops new jobs and waits for the current one. A long document would outlast the
    // container's stop period, so interrupt it after a short grace and hand it to the next worker.
    const interrupt = setTimeout(() => {
      for (const ac of this.activeAbort) ac.abort();
    }, SHUTDOWN_GRACE_MS);
    await this.worker.close().catch(() => undefined);
    clearTimeout(interrupt);
    await this.producer.close().catch(() => undefined);
    await this.connection.quit().catch(() => this.connection.disconnect());
    logEvent('info', 'ingestion_worker_stopped', { workerId: this.workerId });
  }
}

export async function cancelDocumentInSpace(Document: DocumentModel, Chunk: typeof TeamChunk | typeof SpaceChunk, documentId: string, generation: number, expectedVersion: number, producer?: IngestionQueueProducer) {
  const updated = await casTransition({
    Model: Document,
    documentId,
    generation,
    expectedVersion,
    allowedFrom: ACTIVE_STATUSES,
    nextStatus: 'cancelled',
    set: {
      finishedAt: new Date(),
      enqueueState: 'not_needed',
      lastErrorCode: 'CANCELLED_BY_USER',
      lastErrorMessage: 'Processing cancelled.',
    },
    unset: { workerId: 1, nextEnqueueAt: 1 },
  });
  if (producer) {
    const jobId = buildIngestionJobId(documentId, generation, 'ingest');
    await producer.removeJob(jobId).catch(() => false);
  }
  if (updated.pendingRevision && updated.pendingRevision !== updated.activeRevision) {
    await Chunk.deleteMany({ documentId, revision: updated.pendingRevision }).catch(() => undefined);
  }
  return updated;
}

export async function checkSpaceQuotaBeforeAccept(spaceId: string, byteLength: number): Promise<void> {
  const space = await Space.findById(spaceId).select('ownerId').lean();
  if (!space) throw new HttpError(404, 'Space not found.');
  const ids = await Space.distinct('_id', { ownerId: space.ownerId });
  const [used] = await SpaceFile.aggregate([
    { $match: { spaceId: { $in: ids } } },
    { $group: { _id: null, bytes: { $sum: { $binarySize: '$sourceBytes' } } } },
  ]);
  if ((used?.bytes ?? 0) + byteLength > 250 * 1024 * 1024) {
    throw new HttpError(413, 'Your spaces have a combined 250 MB file limit. Remove a file to make room.');
  }
}
