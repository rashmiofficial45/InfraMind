import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowRight, ArrowUpRight, BookOpen, Boxes, ChartNoAxesCombined, CircleAlert, Cylinder, Database,
  FileText, Fingerprint, Layers3, LifeBuoy, LockKeyhole, Plus, Radar, Sparkles, Trash2, Upload,
} from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { incidentStatuses, priorities } from '../../shared/contracts';
import type { Account, DocumentRecord, Health, Incident, IncidentStatus, Priority } from '../../shared/contracts';
import { api, json } from './api';
import { Empty, ModelPill, Notice, Panel, describeError, prettyDate } from './ui';
import { Button } from './ui/button';
import { useData } from './use-data';

interface Counts { documents: number; chunks: number; openIncidents: number }

export function NetworkArt() {
  return <div className="network-art" aria-hidden="true">
    <div className="network-grid" />
    <div className="network-orbit orbit-outer" /><div className="network-orbit orbit-mid" /><div className="network-orbit orbit-inner" />
    <span className="node node-document"><FileText size={19} /></span>
    <span className="node node-scan"><Radar size={19} /></span>
    <span className="node node-data"><Database size={19} /></span>
    <span className="node node-core"><Boxes size={32} strokeWidth={1.7} /></span>
    <span className="network-signal signal-a" /><span className="network-signal signal-b" /><span className="network-signal signal-c" />
  </div>;
}

export function Overview({ health }: { health: Health | null }) {
  const prefersReduction = useReducedMotion();
  const overview = useData<Counts>('/overview');
  const incidents = useData<Incident[]>('/incidents');
  const stats = [
    { label: 'Indexed documents', value: overview.data?.documents, icon: BookOpen, url: '#knowledge' },
    { label: 'Knowledge chunks', value: overview.data?.chunks, icon: Layers3, url: '#playground' },
    { label: 'Open incidents', value: overview.data?.openIncidents, icon: CircleAlert, url: '#incidents' },
  ];

  return <>
    <m.section className="hero" initial={prefersReduction ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .24 }}>
      <NetworkArt />
      <div className="hero-content">
        <h2>Infrastructure<br />troubleshooting</h2>
        <p>Investigate infrastructure issues with answers grounded in your runbooks and resolved incidents.</p>
        <div className="hero-actions"><Button asChild><a href="#copilot">Open Copilot <ArrowRight /></a></Button>
          <Button asChild variant="outline"><a href="#knowledge">Browse knowledge</a></Button></div>
      </div>
    </m.section>
    <Notice error text={overview.error || incidents.error} />
    <div className="stats-grid">{stats.map(({ label, value, icon: Icon, url }) =>
      <a key={label} href={url} className="panel stat">
        <span className="stat-icon"><Icon size={20} /></span><ArrowUpRight size={16} className="stat-arrow" />
        <strong>{value ?? '—'}</strong><span>{label}</span>
      </a>)}</div>
    <div className="overview-grid">
      <Panel title="Recent incidents" description="Latest records in the shared incident log"
        action={<Button asChild variant="outline" size="sm"><a href="#incidents">View log <ArrowRight /></a></Button>}>
        {incidents.data?.length ? incidents.data.slice(0, 4).map(item =>
          <div className="overview-incident" key={item._id}><span className="stat-icon"><CircleAlert size={17} /></span>
            <div><strong>{item.title}</strong><small>{prettyDate(item.createdAt)}</small></div>
            <span className="badge">{item.priority} · {item.status}</span></div>)
          : <Empty icon={<LifeBuoy size={20} />} title={incidents.data ? 'No incidents yet' : 'Loading incidents'}>
            {incidents.data && 'Log an incident to track it and bring it into the Copilot.'}
          </Empty>}
      </Panel>
      <Panel title="Runtime" description="Local service readiness" action={<ChartNoAxesCombined size={19} className="muted" />}>
        <div className="runtime-row"><Cylinder size={18} /><span>MongoDB</span>
          <span className={`badge ${health?.database ? 'badge-positive' : ''}`}>{health ? health.database ? 'Connected' : 'Unavailable' : 'Checking'}</span></div>
        <div className="runtime-row"><Radar size={18} /><span>Ollama</span><ModelPill health={health} /></div>
        <div className="runtime-row"><Sparkles size={18} /><span>Chat model</span><code>{health?.model ?? '—'}</code></div>
      </Panel>
    </div>
  </>;
}

