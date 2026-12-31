import { numericPlan } from './quantities.js';
import { mixedLookup, type LookupMode } from '../shared/lookup.js';

import { contextualQuery, questionComponents } from './grounding.js';
import { ellipticalFollow } from './claim-evidence.js';
import type { AnswerStyle } from '../shared/answer-style.js';

const month = 'January|February|March|April|May|June|July|August|September|October|November|December';
const notName = new RegExp('^(?:' + month + '|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|Why|How|What|When|Where|Who|Which|Yes|Not|Then|Now|Next|Else|More|That|This|These|Those|They)$', 'i');
const lead = '(?:(?:[Aa]nd|[Ss]o|[Tt]hen|[Nn]ow) (?:(?:what|how) about )?|(?:[Ww]hat|[Hh]ow) about )';
const monthFollow = new RegExp('^' + lead + '(?:in |for |during )?(' + month + ')(?: ((?:19|20)\\d\\d))?[?.!]*$', 'i');
const nameFollow = new RegExp('^' + lead + '(?:at |for |in |of )?(\\p{Lu}\\p{Ll}{2,})[?.!]*$', 'u');
const itFollow = /^(?:and )?how many [\p{L} -]{2,40}? did (it) [a-z]+\b[^?!;\n]*[?.!]*$/iu;

// "What about March?" and "And Beryl?" change one value in the question before. Substitute it only when
// that question holds exactly one such value, so the exact routes can read the complete question.
function replaceOneSlot(question: string, previous: string) {
  const q = question.trim();
  if (/[\n;]|[?!.]\s+\S/.test(previous.trim()) || /\b(?:compare|contrast|versus|vs|between|both)\b/i.test(previous)) return;
  const asked = monthFollow.exec(q);
  if (asked) {
    const months = [...previous.matchAll(new RegExp('\\b(?:' + month + ')\\b', 'g'))];
    const years = previous.match(/\b(?:19|20)\d\d\b/g) ?? [];
    if (months.length !== 1 || years.length > 1 || (asked[2] && !years.length)) return;
    const next = asked[1][0].toUpperCase() + asked[1].slice(1).toLowerCase();
    const resolved = previous.replace(months[0][0], next);
    return asked[2] && years[0] ? resolved.replace(years[0], asked[2]) : resolved;
  }
  // The first word is capitalized by position, so it never counts as a name.
  const names = [...previous.matchAll(/(?<=\s)\p{Lu}\p{Ll}{2,}\b/gu)].map(match => match[0]).filter(name => !notName.test(name));
  if (names.length !== 1) return;
  const name = nameFollow.exec(q)?.[1];
  if (name && !notName.test(name)) return previous.replace(new RegExp('(?<=\\s)' + names[0] + '\\b', 'u'), name);
  const others = q.match(/(?<=\s)\p{Lu}\p{Ll}{2,}\b/gu)?.filter(word => !notName.test(word)) ?? [];
  if (itFollow.test(q) && !others.length && q.match(/\bit\b/gi)?.length === 1) return q.replace(/\bit\b/i, names[0]);
}

