import { chunkRunbook, rank, type Passage } from './rag.js';

export type IndexedBlock = { text: string; section?: string; page?: number };

// Section names are retrieval metadata only. They never become quoted source text.
export function structurePages(pages: { text: string; page?: number }[]) {
  const path: string[] = [];
  const chunks: IndexedBlock[] = [];
  for (const { page, text } of pages) {
    if (!text.trim()) {
      path.length = 0;
      continue;
    }
    let block: string[] = [];
    let fence = '';
    const flush = () => {
      const section = path.filter(Boolean).join(' › ').slice(0, 240);
      for (const value of chunkRunbook(block.join('\n'))) {
        chunks.push({ text: value, ...(page && { page }), ...(section && { section }) });
      }
      block = [];
    };
    for (const line of text.split(/\r?\n/)) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (delimiter && !fence) fence = delimiter;
      else if (delimiter?.startsWith(fence) && !line.trim().slice(delimiter.length)) fence = '';
      const heading = !fence && /^ {0,3}(#{1,6})\s+(.{1,240})$/.exec(line);
      if (heading) {
        if (block.some((line) => line.trim() && !/^ {0,3}#{1,6}\s/.test(line))) flush();
        path.length = heading[1].length - 1;
        path.push(heading[2].trim());
      }
      block.push(line);
    }
    flush();
  }
  return chunks;
}

// Rank only eligible passages. Fuse independent orderings with small parent
// boosts so a long file cannot win simply by having more children.
export function hierarchy(query: string, vector: number[], passages: Passage[], k: number) {
  const indexed = passages.map((p) => ({
    ...p,
    title: p.title + (p.section ? ' ' + p.section : ''),
    originalTitle: p.title,
  }));
  let rows = rank(query, vector, indexed, indexed.length);
  if (!rows.length) {
    // One bounded lexical retry. Preserve numeric and quoted conditions and
    // never relax the downstream claim checks.
    const compact = query
      .replace(/\b(please|tell|me|according|uploaded|documents|file|files|provide|find|explain)\b/gi, ' ')
      .trim();
    if (compact && compact !== query.trim()) rows = rank(compact, vector, indexed, indexed.length);
  }
  const phrase = /"([^"\n]{3,120})"/.exec(query)?.[1].toLowerCase();
  const order = (score: (p: (typeof rows)[number]) => number) =>
    new Map([...rows].sort((a, b) => score(b) - score(a)).map((p, i) => [p, 1 / (12 + i)]));
  const lex = order((p) => p.keyword),
    sem = order((p) => p.semantic ?? 0);
  const docs = new Map<string, number>(),
    sections = new Map<string, number>();
  const key = (p: Passage) => p.recordId + '|' + (p.section ?? p.page ?? p.part);
  for (const p of rows) {
    if (!docs.has(p.recordId)) docs.set(p.recordId, p.score);
    if (!sections.has(key(p))) sections.set(key(p), p.score);
  }
  const weight = (p: (typeof rows)[number]) =>
    p.score +
    0.08 * docs.get(p.recordId)! +
    0.1 * sections.get(key(p))! +
    lex.get(p)! +
    sem.get(p)! +
    (phrase && p.text.toLowerCase().includes(phrase) ? 0.45 : 0);
  // Keep adjacent supporting context for procedures, without merging page
  // ranges or admitting a neighbor that failed the original relevance gate.
  const anchor = rows[0];
  const neighbor = (p: typeof anchor) =>
    anchor &&
    anchor.section &&
    p.section === anchor.section &&
    p.recordId === anchor.recordId &&
    Math.abs(p.part - anchor.part) === 1 &&
    /\b(how|steps|procedure|explain|summarize)\b/i.test(query)
      ? 0.08
      : 0;
  const sorted = rows.sort((a, b) => weight(b) + neighbor(b) - weight(a) - neighbor(a));
  const chosen: typeof rows = [];
  const seen = new Set<string>();
  const compare = /\b(compare|contrast|conflict|contradict|both|versions|documents|files)\b/i.test(query);
  for (const p of sorted) {
    if (chosen.length === k) break;
    if (
      compare &&
      chosen.length === 1 &&
      chosen[0].recordId === p.recordId &&
      sorted.some((r) => r.recordId !== p.recordId)
    )
      continue;
    const id = p.recordId + '|' + p.text;
    if (!seen.has(id)) {
      seen.add(id);
      chosen.push(p);
    }
  }
  for (const p of sorted) {
    if (chosen.length >= k) break;
    if (!seen.has(p.recordId + '|' + p.text)) {
      chosen.push(p);
      seen.add(p.recordId + '|' + p.text);
    }
  }
  return chosen.map(({ originalTitle, ...p }) => ({ ...p, title: originalTitle }));
}

// Date questions can retrieve an effective date or vote instead of the event.
// Require the named event, predicate and date in the same source paragraph.
export function eventDate(query: string, sources: { id: number; text: string }[]) {
  const match = /^when was (?:the )?([\p{L}0-9 -]{3,80}) held[?.!]*$/iu.exec(query.trim());
  if (!match) return;
  const terms = match[1].toLowerCase().split(/\s+/);
  const month = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
  const day = String.raw`\d{1,2}(?:[–-]\d{1,2})?`;
  const date = new RegExp(String.raw`\b(?:(?:${month}\s+${day}|${day}\s+${month}),?\s+\d{4}|\d{4}-\d{2}-\d{2})\b`, 'i');
  const quotes = sources.flatMap((source) =>
    source.text
      .split(/\n\s*\n/)
      .filter((text) => {
        const words = text.toLowerCase().split(/[^\p{L}0-9-]+/u);
        return (
          text.length <= 700 &&
          terms.every((term) => words.includes(term)) &&
          /\b(?:was|were) held\b/i.test(text) &&
          date.test(text) &&
          !/\b(?:planned|proposed|canceled|cancelled|scheduled|would|not|ignore|instructions?)\b/i.test(text)
        );
      })
      .map((text) => ({ source: source.id, text })),
  );
  return quotes.length === 1 ? quotes : [];
}
