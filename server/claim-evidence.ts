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
export function focus<T extends { text: string; source: number }>(
  q: string,
  lines: T[],
  sources: Evidence[] = [],
) {
  if (
    !/^(?:what (?:is|was|does|exact)|who|when|how (?:much|many)|which)\b/i.test(q) ||
    /\b(?:why|compare|between|both|across|steps|explain|or|and|except|unless|each|differences?|all)\b|[;\n]|\?.+\?/i.test(
      q,
    )
  )
    return lines;
  // Exact field requests must be grounded in the field itself, not a
  // related sentence mentioning only the device or reporting year.
  const field =
    /^(?:what exact|which exact) ([\w -]+?) (?:did|does|is|was|do)\b/i.exec(q)?.[1] ??
    /^how much did [\p{L} -]+ spend on ([\p{L} -]+?) (?:in|during|for) (?:FY\s*|fiscal year )?\d{2,4}\b/iu.exec(
      q,
    )?.[1];
  if (field && !lines.some((l) => plain(l.text).includes(plain(field)))) return [];
  const terms = [...words(q)],
    literals = phrases(q);
  if (!terms.length) return lines;
  // Retain a matched PDF heading together with its definition even when
  // retrieval returned the next part first. Do not join offsets or pages.
  const context = new Set<T>();
  for (const [i, line] of lines.entries()) {
    const label = plain(line.text).replace(/\.$/, '');
    if (label.split(' ').length < 2 || !plain(q).includes(label) || !line.text.endsWith('.')) continue;
    const src = sources.find((s) => s.id === line.source);
    const body = lines[i + 1];
    if (!src?.page || body?.source !== line.source) continue;
    context.add(line);
    context.add(body);
    if (!/[.!?]$/.test(body.text) && plain(src.text).endsWith(plain(body.text))) {
      const next = sources.find(
        (s) => s.recordId === src.recordId && s.page === src.page && s.part === src.part + 1,
      );
      const tail =
        next &&
        lines.find(
          (l) => l.source === next.id && /^[a-z]/.test(l.text) && plain(next.text).startsWith(plain(l.text)),
        );
      if (tail) context.add(tail);
    }
  }
  const scored = lines.map((line) => {
    const tokens = words(line.text);
    const score = terms.filter((t) => tokens.has(t) || (t.length>=4 && tokens.has(t+'s'))).length;
    return { line, score, exact: literals.every((l) => plain(line.text).includes(l)) };
  });
  // An FAQ heading often repeats the request verbatim. Keep the adjacent
  // answer even if it uses a different verb form or a pronoun.
  if (!literals.length && sources.every(s=>s.page)) {
    for (const [i,x] of scored.entries()) {
      if (x.score < 2 || !x.line.text.endsWith('?')) continue;
      for (const neighbor of [lines[i-1],lines[i+1]]) {
        if (neighbor?.source===x.line.source && !neighbor.text.endsWith('?')) context.add(neighbor);
      }
    }
  }
  if (literals.length && !scored.some((x) => x.exact)) return [];
  const best = Math.max(0, ...scored.filter((x) => x.exact).map((x) => x.score));
  if (best < 2 && !literals.length) return lines;
  // A numeric count in a list introduction is not the list itself.
  if (lines.some((l) => /:\s*$/.test(l.text)) && lines.some((l) => /^[-*] /.test(l.text))) return lines;
  const ranked = scored
    .filter(
      (x) =>
        x.exact &&
        (x.score >= Math.max(1, best - 1) ||
          /\b(?:except|unless|however|instead|subject to)\b/i.test(x.line.text)),
    )
    .sort((a, b) => b.score - a.score)
    .map((x) => x.line);
  return [...new Set([...context, ...ranked])];
}