export function planDocumentQuestion(original: string, history: string[], style: AnswerStyle) {
  const previous = history.at(-1);
  // Reuse a single explicitly named subject only inside private retrieval.
  const subject = /^(?:who owns|when does) ([\p{L}\d_-]+(?: [\p{L}\d_-]+){0,3}?)(?: deploy)?[?.!]*$/iu.exec(previous ?? '')?.[1];
  const follow = /^(?:and )?(?:when does it deploy|what is its (timeout|quota|schedule|retry limit))[?.!]*$/i.exec(original);

  const other = /^what about the other one[?.!]*$/i.test(original);
  // Earlier follow-ups are stored as typed, so replay them to find the full question they stood for.
  const full = history.reduce<string | undefined>((base, asked) => (base && replaceOneSlot(asked, base)) ?? asked, undefined);
  let resolved = (full && replaceOneSlot(original, full)) ?? contextualQuery(original, previous);
  // A short personal pronoun can refer to the answer to a prior identity
  // question. Retrieve afresh using only the user's words, never the reply.
  const personFollow = /^(?:and )?(?:what|why|where|when|how|which)\b[^?!;\n]{0,40}\b(?:did|does|do|was|were|is|are|has|have|would) (?:he|she|they)\b/i.test(original);
  if (personFollow && previous && /^who\b/i.test(previous) && !/\b(?:and|or|both)\b/i.test(previous) && !/[?;]\s*\S/.test(previous)) {
    resolved = original + '\nPrevious topic: ' + previous.slice(0, 350);
  }
  if (follow && subject && !/\b(?:and|or|both|it|they|the|this|that)\b/i.test(subject)) {
    resolved = 'What is '+subject+' '+(follow[1] ?? 'schedule')+'?';
  }
  const priorYear=/^(?:and )?(?:what about |how about )?(?:the )?(?:previous|prior) year[?.!]*$/i;
  // Substitute a period only for a single explicit annual lookup. Never
  // infer the field from a generated answer or a multi-period comparison.
  const period = /^(?:and )?(?:what did (?:it|they) spend on that in |(?:what|how) about (?:that in )?)(?:fiscal (?:year )?|FY\s*)?((?:19|20)\d\d)[?.!]*$/i;
  const annual = /^(?:what (?:was|were|is)|how much was) (?:the )?([\p{L} -]+?) (?:in|for) ((?:fiscal year |FY\s*|year )?)((?:19|20)\d\d)[?.!]*$/iu;
  const target = period.exec(original);
  const change = /^(?:and )?(?:how much did (?:it|that) (?:increase|decrease|change)|what was the change)[?.!]*$/i.test(original);
  const parent = previous && period.test(previous) ? history.at(-2) : previous;
  const anchor = annual.exec(parent ?? '');
  const lastPeriod = period.exec(previous ?? '')?.[1];
  const ambiguous = Boolean((target || change) && (!anchor || (change && (!lastPeriod || anchor[3]===lastPeriod))));
  if (!ambiguous && anchor) {
    if (change) resolved = 'What is the change in '+anchor[1]+' from '+anchor[3]+' to '+lastPeriod+'?';
    if (target) resolved = parent!.replace(anchor[3],target[1]);
  }
  if (/^compare (?:that|it) with the previous (?:company|organization)[?.!]*$/i.test(original))
    return {original,resolved:original,style,tool:'documents' as const,complexity:'fast' as const,requirements:[],needsClarification:true};
  if (previous && /^(?:and )?at what [\w -]{2,45}\??$/i.test(original))
    resolved=original+'\nPrevious topic: '+previous.slice(0,250);
  if(priorYear.test(original)){
    let offset=1;
    while(offset<=history.length && priorYear.test(history.at(-offset)!))offset++;
    const anchor=history.at(-offset);
    const years=anchor?.match(/\b(?:19|20)\d{2}\b/g)??[];
    if(anchor && years.length===1 && Number(years[0])-offset>=1900)
      resolved=anchor.replace(years[0],String(Number(years[0])-offset));
    else return {original,resolved:original,style,tool:'documents' as const,complexity:'fast' as const,requirements:[],needsClarification:true};
  }
  if(previous && /^where does it say that[?.!]*$/i.test(original)) resolved=previous;
  if (other && previous) {
    // Resolve only an explicit pair in a recent user question. Never source
    // new context from previous model output or evidence snapshots.
    const pair = history.slice(-4, -1).reverse()
      .filter(question => /^compare\s/i.test(question.trim())).map(questionComponents).find(parts => parts.length === 2);
    if (pair) {
      const shared = pair[0].toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(term =>
        pair[1].toLowerCase().match(/[\p{L}\p{N}]+/gu)?.includes(term)) ?? [];
      const distinguishes = pair.map(part => (part.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter(term => !shared.includes(term)));
      const tokens: string[] = previous.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const [left, right] = distinguishes.map(terms => terms.length > 0 && terms.every(term => tokens.includes(term)));
      // A pair of entities alone does not establish which attribute was selected.
      const fields = shared.filter(term => !['the', 'of', 'a', 'an'].includes(term));
      if (left !== right && fields.every(term => tokens.includes(term))) resolved = 'What is ' + pair[left ? 1 : 0] + '?';
    }
  }
  // Carry the user's subject only across explicit backward references.
  // A relative year also needs a matching field and a single prior period.
  if (previous && resolved === original && !/[?;]\s*\S/.test(previous) &&
      !/\b(?:new topic|changing topics?|unrelated|switch(?:ing)? to)\b/i.test(original)) {
    const earlier = /^(?:and )?.*\bthat ([\p{L} -]+?) (?:one year earlier|the year before)\??$/iu.exec(original);
    const fields = earlier?.[1].toLowerCase().split(/\s+/);
    const periods = previous.match(/\b(?:19|20)\d\d\b/g) ?? [];
    if (fields && fields.length >= 2 && periods.length === 1 && Number(periods[0]) > 1900 &&
        fields.every(field => previous.toLowerCase().split(/\W+/).some(t => t === field || t === field+'s' || t === field+'es')))
      resolved = previous.replace(periods[0],String(Number(periods[0])-1));
    else if (/^(?:does|do|is|are) their /i.test(original) || /\b(?:after that|from that|than that|(?:was|is|did) that[?.!]*$|in that example|those \w+|is that,|does that \w+|did they want)\b/i.test(original))
      resolved = original + '\nPrevious topic: ' + previous.slice(0,350);
  }
  // Resolve relative periods only when there is one period to advance.
  if (previous && !/[?;]\s*\S/.test(previous) && !/\b(?:new topic|unrelated|switching)\b/i.test(original)) {
    const quarter = [...previous.matchAll(/\bQ([1-4]) ((?:19|20)\d\d)\b/gi)];
    const relative = /^(?:and )?(?:the )?(next|previous) quarter(?: for (?:that|the) same \w+)?[?.!]*$/i.exec(original);
    if(relative && quarter.length===1 && (previous.match(/\bQ[1-4]\b/gi)??[]).length===1){
      const [,num,year]=quarter[0];
      const target=Number(year)*4+Number(num)-1+(relative[1].toLowerCase()==='next'?1:-1);
      resolved=previous.replace(quarter[0][0],'Q'+(target%4+1)+' '+Math.floor(target/4));
    } else if (resolved===original && /^(?:and )?(?:why (?:did|do) they|was that|what if it|what (?:time|value) does (?:it|[A-Z])|what should I do (?:about|with) it|when is the next|on \w+days?\b|can I .*the next day)\b/i.test(original)) {
      resolved=original+'\nPrevious topic: '+previous.slice(0,350);
    }
  }
  // "How long is the wait?" names no subject of its own. Inside a conversation it continues the
  // previous question, so search with both instead of matching any file that mentions a wait.
  if (previous && resolved === original && ellipticalFollow(original) && !/[?;]\s*\S/.test(previous))
    resolved = original + '\nPrevious topic: ' + previous.slice(0, 350);
  const correction = /^actually,?\s+(who owns .+|what is .+|when does .+)$/i.exec(original);
  const codes=previous?.match(/\b[A-Z]+-?\d+\b/g);
  if(codes?.length===1 && /\b(?:alarm|code|error|fault)\b/i.test(previous!) && /\b(?:it|this)\b/i.test(original) && /\breset\b/i.test(original))
    resolved='For '+codes[0]+', '+original;
  const weekday=/^(?:what|how) about (?:on )?((?:mon|tues|wednes|thurs|fri|satur|sun)day)s?[?.!]*$/i.exec(original);
  if(weekday && previous && /\b(?:when|time)\b/i.test(previous) && !/\b\w+days?\b/i.test(previous))
    resolved='On '+weekday[1]+', '+previous.slice(0,350);
  if (correction) resolved = correction[1];
  // A schedule or owner does not establish a duration. Ask for the
  // activity when this reference follows multiple independent facts.
  const vagueDuration = /^how long does (?:it|that) take[?.!]*$/i.test(original)
    && previous && questionComponents(previous).length > 1;
  const clean = resolved.replace(/\s+(?:as|in|using) (?:an? )?(?:markdown table|table|checklist|outline|bullet points?)[?.!]*$/i, '');
  const parts = questionComponents(clean.split('\n')[0]);
  const owner = /^who owns (.+?)[?.!]*$/i.exec(parts[0] ?? '')?.[1];
  if (owner) {
    for (let index = 1; index < parts.length; index++) {
      parts[index] = parts[index].replace(/\bdoes it deploy\b/i, 'does ' + owner + ' deploy');
    }
  }
  return {
    original, resolved, style, tool: 'documents' as const,
    complexity: parts.length > 1 || /\bby how many\b/i.test(original) ? 'reasoning' as const : 'fast' as const,
    requirements: parts,
    needsClarification: Boolean(vagueDuration) || ambiguous || Boolean(follow && resolved === original) || (other && resolved === original),
  };
}

type Task = { id: string; tool: 'retrieve' | 'calculate' | 'web' | 'location' | 'combine'; dependsOn: string[] };

// An explicit separator confines external traffic to the public clause.
export function executionPlan(question: string, mode: LookupMode) {
  const split = mixedLookup(question, mode);
  const document = split?.document ?? question;
  const external = split?.external;
  const numeric = numericPlan(document);
  const parts = numeric?.parts ?? questionComponents(document);
  const tasks: Task[] = (parts.length ? parts : [document]).map((_, i) => ({ id: 'source' + i, tool: 'retrieve', dependsOn: [] }));
  if (numeric) tasks.push({ id: 'result', tool: 'calculate', dependsOn: tasks.map(task => task.id) });
  if (external) {
    tasks.push({ id: 'public', tool: external.kind, dependsOn: [] });
    tasks.push({ id: 'answer', tool: 'combine', dependsOn: numeric ? ['result', 'public'] : tasks.map(task => task.id) });
  }
  return { tasks, document, external, numeric, mixed: Boolean(split) };
}
