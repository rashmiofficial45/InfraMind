import React, { useEffect, useState } from 'react';
import { Check, Copy, TriangleAlert } from 'lucide-react';
import type { Turn } from '../../shared/contracts';

function label(text: string) {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\[\]`*_<>&]/g, '\\$&');
}

// Keep citation numbers meaningful when pasted outside InfraMind. The copied
// reference list contains only labels and page numbers, never passage bodies.
export function answerMarkdown(turn: Pick<Turn, 'answer' | 'sources' | 'tool' | 'citations'>) {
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
  return turn.answer + (sources.length ? '\n\n## Sources\n\n' + sources.join('\n') : '');
}

export function CopyButton({ text, kind }: { text: string; kind: 'answer' | 'code' }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), state === 'failed' ? 5000 : 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const action = 'Copy ' + kind;
  return <button type="button" className="answer-copy" aria-label={action}
    title={kind === 'answer' ? 'Copy the entire answer as Markdown with sources' : 'Copy code only'}
    onClick={async () => {
      try { await navigator.clipboard.writeText(text); setState('copied'); }
      catch { setState('failed'); }
    }}>
    {state === 'copied' ? <Check/> : state === 'failed' ? <TriangleAlert/> : <Copy/>}
    <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select text to copy' : action}</span>
  </button>;
}
