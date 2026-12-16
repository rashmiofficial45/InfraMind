import { plainTitle, maxSelections } from './answer-layout.js';

type Line = { line: number; title: string; text: string; source: number };
const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
const contains = (s: string, part: string) => (' ' + normalize(s) + ' ').includes(' ' + normalize(part) + ' ');
const fields = [
  [/^owner(ship)?$/, /\b(?:owner(?:ship)? is|owned by|owns)\b/i],
  [/^(?:deployment )?schedule$/, /\b(?:deploys?|scheduled)\b.*(?:\d+:\d+|daily|weekly|days?\b)/i],
  [/^maintenance(?: length| window| duration)?$/, /\bmaintenance\b.*\d+\s*(?:minutes?|hours?|seconds?|days?)\b/i],
  [/^retry (?:budget|limit)$/, /\bretry (?:budget|limit)\b/i],
  [/^timeout$/, /\btimeout\b.*\d/i],
  [/^snapshot tag$/, /\bsnapshot\b.*\btag\b/i],
  [/^(?:database )?connection pool size$/, /\bconnection pool size\b.*\d/i],
] as const;

const split = (s: string) => s.split(/,\s*(?:and )?| and /i).filter(Boolean);
const field = (s: string) => fields.find(([name]) => name.test(normalize(s)))?.[1];

// Restrict direct field extraction to explicit document scopes. Any ambiguity,
// missing field or overflow returns the question to the evidence selector.
export function fieldCoverage(question: string, lines: Line[]) {
  const q = question.trim().replace(/[?.!]$/, '');
  const titles = [...new Set(lines.map(l => normalize(plainTitle(l.title))))].filter(Boolean);
  const groups: Line[][] = [];
  const scoped = (title: string) => lines.filter(l => normalize(plainTitle(l.title)) === title);
  // Parallel role statements across documents are evidence for a request
  // about both subjects only if the two attributions can be distinguished.
  const roles=/\b(coordinator|director|manager|inspector|supervisor|reviewer)s?\b/i.exec(q);
  if(roles && /\b(?:both|each)\b/i.test(q) && /^(?:who|name|list|give)\b/i.test(q) &&
      !/\b(?:contact|phone|number|email|former|previous|except|when|date)\b/i.test(q)){
    const key=roles[1].toLowerCase();
    const hits=lines.filter(l=>contains(l.text,key) &&
      /^The [a-zA-Z -]+ is \p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+\.$/u.test(l.text));
    if(hits.length===2 && hits[0].title!==hits[1].title &&
      hits.every(l=>normalize(l.text).includes(key+' is ') && !/\b(?:team|group|unit|office|acting|interim)\b/i.test(l.text)) &&
      lines.filter(l=>normalize(l.text).includes(key+' is ')).length===2)
      return {ids:hits.map(l=>l.line),count:2};
  }
  const owner = /^who owns (.+)$/i.exec(q);
  if (owner) {
    const name = normalize(owner[1]);
    const candidates = scoped(name).filter(l => fields[0][1].test(l.text));
    if (candidates.length !== 1 || ![
      name+' is owned by ', 'the '+name+' owner is ', name+' owner is ', 'the owner of '+name+' is ',
    ].some(prefix=>normalize(candidates[0].text).startsWith(prefix)) ||
        /\b(?:unless|except|if|formerly|previously|not|might|may)\b/i.test(candidates[0].text)) return;
    return { ids: [candidates[0].line], count: 1 };
  }
  const comparison = /^compare both (.+?) (?:regions|services|environments|clusters|instances) across (.+)$/i.exec(q);
  if (comparison) {
    const names = titles.filter(t => t.startsWith(normalize(comparison[1]) + ' '));
    if (names.length !== 2) return;
    for (const title of names) for (const item of split(comparison[2])) {
      const match = field(item);
      if (!match) return;
      groups.push(scoped(title).filter(l => match.test(l.text)));
    }
  } else {
    const list = /^(?:outline|list|summarize|what is|what are) (?:the )?(.+)$/i.exec(q);
    if (!list) return;
    const body = normalize(list[1]);
    const names = titles.filter(t => body.startsWith(t + ' ')).sort((a,b)=>b.length-a.length);
    if (!names.length) return;
    const title = names[0];
    const tail = list[1].split(/\s+/).slice(title.split(' ').length).join(' ');
    for (const item of split(tail)) {
      const match = field(item);
      if (!match) return;
      const entries = scoped(title).filter(l => match.test(l.text));
      // Deduplicate only identical scoped and subjectless facts in one passage.
      const named = entries.filter(l => contains(l.text,title));
      const fact = (l: Line) => normalize(l.text).replace(/^the /, '').replace(title + ' ', '');
      groups.push(named.length === 1 && entries.every(l => l.source === named[0].source && fact(l) === fact(named[0])) ? named : entries);
    }
  }
  if (!groups.length || groups.some(group => group.length !== 1)) return;
  const ids = [...new Set(groups.flat().map(l => l.line))];
  if (ids.length <= maxSelections) return { ids, count: groups.length };
}

// Keep linked policy clauses and procedural blocks available to the model.
// These are coverage checks, not permission to invent a missing clause.
export function evidenceGroups(question: string, lines: Line[]) {
  const titles = [...new Set(lines.map(l => normalize(plainTitle(l.title))))].filter(Boolean);
  const groups: number[][] = [];
  if (/\bdelet(?:e|ion)\b/i.test(question) && /\b(?:conditions|requirements|policy|rules)\b/i.test(question)) {
    const names = titles.filter(title => contains(question, title));
    if (names.length !== 1) return;
    const policy = lines.filter(l => normalize(plainTitle(l.title)) === names[0] && /\bdelet(?:e|ion)\b/i.test(l.text));
    for (const l of policy) groups.push([l.line]);
  } else {
    const summary = /\bsummary of (.+?)\.?$/i.exec(question);
    if (!summary) return;
    for (const part of split(summary[1])) {
      const terms = normalize(part).split(' ');
      const named = titles.filter(t => contains(part, t));
      const scope = named.length ? named : titles.filter(t => t.startsWith(terms[0] + ' '));
      if (scope.length !== 1) return;
      const relevant = /\brecovery\b/i.test(part) ? /\b(?:recover|resume|restore|rollback|restart)\b/i
        : /\bverification\b/i.test(part) ? /\b(?:check|verify|confirm|status)\b/i
        : /\bretention\b/i.test(part) ? /\b(?:keep|retention|retained)\b/i : undefined;
      if (!relevant) return;
      groups.push(lines.filter(l => normalize(plainTitle(l.title)) === scope[0] && relevant.test(l.text)).map(l => l.line));
    }
  }
  if (groups.length > 1 && groups.length <= maxSelections) return groups;
}
