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

export function rankedPassages(text: string, term: string, dimensions: string, cause = '',
  scoreProperty?: (part:string, text:string)=>number) {
  const lines = text.split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(s=>s.trim()).filter(s=>s.length >= 16 && s.length <= 560 && /[.!?]$/.test(s) && safePassage(s));
  const normalize = (s:string) => stem(s).replace(/bre$/, 'ber').replace(/([a-z]{3,}ic)al$/, '$1').replace(/([a-z]{4,}t)(?:ion|ive)$/, '$1');
  const target = tokens(term).map(normalize);
  const contains = (s:string) => {
    if (/^[A-Z] /.test(term)) return hasLabel(s,term);
    if (/^[A-Z]{2,8}$/.test(term)) return hasLabel(s,term) || hasLabel(s,term+'s');
    const words = tokens(s).map(normalize);
    if (!dimensions) return (' '+words.join(' ')+' ').includes(' '+target.join(' ')+' ');
    return target.every(t=>words.includes(t));
  };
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
    const best = lines.flatMap((s,i)=>{
      const score = scoreProperty ? scoreProperty(part,s) :
        keys.filter(w=>tokens(s).some(t=>t.includes(w.slice(0,5)))).length;
      if (!score) return [];
      // Prefer an explicit subject over a pronoun or stray comparison.
      return [{s,i,score:score+(contains(s) ? 3 : 0)}];
    }).sort((a,b)=>b.score-a.score || a.i-b.i)[0];
    if (best) chosen.add(best.s);
  }
  return [...chosen].slice(0,5);
}

// Only public article IDs are shared. A cancelled reader detaches without
// aborting a request still needed by another reader.
export function articleCache(capacity = 16, ttl = 120_000) {
  const ready = new Map<string,{text:string; expires:number}>();
  const pending = new Map<string,{promise:Promise<string>; readers:number; controller:AbortController}>();
  return async (id:string, signal:AbortSignal, load:(signal:AbortSignal)=>Promise<string>)=>{
    signal.throwIfAborted();
    if (!/^[1-9]\d*$/.test(id)) throw new Error('Invalid article ID');
    const cached = ready.get(id);
    if (cached && cached.expires>Date.now()) return cached.text;
    ready.delete(id);
    let job = pending.get(id);
    if (!job) {
      if (pending.size>=capacity) return load(signal);
      const controller = new AbortController();
      // The last reader can cancel and a replacement can start before this promise settles. Guard
      // both cache publication and cleanup so the old job cannot overwrite or remove its
      // successor.
      const promise = load(controller.signal).then(text=>{
        if (text && !controller.signal.aborted) {
          if (ready.size>=capacity) ready.delete(ready.keys().next().value!);
          ready.set(id,{text,expires:Date.now()+ttl});
        }
        return text;
      }).finally(()=>{if (pending.get(id)?.controller===controller) pending.delete(id);});
      job={controller,promise,readers:0};
      pending.set(id,job);
    }
    job.readers++;
    let cancel!:()=>void;
    const abort = new Promise<never>((_,reject)=>{
      cancel=()=>reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
    });
    try { return await Promise.race([job.promise,abort]); }
    finally {
      signal.removeEventListener('abort',cancel);
      if (!--job.readers && pending.get(id)===job) { pending.delete(id); job.controller.abort(); }
    }
  };
}

export function mechanismLines(text:string,query:string,title:string) {
  const terms = (s:string)=>tokens(s).map(stem).filter(t=>t.length>2 && !/^(?:the|what|how|why|doe|are|and|from|that|they|with|form|explain|occur|have|work)$/.test(t));
  const wanted = new Set(terms(query));
  if (!terms(title).some(t=>wanted.has(t))) return [];
  const lines=text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map(s=>s.trim());
  return lines.flatMap((s,i)=>{
    if (s.length<20 || s.length>480 || !/[.!?]$/.test(s) || !safePassage(s)) return [];
    const shared=[...new Set(terms(s).filter(t=>wanted.has(t)))];
    const causal=/\b(?:because|due to|results? (?:from|in)|caus(?:e[sd]?|ing)|formed by|leads? to|produced by|as a result|therefore|consequently)\b/i.test(s);
    return shared.length && causal ? [{s,i,score:shared.length}] : [];
  }).sort((a,b)=>b.score-a.score||a.i-b.i).slice(0,2).map(x=>x.s);
}

// Only accept a literal expansion in a public sibling article. Multiple
// expansions mean the term is ambiguous, so do not infer a meaning.
export function publicExpansion(term:string, leads:string[]) {
  if (!/^[A-Z]{2,8}$/.test(term)) return;
  const found = new Set<string>();
  for (const lead of leads) {
    if (!safePassage(lead)) continue;
    const prefix = lead.split('('+term+')');
    for (const part of prefix.slice(0,-1)) {
      const words = part.trim().split(/\s+/).slice(-term.length);
      if (words.every(w=>/^[a-z]{2,22}$/i.test(w)) && words.map(w=>w[0]).join('').toUpperCase()===term) {
        found.add(words.join(' ').toLowerCase());
      }
    }
  }
  if (found.size===1) return [...found][0];
}
