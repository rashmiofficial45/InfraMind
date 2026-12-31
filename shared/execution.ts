// Stages can overlap. elapsedMs measures wall time up to answer assembly, before persistence.
export interface ExecutionDetails {
  generations?: {
    promptTokens?: number;
    tokens?: number;
    tokensPerSecond?: number;
    promptTokensPerSecond?: number;
    modelLoadMs?: number;
    promptEvalMs?: number;
    generationMs?: number;
    totalDurationMs?: number;
    firstTokenMs?: number;
    gatewayQueueMs?: number;
    doneReason?: string;
    truncated?: boolean;
  }[];
  authMs?: number;
  gatewayQueueMs?: number;
  embeddingMs?: number;
  stages: { name: string; elapsedMs: number }[];
  elapsedMs: number;
  firstTextMs: number;
  evidenceCount: number;
  requestedParts: number;
  // Keep an unknown count distinct from zero. A comparison can have citations yet score
  // zero covered parts when the evidence establishes only one side.
  coveredParts?: number;
  toolCalls: number;
  model?: string;
  embedCacheHits?: number;
  embedCacheMisses?: number;
  estimatedPromptTokens?: number;
  promptOverflow?: boolean;
}
