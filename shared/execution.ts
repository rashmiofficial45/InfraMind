export interface ExecutionDetails {
  generations?: { promptTokens?: number; tokens?: number; modelLoadMs?: number; promptEvalMs?: number; generationMs?: number; firstTokenMs?: number }[];
  embeddingMs?: number;
  stages: { name: string; elapsedMs: number }[];
  elapsedMs: number;
  firstTextMs: number;
  evidenceCount: number;
  requestedParts: number;
  coveredParts?: number;
  toolCalls: number;
  model?: string;
}
