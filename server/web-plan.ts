import { hasLabel } from './research.js';
// Only the opt-in public clause enters a search. The optional domain is a
// fixed label, never copied from a document, a previous question or an answer.
export function webPlan(query: string, technical = false) {
  const clean = query.replace(/[?.!]+$/, '').replace(/\s+(?:in|as) (?:a |an )?(?:markdown )?(?:table|outline|list|bullet points?)$/i, '');
  const multipart = /^compare (.+?)(?: (?:for|across) (.+))?$/i.exec(clean);
  if (multipart?.[1].includes(',')) {
    const terms = multipart[1].split(/,\s*(?:and )?| and /i).map(t => t.trim());
    if (terms.length >= 3 && terms.length <= 4 && terms.every(t => t && t.length <= 60)) {
      return { terms, queries: terms, dimensions: multipart[2] ?? '' };
    }
  }
  const contrast = /^(.+?) and (?:why|how) (?:are|is) (.+?) different from (.+)$/i.exec(clean);
  if (contrast) return { terms: contrast.slice(2), queries: contrast.slice(2), cause: contrast[1], dimensions: '' };
  const pair = /^(?:compare|(?:(?:explain|show|what is) the differences? between)) (.+?) (?:with|and|versus|vs\.?) (.+?)(?: for (.+))?$/i.exec(clean)
    ?? /^how do (.+?) and (.+?) differ(?: in (.+))?$/i.exec(clean);
  if (pair && !multipart?.[1].includes(',')) {
    const terms = pair.slice(1, 3).map(s => s.replace(/^(?:an|a) /, ''));
    const context = / (in|for) ([A-Z]{2,8})$/.exec(terms[1]);
    if (context) terms[1] = terms[1].slice(0, -context[0].length);
    return { terms, queries: terms.map(s => context ? s + ' ' + context[2] : s), dimensions: pair[3] ?? '' };
  }
  const versus = /^([\w -]{1,48}) (?:vs\.?|versus) ([\w -]{1,48})$/i.exec(clean);
  if (versus) return { terms: versus.slice(1), queries: versus.slice(1), dimensions: '' };
  const definition = /^(?:what is|define|explain) (?:an? )?([a-z][a-z-]{2,})$/.exec(clean.replace(/^\w/, c => c.toLowerCase()));
  if (technical && definition) return { subject: definition[1], queries: ['software ' + definition[1]] };
  const relation = /^how does (?:an? )?(.+?) use (.+?) to .+$/i.exec(clean);
  if (relation) return { queries: [relation[2] + ' ' + relation[1]], focus: relation[2] };
  return { queries: [query] };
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

export function subjectMatch(term: string, title: string, text: string) {
  if (/^[A-Z] /.test(term)) return hasLabel(title,term) || hasLabel(text.slice(0, 200),term);
  if (term.endsWith('s') && (' '+words(text).join(' ')+' ').includes(' '+words(term).join(' ').slice(0,-1)+' ')) return true;
  const tokens = words(title);
  const target = words(term);
  if (!target.length) return false;
  if (tokens.join(' ') === target.join(' ')) return true;
  if (!/^[A-Z]{2,8}$/.test(term) && target.every(word => tokens.includes(word))) return true;
  // Expanded article names must establish their short name in the lead.
  const lead = words(text.slice(0, 220));
  if (/^[A-Z]{2,8}$/.test(term)) return lead.includes(term.toLowerCase()) &&
    tokens.map(t => t[0]).join('') === term.toLowerCase();
  // Single-letter DNS-style labels need the complete phrase.
  return target.length > 1 && (' ' + lead.join(' ') + ' ').includes(' ' + target.join(' ') + ' ');
}

export function dimensionsCovered(dimensions: string, text: string) {
  if (!dimensions) return true;
  if (/\bwhen\b/i.test(dimensions) && !/\b(?:before|after|during|runtime|run.time|in advance|ahead of time|at execution|without first)\b/i.test(text)) return false;
  const tokens = words(text);
  return dimensions.split(/,|\band\b/i).filter(s => s.trim()).every(part =>
    words(part).some(term => term.length > 3 && tokens.some(t => t.startsWith(term.slice(0, 5)) || t.startsWith('un'+term.slice(0, 5)) || t.startsWith('re'+term.slice(0, 5)))));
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
export function propertyLines(dimensions: string, lines: {text:string; source:number}[], sources:number[], limit:number) {
  const parts = dimensions.split(/,|\band\b/i).map(s=>s.trim()).filter(Boolean);
  if (parts.length<2 || parts.length>4 || sources.length<2 || new Set(sources).size!==sources.length) return;
  const ids = new Set<number>();
  for (const source of sources) {
    const first = lines.findIndex(l=>l.source===source);
    if (first<0) return;
    ids.add(first+1);
    for (const part of parts) {
      const index = lines.findIndex(l=>l.source===source && dimensionsCovered(part,l.text) &&
        (!/^(?:it|they|these|this|such|however)\b/i.test(l.text) || /\b[A-Z]{2,8}\b/.test(l.text)));
      if (index===-1) return;
      ids.add(index+1);
    }
  }
  return ids.size<=limit ? [...ids].sort((a,b)=>a-b) : undefined;
}
