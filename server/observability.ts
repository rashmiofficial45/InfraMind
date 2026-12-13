import { Router } from 'express';
import type { GenerationMetrics } from './ollama.js';
import { Operation } from './models.js';
import { currentRequestId, logEvent } from './request-context.js';

type OperationStage = 'queue' | 'lookup' | 'parsing' | 'embedding' | 'retrieval' | 'generation' | 'validation' | 'persistence' | 'completed';
interface OperationDetail extends GenerationMetrics {
  stage?: OperationStage;
  errorCode?: string;
  parsingMs?: number;
  retrievalMs?: number;
  embeddingMs?: number;
  queueMs?: number;
  firstResponseMs?: number;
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
    parsingMs: detail.parsingMs, embeddingMs: detail.embeddingMs, retrievalMs: detail.retrievalMs, queueMs: detail.queueMs,
    firstResponseMs: detail.firstResponseMs, firstTokenMs: detail.firstTokenMs, modelLoadMs: detail.modelLoadMs,
    promptEvalMs: detail.promptEvalMs, generationMs: detail.generationMs, promptTokens: detail.promptTokens,
    tokens: detail.tokens, tokensPerSecond: detail.tokensPerSecond, chunkCount: detail.chunkCount,
    sourceCount: detail.sourceCount, citationCount: detail.citationCount,
  };
  logEvent('info', 'ai_operation', event);
  try {
    await Operation.create(event);
  } catch {
    logEvent('warn', 'operation_metrics_unavailable', { kind });
  }
}

export const observabilityRoutes = Router();
observabilityRoutes.get('/', async (_req, res) => {
  const rows = await Operation.find().sort({ createdAt: -1 }).limit(200)
    .select('requestId kind outcome stage errorCode latencyMs parsingMs retrievalMs embeddingMs queueMs firstResponseMs firstTokenMs modelLoadMs promptEvalMs generationMs promptTokens tokens tokensPerSecond chunkCount sourceCount citationCount createdAt').lean();
  const finished = rows.filter(row => row.kind === 'chat' && ['answered', 'partial', 'abstained', 'insufficient'].includes(row.outcome));
  const latencies = finished.map(row => row.latencyMs).sort((a, b) => a - b);
  const percentile = (p: number) => latencies.length ? latencies[Math.ceil(latencies.length * p) - 1] : null;
  res.json({ rows, completed: finished.length, p50: percentile(.5), p95: percentile(.95) });
});
