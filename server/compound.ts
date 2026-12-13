import { hasLabel, safePassage } from './research.js';

type Hit = { title: string; text: string };
type Passage = { source: number; text: string };

const normalize = (s: string) => s.toLowerCase().replace(/^(?:the|an?) /, '').trim();
const mentions = (s: string, term: string) => hasLabel(s.toLowerCase(), term.toLowerCase());
const uncertain = /\b(?:unless|except|not|never|disputed|formerly|however|may refer to|possibly|reportedly|allegedly|instead|controversial|contrary)\b/i;
const complete = (s: string) => s.length >= 18 && s.length <= 560 && /[.!]$/.test(s) &&
  !/(?:\.\.\.|…|\b\p{Lu}\.)$/u.test(s) && !uncertain.test(s);

// Strict quote-only paths for short, linked facts in encyclopedia leads.
// A missing relation, ambiguous source or incomplete list requires escalation.
export function compoundEvidence(query: string, hits: Hit[]): Passage[] | undefined {
  const q = query.trim().replace(/[.?!]+$/, '');
  const list = /^(?:explain|describe) (.+?) (?:with|including) (.+)$/i.exec(q);
  const role = /^what is (.+?) and (?:which (agencies|companies|organizations|institutions|groups)|who) (operate|manage|own|fund|maintain)s? it$/i.exec(q);
  const people = /^who (?:is|was) (.+?) and how (?:is|was) (?:her|his|their) work (?:related|connected|linked) to (.+)$/i.exec(q);
  const pair = /^how does (.+?) use ([a-z]+) and ([a-z]+) ([a-z]+)s to (?:link|connect|join) ([a-z]+)s$/i.exec(q);
  if (!(list || role || people || pair) || uncertain.test(q)) return;
  if (hits.some(h => !safePassage(h.title+' '+h.text))) return;
  const rows = hits.map((h, source) => h.text.trim()
    .split(/(?<=[.!?])(?<!\b(?:\p{Lu}|Dr|Mr|Ms|Mrs|Prof|St|Jr|Sr|e\.g|i\.e)\.)\s+(?=[\p{Lu}\d])/u)
    .slice(0, 5).map(text => ({source, text})));
  const exact = (title: string) => {
    const matches = rows.filter((_,i) => normalize(hits[i].title) === normalize(title));
    if (matches.length === 1) return matches[0];
  };

  if (pair) {
    const domain = normalize(pair[1]).split(/\s+/);
    const labels = [pair[2]+' '+pair[4], pair[3]+' '+pair[4]];
    const leads = labels.map(label => exact(label)?.[0]).filter((l): l is Passage => !!l && complete(l.text));
    const context = leads.find(l => domain.every(w => mentions(l.text,w) || mentions(l.text,w+'s')) &&
      labels.some(label => mentions(l.text,label)));
    const link = leads.find(l => labels.every(label => mentions(l.text,label)) &&
      /\b(?:refers? to|references?|points? to|links? to)\b/i.test(l.text) &&
      /\b(?:link|connect|join)(?:s|ing)?\b/i.test(l.text) && mentions(l.text, pair[5]+'s'));
    if (context && link) return context === link ? [link] : [context,link];
    return;
  }

  const subject = normalize((list ?? role ?? people)![1]);
  const article = exact(subject);
  const lead = article?.[0];
  if (!lead || !complete(lead.text) || !mentions(lead.text,subject) || !/\b(?:is|was|are)\b/i.test(lead.text)) return;

  if (role) {
    const verb = role[3].replace(/e$/,'')+'ed by';
    const detail = article.slice(0,2).find((l,i) => complete(l.text) &&
      (!i || /^It (?:is|was)\b/.test(l.text) || mentions(l.text,subject)) &&
      mentions(l.text,verb) && /\bby\b.+\p{Lu}/u.test(l.text) &&
      (!role[2] || (mentions(l.text,role[2]) && /\band\b/.test(l.text.split(/\bby\b/i).at(-1)!))));
    if (detail) return detail === lead ? [lead] : [lead,detail];
  }

  if (people && mentions(lead.text,people[2]) && /\b(?:worked (?:with|on|for)|work (?:with|on|for)|collaborated with)\b/i.test(lead.text)) {
    const related = rows.flatMap(r=>r.slice(0,1)).find(l => l !== lead && complete(l.text) &&
      hits[l.source].title.split(' ').length >= 2 && mentions(lead.text,hits[l.source].title) &&
      mentions(l.text,hits[l.source].title) && mentions(l.text,people[2]));
    return related ? [lead,related] : [lead];
  }

  if (list) {
    const items = list[2].split(/,\s*(?:and )?| and /i);
    const anchors = subject.split(' ').filter(w => w.length >= 4 && !/^(process|system|cycle|theory|model)$/.test(w));
    if (items.length<2 || items.length>4 || !items.every(i=>/^[a-z-]{4,}$/i.test(i))) return;
    // Keep the complete process enumeration, even if its items don't have
    // separate definition pages. All requested items must be named together.
    const enumerated=article.findIndex((line,i)=>i>0 && complete(line.text) &&
      /\b(?:processes|stages|steps|phases|components)\b[^.?!]{0,90}\b(?:are|include|involve|consist of)\b/i.test(line.text) &&
      items.every(item=>mentions(line.text,item)) && !/\b(?:no|may|unrelated|alternative|obsolete)\b/i.test(line.text));
    if (enumerated>0 && enumerated<=2 && article.slice(0,enumerated).every(l=>complete(l.text)) &&
        !uncertain.test(article[enumerated+1]?.text ?? '')) {
      const follow=article[enumerated+1];
      const include=follow && complete(follow.text) && items.some(t=>mentions(follow.text,t)) &&
        anchors.some(w=>mentions(follow.text,w));
      return article.slice(0,enumerated+(include ? 2 : 1));
    }
    const chosen = new Set([lead]);
    for (const item of items) {
      const support = rows.flat().find(l => complete(l.text) && mentions(l.text,item) &&
        anchors.some(w=>mentions(l.text,w)) && !/^(?:it|this|they|these)\b/i.test(l.text) &&
        /\b(?:produced|produces|product of|results? (?:from|in)|caused by|occurs? when|converts?|changes? into|formed by|transforms?)\b/i.test(l.text));
      if (!support) return;
      chosen.add(support);
    }
    return [...chosen];
  }
}

