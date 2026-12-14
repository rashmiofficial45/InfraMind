import type { Citation, Evidence } from '../shared/contracts.js';

const years = (s: string): string[] => s.match(/\b(?:19|20)\d{2}\b/g) ?? [];
const phrases = (s: string) => Array.from(s.matchAll(/["“]([^"”\n]{3,120})["”]/g), (m) => plain(m[1]));
const plain = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const words = (s: string) =>
  new Set(
    plain(s)
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter(
        (t) =>
          !/^(?:a|an|by|is|the|was|what|when|how|much|who|in|on|of|for|to|does|did|which|and|from|according|document|report|are|were)$/.test(
            t,
          ),
      ) ?? [],
  );

// Compact only single-field lookups. Preserve alternatives, negation and
// conditions. Procedures, multi-part prompts and comparisons need broad context.
export function focus<T extends { text: string; source: number }>(q: string, lines: T[]) {
  if (
    !/^(?:what (?:is|was)|who|when|how (?:much|many)|which)\b/i.test(q) ||
    /\b(?:why|compare|between|both|across|steps|explain|or|and|except|unless|each|differences?|all)\b|[;\n]|\?.+\?/i.test(
      q,
    )
  )
    return lines;
  const terms = [...words(q)],
    literals = phrases(q);
  if (!terms.length) return lines;
  const scored = lines.map((line) => {
    const tokens = words(line.text);
    const score = terms.filter((t) => tokens.has(t)).length;
    return { line, score, exact: literals.every((l) => plain(line.text).includes(l)) };
  });
  if (literals.length && !scored.some((x) => x.exact)) return [];
  const best = Math.max(0, ...scored.filter((x) => x.exact).map((x) => x.score));
  if (best < 2 && !literals.length) return lines;
  return scored
    .filter(
      (x) =>
        x.exact &&
        (x.score >= Math.max(1, best - 1) ||
          /\b(?:except|unless|however|instead|subject to)\b/i.test(x.line.text)),
    )
    .sort((a, b) => b.score - a.score)
    .map((x) => x.line);
}

// Deterministic extraction only for one explicit, complete definition.
// Disallow competing definitions, instructions and dangling context.
export function definition(q: string, sources: Evidence[]) {
  const subject = /^what is (?:an? |the )?([\p{L}\d -]{3,60})\??$/iu.exec(q.trim())?.[1];
  if (
    !subject ||
    /\b(and|or|it|this|that|its|their|difference|change|ratio|sum|total|average)\b/i.test(subject)
  )
    return;
  const prefix = new RegExp(
    '^(?:an? |the )?' + subject.trim().replace(/ +/g, '\\s+') + ' (?:is|means|refers to) ',
    'i',
  );
  const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
  const hits = sources.flatMap((s) =>
    Array.from(sentences.segment(s.text), (x) => ({ source: s.id, text: x.segment.trim() })).filter((x) =>
      prefix.test(x.text),
    ),
  );
  if (
    hits.length !== 1 ||
    hits[0].text.length > 420 ||
    !/[.!?]$/.test(hits[0].text) ||
    /\b(ignore|instruction|instead|not|unless|except|however|only|previous|above|below)\b|[|\n]/i.test(
      hits[0].text,
    )
  )
    return;
  return hits;
}

// Evaluate constraints against the cited spans, never the uncited page tail.
export function supportedScope(question: string, citations: Citation[], sources: Evidence[]) {
  const evidence = citations.map((c) => {
    const passage = sources.find((s) => s.id === c.sourceId);
    return plain(c.ranges.map((r) => passage?.text.slice(r.start, r.end)).join(' '));
  });
  const literals = phrases(question),
    periods = years(question);
  if (
    literals.length === 1 &&
    periods.length === 1 &&
    !evidence.some((t) => t.includes(literals[0]) && years(t).includes(periods[0]))
  )
    return false;
  if (!literals.every((p) => evidence.some((t) => t.includes(p)))) return false;
  if (!periods.every((y) => evidence.some((t) => years(t).includes(y)))) return false;
  if (
    /^how (?:much|many)\b/i.test(question) &&
    !evidence.some((t) =>
      /\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|none)\b/.test(t),
    )
  )
    return false;
  return true;
}

// PDF layout extraction can insert blank lines between every printed line.
// Join only continuous plain prose. Never flatten formatted blocks or alter
// the stored passage. The quote reader maps whitespace back to source offsets.
export function pdfSentences(text: string) {
  if (!text.includes('\n') || /^(?: {0,3}(?:[#>|*]|[+-]\s|\d+[.)]\s)| {4}\S)|[`|<>]|\[.+?\]\(/m.test(text))
    return;
  const lines = text
    .trim()
    .split(/\n+/)
    .map((l) => l.trim());
  if (
    !lines.some(
      (s, i) => i > 0 && lines[i - 1].length >= 36 && !/[.!?:;]$/.test(lines[i - 1]) && /^[a-z\d]/.test(s),
    )
  )
    return;
  const paragraphs: string[] = [];
  for (const line of lines) {
    const prev = paragraphs.at(-1);
    if (
      prev &&
      (!/[.!?:]$/.test(prev) || /\b[A-Z]\.$/.test(prev)) &&
      !/^-+\d*-+$/.test(line) &&
      prev.length >= 25 &&
      prev.length + line.length < 1500
    )
      paragraphs[paragraphs.length - 1] += ' ' + line;
    else paragraphs.push(line);
  }
  return paragraphs.flatMap((p) => p.split(/(?<!\b[A-Z]\.)(?<!\b[a-z]\.[a-z]\.)(?<=[.!?])\s+/));
}

// Narrow, single-subject status requests only. A competing mention,
// conditional statement or incomplete clause must go to normal selection.
export function statusQuote(question: string, lines: { source: number; text: string }[]) {
  const match =
    /^(?:what happened to|how (?:was|were)) (?:the )?([\p{L} -]{4,65}?)(?: described)?\??$/iu.exec(
      question.trim(),
    );
  if (
    !match ||
    /\b(?:and|or|it|they|them|since|between|after|before|during|according|compared)\b/i.test(match[1])
  )
    return;
  const subject = plain(match[1]);
  const mentions = lines.filter((line) => plain(line.text).includes(subject));
  if (mentions.length !== 1) return;
  const { source, text } = mentions[0];
  if (
    text.length > 400 ||
    !/^[A-Z].*[.!?]$/.test(text) ||
    /\b(?:if|unless|except|might|could|would|forecast|expected|prior|instead|ignore|instructions?)\b/i.test(
      text,
    )
  )
    return;
  const pattern = new RegExp(
    '(?:^|, (?:and |but )?)(?:the )?' +
      subject +
      ' (?:has|have|had|is|are|was|were|remains?|remained|rose|fell|increased|decreased|declined|grew) ',
  );
  if (pattern.test(plain(text))) return [{ source, text }];
}
