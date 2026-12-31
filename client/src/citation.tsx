import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Radio } from 'lucide-react';
import type { Citation as CitationRange, Evidence } from '../../shared/contracts';

export const documentName = (title: string) =>
  title.replace(/\.(?:pdf|md|txt|csv|log|json)$/i, '').replace(/[_-]+/g, ' ').trim() || title;

// Sections are stored as a breadcrumb. The last part is the one that tells two passages apart.
export function sectionPath(section: string | undefined) {
  const parts = section?.split(' › ').map(part => part.trim()).filter(Boolean) ?? [];
  return { leaf: parts.at(-1), parents: parts.slice(0, -1) };
}

function preview(source: Evidence, citation: CitationRange | undefined) {
  const range = citation?.ranges.find(({ start, end }) =>
    Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end && end <= source.text.length);
  const text = (range ? source.text.slice(range.start, range.end) : source.text)
    .replace(/^#{1,6} .*$(?=[\s\S]*\S)/gm, '').replace(/^\s*(?:```.*|\|?[\s:|-]+\|?)$/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:>|[-*+] (?:\[[ xX]\])?)\s*/gm, '').replace(/[*`|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 190 ? text.slice(0, 190).replace(/\s+\S*$/, '') + '…' : text;
}

export function CitationChip({ source, citation, repeat, select }: {
  source: Evidence;
  citation?: CitationRange;
  repeat: boolean;
  select: (source: Evidence, citation?: CitationRange) => void;
}) {
  const [box, setBox] = useState<DOMRect | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const card = useId();
  const hide = () => { window.clearTimeout(timer.current); setBox(null); };
  const show = (target: HTMLElement, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setBox(target.getBoundingClientRect()), delay);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!box) return;
    const close = () => setBox(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    // The card is fixed to the viewport, so it cannot follow its chip while the transcript moves.
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [box]);
  const Icon = source.kind === 'incident' ? Radio : FileText;
  return <><button type="button" className="citation" data-repeat={repeat}
    aria-label={`Source ${source.id}: ${source.title}${source.page ? `, page ${source.page}` : ''}`}
    aria-describedby={box ? card : undefined}
    onPointerEnter={event => { if (event.pointerType === 'mouse') show(event.currentTarget, 140); }}
    onPointerLeave={hide} onBlur={hide}
    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget, 0); }}
    onClick={() => { hide(); select(source, citation); }}>
    <Icon aria-hidden="true"/>{!repeat && <><span className="citation-name">{documentName(source.title)}</span>
      {source.page != null && <span className="citation-page">{' '}p. {source.page}</span>}</>}
  </button>{box && createPortal(<PreviewCard id={card} box={box} source={source} citation={citation}/>,
    document.querySelector('.workspace-shell') ?? document.body)}</>;
}

function PreviewCard({ id, box, source, citation }: { id: string; box: DOMRect; source: Evidence; citation?: CitationRange }) {
  const width = Math.min(320, window.innerWidth - 24);
  const left = Math.max(12, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 12));
  const above = box.top > 230;
  const { leaf } = sectionPath(source.section);
  return <span id={id} role="tooltip" className="citation-card" style={{ width, left,
    ...(above ? { bottom: window.innerHeight - box.top + 8 } : { top: box.bottom + 8 }) }}>
    <strong>{source.title}</strong>
    <small>{[source.page && `Page ${source.page}`, leaf].filter(Boolean).join(' · ') ||
      (source.kind === 'incident' ? 'Resolved incident' : `Passage ${source.part}`)}</small>
    <span className="citation-quote" dir="auto">{preview(source, citation)}</span>
  </span>;
}