// Plain comparisons can be answered with independent definitions. Resolve
// plural redirects and explicit abbreviations without borrowing a definition
// from a different subject. A title qualifier needs a shared domain.
export function parallelDefinitions(
  terms:string[], leads:(Passage | undefined)[], hits:Hit[], lines:Passage[],
) {
  if (terms.length<2 || terms.length>4 || terms.length!==leads.length ||
      new Set(leads.map(l=>l?.source)).size!==terms.length) return;
  const ids:number[]=[];
  for (const [i,term] of terms.entries()) {
    const lead=leads[i];
    if (!lead || !complete(lead.text) || !safePassage(lead.text) ||
        !/\b(?:is|are|refers to)\b/i.test(lead.text)) return;
    const hit=hits[lead.source];
    const title=hit.title.replace(/ \([^)]+\)$/,'');
    const qualifier=hit.title.slice(title.length).trim().slice(1,-1);
    if (qualifier && (qualifier.length<4 || !leads.every(l=>l && mentions(l.text,qualifier)))) return;
    const acronym=/^[A-Z]{2,8}$/.test(term) && lead.text.includes('('+term+')') &&
      title.split(/\s+/).map(t=>t[0]).join('').toUpperCase()===term;
    if (!acronym && ![normalize(title),normalize(title)+'s'].includes(normalize(term))) return;
    const before=lead.text.split(/\b(?:is|are|refers to)\b/i)[0];
    if (!mentions(before,title) || !safePassage(hit.title+' '+hit.text)) return;
    const index=lines.indexOf(lead);
    if (index<0) return;
    ids.push(index+1);
    const next=lines[index+1];
    if (next?.source===lead.source) {
      // A negated limitation (e.g. does not require a handshake) is
      // evidence too. Preserve it verbatim if it explicitly names the
      // verified acronym. A contrary or qualified definition still escalates.
      if (acronym && hasLabel(next.text,term) && /\bdoes not require\b/i.test(next.text) &&
          complete(next.text.replace(/does not require/i,'requires')) && safePassage(next.text)) {
        ids.push(index+2);
        continue;
      }
      if (uncertain.test(next.text)) return;
      if (complete(next.text) && safePassage(next.text)) ids.push(index+2);
    }
  }
  return ids;
}
