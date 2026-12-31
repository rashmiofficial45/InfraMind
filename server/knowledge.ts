import { Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { DocumentProgressRecord, DocumentRecord, DocumentStatus, IngestionAccepted, Role, Visibility } from '../shared/contracts.js';
import { account, allow, authenticate, throttle } from './auth.js';
import { HttpError, objectId, parse } from './config.js';
import { currentIndexVersion, fileSource, prepareIndex, sourceDigest, textSource } from './document-index.js';
import type { DocumentSource, IndexPlan } from './document-index.js';
import { ACTIVE_STATUSES, buildIngestionJobId, casTransition } from './ingestion-cas.js';
import type { IngestionQueueProducer } from './ingestion-queue.js';
import { cancelDocumentInSpace, checkSpaceQuotaBeforeAccept } from './ingestion-worker.js';
import { Chunk as TeamChunk, Document as TeamDocument, Space, SpaceChunk, SpaceFile } from './models.js';
import { requireSpace } from './spaces.js';
import { recordOperation } from './observability.js';
import type { Ollama } from './ollama.js';
import { pdfOcrEnabled } from './pdf-ocr.js';
import { squaredNorm } from './rag.js';
import { currentRequestId, logEvent } from './request-context.js';
import { runbooks } from './samples.js';

export function visibleDocuments(role: Role) {
  if (role === 'guest') return { _id: { $in: [] } };
  return role === 'admin' ? {} : { visibility: { $ne: 'admin' as const } };
}

const docInput = z.object({
  title: z.string().trim().max(160).optional(),
  text: z.string().max(500_000).optional(),
  visibility: z.enum(['workspace', 'admin']).default('workspace'),
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3, fieldSize: 2_000_000, parts: 5 },
});

const recordFields = 'title parts createdAt embeddingModel visibility sourceKind sampleKey indexVersion reindex reindexFailed pages ocrPages ocrEnabled unindexedPages status jobId generation processingVersion';
const progressFields = 'title status parts indexedParts indexedPage pages unindexedPages jobId generation processingVersion attempt maxAttempts enqueueState reindex lastErrorCode lastErrorMessage queuedAt startedAt finishedAt stageTimings';
type StoredDocument = InstanceType<typeof TeamDocument>;
interface IndexTiming {
  stage: 'queue' | 'parsing' | 'embedding' | 'persistence' | 'completed';
  queueMs?: number;
  parsingMs?: number;
  embeddingMs?: number;
  chunkCount?: number;
  unchanged?: boolean;
}

function bundledSource(sampleKey?: string | null) {
  return runbooks.find(sample => sample.key === sampleKey);
}

// Enabling OCR only benefits older indexes that skipped pages. Fully readable PDFs need no rebuild
// for this setting alone.
function shouldReindex(doc: Pick<StoredDocument, 'indexVersion' | 'embeddingModel' | 'ocrEnabled' | 'unindexedPages'>, embeddingModel: string) {
  return doc.indexVersion !== currentIndexVersion || doc.embeddingModel !== embeddingModel ||
    (Boolean(doc.unindexedPages?.length) && !doc.ocrEnabled && pdfOcrEnabled());
}

function documentRecord(doc: Pick<StoredDocument,
  '_id' | 'title' | 'parts' | 'createdAt' | 'embeddingModel' | 'visibility' | 'sourceKind' | 'sampleKey' |
  'indexVersion' | 'reindex' | 'reindexFailed' | 'pages' | 'ocrPages' | 'ocrEnabled' | 'unindexedPages' |
  'status' | 'jobId' | 'generation' | 'processingVersion'>,
  embeddingModel: string,
): DocumentRecord {
  // Legacy records may have searchable chunks but no original bytes. Bundled samples can recover
  // the original text by key.
  const sourceAvailable = Boolean(doc.sourceKind || bundledSource(doc.sampleKey));
  return {
    _id: doc._id.toString(),
    title: doc.title,
    parts: doc.parts,
    createdAt: doc.createdAt.toISOString(),
    embeddingModel: doc.embeddingModel,
    visibility: doc.visibility ?? undefined,
    indexVersion: doc.indexVersion ?? 0,
    indexState: doc.reindex ? 'reindexing' : doc.reindexFailed ? 'failed' :
      shouldReindex(doc, embeddingModel) ? (sourceAvailable ? 'outdated' : 'unavailable') : 'current',
    ...(doc.reindex ? { indexProgress: { completed: doc.reindex.completed, total: doc.reindex.total } } : {}),
    ...(doc.status ? { status: doc.status as DocumentStatus } : {}),
    ...(doc.jobId ? { jobId: doc.jobId } : {}),
    ...(doc.generation != null ? { generation: doc.generation } : {}),
    ...(doc.processingVersion != null ? { processingVersion: doc.processingVersion } : {}),
    ...(doc.pages != null ? { pages: doc.pages, ocrPages: doc.ocrPages ?? 0, unindexedPages: doc.unindexedPages ?? [] } : {}),
  };
}

