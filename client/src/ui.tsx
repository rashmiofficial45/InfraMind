import { useLayoutEffect, useRef } from 'react';
import { AlertCircle, Boxes, Check, ChevronRight, FileText, Inbox, Radio, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Citation, Evidence, Health } from '../../shared/contracts';
import { RichText } from './rich-text';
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
      <small>{source.kind === 'document' ? `Runbook${source.page ? ` · page ${source.page}` : ''} · chunk ${source.part}`
        : 'Resolved incident'}</small></span><ChevronRight size={15} />
    </button>,
  )}</div>;
}

export type SelectedEvidence = Evidence & { citation?: Citation };

export function EvidencePanel({ source, sources, select }:
  { source: SelectedEvidence | null; sources: Evidence[]; select: (source: Evidence | null) => void }) {
  const detail = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  useLayoutEffect(() => {
    if (source) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body && focused !== detail.current) opener.current = focused;
      detail.current?.focus({ preventScroll: true });
    } else if (closing.current) {
      const target = opener.current?.isConnected ? opener.current : detail.current;
      target?.focus();
      closing.current = false;
      opener.current = null;
    }
  }, [source]);

  const ranges = source?.citation?.ranges.filter(({ start, end }) =>
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end && end <= source.text.length) ?? [];
  return <Panel title="Evidence" className="evidence-panel"
    action={source ? <Button aria-label="Close source" variant="ghost" size="icon" onClick={() => { closing.current = true; select(null); }}><X /></Button> : <FileText className="muted" size={18} />}>
    {source ? <div className="evidence-text" tabIndex={-1} ref={detail} data-passage-id={source.passageId}>
      <span className="kicker">{source.kind === 'document'
        ? `Source ${source.id}${source.page ? ` · Page ${source.page}` : ''} · Chunk ${source.part}`
        : `Source ${source.id} · Historical incident`}</span>
      <h3>{source.title}</h3>
      {ranges.length ? <>
        {ranges.map(({ start, end }) => <blockquote key={start}><RichText text={source.text.slice(start, end)} variant="evidence" /></blockquote>)}
        <details><summary>Full retrieved passage</summary><blockquote><RichText text={source.text} variant="evidence" /></blockquote></details>
      </> : <blockquote><RichText text={source.text} variant="evidence" /></blockquote>}
      <dl className="score-list">
        <div><dt>Rank score</dt><dd>{source.score.toFixed(3)}</dd></div>
        <div><dt>Semantic</dt><dd>{source.semantic?.toFixed(3) ?? '—'}</dd></div>
        <div><dt>Keyword</dt><dd>{source.keyword.toFixed(3)}</dd></div>
      </dl></div> : <div ref={detail} tabIndex={-1}>{sources.length ? <SourceList sources={sources} onSelect={select} />
      : <Empty title="No sources to inspect" icon={<Radio size={20} />}>Retrieved passages appear here after a search.</Empty>}</div>}
  </Panel>;
}

export const prettyDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(new Date(value));

export const describeError = (error: unknown) => error instanceof Error ? error.message : 'The request could not finish.';
