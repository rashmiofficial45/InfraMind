import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  FileText,
  Info,
  LayoutGrid,
  LayoutList,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Evidence, Health, Strategy } from '../../shared/contracts';
import { toast } from 'sonner';
import { api, json } from './api';
import { subscribeSync } from './cross-tab-sync';
import { dedupeFiles, filesSignature, indexHealth, type JobCounts } from './upload-jobs';
import { confirmDialog } from './confirm-dialog';
import { groupMatches } from './space-results';
import { describeError, FileIcon, Notice } from './ui';
import { Button } from './ui/button';
import { FileUpload, type FileRecord } from './space-upload';

type SortKey = 'newest' | 'oldest' | 'name' | 'parts';
type ViewMode = 'list' | 'grid';

function fileExt(title: string, pdf?: boolean): string {
  const match = title.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (match && ['pdf', 'md', 'txt', 'csv', 'log', 'json'].includes(match[1])) {
    return match[1].toUpperCase();
  }
  return pdf ? 'PDF' : 'DOC';
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function Passage({ source, query }: { source: Evidence; query: string }) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu))]
    .filter(word => !['the', 'is', 'how', 'can', 'does', 'what', 'are', 'and', 'of', 'to'].includes(word)).slice(0, 18);
  const parts = terms.length ? source.text.split(new RegExp('(' + terms.join('|') + ')', 'giu')) : [source.text];
  return <details className="space-hit" open>
    <summary><FileIcon title={source.title}/><span><strong>{source.title}</strong>
      <small>{[source.page && 'Page ' + source.page, source.section].filter(Boolean).join(' · ') || 'Passage ' + source.part}</small></span>
      <ChevronDown size={16}/></summary>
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
      <Search size={18}/>
      <input ref={field} aria-label="Search file contents" placeholder="Search in files" value={query} maxLength={2000}
        onChange={event => { reset(); setQuery(event.target.value); }}/>
      {query && <Button variant="ghost" size="icon" aria-label="Clear search" onClick={() => {
        reset(); setQuery(''); field.current?.focus();
      }}><X/></Button>}
      <div className="file-search-method">
        <select aria-label="Search method" value={offline ? 'keyword' : strategy} disabled={offline}
          onChange={event => { reset(); setStrategy(event.target.value as Strategy); }}>
          <option value="hybrid">Best match</option><option value="keyword">Keywords</option><option value="semantic">By meaning</option>
        </select>
        <ChevronDown size={14} aria-hidden="true"/>
      </div>
      <Button size="icon" type="submit" disabled={busy || !query.trim()} aria-label="Search files">
        <ArrowRight/>
      </Button>
    </form>
    <Notice error text={error}/>
    {result && <section className="space-results" aria-label="Search results">
      <div className="space-row"><h2 role="status">{result.sources.length ? 'Matching passages' : 'No matching passages'}</h2>
        <Button variant="outline" size="sm" onClick={() => ask(result.query)}><MessageSquare/>Ask Copilot</Button></div>
      {!result.sources.length && <p>Try a different phrase or check that your file is ready.</p>}
      {primary.map(source => <Passage key={source.id} source={source} query={result.query}/>)}
      {more.length > 0 && <details className="space-more">
        <summary><ChevronDown size={15}/> {more.length} more {more.length === 1 ? 'result' : 'results'}</summary>
        {more.map(source => <Passage key={source.id} source={source} query={result.query}/>)}
      </details>}
    </section>}
  </>;
}