function progressRecord(doc: Record<string, unknown>): DocumentProgressRecord {
  const iso = (v: unknown) => v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : undefined;
  return {
    _id: String(doc._id),
    title: String(doc.title ?? ''),
    status: doc.status as DocumentStatus,
    parts: Number(doc.parts ?? 0),
    ...(doc.indexedParts != null ? { indexedParts: Number(doc.indexedParts) } : {}),
    ...(doc.indexedPage != null ? { indexedPage: Number(doc.indexedPage) } : {}),
    ...(doc.pages != null ? { pages: Number(doc.pages) } : {}),
    ...(Array.isArray(doc.unindexedPages) ? { unindexedPages: doc.unindexedPages as number[] } : {}),
    ...(typeof doc.jobId === 'string' ? { jobId: doc.jobId } : {}),
    ...(typeof doc.generation === 'number' ? { generation: doc.generation } : {}),
    ...(typeof doc.processingVersion === 'number' ? { processingVersion: doc.processingVersion } : {}),
    ...(typeof doc.attempt === 'number' ? { attempt: doc.attempt } : {}),
    ...(typeof doc.maxAttempts === 'number' ? { maxAttempts: doc.maxAttempts } : {}),
    ...(doc.enqueueState ? { enqueueState: doc.enqueueState as DocumentProgressRecord['enqueueState'] } : {}),
    ...(doc.reindex ? { reindexing: true } : {}),
    ...(typeof doc.lastErrorCode === 'string' ? { lastErrorCode: doc.lastErrorCode } : {}),
    ...(typeof doc.lastErrorMessage === 'string' ? { lastErrorMessage: doc.lastErrorMessage } : {}),
    ...(iso(doc.queuedAt) ? { queuedAt: iso(doc.queuedAt) } : {}),
    ...(iso(doc.startedAt) ? { startedAt: iso(doc.startedAt) } : {}),
    ...(iso(doc.finishedAt) ? { finishedAt: iso(doc.finishedAt) } : {}),
    ...(doc.stageTimings ? { stageTimings: doc.stageTimings as DocumentProgressRecord['stageTimings'] } : {}),
  };
}

async function useRequestSignal<T>(response: Response, work: (signal: AbortSignal) => Promise<T>) {
  const cancellation = new AbortController();
  const close = () => {
    if (!response.writableEnded) cancellation.abort(new HttpError(499, 'The client disconnected.'));
  };
  response.on('close', close);
  // The client may have disconnected before the close listener was installed.
  if (response.destroyed) close();
  try { return await work(cancellation.signal); }
  finally { response.off('close', close); }
}

async function measureIndex<T>(response: Response, kind: 'ingestion' | 'reindex',
  work: (signal: AbortSignal, timing: IndexTiming) => Promise<T>,
) {
  const started = performance.now();
  const timing: IndexTiming = { stage: 'queue' };
  return useRequestSignal(response, async signal => {
    try {
      const result = await work(signal, timing);
      await recordOperation(kind, timing.unchanged ? 'unchanged' : 'indexed', started, { ...timing, stage: 'completed' });
      return result;
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code ?? `HTTP_${error.status}` : 'INTERNAL_ERROR';
      await recordOperation(kind, signal.aborted ? 'cancelled' : 'failed', started, { ...timing, errorCode });
      throw error;
    }
  });
}

async function parseSource(source: DocumentSource, signal: AbortSignal, timing: IndexTiming) {
  timing.stage = 'parsing';
  const started = performance.now();
  try {
    const plan = await prepareIndex(source, signal);
    timing.chunkCount = (timing.chunkCount ?? 0) + plan.chunks.length;
    return plan;
  } finally { timing.parsingMs = (timing.parsingMs ?? 0) + performance.now() - started; }
}

export async function reconcileDocuments(queueEnabled = false) {
  // When BullMQ durable workers own ingestion, the API process MUST NOT delete in-flight
  // documents on restart; worker reconciliation handles stalled/outbox recovery safely.
  if (queueEnabled) return;
  await reconcile(TeamDocument, TeamChunk);
  await reconcile(SpaceFile, SpaceChunk);
}

async function reconcile(Document: typeof TeamDocument, Chunk: typeof TeamChunk) {
  // The single web process owns in-flight jobs. On restart, a ready document retains its active revision.
  if (Document === SpaceFile) await SpaceFile.updateMany({
    status:'indexing',pendingRevision:{$exists:true},indexedParts:{$gt:0}
  },{$set:{status:'paused'}});
  for await (const doc of Document.find({ status: { $in: ['indexing', 'deleting'] } }).select('_id status').cursor()) {
    await Chunk.deleteMany({ documentId: doc._id });
    await Document.deleteOne({ _id: doc._id, status: doc.status });
  }
  for await (const doc of Document.find({ status: 'ready', 'reindex.revision': { $exists: true } }).select('_id activeRevision reindex').cursor()) {
    const revision = doc.reindex?.revision;
    if (!revision || revision === doc.activeRevision) continue;
    await Chunk.deleteMany({ documentId: doc._id, revision });
    await Document.updateOne({ _id: doc._id, 'reindex.revision': revision }, {
      $unset: { reindex: 1 }, $set: { reindexFailed: true },
    });
  }
}

