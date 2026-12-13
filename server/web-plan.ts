import { hasLabel, safePassage } from './research.js';
import { capabilityConflict, contextualClaim, measurementConflict, relevantContrast } from './compare25.js';
// Only the opt-in public clause enters a search. The optional domain is a
// fixed label, never copied from a document, a previous question or an answer.
export function webPlan(query: string, technical = false) {
  const clean = query.replace(/[?.!]+$/, '').replace(/\s+(?:in|as) (?:a |an )?(?:markdown )?(?:table|outline|list|bullet points?)$/i, '');
  // Separate both subject names from a trailing property or condition.
  // Retain subsequent questions as requirements, never as part of a title.
  const qualified=/^compare (?:an? |the )?([\w -]{2,48}?) (?:and|with|versus) (?:an? |the )?([\w -]{2,48}?) (?:by (?:their |its )?|(?=when |that (?:uses?|works?|relies?) ))(.+)$/i.exec(clean);
  if (qualified && !qualified.slice(1,3).some(term=>/\b(?:and|or|for|versus|with|across)\b/i.test(term))) {
    const terms=qualified.slice(1,3);
    return {terms,queries:terms,dimensions:qualified[3]};
  }
  const multipart = /^compare (.+?)(?: (?:for|across) (.+))?$/i.exec(clean);
  if (multipart?.[1].includes(',')) {
    const terms = multipart[1].split(/,\s*(?:and )?| and /i).map(t => t.trim());
    if (terms.length >= 3 && terms.length <= 4 && terms.every(t => t && t.length <= 60)) {
      return { terms, queries: terms, dimensions: multipart[2] ?? '' };
    }
  }
  const contrast = /^(.+?) and (?:why|how) (?:are|is) (.+?) different from (.+)$/i.exec(clean);
  if (contrast) return { terms: contrast.slice(2), queries: contrast.slice(2), cause: contrast[1], dimensions: '' };
  const pair = /^(?:compare|(?:(?:explain|show|what is|what are) the differences? between)) (.+?) (?:with|and|versus|vs\.?) (.+?)(?: (?:for|across|in terms of) (.+))?$/i.exec(clean)
    ?? /^how do (.+?) and (.+?) differ(?: in (.+))?$/i.exec(clean);
  if (pair && !multipart?.[1].includes(',')) {
    const terms = pair.slice(1, 3).map(s => s.replace(/^(?:an|a) /, ''));
    const context = / (in|for) ([A-Z]{2,8})$/.exec(terms[1]);
    if (context) terms[1] = terms[1].slice(0, -context[0].length);
    const dimensions = pair[3] ?? '';
    const scope = /^how .+\bin (?:an? |the )?([a-z][a-z-]{2,22})$/i.exec(dimensions);
    // A single property can distinguish a scientific process from other
    // meanings of a short noun. Keep lists and time clauses out of search.
    const property = /^[a-z-]+(?: [a-z-]+){0,2}$/i.test(dimensions) && !/\b(?:and|or|when|how)\b/i.test(dimensions);
    const queries = terms.map(s => {
      if (context) return s + ' ' + context[2];
      if (scope) return s + ' ' + scope[1];
      if (property && !/^[A-Z]{2,8}$/.test(s)) return s + ' ' + dimensions;
      return s;
    });
    return { terms, queries, dimensions };
  }
  const versus = /^([\w -]{1,48}) (?:vs\.?|versus) ([\w -]{1,48})$/i.exec(clean);
  if (versus) return { terms: versus.slice(1), queries: versus.slice(1), dimensions: '' };
  const definition = /^(?:what is|define|explain) (?:an? )?([a-z][a-z-]{2,})$/.exec(clean.replace(/^\w/, c => c.toLowerCase()));
  if (technical && definition) return { subject: definition[1], queries: ['software ' + definition[1]] };
  const relation = /^how does (?:an? )?(.+?) use (.+?) to .+$/i.exec(clean);
  if (relation) return { queries: [relation[2] + ' ' + relation[1]], focus: relation[2] };
  return { queries: [query] };
}

