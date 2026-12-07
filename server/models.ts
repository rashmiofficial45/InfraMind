import { Schema, model } from 'mongoose';
import { incidentStatuses, priorities, roles } from '../shared/contracts.js';

const objectId = Schema.Types.ObjectId;

const docSchema = new Schema({
  title: { type: String, required: true },
  parts: { type: Number, required: true },
  status: { type: String, required: true, enum: ['indexing', 'ready', 'deleting'] },
  embeddingModel: { type: String, required: true },
  visibility: { type: String, enum: ['workspace', 'admin'], default: 'workspace' },
  sampleKey: String,
}, { timestamps: true });
docSchema.index({ sampleKey: 1, embeddingModel: 1, visibility: 1 }, { unique: true, partialFilterExpression: { sampleKey: { $exists: true } } });
docSchema.index({ status: 1, embeddingModel: 1 });

const chunkSchema = new Schema({
  documentId: { type: objectId, required: true, index: true },
  title: { type: String, required: true },
  part: { type: Number, required: true },
  text: { type: String, required: true },
  embedding: { type: [Number], required: true },
  embeddingModel: { type: String, required: true },
}, { timestamps: true });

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
  id: Number, recordId: String, kind: String, title: String, part: Number,
  text: String, score: Number, semantic: Number, keyword: Number,
}, { _id: false });

const turnSchema = new Schema({
  question: { type: String, required: true },
  answer: { type: String, required: true },
  sources: [evidenceSchema],
  state: { type: String, required: true, enum: ['answered', 'insufficient'] },
}, { _id: false });

const conversationSchema = new Schema({
  ownerId: { type: objectId, required: true },
  title: { type: String, required: true },
  turns: [turnSchema],
}, { timestamps: true, optimisticConcurrency: true });
conversationSchema.index({ ownerId: 1, updatedAt: -1 });

const operationSchema = new Schema({
  kind: { type: String, required: true },
  outcome: { type: String, required: true },
  latencyMs: { type: Number, required: true },
  retrievalMs: Number,
  tokens: Number,
  tokensPerSecond: Number,
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

export const Document = model('Document', docSchema);
export const Chunk = model('Chunk', chunkSchema);
export const Incident = model('Incident', incidentSchema);
export const User = model('User', userSchema);
export const Session = model('Session', sessionSchema);
export const Conversation = model('Conversation', conversationSchema);
export const Operation = model('Operation', operationSchema);
