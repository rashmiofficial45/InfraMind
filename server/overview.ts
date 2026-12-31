import type { Evidence } from '../shared/contracts.js';
import { SpaceChunk, SpaceFile } from './models.js';
import { evidenceLines, readSelection } from './grounding.js';
import { maxSelections, type Presentation } from './answer-layout.js';

// Ordinary retrieval ranks passages by similarity to the question. "Summarize this" has no subject
// to compare against, so whole-file requests read the stored passages in document order instead.
// The answer is still made only of exact, cited excerpts. No model call is involved.

export type OverviewKind = 'summary' | 'numbers' | 'caveats' | 'topics';
export interface OverviewRequest { kind: OverviewKind; count: number; name?: string }

const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
// Words that point at the selected files rather than at a subject inside them.
const wholeFile = String.raw`(?: (?:of|from|in|for|about) (?:it|this|that|these|those|(?:the|this|that|these|those|my|all|all the|all my|the whole|the entire) (?:\w+ )?(?:files?|documents?|docs?|pdfs?|reports?|handbooks?|manuals?|space|folder|uploads?)))?`;
const shape = String.raw`(?:,? (?:in|as|into|using|with) (?:(?:a few|\d|one|two|three|four|five|six|seven|eight|short|brief|bulleted|simple) )*(?:bullets?|bullet points?|points?|sentences?|lines?|list|plain words|plain english))?`;
const patterns: [OverviewKind, RegExp][] = [
  ['summary', new RegExp('^(?:summari[sz]e|sum up|tl;?dr|recap)(?: (?:it|this|that|these|everything|(?:the|this|that|these|those|my|all|all the|the whole|the entire) (?:\\w+ )?(?:files?|documents?|docs?|pdfs?|reports?|handbooks?|manuals?|space|folder|uploads?|content|contents)))?' + shape + '$')],
  ['summary', new RegExp('^(?:summari[sz]e|give me|list|show(?: me)?|what are|provide|extract) (?:the )?(?:main|key|most important|important) (?:points?|takeaways?|ideas?|facts?|findings?|facts available|messages?)' + wholeFile + shape + '$')],
  ['summary', new RegExp('^(?:give me |write |provide |i need |make )?(?:a |an )?(?:short |brief |quick |concise )?(?:summary|overview)' + wholeFile + shape + '$')],
  ['numbers', new RegExp('^(?:list|show(?: me)?|give me|what are|extract|find) (?:the |all the |all )?(?:key |main |important )?(?:numbers?|figures?|dates?)(?:,? (?:and|&) (?:numbers?|figures?|dates?))?' + wholeFile + shape + '$')],
  ['caveats', new RegExp('^(?:(?:are there |what are the |list the |list )?(?:any )?(?:key )?(?:caveats?|risks?|warnings?|limitations?|exceptions?)(?:,? (?:or|and) (?:caveats?|risks?|warnings?|limitations?|exceptions?))?)' + wholeFile + '$')],
  ['topics', /^what (?:topics?|subjects?) (?:do|does|are|is) (?:these|this|the|my) (?:files?|documents?|docs?|pdfs?)(?: cover(?:ed)?| about| include)?$/],
  ['summary', /^what (?:is|are) (?:this|these|the|my) (?:\w+ )?(?:files?|documents?|docs?|pdfs?) about$/],
];

export function overviewRequest(question: string): OverviewRequest | undefined {
  const q = question.trim().toLowerCase().replace(/^(?:please |can you |could you |would you )+/, '').replace(/[?.!\s]+$/, '').replace(/\s+/g, ' ');
  if (q.length > 160 || /[\n;]/.test(q)) return;
  const asked = /\b(\d|one|two|three|four|five|six|seven|eight)\b (?:\w+ )?(?:bullets?|bullet points?|points?|sentences?|lines?|takeaways?|facts?)\b/.exec(q)?.[1];
  const count = Math.min(8, asked ? Number(asked) || words.indexOf(asked) : 0);
  // "What are the exceptions?" may be an ordinary question about one rule. Treat caveats and dates as
  // a whole-file request only when the wording says so.
  const whole = /\b(?:files?|documents?|docs?|pdfs?|reports?|handbooks?|manuals?|space|folder|uploads?|key|main|important|all|any)\b|\b(?:numbers?|figures?|dates?) (?:and|&) (?:numbers?|figures?|dates?)\b/.test(q);
  for (const [kind, pattern] of patterns) if (pattern.test(q) && (whole || kind === 'summary' || kind === 'topics')) return { kind, count: count || (kind === 'numbers' ? 8 : 5) };
  // "What is the Fenwick plant handbook about?" and "Summarize the Fenwick plant handbook" name a
  // file. The caller must confirm that name against real files before reading one.
  const name = /^(?:what (?:is|are) (.{3,90}?) about|(?:summari[sz]e|give me a summary of|give me an overview of) (.{3,90}?)(?:,? in (?:\w+ )?(?:bullets?|bullet points?|points?|sentences?))?)$/.exec(q);
  if (name) return { kind: 'summary', count: count || 5, name: (name[1] ?? name[2]).replace(/^(?:the|this|my) /, '') };
}

