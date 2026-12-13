import { articleLines, type Passage } from './adaptive.js';
import { hasLabel, safePassage } from './research.js';

type Article = { title:string; text:string };
const names = (s:string,term:string)=>hasLabel(s.toLowerCase(),term.toLowerCase());
const risky = /\b(?:may (?:also )?refer|formerly|disputed|allegedly|reportedly|incorrectly|myth|misconception)\b/i;
const condition = /\b(?:however|except|unless|only if|provided that|in contrast|but not|instead of|not always)\b/i;

// Never turn "widget manager is ..." into "widget is ...". A separate
// article can define a requested term, but only with its own subject and verb.
export function embeddedDefinition(term:string, title:string, article:string) {
  if (!/^[a-z][a-z-]{2,35}$/.test(term) || !names(title,term) || !safePassage(title)) return;
  const statements=articleLines(article);
  const domain=/\b(?:software|comput(?:er|ing)|programming|application|network|operating system|developer|file system|code|libraries|programs?)\b/i;
  if (!domain.test(title+' '+statements.slice(0,2).map(l=>l.text).join(' '))) return;
  const head=new RegExp('^(?:In [a-z -]{3,32}, )?(?:(?:a|an|the) )?(?:software )?'+term+'(?: is|s are| refers to| means) ','i');
  for (const [i,line] of statements.entries()) {
    if (!head.test(line.text) || risky.test(line.text) || !domain.test(line.text) ||
        /\b(?:not|never|no longer|obsolete)\b/i.test(line.text)) continue;
    const next=statements[i+1];
    return next && next.section===line.section && condition.test(next.text) ? [line.text,next.text] : [line.text];
  }
}

// An extract often contains a useful definition *and* a qualification. Keep
// the whole continuous block through that qualification, even in direct mode.
// Reject truncation instead of silently stripping an incomplete condition.
export function definitionBlock(term:string, title:string, body:string, direct:boolean) {
  if (!safePassage(title+' '+body) || risky.test(body) || title.toLowerCase()!==term.toLowerCase()) return;
  const rows=articleLines(body);
  const lead=rows[0]?.text;
  if (!lead || !body.startsWith(lead)) return;
  const verb=/\b(?:is|refers to|means|represents|symbolizes|occurs when)\b/i.exec(lead);
  if (!verb) return;
  const subject=lead.slice(0,verb.index).toLowerCase().replace(/^in [^,]{1,48}, /,'')
    .replace(/^(?:a|an|the) /,'').split(/[,(]/)[0].trim();
  if (subject!==term.toLowerCase()) return;
  const end=rows.reduce((n,row,i)=>condition.test(row.text) ? i+1 : n,direct?1:2);
  if (end>4 || !body.startsWith(rows.slice(0,end).map(r=>r.text).join(' ')) ||
      condition.test(body.slice(rows.slice(0,end).map(r=>r.text).join(' ').length))) return;
  return rows.slice(0,end).map(r=>r.text);
}

const wordRoot=(s:string)=>s.toLowerCase().replace(/ies$/,'y').replace(/(?:ing|ed|es|s)$/,'').slice(0,5);
const roots=(s:string)=>new Set((s.match(/[a-z]{4,}/gi)??[]).map(wordRoot));
const mechanism=/\b(?:breaks? down|broken down|convert\w*|produc\w*|generat\w*|reduc\w*|regulat\w*|provid\w*|prevent\w*|transfer\w*|enabl\w*|cataly\w*|absorb\w*|controls?|release\w*|transport\w*|separat\w*)\b/i;

// Require a role AND an action, possibly in an adjacent sentence. An article
// title that merely resembles the topic supplies neither.
export function roleEvidence(query:string, hits:Article[]):Passage[] | undefined {
  const match=/^(?:explain|describe|what is) the (?:role|function|purpose) of (?:the )?([a-z-]{4,}) (?:in|during) ([a-z-]{4,})[?.!]*$/i.exec(query);
  if (!match) return;
  const [,subject,context]=match.map(wordRoot);
  for (const [source,hit] of hits.entries()) {
    const title=roots(hit.title);
    if (!title.has(subject) || !title.has(context) || !safePassage(hit.text)) continue;
    const rows=articleLines(hit.text).slice(0,4);
    const first=rows[0]?.text;
    if (!first || !roots(first).has(subject) || !roots(first).has(context)) continue;
    const pos=rows.findIndex(({text})=>mechanism.test(text) && roots(text).has(subject));
    if (pos<0 || rows.some(r=>risky.test(r.text) || /\b(?:never|not)\b/i.test(r.text))) continue;
    const extent=rows.reduce((n,r,i)=>condition.test(r.text)?Math.max(n,i+1):n,pos+1);
    return rows.slice(0,extent).map(({text})=>({source,text}));
  }
}

// A provider redirect can expand an abbreviation. Require agreement between
// the title's initials, explicit parenthetical label and grammatical subject.
// Never infer a sense from capital letters in an unrelated paragraph.
export function expandedDefinition(term:string, pages:Article[], direct:boolean) {
  if (!/^[A-Z]{2,8}$/.test(term)) return;
  const candidates=pages.flatMap((page,source)=>{
    const parts=page.title.split(/[- ]+/);
    if (parts.length!==term.length || parts.map(t=>t[0]).join('').toUpperCase()!==term ||
        !safePassage(page.title+' '+page.text) || risky.test(page.text)) return [];
    const first=articleLines(page.text)[0]?.text;
    if (!first || !first.includes('('+term+')')) return [];
    const noun=first.split('('+term+')')[0].trim().replace(/^(?:the|an?) /i,'');
    if (noun.toLowerCase()!==page.title.toLowerCase() ||
        !/^ (?:is|refers to|means) /i.test(first.split('('+term+')')[1])) return [];
    const block=definitionBlock(page.title,page.title,page.text,direct);
    return block ? [{source,block}] : [];
  });
  if (candidates.length===1) return candidates[0];
}