function FileDetailsDialog({ file, offline, busy, onClose, onAsk, onReindex, onDelete }: {
  file: FileRecord;
  offline: boolean;
  busy: boolean;
  onClose: () => void;
  onAsk: () => void;
  onReindex: () => void;
  onDelete: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const ext = fileExt(file.title, !!file.pages);
  const statusText = file.indexState === 'reindexing' ? 'Reindexing…'
    : file.indexState === 'failed' ? 'Indexing failed'
    : file.indexState === 'outdated' ? 'Update available'
    : file.unindexedPages?.length ? 'Some pages skipped'
    : 'Ready';

  return <dialog ref={ref} className="file-inspector" aria-labelledby="file-inspector-title" onClose={onClose}
    onClick={e => { if (e.target === e.currentTarget) ref.current?.close(); }}>
    <div className="file-inspector-body">
      <div className="file-inspector-head">
        <FileIcon title={file.title} pdf={!!file.pages}/>
        <div className="file-inspector-heading">
          <h2 id="file-inspector-title" dir="auto">{file.title}</h2>
          <p>{ext} · {statusText}</p>
        </div>
        <Button variant="ghost" size="icon" aria-label="Close file details" onClick={() => ref.current?.close()}><X/></Button>
      </div>

      <dl className="file-inspector-grid">
        <div><dt>Date added</dt><dd>{formatDate(file.createdAt)}</dd></div>
        <div><dt>Passages</dt><dd>{file.parts ?? 0}</dd></div>
        {!!file.pages && <div><dt>Pages</dt><dd>{file.pages}</dd></div>}
        {!!file.ocrPages && <div><dt>OCR pages</dt><dd>{file.ocrPages}</dd></div>}
        <div><dt>Embedding model</dt><dd>{file.embeddingModel || 'Default'}</dd></div>
        {file.indexVersion !== undefined && <div><dt>Index version</dt><dd>v{file.indexVersion}</dd></div>}
      </dl>

      {!!file.unindexedPages?.length && (
        <p className="file-inspector-warn">Unreadable pages skipped during extraction: {file.unindexedPages.join(', ')}</p>
      )}

      <div className="file-inspector-actions">
        <Button onClick={() => { ref.current?.close(); onAsk(); }} disabled={busy || file.indexState === 'reindexing' || file.indexState === 'failed'}>
          <MessageSquare/>Ask Copilot
        </Button>
        <Button variant="outline" onClick={async () => {
          try {
            await navigator.clipboard.writeText(file.title);
            setCopied(true);
            toast.success('File name copied', { description: file.title });
            setTimeout(() => setCopied(false), 1600);
          } catch {
            toast.error('Could not copy file name');
          }
        }}>
          {copied ? <Check/> : <Copy/>}{copied ? 'Copied' : 'Copy name'}
        </Button>
        <Button variant="outline" disabled={offline || busy} onClick={() => { ref.current?.close(); onReindex(); }}>
          <RefreshCw/>Reindex
        </Button>
        <Button variant="ghost" className="file-inspector-delete" disabled={busy} onClick={() => { ref.current?.close(); onDelete(); }}>
          <Trash2/>Remove
        </Button>
      </div>
    </div>
  </dialog>;
}

// The view is part of the request. Files can finish processing while the reader is in a chat, so
// moving between the chat and the file list always reads the current list.
export function useSpaceFiles(spaceId?: string, view = 'files', accountId?: string) {
  const path = '/spaces/' + spaceId + '/files';
  const [result, setResult] = useState<{ path: string; sig: string; rows: FileRecord[] }>();
  const files = result?.path === path ? result.rows : undefined;
  function setFiles(update: (before?: FileRecord[]) => FileRecord[] | undefined) {
    setResult(previous => {
      const rows = update(previous?.path === path ? previous.rows : undefined);
      if (!rows) return undefined;
      const deduped = dedupeFiles(rows);
      const sig = filesSignature(deduped);
      if (previous?.path === path && previous.sig === sig) return previous;
      return { path, sig, rows: deduped };
    });
  }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [revision, reload] = useState(0);
  const seqRef = useRef(0);
  const staleRef = useRef(false);
  const errorRef = useRef(false);
  useEffect(() => {
    setError('');
    errorRef.current = false;
    if (!spaceId) return;
    const controller = new AbortController();
    const seq = ++seqRef.current;
    api<FileRecord[]>(path, { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      staleRef.current = false;
      const deduped = dedupeFiles(rows);
      const sig = filesSignature(deduped);
      setResult(prev => prev?.path === path && prev.sig === sig ? prev : { path, sig, rows: deduped });
    })
      .catch(error => {
        if (!controller.signal.aborted && seq === seqRef.current) {
          errorRef.current = true;
          setError(describeError(error));
        }
      });
    return () => controller.abort();
  }, [path, revision, view]);
  useEffect(() => {
    const changed = (event: Event) => {
      const id = (event as CustomEvent<{ spaceId?: string } | undefined>).detail?.spaceId;
      if (id && id !== spaceId) return;
      if (document.visibilityState === 'hidden') {
        staleRef.current = true;
        return;
      }
      reload(n => n + 1);
    };
    const unsubscribe = accountId ? subscribeSync(accountId, event => {
      if (event.kind !== 'space-files') return;
      if (event.spaceId && event.spaceId !== spaceId) return;
      if (document.visibilityState === 'hidden') {
        staleRef.current = true;
        return;
      }
      reload(n => n + 1);
    }) : () => {};
    const recover = () => {
      if (document.visibilityState !== 'hidden' && (staleRef.current || errorRef.current)) {
        reload(n => n + 1);
      }
    };
    window.addEventListener('inframind:space-files-changed', changed);
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('online', recover);
    return () => {
      unsubscribe();
      window.removeEventListener('inframind:space-files-changed', changed);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('online', recover);
    };
  }, [spaceId, accountId]);
  function ready(record: FileRecord) {
    setFiles(current => [record, ...(current ?? []).filter(file => file._id !== record._id)]);
  }
  return { path, files, setFiles, ready, busy, setBusy, error, setError, reload };
}

export function SpaceFiles({ library, spaceId, health, refresh, ask, header }: {
  library: ReturnType<typeof useSpaceFiles>; spaceId: string; health: Health | null;
  header: (button?: ReactNode) => ReactNode; refresh: (deletedIds?: string[]) => void; ask: (query: string, fileId?: string) => void;
}) {
  const { path, files, setFiles, ready, busy, setBusy, error, setError, reload } = library;
  const offline = !health?.embeddingReady;
  const [jobs, setJobs] = useState<JobCounts>({ processing: 0, stopped: 0 });
  const [nameFilter, setNameFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [sort, setSort] = useState<SortKey>('newest');
  const [view, setView] = useState<ViewMode>('list');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [inspecting, setInspecting] = useState<FileRecord>();

  // Drop stale selections whenever the file list changes.
  useEffect(() => {
    if (!files) return;
    const ids = new Set(files.map(f => f._id));
    setSelected(prev => {
      const next = new Set([...prev].filter(id => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [files]);

  const stats = useMemo(() => {
    const list = files ?? [];
    const totalParts = list.reduce((sum, f) => sum + (f.parts ?? 0), 0);
    const totalPages = list.reduce((sum, f) => sum + (f.pages ?? 0), 0);
    const attention = list.filter(f => f.indexState === 'failed' || f.indexState === 'outdated' || !!f.unindexedPages?.length).length;
    const working = list.filter(f => f.indexState === 'reindexing').length;
    const counts = new Map<string, number>();
    for (const f of list) {
      const ext = fileExt(f.title, !!f.pages);
      counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }
    const types = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    return { total: list.length, totalParts, totalPages, attention, working, types };
  }, [files]);

  const indexState = indexHealth(stats, jobs);

  const visibleFiles = useMemo(() => {
    const list = files ?? [];
    const needle = nameFilter.trim().toLowerCase();
    const filtered = list.filter(file => {
      if (typeFilter !== 'ALL' && fileExt(file.title, !!file.pages) !== typeFilter) return false;
      if (needle && !file.title.toLowerCase().includes(needle)) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (sort === 'oldest') return Date.parse(a.createdAt) - Date.parse(b.createdAt);
      if (sort === 'name') return a.title.localeCompare(b.title);
      if (sort === 'parts') return (b.parts ?? 0) - (a.parts ?? 0);
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [files, nameFilter, typeFilter, sort]);

  async function change(file: FileRecord, remove: boolean) {
    if (busy || bulkBusy) return;
    if (remove) {
      const ok = await confirmDialog({
        title: `Remove “${file.title}”?`,
        description: 'Answers that use this file will no longer be available.',
        confirmLabel: 'Remove file',
        cancelLabel: 'Cancel',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setBusy(file._id);
    setError('');
    try {
      const url = path + '/' + file._id;
      if (remove) {
        await api(url, { method: 'DELETE' });
        setFiles(current => current?.filter(item => item._id !== file._id));
        toast.success('File removed', { description: file.title });
      } else {
        const result = await api<FileRecord & { reindex?: boolean; documentId?: string }>(url + '/reindex', json({}));
        if (result.reindex) {
          toast.info('Re-indexing queued', { description: file.title });
        } else {
          ready(result);
          toast.success('File re-indexed', { description: file.title });
        }
      }
      refresh(remove ? [file._id] : undefined);
    } catch (error) {
      const msg = describeError(error);
      setError(msg);
      toast.error(remove ? 'Could not remove file' : 'Could not re-index file', { description: msg });
    } finally { setBusy(''); }
  }

  async function bulkAction(remove: boolean) {
    if (!files || !selected.size || busy || bulkBusy) return;
    const targets = files.filter(f => selected.has(f._id));
    if (remove) {
      const ok = await confirmDialog({
        title: `Remove ${targets.length} selected ${targets.length === 1 ? 'file' : 'files'}?`,
        description: 'Answers that use these files will no longer be available.',
        confirmLabel: targets.length === 1 ? 'Remove file' : `Remove ${targets.length} files`,
        cancelLabel: 'Cancel',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setBulkBusy(true);
    setError('');
    let changed = false;
    let queued = false;
    const removedIds: string[] = [];
    try {
      for (const file of targets) {
        const url = path + '/' + file._id;
        if (remove) {
          await api(url, { method: 'DELETE' });
          removedIds.push(file._id);
          setFiles(current => current?.filter(item => item._id !== file._id));
        } else {
          const result = await api<FileRecord & { reindex?: boolean }>(url + '/reindex', json({}));
          if (result.reindex) queued = true;
          else ready(result);
        }
        changed = true;
      }
      setSelected(new Set());
      if (remove) {
        toast.success(`Removed ${targets.length} ${targets.length === 1 ? 'file' : 'files'}`);
      } else {
        toast[queued ? 'info' : 'success'](
          queued ? `Queued ${targets.length} ${targets.length === 1 ? 'file' : 'files'} for re-indexing`
            : `Re-indexed ${targets.length} ${targets.length === 1 ? 'file' : 'files'}`,
        );
      }
    } catch (error) {
      const msg = describeError(error);
      setError(msg);
      toast.error(remove ? 'Could not remove all selected files' : 'Could not re-index all selected files', { description: msg });
    } finally {
      setBulkBusy(false);
      if (changed) refresh(removedIds.length ? removedIds : undefined);
    }
  }

  function toggleOne(id: string) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allVisibleSelected = visibleFiles.length > 0 && visibleFiles.every(f => selected.has(f._id));
  function toggleAllVisible() {
    if (allVisibleSelected) {
      setSelected(prev => {
        const next = new Set(prev);
        for (const f of visibleFiles) next.delete(f._id);
        return next;
      });
    } else {
      setSelected(prev => {
        const next = new Set(prev);
        for (const f of visibleFiles) next.add(f._id);
        return next;
      });
    }
  }

  const errorNotice = error && <>
    <Notice error text={error}/>
    <Button size="sm" variant="outline" onClick={() => { setError(''); reload(n => n + 1); }}>Refresh files</Button>
  </>;
  if (!files) return <>{header()}{errorNotice || <p role="status">Loading files…</p>}</>;

  return <FileUpload path={path} offline={offline} ready={ready} refresh={refresh} library={{ populated: !!files.length, header, onJobs: setJobs }}>
    {errorNotice}
    {!!files.length && <>
      {/* Storage KPI summary strip */}
      <div className="file-stats" aria-label="Storage summary">
        <div className="file-stat">
          <span className="file-stat-label">Stored files</span>
          <strong>{stats.total}</strong>
          <small>{stats.types.slice(0, 3).map(([t, c]) => `${c} ${t}`).join(' · ')}</small>
        </div>
        <div className="file-stat">
          <span className="file-stat-label">Indexed passages</span>
          <strong>{stats.totalParts}</strong>
          <small>Searchable chunks</small>
        </div>
        <div className="file-stat">
          <span className="file-stat-label">Index health</span>
          <strong className="file-stat-health" data-warn={indexState.warn}>
            {indexState.label}
          </strong>
          <small>{offline ? 'Embeddings offline' : 'Hybrid search active'}</small>
        </div>
        <div className="file-stat">
          <span className="file-stat-label">{stats.totalPages > 0 ? 'PDF pages' : 'Supported'}</span>
          <strong>{stats.totalPages > 0 ? stats.totalPages : '6 formats'}</strong>
          <small>{stats.totalPages > 0 ? 'Extracted & indexed' : 'PDF, MD, TXT, CSV, LOG, JSON'}</small>
        </div>
      </div>

      {/* Full-text semantic/keyword search bar */}
      <SearchFiles files={files} spaceId={spaceId} offline={offline} ask={ask}/>

      {/* Filter pills, filename filter, sort, and view toggle */}
      <div className="file-controls">
        <div className="file-type-pills" role="group" aria-label="Filter by file type">
          <button type="button" className="file-pill" aria-pressed={typeFilter === 'ALL'} onClick={() => setTypeFilter('ALL')}>
            All <span>{stats.total}</span>
          </button>
          {stats.types.map(([ext, count]) => (
            <button key={ext} type="button" className="file-pill" aria-pressed={typeFilter === ext}
              onClick={() => setTypeFilter(typeFilter === ext ? 'ALL' : ext)}>
              {ext} <span>{count}</span>
            </button>
          ))}
        </div>

        <div className="file-tools">
          <label className="file-filter-input">
            <Search size={13} aria-hidden="true"/>
            <input type="text" placeholder="Filter names…" aria-label="Filter filenames"
              value={nameFilter} onChange={e => setNameFilter(e.target.value)}/>
            {nameFilter && <button type="button" aria-label="Clear filename filter" onClick={() => setNameFilter('')}><X size={12}/></button>}
          </label>
          <select className="file-sort-select" aria-label="Sort files" value={sort} onChange={e => setSort(e.target.value as SortKey)}>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name A–Z</option>
            <option value="parts">Most passages</option>
          </select>
          <div className="file-view-toggle" role="group" aria-label="Layout view">
            <button type="button" aria-label="List view" title="List view" aria-pressed={view === 'list'} onClick={() => setView('list')}>
              <LayoutList size={15}/>
            </button>
            <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
              <LayoutGrid size={15}/>
            </button>
          </div>
        </div>
      </div>

      {/* Multi-select bulk actions bar */}
      {selected.size > 0 && (
        <div className="file-bulk-bar" role="region" aria-label="Selected file actions">
          <strong>{selected.size} selected</strong>
          <div className="file-bulk-actions">
            <Button variant="outline" size="sm" disabled={offline || bulkBusy} onClick={() => void bulkAction(false)}>
              <RefreshCw/>Reindex
            </Button>
            <Button variant="danger" size="sm" disabled={bulkBusy} onClick={() => void bulkAction(true)}>
              <Trash2/>Remove
            </Button>
            <Button variant="ghost" size="sm" disabled={bulkBusy} onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
        </div>
      )}

      {/* List or Grid view */}
      {visibleFiles.length === 0 ? (
        <div className="file-empty-filter">
          <FileText size={20} aria-hidden="true"/>
          <p>No files match your filter.</p>
          <Button variant="outline" size="sm" onClick={() => { setNameFilter(''); setTypeFilter('ALL'); }}>Reset filters</Button>
        </div>
      ) : (
        <div className={view === 'grid' ? 'file-grid' : 'file-table'} data-has-selection={selected.size > 0}>
          {view === 'list' && (
            <div className="file-columns">
              <label className="file-check" title="Select all visible">
                <input type="checkbox" aria-label="Select all visible files" checked={allVisibleSelected} onChange={toggleAllVisible}/>
              </label>
              <span>Name</span><span>Date added</span><span>Status</span><span aria-hidden="true"/>
            </div>
          )}
          <ul aria-label="Files">
            {visibleFiles.map(file => {
              const ext = fileExt(file.title, !!file.pages);
              const isSelected = selected.has(file._id);
              const subMeta = [
                file.pages ? `${file.pages} ${file.pages === 1 ? 'page' : 'pages'}` : null,
                file.parts ? `${file.parts} ${file.parts === 1 ? 'passage' : 'passages'}` : null,
                ext,
              ].filter(Boolean).join(' · ');
              return <li className="space-file" id={'file-' + file._id} tabIndex={-1} key={file._id} data-selected={isSelected}>
                <label className="file-check">
                  <input type="checkbox" aria-label={'Select ' + file.title} checked={isSelected} onChange={() => toggleOne(file._id)}/>
                </label>
                <div className="file-name">
                  <FileIcon title={file.title} pdf={!!file.pages}/>
                  <div>
                    <button type="button" className="file-title-btn" dir="auto" onClick={() => setInspecting(file)}>
                      {file.title}
                    </button>
                    {subMeta && <p>{subMeta}</p>}
                    {!!file.unindexedPages?.length && <p className="space-warning">Unreadable pages · {file.unindexedPages.join(', ')}</p>}
                  </div>
                </div>
                <div className="file-meta">
                  <time dateTime={file.createdAt}><span className="sr-only">Added </span>
                    {formatDate(file.createdAt)}
                  </time>
                  <div className="file-status">
                    {busy === file._id || file.indexState === 'reindexing'
                      ? <span role="status"><LoaderCircle className="animate-spin" size={14}/>Working…</span>
                      : file.indexState === 'failed' || file.indexState === 'outdated'
                        ? <Button variant="outline" size="sm" disabled={offline || !!busy || bulkBusy} onClick={() => void change(file, false)}>Update file</Button>
                        : <span className="space-indexed" data-partial={!!file.unindexedPages?.length}>
                          {file.unindexedPages?.length ? 'Some pages skipped' : 'Ready'}
                        </span>}
                  </div>
                </div>
                <div className="file-actions">
                  <Button variant="ghost" size="sm" title="Ask about this file" aria-label={'Ask about ' + file.title}
                    disabled={!!busy || bulkBusy || file.indexState === 'reindexing' || file.indexState === 'failed'}
                    onClick={() => ask('', file._id)}><MessageSquare/>Ask</Button>
                  <Button variant="ghost" size="icon" aria-label={'Details for ' + file.title} title="File details"
                    onClick={() => setInspecting(file)}><Info/></Button>
                  <Button variant="ghost" size="icon" aria-label={'Remove ' + file.title} title="Remove file"
                    disabled={!!busy || bulkBusy} onClick={() => void change(file, true)}><Trash2/></Button>
                </div>
              </li>;
            })}
          </ul>
        </div>
      )}
    </>}
    {inspecting && <FileDetailsDialog
      file={inspecting}
      offline={offline}
      busy={!!busy || bulkBusy}
      onClose={() => setInspecting(undefined)}
      onAsk={() => ask('', inspecting._id)}
      onReindex={() => void change(inspecting, false)}
      onDelete={() => void change(inspecting, true)}
    />}
  </FileUpload>;
}
