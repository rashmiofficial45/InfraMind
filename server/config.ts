import { isIP } from 'node:net';
import { clerkConfig } from './clerk.js';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue.path.join('.');
  throw new HttpError(400, field ? `${field}: ${issue.message}` : issue.message);
}

export const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid record ID.');
export const requiredText = (max: number) => z.string().trim().min(1).max(max);

function bounded(value: string | undefined, fallback: number, min: number, max: number) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error('AI tuning value is outside its supported range.');
  return number;
}
export function readConfig(env = process.env) {
  const trustedProxy = env.INFRAMIND_TRUSTED_PROXY?.trim() || undefined;
  if (trustedProxy && !isIP(trustedProxy)) throw new Error('INFRAMIND_TRUSTED_PROXY requires a single IP address.');
  const origin = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN) : null;
  if (origin && (origin.protocol !== 'https:' || origin.href !== origin.origin + '/')) {
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin without a path.');
  }
  return {
    port: Number(env.PORT || 3001),
    host: env.HOST || '127.0.0.1',
    uri: env.MONGODB_URI || 'mongodb://127.0.0.1:27017/inframind',
    searchKey: env.BRAVE_SEARCH_API_KEY?.trim() || undefined,
    clerk: clerkConfig(env.CLERK_PUBLISHABLE_KEY, origin?.origin),
    trustedProxy,
    publicOrigin: origin?.origin,
    ollama: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    chat: env.CHAT_MODEL || 'qwen3.5:4b-q4_K_M',
    embed: env.EMBED_MODEL || 'qwen3-embedding:0.6b',
    context: bounded(env.CHAT_CONTEXT, 4096, 1024, 16384),
    maxTokens: bounded(env.CHAT_MAX_TOKENS, 500, 64, 1024),
    aiTimeoutMs: bounded(env.AI_TIMEOUT_MS, 180000, 1000, 600000),
    queueLimit: bounded(env.AI_QUEUE_LIMIT, 4, 0, 32),
    queueTimeoutMs: bounded(env.AI_QUEUE_TIMEOUT_MS, 15000, 1000, 120000),
    topK: bounded(env.RAG_TOP_K, 4, 1, 8),
    keepAlive: env.KEEP_ALIVE || '1m',
  };
}
export type Config = ReturnType<typeof readConfig>;
