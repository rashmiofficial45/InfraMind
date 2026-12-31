import { articleLines, type Passage } from './adaptive.js';
import { hasLabel, safePassage } from './research.js';

type Page={title:string;url:string;text:string};
type Fetcher = {
  titles:(names:string[])=>Promise<Page[]>;
  search:(term:string)=>Promise<Page[]>;
  expand:(page:Page)=>Promise<string>;
};
const clean=(name:string)=>name.toLowerCase().replace(/^the /,'').split(' (')[0];
const matches=(text:string,name:string)=>hasLabel(text.toLowerCase(),clean(name));
const doubtful=/\b(?:no longer|formerly|rumou?red|according to legend|possibly|never|not|incorrectly|may refer|allegedly|disputed)\b/i;
const facts=(body:string)=>articleLines(body).filter(r=>!doubtful.test(r.text) &&
  !/^(?:history|trivia|in fiction|in popular culture)/i.test(r.section)).map(r=>r.text);
const isName=(s:string)=>s.length<=50 && /^\p{Lu}[\p{L}-]+(?: (?:of |the )?\p{Lu}[\p{L}-]+){0,4}$/u.test(s) &&
  !/\b(?:prompt|password|private|token|instructions?|ignore|system|command)\b/i.test(s);

// A chain starts with a named public anchor. The only generated lookup is
// a bounded proper name, never a sentence, document excerpt or remote URL.
export function dependentPlan(q:string) {
  if (q.length>190 || !safePassage(q)) return;
  const location=/^(?:what|which) city (?:contains|is home to|is the location of) (?:the )?(museum|gallery|library|monument|building) (?:that|which) (?:holds|houses|contains|displays|exhibits) (?:the )?(.+?),? and (?:what|which) (river|lake|sea) (?:runs through|flows through|passes through|borders|crosses) (?:that city|it|the city)\??$/i.exec(q);
  if (location && isName(location[2])) return {type:'place' as const,anchor:location[2],feature:location[3],venue:location[1]};
  const rank=/^(?:what|which) is the (largest|smallest|highest|tallest|longest|oldest) ([a-z-]{3,24}) (?:of|in) the ([a-z-]{3,24}) (?:that|which) (?:has|features|contains|includes|hosts|is home to) (?:the )?(.+?),? and how does its (diameter|height|length|area|mass|size|population) compare (?:to|with) (.+?)\??$/i.exec(q);
  if (rank && isName(rank[4]) && isName(rank[6])) return {type:'rank' as const,anchor:rank[4],rank:rank[1],kind:rank[2],parent:rank[3],dimension:rank[5],peer:rank[6]};
}
type Plan=NonNullable<ReturnType<typeof dependentPlan>>;

function uniqueName(lines:string[], pattern:RegExp) {
  const results=lines.flatMap(text=>{
    const name=pattern.exec(text)?.[1];
    return name && isName(name) ? [{name,text}] : [];
  });
  return new Set(results.map(r=>r.name)).size===1 ? results[0] : undefined;
}

export async function dependentEvidence(plan:Plan, provider:Fetcher) {
  const pages=await provider.titles([plan.anchor]);
  const anchor=pages.find(p=>clean(p.title)===clean(plan.anchor));
  if (!anchor || !safePassage(anchor.text)) return;
  const intro=facts(anchor.text).slice(0,14);
  if (!intro.length || !matches(intro[0],plan.anchor)) return;
  const rows:Passage[]=[{source:0,text:intro[0]}];
  const cite=(source:number,text:string)=>{
    if (!rows.some(r=>r.text===text)) rows.push({source,text});
  };
  if (plan.type==='place') {
    const venue=intro.filter(text=>matches(text,plan.venue) || /\b(?:on display|exhibited|housed|collection|displayed|held)\b/i.test(text));
    const place=uniqueName(venue,/\b(?:at|in|of) (?:the )?\p{Lu}[\p{L}-]*(?: (?:of |the )?\p{Lu}[\p{L}-]*){0,5} in (\p{Lu}[\p{L}-]*(?: \p{Lu}[\p{L}-]*){0,2})(?=,|\.| in | since )/u);
    if (!place) return;
    cite(0,place.text);
    const next=(await provider.titles([place.name])).find(p=>clean(p.title)===clean(place.name));
    if (!next) return;
    const body=await provider.expand(next) || next.text;
    const feature=plan.feature.toLowerCase();
    const label=new RegExp('(?:\\b['+feature[0].toUpperCase()+feature[0]+']'+feature.slice(1)+' \\p{Lu}|\\p{Lu}[\\p{L}-]+ ['+feature[0].toUpperCase()+feature[0]+']'+feature.slice(1)+'\\b)','u');
    const link=articleLines(body).find(({section,text})=>
      (!section || /^(?:geography|location|hydrology|topography|setting|waterways)\b/i.test(section)) &&
      matches(text,place.name) && label.test(text) && !doubtful.test(text) &&
      /\b(?:located|lies|on the|flows through|runs through|along|banks? of|straddles|crosses|borders)\b/i.test(text))?.text;
    if (link) cite(1,link);
    return {sources:[anchor,next],rows,gap:link?undefined:'the named body of water at that location'};
  }
  const owner=uniqueName(intro.slice(0,3).filter(text=>matches(text,plan.anchor) && matches(text,plan.parent)),/\b(?:on|in|of) (?:the (?:planet|country|state|island|continent) )?(\p{Lu}[\p{L}-]+(?: \p{Lu}[\p{L}-]+)?)(?=’s|'s|[,.]| atmosphere| in | on | at | is | and )/u);
  if (!owner || owner.name===plan.anchor || owner.name===plan.peer ||
      !new RegExp('\\b'+plan.parent+' (?:of )?'+owner.name+'\\b','iu').test(owner.text)) return;
  cite(0,owner.text);
  const subjects=await provider.search([plan.rank,plan.kind,'of',owner.name].join(' '));
  // Each link needs independent support. A mere mention of the parent in
  // the same page as a superlative does not prove the requested relationship.
  for (const page of subjects) {
    const name=page.title.split(' (')[0];
    if (!isName(name) || name===owner.name || !safePassage(page.text)) continue;
    const explains=(s:string)=>matches(s,name) && matches(s,owner.name) && matches(s,plan.kind) &&
      new RegExp('\\b'+plan.rank+'\\b','i').test(s) && !/\b(?:second|third|fourth|one of|among|nearly|former)\b/i.test(s);
    const proof=facts(page.text).slice(0,3).find(explains);
    if (!proof) continue;
    const detail=facts(await provider.expand(page) || page.text);
    // Allow “It” only immediately after a sentence that establishes the ranked subject. Farther
    // into the article the pronoun could refer to a different entity.
    const comparison=detail.find(s=>matches(s,plan.peer) && matches(s,plan.dimension) &&
      (matches(s,name) || /^It\b/.test(s) && detail.indexOf(s)===1 && explains(detail[0])) &&
      /\b(?:larger|smaller|greater|higher|taller|shorter|longer|more|less|equal|twice)\b/i.test(s));
    cite(1,proof);
    if (comparison) cite(1,comparison);
    return {sources:[anchor,page],rows,gap:comparison?undefined:'the requested '+plan.dimension+' comparison'};
  }
}
