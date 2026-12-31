import type { DocumentStatus } from '../shared/contracts.js';
import { HttpError } from './config.js';
import type { Document as TeamDocument, SpaceFile } from './models.js';

export type IngestionTarget = 'team' | 'space';
export type DocumentModel = typeof TeamDocument | typeof SpaceFile;

export interface IngestionJobPayload {
  target: IngestionTarget;
  documentId: string;
  spaceId?: string;
  generation: number;
  correlationId?: string;
  mode: 'ingest' | 'reindex';
}

export class StaleWorkerError extends Error {
  constructor(message: string, public readonly reason: 'CAS_CONFLICT' | 'CANCELLED' | 'DELETED' | 'SUPERSEDED' = 'CAS_CONFLICT') {
    super(message);
    this.name = 'StaleWorkerError';
  }
}

// Explicit allowed state transition graph (single source of truth for API & worker CAS).
export const ALLOWED_TRANSITIONS: Record<DocumentStatus, readonly DocumentStatus[]> = {
  uploaded: ['queued', 'extracting', 'cancelled', 'deleting', 'failed'],
  queued: ['extracting', 'retrying', 'failed', 'cancelled', 'deleting'],
  extracting: ['chunking', 'retrying', 'failed', 'cancelled', 'deleting'],
  chunking: ['embedding', 'retrying', 'failed', 'cancelled', 'deleting'],
  embedding: ['indexing', 'retrying', 'failed', 'cancelled', 'deleting'],
  indexing: ['ready', 'retrying', 'failed', 'cancelled', 'deleting'],
  // A recovered document may move to a new generation while it is still waiting to retry.
  retrying: ['retrying', 'queued', 'extracting', 'failed', 'cancelled', 'deleting'],
  failed: ['queued', 'uploaded', 'deleting'],
  cancelled: ['queued', 'uploaded', 'deleting'],
  paused: ['queued', 'uploaded', 'extracting', 'indexing', 'deleting'],
  ready: ['deleting'],
  deleting: [],
};

export const ACTIVE_STATUSES: readonly DocumentStatus[] = [
  'uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying',
];

export const TERMINAL_NON_READY: readonly DocumentStatus[] = ['failed', 'cancelled'];

export function canTransition(from: DocumentStatus, to: DocumentStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

// Deterministic, BullMQ-safe job ID scoped to document, processing generation, and mode.
// BullMQ forbids ':' inside custom job IDs.
export function buildIngestionJobId(documentId: string, generation: number, mode: 'ingest' | 'reindex' = 'ingest'): string {
  return `im-${mode}-${documentId}-g${generation}`;
}

export function classifyIngestionError(error: unknown): {
  retryable: boolean;
  code: string;
  message: string;
  retryAfterSeconds?: number;
} {
  if (error instanceof StaleWorkerError) {
    return { retryable: false, code: error.reason, message: error.message };
  }
  if (error instanceof HttpError) {
    // 4xx validation/format errors are permanent — never waste retries.
    if (error.status >= 400 && error.status < 500 && error.status !== 429 && error.status !== 408) {
      return {
        retryable: false,
        code: error.code ?? `HTTP_${error.status}`,
        message: error.message.slice(0, 240),
      };
    }
    return {
      retryable: true,
      code: error.code ?? (error.status === 429 ? 'RATE_LIMITED' : `HTTP_${error.status}`),
      message: error.message.slice(0, 240),
      retryAfterSeconds: error.retryAfter,
    };
  }
  const errObj = error as { name?: string; code?: string; message?: string };
  if (errObj?.name === 'AbortError' || errObj?.code === 'ABORT_ERR') {
    return { retryable: true, code: 'WORKER_ABORTED', message: 'Processing interrupted and will retry.' };
  }
  const msg = typeof errObj?.message === 'string' ? errObj.message : 'Unexpected ingestion error.';
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|timeout/i.test(msg + ' ' + (errObj?.code ?? ''))) {
    return { retryable: true, code: errObj?.code ?? 'UPSTREAM_TRANSIENT', message: 'Inference service temporarily unavailable. Retrying.' };
  }
  return { retryable: true, code: 'INGESTION_ERROR', message: 'Temporary processing error. Retrying.' };
}

export interface CasTransitionArgs {
  Model: DocumentModel;
  documentId: string;
  generation: number;
  expectedVersion: number;
  allowedFrom: readonly DocumentStatus[];
  nextStatus: DocumentStatus;
  set?: Record<string, unknown>;
  unset?: Record<string, 1>;
  onConflict?: () => void;
}

