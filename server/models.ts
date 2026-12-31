import { Schema, model } from 'mongoose';
import { documentStatuses, incidentStatuses, priorities, roles } from '../shared/contracts.js';

const objectId = Schema.Types.ObjectId;

const reindexSchema = new Schema({
  revision: { type: String, required: true },
  total: { type: Number, required: true },
  completed: { type: Number, required: true },
}, { _id: false });

const stageTimingsSchema = new Schema({
  queueWaitMs: Number,
  extractMs: Number,
  chunkMs: Number,
  embedMs: Number,
  indexMs: Number,
  totalMs: Number,
}, { _id: false });

const docSchema = new Schema({
  spaceId: objectId,
  title: { type: String, required: true },
  parts: { type: Number, required: true },
  status: { type: String, required: true, enum: documentStatuses },
  embeddingModel: { type: String, required: true },
  visibility: { type: String, enum: ['workspace', 'admin'], default: 'workspace' },
  sampleKey: String,
  sourceKind: { type: String, enum: ['text', 'pdf'] },
  sourceBytes: { type: Buffer, select: false },
  sourceDigest: { type: String, select: false },
  indexVersion: Number, indexedParts: Number, pendingRevision: String, indexedPage: Number,
  activeRevision: String,
  reindex: reindexSchema,
  reindexFailed: Boolean,
  pages: Number,
  ocrPages: Number,
  ocrEnabled: Boolean,
  unindexedPages: { type: [Number], default: undefined },
  // Phase 8 durable ingestion, CAS, outbox & observability fields (all additive & optional).
  processingVersion: { type: Number, default: 0 },
  generation: { type: Number, default: 1 },
  jobId: String,
  correlationId: String,
  workerId: String,
  attempt: Number,
  maxAttempts: Number,
  enqueueState: { type: String, enum: ['pending', 'enqueued', 'not_needed'] },
  enqueueAttempts: Number,
  nextEnqueueAt: Date,
  outboxLastError: String,
  lastErrorCode: String,
  lastErrorMessage: String,
  queuedAt: Date,
  startedAt: Date,
  finishedAt: Date,
  heartbeatAt: Date,
  stageTimings: { type: stageTimingsSchema, default: undefined },
}, { timestamps: true });
docSchema.index({ sampleKey: 1, embeddingModel: 1, visibility: 1 }, { unique: true, partialFilterExpression: { sampleKey: { $exists: true } } });
// Deduplicate within a visibility level. An admin-only copy must never prevent a workspace copy of
// the same file from being indexed.
docSchema.index({ sourceDigest: 1, visibility: 1 }, { unique: true, partialFilterExpression: { sourceDigest: { $type: 'string' } } });
docSchema.index({ status: 1, embeddingModel: 1 });
docSchema.index({ status: 1, visibility: 1, createdAt: -1 });
docSchema.index({ status: 1, enqueueState: 1, nextEnqueueAt: 1 });
docSchema.index({ status: 1, heartbeatAt: 1 });

const chunkSchema = new Schema({
  documentId: { type: objectId, required: true, index: true },
  title: { type: String, required: true },
  part: { type: Number, required: true },
  page: Number, section: String,
  revision: String,
  text: { type: String, required: true },
  embedding: { type: [Number], required: true },
  // Optional precomputed squared L2 norm (backward compatible with existing chunks).
  embeddingNorm: Number,
  embeddingModel: { type: String, required: true },
}, { timestamps: true });
chunkSchema.index({ documentId: 1, revision: 1 });
chunkSchema.index({ documentId: 1, revision: 1, part: 1 });

const incidentSchema = new Schema({
  title: { type: String, required: true },
  description: { type: String, required: true },
  priority: { type: String, enum: priorities, required: true },
  status: { type: String, enum: incidentStatuses, required: true, index: true },
  resolution: String,
  embedding: { type: [Number], default: undefined },
  embeddingModel: String,
}, { timestamps: true });
incidentSchema.index({ createdAt: -1 });
incidentSchema.index({ status: 1, updatedAt: -1 });

const userSchema = new Schema({
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: roles, required: true },
  disabled: { type: Boolean, default: false },
}, { timestamps: true });

