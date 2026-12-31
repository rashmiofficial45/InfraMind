import { chunkRunbook, defaultRelevance, rank, squaredNorm, validVector, type Passage } from './rag.js';

export type IndexedBlock = { text: string; section?: string; page?: number };

// Section names are retrieval metadata only. They never become quoted source text.
export function structurePages(pages: { text: string; page?: number }[], path: string[] = []) {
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
  const queryNorm = vector.length > 0 && validVector(vector) ? squaredNorm(vector) : undefined;
  let tokenCache: WeakMap<object, string[]> | undefined;
  const retryOpts = () => ({ queryNorm, tokenCache: (tokenCache ??= new WeakMap()) });
  const indexed = passages.map((p) => ({
    ...p,
    title: p.title + (p.section ? ' ' + p.section : ''),
    originalTitle: p.title,
  }));
  let rows = rank(query, vector, indexed, indexed.length, 'hybrid', defaultRelevance, { queryNorm });
  if (!rows.length) {
    // One bounded lexical retry. Preserve numeric and quoted conditions and
    // never relax the downstream claim checks.
    // Try role nouns for "Who <verb>s X?" only when the document actually
    // contains that noun. Keep the original subject and downstream checks.
    const compact = query
      .replace(/^who ([a-z]{4,}e)s (?!it\b|them\b)/i, (original,verb) =>
        indexed.some(p=>new RegExp('\\b'+verb+'r\\b','i').test(p.text)) ? verb+'r ' : original)
      .replace(/\b(please|tell|me|according|uploaded|documents|file|files|provide|find|explain)\b/gi, ' ')
      .trim();
    if (compact && compact !== query.trim()) rows = rank(compact, vector, indexed, indexed.length, 'hybrid', defaultRelevance, retryOpts());
  }
  // One lexical hop through an explicit long form (ACRONYM). Require
  // matching initials, one unambiguous expansion and the requested attribute.
  const bridge = resolveAlias(query, rows.slice(0, 4));
  if (bridge) {
    const linked = rank(bridge.query, [], indexed, 2, 'keyword', defaultRelevance, retryOpts()).filter((p) => bridge.match(p.text));
    if (linked.length) {
      const unique = new Set(rows.map((p) => p.recordId + '|' + p.part));
      for (const p of linked) if (!unique.has(p.recordId + '|' + p.part)) rows.push(p);
    }
  }
  const phrase = /"([^"\n]{3,120})"/.exec(query)?.[1].toLowerCase();
  if (phrase) {
    const literal = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').includes(phrase.replace(/\s+/g, ' '));
    const matches = rows.filter((p) => literal(p.text));
    if (!matches.length) rows = rank(phrase, vector, indexed, indexed.length, 'hybrid', defaultRelevance, retryOpts()).filter((p) => literal(p.text));
    else rows = matches;
  }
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
    (bridge?.match(p.text) ? 0.35 : 0) +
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
  // Prefer explicit list definitions to incidental mentions of a term.
  // Only re-order already eligible passages, including adjacent list pages.
  const lookup = /\b(?:which|what|different from|difference between)\b/i.test(query);
  const acronym = /\b([A-Z][A-Z0-9]{1,9})\s+stand for\b/.exec(query)?.[1];
  const labelScore = (p: typeof anchor) => {
    if (!p.page) return 0;
    // A standalone banner should not displace either subject of a comparison.
    if ((lookup || /^compare\b/i.test(query)) && /^[A-Z][A-Z /|–-]{12,}$/.test(p.text.trim())) return -.6;
    if (!lookup) return 0;
    if (acronym && p.text.includes('(' + acronym + ')')) return .6;
    // A running page header can be a near-perfect lexical match.
    if (/^(?:\d+ )?[A-Z][A-Z\d :()–-]{8,} \d+$/.test(p.text.trim())) return -.6;
    const labels = [...p.text.matchAll(/^- ([\p{L} -]{2,40}): /gmu)];
    if (labels.some((m) => query.toLowerCase().includes(m[1].toLowerCase()))) return 0.25;
    return labels.length &&
      anchor?.recordId === p.recordId &&
      anchor.section &&
      p.section === anchor.section &&
      Math.abs(p.part - anchor.part) === 1 &&
      /^which\b/i.test(query)
      ? 0.18
      : 0;
  };
  const sorted = rows
    .map((row) => ({ row, score: weight(row) + neighbor(row) + labelScore(row) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.row);
  const chosen: typeof rows = [];
  const seen = new Set<string>();
  const compare = /\b(compare|contrast|conflict|contradict|both|versions|documents|files)\b/i.test(query);
  // For a pair of distinct dated events, prefer a passage bearing each
  // complete date over an unrelated table that happens to share a year.
  const dates = [...query.matchAll(/\b(January|February|March|April|May|June|July|August|September|October|November|December) ((?:19|20)\d\d)\b/gi)];
  if (dates.length === 2 && /\brespectively\b/i.test(query) && k >= 2) {
    const targets = dates.map(([,month,year],i)=>{
      const date = new RegExp('\\b'+month+'(?: \\d{1,2},?)? '+year+'\\b','i');
      const part = query.replace(dates[1-i][0],'').replace(/\brespectively\b/i,'');
      const matches = rank(part,vector,indexed.filter(p=>date.test(p.text)),indexed.length, 'hybrid', defaultRelevance, retryOpts());
      // Prefer a dated header with the event itself over a stray date.
      const subjects = (part.toLowerCase().match(/[a-z]{4,}/g) ?? [])
        .filter(w=>w!==month.toLowerCase() && !/^(what|when|which|from|were|that|with|compare)$/.test(w))
        .map(w=>w.replace(/(?:es|ed|ing|s)$/,'')).filter(w=>w.length>=3);
      const headers = matches.filter(p=>date.test(p.text.split('\n',1)[0]));
      const event = headers.find(p=>subjects.some(w=>p.text.toLowerCase().includes(w)));
      return event ?? headers[0] ?? matches[0];
    });
    if (targets.every(Boolean) && targets[0].recordId !== targets[1].recordId) {
      for (const p of targets) {
        chosen.push(p);
        seen.add(p.recordId+'|'+p.text);
      }
    }
  }
  const paired = new Set(chosen.map(p=>p.recordId));
  const representatives = new Set(paired);
  if (compare && !paired.size)
    for (const p of sorted) {
      if (representatives.size >= Math.min(k, 3)) break;
      if (!representatives.has(p.recordId)) {
        chosen.push(p);
        representatives.add(p.recordId);
        seen.add(p.recordId + '|' + p.text);
      }
    }
  for (const p of sorted) {
    if (paired.size && !paired.has(p.recordId)) continue;
    if (chosen.length === k) break;
    const id = p.recordId + '|' + p.text;
    if (!seen.has(id)) {
      seen.add(id);
      chosen.push(p);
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
  const date = new RegExp(
    String.raw`\b(?:(?:${month}\s+${day}|${day}\s+${month}),?\s+\d{4}|\d{4}-\d{2}-\d{2})\b`,
    'i',
  );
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

export function resolveAlias(query: string, anchors: { text: string }[]) {
  const acronym = query.match(/\b[A-Z]{2,6}\b/g);
  if (acronym?.length !== 1 || query.includes('"')) return;
  const key = acronym[0];
  const expansions = new Set<string>();
  for (const { text } of anchors) {
    for (const hit of text.matchAll(/((?:[A-Za-z]+[ \t]+){2,6})\(([A-Z]{2,6})\)/g)) {
      if (hit[2] !== key) continue;
      const tokens = hit[1].trim().split(/\s+/).slice(-key.length);
      if (
        tokens
          .map((t) => t[0])
          .join('')
          .toUpperCase() === key
      )
        expansions.add(tokens.join(' ').toLowerCase());
    }
  }
  if (expansions.size !== 1) return;
  const [name] = expansions;
  const attrs = query
    .replace(key, '')
    .toLowerCase()
    .match(/[a-z]{4,}/g)
    ?.filter((t) => !/^(what|which|when|does|from|where|this|that|about|with|give|tell)$/.test(t));
  if (!attrs?.length) return;
  return {
    query: query.replace(key, name),
    match: (text: string) =>
      text.toLowerCase().includes(name) && attrs.some((a) => text.toLowerCase().includes(a)),
  };
}
