import { articleLines, type Passage } from './adaptive.js';
import { safePassage } from './research.js';

type Article = {title:string; text:string};
const normalize = (s:string) => (s.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).join(' ');
const includes = (s:string, phrase:string) => (' '+normalize(s)+' ').includes(' '+normalize(phrase)+' ');
const action = /\b(?:uses?|used|allows?|enables?|operates?|receives?|provides?|connects?|through|passes?|controls?|converts?|sends?|supplies|transfers?|affects?|determines?|regulates?|delivers?|increases?|reduces?|directs?|routes?|changes?|adjusts?|drives?|requires?|depends? on|causes?|leads? to|prevents?|limits?|creates?|returns?|produces?|moves?|maintains?)\b/i;
const doubtful = /\b(?:cannot|not|never|unless|formerly|possibly|arguably|might|incorrect|unrelated|instead of|misconception|reported(?:ly)?|may refer to)\b/i;

// Two named public subjects, one relationship. The split cannot introduce
// search terms from a document, a previous turn or a provider's article.
export function jointPlan(query:string) {
  if (query.length>170 || !safePassage(query)) return;
  const match = /^how do (.{2,52}?) and (.{2,52}?) (work together|interact|cooperate|combine|jointly affect|play different roles)(?: (?:(?:to|in|on|for|with) )?([\p{L}\d][\p{L}\d -]*))?[?.!]*$/iu.exec(query);
  if (!match) return;
  const terms = match.slice(1,3).map(s=>s.replace(/^(?:the|an?) /i,'').trim());
  if (terms.some(s=>!/^\p{L}[\p{L}\d-]*(?: [\p{L}\d-]+){0,4}$/u.test(s) ||
      /\b(?:my|your|this|it|these|those|our|and|or|without|except|not|do|why|how)\b/i.test(s))) return;
  if (includes(terms[0],terms[1]) || includes(terms[1],terms[0])) return;
  const goal = normalize(match[4] ?? '').split(' ').filter(t=>t.length>=3 && !/^(?:and|the|for|from|with|into|how|that|are|its|their|both)$/.test(t));
  if (/\b(?:not|unless|except|without|why|how|or)\b/i.test(match[4])) return;
  return {terms,goal};
}

type JointPlan = NonNullable<ReturnType<typeof jointPlan>>;

// A redirection can change the subject entirely. Only accept the exact
// concept or a spelled-out acronym defined in the first sentence.
export function subjectArticles(plan:JointPlan, articles:Article[]) {
  const indices=plan.terms.map(term=>{
    const matches=articles.flatMap((a,i)=>{
      const title=a.title.split(' (')[0];
      const first=articleLines(a.text)[0]?.text;
      if (!first || !includes(first,term) || !safePassage(a.title+' '+first) || doubtful.test(first)) return [];
      const acronym=/^[A-Z]{2,8}$/.test(term) && first.includes('('+term+')') &&
        normalize(title).split(' ').map(t=>t[0]).join('')===term.toLowerCase();
      return normalize(title)===normalize(term) || acronym ? [i] : [];
    });
    if (matches.length===1) return matches[0];
  });
  if (indices[0]===undefined || indices[1]===undefined || indices[0]===indices[1]) return;
  return [indices[0],indices[1]];
}

export function jointEvidence(plan:JointPlan, articles:Article[], ids:number[]) {
  const names=ids.map((id,i)=>[plan.terms[i],articles[id].title.split(' (')[0]]);
  const mentions=(line:string,i:number)=>names[i].some(name=>includes(line,name));
  const selected:Passage[]=[];
  const bySubject=ids.map((id,i)=>{
    const lines=articleLines(articles[id].text).map(l=>l.text);
    const first=lines[0];
    if (!first || !mentions(first,i) || doubtful.test(first) || !/\b(is|are|refers to)\b/i.test(first)) return [];
    selected.push({source:id,text:first});
    return lines.filter(s=>mentions(s,i) && action.test(s) && !/\b(?:patent\w*|invented|in (?:18|19)\d\d)\b/i.test(s) && !doubtful.test(s) &&
      !/^(?:this|these|it|they|however|instead|if|for example)\b/i.test(s))
      .map(text=>({source:id,text}));
  });
  if (selected.length!==2) return;
  const goals = (text:string) => plan.goal.filter(word=>includes(text,word) || includes(text,word+'s')).length;
  const bridges=bySubject.flat().filter(l=>mentions(l.text,0) && mentions(l.text,1))
    .sort((a,b)=>goals(b.text)-goals(a.text));
  const bridge=bridges.find(l=>goals(l.text)===plan.goal.length);
  if (bridge) {
    if (!selected.some(l=>l.text===bridge.text)) selected.push(bridge);
    return {selected,complete:true};
  }
  // A paragraph can explain the effect before listing the mechanisms.
  // Require a named partner and explicit action in the same continuous
  // section of a verified subject article. Preserve alternatives and limits.
  const equivalent:Record<string,RegExp>={
    visitor:/\bclients?\b/i, nearby:/\b(?:nearest|closest)\b/i,
    server:/\bservice nodes?\b/i, route:/\b(?:routing|directs?)\b/i,
  };
  if (plan.goal.length>=2) for (const [i,id] of ids.entries()) {
    const body=articles[id].text;
    const lines=articleLines(body);
    for (const [end,row] of lines.entries()) {
      if (!mentions(row.text,1-i) || !/^(?:these|examples) include\b/i.test(row.text)) continue;
      for (let start=end-1;start>=Math.max(0,end-3);start--) {
        const window=lines.slice(start,end+1);
        const proof=window.map(s=>s.text).join(' ');
        if (window[0].section!==row.section || doubtful.test(proof) ||
            !body.replace(/\s+/g,' ').includes(proof) || proof.length>900) break;
        if (!action.test(window[0].text) || /^(?:this|these|they|it) /i.test(window[0].text) ||
            !plan.goal.every(t=>includes(proof,t)||includes(proof,t+'s')||equivalent[t]?.test(proof))) continue;
        // A mechanism listed by one source does not explain its partner.
        // Preserve a contiguous description of that partner's function,
        // including pronouns that resolve back to the definition.
        const partner=ids[1-i];
        const body2=articles[partner].text;
        const intro=articleLines(body2).slice(0,3);
        const operation=/\b(?:translates?|maps?|converts?|regulates?|processes|filters?|produces?|routes?|directs?|sends?|receives?|determines?|transfers?|transforms?|generates?|controls?)\b/i;
        const at=intro.findIndex(({text})=>operation.test(text));
        if (at>0 && !intro.slice(0,at+1).some(s=>s.section || doubtful.test(s.text)) &&
            body2.replace(/\s+/g,' ').includes(intro.slice(0,at+1).map(s=>s.text).join(' '))) {
          const index=selected.findIndex(s=>s.source===partner);
          selected.splice(index+1,0,...intro.slice(1,at+1).map(({text})=>({source:partner,text})));
        }
        selected.push(...window.map(({text})=>({source:id,text})));
        return {selected,complete:true};
      }
    }
  }
  // A pair of definitions alone cannot demonstrate a causal connection.
  // Preserve related mechanisms separately and name the unsupported link.
  for (const lines of bySubject) {
    const best=lines.filter(l=>!plan.goal.length || goals(l.text)>0).sort((a,b)=>goals(b.text)-goals(a.text))[0];
    if (best && !selected.some(l=>l.text===best.text)) selected.push(best);
  }
  return {selected,complete:false};
}