export interface CasDoc {
  _id: unknown;
  status: DocumentStatus;
  generation?: number;
  processingVersion?: number;
  activeRevision?: string;
  pendingRevision?: string;
  reindex?: { revision: string; total: number; completed: number };
}

/**
 * Atomic single-document Compare-and-Swap transition.
 * Requires matching _id, generation, processingVersion, and allowed current status.
 * Increments processingVersion on every accepted transition.
 */
export async function casTransition(args: CasTransitionArgs): Promise<CasDoc> {
  const { Model, documentId, generation, expectedVersion, allowedFrom, nextStatus, set = {}, unset, onConflict } = args;
  for (const from of allowedFrom) {
    if (!canTransition(from, nextStatus)) {
      throw new Error(`Invalid transition in CAS definition: ${from} -> ${nextStatus}`);
    }
  }
  const versionFilter = expectedVersion === 0
    ? { $or: [{ processingVersion: 0 }, { processingVersion: { $exists: false } }] }
    : { processingVersion: expectedVersion };
  const generationFilter = generation === 1
    ? { $or: [{ generation: 1 }, { generation: { $exists: false } }] }
    : { generation };

  const filter = {
    _id: documentId,
    status: { $in: allowedFrom },
    $and: [versionFilter, generationFilter],
  };

  const update: Record<string, unknown> = {
    $set: { status: nextStatus, ...set },
    $inc: { processingVersion: 1 },
  };
  if (unset && Object.keys(unset).length) update.$unset = unset;

  const updated = await (Model as typeof TeamDocument).findOneAndUpdate(
    filter,
    update,
    { returnDocument: 'after' },
  ).select('_id status generation processingVersion activeRevision pendingRevision reindex').lean();

  if (!updated) {
    onConflict?.();
    const current = await (Model as typeof TeamDocument).findById(documentId)
      .select('status generation processingVersion').lean();
    if (!current) throw new StaleWorkerError('Document was deleted.', 'DELETED');
    if (current.status === 'deleting') throw new StaleWorkerError('Document is being deleted.', 'DELETED');
    if (current.status === 'cancelled') throw new StaleWorkerError('Job was cancelled.', 'CANCELLED');
    if ((current.generation ?? 1) !== generation) {
      throw new StaleWorkerError('Document moved to a newer processing generation.', 'SUPERSEDED');
    }
    throw new StaleWorkerError(
      `CAS conflict: expected v${expectedVersion} in [${allowedFrom.join(',')}], saw v${current.processingVersion ?? 0} (${current.status}).`,
      'CAS_CONFLICT',
    );
  }
  return updated as unknown as CasDoc;
}

/**
 * Atomic CAS update while keeping status unchanged (e.g. heartbeat/progress or background reindex).
 * Still enforces matching generation and status, blocking cancelled/deleted/superseded workers.
 */
export async function casHeartbeat(args: {
  Model: DocumentModel;
  documentId: string;
  generation: number;
  expectedStatus: readonly DocumentStatus[];
  workerId: string;
  set?: Record<string, unknown>;
  extraFilter?: Record<string, unknown>;
  onConflict?: () => void;
}): Promise<boolean> {
  const { Model, documentId, generation, expectedStatus, workerId, set = {}, extraFilter = {}, onConflict } = args;
  const generationFilter = generation === 1
    ? { $or: [{ generation: 1 }, { generation: { $exists: false } }] }
    : { generation };
  const result = await (Model as typeof TeamDocument).updateOne(
    {
      _id: documentId,
      status: { $in: expectedStatus },
      workerId,
      ...extraFilter,
      $and: [generationFilter],
    },
    { $set: { heartbeatAt: new Date(), ...set } },
  );
  if (!result.matchedCount) {
    onConflict?.();
    return false;
  }
  return true;
}

/**
 * Compute bounded exponential backoff delay with full jitter for retries & outbox reconciliation.
 */
export function computeBackoffMs(attempt: number, baseMs = 2000, maxMs = 60_000, retryAfterSeconds?: number): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * Math.min(1000, exp * 0.25));
  const minFromHeader = retryAfterSeconds && Number.isFinite(retryAfterSeconds)
    ? Math.min(maxMs, Math.max(1000, Math.ceil(retryAfterSeconds * 1000)))
    : 0;
  return Math.max(exp + jitter, minFromHeader);
}
