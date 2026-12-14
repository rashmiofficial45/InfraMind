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

export interface Citation {
  sourceId: number;
  at: number;
  ranges: { start: number; end: number }[];
}

export interface Turn {
  execution?: import('./execution.js').ExecutionDetails;
  tool?: import('./lookup.js').ToolResult;
  question: string;
  answer: string;
  sources: Evidence[];
  citations?: Citation[];
  state: 'answered' | 'partial' | 'abstained';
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