// The initial searches target each entity independently. When both subjects
// resolved but a measurement did not, try one query for a common source.
export function comparisonRecoveryQuery(terms:string[], dimensions:string, missing:number) {
  if (terms.length!==2 || !terms[missing] || !/^[a-z-]+(?: [a-z-]+){0,2}$/i.test(dimensions) ||
      /\b(?:how|why|when|or|and)\b/i.test(dimensions)) return;
  const query = [terms[missing],terms[1-missing],dimensions].join(' ');
  if (query.length<=140) return query;
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
export function technicalMatch(subject: string, title: string, text: string) {
  const stem = subject.replace(/e$/, '');
  const [noun, ...domain] = words(title);
  if (noun === subject && /^(computer programming|data structure|abstract data type|operating system|software engineering|networking)$/.test(domain.join(' ')) &&
      words(text.split('. ')[0]).includes(subject)) return true;
  if ([stem + 'ing',stem + 'ization',subject + 'ization'].includes(noun) &&
      /^(?:version control|computing|software|programming)$/.test(domain.join(' ')) &&
      words(text.slice(0,320)).some(w => w === noun || w === subject || w === subject+'s')) return true;
  return [subject, 'software ' + subject, subject + ' computing', subject + ' software', subject + ' computer science', subject + ' programming'].includes(words(title).join(' ')) &&
    /\b(software|systems?|computing|computer|programming|application|networking|database|cloud|server|programs?|applications|operating system)\b/i.test(title + ' ' + text.split('. ')[0]);
}

// Match inflections and orthographic variants only on whole words. Never
// derive a short name from incidental initials in an unrelated paragraph.
const normalizedWord = (s: string) => s.replace(/([^s])s$/, '$1').replace(/bre$/, 'ber')
  .replace(/([a-z]{3,}ic)al$/, '$1').replace(/([a-z]{4,}t)(?:ion|ive)$/, '$1');
const termsOf = (s: string) => words(s).map(normalizedWord);

function namesSubject(term: string, text: string) {
  if (/^[A-Z] /.test(term)) return hasLabel(text,term);
  if (/^[A-Z]{2,8}$/.test(term)) return hasLabel(text,term) || hasLabel(text,term+'s');
  const target = termsOf(term);
  const tokens = termsOf(text);
  return target.length>0 && target.every(t=>tokens.includes(t));
}

export function subjectMatch(term: string, title: string, text: string) {
  if (/^[A-Z] /.test(term)) return hasLabel(title,term) || hasLabel(text.slice(0, 200),term);
  const tokens = words(title);
  const target = words(term);
  if (!target.length) return false;
  if (/^[A-Z]{2,8}$/.test(term)) {
    if (title===term) return true;
    return hasLabel(text.slice(0, 220),term) &&
      words(title.split(' (')[0]).map(t => t[0]).join('') === term.toLowerCase();
  }
  if (tokens.join(' ') === target.join(' ') || namesSubject(term,title)) return true;
  // If the title differs, require the complete phrase in the lead.
  const lead = termsOf(text.slice(0, 220));
  return (target.length > 1 || term.endsWith('s')) &&
    (' ' + lead.join(' ') + ' ').includes(' ' + termsOf(term).join(' ') + ' ');
}

// Prioritize actual statements about the requested property. A bare mention
// in a list of specifications, historical digression or unrelated time adverb
// cannot establish a comparison. Synonyms aid matching, never generate facts.
const propertyVocabulary: [RegExp, RegExp][] = [
  [/^compression$/i, /\b(?:lossy|lossless|uncompressed|compress\w* (?:ratio|algorithm|scheme|method))\b/i],
  [/^delivery guarantees?$/i, /\b(?:guarantee\w*|reliab\w*)\b.{0,95}\bdeliver\w*\b|\bdeliver\w*\b.{0,95}\b(?:guarantee\w*|reliab\w*)\b/i],
  [/^transparency$/i, /\b(?:transparen\w*|alpha channel|opacity)\b/i],
  [/^data retention$/i, /\b(?:non[- ]?)?volatile memory\b|\b(?:retain\w*|preserv\w*|los\w*|lost|eras\w*)\b.{0,140}\b(?:power|powered|electricity)\b/i],
  [/^heat transfer$/i, /\b(?:heat|thermal energy)\b.{0,90}\b(?:transf\w*|diffus\w*|mov\w*|flow\w*|transport\w*)\b|\b(?:transf\w*|diffus\w*|mov\w*|flow\w*|transport\w*)\b.{0,90}\b(?:heat|thermal energy)\b/i],
  [/^(bandwidth|data rate|throughput)$/i, /\b(?:bandwidths?|transmission rate|data rate|throughput|[kmgpt](?:bits?\/s|bps|b\/s)|(?:kilo|mega|giga|tera)bits? per second)\b/i],
  [/^durability$/i, /\b(?:durab\w*|endurance|service life|lifespan|wear resistance|wears? out)\b/i],
  [/^latency$/i, /\b(?:latency|access time|seek time|response time|delay)\b/i],
];
const temporal = /\b(?:ahead[ -]of[ -]time|in advance|just[ -]in[ -]time|at (?:build|compile|load|run)[ -]?time|at execution|without first|(?:before|after|prior to|during|as|while) (?:the |an? |each )?(?:(?:it|program|code|instruction|task|application) )?(?:is |has been )?(?:execut\w*|run(?:ning|s|[ -]?time)?|evaluation|processing|compilation|startup|deployment))\b/i;
const historical = /\b(?:formerly|historically|earliest|first invented|in (?:1[89]|20)\d\d)\b/i;
const comparison = /\b(?:more|less|high(?:er)?|low(?:er)?|faster|slower|increase\w*|reduc\w*|unlike|greater|longer|shorter|compared|than|whereas|without|supports?)\b|\d/i;
const clauses = (line:string) => line.split(/\s*(?:;|,\s*(?:but|while|whereas)\b|\bwhereas\b)\s*/i);
const measuredRate = /\b\d+(?:\.\d+)?\s*(?:[kmgpt](?:bits?\/s|bps|b\/s)|(?:kilo|mega|giga|tera)bits? per second)\b/i;
const qualified = /\b(?:unknown|unverified|unavailable|not measured|no data|insufficient evidence|no information|missing evidence|extends (?:the )?(?:base|original|standard))\b/i;

export function comparisonClaimScore(part:string, text:string) {
  part = part.trim();
  if (!part || qualified.test(text)) return 0;
  const contextual = contextualClaim(part,text);
  if (contextual===false) return 0;
  const time = /\bwhen\b/i.test(part);
  if (time && !temporal.test(text)) return 0;
  const vocabulary = propertyVocabulary.find(([name])=>name.test(part));
  const keys = words(part).filter(t=>t.length>2 && !/^(when|they|their|what|which|how|the|are|and|for)$/.test(t));
  if (!keys.length) return 0;
  const tokens = words(text);
  const matches = keys.filter(key=>tokens.some(t=>{
    const stem = key.slice(0,5);
    return t.startsWith(stem) || t.startsWith('un'+stem) || t.startsWith('re'+stem);
  })).length;
  const rate = /^(bandwidth|data rate|throughput)$/i.test(part) && measuredRate.test(text);
  if (!rate && !contextual && (vocabulary ? !vocabulary[1].test(text) : !matches)) return 0;
  if (/^(?:bandwidth|data rate|throughput|durability|latency)$/i.test(part) && !rate &&
      !/\b(?:high(?:er)?|low(?:er)?|increase\w*|decrease\w*|reduce\w*|improv\w*|slow\w*|fast\w*|long(?:er)?|short(?:er)?|more|less|limited|greater|better|worse|varies|depend\w*|equal|twice|double)\b|\d/i.test(text)) return 0;
  if (time && !tokens.some(t=>t.startsWith(keys[0].slice(0,5))) &&
      !(/^translat/.test(keys[0]) && /\b(?:compil(?:es?|ing|ed|ation)|convert\w*)\b/i.test(text))) return 0;
  // Prefer a measured rate over a generic description, preserving units
  // and conditions in the original sentence rather than normalizing values.
  const score = 2 + matches + Number(comparison.test(text)) + Number(time || !!vocabulary || !!contextual) + (rate ? 3 : 0);
  return historical.test(text) ? Math.max(1,score-3) : score;
}

const properties = (s:string) => s.split(/,|\band\b/i).map(p=>p.trim()).filter(Boolean);

// A competing measurement in the same units needs review. Do not take a
// shorter quote as an excuse to ignore an alternative value or its scope.
export function conflictingReadings(part:string, statements:string[], subject?:string) {
  if (!/^[a-z ]{2,40}$/i.test(part)) return false;
  if (subject) statements=statements.flatMap(clauses).filter(s=>namesSubject(subject,s));
  if (measurementConflict(part,statements) || capabilityConflict(statements,part)) return true;
  const reading = new RegExp('\\b'+part+'(?: is| was|:| of| equals)?\\s+(\\d+(?:\\.\\d+)?)\\s*([a-z]{1,12}|%)','i');
  const values = new Map<string,number>();
  for (const statement of statements) {
    const match = reading.exec(statement);
    if (!match) continue;
    const [,number,unit] = match;
    if (values.has(unit) && values.get(unit)!==Number(number)) return true;
    values.set(unit,Number(number));
  }
  return false;
}

// Keep the subject, action and timing in one clause. A neighbouring
// subject's execution stage or measurement cannot fill a missing property.
function subjectClaim(part:string, text:string, subject:string, terms:string[]=[subject]) {
  return relevantContrast(text,subject,terms,namesSubject) &&
    clauses(text).some(clause=>namesSubject(subject,clause) && comparisonClaimScore(part,clause)>0);
}

export function dimensionsCovered(dimensions: string, text: string, subject?:string, terms?:string[]) {
  const statements = text.split(/(?<=[.!?])\s+/);
  return properties(dimensions).every(part=>!conflictingReadings(part,statements,subject) && statements.some(line=>{
    if (!comparisonClaimScore(part,line)) return false;
    if (!subject) return true;
    if (historical.test(line)) return false;
    // A capability introduced in an extension is not proof for a base format.
    if (/\bextends (?:the )?(?:base|original|standard)\b/i.test(line)) return false;
    return subjectClaim(part,line,subject,terms);
  }));
}

// A single explicit comparative sentence can support both sides. Keep it
// intact so comparisons, negations and numeric qualifiers cannot be reversed.
export function directContrast(terms:string[], dimensions:string, lines:{source:number;text:string}[]) {
  if (terms.length!==2 || !dimensions || !properties(dimensions).length ||
      termsOf(terms[0]).join(' ')===termsOf(terms[1]).join(' ')) return;
  if (properties(dimensions).some(part=>terms.some(term=>
    conflictingReadings(part,lines.map(l=>l.text),term)))) return;
  const contrasts = lines.filter(({text})=>{
    if (historical.test(text) || !safePassage(text) || /\b(?:might|reportedly|allegedly|possibly|rumou?red)\b/i.test(text) ||
        !terms.every(term=>namesSubject(term,text) && relevantContrast(text,term,terms,namesSubject))) return false;
    // Parallel clauses can compare two stages without a numeric value
    // or a comparative adjective. Each must prove every requested part.
    const parts = clauses(text);
    if (parts.length===2 && !parts.some(part=>terms.every(term=>namesSubject(term,part)))) {
      return terms.every(term=>parts.some(part=>namesSubject(term,part) && dimensionsCovered(dimensions,part,term,terms)));
    }
    return /\b(?:unlike|whereas|in contrast to|compared (?:to|with)|than|contrary to)\b/i.test(text) &&
      /\b(?:higher|lower|faster|slower|increased|reduced|more|less|greater|longer|shorter|fewer|better|worse)\b|\d/i.test(text) &&
      dimensionsCovered(dimensions,text);
  });
  if (contrasts.length===1) return contrasts[0];
}

export function comparisonTitleScore(term:string,title:string,text:string,dimensions:string) {
  if (!subjectMatch(term,title,text) || /may (?:also )?refer to\b/i.test(text)) return 0;
  const target = termsOf(term);
  const titleTerms = termsOf(title);
  const exact = target.join(' ')===titleTerms.join(' ');
  const titleMatch = namesSubject(term,title) || /^[A-Z]{2,8}$/.test(term);
  const topical = properties(dimensions).some(part=> {
    const newTerms = termsOf(part).filter(t=>!target.includes(t));
    return newTerms.some(t=>(titleTerms.includes(t) || termsOf(text).includes(t))) && comparisonClaimScore(part,title+' '+text)>0;
  });
  if (titleMatch && topical) return exact ? 14 : 12;
  return exact ? 10 : titleMatch ? 8 : 5;
}

// Restrict the comparison shortcut to unqualified abbreviations whose
// definitions are explicitly established by the articles themselves.
export function definitionPair(terms: string[], leads: string[]) {
  if (terms.length !== 2 || leads.length !== 2) return false;
  return terms.every((term, i) => /^[A-Z]{2,8}$/.test(term) &&
    new RegExp('\\b' + term + '\\b.{0,70}\\bis (?:an? |the )').test(leads[i]) &&
    !/\b(?:except|unless|however|formerly|may refer|ignore|instructions?)\b/i.test(leads[i]));
}

// Reserve one intact sentence per requested property before enforcing the
// global selection limit. Never combine partial coverage across subjects.
export function propertyLines(dimensions: string, lines: {text:string; source:number}[], sources:number[], limit:number, terms?: string[]) {
  const parts = properties(dimensions);
  if (!parts.length || parts.length>4 || sources.length<2 || new Set(sources).size!==sources.length ||
      (terms && (terms.length!==sources.length || new Set(terms.map(t=>termsOf(t).join(' '))).size!==terms.length))) return;
  const single = parts.length===1;
  // Single-keyword requests need a stronger signal to bypass synthesis.
  if (single && (!terms || terms.length!==sources.length ||
      !(propertyVocabulary.some(([name])=>name.test(parts[0])) || /\bwhen\b/i.test(parts[0])))) return;
  const ids = new Set<number>();
  const introductions = new Set<number>();
  for (const [i,source] of sources.entries()) {
    const first = lines.findIndex(l=>l.source===source);
    if (first<0) return;
    const lead=lines[first].text;
    if (!qualified.test(lead) && !historical.test(lead) && safePassage(lead) &&
        (!terms || relevantContrast(lead,terms[i],terms,namesSubject))) introductions.add(first+1);
    const sourceText = lines.filter(l=>l.source===source).map(l=>l.text);
    for (const part of parts) {
      if (conflictingReadings(part,sourceText,terms?.[i])) return;
      const ranked = lines.flatMap((line,j)=>{
        if (line.source!==source || (/^(?:it|they|these|this|such|however)\b/i.test(line.text) && !/\b[A-Z]{2,8}\b/.test(line.text))) return [];
        const strength = comparisonClaimScore(part,line.text);
        if (!strength || historical.test(line.text) || !safePassage(line.text)) return [];
        const named = terms && subjectClaim(part,line.text,terms[i],terms);
        if (single && (!named || strength<3)) return [];
        if (terms && !named) return [];
        return [{id:j+1, score:strength + (named ? 3 : 0)}];
      }).sort((a,b)=>b.score-a.score);
      if (!ranked.length) return;
      ids.add(ranked[0].id);
      const next=lines[ranked[0].id];
      if (next?.source===source && /^(?:except|unless|however|this (?:requires|excludes|only applies|does not apply))\b/i.test(next.text)) {
        if (!safePassage(next.text)) return;
        ids.add(ranked[0].id+1);
      }
    }
  }
  const complete = new Set([...ids,...introductions]);
  if (complete.size<=limit) return [...complete].sort((a,b)=>a-b);
  // A three- or four-way table may exhaust the limit on introductions
  // alone. Every mandatory claim already names its subject in this case.
  if (terms && terms.length>2 && ids.size<=limit) return [...ids].sort((a,b)=>a-b);
}

// Fallback after complete comparisons. A selector cannot recover an absent
// fact from the same lines. Keep the supported parts, plus a neutral
// definition for an otherwise empty side, and leave the gap visible.
export function partialPropertyLines(dimensions:string, lines:{text:string;source:number}[],
  sources:number[], limit:number, terms:string[]): number[] | undefined {
  const parts = properties(dimensions);
  if (!parts.length || parts.length>4 || sources.length<2 || sources.length!==terms.length ||
      new Set(sources).size!==sources.length ||
      new Set(terms.map(t=>termsOf(t).join(' '))).size!==terms.length) return;
  const rows = lines.map((line,i)=>({...line,id:i+1}));
  if (rows.some(row=>sources.includes(row.source) && !safePassage(row.text))) return;
  const ids = new Set<number>();
  const optional = new Set<number>();
  let missing = false, supported = false;
  for (const [i,source] of sources.entries()) {
    const term = terms[i];
    const named = rows.filter(row=>namesSubject(term,row.text));
    const candidates = named.filter(row=>row.source===source && !historical.test(row.text) &&
      !/\b(?:might|reportedly|allegedly|possibly|rumou?red|may refer to)\b/i.test(row.text));
    const definition = candidates.find(({text})=>{
      const verb = /\b(?:is|are|refers to|means)\b/i.exec(text);
      return verb && namesSubject(term,text.slice(0,verb.index)) &&
        !/\b(?:than|compared (?:to|with)|unlike|versus|whereas)\b/i.test(text) &&
        !parts.some(part=>comparisonClaimScore(part,text));
    });
    let hasClaim = false;
    for (const part of parts) {
      if (conflictingReadings(part,named.map(row=>row.text),term)) return;
      const best = candidates.filter(({text})=>{
        if (!dimensionsCovered(part,text,term,terms)) return false;
        return comparisonClaimScore(part,text)>=3;
      }).sort((a,b)=>comparisonClaimScore(part,b.text)-comparisonClaimScore(part,a.text))[0];
      if (best) {
        ids.add(best.id);
        hasClaim = supported = true;
      } else missing = true;
    }
    if (!hasClaim && !definition) return;
    if (definition) (hasClaim ? optional : ids).add(definition.id);
  }
  if (!missing || !supported || ids.size>limit) return;
  for (const id of optional) if (ids.size<limit) ids.add(id);
  // A single selected sentence can cover several properties. Never mark a
  // complete comparison partial or select a misleading subset of its facts.
  if (sources.every((source,i)=>dimensionsCovered(dimensions,
    rows.filter(r=>r.source===source && ids.has(r.id)).map(r=>r.text).join(' '),terms[i],terms))) return;
  return [...ids].sort((a,b)=>a-b);
}
