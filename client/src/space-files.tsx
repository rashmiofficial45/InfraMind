import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, CloudUpload, FileText, LoaderCircle, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { DocumentRecord, Evidence, Health, Strategy } from '../../shared/contracts';
import { api, ApiError, json, indexFile } from './api';
import { groupMatches } from './space-results';
import { describeError, Notice } from './ui';
import { Button } from './ui/button';

type FileRecord = DocumentRecord & { alreadyIndexed?: boolean };
type Pending = { file: File; status: string; failed?: boolean };
const accepted = '.pdf,.md,.txt,.csv,.log,.json';

function FileQueue({ path, offline, ready }: { path: string; offline: boolean; ready: (file: FileRecord) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);
  const [batch, setBatch] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  type Job = {_id:string;title:string;indexedParts:number;parts:number;indexedPage?:number;status:string};
  const [paused,setPaused] = useState<Job[]>([]);
  const [error,setError] = useState('');
  useEffect(()=>{
    const request=new AbortController();
    if(!busy) api<Job[]>(path+'/progress',{signal:request.signal}).then(jobs=>{
      if(!request.signal.aborted) setPaused(jobs.filter(j=>j.status==='paused'));
    }).catch(()=>{});
    return ()=>request.abort();
  },[path,busy]);
  async function discard(job:Job){
    if(!window.confirm('Discard the saved upload for '+job.title+'?'))return;
    try{await api(path+'/'+job._id,{method:'DELETE'}); setPaused(list=>list.filter(j=>j._id!==job._id));}
    catch(e){setError(describeError(e));}
  }
  const [over, setOver] = useState(false);
  useEffect(() => () => running.current?.abort(), []);

  async function upload(files: File[]) {
    if (!files.length || running.current || offline) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    setBatch(files.map(file => ({ file, status: 'Queued' })));
    const signal = controller.signal;
    try {
      for (const [index, file] of files.entries()) {
        if (signal.aborted) break;
        const update = (status: string, failed = false) =>
          setBatch(current => current.map((item, i) => i === index ? { file, status, failed } : item));
        if (!accepted.split(',').some(ext => file.name.toLowerCase().endsWith(ext))) {
          update('Unsupported file type', true); continue;
        }
        if (file.size > 5 * 1024 * 1024 || !file.size) {
          update(file.size ? 'Exceeds 5 MB' : 'Empty file', true); continue;
        }
        const body = new FormData();
        body.append('title', file.name.slice(0, 160));
        body.append('file', file);
        try {
          update('Indexing…');
          const send = () => indexFile<FileRecord>(path, body, signal, (completed, total) =>
            update(`Indexing · ${completed} / ${total} passages`));
          const record = await send().catch(async error => {
            if (!(error instanceof ApiError) || error.status !== 429 || !error.retryAfter) throw error;
            const delay = error.retryAfter * 1000;
            update('Waiting for the upload limit to reset…');
            await new Promise<void>((resolve, reject) => {
              const timer = window.setTimeout(resolve, delay);
              signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
            });
            update('Indexing…');
            return send();
          });
          if (signal.aborted) break;
          update(record.alreadyIndexed ? 'Already indexed as ' + record.title : record.unindexedPages?.length ? 'Partial · check unreadable pages' : 'Indexed');
          ready(record);
        } catch (error) {
          if (signal.aborted) break;
          update(describeError(error), true);
        }
      }
    } finally {
      if (signal.aborted) setBatch(items => items.map(item => /^(Queued|Indexing|Waiting)/.test(item.status)
        ? { ...item, failed: true, status: 'Stopped' } : item));
      running.current = null;
      setBusy(false);
    }
  }

  return <>
    {error && <p role="alert">{error}</p>}
    {!busy && paused.map(job=><div key={job._id} className="space-note">
      <strong>{job.title} · Paused</strong> · {job.indexedParts}/{job.parts} passages
      {job.indexedPage ? ' · last passage on page '+job.indexedPage : ''}. Upload the same file to resume.
      <Button variant="outline" size="sm" onClick={()=>void discard(job)}>Discard</Button>
    </div>)}
    <div className="space-drop" data-over={over} onDragOver={event => {
      event.preventDefault();
      if (!busy && !offline) setOver(true);
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(false); }}
      onDrop={event => { event.preventDefault(); setOver(false); void upload([...event.dataTransfer.files]); }}>
      <div className="space-upload-icon"><CloudUpload size={23}/></div>
      <div><strong>{busy ? 'Keep this space open while indexing' : 'Drop files here'}</strong>
        <p>PDF, MD, TXT, CSV, LOG or JSON · 5 MiB per file · up to 750 PDF pages · 12,000 passages per space</p></div>
      <input ref={picker} hidden multiple type="file" aria-label="Choose files to index" accept={accepted}
        onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = ''; }}/>
      {busy ? <Button variant="outline" onClick={() => running.current?.abort()}>Stop uploads</Button>
        : <Button variant="outline" onClick={() => picker.current?.click()} disabled={offline}>Choose files</Button>}
    </div>
    {offline && <p className="space-note" role="status">Indexing is offline. You can still use keyword search on previously indexed files.</p>}
    {batch.length > 0 && <div className="space-queue" aria-live="polite">
      <div className="space-row"><strong>{busy ? 'Uploading' : 'Upload summary'} · {batch.length} {batch.length === 1 ? 'file' : 'files'}</strong>
        {!busy && <Button size="icon" variant="ghost" onClick={() => setBatch([])} aria-label="Dismiss upload summary"><X/></Button>}</div>
      {batch.map(({ file, status, failed }, index) => <div className="space-row" data-error={failed} key={index}>
        <span>{file.name}</span><span>{status}</span>
        {failed && !busy && <Button variant="outline" size="sm" onClick={() => void upload([file])}>Retry</Button>}
      </div>)}
    </div>}
  </>;
}