export function knowledgeRoutes(ai: Ollama, embeddingModel: string, personal = false, queue?: IngestionQueueProducer) {
  const router = Router({ mergeParams: true });
  const Document = personal ? SpaceFile : TeamDocument;
  const Chunk = personal ? SpaceChunk : TeamChunk;
  const canWrite = personal ? allow('guest', 'viewer', 'operator', 'admin') : allow('admin', 'operator');
  if (personal) router.use(async (req, res, next) => {
    res.locals.spaceId = await requireSpace(account(req)._id, req.params.spaceId);
    next();
  });

  async function scope(res: Response, viewer: { _id: string; role: Role }) {
    if (personal) return { spaceId: await requireSpace(viewer._id, res.locals.spaceId) };
    if (viewer.role === 'viewer' || viewer.role === 'guest') throw new HttpError(403, 'Write access is required.');
    return visibleDocuments(viewer.role);
  }

  async function checkCapacity(spaceId: string, parts: number, replacing?: string) {
    // Paused uploads reserve their space for resumption. Exclude the previous copy on replacement
    // so the same file only counts once.
    const [usage] = await SpaceFile.aggregate<{parts:number}>([
      {$match: {spaceId:new Types.ObjectId(spaceId), status:{$in:['ready','paused']},
        ...(replacing && {_id:{$ne:new Types.ObjectId(replacing)}})}},
      {$group:{_id:null,parts:{$sum:'$parts'}}},
    ]);
    if ((usage?.parts ?? 0) + parts > 12000) {
      throw new HttpError(422, 'This space would exceed 12,000 passages. Create a new space or remove a file.');
    }
  }

  async function writeChunks(doc: Pick<StoredDocument, '_id' | 'title'>, revision: string, plan: IndexPlan,
    signal: AbortSignal, timing: IndexTiming, advance?: (completed: number) => Promise<void>, resume = 0, width?:number) {
    let dimensions = width;
    for (let offset = resume; offset < plan.chunks.length; offset += 8) {
      const batch = plan.chunks.slice(offset, offset + 8);
      timing.stage = 'embedding';
      const started = performance.now();
      // Give the embedding model the heading for context. Persist the original passage unchanged
      // so quote offsets still match the extracted text.
      const vectors = await ai.embed(
        batch.map(chunk => chunk.section && !chunk.text.startsWith('#') ? chunk.section + '\n' + chunk.text : chunk.text),
        signal,
        'background',
      ).finally(() => {
        timing.embeddingMs = (timing.embeddingMs ?? 0) + performance.now() - started;
      });
      dimensions ??= vectors[0]?.length;
      if (!dimensions || vectors.length !== batch.length || vectors.some(v=>v.length!==dimensions || !v.every(Number.isFinite) || !v.some(Boolean))) {
        throw new HttpError(502, 'Incomplete or invalid embedding batch. Retry indexing.');
      }
      if (vectors[0].length !== dimensions) throw new HttpError(502, 'Ollama changed embedding dimensions during indexing.');
      signal.throwIfAborted();
      timing.stage = 'persistence';
      await Chunk.insertMany(batch.map((chunk, index) => ({
        ...chunk, documentId: doc._id, title: doc.title, revision, part: offset + index + 1,
        embedding: vectors[index], embeddingNorm: squaredNorm(vectors[index]), embeddingModel,
      })));
      // A resume offset must describe stored chunks. Advancing before insertMany succeeds would
      // leave a gap after a failed write.
      await advance?.(offset + batch.length);
    }
  }

  function publishedFields(plan: IndexPlan, revision: string) {
    return {
      parts: plan.chunks.length, activeRevision: revision, indexVersion: currentIndexVersion, embeddingModel,
      ...(plan.pages === undefined ? {} : {
        pages: plan.pages, ocrPages: plan.ocrPages, ocrEnabled: plan.ocrEnabled, unindexedPages: plan.unindexedPages,
      }),
    };
  }

  async function ingest(title: string, source: DocumentSource, visibility: Visibility, signal: AbortSignal, timing: IndexTiming, sampleKey?: string, spaceId?: string, progress?: (completed:number,total:number)=>void) {
    const digest = sourceDigest(source);
    const previous = await Document.findOne({ sourceDigest: digest, visibility, ...(spaceId && { spaceId }), status: 'ready' }).select(recordFields);
    if (previous) return { created: false, record: documentRecord(previous, embeddingModel) };

    const paused = spaceId ? await SpaceFile.findOne({spaceId,sourceDigest:digest,status:'paused'}).lean() : null;
    if (spaceId) {
      // Uploads share the file slot. Deletion and reindex also take it, keeping
      // owner-wide quota checks serialized with every file write.
      const space = await Space.findById(spaceId).select('ownerId').lean();
      if (!space) throw new HttpError(404, 'Space not found.');
      // Storage is charged per owner across spaces, while the passage limit applies to each space
      // separately.
      const ids = await Space.distinct('_id', { ownerId: space.ownerId });
      const [used] = await SpaceFile.aggregate([
        { $match: { spaceId: { $in: ids } } },
        { $group: { _id: null, bytes: { $sum: { $binarySize: '$sourceBytes' } } } },
      ]);
      // A paused upload already contributes its original bytes to the aggregate.
      if (!paused && (used?.bytes ?? 0) + source.bytes.length > 250 * 1024 * 1024) {
        throw new HttpError(413, 'Your spaces have a combined 250 MB file limit. Remove a file to make room.');
      }
    }
    const plan = await parseSource(source, signal, timing);
    if (spaceId) await checkCapacity(spaceId, plan.chunks.length, paused?._id.toString());
    else if(plan.chunks.length>5000) throw new HttpError(413,'The team index cannot fit this document.');
    const revision = paused?.pendingRevision ?? randomUUID();
    let resume = 0;
    let width: number|undefined;
    if(paused){
      if(!paused.pendingRevision || paused.indexVersion!==currentIndexVersion || paused.embeddingModel!==embeddingModel || paused.parts!==plan.chunks.length)
        throw new HttpError(409,'The index format changed. Discard the paused upload before retrying.');
      // Matching file bytes and passage counts do not guarantee identical boundaries. Verify the
      // saved prefix against the fresh parse before reusing its vectors.
      const saved = SpaceChunk.find({documentId:paused._id,revision}).sort({part:1}).select('part page section text embedding embeddingModel').lean().cursor({batchSize:8});
      for await(const chunk of saved){
        signal.throwIfAborted();
        if(resume >= (paused.indexedParts??0)) break;
        const expected=plan.chunks[resume];
        width ??= chunk.embedding?.length;
        if(!expected || chunk.part!==resume+1 || chunk.text!==expected.text || chunk.page!==expected.page ||
            chunk.section!==expected.section || chunk.embeddingModel!==embeddingModel || !chunk.embedding.some(n=>n!==0) || !width || chunk.embedding?.length!==width || !chunk.embedding.every(Number.isFinite))
          throw new HttpError(409,'Paused index verification failed. Discard this upload before retrying.');
        resume++;
      }
      if(resume!==paused.indexedParts) throw new HttpError(409,'Incomplete checkpoint. Discard this upload before retrying.');
      // A crash after a batch insert can leave rows beyond the checkpoint. Drop those rows
      // before replaying the batch to avoid duplicate passage numbers.
      await SpaceChunk.deleteMany({documentId:paused._id,revision,part:{$gt:resume}});
    }
    timing.stage = 'persistence';
    const doc = paused ? await Document.findOneAndUpdate({_id:paused._id,status:'paused'},{$set:{status:'indexing'}},{returnDocument: 'after'}) : await Document.create({
      ...(spaceId && {pendingRevision:revision,indexVersion:currentIndexVersion,pages:plan.pages,unindexedPages:plan.unindexedPages}),
      title, spaceId, parts: plan.chunks.length, status: 'indexing', embeddingModel, visibility, sampleKey,
      sourceKind: source.kind, sourceBytes: source.bytes, sourceDigest: digest,
    });
    if(!doc) throw new HttpError(409,'Upload changed during resume.');
    try {
      progress?.(resume, plan.chunks.length);
      await writeChunks(doc, revision, plan, signal, timing, spaceId ? async completed => {
        await Document.updateOne({_id:doc._id,status:'indexing'},{$set:{indexedParts:completed,indexedPage:plan.chunks[completed-1]?.page}});
        progress?.(completed, plan.chunks.length);
      } : undefined,resume,width);
      signal.throwIfAborted();
      const published = await Document.findOneAndUpdate({ _id: doc._id, status: 'indexing' }, {
        $set: { ...publishedFields(plan, revision), status: 'ready' }, $unset:{indexedParts:1,pendingRevision:1,indexedPage:1},
      }, { returnDocument: 'after' }).select(recordFields);
      if (!published) throw new HttpError(409, 'The document changed during indexing. Upload it again.');
      return { created: true, record: documentRecord(published, embeddingModel) };
    } catch (error) {
      // A write can be acknowledged late. Remove incomplete uploads only if the ready state was not published.
      if(spaceId) await Document.updateOne({_id:doc._id,status:'indexing',indexedParts:{$gt:0}},{$set:{status:'paused'}});
      const abandoned = await Document.updateOne({ _id: doc._id, status: 'indexing' }, { status: 'deleting' });
      if (abandoned.modifiedCount) {
        await Chunk.deleteMany({ documentId: doc._id, revision });
        await Document.deleteOne({ _id: doc._id, status: 'deleting' });
      }
      throw error;
    }
  }

  const writes = throttle(20, 'Document request limit reached. Try again in a minute.', 60_000, 'doc_writes', 10);
  router.get('/', async (req, res) => {
    const documents = await Document.find({ status: 'ready', ...(personal ? { spaceId: res.locals.spaceId } : visibleDocuments(account(req).role)) })
      .select(recordFields).sort({ createdAt: -1 });
    res.json(documents.map(doc => documentRecord(doc, embeddingModel)));
  });

  if (personal) router.get('/progress', async (_req, res) => {
    const statuses: DocumentStatus[] = ['uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying', 'failed', 'cancelled', 'paused'];
    const jobs = await Document.find({
      spaceId: res.locals.spaceId,
      $or: [{ status: { $in: statuses } }, { status: 'ready', 'reindex.revision': { $exists: true } }],
    }).select(progressFields).sort({ updatedAt: -1 }).limit(50).lean();
    res.json(jobs.map(job => progressRecord(job as unknown as Record<string, unknown>)));
  });

  if (!personal) router.get('/progress', async (req, res) => {
    const statuses: DocumentStatus[] = ['uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying', 'failed', 'cancelled', 'paused'];
    const jobs = await Document.find({
      ...visibleDocuments(account(req).role),
      $or: [{ status: { $in: statuses } }, { status: 'ready', 'reindex.revision': { $exists: true } }],
    }).select(progressFields).sort({ updatedAt: -1 }).limit(50).lean();
    res.json(jobs.map(job => progressRecord(job as unknown as Record<string, unknown>)));
  });

  router.get('/:id/status', async (req, res) => {
    const id = parse(objectId, req.params.id);
    const filter = { _id: id, ...(personal ? { spaceId: res.locals.spaceId } : visibleDocuments(account(req).role)) };
    const doc = await Document.findOne(filter).select(progressFields + ' activeRevision reindex reindexFailed createdAt').lean();
    if (!doc) throw new HttpError(404, 'Document not found.');
    const jobState = queue && doc.jobId ? await queue.getJobState(doc.jobId) : undefined;
    res.json({
      ...progressRecord(doc as unknown as Record<string, unknown>),
      hasActiveIndex: Boolean(doc.activeRevision),
      ...(doc.reindex ? { reindex: doc.reindex } : {}),
      ...(jobState ? { queueJob: jobState } : {}),
    });
  });

  router.post('/:id/retry', canWrite, writes, async (req, res) => {
    if (!queue) throw new HttpError(409, 'Asynchronous queue is not enabled on this server.');
    const id = parse(objectId, req.params.id);
    const viewer = await authenticate(req);
    const filter = { _id: id, ...await scope(res, viewer) };
    const current = await Document.findOne(filter).select('title status generation processingVersion spaceId').lean();
    if (!current) throw new HttpError(404, 'Document not found.');
    if (!['failed', 'cancelled', 'paused'].includes(current.status)) {
      throw new HttpError(409, 'Only failed, cancelled, or paused uploads can be retried.');
    }
    const nextGeneration = (current.generation ?? 1) + 1;
    const jobId = buildIngestionJobId(id, nextGeneration, 'ingest');
    const updated = await casTransition({
      Model: Document,
      documentId: id,
      generation: current.generation ?? 1,
      expectedVersion: current.processingVersion ?? 0,
      allowedFrom: ['failed', 'cancelled', 'paused'],
      nextStatus: 'uploaded',
      set: {
        generation: nextGeneration,
        jobId,
        correlationId: currentRequestId(),
        enqueueState: 'pending',
        enqueueAttempts: 0,
        nextEnqueueAt: new Date(),
        attempt: 0,
        maxAttempts: queue.maxAttempts,
      },
      // Only a paused upload resumes its staged passages. Otherwise start a fresh revision, because
      // the stopped run may still be removing the old one.
      unset: { ...(current.status === 'paused' ? {} : { pendingRevision: 1 as const }), lastErrorCode: 1, lastErrorMessage: 1, finishedAt: 1, startedAt: 1, workerId: 1, outboxLastError: 1 },
    });
    let enqueueState: 'pending' | 'enqueued' = 'pending';
    let finalStatus: DocumentStatus = 'uploaded';
    try {
      await queue.enqueue({
        target: personal ? 'space' : 'team',
        documentId: id,
        ...(personal ? { spaceId: String(res.locals.spaceId) } : {}),
        generation: nextGeneration,
        correlationId: currentRequestId(),
        mode: 'ingest',
      });
      await casTransition({
        Model: Document,
        documentId: id,
        generation: nextGeneration,
        expectedVersion: updated.processingVersion ?? 0,
        allowedFrom: ['uploaded'],
        nextStatus: 'queued',
        set: { enqueueState: 'enqueued', queuedAt: new Date() },
        unset: { nextEnqueueAt: 1 },
      });
      enqueueState = 'enqueued';
      finalStatus = 'queued';
    } catch {
      logEvent('warn', 'ingestion_retry_outbox_pending', { documentId: id, generation: nextGeneration });
    }
    const payload: IngestionAccepted = {
      documentId: id, jobId, generation: nextGeneration, status: finalStatus, enqueueState, title: current.title,
    };
    res.status(202).json(payload);
  });

  router.post('/:id/cancel', canWrite, writes, async (req, res) => {
    const id = parse(objectId, req.params.id);
    const viewer = await authenticate(req);
    const filter = { _id: id, ...await scope(res, viewer) };
    const current = await Document.findOne(filter).select('status generation processingVersion').lean();
    if (!current) throw new HttpError(404, 'Document not found.');
    if (!ACTIVE_STATUSES.includes(current.status as DocumentStatus)) {
      throw new HttpError(409, 'This document is not currently processing.');
    }
    const cancelled = await cancelDocumentInSpace(
      Document, Chunk, id, current.generation ?? 1, current.processingVersion ?? 0, queue,
    );
    res.json({
      documentId: id,
      status: cancelled.status,
      generation: cancelled.generation ?? 1,
      processingVersion: cancelled.processingVersion ?? 0,
    });
  });

  router.post('/', canWrite, writes, upload.single('file'), async (req, res) => {
    // Asynchronous durable BullMQ ingestion path (HTTP 202 + deterministic jobId + MongoDB outbox).
    const wantsLegacySync = req.get('accept') === 'application/x-ndjson' && req.query.sync === '1';
    if (queue && !wantsLegacySync) {
      const { title, text, visibility } = parse(docInput, req.body ?? {});
      if (visibility === 'admin' && (personal || account(req).role !== 'admin')) {
        throw new HttpError(403, 'Administrator access is required.');
      }
      if (req.file && text?.trim()) throw new HttpError(400, 'Choose a file or paste text before indexing. Both inputs are filled.');
      if (!req.file && !text?.trim()) throw new HttpError(400, 'Upload a file or paste text.');
      const source = req.file ? fileSource(req.file) : textSource(text!);
      const label = title || req.file?.originalname.trim().slice(0, 160) || 'Untitled runbook';
      const digest = sourceDigest(source);
      const viewer = await authenticate(req);
      await scope(res, viewer);
      if (visibility === 'admin' && viewer.role !== 'admin') {
        throw new HttpError(403, 'Your account does not have access to this action.');
      }

      // Check existing document by digest (duplicate upload prevention!).
      const existing = await Document.findOne({
        sourceDigest: digest,
        ...(personal ? { spaceId: res.locals.spaceId } : { visibility }),
      }).select(recordFields + ' enqueueState').lean();
      if (existing) {
        if (existing.status === 'ready') {
          res.status(200).json({ ...documentRecord(existing as unknown as StoredDocument, embeddingModel), alreadyIndexed: true });
          return;
        }
        if (ACTIVE_STATUSES.includes(existing.status as DocumentStatus)) {
          const accepted: IngestionAccepted = {
            documentId: String(existing._id),
            jobId: existing.jobId ?? buildIngestionJobId(String(existing._id), existing.generation ?? 1, 'ingest'),
            generation: existing.generation ?? 1,
            status: existing.status as DocumentStatus,
            enqueueState: (existing.enqueueState as 'pending' | 'enqueued') ?? 'enqueued',
            duplicate: true,
            title: existing.title,
          };
          res.status(202).json(accepted);
          return;
        }
        // Failed/cancelled/paused upload with identical digest: atomically bump generation & re-enqueue!
        const nextGen = (existing.generation ?? 1) + 1;
        const jobId = buildIngestionJobId(String(existing._id), nextGen, 'ingest');
        const updated = await casTransition({
          Model: Document,
          documentId: String(existing._id),
          generation: existing.generation ?? 1,
          expectedVersion: existing.processingVersion ?? 0,
          allowedFrom: ['failed', 'cancelled', 'paused'],
          nextStatus: 'uploaded',
          set: {
            title: label,
            generation: nextGen,
            jobId,
            correlationId: currentRequestId(),
            enqueueState: 'pending',
            enqueueAttempts: 0,
            nextEnqueueAt: new Date(),
            attempt: 0,
            maxAttempts: queue.maxAttempts,
          },
          unset: { ...(existing.status === 'paused' ? {} : { pendingRevision: 1 as const }), lastErrorCode: 1, lastErrorMessage: 1, finishedAt: 1, startedAt: 1, workerId: 1, outboxLastError: 1 },
        });
        let enqueueState: 'pending' | 'enqueued' = 'pending';
        let finalStatus: DocumentStatus = 'uploaded';
        try {
          await queue.enqueue({
            target: personal ? 'space' : 'team',
            documentId: String(existing._id),
            ...(personal ? { spaceId: String(res.locals.spaceId) } : {}),
            generation: nextGen,
            correlationId: currentRequestId(),
            mode: 'ingest',
          });
          await casTransition({
            Model: Document,
            documentId: String(existing._id),
            generation: nextGen,
            expectedVersion: updated.processingVersion ?? 0,
            allowedFrom: ['uploaded'],
            nextStatus: 'queued',
            set: { enqueueState: 'enqueued', queuedAt: new Date() },
            unset: { nextEnqueueAt: 1 },
          });
          enqueueState = 'enqueued';
          finalStatus = 'queued';
        } catch {
          logEvent('warn', 'ingestion_outbox_pending', { documentId: String(existing._id), generation: nextGen });
        }
        const accepted: IngestionAccepted = {
          documentId: String(existing._id), jobId, generation: nextGen, status: finalStatus, enqueueState, duplicate: true, title: label,
        };
        res.status(202).json(accepted);
        return;
      }

      if (personal) await checkSpaceQuotaBeforeAccept(String(res.locals.spaceId), source.bytes.length);

      // Step 1: Durably persist upload bytes + outbox metadata in MongoDB FIRST.
      const docId = new Types.ObjectId();
      const generation = 1;
      const jobId = buildIngestionJobId(docId.toString(), generation, 'ingest');
      let created;
      try {
        created = await Document.create({
          _id: docId,
          title: label,
          spaceId: personal ? res.locals.spaceId : undefined,
          parts: 0,
          status: 'uploaded',
          embeddingModel,
          visibility,
          sourceKind: source.kind,
          sourceBytes: source.bytes,
          sourceDigest: digest,
          indexVersion: currentIndexVersion,
          generation,
          processingVersion: 1,
          jobId,
          correlationId: currentRequestId(),
          enqueueState: 'pending',
          enqueueAttempts: 0,
          nextEnqueueAt: new Date(),
          attempt: 0,
          maxAttempts: queue.maxAttempts,
        });
      } catch (err) {
        // Concurrent identical upload lost the unique-index race: return the winning job idempotently!
        if ((err as { code?: number })?.code === 11000) {
          const winner = await Document.findOne({
            sourceDigest: digest,
            ...(personal ? { spaceId: res.locals.spaceId } : { visibility }),
          }).select(recordFields + ' enqueueState').lean();
          if (winner) {
            if (winner.status === 'ready') {
              res.status(200).json({ ...documentRecord(winner as unknown as StoredDocument, embeddingModel), alreadyIndexed: true });
              return;
            }
            const accepted: IngestionAccepted = {
              documentId: String(winner._id),
              jobId: winner.jobId ?? buildIngestionJobId(String(winner._id), winner.generation ?? 1, 'ingest'),
              generation: winner.generation ?? 1,
              status: winner.status as DocumentStatus,
              enqueueState: (winner.enqueueState as 'pending' | 'enqueued') ?? 'enqueued',
              duplicate: true,
              title: winner.title,
            };
            res.status(202).json(accepted);
            return;
          }
        }
        throw err;
      }

      // Step 2: Best-effort immediate BullMQ enqueue; on Redis outage, outbox reconciliation picks it up cleanly!
      let enqueueState: 'pending' | 'enqueued' = 'pending';
      let finalStatus: DocumentStatus = 'uploaded';
      try {
        await queue.enqueue({
          target: personal ? 'space' : 'team',
          documentId: docId.toString(),
          ...(personal ? { spaceId: String(res.locals.spaceId) } : {}),
          generation,
          correlationId: currentRequestId(),
          mode: 'ingest',
        });
        await casTransition({
          Model: Document,
          documentId: docId.toString(),
          generation,
          expectedVersion: 1,
          allowedFrom: ['uploaded'],
          nextStatus: 'queued',
          set: { enqueueState: 'enqueued', queuedAt: new Date() },
          unset: { nextEnqueueAt: 1 },
        }).catch(() => undefined);
        enqueueState = 'enqueued';
        finalStatus = 'queued';
      } catch {
        logEvent('warn', 'ingestion_outbox_pending', { documentId: docId.toString(), generation });
      }
      const accepted: IngestionAccepted = {
        documentId: created._id.toString(),
        jobId,
        generation,
        status: finalStatus,
        enqueueState,
        duplicate: false,
        title: label,
      };
      res.status(202).json(accepted);
      return;
    }

    // Send headers only after validation, queue admission and authorization.
    // A progress frame never acknowledges publication. Only "done" does.
    const stream = personal && req.get('accept') === 'application/x-ndjson';
    let pulse: NodeJS.Timeout | undefined;
    const frame = (data: object) => {
      if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write(JSON.stringify(data) + '\n');
    };
    const progress = stream ? (completed: number, total: number) => {
      if (!res.headersSent) {
        res.set({'Content-Type':'application/x-ndjson', 'X-Accel-Buffering':'no', 'Cache-Control':'no-store'});
        pulse = setInterval(() => frame({type:'heartbeat'}), 15000);
      }
      frame({type:'progress', completed, total});
    } : undefined;
    try {
      const result = await measureIndex(res, 'ingestion', async (signal, timing) => {
        timing.stage = 'parsing';
        const { title, text, visibility } = parse(docInput, req.body ?? {});
        if (visibility === 'admin' && (personal || account(req).role !== 'admin')) throw new HttpError(403, 'Administrator access is required.');
        if (req.file && text?.trim()) throw new HttpError(400, 'Choose a file or paste text before indexing. Both inputs are filled.');
        if (!req.file && !text?.trim()) throw new HttpError(400, 'Upload a file or paste text.');
        const source = req.file ? fileSource(req.file) : textSource(text!);
        const label = title || req.file?.originalname.trim().slice(0, 160) || 'Untitled runbook';
        timing.stage = 'queue';
        const queued = performance.now();
        return ai.exclusive(async () => {
          timing.queueMs = performance.now() - queued;
          const viewer = await authenticate(req);
          await scope(res, viewer);
          if (visibility === 'admin' && viewer.role !== 'admin') {
            throw new HttpError(403, 'Your account does not have access to this action.');
          }
          const upload = await ingest(label, source, visibility, signal, timing, undefined, res.locals.spaceId, progress);
          timing.unchanged = !upload.created;
          return upload;
        }, signal, personal ? 'files' : 'both');
      });
      const record = { ...result.record, alreadyIndexed: !result.created };
      if (stream) {
        if (!res.headersSent) res.set('Content-Type','application/x-ndjson');
        res.end(JSON.stringify({type:'done',record})+'\n');
      } else res.status(result.created ? 201 : 200).json(record);
    } catch (error) {
      if (!res.headersSent) throw error;
      if (!res.destroyed) res.end(JSON.stringify({type:'error', error:'Indexing interrupted. Check your files before retrying.'})+'\n');
    } finally {
      clearInterval(pulse);
    }
  });

  if (!personal) router.post('/samples', canWrite, writes, async (req, res) => {
    const queued = performance.now();
    const indexed = await measureIndex(res, 'ingestion', (signal, timing) => ai.exclusive(async () => {
      timing.queueMs = performance.now() - queued;
      if ((await authenticate(req)).role === 'viewer') throw new HttpError(403, 'Write access is required.');
      let added = 0;
      for (const sample of runbooks) {
        signal.throwIfAborted();
        const existing = await Document.exists({ status: 'ready', visibility: { $ne: 'admin' as const }, sampleKey: sample.key });
        if (existing) continue;
        const result = await ingest(sample.title, textSource(sample.text), 'workspace', signal, timing, sample.key);
        if (result.created) added++;
      }
      timing.unchanged = !added;
      return added;
    }, signal));
    res.json({ indexed });
  });

  router.post('/:id/reindex', canWrite, writes, async (req, res) => {
    const id = parse(objectId, req.params.id);
    if (queue) {
      const viewer = await authenticate(req);
      const filter = { _id: id, status: 'ready' as const, ...await scope(res, viewer) };
      const current = await Document.findOne(filter).select('title activeRevision reindex sourceKind sampleKey embeddingModel indexVersion unindexedPages ocrEnabled generation processingVersion').lean();
      if (!current) throw new HttpError(404, 'Document not found.');
      if (current.reindex) throw new HttpError(409, 'Re-indexing is already in progress for this document.');
      if (!current.sourceKind && !bundledSource(current.sampleKey)) {
        throw new HttpError(409, 'The original file is unavailable. Upload the original document again to update its index.');
      }
      const revision = randomUUID();
      const nextGen = (current.generation ?? 1) + 1;
      const jobId = buildIngestionJobId(id, nextGen, 'reindex');
      const acquired = await Document.updateOne(
        { ...filter, activeRevision: current.activeRevision ?? null, reindex: null },
        {
          $set: {
            reindex: { revision, total: 0, completed: 0 },
            generation: nextGen,
            jobId,
            correlationId: currentRequestId(),
            enqueueState: 'pending',
            enqueueAttempts: 0,
            nextEnqueueAt: new Date(),
            attempt: 0,
            maxAttempts: queue.maxAttempts,
          },
          $unset: { reindexFailed: 1 },
          $inc: { processingVersion: 1 },
        },
      );
      if (!acquired.modifiedCount) throw new HttpError(409, 'The document changed before re-indexing. Refresh and retry.');
      let enqueueState: 'pending' | 'enqueued' = 'pending';
      try {
        await queue.enqueue({
          target: personal ? 'space' : 'team',
          documentId: id,
          ...(personal ? { spaceId: String(res.locals.spaceId) } : {}),
          generation: nextGen,
          correlationId: currentRequestId(),
          mode: 'reindex',
        });
        await Document.updateOne({ _id: id, generation: nextGen }, { $set: { enqueueState: 'enqueued', queuedAt: new Date() }, $unset: { nextEnqueueAt: 1 } });
        enqueueState = 'enqueued';
      } catch {
        logEvent('warn', 'ingestion_reindex_outbox_pending', { documentId: id, generation: nextGen });
      }
      res.status(202).json({
        documentId: id, jobId, generation: nextGen, status: 'ready', reindex: true, enqueueState, title: current.title,
      });
      return;
    }
    const queued = performance.now();
    const record = await measureIndex(res, 'reindex', (signal, timing) => ai.exclusive(async () => {
      timing.queueMs = performance.now() - queued;
      timing.stage = 'persistence';
      const viewer = await authenticate(req);
      const filter = { _id: id, status: 'ready' as const, ...await scope(res, viewer) };
      const current = await Document.findOne(filter).select('+sourceBytes');
      if (!current) throw new HttpError(404, 'Document not found.');
      if (current.reindex) throw new HttpError(409, 'Re-indexing is already in progress for this document.');
      if (!shouldReindex(current, embeddingModel) && !current.reindexFailed) {
        timing.unchanged = true;
        return documentRecord(current, embeddingModel);
      }
      const sample = bundledSource(current.sampleKey);
      const source: DocumentSource | undefined = current.sourceKind && current.sourceBytes
        ? { kind: current.sourceKind, bytes: current.sourceBytes } : sample ? textSource(sample.text) : undefined;
      if (!source) throw new HttpError(409, 'The original file is unavailable. Upload the original document again to update its index.');
      signal.throwIfAborted();
      const revision = randomUUID();
      // Claim the revision we inspected. An intervening publish or another active rebuild makes
      // this job stale before it spends any embedding work.
      const acquired = await Document.updateOne({
        ...filter, activeRevision: current.activeRevision ?? null, reindex: null,
      }, { $set: { reindex: { revision, total: 0, completed: 0 } }, $unset: { reindexFailed: 1 } });
      if (!acquired.modifiedCount) throw new HttpError(409, 'The document changed before re-indexing. Refresh and retry.');
      const staged = { ...filter, 'reindex.revision': revision };
      let published: StoredDocument;
      try {
        const plan = await parseSource(source, signal, timing);
        if (personal) await checkCapacity(res.locals.spaceId, plan.chunks.length, id);
        timing.stage = 'persistence';
        const progress = await Document.updateOne(staged, { $set: { 'reindex.total': plan.chunks.length } });
        if (!progress.matchedCount) throw new HttpError(409, 'The indexing job was superseded.');
        await writeChunks(current, revision, plan, signal, timing, async completed => {
          const progress = await Document.updateOne(staged, { $set: { 'reindex.completed': completed } });
          if (!progress.matchedCount) throw new HttpError(409, 'The indexing job was superseded.');
        });
        signal.throwIfAborted();
        // Readers follow activeRevision. Switch that pointer and its passage count together only
        // after the last batch is stored, so searches can keep using the old index throughout the
        // rebuild.
        const swapped = await Document.findOneAndUpdate(staged, {
          $set: publishedFields(plan, revision),
          $unset: { reindex: 1, reindexFailed: 1 },
        }, { returnDocument: 'after' }).select(recordFields);
        if (!swapped) throw new HttpError(409, 'The document changed during re-indexing. Refresh and retry.');
        published = swapped;
      } catch (error) {
        // Only the owner of an unpublished revision can discard it, even if the swap acknowledgement was lost.
        const failed = await Document.updateOne({ ...staged, activeRevision: { $ne: revision } }, {
          $unset: { reindex: 1 }, $set: { reindexFailed: true },
        });
        if (failed.modifiedCount) await Chunk.deleteMany({ documentId: current._id, revision });
        throw error;
      }
      try { await Chunk.deleteMany({ documentId: current._id, revision: current.activeRevision ?? null }); }
      catch { logEvent('warn', 'retired_index_cleanup_failed'); }
      return documentRecord(published, embeddingModel);
    }, signal));
    res.json(record);
  });

  router.delete('/:id', canWrite, writes, async (req, res) => {
    const id = parse(objectId, req.params.id);
    if (queue) {
      const viewer = await authenticate(req);
      const allowedStatuses: DocumentStatus[] = personal
        ? ['ready', 'paused', 'uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying', 'failed', 'cancelled']
        : ['ready', 'uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying', 'failed', 'cancelled'];
      const filter = { _id: id, status: { $in: allowedStatuses }, ...await scope(res, viewer) };
      const doc = await Document.findOneAndUpdate(
        filter,
        { $set: { status: 'deleting', enqueueState: 'not_needed' }, $unset: { workerId: 1, nextEnqueueAt: 1 }, $inc: { processingVersion: 1 } },
        { returnDocument: 'before' },
      ).select('jobId generation').lean();
      if (!doc) throw new HttpError(404, 'Document not found.');
      if (doc.jobId) await queue.removeJob(doc.jobId).catch(() => false);
      await Chunk.deleteMany({ documentId: doc._id });
      await Document.deleteOne({ _id: doc._id, status: 'deleting' });
      res.sendStatus(204);
      return;
    }
    await useRequestSignal(res, signal => ai.exclusive(async () => {
      const viewer = await authenticate(req);
      const filter = { _id: id, status: personal ? {$in:['ready','paused'] as ('ready'|'paused')[]} : 'ready' as const, ...await scope(res, viewer) };
      signal.throwIfAborted();
      const doc = await Document.findOneAndUpdate({ ...filter, reindex: null }, { status: 'deleting' });
      if (!doc) {
        if (await Document.exists(filter)) throw new HttpError(409, 'Wait for re-indexing to complete before deleting the document.');
        throw new HttpError(404, 'Document not found.');
      }
      await Chunk.deleteMany({ documentId: doc._id });
      await Document.deleteOne({ _id: doc._id, status: 'deleting' });
    }, signal));
    res.sendStatus(204);
  });

  return router;
}
