import { AlertCircle, Boxes, Check, ChevronRight, FileText, Inbox, Radio, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Evidence, Health } from '../../shared/contracts';
import { Button } from './ui/button';

export function Brand() {
  return <div className="brand"><span className="brand-icon"><Boxes size={21} strokeWidth={1.9} /></span>
    <span>InfraMind <span className="brand-ai">AI</span><small>IT OPERATIONS</small></span></div>;
}

export function Panel({ title, description, action, className = '', children }:
  { title: string; description?: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`panel ${className}`}><div className="panel-heading"><div><h2>{title}</h2>
    {description && <p>{description}</p>}</div>{action}</div>{children}</section>;
}

export function Notice({ text, error = false }: { text?: string; error?: boolean }) {
  if (!text) return null;
  return <div className={`notice ${error ? 'notice-error' : ''}`} role={error ? 'alert' : 'status'}>
    {error ? <AlertCircle size={17} /> : <Check size={17} />}<span>{text}</span></div>;
}

export function Empty({ title, children, icon = <Inbox size={21} /> }:
  { title: string; children?: ReactNode; icon?: ReactNode }) {
  return <div className="empty"><span className="empty-icon">{icon}</span><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}

export function ModelPill({ health }: { health: Health | null }) {
  const active = health?.chatReady && health.embeddingReady;
  return <span className={`model-pill ${active ? 'online' : ''}`}><i />
    {health ? (active ? 'Models ready' : health.ollama ? 'Models needed' : 'Ollama offline') : 'Checking runtime'}</span>;
}

export function SourceList({ sources, onSelect }: { sources: Evidence[]; onSelect: (source: Evidence) => void }) {
  return <div className="source-list">{sources.map(source =>
    <button key={source.id} type="button" className="source-row" onClick={() => onSelect(source)}>
      <span className="source-index">{source.id}</span><span><strong>{source.title}</strong>
      <small>{source.kind === 'document' ? `Runbook · chunk ${source.part}` : 'Resolved incident'}</small></span><ChevronRight size={15} />
    </button>,
  )}</div>;
}

export function EvidencePanel({ source, sources, select }:
  { source: Evidence | null; sources: Evidence[]; select: (source: Evidence | null) => void }) {
  return <Panel title="Evidence" className="evidence-panel"
    action={source ? <Button aria-label="Close source" variant="ghost" size="icon" onClick={() => select(null)}><X /></Button> : <FileText className="muted" size={18} />}>
    {source ? <div className="evidence-text" tabIndex={-1} ref={element => { element?.focus({ preventScroll: true }); }}>
      <span className="kicker">{source.kind === 'document' ? `Source ${source.id} · Chunk ${source.part}` : `Source ${source.id} · Historical incident`}</span>
      <h3>{source.title}</h3><blockquote>{source.text}</blockquote><dl className="score-list">
        <div><dt>Rank score</dt><dd>{source.score.toFixed(3)}</dd></div>
        <div><dt>Semantic</dt><dd>{source.semantic?.toFixed(3) ?? '—'}</dd></div>
        <div><dt>Keyword</dt><dd>{source.keyword.toFixed(3)}</dd></div>
      </dl></div> : sources.length ? <SourceList sources={sources} onSelect={select} />
      : <Empty title="No sources to inspect" icon={<Radio size={20} />}>Retrieved passages appear here after a search.</Empty>}
  </Panel>;
}

export const prettyDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(new Date(value));

export const describeError = (error: unknown) => error instanceof Error ? error.message : 'The request could not finish.';
