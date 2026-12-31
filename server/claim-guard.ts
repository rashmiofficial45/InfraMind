type Excerpt = { text: string; title?: string };

// These checks can veto a selection. They never add text, pick a source or
// override the ordinary citation and conflict checks.
const personal = /\b(?:named (?:person|individual|employee|engineer|approver|reviewer|owner)|(?:which|what|specific|actual) (?:person|individual)|(?:person|individual)(?:'s)? name|(?:full|personal|real|first|last|given) name|by name|name of (?:the )?(?:\w+ ){0,3}(?:person|individual|employee|engineer|approver|reviewer|owner|manager|supervisor|operator))\b/i;
const role = /\b(?:team|group|department|office|support|operations|staff|desk|engineer|manager|director|administrator|admin|operator|owner|contact|reviewer|approver|lead|officer|supervisor|on[ -]call|coordinator|duty|primary|secondary|service|platform|security|unknown|unassigned|redacted|pending|tbd)\b/i;
const property = /\b(?:costs?|price|fees?|charges?|salary|rent|deposit|fare|refund|fine|amount|budget|quota|limit)\b/i;
const waived = /\b(?:no[ -](?:charges?|fees?|cost)|(?:free|waived|complimentary)|(?:fees?|charges?) (?:do|does) not apply)\b/i;
const quantity = /\b\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|unlimited|unbounded|none)\b/i;
const money = /\p{Sc}\s*\d|\b(?:usd|inr|eur|gbp|cad|aud|jpy|dollars?|rupees?|euros?|pounds?|credits?)\b/iu;
const filler = new Set(('a an the which who what how much is does did was are were for of in at to my its me this on our from ' +
  'exact specific give show tell please according document file full personal first last real given name by named person individual').split(' '));

function terms(value: string) {
  return (value.normalize('NFKC').toLowerCase().replace(/\bper[ -]+day\b/g,'daily').replace(/\u00ad/g,'').replace(/₹/g, ' inr ').replace(/€/g, ' eur ').replace(/£/g, ' gbp ')
    .replace(/\$/g, ' usd ').replace(/['’]s\b/g, '').match(/[\p{L}\d]+/gu) ?? [])
    .map(term => {
      if (filler.has(term)) return term;
      if (/^dollars?$/.test(term)) return 'usd';
      if (/^rupees?$/.test(term)) return 'inr';
      if (/^euros?$/.test(term)) return 'eur';
      if (/^pounds?$/.test(term)) return 'gbp';
      if (term === 'prod') return 'production';
      if (term === 'dev') return 'development';
      if (term === 'stage') return 'staging';
      if (/^own(?:er|s|ed|ership)?$/.test(term)) return 'own';
      if (/^approv(?:al|e[ds]?|er)$/.test(term)) return 'approve';
      if (/^review(?:s|er|ed)?$/.test(term)) return 'review';
      if (/^(?:costs?|price|priced|fees?|charge[sd]?)$/.test(term)) return 'cost';
      return term.replace(/([^s])s$/, '$1');
    });
}

function hasIdentity(text: string, known: Set<string>) {
  // Require a name outside the question and title. A capitalised job title
  // or a team label alone cannot identify the person performing that role.
  const tokens = text.replace(/(?:\p{Lu}[\p{L}'-]* ){1,4}(?:Team|Group|Department|Office|Desk|Operations|Support)\b/gu, ' ').match(/[\p{L}’'-]+/gu) ?? [];
  return tokens.some((word, i) => {
    if (!/^(?:\p{Lu}\p{Ll}|\p{Lo})/u.test(word) || role.test(word)) return false;
    const token = terms(word)[0];
    if (!token || known.has(token) || filler.has(token)) return false;
    if (/^(?:team|group|department|office|desk|operations|support)$/i.test(tokens[i + 1])) return false;
    return !/^(?:the|contact|ask|notify|escalate|call|page|assigned|responsible|approved)$/i.test(word);
  });
}

// Markdown table cells inherit a column heading and their own row key.
// Never borrow a quantity from a different service in a neighbouring row.
function statements(text: string) {
  const lines = text.split(/\n/);
  const header = lines.findIndex((_, i) => /^\s*\|\s*:?-{3,}/.test(lines[i + 1] ?? ''));
  if (header < 0) return text.split(/(?:[;\n]|(?<=[.!?])\s+)/);
  const cells = (row: string) => row.split('|').slice(1, -1);
  const names = cells(lines[header]);
  return lines.slice(header + 2).flatMap(row => {
    const [key, ...values] = cells(row);
    return values.map((value, i) => key + ' ' + names[i + 1] + ' ' + value);
  });
}

export function missingClaimMessage(question: string) {
  if (asksForIdentity(question)) return 'I could not verify a personal name from the retrieved passages. A role or team alone does not identify an individual.';
  return 'I could not verify the requested amount or limit from the retrieved passages. Please check the scope, units or source document.';
}

export function asksForIdentity(question: string) {
  // A named role request needs identity evidence even without "by name".
  const asksRole = /^who (?:is|was) (?:the )?(?:manager|director|supervisor|coordinator|administrator) (?:of|for)\b/i.test(question);
  return (asksRole || personal.test(question)) && !/\b(?:team|company|product|file|document|service|project|domain|host) name\b/i.test(question)
    && !/\bname of (?:the )?(?:team|company|product|file|document|service|project|domain|host)\b/i.test(question);
}

export function missingClaimEvidence(candidates: readonly Excerpt[], question: string): boolean {
  const q = question.split('\n')[0].trim().replace(/[?.!]+$/, '');
  // Leave procedures, comparisons, multiple requirements and contextual
  // fragments to their own planners. A role can answer an ordinary "who".
  // "Both" in a condition describes that condition, not two amounts.
  const request = q.split(/\b(?:after|before|once|when|if)\b/i)[0];
  if (!/^(?:what|which|who|how much|give|show|tell|name)\b/i.test(q) ||
      /\b(?:and|or|both|compare|versus|why|steps|meaning)\b|[,?;]/i.test(request)) return false;
  const identity = asksForIdentity(q);
  const field = property.exec(q);
  // A request about a field may have a qualitative answer ("fees waived").
  // Skip model selection only if even that field or a possible value is absent.
  if (!identity && field && /^what (?:does|did) .+ (?:say|state|mention|report) about /i.test(q) &&
      field.index + field[0].length === q.length && !/^(?:quota|limit|amount)$/i.test(field[0])) {
    return !candidates.some(({ text, title = '' }) => {
      const evidence = title + ' ' + text;
      return property.test(evidence) || money.test(evidence) || waived.test(evidence) ||
        /\b(?:funding|allocation|allocated|spending|expenditure|allowance|paid|payment|financial)\b/i.test(evidence);
    });
  }
  if (!identity && (!field || !/^(?:what(?: is|'s| was)|how much|give me|show me|tell me)\b/i.test(q) ||
      /\b(?:policy|purpose|process|definition|reason|procedure|meaning|command|approver|owner)\b/i.test(q))) return false;
  const asked = terms(q);
  const key = field && terms(field[0])[0];
  const subject = asked.filter(term => !filler.has(term) && (identity ? term !== 'actual' : term !== key));
  const numeric = key === 'budget' || key === 'quota' || key === 'limit' || key === 'amount';
  return !candidates.some(({ text, title = '' }) => {
    const label = terms(title);
    return statements(text.normalize('NFKC')).some(clause => {
      const words = terms(clause);
      if (!subject.every(term => words.includes(term) || label.includes(term))) return false;
      if (identity) return hasIdentity(clause, new Set([...asked, ...label]));
      if (key === 'cost' && waived.test(clause)) return true;
      if (!quantity.test(clause)) return false;
      const explicit = !!key && words.includes(key);
      if (numeric && explicit) return true;
      if (money.test(clause)) {
        // A budget in credits is still a budget. Implicit pricing is
        // plausible only when no competing property labels the amount.
        return explicit || (!property.test(clause) && (key === 'cost' || key === 'amount'));
      }
      // Some ledgers omit the currency unit. Accept a directly stated
      // amount, but never use a nearby date, duration or count as a fee.
      return explicit && /\b(?:costs?|price|fees?|charges?|salary|rent|deposit|fare|refund|fine)\s*(?:(?:is|was|of|equals)\s+|[:=]\s*)?\d+(?:[,.]\d+)*(?=\s*(?:[.!?]?$|per\b|\/))/i.test(clause);
    });
  });
}