export function Knowledge({ account }: { account: Account }) {
  const list = useData<DocumentRecord[]>('/documents');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState('');
  const [filter, setFilter] = useState('');
  const [file, setFile] = useState<File | undefined>();
  const form = useRef<HTMLFormElement>(null);
  const editor = account.role !== 'viewer';
  const documents = (list.data ?? []).filter(doc => doc.title.toLowerCase().includes(filter.trim().toLowerCase()));

  async function run(label: string, job: () => Promise<string>) {
    if (working) return;
    setError(''); setNotice(''); setWorking(label);
    try { setNotice(await job()); }
    catch (error) { setError(describeError(error)); }
    finally { setWorking(''); list.refresh(); }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = new FormData(event.currentTarget);
    if (!file) payload.delete('file');
    void run('upload', async () => {
      await api('/documents', { method: 'POST', body: payload });
      form.current?.reset();
      setFile(undefined);
      return 'Document indexed.';
    });
  }

  return <>
    <Notice error text={error || list.error} /><Notice text={notice} />
    <div className={editor ? 'workspace-grid' : ''}>
      {editor && <Panel title="Add a document" description="Upload a text-based PDF, Markdown, or TXT file, or paste a runbook.">
        <form className="form-stack" onSubmit={upload} ref={form}>
          <label>Document title<input name="title" maxLength={160} placeholder="Linux troubleshooting guide" /></label>
          <label className="file-drop"><Upload size={21} /><span>{file ? file.name : 'Choose a file'}</span><small>PDF, MD or TXT · up to 5 MB</small>
            <input name="file" type="file" accept=".pdf,.txt,.md" aria-label="Choose a document file" onChange={event => setFile(event.target.files?.[0])} />
          </label>
          <label>Or paste text<textarea name="text" rows={6} maxLength={500000} placeholder="Paste a public or synthetic runbook…" /></label>
          {account.role === 'admin' && <label>Visibility<select name="visibility"><option value="workspace">Workspace</option><option value="admin">Administrator only</option></select></label>}
          <Button type="submit" disabled={Boolean(working)}><Upload /> {working === 'upload' ? 'Indexing…' : 'Index document'}</Button>
        </form>
        <div className="panel-footer"><Button variant="outline" disabled={Boolean(working)} onClick={() => void run('samples', async () => {
          const { indexed } = await api<{ indexed: number }>('/documents/samples', json({}));
          return indexed ? `Indexed ${indexed} synthetic runbooks.` : 'Synthetic runbooks are already indexed.';
        })}><Layers3 /> {working === 'samples' ? 'Indexing samples…' : 'Load synthetic sample runbooks'}</Button></div>
      </Panel>}
      <Panel title="Indexed documents" description={list.data ? `${list.data.length} available in your workspace` : undefined}>
        <label className="sr-only" htmlFor="filter-documents">Search documents</label>
        <input id="filter-documents" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search documents…" />
        {!documents.length && <Empty title={filter ? 'No matching documents' : list.data ? 'No documents indexed' : 'Loading documents'} icon={<BookOpen size={21} />}>
          {editor && !filter && list.data && 'Add a runbook or load the synthetic samples.'}
        </Empty>}
        <ul className="record-list">{documents.map(doc =>
          <li key={doc._id}><span className="stat-icon"><FileText size={18} /></span>
            <div><strong>{doc.title}</strong><small>{doc.parts} {doc.parts === 1 ? 'chunk' : 'chunks'} · {doc.embeddingModel}</small>
              {doc.visibility === 'admin' && <span className="badge"><LockKeyhole size={12} /> Admin only</span>}</div>
            {editor && <Button variant="ghost" size="icon" aria-label={`Delete ${doc.title}`} disabled={Boolean(working)}
              onClick={() => {
                if (window.confirm(`Delete “${doc.title}” and its embeddings?`)) void run('delete', async () => {
                  await api('/documents/' + doc._id, { method: 'DELETE' });
                  return 'Document deleted.';
                });
              }}><Trash2 /></Button>}
          </li>)}</ul>
      </Panel>
    </div>
  </>;
}

