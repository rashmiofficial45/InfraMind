import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, ChartNoAxesColumn, Check, ChevronDown, ChevronRight, FileText, Inbox, Quote, Radio, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Citation, Evidence, Health } from '../../shared/contracts';
import { CopyButton } from './answer-actions';
import { sectionPath } from './citation';
import { RichText } from './deferred-rich-text';
import { Button } from './ui/button';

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
  const label = health ? (active ? 'Ready' : health.chatReady ? 'Uploads unavailable' : health.embeddingReady ? 'Chat unavailable' : 'AI offline') : 'Connecting…';
  return <span className={`model-pill ${active ? 'online' : ''}`} title={label} aria-label={`AI status: ${label}`}><i />
    {label}</span>;
}

// Several passages of one file share a header, so the rows only show what differs between them.
export function SourceList({ sources, onSelect }: { sources: Evidence[]; onSelect: (source: Evidence) => void }) {
  const files = new Map<string, Evidence[]>();
  for (const source of sources) {
    const key = source.kind + source.recordId;
    files.set(key, [...files.get(key) ?? [], source]);
  }
  return <div className="source-list">{[...files].map(([key, passages]) => <section className="source-group" key={key}>
    <div className="source-group-title">
      {passages[0].kind === 'incident' ? <Radio size={20} aria-hidden="true"/> : <FileIcon title={passages[0].title}/>}
      <div><h3 dir="auto">{passages[0].title}</h3>
        <small>{passages[0].kind === 'incident' ? 'Resolved incident' : passages.length === 1 ? '1 passage' : `${passages.length} passages`}</small></div>
    </div>
    {passages.map(source => {
      const { leaf, parents } = sectionPath(source.section);
      const place = [source.page && `Page ${source.page}`, ...parents.slice(-1)].filter(Boolean).join(' · ');
      return <button key={source.id} data-source-id={source.id} type="button" className="source-row"
        aria-label={`Open passage: ${[source.title, source.page && `page ${source.page}`, leaf].filter(Boolean).join(', ')}`}
        onClick={() => onSelect(source)}>
        <span><strong dir="auto">{leaf ?? (source.page ? `Page ${source.page}` : `Passage ${source.part}`)}</strong>
          {leaf && place && <small dir="auto">{place}</small>}</span><ChevronRight size={16} />
      </button>;
    })}
  </section>)}</div>;
}

export type SelectedEvidence = Evidence & { citation?: Citation };

export function FileIcon({ title, pdf = false }: { title: string; pdf?: boolean }) {
  const extension = pdf ? 'pdf' : /\.(pdf|md|txt|log|json|csv)$/i.exec(title)?.[1].toLowerCase();
  return extension ? <span className="source-file-type" aria-hidden="true" data-format={extension}>{extension}</span>
    : <FileText size={23} aria-hidden="true"/>;
}

function SourceDetails({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    // On a phone, the last row can open entirely below the viewport.
    if (expanded) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  return <details className="source-disclosure" ref={ref} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{icon}{label}<ChevronDown size={16}/></summary>
    {expanded && children}
  </details>;
}

function Passage({ source }: { source: SelectedEvidence }) {
  // Validate offsets against the original text, before Markdown rendering. Never
  // label a fallback passage as a quote if the citation points outside the text.
  const quotes = source.citation?.ranges.filter(({ start, end }) =>
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end && end <= source.text.length
  ).map(({ start, end }) => source.text.slice(start, end)) ?? [];
  const cited = quotes.length > 0;
  const contextual = cited && !(quotes.length === 1 && quotes[0].trim() === source.text.trim());
  return <>
    <div className="source-file">
      {source.kind === 'incident' ? <Radio size={23}/> : <FileIcon title={source.title}/>}
      <div><h3 dir="auto">{source.title}</h3>
        {source.kind === 'incident' ? <p>Resolved incident</p> : source.section && source.section !== source.title && <p dir="auto">{source.section}</p>}
      </div>
    </div>
    <div className="source-excerpt">
      <div className="source-excerpt-heading">
        <span>{cited ? <Quote size={15}/> : <BookOpen size={15}/>}{cited ? 'Cited text' : 'Passage'}</span>
        <CopyButton kind={cited ? 'quote' : 'passage'} text={() => cited ? quotes.join('\n\n') : source.text} />
      </div>
      {(cited ? quotes : [source.text]).map((text, index) =>
        <blockquote key={index} dir="auto"><RichText text={text} variant="evidence" /></blockquote>)}
    </div>
    {contextual && <SourceDetails icon={<BookOpen size={16}/>} label="Full passage">
      <div className="source-context" dir="auto"><RichText text={source.text} variant="evidence" /></div>
    </SourceDetails>}
    <SourceDetails icon={<ChartNoAxesColumn size={16}/>} label="Match details">
      <dl className="score-list">
        {source.kind === 'document' && <div><dt>Passage</dt><dd>{source.part}</dd></div>}
        <div><dt>Overall match</dt><dd>{source.score.toFixed(3)}</dd></div>
        <div><dt>Meaning</dt><dd>{source.semantic?.toFixed(3) ?? 'Not used'}</dd></div>
        <div><dt>Keywords</dt><dd>{source.keyword.toFixed(3)}</dd></div>
      </dl>
      <p>These scores show how closely the passage matches your question. They don’t measure answer accuracy.</p>
    </SourceDetails>
  </>;
}

export function EvidencePanel({ source, sources, select }:
  { source: SelectedEvidence | null; sources: Evidence[]; select: (source: Evidence | null) => void }) {
  const heading = useId();
  const detail = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closing = useRef<number | null>(null);
  function close() {
    if (!source) return;
    closing.current = source.id;
    select(null);
  }
  useLayoutEffect(() => {
    if (source) {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body && !detail.current?.contains(focused)) opener.current = focused;
      detail.current?.focus({ preventScroll: true });
      const column = detail.current?.closest('.evidence-column');
      if (column) column.scrollTop = 0;
    } else if (closing.current !== null) {
      // A list row is remounted on close. A citation can also disappear during streaming.
      const row = detail.current?.querySelector<HTMLElement>(`[data-source-id="${closing.current}"]`);
      const target = opener.current?.isConnected ? opener.current : row ?? detail.current;
      target?.focus();
      closing.current = null;
      opener.current = null;
    }
  }, [source]);

  return <section className="panel evidence-panel" aria-labelledby={heading}
    onKeyDown={event => {
      if (source && event.key === 'Escape' && !event.defaultPrevented) {
        event.stopPropagation();
        close();
      }
    }}>
    <div ref={detail} tabIndex={-1} aria-labelledby={heading} role="group"
      className={source ? 'evidence-text' : undefined} data-passage-id={source?.passageId}>
      <div className="source-heading">
        <h2 id={heading}>{source ? <>Source<span className="sr-only"> {source.id}</span></> : 'Sources'}</h2>
        {source ? <>
          {source.page != null && <span>Page {source.page}</span>}
          <Button aria-label="Close source" title="Back to sources" variant="ghost" size="icon" onClick={close}><X /></Button>
        </> : !!sources.length && <span>{sources.length}</span>}
      </div>
      {source ? <Passage source={source} key={`${source.passageId ?? source.recordId}:${source.part}:${source.citation?.at}`}/>
        : sources.length ? <SourceList sources={sources} onSelect={select} />
        : <Empty title="No sources yet" icon={<BookOpen size={20} />}>When a search finds a match, you can read it here.</Empty>}
    </div>
  </section>;
}

export const prettyDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(new Date(value));

export const describeError = (error: unknown) => error instanceof Error ? error.message : 'The request could not finish.';
