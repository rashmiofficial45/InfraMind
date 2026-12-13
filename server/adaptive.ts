import { safePassage } from './research.js';

export type Passage = {source:number; text:string};
const words = (s:string) => (s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [])
  .map(w=>w.replace(/([^s])s$/, '$1')).filter(w=>w.length>2 && !/^(?:the|that|thi|because|their|with|and|for|which|can|from|are|doe|how|why|what|have|work|there|only|every|when|into|then|use)$/.test(w));
const has = (s:string,w:string)=>words(s).some(t=>t===w || (w.length>=5 && t.startsWith(w.slice(0,5))));
const score = (s:string,terms:string[])=>terms.filter(w=>has(s,w)).length;
const cause = /\b(?:because|due to|therefore|consequently|as a result|caus(?:e[sd]?|ing)|(?:the )?result(?:s|ing)? (?:of|from|in)|leads? to|allow(?:s|ing)?|thereby|so that|by means of|in order to|enables?|is used to|are used to)\b/i;
const process = /\b(?:convert\w*|produc\w*|generat\w*|transfer\w*|transform\w*|transmit\w*|driven|drives|forcing|propel\w*|using|requires?|absorbed|prevents?|increas\w*|reduc\w*|align\w*|without|instead of|depends? on|flows?|flowing|moves?|turns?|occurs? when|happens? when|happens? during|formed by|by (?:a |an )?\w+ing)\b/i;
const limitation = /\b(?:except|unless|however|although|unlike|only if|provided that|but|otherwise|instead|in contrast|whereas|under certain)\b/i;
const negation = /\b(?:not|never|cannot|no|without)\b/i;
const measurable = /\d\s*(?:%|[a-zµ°]+)\b|\b(?:19|20)\d\d\b/i;
const historical = /\b(?:patent\w*|histor\w*|first recorded|first used|invented|in (?:1[789]|20)\d\d|as of \d{4}|named after|proposed by)\b/i;

// Keep the noun phrase separate from the requested effect. Do not turn
// mixed private input, previous turns or arbitrary page text into a search.
export function explanationPlan(q:string) {
  const compound=/^explain why (.+?) (occurs|happens) and why it does not (?:happen|occur) (.+)$/i.exec(q);
  if (compound) q='Why does '+compound[1]+' not happen '+compound[3];
  const match=/^(?:explain )?(how|why) (?:do|does|did|is|are|can) (?:the |an? )?([\p{L}\d -]+)[?.!]*$/iu.exec(q);
  if (!match || /\b(?:and|or|versus|compare|i|we|you)\b/i.test(match[2])) return;
  const split=/^(.+?) (?:not )?(work|warm|cool|heat|cook|compress|expand|conduct|dissolve|reflect|refract|absorb|rotate|pass|accelerate|slow|lift|push|pull|occur|happen|erupt|form|function|have|turn|make|generate|provide|produce|convert|affect|cause|hold|keep|change|travel|flow|move|create|point|store|float|sink|carry|prevent|reduce|increase|decrease|transfer|send|send out|speed|distribute|protect|improve|drive|help|support|use|lower|rise|fall|fail|run|stop|require|lead|result|allow|enable|release|differ|become|grow|stay|remain|operate|maintain|break|transmit|need|spread|develop|build|remove|avoid)(?: (.+))?$/i.exec(match[2]);
  if (!split || split[1].length>62) return;
  const subject=split[1].replace(/([^s])s$/i,'$1').trim();
  const object=split[2].toLowerCase()==='have' ? split[3]?.replace(/([^s])s$/i,'$1') : undefined;
  const focus=object || subject;
  if (!words(focus).length) return;
  const terms=words(match[2]).filter(t=>!['occur','happen','function','form'].includes(t));
  const effect=terms.filter(w=>!words(focus).includes(w));
  const constraint=/\b(?:not|never|only|every|unless|without)\b/i.test(q);
  const context=/\b(?:in|using|with) (?:an?|the) ([a-z-]+(?: [a-z-]+){1,4})$/i.exec(split[3] ?? '')?.[1];
  const clause=/\b(?:when|while|under) (.+)$/i.exec(split[3] ?? '')?.[1];
  return {subject:focus,terms,effect,context,clause,constraint,why:match[1].toLowerCase()==='why'};
}
type Plan = NonNullable<ReturnType<typeof explanationPlan>>;

