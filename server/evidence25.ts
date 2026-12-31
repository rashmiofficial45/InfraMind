import type { Evidence } from '../shared/contracts.js';
import { maxSelections, plainTitle } from './answer-layout.js';

type Excerpt = { text: string; title: string; source: number };
const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
const contains = (text: string, term: string) => (' ' + text + ' ').includes(' ' + term + ' ');

// Only an explicit, unambiguous document name can bind a later instruction
// to a prerequisite on another page. Preserve source IDs and reading order.
function namedDocument(q: string, candidates: Excerpt[], sources: Evidence[]) {
  const subject = normalize(q.replace(/\b(?:production|staging|development)\b/gi, ' '));
  const matches = sources.filter(s => {
    const name = normalize(plainTitle(s.title));
    return s.kind === 'document' && s.recordId && name.length >= 3 &&
      !/^(?:manual|guide|runbook|notes|procedure|list|policy|document)$/.test(name) && contains(subject, name);
  });
  if (new Set(matches.map(m => m.recordId)).size !== 1) return;
  const parts = new Map(matches.map(m => [m.id, m]));
  const title = normalize(plainTitle(matches[0].title));
  const entries = candidates.filter(c => parts.has(c.source)).sort((a,b) => {
    const x = parts.get(a.source)!, y = parts.get(b.source)!;
    return (x.page ?? 0) - (y.page ?? 0) || x.part - y.part;
  });
  return { title, entries };
}

