import { maxSelections } from './answer-layout.js';

type Candidate = { line: number; text: string; title: string };
const qualifiers = /\b(?:prod(?:uction)?|stag(?:e|ing)|dev(?:elopment)?|test|actual|desired|active|deprecated|observed|target|v\d+(?:\.\d+)*|\d{4}-\d{2}-\d{2})\b/gi;
const scope = (s:string): string[] => (s.toLowerCase().match(qualifiers) ?? []).map(t=>
  t==='prod' ? 'production' : t==='dev' ? 'development' : t==='stage' ? 'staging' : t);

// Limit arbitration to a single explicit subject + property. Match scope
// against the quote itself. A date, filename or retrieval score is not authority.
export function disagreement(question:string, lines:Candidate[]) {
  const q = question.toLowerCase().replace(/[?.!]$/, '');
  // Compare only explicit statements of the exact same property and unit.
  const agreement = /^do (?:both |the )?(?:documents|files|reports|sources) agree (?:on|about) (?:the )?([\p{L}\d -]{3,90})$/u.exec(q);
  if (agreement) {
    const facts = lines.flatMap(line => {
      const fact = /^(?:the )?([\p{L}\d -]{3,90}?) (?:is|equals) ([$€£₹]?)(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(%| (?:USD|EUR|INR|kg|km|ms))?\.?$/iu.exec(line.text.trim());
      if (!fact || fact[1].toLowerCase() !== agreement[1]) return [];
      return [{id:line.line, title:line.title, unit:fact[2]+(fact[4]??''), value:Number(fact[3].replaceAll(',',''))}];
    });
    if (facts.length >= 2 && facts.length <= maxSelections && new Set(facts.map(f=>f.title)).size > 1 &&
        new Set(facts.map(f=>f.unit)).size === 1 && new Set(facts.map(f=>f.value)).size > 1) {
      return {ids:facts.map(f=>f.id),resolved:false,
        note:'The cited values disagree. Check their reporting dates and scope before choosing a figure.'};
    }
  }
  const owner = /^who owns (.+)$/.exec(q);
  const field = /^what is (?:the )?(.+?) (budget|quota|timeout|limit|port|owner|retry budget|retry limit|retention|capacity|version)$/.exec(q);
  // Strip qualifiers to match the underlying subject, but keep them on each fact for scope checks.
  // Production and staging can legitimately have different limits.
  const subject = (owner?.[1] ?? field?.[1] ?? '').replace(qualifiers,'').replace(/\s+/g,' ').trim();
  if (!/^[a-z][\w-]*(?: [\w-]+){0,3}$/.test(subject) || /\b(?:or|and|both|its|it)\b/.test(subject)) return;
  const property = owner ? 'owner' : field![2];
  const prefix = new RegExp('^(?:the )?'+subject+' '+(property==='owner'?'(?:is owned by|owner is)':property+' (?:is|equals)')+' (.+)$','i');
  const facts = lines.flatMap(l=>{
    const text = l.text.toLowerCase().replace(qualifiers,'').replace(/\s+/g,' ').trim();
    const value = prefix.test(text) ? l.text.split(/\b(?:is owned by|is|equals)\s+/i).at(-1)?.toLowerCase().replace(/\.$/,'') : undefined;
    if (!value || /\b(?:if|unless|except|possibly|not|might|may|previously|formerly)\b/.test(text)) return [];
    return [{id:l.line,value,scope:scope(l.text.split(/\b(?:is owned by|is|equals)\s+/i)[0])}];
  });
  if (new Set(facts.map(f=>f.value)).size < 2) return;
  const requested = scope(q);
  const matched = facts.filter(f=>requested.every(s=>f.scope.includes(s)));
  const resolved = requested.length && matched.length && new Set(matched.map(f=>f.value)).size===1 &&
    facts.every(f=>requested.every(s=>f.scope.includes(s) || f.scope.some(t=>category(t)===category(s))));
  const ids = facts.map(f=>f.id);
  if (ids.length>maxSelections) return {ids:[],resolved:false,note:'Too many competing records. Specify the environment, version and authoritative source.'};
  return {ids,resolved:!!resolved,note:resolved
    ? 'Use the entry explicitly marked '+requested.join(' ')+' for the requested scope. The other entries describe different scopes.'
    : 'These records differ. Confirm the environment, version, effective date and authoritative source before choosing a value.'};
}
function category(s:string) {
  if (/^v\d/.test(s)) return 'version';
  if (/^\d/.test(s)) return 'date';
  if (/^(active|deprecated)$/.test(s)) return 'lifecycle';
  if (/^(desired|actual)$/.test(s)) return 'state';
  if (/^(observed|target)$/.test(s)) return 'measurement';
  return 'environment';
}