function IncidentRow({ item, editor, handoff, saved }: {
  item: Incident; editor: boolean; handoff: (incident: Incident) => void; saved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setWorking(true); setError('');
    try {
      const body = Object.fromEntries(new FormData(event.currentTarget));
      await api('/incidents/' + item._id, json(body, 'PATCH'));
      setEditing(false); saved();
    } catch (error) { setError(describeError(error)); }
    finally { setWorking(false); }
  }

  return <article className="incident-item">
    <div className="incident-heading"><div><h3>{item.title}</h3><small>{prettyDate(item.createdAt)}</small></div>
      <span className={`badge ${item.status === 'Resolved' ? 'badge-positive' : ''}`}>{item.priority} · {item.status}</span></div>
    <p>{item.description}</p>
    {item.resolution && <p><strong>Resolution </strong>{item.resolution}</p>}
    <Notice error text={error} />
    {editing ? <form className="form-stack edit-form" onSubmit={update}>
      <label>Status<select name="status" defaultValue={item.status}>{incidentStatuses.map(status => <option key={status}>{status}</option>)}</select></label>
      <label>Resolution<textarea name="resolution" maxLength={5000} defaultValue={item.resolution} rows={3} /></label>
      <div className="inline-actions"><Button type="submit" disabled={working}>Save</Button>
        <Button variant="ghost" onClick={() => { setEditing(false); setError(''); }}>Cancel</Button></div>
    </form> : <div className="inline-actions"><Button variant="outline" size="sm" onClick={() => handoff(item)}><Sparkles /> Ask Copilot</Button>
      {editor && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>Update status</Button>}</div>}
  </article>;
}

export function Incidents({ account, handoff }: { account: Account; handoff: (item: Incident) => void }) {
  const list = useData<Incident[]>('/incidents');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState<IncidentStatus>('Open');
  const editor = account.role !== 'viewer';
  const items = (list.data || []).filter(item => !filter || item.status === filter);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    setWorking(true); setError(''); setNotice('');
    try {
      await api('/incidents', json(body));
      form.reset();
      setStatus('Open');
      setNotice('Incident created.');
      list.refresh();
    } catch (error) { setError(describeError(error)); }
    finally { setWorking(false); }
  }

  return <>
    <Notice error text={error || list.error} /><Notice text={notice} />
    <div className={editor ? 'workspace-grid' : ''}>
      {editor && <Panel title="Create incident" description="Use a synthetic incident for this workspace.">
        <form className="form-stack" onSubmit={submit}>
          <label>Title<input name="title" required maxLength={160} placeholder="Example: upstream returns HTTP 502" /></label>
          <label>Description<textarea name="description" required maxLength={5000} rows={5} placeholder="What happened and what symptoms did you observe?" /></label>
          <div className="form-grid"><label>Priority<select name="priority" defaultValue={'P3' satisfies Priority}>
            {priorities.map(item => <option key={item}>{item}</option>)}</select></label>
            <label>Status<select name="status" value={status} onChange={event => setStatus(event.target.value as IncidentStatus)}>
              {incidentStatuses.map(item => <option key={item}>{item}</option>)}</select></label></div>
          <label>Resolution<textarea name="resolution" rows={3} required={status === 'Resolved'} maxLength={5000} /></label>
          <Button type="submit" disabled={working}><Plus /> {working ? 'Saving…' : 'Create incident'}</Button>
        </form>
      </Panel>}
      <Panel title="Incident log" description="Up to 100 recent incidents" action={<select aria-label="Filter incidents by status"
        value={filter} onChange={event => setFilter(event.target.value)}><option value="">All statuses</option>
        {incidentStatuses.map(value => <option key={value}>{value}</option>)}</select>}>
        {!items.length && <Empty title={list.data ? 'No matching incidents' : 'Loading incidents'} icon={<LifeBuoy size={21} />} />}
        {items.map(item => <IncidentRow key={item._id} item={item} editor={editor} handoff={handoff} saved={list.refresh} />)}
      </Panel>
    </div>
  </>;
}

export function AccountBadge({ account }: { account: Account }) {
  return <span className="badge account-badge"><Fingerprint size={14} /> {account.role === 'admin' ? 'Administrator' : account.role}</span>;
}