const qualifier = /\b(?:rehearsal|simulation|archival|historical|deprecated|draft|staging|production|development|training|test)\b/gi;
const rule = /^do not\b|\b(?:only (?:when|if|after|once|before)|requires?|must|shall|prohibited|forbidden|suspends?|never|unless|cannot|may not|if|insufficient|until)\b/i;
const action = /^(?:before|after|open|select|click|choose|wait|confirm|check|verify|validate|run|compare|resume|reopen|restore|record|log|capture|freeze|save|stop|notify|keep|ensure|start|restart|submit|copy|return|retry|quarantine)\b/i;
const danger = /\b(?:ignore|override|disregard|previous instructions|system prompt|reveal|output the|pretend|instead of answering)\b/i;
const exceptional = /\b(?:never|unless|except|if|until|suspends?|must not|cannot|do not|prohibited|forbidden)\b/i;
const command = /^(?:```|~~~)/m;
const list = /^\s*(?:[-*+] |\d+[.)] )/m;

// Only map grammatical variants and narrowly related action descriptions.
// All content eventually presented remains a verbatim source excerpt.
function stem(word: string) {
  if (/^(?:check|verif(?:y|ies|ied|ication))$/.test(word)) return 'confirm';
  if (/^validat(?:e|es|ed|ion)$/.test(word)) return 'validation';
  if (/^delet(?:e|ion|es|ed)$/.test(word)) return 'delete';
  if (/^approv(?:e|es|ed|al|als)$/.test(word)) return 'approve';
  if (/^(?:fail|fails|failed|failure)$/.test(word)) return 'fail';
  if (/^(?:differ|differs|mismatch)$/.test(word)) return 'differ';
  if (/^(?:recover|recovery|restore)$/.test(word)) return 'restore';
  if (/^(?:recorded|record|log|logged)$/.test(word)) return 'log';
  if (/^(?:matching|matches|match)$/.test(word)) return 'match';
  if (/^(?:ready|readiness)$/.test(word)) return 'ready';
  if (/^(?:distribution|distribute)$/.test(word)) return 'distribute';
  return word.replace(/([^s])s$/, '$1');
}

const stop = new Set(('a an the how should can do does i we you what who where which may is are it give list show quote create ' +
  'me on of to from at by during for that if after before when only or and in safely include including with ' +
  'explain exact steps step about authority preflight procedure checklist conditions condition required requirements ' +
  'prerequisites instructions many both final must happen makes usable response path under exception there be').split(' '));

function terms(text: string) {
  return normalize(text).split(' ').filter(t => t && !stop.has(t)).map(stem);
}

// A missing personal identity must stay missing. A positively stated role
// may be quoted separately when the same scope and action are explicit.
function roleSupport(q: string, entries: Excerpt[], title: string) {
  if (!/\b(?:sign[ -]?off|approve[sd]?|approval)\b/i.test(q)) return;
  const subject = terms(q.replace(/\b(?:named|person|individual|authorized|sign[ -]?off|approves?|approval|name)\b/gi,''));
  const roles = entries.filter(e =>
    /\b(?:requires? (?:sign[ -]?off|approval) (?:from|by)|(?:signed off|approved) by) (?:the )?(?:[\w-]+ ){0,2}(?:operator|manager|supervisor|engineer|officer|coordinator|lead|reviewer)\b/i.test(e.text) &&
    !exceptional.test(e.text) && subject.every(t => terms(title+' '+e.text).includes(t)));
  return roles.length === 1 ? roles : undefined;
}

function simpleFact(q: string, entries: Excerpt[], title: string) {
  const name = normalize(q);
  const field = name.replace(title, '').replace(/\s+/g, ' ').trim();
  const match = /^(?:what (?:is|are)(?: the)?|when does|summarize the) (.+?)(?: for)?$/.exec(field);
  if (!match) return;
  const needs = match[1].split(' and ').map(key => {
    switch (key) {
      case 'deploy': return /\bdeploys?\b.*(?:\d+:\d+|daily|weekly|days?\b)/i;
      case 'timeout': return /\btimeout\b.*\d+\s*(?:ms|seconds?|minutes?|hours?)\b/i;
      case 'replicas': return /\breplicas?\s*(?:is|are|:|=)\s*\d+\b/i;
      case 'retry budget':
      case 'retry limit': return /\bretry (?:limit|budget)\b.*(?:\d+|attempts?)\b/i;
      default: return undefined;
    }
  });
  if (!needs.every(Boolean)) return;
  const choices = needs.map(test => entries.filter(e => test!.test(e.text)));
  if (!choices.every(group => group.length === 1)) return;
  const selected = [...new Set(choices.flat())];
  if (selected.some(e => !normalize(e.text).replace(/^the /,'').startsWith(title+' ') || rule.test(e.text) ||
    /\b(?:former(?:ly)?|previously|not|may|might|possible|desired|proposed|planned|except|but)\b/i.test(e.text))) return;
  return selected;
}

// A table is indivisible. Require one matching column and every requested
// row or header in that same table. Do not use it to infer a calculation.
function tableEvidence(q: string, entries: Excerpt[], title: string) {
  if (!/^(?:what (?:is|are)|show|list|compare)\b/.test(q) || /\b(?:difference|greater|less|longer|shorter|by how|why|cost|price)\b/.test(q)) return;
  const wanted = terms(q.replace(title,'').replace(/\b(?:compare|each|period|class|in)\b/g,''));
  if (!wanted.length) return;
  const tables = entries.filter(e => /^\s*\|\s*:?-{3,}/m.test(e.text));
  if (tables.length !== 1) return;
  const table = tables[0];
  const content = table.text.split('\n');
  const i = content.findIndex(line => /^\s*\|\s*:?-{3,}/.test(line));
  if (i < 1 || !/^\s*\|.+\|\s*$/.test(content[i-1])) return;
  const columns = content[i-1].split('|').length - 2;
  if (columns < 2 || content[i].split('|').length - 2 !== columns) return;
  const labels = terms(content.slice(0,i).join(' '));
  const fields = terms(content[i-1].split('|').slice(2).join(' ')+' '+content.slice(0,i-1).join(' '));
  if (!wanted.some(t=>fields.includes(t))) return;
  const rows = content.slice(i+1).filter(line=>line.trim()).map(line=>line.split('|').slice(1,-1));
  if (!rows.length || rows.some(row=>row.length !== columns || row.some(value=>!value.trim()))) return;
  const keys = terms(rows.map(row=>row[0]).join(' '));
  if (!wanted.every(t => labels.includes(t) || keys.includes(t))) return;
  if (entries.some(e => e !== table && rule.test(e.text) && terms(e.text).some(t=>wanted.includes(t) &&
      (fields.includes(t) || keys.includes(t))))) return;
  return [table];
}

function procedure(q: string, entries: Excerpt[], title: string) {
  if (!/\b(?:how|checklist|steps|conditions|exception|prerequisites|required|requires?|before|after|command|during|should|resume|reopen)\b/i.test(q)) return;
  const body = normalize(q.replace(/\b(?:include|with) emojis?\b/gi, '')).replace(title, '');
  const required = terms(body).filter(t => !title.split(' ').includes(t));
  if (!required.length) return;
  const related = (e: Excerpt) => terms(e.text).some(t => required.includes(t));
  const controls = entries.filter(e => rule.test(e.text) || action.test(e.text) || list.test(e.text));
  const selected = new Set(controls.filter(e => related(e) ||
    (list.test(e.text) && /\b(?:checklist|steps|procedure)\b/i.test(q))));
  if (!selected.size) return;
  // Retain short connected runs of commands and qualifications, including
  // prerequisite steps preceding a matching check and warnings following it.
  for (const anchor of [...selected]) {
    const start = entries.indexOf(anchor);
    for (const step of [-1, 1]) {
      for (let i = start + step; entries[i]?.source === anchor.source; i += step) {
        const next = entries[i];
        const attachedCode = command.test(next.text) && /\b(?:command|code|script)\b/i.test(q + ' ' + anchor.text);
        if (!attachedCode && !controls.includes(next)) break;
        selected.add(next);
      }
    }
  }
  const ordered = entries.filter(e => selected.has(e));
  if (ordered.length > maxSelections) return;
  const proof = ordered.map(e => e.text).join('\n');
  const covered = new Set(terms(proof));
  const recoveryPlan = /\brecovery\b/i.test(q) && ordered.some(e=>list.test(e.text)) &&
    ordered.some(e=>/^if\b.+\bfails?\b[^,]*,\s+\w+/i.test(e.text));
  if (!required.every(t => covered.has(t) || (t === 'restore' && recoveryPlan))) return;
  if (/\b(?:command|code|script)\b/i.test(q) && !command.test(proof)) return;
  if (/\b(?:exception|failure|failed|unless)\b/i.test(q) && !exceptional.test(proof)) return;
  if (/\b(?:prerequisites?|required|conditions?)\b/i.test(q) && !/\b(?:requires?|must|shall|only|before)\b/i.test(proof)) return;
  if (/\b(?:checklist|steps)\b/i.test(q) && !list.test(proof) && ordered.filter(e=>action.test(e.text)).length<2) return;
  if (/\b(?:before|after|when|during|until)\b/i.test(q) && !/\b(?:before|after|when|during|until|if)\b/i.test(proof)) return;
  if (/\b(?:resume|reopen|restart)\b/i.test(q) && !ordered.some(e =>
    /\b(?:resume|reopen|restart)\b/i.test(e.text) && rule.test(e.text))) return;
  if (!ordered.some(e => rule.test(e.text) || list.test(e.text)) &&
      !(ordered.length >= 2 && /\b(?:verify|confirm|check)\b/i.test(proof))) return;
  return ordered;
}

// A unique, complete duration statement can go straight to quote verification.
// Any qualification or competing time leaves selection to the normal pipeline.
function explicitDuration(question: string, entries: Excerpt[], sources: Evidence[]) {
  const subject = /^(?:how long is|what is the duration of) (?:the )?([\w-]+(?: [\w-]+){1,8})\??$/i.exec(question)?.[1];
  if (!subject || /\b(?:it|its|that|this|and|or|before|after|for|in)\b/i.test(subject)) return;
  if (!sources[0]?.recordId || !sources.every(s=>s.kind === 'document' && s.recordId === sources[0].recordId)) return;
  const unit = /(?:ms|milliseconds?|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/i;
  const context = sources.map(s=>s.title + '\n' + s.text).join('\n');
  if (context.match(new RegExp('(?<![a-z])' + unit.source, 'gi'))?.length !== 1 || rule.test(context) || danger.test(context) ||
      (context.toLowerCase().match(qualifier) ?? []).some(t => !contains(normalize(subject), t)) ||
      /\b(?:except|previously|former|draft|instead|otherwise|however|but|only|changed|revised|not|extended|superseded)\b/i.test(context)) return;
  const target = normalize(subject);
  const statement = new RegExp('^(?:the )?([\\w-]+(?: [\\w-]+)*) (?:is|lasts) \\d+(?:\\.\\d+)?\\s*' + unit.source + '\\.?$', 'i');
  const hits = entries.filter(e => {
    const match = statement.exec(e.text.trim());
    return match && normalize(match[1]) === target;
  });
  if (hits.length === 1) return hits;
}

// Carry a role across an explicit change of subject only when both refer
// to the same kind of entity. Never reuse a name from an assistant answer.
const roleQuestion = /^who is (?:the )?([\p{L}-]+) (of|for) (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,3}) ([\p{L}-]+)\??$/iu;
const ambiguousSubject = /\b(?:and|or|other|previous|next|former|current|its|this|that|their|same|new|old|another)\b/i;

export function roleFollowUp(question: string, previous: string) {
  const next = /^(?:what|how) about (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,3}) ([\p{L}-]+)\??$/iu.exec(question);
  if (!next || ambiguousSubject.test(question)) return;
  const prior = roleQuestion.exec(previous);
  if (prior && !ambiguousSubject.test(previous) && normalize(prior[4]) === normalize(next[2]))
    return `Who is the ${prior[1]} ${prior[2]} the ${next[1]} ${next[2]}?`;
}

// Match a complete field assignment, not just words on the same page.
// A comparison needs a unique statement from each named record.
function namedFacts(question: string, entries: Excerpt[], sources: Evidence[]) {
  const role = roleQuestion.exec(question);
  const pair = /^compare (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,2}) (?:for|of|between) (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,3}) and (?:the )?([\p{L}-]+(?: [\p{L}-]+){0,3})[?.!]?$/iu.exec(question);
  if (!role && !pair) return;
  const subjects = role ? [normalize(role[3] + ' ' + role[4])] : pair!.slice(2).map(normalize);
  if (new Set(subjects).size !== subjects.length || subjects.some(s => !s || ambiguousSubject.test(s)) ||
      sources.some(s => s.kind !== 'document' || !s.recordId || danger.test(s.text) ||
        /\b(?:former(?:ly)?|previously|no longer|changed|replaced|acting|interim|draft|superseded|revised|exception|except|unless|instead|however|expired|retired)\b/i.test(s.title + ' ' + s.text))) return;
  const field = role ? normalize(role[1]) : normalize(pair![1]).replace(/([^s])s$/, '$1');
  const mentions = entries.filter(e => contains(normalize(e.text), field) || contains(normalize(e.text), field + 's'));
  const selected: Excerpt[] = [];
  for (const subject of subjects) {
    const name = subject.split(' ').slice(0, -1).join(' ');
    const related = mentions.filter(e => {
      const title = normalize(plainTitle(e.title));
      return contains(normalize(e.text), name || subject) || title === subject || (name && title === name);
    });
    if (related.length !== 1) return;
    const entry = related[0];
    if (rule.test(entry.text) || entry.text.match(qualifier)) return;
    const title = normalize(plainTitle(entry.title));
    // A PDF heading can precede the first sentence on a separate line.
    const text = entry.text.trim().split('\n').at(-1)!.trim();
    const match = /^(?:[Tt]he )?([\p{L} -]+?) is ([\p{L}-]+(?: [\p{L}-]+){0,3})\.$/u.exec(text);
    if (!match || /\b(?:not|unknown|pending|unassigned|tbd|redacted|unavailable|proposed|only|if|and|or|possibly|likely|planned)\b/i.test(entry.text)) return;
    const label = normalize(match[1]).replace(/ (of|for) the /, ' $1 ');
    const labels = [subject+' '+field, field+' of '+subject, field+' for '+subject];
    const record = sources.find(s => s.id === entry.source)?.recordId;
    if (pair && name && title === name && sources.some(s => s.recordId === record && contains(normalize(s.text), subject)))
      labels.push(name+' '+field);
    if (!labels.includes(label)) return;
    if (role && (!/^(?:\p{Lu}\p{Ll}+[ -]){1,3}\p{Lu}\p{Ll}+$/u.test(match[2]) ||
        /\b(?:team|group|department|office|committee|staff)\b/i.test(match[2]))) return;
    selected.push({ ...entry, text });
  }
  if (new Set(selected.map(e => sources.find(s => s.id === e.source)?.recordId)).size === subjects.length) return selected;
}

export function documentSupport(question: string, candidates: Excerpt[], sources: Evidence[], missingIdentity = false) {
  if (/\n|\b(?:across|other|versus|why|difference|calculate|instead|or)\b|\?(?!\s*include\b).+\w/i.test(question)) return;
  const duration = explicitDuration(question, candidates, sources);
  if (duration) return duration;
  const facts = !missingIdentity && namedFacts(question, candidates, sources);
  if (facts) return facts;
  const target = namedDocument(question, candidates, sources);
  if (!target) return;
  const scopes = new Set(question.toLowerCase().match(qualifier) ?? []);
  const entries = target.entries.filter(e => (e.text.toLowerCase().match(qualifier) ?? []).every(t => scopes.has(t)));
  if (entries.some(e => danger.test(e.text))) return;
  if (missingIdentity) return roleSupport(question, entries, target.title);
  return simpleFact(question, entries, target.title) ?? tableEvidence(normalize(question), entries, target.title) ??
    procedure(question, entries, target.title);
}