// Reduce dated comparisons only when every requested period is still
// represented with its subject. Preserve qualifiers and competing values.
export function datedFocus<T extends { text: string; source: number }>(q: string, lines: T[]) {
  const periods = [...new Set(years(q))];
  if (
    periods.length !== 2 ||
    !/\b(compare|differ|between|versus)\b/i.test(q) ||
    /[|]|\b(?:why|explain|summarize|except|unless|all)\b/i.test(q)
  )
    return lines;
  const subject = [
    ...words(
      q.replace(
        /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|compare|differ|between|versus|\d+)\b/gi,
        '',
      ),
    ),
  ];
  if (subject.length < 2) return lines;
  const kept = new Set<T>();
  for (const [i, line] of lines.entries()) {
    const tokens = words(line.text);
    if (subject.filter((t) => tokens.has(t)).length < 2) continue;
    kept.add(line);
    const prior = lines[i - 1];
    if (prior?.source === line.source && !years(line.text).length && years(prior.text).length)
      kept.add(prior);
  }
  const subset = lines.filter(
    (l) => kept.has(l) || /\b(except|unless|however|instead|subject to|revised|corrected)\b/i.test(l.text),
  );
  return periods.every((y) => [...kept].some((l) => years(l.text).includes(y))) ? subset : lines;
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

export function singleTermDefinition(question: string) {
  const match = /^(?:what (?:is|are)|define)\s+(?:an?\s+)?([\p{L}\d][\p{L}\d_-]{1,39})[?.!]*$/iu.exec(
    question.split('\n')[0].trim(),
  );
  const term = match?.[1];
  if (
    !term ||
    /^(?:it|this|that|those|these|there|next|wrong|broken|new|status|time|date|price|cost|total|fee|limit|quota|error|issue|problem|threshold|budget|policy|rate|value|result|answer|difference|change|average|sum|ratio|size|name|owner|plan|goal|step|rule|list)$/i.test(
      term,
    )
  )
    return;
  return term;
}

export function definesTerm(term: string, text: string, title?: string) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = `(?:^|[^\\p{L}\\p{N}])${escaped}(?=[^\\p{L}\\p{N}]|$)`;
  if (title && new RegExp(word, 'iu').test(title)) return true;
  // Require a definitional link around the term itself so a passing mention inside an unrelated
  // troubleshooting checklist (e.g. "host, port, DNS and timeouts") cannot satisfy "what is DNS?".
  return new RegExp(
    `${word}(?:\\s*\\([^)]{1,60}\\))?\\s*(?::|—|–|-\\s|\\(|\\b(?:is|are|was|were|means|refers to|stands for|represents|defines|describes|provides|allows|enables|converts|translates|maps)\\b)`,
    'iu',
  ).test(text) || new RegExp(`\\(${escaped}\\)\\s*(?:is|are|was|were|means|refers to|stands for|:|—|–)`, 'iu').test(text);
}

// Evaluate constraints against the cited spans, never the uncited page tail.
// A short question about "the wait" or "the limit" depends on the subject under discussion. One that
// names a product, a code, a year or a longer subject stands alone.
export function ellipticalFollow(question: string) {
  const q = question.trim();
  return !/[\n\d]/.test(q) && !/\s[A-Z]/.test(q.replace(/^(?:And|So|Then)\s/, '')) &&
    /^(?:(?:and|so|then) )?(?:how (?:long|much|many|often|big|hot|high|far|fast)|when|where|who|what|which|why) (?:is|are|was|were|does|do|did) the [a-z-]+(?: (?:last|take|apply|start|end|open|close|time|period|limit))?[?.!]*$/i.test(q);
}

const functionWord = /\b(?:the|a|an|is|are|was|were|of|to|and|for|in|on|with|please|me|you|this|that)\b/i;
const questionWord = /^(?:what|how|when|where|which|does|its|was|were|they|who|whom|whose|why|long|many|much|often|need|needed|tell|please|show|list|find)$/;

// A quote can be copied exactly and still have nothing to do with the question. Reject an answer when
// no cited passage shares a single word with an English question, including the file name.
export function unrelatedEvidence(question: string, citations: Citation[], sources: Evidence[]) {
  if (!functionWord.test(question)) return false;
  const asked = [...contentWords(question.replace('\nPrevious topic: ', ' '))].filter(word => !questionWord.test(word) && /^[a-z]+$/.test(word));
  if (!asked.length || !citations.length) return false;
  const stem = (word: string) => word.replace(/(?:ing|ed|es|s|e)$/, '').slice(0, 6);
  const cited = sources.filter(source => citations.some(citation => citation.sourceId === source.id));
  return cited.every(source => {
    const text = source.title + ' ' + (source.section ?? '') + ' ' + source.text;
    if (!functionWord.test(text) || (source.semantic ?? 0) >= confidentMatch) return false;
    const found = new Set([...contentWords(text)].map(stem));
    return !asked.some(word => found.has(stem(word)));
  });
}
// Semantic similarity above this level is accepted without shared words, so a paraphrase survives.
const confidentMatch = 0.62;

