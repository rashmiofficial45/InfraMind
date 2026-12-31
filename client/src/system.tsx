import { useState } from 'react';
import type { FormEvent } from 'react';
import { Activity, FlaskConical, LockKeyhole, LogOut, Monitor, Moon, Plus, Radar, Search, Sun } from 'lucide-react';
import { strategies } from '../../shared/contracts';
import type { Account, Evidence, Health, Strategy } from '../../shared/contracts';
import { api, json } from './api';
import { Empty, EvidencePanel, ModelPill, Notice, Panel, describeError, prettyDate } from './ui';
import { Button } from './ui/button';
import { useData } from './use-data';

interface SearchResult { sources: Evidence[]; elapsedMs: number }
interface Evaluation {
  strategy: Strategy;
  model: string | null;
  hitRate: number;
  firstHitRate: number;
  noMatchRate: number;
  elapsedMs: number;
  results: { query: string; expected: string | null; rank: number | null; matches: number; passed: boolean }[];
}

export function Playground() {
  const [strategy, setStrategy] = useState<Strategy>('hybrid');
  const [corpus, setCorpus] = useState('all');
  const [query, setQuery] = useState('');
  // Keep the submitted query and settings with the ranking. Editing the next query must leave the
  // previous results correctly labelled.
  const [search, setSearch] = useState<(SearchResult & { query: string; strategy: Strategy; corpus: string }) | null>(null);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [source, setSource] = useState<Evidence | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');

  async function retrieve(event: FormEvent) {
    event.preventDefault();
    setWorking('search'); setError(''); setSource(null); setSearch(null);
    try { setSearch({ ...await api<SearchResult>('/retrieve', json({ strategy, corpus, query })), strategy, corpus, query }); }
    catch (error) { setError(describeError(error)); }
    finally { setWorking(''); }
  }

  async function evaluate() {
    setWorking('evaluation'); setError(''); setEvaluation(null);
    try { setEvaluation(await api('/evaluation', json({ strategy }))); }
    catch (error) { setError(describeError(error)); }
    finally { setWorking(''); }
  }

  return <>
    <Notice error text={error} />
    <div className="workspace-grid playground-grid">
      <Panel title="Retrieval query" description="Inspect ranked passages for any query without running generation.">
        <form className="form-stack" onSubmit={retrieve}>
          <label>Query<textarea value={query} onChange={event => setQuery(event.target.value)} required maxLength={2000}
            rows={4} placeholder="Example: How do I investigate HTTP 502 errors?" /></label>
          <div className="form-grid">
            <label>Strategy<select value={strategy} onChange={event => setStrategy(event.target.value as Strategy)}
              disabled={Boolean(working)}>{strategies.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
            <label>Corpus<select value={corpus} onChange={event => setCorpus(event.target.value)} disabled={Boolean(working)}>
              <option value="all">All evidence</option><option value="documents">Runbooks</option><option value="incidents">Resolved incidents</option>
            </select></label>
          </div>
          <Button type="submit" disabled={Boolean(working) || !query.trim()}><Search /> {working === 'search' ? 'Searching…' : 'Run search'}</Button>
        </form>
        {search && <p role="status" className="muted">{search.sources.length} {search.sources.length === 1 ? 'match' : 'matches'} · {search.elapsedMs} ms for “{search.query}” · {search.strategy} · {search.corpus}</p>}
      </Panel>
      <EvidencePanel source={source} sources={search?.sources ?? []} select={setSource} />
      <Panel title="Synthetic retrieval evaluation" className="span-grid"
        description="24 labeled questions and 6 unrelated questions against the four synthetic sample runbooks."
        action={<Button variant="outline" disabled={Boolean(working)} onClick={() => void evaluate()}><FlaskConical />
          {working === 'evaluation' ? 'Evaluating…' : 'Run evaluation'}</Button>}>
        {evaluation ? <>
          <p className="results-summary" role="status"><strong>{Math.round(evaluation.hitRate * 100)}% hit rate at 4</strong>
            <strong>{Math.round(evaluation.firstHitRate * 100)}% at rank 1</strong>
            <strong>{Math.round(evaluation.noMatchRate * 100)}% no-match rate on unrelated queries</strong>
            <span>{evaluation.strategy} · {evaluation.model ?? 'No embedding model'} · {evaluation.elapsedMs} ms</span></p>
          <div className="table-scroll" role="region" aria-label="Evaluation results" tabIndex={0}><table>
            <thead><tr><th>Query</th><th>Expected source</th><th>Rank</th><th>Matches</th><th>Outcome</th></tr></thead>
            <tbody>{evaluation.results.map(test => <tr key={test.query}><td>{test.query}</td><td>{test.expected ?? 'No result'}</td>
              <td>{test.rank ?? '—'}</td><td>{test.matches}</td><td><span className={`badge ${test.passed ? 'badge-positive' : 'badge-negative'}`}>{test.passed ? 'Pass' : 'Miss'}</span></td></tr>)}</tbody>
          </table></div>
        </> : <Empty title="No evaluation results yet" icon={<FlaskConical size={20} />}>Run an evaluation to compare the retrieved passages with the labeled sources.</Empty>}
      </Panel>
    </div>
  </>;
}

interface Metrics {
  completed: number;
  p50: number | null;
  p95: number | null;
  rows: { _id: string; kind: string; outcome: string; latencyMs: number; retrievalMs?: number; embeddingMs?: number; queueMs?: number;
    firstResponseMs?: number; firstTokenMs?: number; modelLoadMs?: number; promptEvalMs?: number; generationMs?: number;
    tokens?: number; promptTokens?: number; tokensPerSecond?: number; createdAt: string; parsingMs?: number; stage?: string;
    errorCode?: string; requestId?: string }[];
}

const duration = (ms?: number) => ms === undefined ? '—' : `${Math.round(ms).toLocaleString()} ms`;

export function Observability({ health }: { health: Health | null }) {
  const metrics = useData<Metrics>('/observability');
  const counts = [
    { name: 'Completed chats', value: metrics.data?.completed },
    { name: 'Median request latency', value: metrics.data?.p50, unit: 'ms' },
    { name: 'P95 request latency', value: metrics.data?.p95, unit: 'ms' },
  ];
  return <>
    <Notice error text={metrics.error} />
    <div className="stats-grid">{counts.map(({ name, value, unit }) => <div key={name} className="panel stat">
      <span className="stat-icon"><Activity size={20} /></span><strong>{value?.toLocaleString() ?? '—'}{unit && value != null && <small> {unit}</small>}</strong><span>{name}</span>
    </div>)}</div>
    <Panel title="AI operations" description="Recent requests recorded by this instance. Latency summaries include completed answers and insufficient-evidence results."
      action={<Button variant="outline" size="sm" onClick={metrics.refresh}>Refresh</Button>}>
      <div className="observation-header"><ModelPill health={health} /><span className="badge">{health?.busy ? 'AI operation running' : health ? 'Runtime idle' : 'Checking runtime'}</span></div>
      {metrics.data?.rows.length ? <div className="table-scroll" role="region" aria-label="AI operation results" tabIndex={0}>
        <table><thead><tr><th>Recorded</th><th>Operation</th><th>Outcome</th><th>Stage</th><th>Total</th><th>Queue</th><th>Parse</th><th>Embedding</th><th>Retrieve</th><th>Load</th><th>Prompt</th><th>Generate</th><th>First model token</th><th>First visible text</th><th>Prompt tokens</th><th>Output tokens</th><th>Tokens/s</th><th>Request ID</th></tr></thead>
          <tbody>{metrics.data.rows.map(row => <tr key={row._id}><td>{prettyDate(row.createdAt)}</td><td>{row.kind}</td>
            <td><span className="badge">{row.outcome}</span></td><td>{row.stage ?? '—'}{row.errorCode && <><br /><small>{row.errorCode}</small></>}</td><td>{row.latencyMs} ms</td>
            <td>{duration(row.queueMs)}</td><td>{duration(row.parsingMs)}</td><td>{duration(row.embeddingMs)}</td><td>{duration(row.retrievalMs)}</td>
            <td>{duration(row.modelLoadMs)}</td><td>{duration(row.promptEvalMs)}</td><td>{duration(row.generationMs)}</td>
            <td>{duration(row.firstTokenMs)}</td><td>{duration(row.firstResponseMs)}</td><td>{row.promptTokens ?? '—'}</td><td>{row.tokens ?? '—'}</td>
            <td>{row.tokensPerSecond?.toFixed(1) ?? '—'}</td><td>{row.requestId ? <code>{row.requestId}</code> : '—'}</td></tr>)}</tbody></table>
      </div> : <Empty title={metrics.data ? 'No recorded requests' : 'Loading AI operations'} icon={<Activity size={22} />}>
        {metrics.data && 'Send a question in Copilot to record your first request.'}
      </Empty>}
    </Panel>
  </>;
}

function ManagedAccount({ account, save }: { account: Account; save: (role: string, disabled: boolean) => Promise<void> }) {
  const [role, setRole] = useState(account.role);
  const [disabled, setDisabled] = useState(Boolean(account.disabled));
  const [working, setWorking] = useState(false);
  return <li className="managed-account">
    <div><strong>{account.email}</strong><small>{account.disabled ? 'Suspended' : 'Active'}</small></div>
    {account.role === 'admin' ? <span className="badge">Administrator</span>
      : <form className="inline-actions" onSubmit={async event => {
        event.preventDefault(); setWorking(true);
        try { await save(role, disabled); } finally { setWorking(false); }
      }}>
        <label className="sr-only" htmlFor={`role-${account._id}`}>Role for {account.email}</label>
        <select id={`role-${account._id}`} value={role} onChange={event => setRole(event.target.value as Account['role'])}
          disabled={working}><option value="operator">Operator</option><option value="viewer">Viewer</option></select>
        <label className="checkbox-label"><input type="checkbox" checked={disabled} onChange={event => setDisabled(event.target.checked)}
          disabled={working} /> Suspend</label>
        <Button size="sm" type="submit" variant="outline" disabled={working || (role === account.role && disabled === Boolean(account.disabled))}>Save</Button>
      </form>}
  </li>;
}

export function Administration() {
  const users = useData<Account[]>('/admin/users');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setWorking(true); setError(''); setNotice('');
    try {
      await api('/admin/users', json(Object.fromEntries(new FormData(form))));
      form.reset(); users.refresh(); setNotice('Account created.');
    } catch (error) { setError(describeError(error)); }
    finally { setWorking(false); }
  }
  return <>
    <Notice error text={error || users.error} /><Notice text={notice} />
    <div className="workspace-grid">
      <Panel title="Add an account" description="Operators manage incidents and documents. Viewers can read and search shared evidence.">
        <form className="form-stack" onSubmit={create}>
          <label>Email address<input name="email" type="email" autoComplete="off" required /></label>
          <label>Initial password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required />
            <small>Use at least 12 characters.</small></label>
          <label>Role<select name="role"><option value="operator">Operator</option><option value="viewer">Viewer</option></select></label>
          <Button type="submit" disabled={working}><Plus /> {working ? 'Creating…' : 'Create account'}</Button>
        </form>
      </Panel>
      <Panel title="Workspace accounts" action={<LockKeyhole size={19} className="muted" />}>
        <ul className="managed-list">{users.data?.map(account => <ManagedAccount key={account._id} account={account} save={async (role, disabled) => {
          setError(''); setNotice('');
          try {
            await api('/admin/users/' + account._id, json({ role, disabled }, 'PATCH'));
            users.refresh(); setNotice('Account updated.');
          } catch (error) { setError(describeError(error)); }
        }} />)}</ul>
      </Panel>
    </div>
  </>;
}

