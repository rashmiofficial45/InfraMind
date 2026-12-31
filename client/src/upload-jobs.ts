import type { DocumentProgressRecord, DocumentRecord } from '../../shared/contracts';

export function dedupeFiles<T extends Pick<DocumentRecord, '_id'>>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (seen.has(row._id)) continue;
    seen.add(row._id);
    out.push(row);
  }
  return out;
}

export function filesSignature(rows: Pick<DocumentRecord, '_id' | 'title' | 'status' | 'indexState' | 'processingVersion' | 'parts' | 'pages' | 'unindexedPages'>[]): string {
  return rows.map(f => `${f._id}:${f.title}:${f.status ?? ''}:${f.indexState ?? ''}:${f.processingVersion ?? 0}:${f.parts ?? 0}:${f.pages ?? 0}:${f.unindexedPages?.length ?? 0}`).join('|');
}

const active = new Set(['uploaded', 'queued', 'extracting', 'chunking', 'embedding', 'indexing', 'retrying']);

export const jobActive = (job: DocumentProgressRecord) => active.has(job.status) || Boolean(job.reindexing);

/** True when a job that was running is now finished, failed, cancelled or gone from the list. */
export function jobsSettled(before: ReadonlySet<string>, jobs: DocumentProgressRecord[]) {
  const now = new Set(jobs.filter(jobActive).map(job => job._id));
  return [...before].some(id => !now.has(id));
}

export type JobCounts = { processing: number; stopped: number };
export function jobCounts(jobs: DocumentProgressRecord[]): JobCounts {
  return { processing: jobs.filter(jobActive).length, stopped: jobs.filter(job => job.status === 'failed' || job.status === 'paused').length };
}

/** The index is only "All ready" when no stored file and no waiting upload needs attention. */
export function indexHealth(files: { working: number; attention: number }, jobs: JobCounts) {
  const busy = files.working + jobs.processing;
  const review = files.attention + jobs.stopped;
  return { label: busy ? `${busy} updating` : review ? `${review} to review` : 'All ready', warn: review > 0 };
}