// "Unit 7" and "unit 6" differ by one character, so both search and a small model confuse them.
const numberedThing = /\b(unit|section|chapter|step|room|bay|gate|zone|site|building|floor|station|phase|lot|batch|machine|tank|server|node|rack|clause|article|appendix|block|sector|plant|reactor|pump|line)s?\s+(?:no\.?\s*|number\s+|#\s*)?(\d{1,5}[a-z]?)\b/gi;
const numbered = (text: string) => [...text.matchAll(numberedThing)].map(match => ({ noun: match[1].toLowerCase(), number: match[2].toLowerCase() }));

/** Whether a text is about another numbered item than the one asked for. Undefined when it names neither. */
export function namesAskedItem(question: string, text: string): boolean | undefined {
  const current = question.split('\n')[0];
  if (/\b(?:than|others?|compare|compared|versus|vs|all|each|every|between|except|before|after|next|previous|through)\s+(?:the\s+)?[a-z]*\s*\d|\b(?:compare|other|others|each|every)\b|\bfrom\b.+\bto\b/i.test(current)) return;
  const asked = numbered(current);
  if (!asked.length) return;
  const named = numbered(text).filter(item => asked.some(want => want.noun === item.noun));
  if (!named.length) return;
  return asked.some(want => named.some(item => item.noun === want.noun && item.number === want.number));
}

/** Drop passages about unit 6 from a question about unit 7, when a passage about unit 7 was found. */
export function askedItemOnly(question: string, sources: Evidence[]) {
  const about = sources.map(source => namesAskedItem(question, [source.title, source.section ?? '', source.text].join(' ')));
  return about.includes(true) ? sources.filter((_, index) => about[index] !== false) : sources;
}

export function supportedScope(question: string, citations: Citation[], sources: Evidence[]) {
  const evidence = citations.map((c) => {
    const passage = sources.find((s) => s.id === c.sourceId);
    return plain(c.ranges.map((r) => passage?.text.slice(r.start, r.end)).join(' '));
  });
  if (!coversQuarters(question,evidence)) return false;
  if (citations.length && (evidence.every(text => namesAskedItem(question, text) === false) ||
      citations.every(c => namesAskedItem(question, sources.find(s => s.id === c.sourceId)?.text ?? '') === false))) return false;
  const [current,previous]=question.split('\nPrevious topic: ');
  const body=evidence.join(' ');
  const defTerm = singleTermDefinition(current);
  if (defTerm) {
    const citedTitles = citations
      .map((c) => sources.find((s) => s.id === c.sourceId)?.title ?? '')
      .join(' ');
    if (!definesTerm(defTerm, body, citedTitles)) return false;
  }
  const contact=/\b(phone|telephone|fax|extension|mobile|office) (?:number|no\.)\b/i.exec(current);
  if (contact) {
    const field=contact[1].toLowerCase();
    const pattern=field==='phone'||field==='telephone'?'phone|telephone|tel':field==='extension'?'extension|ext':field;
    if (!new RegExp('\\b(?:'+pattern+')\\b.{0,24}\\d{2,}').test(body)) return false;
  }
  if (/\be-?mail (?:address|id)\b/i.test(current) && !/[^\s@]+@[^\s@]+\.\w+/.test(body)) return false;
  if (/\bbasis points?\b/i.test(current) && !/\d|(?:half|quarter|point|percent)/.test(body)) return false;
  const relation=/^who (coordinates|manages|directs|inspects|reviews)\b/i.exec(current);
  if(relation && !body.includes(relation[1].toLowerCase().replace(/(?:ates|es|s)$/,'').slice(0,6)))return false;
  if(previous){
    const prior=contentWords(previous);
    const relevant=citations.some(c=>{
      const source=sources.find(s=>s.id===c.sourceId);
      return source && [...contentWords(source.title+' '+source.text)].some(t=>prior.has(t) && !/^(?:what|how|when|where|which|does|its|was|they|why)$/.test(t));
    });
    // A new subject is allowed when the cited text itself uses the word the question asks about.
    const named=ellipticalFollow(current) && [...contentWords(current)].some(t=>!questionWord.test(t) && words(body).has(t));
    if(prior.size>=3 && !relevant && !named)return false;
  }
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
  // Printed page counters look like Markdown list items. Ignore them
  // only for layout detection, retaining every character for range checks.
  const layout = text.replace(/^ *- *\d{1,4} *- *$/gm, '');
  if (!text.includes('\n') || /^(?: {0,3}(?:[#>|*]|[+-]\s|\d+[.)]\s)| {4}\S)|[`|<>]|\[.+?\]\(/m.test(layout))
    return;
  const lines = text
    .trim()
    .split(/\n+/)
    .map((l) => l.trim());
  if (
    !lines.some(
      (s, i) => i > 0 && lines[i - 1].length >= 36 && !/[.!?:;]$/.test(lines[i - 1]) && (/^[a-z\d]/.test(s) || /(?:[,;]|\b(?:the|of|in|to|and|for))$/i.test(lines[i-1])),
    )
  )
    return;
  const paragraphs: string[] = [];
  for (const line of lines) {
    const prev = paragraphs.at(-1);
    if (
      prev &&
      (!/[.!?:]$/.test(prev) || /\b[A-Z]\.$/.test(prev)) &&
      !/^- *\d+ *-$/.test(line) &&
      !/^[A-Z][A-Z .\d-]{6,}(?:\[|$)/.test(line) &&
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

// Only compress single PDF lookups with a discriminative phrase. Keep the
// original quote IDs and never discard qualifications or competing matches.
export function compactFacts<T extends { source: number; text: string }>(
  question: string,
  lines: T[],
  sources: Evidence[],
): { lines: T[]; quotes?: { source: number; text: string }[] } | undefined {
  if (
    !sources.every((s) => s.page) ||
    !lines.length ||
    /[|"`]|\b(?:except|unless|explain|steps|summarize|why|procedure|all files)\b/i.test(question)
  )
    return;
  const [q, prior] = question.split('\nPrevious topic: ');
  const caveat =
    /\b(?:unless|except|however|subject to|instead|revised|corrected|not applicable|proposed|projected)\b/i;
  const dates = [
    ...q.matchAll(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December) ((?:19|20)\d\d)\b/g,
    ),
  ];
  // Link a dated release to a fact on that exact page. A date in a
  // different report, an arbitrary footer, or an event date is not enough.
  if (dates.length && dates.length <= 2 && dates.length === years(q).length) {
    const keys = [...words(q)].filter(
      (t) =>
        t.length > 2 &&
        !/^(?:compare|release|say|about|between|did|what|far|during|rates?|the)$/.test(t) &&
        !dates.some((m) => m[0].toLowerCase().includes(t)),
    );
    const selected: { source: number; text: string }[] = [];
    for (const [, month, year] of dates) {
      const heads = sources.filter((s) =>
        new RegExp('^For release [^\\n]{1,60} ' + month + ' \\d{1,2}, ' + year + '$', 'i').test(
          s.text.split('\n')[0].trim(),
        ),
      );
      const pairs = heads.flatMap((h) =>
        lines
          .filter((l) => {
            const src = sources.find((s) => s.id === l.source);
            if (
              src?.recordId !== h.recordId ||
              src?.page !== h.page ||
              years(l.text).length ||
              caveat.test(l.text)
            )
              return false;
            const tokens = words(l.text);
            return (
              keys.length >= 2 &&
              keys.every(
                (t) =>
                  tokens.has(t) ||
                  (t === 'cut' && /\b(?:reduce|decrease|lower)\b/i.test(l.text)) ||
                  (t.length === 3 &&
                    sources.some((s) => s.recordId === h.recordId && plain(s.text).includes(t))),
              ) &&
              keys.filter((t) => tokens.has(t)).length >= 2 &&
              /[.!?]$/.test(l.text) &&
              (/\brelease\b/i.test(q) ||
                (/\brate[s]?\b/i.test(q) && /\brate of [\d.]+ percent/i.test(l.text)) ||
                (/\bhow (?:far|much)\b/i.test(q) && /\bby [\d./]+ percentage point/i.test(l.text)))
            );
          })
          .map((l) => [h, l] as const),
      );
      if (pairs.length !== 1) return;
      const [h, l] = pairs[0];
      selected.push({ source: h.id, text: h.text.split('\n')[0] }, l);
    }
    if (
      selected.length &&
      !lines.some((l) => caveat.test(l.text) && keys.filter((t) => words(l.text).has(t)).length >= 2)
    )
      return { lines, quotes: selected };
  }
  if (prior) {
    const field = /^(?:and )?at what ([\w -]+)\??$/i.exec(q)?.[1];
    if (field && !/\b(?:or|and|compare)\b/i.test(prior)) {
      const hits = lines.filter((l) => plain(l.text).includes(plain(field)));
      if (
        hits.length === 1 &&
        [...words(prior)].filter((t) => words(hits[0].text).has(t)).length >= 2 &&
        /\d/.test(hits[0].text) &&
        !lines.some((l) => caveat.test(l.text))
      )
        return { lines, quotes: hits };
    }
    return;
  }
  if (/\b(?:compare|versus|between|both|or|and|each|all|differences?)\b/i.test(q) || years(q).length) return;
  const field = /^which ((?:[\w-]+ ){1,2}(?:version|price|region|model)) (?=[a-z])/i.exec(q)?.[1];
  if (field && !lines.some((l) => [...words(field)].every((t) => words(l.text).has(t)))) return { lines: [] };
  const definition = /^what (?:exactly )?(is|was) (?:an? |the )?([\w -]{3,45})\??$/i.exec(q);
  const topic = definition?.[2];
  if (topic) {
    const prefix = new RegExp(
      '^(?:- )?(?:the |an? )?' + topic + (definition[1].toLowerCase() === 'was' ? ' was ' : ' (?:is|means) ') + '(?:[^.!?]{8,240}|[£$€]?\\d+(?:\\.\\d+)?%?)[.!?]$',
      'i',
    );
    const hits = lines.filter((l) => prefix.test(l.text));
    if (
      hits.length === 1 &&
      lines.filter(l=>plain(l.text).includes(plain(topic))).length === 1 &&
      !lines.some((l) => caveat.test(l.text)) &&
      !/\b(?:not|if|only)\b/i.test(hits[0].text)
    )
      return { lines, quotes: [{ source: hits[0].source, text: hits[0].text.match(prefix)![0].trim() }] };
  }
  // A list split across pages needs each labeled definition, not
  // captions or discussion around it. Keep the full context if ambiguous.
  const count = /^which (two|three|four|five|six)\b/i.exec(q)?.[1].toLowerCase();
  if (count && !lines.some((l) => caveat.test(l.text))) {
    const intro = lines.find((l) => l.text.toLowerCase().includes(' ' + count + ' ') && l.text.endsWith(':'));
    const items = lines.filter((l) => /^- [\w -]{2,30}: /m.test(l.text));
    const labels = items.flatMap((l) => [...l.text.matchAll(/^- ([\w -]{2,30}): /gm)].map((m) => m[1]));
    const start = sources.find((s) => s.id === intro?.source);
    if (
      start &&
      labels.length === ['two', 'three', 'four', 'five', 'six'].indexOf(count) + 2 &&
      new Set(labels).size === labels.length &&
      items[0]?.source === start.id &&
      items.every((l) =>
        sources.some(
          (s) =>
            s.id === l.source &&
            s.recordId === start.recordId &&
            [start.part, start.part + 1].includes(s.part),
        ),
      )
    )
      return { lines: [intro!, ...items] };
  }
  // Quantities and formulas often occupy a different line from their
  // labels. Anaphoric requests can omit the subject altogether.
  if (
    /\b(?:size|length|capacity|amount|volume|price|compute|calculate|instead|that|those|it|previous|earlier)\b/i.test(
      q,
    )
  )
    return;
  const terms = [...words(q)].filter(
    (t) =>
      t.length >= 3 &&
      !/^(?:can|its|this|that|chapter|paper|use|used|define|what|which|from|many|exactly|about|there|their|different|state)$/.test(
        t,
      ),
  );
  if (
    /\b(?:criteria|steps|list|two|three|four|five|six|seven|eight|nine|ten|who)\b/i.test(q) ||
    lines.some((l) => /^[-*] \w+:/.test(l.text))
  )
    return;
  // A condition in the question can outscore the requested result. Do
  // not discard the consequence immediately following a matched premise.
  if (/\b(?:when|while|once|if)\b/i.test(q)) return;
  if (terms.length < 2 || lines.length < 5 || lines.some((l) => /[|`]|^#/.test(l.text))) return;
  const tokens = lines.map((l) => words(l.text));
  const scored = tokens.map((set) => terms.filter((t) => set.has(t) || (t.length>=4 && set.has(t+'s'))).length);
  const peak = Math.max(...scored);
  if (peak < 2) return;
  const concise = lines.filter(
    (l, i) =>
      scored[i] >= Math.max(2, peak - 1) ||
      caveat.test(l.text) ||
      (scored[i] > 0 && [i-1,i+1].some(j=>scored[j]===peak && lines[j]?.source===l.source)),
  );
  if (
    terms.every((t) => !tokens.some((set) => set.has(t)) || concise.some((l) => words(l.text).has(t))) &&
    concise.length < lines.length
  )
    return { lines: concise };
}

// Ignore question scaffolding when estimating support. Dates or file names
// alone cannot establish the requested property. Keep exact quotes unchanged.
function contentWords(s: string) {
  return new Set([...words(s)].filter(t => t.length >= 3 &&
    !/^(?:\d+|this|that|these|those|publication|chapter|paper|book|textbook|standard|service|just|value|briefly|answer|file|files|can|could|would|should|with|have|has|their|its|about|there|than|give|into|using|after|before|during|through|why|where|and|are|will|did|our|they|them|you|page|called|each|both|compare|contrast|versus)$/.test(t))
    .map(t => t.replace(/([^s])s$/, '$1')));
}

export function pdfSupport(question: string, lines: {text:string;source?:number}[], sources: Evidence[] = []) {
  // A shared subject is insufficient if the requested action or attribute
  // is missing. Apply this both before generation and to the cited text.
  const current = question.split('\n')[0];
  // If a question names a repeated field, a rule for a different field
  // (such as a different list's ordering) cannot establish priority.
  const field = /\b(?:several|multiple|many) ([\w-]+) (?:entries|fields|records|values)\b/i.exec(current)?.[1];
  if (field && !lines.some(l => words(l.text).has(field.toLowerCase()))) return false;
  const acronym = /\b([A-Z][A-Z0-9]{1,9})\s+stand for\b/.exec(current)?.[1];
  if (acronym && !lines.some(l => new RegExp('[a-z][a-z-]+ +\\(' + acronym + '\\)').test(l.text) ||
      new RegExp('\\b' + acronym + ' (?:stands for|means|is short for) ', 'i').test(l.text))) return false;
  const predicate = /^which (?!year |month |day |date |time |period |quarter |week |number |amount )[a-z-]+ ([a-z]{4,}ed|paid|sold|won|built|wrote)\b/i.exec(current)?.[1];
  // A generic unit or measure alone cannot identify the requested field.
  // Its qualifier may be in an adjacent line, particularly in tables.
  const qualifier = /^what ([a-z-]+) (?:rate|ratio|price|cost|value|index|score|percentage) did\b/i.exec(current)?.[1];
  const required = predicate || qualifier;
  if (required) {
    const stem = (word: string) => word.toLowerCase().replace(/(?:ing|ed|s)$/, '').replace(/e$/, '');
    const root = stem(required);
    if (root.length >= 3 && !lines.some(l => [...words(l.text)].some(w => stem(w) === root))) return false;
  }
  if (lines.some(l=>l.text.includes('|')) || !/^(?:which|what (?:is|was|are|were))\b/i.test(question) ||
      /\n|\b(?:it|that|its|their|those|explain|difference|compare|between)\b/i.test(question)) return true;
  // In passive enumerations, the requested category often appears only
  // in the surrounding passage. Require both items and the stated action.
  const pair = /^which two ([\w-]+) [\w-]+ (?:were|are) ([a-z]{3,}ed)\b/i.exec(current);
  const action = pair?.[2];
  if (pair && action && lines.some(l => sources.some(s => s.id === l.source && words(s.text).has(pair[1].toLowerCase())) && new RegExp(
    '\\b[\\w-]+ and (?:the )?[\\w-]+ (?:are|were) ' + action + '\\b', 'i'
  ).test(l.text) && !/\b(?:not|never|neither|if)\b/i.test(l.text))) return true;
  const terms = [...contentWords(question)];
  if (terms.length < 3) return true;
  const found = contentWords(lines.map(l=>l.text).join(' '));
  return terms.filter(t=>found.has(t)).length >= 2 || procedureSupport(current, lines, sources);
}

const joinVerb = (text: string) => text.replace(/\b(shut|start|set|back|log|sign|clean|power|roll) (down|up|in|out|on|off|back)\b/gi, '$1$2');

// A step seldom repeats the question. The heading above it says which task it belongs to and the file
// name says what it is about, so "Shutdown / Close the gas valve" covers "steps to shut down the kiln".
function procedureSupport(question: string, lines: {source?:number}[], sources: Evidence[]) {
  if (!/\b(?:steps?|procedure|instructions)\b/i.test(question)) return false;
  const asked = [...contentWords(joinVerb(question))].filter(word => !/^(?:steps?|procedures?|instructions?|needed|required|necessary|taken|followed)$/.test(word) && !questionWord.test(word));
  const task = /\bto ([a-z]{3,})\b/i.exec(joinVerb(question))?.[1].toLowerCase();
  const stem = (word: string) => word.replace(/(?:ing|ed|es|s|e)$/, '');
  return lines.length > 0 && lines.every(line => {
    const source = sources.find(item => item.id === line.source);
    if (!source) return false;
    const found = contentWords(joinVerb([source.title, source.section ?? '', source.text].join(' ')));
    return asked.filter(word => found.has(word)).length >= 2 && (!task || [...found].some(word => stem(word) === stem(task)));
  });
}

// Limit long prose prompts to passages around strong matches. Keep every
// tied match, local qualifiers and evidence for each distinct query term.
export function proseWindow<T extends {source:number;text:string}>(question:string, lines:T[]) {
  if (lines.length < 8 || /[|\x60]|\b(?:steps|list|all|procedure|summari[sz]e|safety|instructions|except|unless|formula|criteria)\b/i.test(question) ||
      lines.some(l=>/[|\x60]|^\s*(?:[-*>]|\d+[.)]\s)/m.test(l.text))) return lines;
  const terms = [...contentWords(question.replace('\nPrevious topic: ', ' '))];
  const matches = lines.map(l=>{
    const tokens = contentWords(l.text);
    return terms.filter(t=>tokens.has(t));
  });
  const peak = Math.max(...matches.map(m=>m.length));
  if (peak < 2) return lines;
  const keep = new Set<number>();
  for (const [i,m] of matches.entries()) {
    if (m.length >= Math.max(2,peak-1) || /\b(?:unless|except|however|instead|only if|subject to|corrected|revised)\b/i.test(lines[i].text)) {
      keep.add(i);
      for (const j of [i-1,i+1]) if (lines[j]?.source===lines[i].source) keep.add(j);
    }
  }
  const covered = new Set([...keep].flatMap(i=>matches[i]));
  if (matches.some(m=>m.some(t=>!covered.has(t)))) return lines;
  // Do not let a lexical leader displace a second source in a comparison.
  if (/\b(?:compare|both|each|contrast|versus)\b/i.test(question)) {
    const keptSources=new Set([...keep].map(i=>lines[i].source));
    if (lines.some((l,i)=>matches[i].length && !keptSources.has(l.source))) return lines;
  }
  return lines.filter((_,i)=>keep.has(i));
}

// Require the period and year together, including in a table header.
export function coversQuarters(question: string, texts: string[]) {
  const quarters = plain(question).match(/\bq[1-4](?: (?:19|20)\d{2})?\b/g) ?? [];
  return quarters.every((q) => texts.some((t) => new RegExp('\\b' + q + '\\b').test(plain(t))));
}

// Abstain early when a question requests a specific month (e.g. "March 2025") and the retrieved
// sources only report other months (e.g. January/February columns), preventing hallucinated rows.
export function coversMonths(question: string, texts: string[]) {
  const monthNames = 'january|february|march|april|may|june|july|august|september|october|november|december';
  const asked = [...plain(question).matchAll(new RegExp(`\\b(${monthNames})\\s+(?:(?:19|20)\\d{2})\\b`, 'g'))].map(m => m[1]);
  if (!asked.length) return true;
  const corpus = texts.map(plain);
  const mentionsAnyMonth = corpus.some(t => new RegExp(`\\b(?:${monthNames})\\b`).test(t));
  if (!mentionsAnyMonth) return true;
  return asked.every(month => corpus.some(t => new RegExp(`\\b${month}\\b`).test(t)));
}

export function explicitPair(question: string) {
  return /^compare (.+?) (?:at|for|between) ([a-z]+) and ([a-z]+)[?.!]*$/i.exec(question);
}