export type Theme = 'system' | 'light' | 'dark';
export const themeChoices = [{ name: 'System', value: 'system', icon: Monitor }, { name: 'Light', value: 'light', icon: Sun },
  { name: 'Dark', value: 'dark', icon: Moon }] as const;

export function Settings({ theme, setTheme, account, health, logout }:
  { theme: Theme; setTheme: (theme: Theme) => void; account: Account; health: Health | null; logout: () => void }) {
  return <div className="workspace-grid">
    <Panel title="Appearance" description="Choose a theme for this browser.">
      <div className="theme-choices" role="group" aria-label="Color theme">{themeChoices.map(({ name, value, icon: Icon }) =>
        <button type="button" key={value} onClick={() => setTheme(value)} aria-pressed={value === theme}><Icon size={22} />{name}</button>)}</div>
    </Panel>
    <Panel title="Model configuration" description="Models are configured on the host." action={<Radar size={19} className="muted" />}>
      <div className="runtime-row"><span>Chat</span><code>{health?.model ?? '—'}</code></div>
      <div className="runtime-row"><span>Embedding</span><code>{health?.embedding ?? '—'}</code></div>
      <div className="runtime-row"><span>Status</span><ModelPill health={health} /></div>
    </Panel>
    <Panel title="Signed-in account" description={account.email} action={<Button variant="outline" size="sm" onClick={logout}><LogOut /> Sign out</Button>}>
      <p className="muted">Workspace role <strong className="capitalize">{account.role}</strong></p>
    </Panel>
  </div>;
}