function Passage({ source, query }: { source: Evidence; query: string }) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu))]
    .filter(word => !['the', 'is', 'how', 'can', 'does', 'what', 'are', 'and', 'of', 'to'].includes(word)).slice(0, 18);
  const parts = terms.length ? source.text.split(new RegExp('(' + terms.join('|') + ')', 'giu')) : [source.text];
  return <details className="space-hit" open>
    <summary><FileText size={17}/><strong>{source.title}</strong>
      <small>{source.page ? 'Page ' + source.page + ' · ' : ''}{source.section && source.section + ' · '}Passage {source.part}</small><ChevronDown size={16}/></summary>
    <p>{parts.map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)}</p>
  </details>;
}

function SearchFiles({ spaceId, files, offline, ask }: { spaceId: string; files?: FileRecord[]; offline: boolean; ask: (query: string) => void }) {
  const [query, setQuery] = useState('');
  const [strategy, setStrategy] = useState<Strategy>('hybrid');
  const [result, setResult] = useState<{ query: string; sources: Evidence[] }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort();
    setResult(undefined);
    setError('');
    setBusy(false);
  }
  // A completed upload invalidates old matches but should preserve the search draft.
  useEffect(() => { reset(); }, [files]);
  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim() || busy) return;
    reset();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const data = await api<{ sources: Evidence[] }>('/retrieve', {
        ...json({ query, strategy: offline ? 'keyword' : strategy, corpus: 'documents', spaceId }), signal: controller.signal,
      });
      if (!controller.signal.aborted) setResult({ query, sources: data.sources });
    } catch (error) {
      if (!controller.signal.aborted) setError(describeError(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const { primary, more } = groupMatches(result?.sources ?? []);
  return <>
    <form className="space-search" role="search" onSubmit={search}>
      <Search size={20}/>
      <input ref={field} aria-label="Search file contents" placeholder="Search inside your files…" value={query} maxLength={2000}
        onChange={event => { reset(); setQuery(event.target.value); }}/>
      {query && <Button variant="ghost" size="icon" aria-label="Clear search" onClick={() => {
        reset(); setQuery(''); field.current?.focus();
      }}><X/></Button>}
      <select aria-label="Search method" value={offline ? 'keyword' : strategy} disabled={offline}
        onChange={event => { reset(); setStrategy(event.target.value as Strategy); }}>
        <option value="hybrid">Hybrid</option><option value="keyword">Keyword</option><option value="semantic">Semantic</option>
      </select>
      <Button size="icon" type="submit" disabled={busy || !query.trim()} aria-label="Search files">
        {busy ? <LoaderCircle className="animate-spin"/> : <ArrowRight/>}
      </Button>
    </form>
    <Notice error text={error}/>
    {result && <section className="space-results" aria-label="Search results">
      <div className="space-row"><h2 role="status">{result.sources.length ? 'Matching passages' : 'No matching passages'}</h2>
        <Button variant="outline" size="sm" onClick={() => ask(result.query)}><Sparkles/>Ask Copilot</Button></div>
      {!result.sources.length && <p>Try a different phrase or check that your file has finished indexing.</p>}
      {primary.map(source => <Passage key={source.id} source={source} query={result.query}/>)}
      {more.length > 0 && <details className="space-more">
        <summary><ChevronDown size={15}/> {more.length} lower-ranked {more.length === 1 ? 'result' : 'results'}</summary>
        {more.map(source => <Passage key={source.id} source={source} query={result.query}/>)}
      </details>}
    </section>}
  </>;
}

export function useSpaceFiles(spaceId?: string) {
  const path = '/spaces/' + spaceId + '/files';
  const [result, setResult] = useState<{ path: string; rows: FileRecord[] }>();
  const files = result?.path === path ? result.rows : undefined;
  function setFiles(update: (before?: FileRecord[]) => FileRecord[] | undefined) {
    setResult(previous => {
      const rows = update(previous?.path === path ? previous.rows : undefined);
      return rows ? { path, rows } : undefined;
    });
  }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  useEffect(() => {
    setError('');
    if (!spaceId) return;
    const controller = new AbortController();
    api<FileRecord[]>(path, { signal: controller.signal }).then(rows => { if (!controller.signal.aborted) setResult({ path, rows }); })
      .catch(error => { if (!controller.signal.aborted) setError(describeError(error)); });
    return () => controller.abort();
  }, [path, revision]);
  return { path, files, setFiles, busy, setBusy, error, setError, reload };
}

export function SpaceFiles({ library, spaceId, health, refresh, ask }: {
  library: ReturnType<typeof useSpaceFiles>; spaceId: string; health: Health | null;
  refresh: () => void; ask: (query: string) => void;
}) {
  const { path, files, setFiles, busy, setBusy, error, setError, reload } = library;
  const offline = health?.embeddingReady === false;
  function ready(record: FileRecord) {
    setFiles(current => [record, ...(current ?? []).filter(file => file._id !== record._id)]);
    refresh();
  }
  async function change(file: FileRecord, remove: boolean) {
    if (busy || (remove && !confirm('Remove “' + file.title + '” and its index from this space? Saved chats are kept separately.'))) return;
    setBusy(file._id);
    setError('');
    try {
      const url = path + '/' + file._id;
      if (remove) {
        await api(url, { method: 'DELETE' });
        setFiles(current => current?.filter(item => item._id !== file._id));
        refresh();
      } else ready(await api<FileRecord>(url + '/reindex', json({})));
    } catch (error) { setError(describeError(error)); }
    finally { setBusy(''); }
  }
  return <>
    <section className="space-library" data-empty={files?.length === 0} aria-label="Space files">
      <h2>Upload documents</h2>
      {files ? <FileQueue path={path} offline={offline} ready={ready}/> : !error && <p role="status">Loading files…</p>}
      {error && <><Notice error text={error}/><Button size="sm" variant="outline" onClick={() => { setError(''); reload(n => n + 1); }}>Refresh files</Button></>}
      {!!files?.length && <>
        <h2 className="space-file-title">Indexed files</h2>
        <SearchFiles files={files} spaceId={spaceId} offline={offline} ask={ask}/>
      </>}
      {files?.map(file => <div className="space-file" id={'file-' + file._id} tabIndex={-1} key={file._id}>
        <span className="file-kind" data-pdf={!!file.pages}><FileText size={19}/></span>
        <div><strong>{file.title}</strong>
          <p>{file.pages ? file.pages + (file.pages === 1 ? ' page · ' : ' pages · ') : ''}
            {file.parts} {file.parts === 1 ? 'passage' : 'passages'} · {new Date(file.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
          {!!file.unindexedPages?.length && <p className="space-warning">Unreadable pages · {file.unindexedPages.join(', ')}</p>}
        </div>
        {busy === file._id || file.indexState === 'reindexing' ? <span role="status">Working…</span>
          : file.indexState === 'failed' || file.indexState === 'outdated'
            ? <Button variant="outline" size="sm" disabled={offline || !!busy} onClick={() => void change(file, false)}>Re-index</Button>
            : <span className="space-indexed"><CheckCircle2 size={14}/>{file.unindexedPages?.length ? 'Partial' : 'Indexed'}</span>}
        <Button variant="ghost" size="icon" aria-label={'Remove ' + file.title} title="Remove file"
          disabled={!!busy} onClick={() => void change(file, true)}><Trash2/></Button>
      </div>)}
      <p className="space-note">250 MB across your spaces. Only upload material you’re allowed to share with this service.</p>
    </section>
  </>;
}
