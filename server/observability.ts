import { Router } from 'express';
import type { EmbeddingCacheStats } from './embedding-cache.js';
import type { GenerationMetrics } from './ollama.js';
import type { RateLimitStats } from './rate-limit.js';
import { Operation } from './models.js';
import { currentRequestId, logEvent } from './request-context.js';

type OperationStage = 'queue' | 'lookup' | 'parsing' | 'embedding' | 'retrieval' | 'generation' | 'validation' | 'persistence' | 'completed';
interface OperationDetail extends GenerationMetrics {
  stage?: OperationStage;
  errorCode?: string;
  parsingMs?: number;
  authMs?: number;
  retrievalMs?: number;
  embeddingMs?: number;
  queueMs?: number;
  gatewayQueueMs?: number;
  promptBuildMs?: number;
  validationMs?: number;
  firstResponseMs?: number;
  firstVisibleAnswerMs?: number;
  estimatedPromptTokens?: number;
  promptBudgetTokens?: number;
  droppedEvidenceCount?: number;
  promptOverflow?: boolean;
  embedCacheHits?: number;
  embedCacheMisses?: number;
  chunkCount?: number;
  sourceCount?: number;
  citationCount?: number;
}

export async function recordOperation(
  kind: string, outcome: string, start: number,
  detail: OperationDetail = {},
) {
  // Explicit projection keeps prompt, answer, and provider error bodies out of both sinks.
  const event = {
    requestId: currentRequestId(), kind, outcome, latencyMs: Math.round(performance.now() - start),
    stage: detail.stage, errorCode: /^[A-Z][A-Z0-9_]{0,63}$/.test(detail.errorCode ?? '') ? detail.errorCode : undefined,
    parsingMs: detail.parsingMs, authMs: detail.authMs, embeddingMs: detail.embeddingMs, retrievalMs: detail.retrievalMs, queueMs: detail.queueMs,
    gatewayQueueMs: detail.gatewayQueueMs,
    promptBuildMs: detail.promptBuildMs, validationMs: detail.validationMs,
    firstResponseMs: detail.firstResponseMs, firstVisibleAnswerMs: detail.firstVisibleAnswerMs, firstTokenMs: detail.firstTokenMs,
    modelLoadMs: detail.modelLoadMs, promptEvalMs: detail.promptEvalMs, generationMs: detail.generationMs,
    totalDurationMs: detail.totalDurationMs, promptTokens: detail.promptTokens, promptTokensPerSecond: detail.promptTokensPerSecond,
    tokens: detail.tokens, tokensPerSecond: detail.tokensPerSecond, doneReason: detail.doneReason, truncated: detail.truncated,
    estimatedPromptTokens: detail.estimatedPromptTokens, promptBudgetTokens: detail.promptBudgetTokens,
    droppedEvidenceCount: detail.droppedEvidenceCount, promptOverflow: detail.promptOverflow,
    embedCacheHits: detail.embedCacheHits, embedCacheMisses: detail.embedCacheMisses,
    chunkCount: detail.chunkCount, sourceCount: detail.sourceCount, citationCount: detail.citationCount,
  };
  logEvent('info', 'ai_operation', event);
  try {
    const created = await Operation.create(event);
    return created?._id;
  } catch {
    logEvent('warn', 'operation_metrics_unavailable', { kind });
    return undefined;
  }
}

export function createObservabilityRoutes(
  getCacheStats?: () => EmbeddingCacheStats,
  getRateLimitStats?: () => RateLimitStats,
  refreshRedisInfo?: () => Promise<void>,
  getIngestionStats?: () => Promise<unknown>,
) {
  const router = Router();
  router.get('/', async (_req, res) => {
    if (refreshRedisInfo) await refreshRedisInfo().catch(() => undefined);
    const [rows, ingestion] = await Promise.all([
      Operation.find().sort({ createdAt: -1 }).limit(200)
        .select('requestId kind outcome stage errorCode latencyMs authMs parsingMs retrievalMs embeddingMs queueMs gatewayQueueMs promptBuildMs validationMs firstResponseMs firstVisibleAnswerMs firstTokenMs modelLoadMs promptEvalMs generationMs totalDurationMs promptTokens promptTokensPerSecond tokens tokensPerSecond doneReason truncated estimatedPromptTokens promptBudgetTokens droppedEvidenceCount promptOverflow embedCacheHits embedCacheMisses chunkCount sourceCount citationCount createdAt').lean(),
      getIngestionStats ? getIngestionStats().catch(() => null) : Promise.resolve(undefined),
    ]);
    const finished = rows.filter(row => row.kind === 'chat' && ['answered', 'partial', 'abstained', 'insufficient'].includes(row.outcome));
    const latencies = finished.map(row => row.latencyMs).sort((a, b) => a - b);
    const percentile = (p: number) => latencies.length ? latencies[Math.ceil(latencies.length * p) - 1] : null;
    res.json({
      rows,
      completed: finished.length,
      p50: percentile(.5),
      p95: percentile(.95),
      ...(getCacheStats ? { embeddingCache: getCacheStats() } : {}),
      ...(getRateLimitStats ? { rateLimit: getRateLimitStats() } : {}),
      ...(ingestion !== undefined ? { ingestion } : {}),
    });
  });
  return router;
}

export const observabilityRoutes = createObservabilityRoutes();