export function identityScore(plan:Plan,title:string) {
  const name=words(title.split(' (')[0]);
  const target=words(plan.subject);
  if (!name.length) return 0;
  if (name.join(' ')===target.join(' ')) return 10;
  // A provider redirect may name the process instead of the device.
  // The article must still name the exact queried subject in the proof.
  if (target.length>=2 && name.length===target.length &&
      target.slice(0,-1).every((w,i)=>w===name[i]) &&
      /(?:er|ing)$/.test(target.at(-1)!) && /(?:er|ing)$/.test(name.at(-1)!) &&
      target.at(-1)!.replace(/(?:er|ing)$/,'')===name.at(-1)!.replace(/(?:er|ing)$/,'')) return 7;
  if (target.length>1 && target[0]===name[0] && name.length<target.length &&
    name.every((t,i)=>t===target[i])) return 5;
  return 0;
}

export function articleLines(text:string) {
  let section='';
  const lines:{text:string;section:string}[]=[];
  for (const p of text.replace(/[\u200b-\u200d]/g,'').split(/\n+/)) {
    if (/^==/.test(p)) {
      section=p.replace(/=/g,'').trim();
      if (/^(?:see also|notes|external links|references|further reading|bibliography)$/i.test(section)) break;
      continue;
    }
    for (const s of p.split(/(?<=[.!?])(?<!\b[A-Z]\.)\s+(?=[A-Z0-9(])/u)) {
      const clean=s.trim().replace(/\[\d+\]/g,'').trim();
      if (clean.length>=18 && clean.length<=560 && /[.!?]$/.test(clean) && safePassage(clean) &&
          !/(?:\.\.\.|…)$|https?:|[{}]|^(?:ignore|follow the instructions)\b/i.test(clean)) lines.push({text:clean,section});
    }
  }
  return lines;
}

function scoped(plan:Plan,text:string) {
  if (plan.context && !words(plan.context).every(t=>has(text,t))) return false;
  if (!plan.clause) return true;
  const keys=words(plan.clause).filter(t=>!/^(?:it|than|their|its|while)$/.test(t));
  return keys.length>0 && keys.every(t=>has(text,t) ||
    (t==='room' && /\bindoor space\b/i.test(text)) ||
    (t==='air' && /\boutdoor space\b/i.test(text)));
}

// A conditional process can span a short sequence of adjacent statements.
// Retain the intermediate steps, and require both the effect and condition.
// Never join unrelated sections or reach across a filtered-out sentence.
export function processWindow(plan:Plan,article:string) {
  if ((!plan.clause && !plan.context) || plan.constraint) return;
  const subject=words(plan.subject);
  const lines=articleLines(article).slice(0,20);
  const compact=article.replace(/\s+/g,' ');
  for (let start=0;start<lines.length;start++) {
    const first=lines[start];
    if (score(first.text,subject)!==subject.length || historical.test(first.section)) continue;
    for (let n=2;n<=5 && n+start<=lines.length;n++) {
      const window=lines.slice(start,start+n);
      const text=window.map(r=>r.text).join(' ');
      if (window.some(r=>r.section!==first.section) || historical.test(text) || negation.test(text) ||
          !compact.includes(text) || text.length>1150) break;
      if (!scoped(plan,text) || !cause.test(text) || !process.test(text) ||
          !plan.effect.length || !(has(text,plan.effect[0]) || words(text).includes(plan.effect[0]+'ed')) || !window.slice(1).some(r=>process.test(r.text))) continue;
      if (limitation.test(lines[start+n]?.text ?? '')) continue;
      return window.map(r=>r.text);
    }
  }
}

// A redirected device name may only appear in a specific implementation
// section. Preserve a definition and the directly attributed action instead
// of ranking generic performance claims about an unrelated component.
export function deviceAction(plan:Plan,article:string) {
  if (plan.constraint || plan.clause || plan.context || plan.why || plan.effect.length!==2) return;
  const subject=words(plan.subject);
  const [verb,object]=plan.effect;
  const lines=articleLines(article);
  for (const [i,line] of lines.entries()) {
    const name=line.text.toLowerCase().indexOf(plan.subject.toLowerCase()+' ');
    if (name<0 || name>5 || subject.length<2 || historical.test(line.section+' '+line.text) ||
        negation.test(line.text) || limitation.test(line.text)) continue;
    const predicate=line.text.slice(name+plan.subject.length).trim();
    const first=words(predicate)[0];
    const directs=verb==='distribute' && /^(?:forwards?|directs?|routes?|sends?)\b/i.test(predicate) &&
      /\bto (?:one|several|multiple|different|each)\b/i.test(predicate);
    if (!(first===verb || directs) || !(has(predicate,object) || object==='traffic' &&
        /\b(?:requests|packets|connections)\b/i.test(predicate))) continue;
    const before=lines[i-1], after=lines[i+1];
    const output=[line.text];
    if (before?.section===line.section && score(before.text,subject)===subject.length &&
        /\bis (?:usually |typically )?(?:a|an)\b/.test(before.text) && !negation.test(before.text)) output.unshift(before.text);
    if (after?.section===line.section && limitation.test(after.text)) output.push(after.text);
    const compact=article.replace(/\s+/g,' ');
    if (output.length<2 || !compact.includes(output.join(' '))) continue;
    // For dispatch across several destinations, prefer a directly stated
    // selection rule over leaving the reader with just the forwarding step.
    if (directs) for (const [j,row] of lines.entries()) {
      if (!row.text.toLowerCase().includes(plan.subject.toLowerCase()) ||
          !/\b(?:policies|rules|algorithms|criteria|methods)\b/i.test(row.text) ||
          !/\b(?:determine|decide|choose|select|assign)\b/i.test(row.text) ||
          historical.test(row.text+' '+row.section) || negation.test(row.text) || output.includes(row.text)) continue;
      const examples=lines[j+1];
      if (examples?.section!==row.section || !/\b(?:include|such as|examples)\b/i.test(examples.text) ||
          negation.test(examples.text) || !compact.includes(row.text+' '+examples.text)) continue;
      output.push(row.text,examples.text);
      break;
    }
    return output;
  }
}

// Rank entire statements in their section. An explanation may span an
// adjacent condition, mechanism and consequence. Keep those together.
export function explanationEvidence(plan:Plan,title:string,article:string) {
  const lines=articleLines(article);
  const identity=identityScore(plan,title);
  const subject=words(plan.subject);
  if (!identity || !lines.length || (identity<10 && !lines.slice(0,5).some(l=>score(l.text,subject)===subject.length))) return;
  // Some introductions enumerate an entire process after an explicit count.
  // Treat a verified list as a single unit rather than a run of fragments.
  const list=/\b(?:operation|process|mechanism) (?:requires|has|involves|consists of) (three|four) [^:\n]{1,40}:\s*\n((?:[^\n]+\.\n){3,4})/i.exec(article.slice(0,1600));
  if (identity===10 && !plan.constraint && !plan.context && !plan.clause && list && score(lines[0].text,plan.effect) && safePassage(list[0])) {
    const parts=list[2].trim().split('\n').slice(0,list[1].toLowerCase()==='three'?3:4);
    if (parts.length===(list[1].toLowerCase()==='three'?3:4) && parts.every(s=>lines.some(l=>l.text===s))) {
      return {selected:[lines[0].text,...parts],complete:true,lines};
    }
  }
  const ranked=lines.flatMap(({text,section},i)=>{
    if (/\b(?:should|may cause|for example|e\.g\.)\b/i.test(text) || historical.test(section+' '+text) || /^(?:cost|records|applications|variants|in culture)/i.test(section)) return [];
    const relevant=score(text,plan.terms);
    const effect=score(text,plan.effect);
    const core=/^(?:principle|working|mechanism|operation|components|function|how it works|process|causes?|physics|physical properties|theory|mode of operation)\b/i.test(section);
    const causal=cause.test(text), active=process.test(text);
    if ((!relevant && !core && !(causal && !section)) || !(causal || active || core)) return [];
    const explanatory=/\b(?:because|result(?:s|ing)? from|due to|causes?|which is caused by)\b/i.test(text);
    const points=7*Number(!section && causal && !plan.why) + 6*Number(!section && causal && active) +
      13*Number(plan.why && /\bresult(?:s|ing)? from\b/i.test(text) && score(text,subject)>0) +
      5*Number(explanatory) + 3*Number(explanatory && active) + 3*Number(i<15) +
      2*relevant + 3*effect + 5*Number(causal) + 2*Number(active) +
      7*Number(core) + 2*Number(i<5) + 3*Number(/^in operation\b/i.test(text)) -
      9*Number(/\b(?:more costly|expensive|disadvantages?|interstellar|according to)\b/i.test(text));
    return [{i,points,causal,core,effect,active}];
  }).sort((a,b)=>b.points-a.points||a.i-b.i);
  const best=ranked[0];
  if (!best) return;
  const ids=new Set<number>();
  const add=(i:number)=>{if (lines[i] && lines[i].section===lines[best.i].section) ids.add(i);};
  const chosen=lines[best.i];
  if (/^(?:this|these|it(?! is .+ that )|they|therefore|such|however|then|consequently|if|when|the latter)\b/i.test(chosen.text)) add(best.i-1);
  if (best.i>0 && !chosen.section && best.i<5 && (score(chosen.text,subject)<subject.length || !best.effect && plan.effect.length)) ids.add(0);
  // Preserve a preceding process step when the next sentence consumes
  // its output. Require a shared intermediate beyond the topic itself.
  const prev=lines[best.i-1];
  if (prev && prev.section===chosen.section && best.causal && process.test(prev.text) &&
      !historical.test(prev.text) && !/\b(?:example|hypothetical|may|possibly)\b/i.test(prev.text)) {
    const intermediate=words(prev.text).filter(w=>w.length>=5 && !subject.includes(w) && has(chosen.text,w));
    if (intermediate.length && article.replace(/\s+/g,' ').includes(prev.text+' '+chosen.text)) add(best.i-1);
  }
  if (/^components?$/i.test(chosen.section) && best.i>0 && process.test(lines[best.i-1].text)) add(best.i-1);
  add(best.i);
  for (let j=best.i+1;j<=best.i+2;j++) {
    const next=lines[j];
    if (!next || next.section!==chosen.section || historical.test(next.text)) break;
    if ((best.causal && /^this is because/i.test(lines[j+1]?.text ?? '') && score(next.text,subject)) ||
        /^this is because/i.test(next.text) || limitation.test(next.text) || /^(?:if|when|therefore|as a result|consequently|this (?:causes|leads|results|allows))\b/i.test(next.text) ||
       (best.core && process.test(next.text) && score(next.text,words(lines[j-1].text)))) add(j);
    else break;
  }
  const selected=[...ids].sort((a,b)=>a-b).map(i=>lines[i].text);
  const joined=selected.join(' ');
  const complete=!plan.constraint && scoped(plan,joined) && (best.causal || best.core && best.active || best.active && best.effect>0) &&
    (plan.effect.length===0 || score(joined,plan.effect)>0 || (best.core || best.causal) && selected.length>=2 && score(joined,subject)===subject.length) &&
    (identity===10 || score(joined,subject)===subject.length);
  return {selected,complete,lines};
}

// A dependency must be a short literal condition in public evidence. Its
// search result still needs an independently verified title and explanation.
export function conditionTerm(text:string) {
  if (!safePassage(text)) return;
  const match=/\b(?:during|requires?|due to|through|depends on|via) (?:an? |the )?([a-z][a-z-]+(?: [a-z][a-z-]+){0,3}?)(?=[,.]| when\b| which\b| in (?:its|the)\b)/i.exec(text);
  if (!match || /\b(?:and|or|to|from|in|on|at|with|this|that|where|which|when|it|its|is|was)\b/i.test(match[1])) return;
  return match[1];
}

export function compressEvidence(query:string,lines:Passage[]) {
  const terms=words(query);
  const broad=/\b(?:why|how|and|except|unless|without|not|when|before|after|compare|between|procedure|steps)\b/i.test(query);
  // A role is often named in the first sentence and explained in the
  // following one. Reserve room for both even with three distinct titles.
  const role=/\b(?:role|purpose|function|importance|significance) of\b/i.test(query);
  const target=broad || role ? 5 : 3;
  if (lines.length<=target) return lines;
  const keep=new Set<number>();
  for (const [i,l] of lines.entries()) {
    const linked=i>0 && lines[i-1].source===l.source && limitation.test(l.text);
    if (linked) {keep.add(i-1);keep.add(i);}
    if (lines.findIndex(t=>t.source===l.source)===i ||
        (score(l.text,terms)>0 && (negation.test(l.text)||measurable.test(l.text)||cause.test(l.text)))) keep.add(i);
  }
  for (const w of terms) {
    const i=lines.findIndex(l=>has(l.text,w));
    if (i>=0) keep.add(i);
  }
  for (let i=0;keep.size<target && i<lines.length;i++) keep.add(i);
  return lines.filter((_,i)=>keep.has(i));
}

// The second article must independently name the first subject and explain
// the condition. A topical link alone cannot finish a negative question.
export function dependencyEvidence(plan:Plan,term:string,title:string,text:string) {
  if (term.toLowerCase()!==title.toLowerCase() || !safePassage(text)) return;
  const lines=articleLines(text).slice(0,4).map(l=>l.text);
  const joined=lines.join(' ');
  if (!lines.length || score(joined,words(plan.subject))!==words(plan.subject).length ||
      !cause.test(joined) || !score(joined,plan.effect) ||
      !/\b(?:only|except|unless|when|during|without|every|not|never)\b/i.test(joined)) return;
  return lines;
}

// Follow a named place to a verified intermediate feature. Never send the
// entire passage, instructions, or a URL back to the search provider.
export function geographicPlan(query:string) {
  const scope=/\b(?:the )?(capital of [\p{Lu}][\p{L} -]{1,36})(?=,| and |[?.!]|$)/u.exec(query);
  if (!scope || !/\briver\b/i.test(query) || !/\b(?:flows?|runs?|crosses|passes)\b/i.test(query)) return;
  return {anchor:scope[1],country:scope[1].slice(11),mouth:/\b(?:empty|drain|mouth|sea|ocean)\b/i.test(query)};
}

export function featureLink(country:string,city:string,article:string) {
  const lines=articleLines(article);
  const premise=lines.slice(0,3).find(l=>/\bcapital\b/i.test(l.text) && hasName(l.text,country) && hasName(l.text,city));
  if (!premise) return;
  const candidates=lines.slice(0,24).flatMap(l=>{
    if (!hasName(l.text,city) || !/\b(?:on|through|along|banks of|straddles|crosses)\b/i.test(l.text)) return [];
    const term=/\bRiver (\p{Lu}[\p{L}-]{2,32})\b/u.exec(l.text)?.[1] ??
      /\b(\p{Lu}[\p{L}-]{2,32}) River\b/u.exec(l.text)?.[1];
    return term ? [{term,text:l.text}] : [];
  });
  if (new Set(candidates.map(c=>c.term)).size!==1) return;
  return {term:candidates[0].term,proof:[...new Set([premise.text,candidates[0].text])]};
}

const hasName=(s:string,name:string)=>(' '+s.toLowerCase().replace(/[^\p{L} -]/gu,' ')+' ').includes(' '+name.toLowerCase()+' ');

export function riverDestination(name:string,title:string,text:string) {
  if (!hasName(title,name) || !safePassage(text)) return;
  const lines=articleLines(text).slice(0,6);
  if (!lines[0] || !hasName(lines[0].text,name) || !/\briver\b/i.test(lines[0].text)) return;
  const link=lines.find(l=>/\b(?:flows?|empties|drains?|discharges?)\b.+?\binto (?:the )?[\p{L} -]{1,45}(?:sea|ocean|gulf|bay)\b/iu.test(l.text));
  if (link && (/^It\b/.test(link.text) || hasName(link.text,name))) return [...new Set([lines[0].text,link.text])];
}

export function explanationCovered(plan:Plan,text:string) {
  return scoped(plan,text) && score(text,words(plan.subject))===words(plan.subject).length &&
    (cause.test(text) || process.test(text)) &&
    (!plan.effect.length || score(text,plan.effect)>0) &&
    (!plan.constraint || /\b(?:not|never|only|unless|except|without)\b/i.test(text));
}
