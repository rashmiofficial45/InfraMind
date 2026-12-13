export function hasLabel(text: string, term: string) {
  const clean = (s: string) => ' '+s.replace(/[^\p{L}\d]+/gu,' ').trim()+' ';
  return clean(text).includes(clean(term));
}

// Rank intact passages locally. Public text is never interpreted as a tool call.
export const safePassage = (text: string) => !/(?:ignore|disregard|override|forget).{0,60}(?:instructions?|prompts?|rules?)|(?:system|assistant|developer)\s*:|reveal.{0,24}(?:secret|password|token)/i.test(text);
const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
const stem = (s: string) => s.replace(/s$/, '');
export function titleScore(term: string, title: string, technical: boolean) {
  const name = tokens(title).join(' ');
  const target = tokens(term).join(' ');
  if (name === target) return 10;
  if (technical && name === 'software '+target) return 11;
  if (technical && name.startsWith(target.replace(/e$/, '')) &&
      /\((computing|version control|programming|computer science)\)$/i.test(title)) return 9;
  if (/^[A-Z]{2,8}$/.test(term) && tokens(title).map(t=>t[0]).join('') === target) return 9;
  if (name.startsWith(target+' ' ) && title.includes('(')) return 8;
  if (target.includes(' ') && stem(name) === stem(target.split(' ').at(-1)!)) return 6;
  return 0;
}

export function rankedPassages(text: string, term: string, dimensions: string, cause = '') {
  const lines = text.split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(s=>s.trim()).filter(s=>s.length >= 16 && s.length <= 560 && /[.!?]$/.test(s) && safePassage(s));
  const target = tokens(term).map(stem).join(' ');
  const contains = (s: string) => /^[A-Z] /.test(term) ? hasLabel(s,term) : (' '+tokens(s).map(stem).join(' ')+' ').includes(' '+target+' ');
  const chosen = new Set<string>();
  const at = lines.findIndex(contains);
  if (at < 0) return [];
  if (cause) {
    const important = tokens(cause).filter(w=>w.length>3 && !/^(does|what|cause|have|this|that)$/.test(w));
    const primary = lines.find(s=>important.every(w=>tokens(s).map(stem).includes(stem(w))));
    if (primary) chosen.add(primary);
    if (at > 0 && /^(?:the|this|these|it|then|at these)\b/i.test(lines[at])) chosen.add(lines[at-1]);
  }
  chosen.add(lines[at]);
  for (const part of dimensions.split(/,|\band\b/i).filter(Boolean).slice(0,4)) {
    const keys = tokens(part).filter(w=>w.length>3 && !/^(when|they|their|what|which)$/.test(w));
    const best = lines.map((s,i)=>({s,i,score:keys.filter(w=>tokens(s).some(t=>t.includes(w.slice(0,5)))).length}))
      .filter(x=>x.score).sort((a,b)=>b.score-a.score || Number(contains(b.s))-Number(contains(a.s)) || a.i-b.i)[0];
    if (best) chosen.add(best.s);
  }
  return [...chosen].slice(0,5);
}