const terms = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const generic = new Set('the a an of file document pdf md txt csv log json doc report handbook manual guide'.split(' '));

/** Match a named file by its title or by the heading on its first passage. Never guess between two. */
export function namedFile(name: string, files: { id: string; title: string; opening?: string }[]) {
  const wanted = terms(name);
  const specific = wanted.filter(word => !generic.has(word));
  if (!specific.length) return;
  const hits = files.filter(file => {
    const label = new Set(terms(file.title + ' ' + (file.opening ?? '')));
    return wanted.every(word => label.has(word)) || (specific.length >= 2 && specific.every(word => label.has(word)));
  });
  return hits.length === 1 ? hits[0].id : undefined;
}

type Passage = Pick<Evidence, 'recordId' | 'title' | 'part' | 'text' | 'page' | 'section' | 'passageId'>;

const maxPassages = 400;

/** Read the stored passages behind a whole-file request. Undefined leaves the question to retrieval. */
export async function overviewPassages(request: OverviewRequest, spaceId: string, fileId: string | undefined, cited: string[], signal?: AbortSignal): Promise<{ passages: Passage[]; note?: string } | undefined> {
  const all = await SpaceFile.find({ spaceId, status: 'ready' }).sort({ createdAt: -1 }).limit(200).select('_id title activeRevision').lean();
  signal?.throwIfAborted();
  let chosen = all;
  if (request.name) {
    const candidates = fileId ? all.filter(file => String(file._id) === fileId) : all;
    const openings = await SpaceChunk.find({ documentId: { $in: candidates.map(file => file._id) }, part: { $lte: 1 } }).sort({ part: 1 }).select('documentId revision text').limit(800).lean();
    const id = namedFile(request.name, candidates.map(file => ({ id: String(file._id), title: file.title,
      opening: openings.find(chunk => String(chunk.documentId) === String(file._id) && (chunk.revision ?? null) === (file.activeRevision ?? null))
        ?.text.split('\n').find(line => line.trim())?.slice(0, 200) })));
    if (!id) return;
    chosen = candidates.filter(file => String(file._id) === id);
  } else if (fileId) chosen = all.filter(file => String(file._id) === fileId);
  // After an answer, "summarize in 3 bullets" is about the file that answer came from.
  else if (cited.length && all.some(file => cited.includes(String(file._id)))) chosen = all.filter(file => cited.includes(String(file._id)));
  if (!chosen.length) return;
  const passages: Passage[] = [];
  let cut = false;
  const files = chosen.slice(0, 8);
  const share = Math.floor(maxPassages / files.length);
  for (const file of files) {
    const chunks = await SpaceChunk.find({ documentId: file._id, revision: file.activeRevision ?? null })
      .sort({ part: 1 }).limit(share + 1).select('title part page section text').lean();
    signal?.throwIfAborted();
    if (chunks.length > share) { chunks.length = share; cut = true; }
    passages.push(...chunks.map(chunk => ({ recordId: String(file._id), title: chunk.title, part: chunk.part, text: chunk.text,
      passageId: String(chunk._id), ...(chunk.page != null && { page: chunk.page }), ...(chunk.section && { section: chunk.section }) })));
  }
  // Say so when the selection is larger than what was read.
  const note = chosen.length > files.length ? `This covers the ${files.length} newest of ${chosen.length} files. Tag one file with @ to summarize it.`
    : cut ? 'This covers the first part of a very long selection. Tag one file with @ to read more of it.' : undefined;
  return { passages, note };
}

const quantity = /(?:[$€£₹]\s?\d|\b\d[\d,.:]*\s*(?:%|percent\b|[a-z]{1,12}\b)|\b\d{1,2}:\d{2}\b|\b(?:19|20)\d\d\b|\bq[1-4]\b)/gi;
const spelledQuantity = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred|thousand|million|billion)\b/gi;
const caution = /\b(?:unless|except|must not|do not|never|only if|only when|warning|caution|important|risks?|hazard|danger|limit(?:ed|ation)?s?|subject to|not (?:permitted|allowed|covered|included|liable)|excludes?|excluding|at least|before (?:opening|starting|using)|failure to|penalt(?:y|ies)|estimate[sd]?|unaudited|provisional)\b/i;
const filler = /^(?:page \d+|table of contents|contents|copyright|all rights reserved|confidential)\b|^[\d\s.,|-]+$/i;
const stop = new Set('the and for with that this from are was were has have had not but you your their its will can may must should into than then when which who what all any each per'.split(' '));

