import { Schema, model } from 'mongoose';
import { incidentStatuses, priorities, roles } from '../shared/contracts.js';

const objectId = Schema.Types.ObjectId;

const reindexSchema = new Schema({
  revision: { type: String, required: true },
  total: { type: Number, required: true },
  completed: { type: Number, required: true },
}, { _id: false });

const docSchema = new Schema({
  spaceId: objectId,
  title: { type: String, required: true },
  parts: { type: Number, required: true },
  status: { type: String, required: true, enum: ['indexing', 'paused', 'ready', 'deleting'] },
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
}, { timestamps: true });
docSchema.index({ sampleKey: 1, embeddingModel: 1, visibility: 1 }, { unique: true, partialFilterExpression: { sampleKey: { $exists: true } } });
docSchema.index({ sourceDigest: 1, visibility: 1 }, { unique: true, partialFilterExpression: { sourceDigest: { $type: 'string' } } });
docSchema.index({ status: 1, embeddingModel: 1 });

const chunkSchema = new Schema({
  documentId: { type: objectId, required: true, index: true },
  title: { type: String, required: true },
  part: { type: Number, required: true },
  page: Number, section: String,
  revision: String,
  text: { type: String, required: true },
  embedding: { type: [Number], required: true },
  embeddingModel: { type: String, required: true },
}, { timestamps: true });
chunkSchema.index({ documentId: 1, revision: 1 });

const incidentSchema = new Schema({
  title: { type: String, required: true },
  description: { type: String, required: true },
  priority: { type: String, enum: priorities, required: true },
  status: { type: String, enum: incidentStatuses, required: true, index: true },
  resolution: String,
  embedding: { type: [Number], default: undefined },
  embeddingModel: String,
}, { timestamps: true });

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
  embeddingMs: Number,
  generations: { type: [new Schema({
    promptTokens: Number, tokens: Number, tokensPerSecond: Number,
    modelLoadMs: Number, promptEvalMs: Number, generationMs: Number, firstTokenMs: Number,
  }, { _id: false })], default: undefined },
  stages: [new Schema({ name: String, elapsedMs: Number }, { _id: false })],
  elapsedMs: Number, firstTextMs: Number, evidenceCount: Number,
  requestedParts: Number, coveredParts: Number, toolCalls: Number, model: String,
}, { _id: false });

const turnSchema = new Schema({
  execution: { type: executionSchema, default: undefined },
  tool: { type: lookupSchema, default: undefined },
  question: { type: String, required: true },
  answer: { type: String, required: true },
  sources: [evidenceSchema],
  citations: { type: [citationSchema], default: undefined },
  state: { type: String, required: true, enum: ['answered', 'partial', 'abstained', 'insufficient'] },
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

const operationSchema = new Schema({
  kind: { type: String, required: true },
  outcome: { type: String, required: true },
  latencyMs: { type: Number, required: true },
  requestId: String,
  stage: String,
  errorCode: String,
  parsingMs: Number,
  retrievalMs: Number,
  embeddingMs: Number,
  queueMs: Number,
  firstResponseMs: Number,
  firstTokenMs: Number,
  modelLoadMs: Number,
  promptEvalMs: Number,
  generationMs: Number,
  promptTokens: Number,
  tokens: Number,
  tokensPerSecond: Number,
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
privateFiles.index({ spaceId: 1, sourceDigest: 1 }, { unique: true });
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
