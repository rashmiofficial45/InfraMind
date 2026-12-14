import { numericPlan } from './quantities.js';
import { mixedLookup, type LookupMode } from '../shared/lookup.js';

import { contextualQuery, questionComponents } from './grounding.js';
import type { AnswerStyle } from '../shared/answer-style.js';

export function planDocumentQuestion(original: string, history: string[], style: AnswerStyle) {
  const previous = history.at(-1);
  // Reuse a single explicitly named subject only inside private retrieval.
  const subject = /^(?:who owns|when does) ([\p{L}\d_-]+(?: [\p{L}\d_-]+){0,3}?)(?: deploy)?[?.!]*$/iu.exec(previous ?? '')?.[1];
  const follow = /^(?:and )?(?:when does it deploy|what is its (timeout|quota|schedule|retry limit))[?.!]*$/i.exec(original);

  const other = /^what about the other one[?.!]*$/i.test(original);
  let resolved = contextualQuery(original, previous);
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
  const correction = /^actually,?\s+(who owns .+|what is .+|when does .+)$/i.exec(original);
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
    needsClarification: Boolean(vagueDuration) || Boolean(follow && resolved === original) || (other && resolved === original),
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
