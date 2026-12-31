export const roles = ['admin', 'operator', 'viewer'] as const;
export const priorities = ['P1', 'P2', 'P3', 'P4'] as const;
export const incidentStatuses = ['Open', 'Investigating', 'Resolved'] as const;
export const strategies = ['hybrid', 'semantic', 'keyword'] as const;

export type Role = typeof roles[number] | 'guest';
export type Priority = typeof priorities[number];
export type IncidentStatus = typeof incidentStatuses[number];
export type Strategy = typeof strategies[number];
export type Visibility = 'workspace' | 'admin';

export interface Account {
  _id: string;
  email: string;
  role: Role;
  disabled?: boolean;
}

export interface SpaceRecord {
  _id: string;
  name: string;
  files: number;
  parts: number;
}

export const documentStatuses = [
  'uploaded',
  'queued',
  'extracting',
  'chunking',
  'embedding',
  'indexing',
  'ready',
  'retrying',
  'failed',
  'cancelled',
  'paused',
  'deleting',
] as const;
export type DocumentStatus = typeof documentStatuses[number];

export interface IngestionStageTimings {
  queueWaitMs?: number;
  extractMs?: number;
  chunkMs?: number;
  embedMs?: number;
  indexMs?: number;
  totalMs?: number;
}

export interface DocumentProgressRecord {
  _id: string;
  title: string;
  status: DocumentStatus;
  parts: number;
  indexedParts?: number;
  indexedPage?: number;
  pages?: number;
  unindexedPages?: number[];
  jobId?: string;
  generation?: number;
  processingVersion?: number;
  attempt?: number;
  maxAttempts?: number;
  enqueueState?: 'pending' | 'enqueued' | 'not_needed';
  reindexing?: boolean;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  stageTimings?: IngestionStageTimings;
}

export interface IngestionAccepted {
  documentId: string;
  jobId: string;
  generation: number;
  status: DocumentStatus;
  enqueueState: 'pending' | 'enqueued';
  alreadyIndexed?: boolean;
  duplicate?: boolean;
  title: string;
}

export interface DocumentRecord {
  _id: string;
  title: string;
  parts: number;
  embeddingModel: string;
  visibility?: Visibility;
  createdAt: string;
  indexVersion?: number;
  indexState?: 'current' | 'outdated' | 'unavailable' | 'reindexing' | 'failed';
  indexProgress?: { completed: number; total: number };
  status?: DocumentStatus;
  jobId?: string;
  generation?: number;
  processingVersion?: number;
  pages?: number;
  ocrPages?: number;
  unindexedPages?: number[];
}

export interface Incident {
  _id: string;
  title: string;
  description: string;
  priority: Priority;
  status: IncidentStatus;
  resolution?: string;
  createdAt: string;
}

// A document may contribute several passages to one answer. Use id for the numbered citation and
// recordId to identify the underlying document or incident.
export interface Evidence {
  id: number;
  recordId: string;
  kind: 'document' | 'incident';
  title: string;
  part: number;
  page?: number;
  section?: string;
  passageId?: string;
  text: string;
  score: number;
  semantic: number | null;
  keyword: number;
}

// Source IDs refer to evidence within this turn. The marker offset indexes the answer, while each
// half-open range indexes the original source text. Both use JavaScript string offsets, so
// formatting either string first can move the highlight.
export interface Citation {
  sourceId: number;
  at: number;
  ranges: { start: number; end: number }[];
}

export interface Turn {
  execution?: import('./execution.js').ExecutionDetails;
  tool?: import('./lookup.js').ToolResult;
  /** When the question arrived. Chats saved before this field existed do not have it. */
  askedAt?: string;
  /** Optional file scope pinned when this question was submitted (distinct from unsent draft tags). */
  scopedFile?: { id: string; title: string };
  question: string;
  answer: string;
  sources: Evidence[];
  citations?: Citation[];
  state: 'answered' | 'partial' | 'abstained' | 'general';
  /** The question asked InfraMind to obey instructions. It was declined, not left without evidence. */
  refused?: boolean;
}

export interface Conversation {
  spaceId?: string;
  _id: string;
  title: string;
  pinned?: boolean;
  updatedAt: string;
  turns?: Turn[];
}

export interface Health {
  searchProvider?: 'Brave Search' | 'Wikipedia';
  database: boolean;
  ollama: boolean;
  chatReady: boolean;
  embeddingReady: boolean;
  busy: boolean;
  model: string;
  embedding: string;
}
