import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ArrowUp, Check, ChevronDown, CloudUpload, FileText, Folder, Plus, Upload, X } from 'lucide-react';
import type { DocumentProgressRecord, DocumentRecord, IngestionAccepted } from '../../shared/contracts';
import { toast } from 'sonner';
import { api, ApiError, indexFile, json } from './api';
import { confirmDialog } from './confirm-dialog';
import { describeError } from './ui';
import { Button } from './ui/button';
import { DropField, PixelBar, PixelPreview } from './upload-art';
import { jobActive, jobCounts, jobsSettled, type JobCounts } from './upload-jobs';
import './space-upload.css';

export type FileRecord = DocumentRecord & { alreadyIndexed?: boolean };
type Pending = { file: File; status: string; failed?: boolean; retry?: boolean; done?: boolean; selected?: boolean };
/** Bytes that have left this device, and the measured speed once there is enough to measure. */
type Transfer = { index: number; loaded: number; speed?: number };
type Job = DocumentProgressRecord;
const percent = (count: number, total: number) => Math.min(100, Math.round(count * 100 / Math.max(1, total))) + '%';
const accepted = ['.pdf', '.md', '.txt', '.csv', '.log', '.json'];

function jobLabel(job: Job): string {
  if (job.reindexing) return 'Reindexing…';
  switch (job.status) {
    case 'uploaded': return job.enqueueState === 'pending' ? 'Saved · Waiting to queue' : 'Uploaded';
    case 'queued': return 'Queued';
    case 'extracting': return 'Extracting text…';
    case 'chunking': return 'Chunking passages…';
    case 'embedding': return job.parts > 0
      ? `Embedding · ${job.indexedParts ?? 0}/${job.parts} (${percent(job.indexedParts ?? 0, job.parts)})`
      : 'Embedding…';
    case 'indexing': return 'Indexing…';
    case 'retrying': return `Retrying${job.attempt ? ` (${job.attempt}/${job.maxAttempts ?? 5})` : ''}…`;
    case 'failed': return job.lastErrorMessage || 'Processing failed';
    case 'cancelled': return 'Cancelled';
    case 'paused': return `Paused at ${percent(job.indexedParts ?? 0, job.parts)}`;
    default: return job.status;
  }
}

function jobsSignature(jobs: Job[]): string {
  return jobs.map(j => `${j._id}:${j.status}:${j.reindexing ? 1 : 0}:${j.processingVersion ?? 0}:${j.indexedParts ?? 0}:${j.attempt ?? 0}`).join('|');
}

/** Headless progress watcher used while the user is in Chat view (after closing the Upload modal). */
export function useSpaceProgressWatcher(path: string | undefined, enabled: boolean, wakeTick: number, onSettled: () => void) {
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const activeRef = useRef<ReadonlySet<string>>(new Set());
  const hadActiveRef = useRef(false);
  const failedRef = useRef(false);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!enabled || !path) return;
    let timer: number | undefined;
    let disposed = false;
    let controller: AbortController | null = null;
    const load = async () => {
      if (disposed || document.visibilityState === 'hidden') return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const seq = ++seqRef.current;
      try {
        const list = await api<Job[]>(path + '/progress', { signal: current.signal });
        if (disposed || current.signal.aborted || seq !== seqRef.current) return;
        failedRef.current = false;
        const hasActive = list.some(jobActive);
        const settled = jobsSettled(activeRef.current, list) || (hadActiveRef.current && !hasActive);
        activeRef.current = new Set(list.filter(jobActive).map(j => j._id));
        hadActiveRef.current = hasActive;
        if (settled) onSettledRef.current();
        if (hasActive) timer = window.setTimeout(load, 2500);
      } catch {
        if (!disposed && !current.signal.aborted && seq === seqRef.current) {
          failedRef.current = true;
          if (hadActiveRef.current) timer = window.setTimeout(load, 5000);
        }
      }
    };
    void load();
    const recover = () => {
      if (document.visibilityState !== 'hidden' && (hadActiveRef.current || failedRef.current)) {
        if (timer) window.clearTimeout(timer);
        void load();
      }
    };
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('online', recover);
    return () => {
      disposed = true;
      controller?.abort();
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('online', recover);
    };
  }, [path, enabled, wakeTick]);
}

function prepare(file: File): Pending {
  if (!accepted.some(ext => file.name.toLowerCase().endsWith(ext))) {
    return { file, status: 'Unsupported file type', failed: true };
  }
  if (!file.size || file.size > 5 * 1024 * 1024) {
    return { file, status: file.size ? 'Larger than 5 MB' : 'This file is empty', failed: true };
  }
  return { file, status: fileSize(file.size), selected: true };
}