const sessionSchema = new Schema({
  userId: { type: objectId, required: true, index: true },
  digest: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

const evidenceSchema = new Schema({
  id: Number, recordId: String, kind: String, title: String, part: Number, page: Number, section: String, passageId: String,
  text: String, score: Number, semantic: Number, keyword: Number,
}, { _id: false });

const citationRangeSchema = new Schema({ start: Number, end: Number }, { _id: false });
const citationSchema = new Schema({ sourceId: Number, at: Number, ranges: [citationRangeSchema] }, { _id: false });

const lookupSchema = new Schema({
  markdown: Boolean,
  kind: { type: String, enum: ['web', 'location'], required: true },
  provider: String, query: String,
  status: { type: String, enum: ['found', 'partial', 'empty'] },
  links: [new Schema({ title: String, url: String }, { _id: false })],
}, { _id: false });

const executionSchema = new Schema({
  authMs: Number,
  gatewayQueueMs: Number,
  embeddingMs: Number,
  generations: { type: [new Schema({
    promptTokens: Number, tokens: Number, tokensPerSecond: Number, promptTokensPerSecond: Number,
    modelLoadMs: Number, promptEvalMs: Number, generationMs: Number, totalDurationMs: Number,
    firstTokenMs: Number, gatewayQueueMs: Number, doneReason: String, truncated: Boolean,
  }, { _id: false })], default: undefined },
  stages: [new Schema({ name: String, elapsedMs: Number }, { _id: false })],
  elapsedMs: Number, firstTextMs: Number, evidenceCount: Number,
  requestedParts: Number, coveredParts: Number, toolCalls: Number, model: String,
  embedCacheHits: Number, embedCacheMisses: Number, estimatedPromptTokens: Number, promptOverflow: Boolean,
}, { _id: false });

const scopedFileSchema = new Schema({ id: String, title: String }, { _id: false });

const turnSchema = new Schema({
  execution: { type: executionSchema, default: undefined },
  tool: { type: lookupSchema, default: undefined },
  scopedFile: { type: scopedFileSchema, default: undefined },
  askedAt: Date,
  question: { type: String, required: true },
  answer: { type: String, required: true },
  sources: [evidenceSchema],
  citations: { type: [citationSchema], default: undefined },
  state: { type: String, required: true, enum: ['answered', 'partial', 'abstained', 'insufficient', 'general'] },
  refused: Boolean,
}, { _id: false });

const conversationSchema = new Schema({
  spaceId: objectId,
  ownerId: { type: objectId, required: true },
  title: { type: String, required: true },
  pinned: Boolean,
  turns: [turnSchema],
}, { timestamps: true, optimisticConcurrency: true });
conversationSchema.index({ ownerId: 1, updatedAt: -1 });
conversationSchema.index({ ownerId: 1, pinned: -1, updatedAt: -1, _id: -1 });
conversationSchema.index({ spaceId: 1 });

const operationSchema = new Schema({
  kind: { type: String, required: true },
  outcome: { type: String, required: true },
  latencyMs: { type: Number, required: true },
  requestId: String,
  stage: String,
  errorCode: String,
  parsingMs: Number,
  authMs: Number,
  retrievalMs: Number,
  embeddingMs: Number,
  queueMs: Number,
  gatewayQueueMs: Number,
  promptBuildMs: Number,
  validationMs: Number,
  firstResponseMs: Number,
  firstVisibleAnswerMs: Number,
  firstTokenMs: Number,
  modelLoadMs: Number,
  promptEvalMs: Number,
  generationMs: Number,
  totalDurationMs: Number,
  promptTokens: Number,
  promptTokensPerSecond: Number,
  tokens: Number,
  tokensPerSecond: Number,
  doneReason: String,
  truncated: Boolean,
  estimatedPromptTokens: Number,
  promptBudgetTokens: Number,
  droppedEvidenceCount: Number,
  promptOverflow: Boolean,
  embedCacheHits: Number,
  embedCacheMisses: Number,
  chunkCount: Number,
  sourceCount: Number,
  citationCount: Number,
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

// Physical separation keeps team queries and administrative tools out of private libraries.
const spaceSchema = new Schema({
  ownerId: { type: objectId, required: true },
  name: { type: String, required: true, maxlength: 64 },
  nameKey: { type: String, required: true },
}, { timestamps: true });
spaceSchema.index({ ownerId: 1, nameKey: 1 }, { unique: true });
const privateFiles = docSchema.clone();
privateFiles.path('spaceId').required(true);
privateFiles.clearIndexes();
// Scope duplicates to one space so a match elsewhere reveals nothing about another library.
privateFiles.index({ spaceId: 1, sourceDigest: 1 }, { unique: true });
privateFiles.index({ spaceId: 1, status: 1, createdAt: -1 });
privateFiles.index({ status: 1, enqueueState: 1, nextEnqueueAt: 1 });
privateFiles.index({ status: 1, heartbeatAt: 1 });
export const Space = model('Space', spaceSchema);
export const SpaceFile = model('SpaceFile', privateFiles);
export const SpaceChunk = model('SpaceChunk', chunkSchema);
export const Document = model('Document', docSchema);
export const Chunk = model('Chunk', chunkSchema);
export const Incident = model('Incident', incidentSchema);
export const User = model('User', userSchema);
export const Session = model('Session', sessionSchema);
export const Conversation = model('Conversation', conversationSchema);
export const Operation = model('Operation', operationSchema);
