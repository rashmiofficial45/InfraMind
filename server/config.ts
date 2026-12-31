import { isIP } from 'node:net';
import { clerkConfig } from './clerk.js';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public retryAfter?: number) {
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
function boundedFloat(value: string | undefined, fallback: number, min: number, max: number) {
  const number = value === undefined || value.trim() === '' ? fallback : Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new Error('AI tuning value is outside its supported range.');
  return number;
}
function booleanFlag(value: string | undefined, fallback: boolean) {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  throw new Error('AI boolean tuning value must be 1, 0, true, or false.');
}
export function readConfig(env = process.env) {
  // Restrict forwarded client addresses to the configured proxy. Rate limits depend on identifying
  // the caller behind that proxy.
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
    gatewayToken: env.GATEWAY_AUTH_TOKEN?.trim() || undefined,
    chat: env.CHAT_MODEL || 'qwen3.5:4b-q4_K_M',
    embed: env.EMBED_MODEL || 'qwen3-embedding:0.6b',
    context: bounded(env.CHAT_CONTEXT, 4096, 1024, 16384),
    maxTokens: bounded(env.CHAT_MAX_TOKENS, 500, 64, 1024),
    aiTimeoutMs: bounded(env.AI_TIMEOUT_MS, 180000, 1000, 600000),
    embedTimeoutMs: bounded(env.AI_EMBED_TIMEOUT_MS, 60000, 1000, 600000),
    serializeOllama: booleanFlag(env.AI_SERIALIZE_OLLAMA, true),
    queueLimit: bounded(env.AI_QUEUE_LIMIT, 4, 0, 32),
    queueTimeoutMs: bounded(env.AI_QUEUE_TIMEOUT_MS, 15000, 1000, 120000),
    topK: bounded(env.RAG_TOP_K, 4, 1, 8),
    keepAlive: env.KEEP_ALIVE || '1m',
    promptTokenCalibration: boundedFloat(env.PROMPT_TOKEN_CALIBRATION, 1, 0.5, 2),
    embedCacheEnabled: booleanFlag(env.EMBED_CACHE_ENABLED, true),
    embedCacheMaxEntries: bounded(env.EMBED_CACHE_MAX_ENTRIES, 256, 0, 2048),
    embedCacheMaxBytes: bounded(env.EMBED_CACHE_MAX_BYTES, 4 * 1024 * 1024, 0, 64 * 1024 * 1024),
    embedCacheTtlMs: bounded(env.EMBED_CACHE_TTL_MS, 10 * 60 * 1000, 0, 60 * 60 * 1000),
    redisEnabled: booleanFlag(env.REDIS_ENABLED, false),
    redisUrl: env.REDIS_URL?.trim() || undefined,
    redisUsername: env.REDIS_USERNAME?.trim() || undefined,
    redisPassword: env.REDIS_PASSWORD?.trim() || undefined,
    redisCommandTimeoutMs: bounded(env.REDIS_COMMAND_TIMEOUT_MS, 100, 20, 2000),
    embedL2TtlMs: bounded(env.EMBED_L2_TTL_MS, 24 * 60 * 60 * 1000, 0, 7 * 24 * 60 * 60 * 1000),
    embedL2LeaseEnabled: booleanFlag(env.EMBED_L2_LEASE_ENABLED, true),
    embedL2LeaseMs: bounded(env.EMBED_L2_LEASE_MS, 15_000, 100, 60_000),
    embedL2LeaseWaitMs: bounded(env.EMBED_L2_LEASE_WAIT_MS, 1_500, 0, 15_000),
    queueEnabled: booleanFlag(env.QUEUE_ENABLED, false),
    redisQueueUrl: env.REDIS_QUEUE_URL?.trim() || undefined,
    redisQueueUsername: env.REDIS_QUEUE_USERNAME?.trim() || undefined,
    redisQueuePassword: env.REDIS_QUEUE_PASSWORD?.trim() || undefined,
    queueName: (env.INGESTION_QUEUE_NAME?.trim() || 'inframind-ingestion').replace(/[^A-Za-z0-9._-]/g, '-'),
    queueMaxAttempts: bounded(env.INGESTION_MAX_ATTEMPTS, 5, 1, 10),
    queueBackoffMs: bounded(env.INGESTION_BACKOFF_MS, 2000, 200, 60_000),
    workerConcurrency: bounded(env.INGESTION_WORKER_CONCURRENCY, 1, 1, 4),
    workerPort: bounded(env.WORKER_METRICS_PORT, 3002, 1024, 65535),
    // How long a silent worker keeps its job before another one may take it over.
    workerLockMs: bounded(env.INGESTION_LOCK_MS, 60_000, 5_000, 300_000),
    workerStaleMs: bounded(env.INGESTION_STALE_MS, 120_000, 15_000, 600_000),
    reconcileIntervalMs: bounded(env.INGESTION_RECONCILE_INTERVAL_MS, 15_000, 2_000, 120_000),
    workerMetricsUrl: env.WORKER_METRICS_URL?.trim() || undefined,
  };
}
export type Config = ReturnType<typeof readConfig>;
