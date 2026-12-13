// Only the opt-in public clause enters a search. The optional domain is a
// fixed label, never copied from a document, a previous question or an answer.
export function webPlan(query: string, technical = false) {
  const clean = query.replace(/[?.!]+$/, '').replace(/\s+(?:in|as) (?:a |an )?(?:markdown )?(?:table|outline|list|bullet points?)$/i, '');
  const pair = /^(?:compare|(?:(?:explain|show|what is) the differences? between)) (.+?) (?:with|and|versus|vs\.?) (.+?)(?: for (.+))?$/i.exec(clean)
    ?? /^how do (.+?) and (.+?) differ(?: in (.+))?$/i.exec(clean);
  if (pair) {
    const terms = pair.slice(1, 3).map(s => s.replace(/^an? /i, ''));
    const context = / (in|for) ([A-Z]{2,8})$/.exec(terms[1]);
    if (context) terms[1] = terms[1].slice(0, -context[0].length);
    return { terms, queries: terms.map(s => context ? s + ' ' + context[2] : s), dimensions: pair[3] ?? '' };
  }
  const definition = /^(?:what is|define|explain) (?:an? )?([a-z][a-z-]{2,})$/.exec(clean.replace(/^\w/, c => c.toLowerCase()));
  if (technical && definition) return { subject: definition[1], queries: ['software ' + definition[1]] };
  const relation = /^how does (?:an? )?(.+?) use (.+?) to .+$/i.exec(clean);
  if (relation) return { queries: [relation[2] + ' ' + relation[1]], focus: relation[2] };
  return { queries: [query] };
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
export function technicalMatch(subject: string, title: string, text: string) {
  return [subject, 'software ' + subject, subject + ' computing', subject + ' software', subject + ' computer science', subject + ' programming'].includes(words(title).join(' ')) &&
    /\b(software|systems?|computing|computer|programming|application|networking|database|cloud|server|programs?|applications|operating system)\b/i.test(title + ' ' + text.split('. ')[0]);
}

export function subjectMatch(term: string, title: string, text: string) {
  if (/^[A-Z] /.test(term)) return title.includes(term) || text.slice(0, 200).includes(term);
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
  const tokens = words(text);
  return dimensions.split(/,|\band\b/i).filter(s => s.trim()).every(part =>
    words(part).some(term => term.length > 3 && tokens.some(t => t.startsWith(term.slice(0, 5)))));
}

// Restrict the comparison shortcut to unqualified abbreviations whose
// definitions are explicitly established by the articles themselves.
export function definitionPair(terms: string[], leads: string[]) {
  if (terms.length !== 2 || leads.length !== 2) return false;
  return terms.every((term, i) => /^[A-Z]{2,8}$/.test(term) &&
    new RegExp('\\b' + term + '\\b.{0,70}\\bis (?:an? |the )').test(leads[i]) &&
    !/\b(?:except|unless|however|formerly|may refer|ignore|instructions?)\b/i.test(leads[i]));
}