const fileSize = (bytes: number) => bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
/** "1.9 of 4.2 MB", with both numbers in the unit of the whole file. */
const sentSize = (loaded: number, total: number) => (total < 1024 * 1024 ? Math.floor(loaded / 1024)
  : (loaded / 1024 / 1024).toFixed(1)) + ' of ' + fileSize(total);

export function FileUpload({ path, offline, ready, refresh, onAsyncAccepted, dialog, initialFiles, library, children }: {
  path: string; offline: boolean; ready: (file: FileRecord) => void; refresh: () => void; onAsyncAccepted?: () => void;
} & (
  | { dialog: { folder: string; close: (added: boolean) => void }; initialFiles?: readonly File[]; library?: never; children?: never }
  | { dialog?: never; initialFiles?: never; library: { populated: boolean; header: (button?: ReactNode) => ReactNode; onJobs?: (counts: JobCounts) => void }; children: ReactNode }
)) {
  const modal = useRef<HTMLDialogElement>(null);
  const [added, setAdded] = useState(false);
  const chooseButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!modal.current) return;
    modal.current.showModal();
    chooseButton.current?.focus({ preventScroll: true });
  }, []);
  const picker = useRef<HTMLInputElement>(null);
  const queue = useRef<HTMLDivElement>(null);
  const revealSelection = useRef(false);
  const running = useRef<AbortController | null>(null);
  const [batch, setBatch] = useState<Pending[]>(() => initialFiles?.map(prepare) ?? []);
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const jobsSigRef = useRef('');
  const hadActiveRef = useRef(false);
  const lastFailedRef = useRef(false);
  const pollSeqRef = useRef(0);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const activeJobs = useRef<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const [pollTick, setPollTick] = useState(0);

  // Recover durable server-side jobs across refreshes & poll ONLY while non-terminal jobs exist.
  useEffect(() => {
    let timer: number | undefined;
    let disposed = false;
    let request: AbortController | null = null;
    const load = async () => {
      if (disposed || document.visibilityState === 'hidden') return;
      request?.abort();
      const current = new AbortController();
      request = current;
      const seq = ++pollSeqRef.current;
      try {
        const list = await api<Job[]>(path + '/progress', { signal: current.signal });
        if (disposed || current.signal.aborted || seq !== pollSeqRef.current) return;
        lastFailedRef.current = false;
        const sig = jobsSignature(list);
        if (sig !== jobsSigRef.current) {
          jobsSigRef.current = sig;
          setJobs(list);
        }
        const hasActive = list.some(j => jobActive(j));
        // Refresh as each file finishes. Waiting for the whole batch leaves ready files hidden.
        const settled = jobsSettled(activeJobs.current, list) || (hadActiveRef.current && !hasActive);
        activeJobs.current = new Set(list.filter(jobActive).map(j => j._id));
        if (settled) {
          setAdded(true);
          refreshRef.current();
        }
        hadActiveRef.current = hasActive;
        if (hasActive) {
          timer = window.setTimeout(load, 2500);
        }
      } catch {
        // A single failed poll must not end the updates for jobs that are still running.
        if (!disposed && !current.signal.aborted && seq === pollSeqRef.current) {
          lastFailedRef.current = true;
          if (hadActiveRef.current) timer = window.setTimeout(load, 5000);
        }
      }
    };
    void load();
    const recover = () => {
      if (document.visibilityState !== 'hidden' && (hadActiveRef.current || lastFailedRef.current)) {
        if (timer) window.clearTimeout(timer);
        void load();
      }
    };
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('online', recover);
    return () => {
      disposed = true;
      request?.abort();
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('online', recover);
    };
  }, [path, pollTick]);

  const reportJobs = library?.onJobs;
  useEffect(() => { reportJobs?.(jobCounts(jobs)); }, [jobs, reportJobs]);

  async function retryJob(job: Job) {
    setError('');
    try {
      await api(path + '/' + job._id + '/retry', json({}));
      toast.info('Queued for retry', { description: job.title });
      setPollTick(t => t + 1);
    } catch (err) {
      const msg = describeError(err);
      setError(msg);
      toast.error('Could not retry job', { description: msg });
    }
  }
  async function cancelJob(job: Job) {
    setError('');
    try {
      await api(path + '/' + job._id + '/cancel', json({}));
      toast.info('Processing cancelled', { description: job.title });
      setPollTick(t => t + 1);
    } catch (err) {
      const msg = describeError(err);
      setError(msg);
      toast.error('Could not cancel job', { description: msg });
    }
  }
  async function discard(job: Job) {
    const ok = await confirmDialog({
      title: `Discard “${job.title}”?`,
      description: 'This removes the saved upload and its queued job.',
      confirmLabel: 'Discard upload',
      cancelLabel: 'Keep',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(path + '/' + job._id, { method: 'DELETE' });
      setJobs(list => {
        const next = list.filter(j => j._id !== job._id);
        jobsSigRef.current = jobsSignature(next);
        return next;
      });
      toast.success('Upload discarded', { description: job.title });
    } catch (error) {
      const msg = describeError(error);
      setError(msg);
      toast.error('Could not discard upload', { description: msg });
    }
  }
  const [over, setOver] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  function choose(files: File[]) {
    if (!files.length || running.current) return;
    revealSelection.current = !!library;
    setError('');
    setBatch(previous => [...previous.filter(item => !item.done), ...files.map(prepare)]);
  }

  // A drop near the end of a long folder still needs confirmation at the top.
  // Do this once per selection, never on progress events.
  useLayoutEffect(() => {
    if (!revealSelection.current) return;
    revealSelection.current = false;
    queue.current?.scrollIntoView({ block: 'nearest' });
  }, [batch]);

  // A selection stays on the device until confirmation, including across a reconnect.
  async function upload(retryIndex?: number) {
    if (offline || running.current) return;
    const selection = batch.map((item, index) => retryIndex === undefined ? item.selected : index === retryIndex && item.retry);
    if (!selection.some(Boolean)) return;
    setError('');
    setBatch(batch.map((item, i) => selection[i] ? { file: item.file, status: 'Queued' } : item));
    const controller = new AbortController();
    running.current = controller;
    let changed = false;
    setBusy(true);
    const signal = controller.signal;
    try {
      // Upload sequentially so Stop can leave queued files unsent. Use the batch position because
      // two files may share a name.
      for (const [index, { file }] of batch.entries()) {
        if (signal.aborted) break;
        if (!selection[index]) continue;
        // Large PDFs can report many batches at the same displayed percentage.
        let lastStatus = '';
        const update = (status: string, flags: Omit<Pending, 'file' | 'status'> = {}) => {
          if (lastStatus === status && !flags.failed && !flags.done) return;
          lastStatus = status;
          setBatch(current => current.map((item, i) => i === index ? { file, status, ...flags } : item));
        };
        const body = new FormData();
        body.append('title', file.name.slice(0, 160));
        body.append('file', file);
        // Measure speed over the last few seconds, so one slow moment does not swing the time left.
        let samples: { at: number; loaded: number }[] = [];
        const sent = (bytes: number, total: number) => {
          // The request is slightly larger than the file it carries.
          const loaded = Math.min(file.size, Math.round(bytes / Math.max(1, total) * file.size));
          const at = performance.now();
          samples = [...samples.filter(sample => at - sample.at < 4000), { at, loaded }];
          const span = at - samples[0].at;
          setTransfer({ index, loaded, speed: span > 400 ? (loaded - samples[0].loaded) / span * 1000 : undefined });
        };
        try {
          setTransfer({ index, loaded: 0 });
          update('Uploading…');
          const send = () => indexFile<FileRecord | IngestionAccepted>(
            path,
            body,
            signal,
            (completed, total) => update('Preparing · ' + percent(completed, total)),
            sent,
          );
          const result = await send().catch(async error => {
            // Retry once when the server explicitly rejected the upload and supplied a wait time.
            // A network error leaves the outcome of the first upload unknown.
            if (!(error instanceof ApiError) || error.status !== 429 || !error.retryAfter) throw error;
            const delay = error.retryAfter * 1000;
            update('Waiting for the upload limit to reset…');
            await new Promise<void>((resolve, reject) => {
              const timer = window.setTimeout(resolve, delay);
              signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
            });
            samples = [];
            setTransfer({ index, loaded: 0 });
            update('Uploading…');
            return send();
          });
          if (signal.aborted) break;
          if ((result as { __accepted?: boolean }).__accepted) {
            const accepted = result as IngestionAccepted;
            update(accepted.duplicate ? 'Already queued' : 'Queued for processing', { done: true });
            toast[accepted.duplicate ? 'info' : 'success'](
              accepted.duplicate ? 'Already queued' : 'Upload queued for processing',
              { description: file.name },
            );
            hadActiveRef.current = true;
            setPollTick(t => t + 1);
            onAsyncAccepted?.();
            changed = true;
          } else {
            const record = result as FileRecord;
            update(record.alreadyIndexed ? 'Already added as ' + record.title :
              record.unindexedPages?.length ? 'Some pages were unreadable' : 'Ready', { done: true });
            if (record.alreadyIndexed) {
              toast.info('Already added', { description: record.title });
            } else if (record.unindexedPages?.length) {
              toast.warning('Added with unreadable pages', { description: record.title });
            } else {
              toast.success('File ready', { description: record.title });
            }
            changed = true;
            ready(record);
          }
        } catch (error) {
          if (signal.aborted) break;
          const msg = describeError(error);
          update(msg, { failed: true, retry: true });
          toast.error('Upload failed', { description: `${file.name} — ${msg}` });
        }
      }
    } finally {
      if (signal.aborted) setBatch(items => items.map((item, i) => selection[i] && !item.done && !item.failed
        ? { ...item, failed: true, retry: true, status: 'Stopped' } : item));
      running.current = null;
      setTransfer(null);
      setBusy(false);
      if (changed) { setAdded(true); refresh(); }
    }
  }

  const count = batch.filter(item => item.selected).length;
  const populated = library?.populated;
  const drop = {
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (!busy) setOver(true);
    },
    onDragLeave(event: DragEvent) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setOver(false);
      choose([...event.dataTransfer.files]);
    },
  };
  const browse = () => picker.current?.click();
  const stop = <Button variant="outline" onClick={() => running.current?.abort()}>Stop uploads</Button>;
  const action = busy ? stop : <Button ref={chooseButton} variant={count || dialog && batch.length ? 'outline' : 'default'} onClick={browse}>
    <Plus/>{count ? 'Add more' : 'Add files'}
  </Button>;
  const heading = busy ? 'Preparing your files…' : over ? 'Drop to add' : dialog ? 'Drop a file to upload' : 'Drop your first file here';

  // The card shows the file on its way, then the last one finished, then the first one waiting.
  const finished = batch.reduce((last, item, index) => item.done ? index : last, -1);
  const waiting = batch.findIndex(item => item.selected);
  const shown = transfer ? transfer.index : waiting >= 0 ? waiting : finished >= 0 ? finished : batch.findIndex(item => item.retry);
  const remove = (index: number) => <Button size="icon" variant="ghost" aria-label={'Remove selection ' + batch[index].file.name}
    onClick={() => {
      setBatch(items => items.filter((_, i) => i !== index));
      chooseButton.current?.focus({ preventScroll: true });
    }}><X/></Button>;
  const retryButton = (index: number) => <Button disabled={offline} variant="outline" size="sm" onClick={() => void upload(index)}>Retry</Button>;

  function card(index: number) {
    const { file, status, failed, done, retry } = batch[index];
    const loaded = done ? file.size : transfer?.index === index ? transfer.loaded : 0;
    const sending = busy && status === 'Uploading…';
    const all = loaded >= file.size;
    const seconds = sending && !all && transfer?.speed ? Math.ceil((file.size - loaded) / transfer.speed) : 0;
    const rate = seconds ? fileSize(transfer!.speed!) + '/s · ' + (seconds < 60 ? seconds + ' s' : Math.ceil(seconds / 60) + ' min') + ' left'
      : sending && all ? 'Reading the file…' : '';
    return <div className={'upload-card' + (populated ? ' is-small' : '')}>
      <PixelPreview key={index + file.name + file.lastModified} file={file} progress={loaded / file.size}/>
      <div className="upload-card-info">
        <div className="upload-card-line">
          <span className="upload-card-name">{file.name}</span>
          {rate && <span aria-hidden="true">{rate}</span>}
          {done && <Check size={17} aria-hidden="true"/>}
        </div>
        <div className="upload-card-line" data-error={failed}>
          {sending ? <span aria-hidden="true">{sentSize(loaded, file.size)}</span> : <span>{status}</span>}
          {!busy && !done && <div className="upload-card-actions">{retry && retryButton(index)}{remove(index)}</div>}
        </div>
        <PixelBar progress={loaded / file.size} label={'Upload of ' + file.name} text={rate || status}/>
      </div>
    </div>;
  }
  const content = <>
    <input ref={picker} hidden multiple type="file" aria-label="Choose files" accept={accepted.join(',')}
      onChange={event => { choose(Array.from(event.target.files ?? [])); event.target.value = ''; }}/>
    {error && <p role="alert">{error}</p>}
    {jobs.length > 0 && <div className="space-queue" aria-live="polite">
      <div className="space-row"><strong>Background processing</strong></div>
      {jobs.map(job => <div key={job._id} className="space-row" data-error={job.status === 'failed'}>
        <FileText size={16}/>
        <span>{job.title}</span>
        <span>{jobLabel(job)}</span>
        {jobActive(job) && (
          <Button variant="outline" size="sm" onClick={() => void cancelJob(job)}>Cancel</Button>
        )}
        {(job.status === 'failed' || job.status === 'cancelled' || job.status === 'paused') && (
          <Button variant="outline" size="sm" disabled={offline} onClick={() => void retryJob(job)}>Retry</Button>
        )}
        {!jobActive(job) && (
          <Button variant="ghost" size="sm" onClick={() => void discard(job)}>Discard</Button>
        )}
      </div>)}
    </div>}
    <span className="sr-only" role="status">{busy ? heading : ''}</span>
    {populated ? <DropField over={over} pick={busy ? undefined : browse} className="is-short">
      <strong>{busy ? 'Preparing your files…' : over ? 'Drop to add' : 'Drop files here to add them'}</strong>
      <p>or <button type="button" className="drop-browse" disabled={busy} onClick={browse}>browse<span className="sr-only"> files</span></button>
        {' '}· PDF, TXT, MD, CSV, JSON or LOG, up to 5 MB</p>
    </DropField> : shown < 0 && <DropField over={over} pick={browse}>
      <span className="drop-key" aria-hidden="true"><Upload size={24} strokeWidth={2}/></span>
      <strong>{heading}</strong>
      <p>or <button type="button" ref={chooseButton} className="drop-browse" onClick={browse}>browse<span className="sr-only"> files</span></button>
        {' '}· PDF, TXT, MD, CSV, JSON or LOG, up to 5 MB</p>
    </DropField>}
    {offline && !busy && <p className="upload-offline" role="status">
      Uploads are offline. {count ? 'Your selection stays on this device until you click Upload.' : 'You can choose files now and upload when connected.'}
    </p>}
    {batch.length > 0 && <div className="space-queue has-card" ref={queue} data-over={over}>
      {shown >= 0 && card(shown)}
      {(batch.length > 1 || shown < 0 || !!library && !busy && !count) && <div className="space-row">
        <strong>{busy ? 'Uploading ' + (shown + 1) + ' of ' + batch.length : count ? 'Selected files' : 'Upload summary'}</strong>
        {!busy && <Button size="sm" variant="ghost" onClick={() => { setBatch([]); requestAnimationFrame(() => chooseButton.current?.focus()); }}>
          {count ? 'Clear all' : 'Dismiss'}</Button>}
      </div>}
      {batch.map(({ file, status, failed, done, retry }, index) => index !== shown && <div className="space-row" data-error={failed} key={index}>
        {done ? <Check size={16}/> : <FileText size={16}/>}
        <span>{file.name}</span><span>{status}</span>
        {retry && !busy && retryButton(index)}
        {!busy && !done && remove(index)}
      </div>)}
    </div>}
    {(count > 0 || !populated && shown >= 0) && <div className="upload-actions">
      {!populated && (busy ? stop : action)}
      {count > 0 && !busy && <Button className="upload-confirm" disabled={offline} onClick={() => void upload()}>
        <ArrowUp/>Upload {count} {count === 1 ? 'file' : 'files'}
      </Button>}
    </div>}
  </>;
  if (library) return <section className="space-library" aria-label="Space files" data-over={populated && over} {...drop}>
    {library.header(populated ? action : undefined)}
    {content}
    {children}
    <div className="library-footer">
      {populated && <span><CloudUpload size={16}/>Drag and drop files here</span>}
      <details>
        <summary>File types and limits<ChevronDown size={14}/></summary>
        <p>PDF, TXT, MD, CSV, JSON or LOG. Up to 5 MB per file and 750 pages per PDF.</p>
        <p>You can store up to 250 MB across all folders.</p>
      </details>
    </div>
    {over && populated && <div className="library-drop-indicator" role="status"><CloudUpload/>Release to add files</div>}
  </section>;
  return <dialog ref={modal} className="upload-dialog" {...drop} aria-labelledby="upload-heading" aria-describedby="upload-destination"
    onCancel={event => { if (busy) event.preventDefault(); }}
    onClose={() => dialog.close(added)}
    onClick={event => { if (!busy && event.target === event.currentTarget) modal.current?.close(); }}>
    <div className="upload-body">
      <div className="space-row">
        <div><h2 id="upload-heading">Add files</h2>
          <p id="upload-destination"><Folder size={14}/> {dialog.folder}</p></div>
        <Button variant="ghost" size="icon" disabled={busy} aria-label="Close" onClick={() => modal.current?.close()}><X/></Button>
      </div>
      {content}
      {!batch.length && <p className="upload-note">PDFs can have up to 750 pages.</p>}
      {added && !busy && !count && <Button className="upload-done" onClick={() => modal.current?.close()}>Back to chat</Button>}
    </div>
  </dialog>;
}