type Line = ReturnType<typeof evidenceLines>[number] & { index: number; first: boolean; body: string[] };

/** Choose exact lines that represent the whole selection, in reading order. */
export function overviewAnswer(request: OverviewRequest, passages: Passage[], presentation: Presentation, note?: string) {
  const sources: Evidence[] = passages.map((passage, index) => ({ ...passage, id: index + 1, kind: 'document', score: 1, semantic: null, keyword: 0 }));
  const lines: Line[] = sources.flatMap(source => evidenceLines([source]).map((line, index) => ({ ...line, index: 0, first: index === 0,
    body: [...new Set(terms(line.text).filter(word => word.length > 2 && !stop.has(word)))] }))).map((line, index) => ({ ...line, index }));
  const usable = lines.filter(line => line.text.length <= 700 && !filler.test(line.text.trim()) &&
    (line.format === 'table' ? request.kind !== 'caveats' : line.body.length >= 3) &&
    // A bare heading or a run-on of single words says nothing by itself.
    (line.format === 'table' || line.format !== 'prose' || /[.!?:;%\d]/.test(line.text)));
  // How many lines use a word shows which subjects the document returns to.
  const spread = new Map<string, number>();
  for (const line of usable) for (const word of line.body) spread.set(word, (spread.get(word) ?? 0) + 1);
  const amounts = (line: Line) => line.format === 'table' ? line.text.match(/\|\s*[$€£₹]?\(?-?\d[\d,.]*%?\)?\s*(?=\|)/g)?.length ?? 0 : (line.text.match(quantity)?.length ?? 0) + (line.text.match(spelledQuantity)?.length ?? 0);
  const score = (line: Line) => {
    const theme = line.body.reduce((sum, word) => sum + Math.log1p((spread.get(word) ?? 1) - 1), 0) / Math.sqrt(line.body.length || 1);
    if (request.kind === 'numbers') return amounts(line) ? Math.min(4, amounts(line)) + theme * .2 : 0;
    if (request.kind === 'caveats') return caution.test(line.text) ? 2 + theme * .2 : 0;
    // Specific facts carry more than repeated filler. Opening lines usually state the subject.
    return theme * .6 + (line.first ? 1 : 0) + Math.min(2, amounts(line)) * .9 + (caution.test(line.text) ? .5 : 0) + (line.format === 'table' ? .8 : 0) -
      (line.text.length > 320 ? 1.2 : 0) + .1;
  };
  const files = [...new Set(sources.map(source => source.recordId))];
  const record = (line: Line) => sources[line.source - 1].recordId;
  const ranked = usable.map(line => ({ line, value: score(line) })).filter(item => item.value > 0);
  const picked: Line[] = [];
  const used = new Set<string>();
  const limit = Math.max(request.count, Math.min(8, files.length));
  while (picked.length < limit && ranked.length) {
    let best = -1, top = -Infinity;
    for (const [i, { line, value }] of ranked.entries()) {
      const repeated = line.body.length ? line.body.filter(word => used.has(word)).length / line.body.length : 0;
      if (repeated > .8 && line.format !== 'table') continue;
      const sameFile = picked.filter(other => record(other) === record(line)).length;
      const samePassage = picked.filter(other => other.source === line.source).length;
      const adjusted = value * (1 - repeated * .6) - samePassage * .8 - (files.length > 1 ? sameFile * 3 : 0);
      if (adjusted > top) { top = adjusted; best = i; }
    }
    if (best < 0) break;
    const [{ line }] = ranked.splice(best, 1);
    picked.push(line);
    for (const word of line.body) used.add(word);
  }
  if (!picked.length) return;
  // A table without its caption loses its subject and unit.
  for (const table of picked.filter(line => line.format === 'table')) {
    const caption = lines[table.index - 1];
    if (picked.length < maxSelections && caption?.source === table.source && caption.format === 'prose' && caption.text.length <= 140 &&
        /\p{L}{3}/u.test(caption.text) && !picked.includes(caption)) picked.push(caption);
  }
  picked.sort((a, b) => a.index - b.index);
  // Renumber so the reader sees sources 1, 2, 3 instead of positions within a long file.
  const kept = [...new Set(picked.map(line => line.source))];
  const cited = kept.map((id, index) => ({ ...sources[id - 1], id: index + 1 }));
  const quotes = picked.map(line => ({ source: kept.indexOf(line.source) + 1, text: line.text }));
  const layout: Presentation = { ...presentation, style: 'detailed', format: presentation.format ?? 'bulleted list' };
  const result = readSelection(JSON.stringify({ state: 'answered', quotes }), cited, layout.format, layout);
  if (result.state !== 'answered') return;
  return { text: result.text + (note ? '\n\n' + note : ''), citations: result.citations, sources: cited, ...(note && { partial: true }) };
}
