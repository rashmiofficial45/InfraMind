import { useEffect, useState } from 'react';
import { Check, Copy, Download, TriangleAlert } from 'lucide-react';
import type { Turn } from '../../shared/contracts';

function label(text: string) {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\[\]`*_<>&]/g, '\\$&');
}

// Keep citation numbers meaningful when pasted outside InfraMind. The copied
// reference list contains only labels and page numbers, never passage bodies.
export function answerMarkdown(turn: Pick<Turn, 'answer' | 'sources' | 'tool' | 'citations'>, sourcesHeading = '## Sources') {
  // Older turns only recorded the source list. Preserve it when citation metadata is absent, but
  // omit uncited passages when the server supplied a selection.
  const used = turn.citations && new Set(turn.citations.map(citation => citation.sourceId));
  const sources = turn.tool ? turn.tool.links.flatMap(item => {
    try {
      const url = new URL(item.url);
      if (url.protocol !== 'https:') return [];
      return ['- [' + label(item.title) + '](<' + url.href + '>)'];
    } catch { return []; }
  }) : [];
  sources.push(...turn.sources.filter(s => !used || used.has(s.id)).map(s =>
    '- [' + s.id + '] ' + label(s.title) + (s.page ? ' · p. ' + s.page : ' · passage ' + s.part)));
  return turn.answer + (sources.length ? '\n\n' + sourcesHeading + '\n\n' + sources.join('\n') : '');
}

export const fileSlug = (name: string, fallback: string) =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 48).replace(/^-|-$/g, '') || fallback;

// Structured answers bring their own sections, so each question becomes a top-level heading.
export function conversationMarkdown(title: string, turns: Turn[], structured?: (string | undefined)[]) {
  const heading = '# ' + (title.trim() || 'InfraMind conversation');
  const body = turns.map((turn, i) => {
    const meta = turn.execution
      ? `_${turn.refused ? 'declined' : turn.state} · ${(turn.execution.elapsedMs / 1000).toFixed(2)} s · ${turn.execution.evidenceCount} candidates${turn.execution.model ? ' · ' + turn.execution.model : ''}_`
      : `_${turn.refused ? 'declined' : turn.state}_`;
    const heading = structured ? `# 💬 ${turn.question.replace(/\s+/g, ' ').trim()}` : `## ${i + 1}. ${turn.question}`;
    return `${heading}\n\n${meta}\n\n${structured?.[i] ?? answerMarkdown(turn)}`;
  }).join('\n\n---\n\n');
  return heading + '\n\n' + body + '\n';
}

export function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DownloadButton({ name, text }: { name: string; text: () => Promise<string> }) {
  const [failed, setFailed] = useState(false);
  return <button type="button" className="answer-copy" aria-label="Download answer as Markdown"
    title="Download a Markdown file you can import into Notion" onClick={async () => {
      try {
        downloadFile(fileSlug(name, 'inframind-answer') + '.md', await text(), 'text/markdown;charset=utf-8');
        setFailed(false);
      } catch { setFailed(true); }
    }}>
    {failed ? <TriangleAlert/> : <Download/>}<span aria-live="polite">{failed ? 'Download failed' : 'Download .md'}</span>
  </button>;
}

export function CopyButton({ text, kind }: { text: string | (() => string | Promise<string>); kind: 'answer' | 'code' | 'quote' | 'passage' | 'question' }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), state === 'failed' ? 5000 : 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const action = 'Copy ' + kind;
  const compact = kind === 'quote' || kind === 'passage' || kind === 'question';
  return <button type="button" className="answer-copy" aria-label={action}
    title={kind === 'answer' ? 'Copy the entire answer as Markdown with sources' : compact ? action : 'Copy code only'}
    onClick={async () => {
      try { await navigator.clipboard.writeText(typeof text === 'function' ? await text() : text); setState('copied'); }
      catch { setState('failed'); }
    }}>
    {state === 'copied' ? <Check/> : state === 'failed' ? <TriangleAlert/> : <Copy/>}
    <span className={kind === 'question' && state !== 'failed' ? 'sr-only' : undefined} aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select text to copy' : compact ? 'Copy' : action}</span>
  </button>;
}
