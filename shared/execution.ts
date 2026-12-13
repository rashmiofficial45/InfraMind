export interface ExecutionDetails {
  stages: { name: string; elapsedMs: number }[];
  elapsedMs: number;
  firstTextMs: number;
  evidenceCount: number;
  requestedParts: number;
  coveredParts?: number;
  toolCalls: number;
  model?: string;
}
