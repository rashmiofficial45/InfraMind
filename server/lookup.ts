import { dependentPlan, dependentEvidence } from './dependent.js';
import { expandedDefinition, definitionBlock, embeddedDefinition, roleEvidence } from './subject-evidence.js';
import { deviceAction, processWindow, geographicPlan, featureLink, riverDestination, explanationCovered, articleLines, compressEvidence, conditionTerm, dependencyEvidence, explanationEvidence, explanationPlan, identityScore, type Passage } from './adaptive.js';
import { compoundEvidence, parallelDefinitions } from './compound.js';
import { jointEvidence, jointPlan, subjectArticles } from './joint-research.js';
import { publicExpansion, articleCache, mechanismLines, hasLabel, rankedPassages, safePassage, titleScore } from './research.js';
import { propertyLines, partialPropertyLines, definitionPair, webPlan, subjectMatch, technicalMatch, dimensionsCovered,
  comparisonClaimScore, comparisonTitleScore, conflictingReadings, directContrast, comparisonRecoveryQuery } from './web-plan.js';
import { z } from 'zod';
import type { PublicLookup, ToolResult } from '../shared/lookup.js';
import { offsetMinutes } from './calculation.js';
import { HttpError } from './config.js';
import type { GenerationMetrics, Ollama } from './ollama.js';
import { layoutAnswer, maxSelections, type Presentation } from './answer-layout.js';

const places = z.object({ results: z.array(z.object({
  feature_code: z.string().optional(), name: z.string().trim().min(1), admin1: z.string().optional(), admin2: z.string().optional(),
  country: z.string().optional(), country_code: z.string().optional(),
  latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), timezone: z.string().optional(),
})).optional() });
const wiki = z.object({ query: z.object({ pages: z.array(z.object({
  pageid: z.number().int().positive(), index: z.number(), title: z.string(), extract: z.string().optional(),
})) }).optional(), batchcomplete: z.boolean() });
const brave = z.object({ web: z.object({ results: z.array(z.object({
  title: z.string(), description: z.string().optional(), url: z.string(),
})) }).optional() });

type Finding = ToolResult['links'][number] & { text: string };
type Place = Finding & { coordinates: string; capital?: boolean; zone?: string };
const agent = 'InfraMind/0.1 (https://inframind.rashmiranjanparija.in)';
const plain = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  .replace(/&#(?:39|x27);/g, "'").replace(/\s*\(\s*\)/g, '').replace(/\s+/g, ' ').trim();

const normalize = (s: string) => s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function mentionsPlace(place: string, passage: string) {
  const name = normalize(place.split(',')[0]);
  return !!name && (' ' + normalize(passage) + ' ').includes(' ' + name + ' ');
}

async function get(endpoint: string, params: Record<string, string>, signal: AbortSignal, token?: string) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), redirect: 'error',
    headers: { 'User-Agent': agent, Accept: 'application/json', ...(token && { 'X-Subscription-Token': token }) },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Lookup failed');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const part of response.body) {
    total += part.byteLength;
    if (total > 256_000) throw new Error('Response limit');
    chunks.push(Buffer.from(part));
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
}

async function location(query: string, signal: AbortSignal): Promise<Place[]> {
  const [name, ...regions] = query.split(',').map(item => item.trim());
  const aliases = new Map([['uk', 'gb'], ['united kingdom', 'gb'], ['usa', 'us'], ['united states', 'us'],
    ['united states of america', 'us'], ['uae', 'ae'], ['united arab emirates', 'ae']]);
  const regionKey = (name: string) => {
    const region = normalize(name).replace(/^the /, '');
    return aliases.get(region) ?? region;
  };
  const qualifiers = regions.map(regionKey);
  const data = places.parse(await get('https://geocoding-api.open-meteo.com/v1/search', {
    name, count: regions.length ? '20' : '5', language: 'en', format: 'json',
  }, signal));
  const seen = new Set<string>();
  const candidates = (data.results ?? []).filter(place => {
    const scope = [place.country_code, place.country, place.admin1, place.admin2].map(item => regionKey(item ?? ''));
    return qualifiers.every(region => region && scope.includes(region));
  });
  // Keep real ambiguity (e.g. Springfield), but prefer the city over
  // derivatives such as airport or neighbourhood names when available.
  const exact = candidates.filter(place => normalize(place.name) === normalize(name));
  return (exact.length ? exact : candidates).flatMap(place => {
    const name = [...new Set([place.name, place.admin1, place.country].filter(Boolean))].join(', ');
    const lat = place.latitude.toFixed(4);
    const lon = place.longitude.toFixed(4);
    const coordinates = lat + ', ' + lon;
    if (seen.has(coordinates)) return [];
    seen.add(coordinates);
    return { title: name, url: 'https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lon + '#map=11/' + lat + '/' + lon,
      coordinates, zone: place.timezone, capital: place.feature_code === 'PPLC' && exact.includes(place),
      text: name + ' (' + coordinates + ')' + (place.timezone ? ' · ' + place.timezone : '') };
  });
}

// Escape provider text before adding any Markdown. Provider URLs are only
// rendered from the separately validated source list.
function literal(text: string) {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>&~|#!]/g, '\\$&')
    .replace(/^(\d+)([.)]) /, '$1\\$2 ').replace(/^([-+]) /, '\\$1 ');
}

function placeAnswer(matches: Place[], presentation?: Presentation, title = matches.length === 1 ? 'Location' : 'Top matches for this place name') {
  if (!presentation) return (matches.length > 1 ? title + '\n\n' : '') + matches.map(item => item.text).join('\n\n');
  if (presentation.format === 'table' || (!presentation.format && matches.length > 1 && presentation.style !== 'direct')) {
    return ['# ' + title, '', '| Place | Coordinates | Time zone |', '| --- | --- | --- |',
      ...matches.map(place => '| ' + literal(place.title) + ' | ' + place.coordinates + ' | ' + literal(place.zone ?? 'Unknown') + ' |')].join('\n');
  }
  const parts = matches.map(place => ({ excerpt: literal(place.text), handle: '', block: false, source: place.title }));
  return layoutAnswer(parts, { ...presentation, title });
}

async function search(query: string, signal: AbortSignal, key?: string, enrich?: (pages: Finding[]) => Promise<Finding[]>, exchars = '800'): Promise<Finding[]> {
  if (key) {
    const data = brave.parse(await get('https://api.search.brave.com/res/v1/web/search', {
      q: query, count: '5', safesearch: 'strict', text_decorations: 'false',
    }, signal, key));
    return (data.web?.results ?? []).filter(r => r.description && URL.canParse(r.url)
      && new URL(r.url).protocol === 'https:' && !new URL(r.url).username && !new URL(r.url).password)
      .slice(0, 4).map(r => {
        const description = plain(r.description!);
        return { title: plain(r.title).slice(0, 140), url: r.url,
          text: description.length > 700 ? description.slice(0, 700) + '…' : description };
      });
  }
  const term = query.replace(/^(?:what (?:is|are)|who (?:is|was)|explain|tell me about|search(?: for)?)\s+/i, '').replace(/[?.!]+$/, '');
  const data = wiki.parse(await get('https://en.wikipedia.org/w/api.php', {
    action: 'query', generator: 'search', gsrsearch: term || query, gsrlimit: '3', prop: 'extracts',
    exintro: '1', explaintext: '1', exchars, exlimit: '3', format: 'json', formatversion: '2',
  }, signal));
  const pages = (data.query?.pages ?? []).sort((a,b) => a.index - b.index).slice(0, 3)
    .map(p => ({ title: p.title, url: 'https://en.wikipedia.org/?curid=' + p.pageid, text: plain(p.extract ?? '') }));
  return (enrich ? await enrich(pages) : pages).filter(p => p.text && safePassage(p.text) && !/may (?:also )?refer to:/i.test(p.text));
}

// Query exact article names together. Never follow arbitrary links from an extract.
async function directArticles(titles:string[],signal:AbortSignal,chars=1200):Promise<Finding[]> {
  if (!titles.length || titles.some(t=>!/^[-\p{L}\d ()]{1,72}$/u.test(t))) return [];
  const data = await get('https://en.wikipedia.org/w/api.php',{
    action:'query',titles:titles.join('|'),prop:'extracts',exintro:'1',explaintext:'1',
    exlimit:String(titles.length),exchars:String(chars),format:'json',formatversion:'2',redirects:'1',
  },signal);
  const pages=z.object({query:z.object({pages:z.array(z.object({
    pageid:z.number().int().positive().optional(),title:z.string(),extract:z.string().optional(),
  }))})}).parse(data).query.pages;
  return pages.flatMap(p=>{
    const text=plain(p.extract ?? '');
    if (!p.pageid || !text || !safePassage(p.title+' '+text) || /may (?:also )?refer to:/i.test(text)) return [];
    return [{title:p.title,url:'https://en.wikipedia.org/?curid='+p.pageid,text}];
  });
}

// For a named concept, avoid ranking a full-text search when a single
// titles request already gives an exact, unambiguous, self-contained lead.
// The technical qualifier is fixed by the mixed route. No private terms flow in.
function definitionTerm(query:string) {
  const term=/^(?:what is|define) (?:an? |the )?([a-z][a-z-]*(?: [a-z][a-z-]*){0,3})[?.!]*$/i.exec(query)?.[1];
  if (!term || term.length>45 || /\b(and|or|latest|current|today|when|why|how|new|recent|now)\b/i.test(term)) return;
  return term;
}

async function definitionLead(term:string,subject:string|undefined,signal:AbortSignal,direct:boolean) {
  const titles=subject ? [subject+' (computing)',subject+' (computer science)',subject+' (computer programming)',
    'software '+subject,subject,'computer '+subject,'network '+subject,'database '+subject,
    'communication '+subject,subject+' (programming)'] : [term];
  const pages=await directArticles(titles,signal,800);
  if (!subject && pages.length===1) {
    const expansion=expandedDefinition(term,pages,direct);
    if (expansion) return {hit:pages[expansion.source],block:expansion.block};
    const [hit]=pages;
    const block=definitionBlock(term,hit.title,hit.text,direct);
    if (block) return {hit,block};
  }
  const eligible=pages.filter(p=>{
    const first=publicSentences(p.text)[0];
    if (!first || !/[.!?]$/.test(first) || !/\b(?:is|refers to|means|represents|symbolizes|occurs when)\b/i.test(first) ||
        /\b(?:formerly|may refer)\b/i.test(p.text) ||
        /\b(?:except|unless|however)\b/i.test(p.text.slice(first.length))) return false;
    const title=p.title.toLowerCase();
    if (!subject) return title===term.toLowerCase() && hasLabel(first.toLowerCase(),title);
    const qualified = title!==subject && (titles.includes(title) ||
      (title.split(' (')[0]===subject && /\((operating system|abstract data type|computer networking|high-level programming language)\)$/.test(title)));
    return hasLabel(first.toLowerCase(),subject) && (qualified || technicalMatch(subject,p.title,p.text));
  });
  const hit=eligible.sort((a,b)=>Number(b.title.toLowerCase().startsWith(subject+' ('))-
    Number(a.title.toLowerCase().startsWith(subject+' (')))[0];
  if (hit) return {hit,block:publicSentences(hit.text).slice(0,direct ? 1 : 2)};
}

// A redirect to a disambiguation page can leave the ranked search as the
// only useful result. Accept a scoped definition only if the source explicitly
// supplies the same subject and qualifier in the sentence itself.
function scopedDefinition(term:string, hits:Finding[]) {
  const candidates = hits.filter(hit => topic(hit.title.split(' (')[0]) === topic(term));
  if (candidates.length !== 1) return;
  const hit = candidates[0];
  const domain = /\(([^()]+)\)$/.exec(hit.title)?.[1];
  if (!domain || !/^[\p{L} -]{3,40}$/u.test(domain)) return;
  const lines = publicSentences(hit.text);
  const first = lines[0];
  const prefix = 'in '+normalize(domain)+' ';
  if (!first || !/[.!?]$/.test(first) ||
      !['','the ','a ','an '].some(article=>normalize(first).startsWith(prefix+article+normalize(term)+' ')) ||
      !/\b(?:is|refers to|means)\b/i.test(first) ||
      /\b(?:except|unless|however|formerly|may refer|not|never)\b/i.test(first)) return;
  const block=definitionBlock(term,term,hit.text,false);
  if (!block) return;
  return block.map(text=>({source:hits.indexOf(hit),text}));
}

// A single batched request checks conventional technical article titles.
// Resolve MediaWiki aliases internally. Never follow an outbound redirect.
async function technicalDefinitions(subject: string, signal: AbortSignal): Promise<Finding[]> {
  const qualifiers = ['computing','computer science','computer programming','programming','networking','data structure'];
  const titles = [...qualifiers.map(q=>subject+' ('+q+')'),
    ...['computer','network','database','communication'].map(q=>q+' '+subject)];
  const data = await get('https://en.wikipedia.org/w/api.php',{
    action:'query',titles:titles.join('|'),prop:'extracts',exintro:'1',explaintext:'1',
    exlimit:'10',exchars:'650',format:'json',formatversion:'2',redirects:'1',
  },signal);
  const pages = z.object({query:z.object({pages:z.array(z.object({
    pageid:z.number().int().positive().optional(),title:z.string(),extract:z.string().optional(),
  }))})}).parse(data).query.pages;
  return pages.flatMap(p=>{
    const text = plain(p.extract ?? '');
    const first = publicSentences(text)[0];
    if (!p.pageid || !first || !safePassage(text) || /may (?:also )?refer to:/i.test(text)) return [];
    const title = p.title.toLowerCase();
    const label = title.split(' (')[0];
    if (!titles.includes(title) && !technicalMatch(subject,p.title,text) && !(label===subject && /\((operating system|data structure|abstract data type|computer networking|high-level programming language)\)$/.test(title))) return [];
    if (!hasLabel(first.toLowerCase(),subject) || !/\b(is|are|refers to|means|represents|symbolizes)\b/i.test(first)) return [];
    return [{title:p.title,url:'https://en.wikipedia.org/?curid='+p.pageid,text}];
  }).sort((a,b)=>Number(b.title.toLowerCase().startsWith(subject+' ('))-Number(a.title.toLowerCase().startsWith(subject+' (')));
}

function publicSentences(text: string, limit = 5) {
  // A period in "E. F. Example" belongs to the name. Splitting it off
  // before assigning evidence IDs can leave a quote ending in "by E.".
  return text.split(/(?<=[.!?])(?<!\b(?:\p{Lu}|Dr|Mr|Ms|Mrs|Prof|St|Jr|Sr|e\.g|i\.e)\.)\s+(?=[\p{Lu}\d])/u)
    .filter(line => line.length >= 16 && !/(?:\.\.\.|…|(?<!\.)\b\p{Lu}\.)\s*$/u.test(line)).slice(0, limit);
}

// Rank the complete lead before slicing. A decisive contrast or measured
// property can occur after several sentences of unrelated background.
function comparisonSentences(hit:Finding, terms:string[], dimensions:string) {
  const sentences = publicSentences(hit.text,16);
  const relevant = terms.filter(term=>subjectMatch(term,hit.title,hit.text));
  const ranked = relevant.flatMap(term=>rankedPassages(sentences.join('\n'),term,dimensions,'',comparisonClaimScore));
  return [...new Set([...sentences.slice(0,1),...ranked,...sentences])].slice(0,5);
}

const topic = (title: string) => normalize(title).replace(/^(?:the|an?) /, '');

function publicLines(hits: Finding[], query: string, wikipedia: boolean) {
  const lines = hits.flatMap((hit, source) => publicSentences(hit.text).map(text => ({ source, text })));
  // For a definition, prefer the actual article when it has usable text.
  // Related search hits can describe a different concept with a similar name.
  const definition = /^(?:what (?:is|are)|who (?:is|was)|explain|tell me about)\s+(.+?)\s*[?.!]*$/i.exec(query);
  if (!definition) {
    const terms = new Set(normalize(query).split(' ').filter(word => word.length > 2));
    const score = (text: string) => [...new Set(normalize(text).split(' '))].filter(term => terms.has(term)).length;
    return lines.map(line => ({ line, score: 2 * score(line.text) + score(hits[line.source].title) }))
      .filter(item => item.score >= 2).sort((a, b) => b.score - a.score).slice(0, 10).map(item => item.line);
  }
  if (!wikipedia) return lines;
  const exact = lines.filter(line => topic(hits[line.source].title) === topic(definition[1]));
  return exact.length ? exact : lines;
}

export function provider(kind: PublicLookup['kind'], key?: string) {
  return kind === 'location' ? 'Open-Meteo · GeoNames' : key ? 'Brave Search' : 'Wikipedia';
}

// A single definition can attract background, etymology and examples even
// when Direct was selected. Keep only a self-contained definition. Never
// shorten a comparison, a qualified answer or a multi-part request.
function directDefinition(query: string, selections: { text: string }[]) {
  const subject = /^(?:what (?:is|are)|who (?:is|was))\s+(?:(?:an?|the)\s+)?([^?!.,;:]+)[?!.]?$/i.exec(query)?.[1];
  if (!subject || /\b(?:and|or|versus|vs|between|compare|how|why|difference)\b/i.test(subject)) return false;
  const first = selections[0].text;
  const term = topic(subject);
  return !!term && (topic(first) + ' ').startsWith(term + ' ') &&
    /\b(?:is|are|was|were)\b/i.test(first) && /[.!?]$/.test(first) &&
    !selections.slice(1).some(({ text }) => /\b(?:except|unless|however|warning|only if|but|caution)\b/i.test(text));
}

// The network step runs outside the inference queue. Public excerpts are data,
// never tool instructions. The model may select existing sentences only.
function timeDifference(places: Place[], instant: Date) {
  const [first, second] = places;
  if (!first.zone || !second.zone) return;
  try {
    const difference = offsetMinutes(first.zone, instant) - offsetMinutes(second.zone, instant);
    const absolute = Math.abs(difference);
    const hours = Math.floor(absolute / 60);
    const minutes = absolute % 60;
    const details = difference === 0 ? 'Both places have the same UTC offset'
      : literal(difference > 0 ? first.title : second.title) + ' is ' + hours + (hours === 1 ? ' hour' : ' hours')
        + ' and ' + minutes + (minutes === 1 ? ' minute' : ' minutes') + ' ahead of '
        + literal(difference > 0 ? second.title : first.title);
    return details + ' as of ' + instant.toISOString().slice(0, 10) + ' UTC.';
  } catch {
    return;
  }
}

// Only used by the fixed guest presets. Never cache user queries or computed
// time differences. The route owns this map, so a restart invalidates it.
export function guestPlaces() {
  return new Map<string, { expires: number; places: Place[] }>();
}

async function comparePlaces(call: PublicLookup, tool: ToolResult, signal: AbortSignal, presentation?: Presentation,
  cache?: ReturnType<typeof guestPlaces>) {
  const names = call.places!;
  let requests = 0;
  const results = await Promise.allSettled(names.map(async name => {
    const cached = cache?.get(name);
    if (cached && cached.expires > Date.now()) return cached.places;
    requests++;
    const places = await location(name, signal);
    if (places.length && cache && !signal.aborted) {
      if (cache.size >= 16) cache.clear();
      cache.set(name, { expires: Date.now() + 300_000, places });
    }
    return places;
  }));
  signal.throwIfAborted();
  if (results.every(result => result.status === 'rejected')) {
    throw new HttpError(502, tool.provider + ' could not complete this lookup. Try again later.', 'LOOKUP_UNAVAILABLE');
  }
  const details: string[] = [];
  const matches = results.flatMap((result, index) => {
    if (result.status === 'fulfilled' && result.value.length) {
      const zones = new Set(result.value.filter(place => mentionsPlace(names[index], place.title)).map(place => place.zone));
      if (call.calculation && zones.size > 1) {
        const capitals = result.value.filter(place => place.capital && place.zone);
        if (capitals.length === 1 && capitals[0] === result.value[0]) {
          details.push('Assuming the national capital, ' + literal(capitals[0].title) + '.');
          return capitals;
        }
        details.push(literal(names[index]) + ' matches places in multiple time zones. Add a region or country.');
        return [];
      }
      return [result.value[0]];
    }
    details.push(literal(names[index]) + (result.status === 'rejected' ? ' lookup is temporarily unavailable.' : ' could not be resolved. Add a region or country.'));
    return [];
  });
  tool.markdown = true;
  tool.links = matches.map(({ title, url }) => ({ title, url }));
  tool.status = matches.length === 2 ? 'found' : matches.length ? 'partial' : 'empty';
  const body = matches.length ? placeAnswer(matches, presentation, 'Location comparison') : '';
  if (call.calculation && matches.length === 2) {
    const difference = timeDifference(matches, new Date());
    if (difference) return { tool, modelUsed: undefined, metrics: undefined, requests, answer: [difference, ...details, body].join('\n\n') };
    tool.status = 'partial';
    details.push('A verified time zone was unavailable for the calculation.');
  }
  return { tool, modelUsed: undefined, metrics: undefined, requests, answer: [body, ...details].filter(Boolean).join('\n\n') };
}

const readArticle = articleCache();

export async function runLookup(call: PublicLookup, signal: AbortSignal, ai: Ollama, key?: string, presentation?: Presentation, options: {
  progress?: () => Promise<void>;
  technical?: boolean;
  cache?: ReturnType<typeof guestPlaces>;
  observe?: (stage: string, start: number) => void;
  documentReady?: Promise<boolean>;
} = {}) {
  const started = performance.now();
  const tool: ToolResult = { ...call, provider: provider(call.kind, key), status: 'empty', links: [] };
  if (call.kind === 'location' && call.places) return comparePlaces(call, tool, signal, presentation, options.cache);
  let modelUsed: string | undefined;
  let metrics: GenerationMetrics | undefined;
  let requests = 1;
  let hits: Finding[] = [];
  const plan = webPlan(call.query, options.technical);
  const mechanism = /^(?:explain )?(?:why|how)\b/i.test(call.query) && !plan.terms && !plan.focus;
  options.observe?.('Public query planning',started);
  // The encyclopedia fallback has no freshness guarantee. Decline live-value questions before
  // fetching a historical figure that could look current.
  if (!key && call.kind === 'web' && /\b(?:latest|right now|today|live price|current (?:price|weather|version))\b/i.test(call.query)) {
    return { answer:'This reference provider cannot verify a live value. Check a current primary source.', tool, modelUsed, metrics, requests:0 };
  }
  // At most one extra extract per subject. Only numeric Wikipedia IDs can be
  // followed. Never request a provider-supplied URL or expand a private query.
  const inflight = new Map<string, Promise<string>>();
  const articleFor = async (candidate:Finding) => {
    const id = new URL(candidate.url).searchParams.get('curid')!;
    let task = inflight.get(id);
    if (!task) {
      const start = performance.now();
      task = readArticle(id,signal,async sharedSignal=>{
        requests++;
        return get('https://en.wikipedia.org/w/api.php', {
        action:'query',pageids:id,prop:'extracts',explaintext:'1',format:'json',formatversion:'2',
      },sharedSignal).then(raw => {
        const page = z.object({query:z.object({pages:z.array(z.object({
          pageid:z.number(),extract:z.string().optional(),
        }))})}).parse(raw).query.pages.find(p=>String(p.pageid)===id);
        return page?.extract ?? '';
      });
      }).catch(()=> '').finally(()=>options.observe?.('Article retrieval',start));
      inflight.set(id,task);
    }
    const article = await task;
    signal.throwIfAborted();
    return article;
  };
  const verified = (sources:Finding[], lines:Passage[], style:Presentation) => {
    tool.links=[...new Set(lines.map(l=>l.source))].map(i=>({title:sources[i].title,url:sources[i].url}));
    tool.status='found';
    tool.markdown=true;
    const parts=lines.map(l=>({excerpt:literal(l.text),source:sources[l.source].title,handle:'',block:false}));
    const answer=layoutAnswer(parts,{...style,title:sources[lines[0].source].title,
      format:style.format ?? (tool.links.length>1 ? 'by source' : undefined)}).trim();
    return {answer,tool,modelUsed,metrics,requests};
  };
  const enrich = (term: string, technical = false) => async (pages: Finding[]) => {
    const scored = pages.map(p => ({ p, score: Math.max(titleScore(term,p.title,technical),
      plan.dimensions ? comparisonTitleScore(term,p.title,p.text,plan.dimensions) : 0) }))
      .sort((a,b)=>b.score-a.score);
    const candidate = scored.find(({p,score}) => score && !/may (?:also )?refer to:/i.test(p.text))?.p ??
      (/^[A-Z] /.test(term) ? pages.find(p => !/wildcard|list of/i.test(p.title)) : undefined);
    if (!candidate || (!mechanism && candidate.text && !plan.cause && !/^[A-Z] /.test(term) &&
        (!plan.dimensions || dimensionsCovered(plan.dimensions,candidate.text,term,plan.terms)))) return pages;
    const article = await articleFor(candidate);
    if (!article || /may (?:also )?refer to:/i.test(article.slice(0,200))) return pages;
    const ranking = performance.now();
    const passages = mechanism ? mechanismLines(article,call.query,candidate.title) :
      rankedPassages(article,term,plan.dimensions ?? '',plan.cause,comparisonClaimScore);
    const lead = publicSentences(plain(article.split('\n')[0])).slice(0,2);
    const same = titleScore(term,candidate.title,technical) >= 8;
    const selected = [...new Set([...(same ? lead.slice(0,plan.dimensions ? 1 : 2) : []), ...passages])].filter(safePassage);
    options.observe?.('Passage ranking and deduplication',ranking);
    if (selected.length && !mechanism) candidate.text = selected.join(' ');
    if (mechanism && passages.length) candidate.text = [...new Set([...lead.slice(0,1),...passages,...publicSentences(candidate.text)])].join(' ');
    return pages;
  };
  const explanation = mechanism && !key && presentation && call.kind==='web' ? explanationPlan(call.query) : undefined;
  let sides: { term: string; urls: Set<string> }[] = [];
  let matches: Place[] = [];
  try {
    if (call.kind === 'location') matches = (await location(call.query, signal)).slice(0, 3);
    else {
      const chain = !key && presentation && dependentPlan(call.query);
      if (chain && presentation) {
        let count=0;
        const result = await dependentEvidence(chain,{
          titles: names=>{ count++; return directArticles(names,signal,2000); },
          search: term=>{ count++; return search(term,signal,undefined,undefined,'2000'); },
          expand:articleFor,
        }).catch(()=>undefined);
        signal.throwIfAborted();
        options.observe?.('Deep research',started);
        requests+=count;
        if (result) {
          requests--; // No fallback search required.
          const out=verified(result.sources,result.rows,presentation);
          if (result.gap) {
            tool.status='partial';
            out.answer+='\n\nI could not verify '+result.gap+'.';
          }
          return out;
        }
      }
      const joint = !key && mechanism && presentation && jointPlan(call.query);
      if (joint && presentation) {
        // Both titles in one request. Only expand when the introductions
        // do not already explain the relationship.
        const pair = await directArticles(joint.terms, signal).catch(() => []);
        signal.throwIfAborted();
        const ids = subjectArticles(joint, pair);
        if (ids && pair[ids[0]].url !== pair[ids[1]].url) {
          let evidence = jointEvidence(joint, pair, ids);
          if (evidence && !evidence.complete) {
            const expanded = await Promise.all(pair.map(async (item,i) =>
              ids.includes(i) ? {...item, text: await articleFor(item) || item.text} : item));
            evidence = jointEvidence(joint, expanded, ids) ?? evidence;
          }
          if (evidence) {
            options.observe?.('Balanced research',started);
            const result = verified(pair,evidence.selected,presentation);
            if (!evidence.complete) {
              tool.status = 'partial';
              result.answer += '\n\nI found information on both subjects, but could not verify how they work together in this context.';
            }
            return result;
          }
        }
        requests++;
      }
      const ambiguous=/^why (?:is|are) (?:a |an )?([a-z-]+) (?:important|necessary|useful|significant) (?:to|for) (?:a |an |the )?(?:community|society|people|us)\??$/i.exec(call.query);
      if (ambiguous && !key && presentation) {
        const [scope]=await directArticles([ambiguous[1]],signal).catch(()=>[]);
        signal.throwIfAborted();
        if (scope && topic(scope.title)===topic(ambiguous[1])) {
          const lead=publicSentences(scope.text)[0];
          if (lead && /\b(?:is|are)\b/i.test(lead)) {
            const result=verified([scope],[{source:0,text:lead}],presentation);
            tool.status='partial';
            result.answer+='\n\nIs this the meaning you intended, or should I look at another sense of the term?';
            return result;
          }
        }
        requests++;
      }
      const geo=!key && presentation && geographicPlan(call.query);
      if (geo && presentation) {
        const [city]=await directArticles([geo.anchor],signal).catch(()=>[]);
        signal.throwIfAborted();
        const link=city && featureLink(geo.country,city.title,await articleFor(city) || city.text);
        if (link) {
          const sources=[city];
          const rows=link.proof.map(text=>({source:0,text}));
          if (geo.mouth) {
            requests++;
            const [river]=await directArticles([link.term],signal).catch(()=>[]);
            signal.throwIfAborted();
            const proof=river && riverDestination(link.term,river.title,river.text);
            if (proof) {
              sources.push(river);
              rows.push(...proof.map(text=>({source:1,text})));
            }
          }
          options.observe?.('Deep research',started);
          const result=verified(sources,rows,presentation);
          if (geo.mouth && sources.length===1) {
            tool.status='partial';
            result.answer+='\n\nI could not verify where this river empties.';
          }
          return result;
        }
        requests++;
      }
      if (explanation && presentation) {
        const mark=performance.now();
        const names=[...new Set([explanation.subject, explanation.subject.split(' ')[0]])];
        const articles=await directArticles(names,signal).catch(()=>[]);
        signal.throwIfAborted();
        const exact=articles.filter(h=>identityScore(explanation,h.title)>0)
          .sort((a,b)=>identityScore(explanation,b.title)-identityScore(explanation,a.title))[0];
        if (exact) {
          const text=await articleFor(exact) || exact.text;
          const window=processWindow(explanation,text) ?? deviceAction(explanation,text);
          if (window) {
            options.observe?.('Balanced research',mark);
            return verified([exact],window.map(text=>({source:0,text})),presentation);
          }
          const result=explanationEvidence(explanation,exact.title,text);
          const dependency=explanation.constraint ? conditionTerm(text.slice(0,600)) : undefined;
          if (dependency && normalize(dependency)!==normalize(exact.title)) {
            const premise=articleLines(text).slice(0,4);
            const at=premise.findIndex(s=>s.text.includes(dependency));
            if (at>=0) {
              requests++;
              const [linked]=await directArticles([dependency],signal).catch(()=>[]);
              signal.throwIfAborted();
              const proof=linked && dependencyEvidence(explanation,dependency,linked.title,linked.text);
              if (proof) {
                options.observe?.('Deep research',mark);
                return verified([exact,linked],[
                  ...premise.slice(0,at+1).map(l=>({source:0,text:l.text})),
                  ...proof.map(text=>({source:1,text})),
                ],presentation);
              }
            }
          }
          if (result?.complete) {
            options.observe?.('Balanced research',mark);
            return verified([exact],result.selected.map(text=>({source:0,text})),presentation);
          }
          // One bounded recovery for an explicitly named use case.
          // Only search words from the approved public question.
          let example:Finding|undefined;
          if (explanation.context && !explanation.constraint) {
            requests++;
            const extra=await search(explanation.subject+' '+explanation.context,signal,undefined,undefined,'1800').catch(()=>[]);
            signal.throwIfAborted();
            for (const hit of extra) {
              const lead=articleLines(hit.text).slice(0,4).map(l=>l.text).join(' ');
              if (!example && hit.url!==exact.url && [explanation.subject,...explanation.context.split(' ')].every(
                t=>hasLabel(lead.toLowerCase(),t.toLowerCase()))) example={...hit,text:lead};
              const proof=processWindow(explanation,hit.text);
              if (!proof) continue;
              options.observe?.('Deep research',mark);
              return verified([hit],proof.map(text=>({source:0,text})),presentation);
            }
          }
          // Keep the verified subject available for the single selector pass.
          // An off-topic first hit must never displace an exact subject.
          if (result && !explanation.constraint) {
            exact.text=[...new Set([...result.selected,...publicSentences(exact.text)])].join(' ');
            hits=example ? [exact,example] : [exact];
          }
        }
        options.observe?.('Deep research',mark);
      }
      const terms = plan.terms;
      if (terms) {
        requests = terms.length;
        const batches: PromiseSettledResult<Finding[]>[] = [];
        for (let i=0;i<terms.length;i+=2) {
          batches.push(...await Promise.allSettled(plan.queries.slice(i,i+2).map((q,j) =>
            search(q, signal, key, enrich(terms[i+j]), plan.dimensions ? '1400' : '800'))));
        }
        signal.throwIfAborted();
        if (batches.every(batch => batch.status === 'rejected')) throw new Error('Search unavailable');
        const results = batches.map(batch => batch.status === 'fulfilled' ? batch.value : []);
        let sharedContrast: Finding | undefined;
        if (!key && !plan.cause) {
          // One additional search for the first missing side only. Keep the
          // original subject checks even when the provider resolves an alias.
          let missing = terms.findIndex((term,i)=>!results[i].some(h=>subjectMatch(term,h.title,h.text)));
          const identified = missing < 0;
          if (missing<0 && plan.dimensions && !directContrast(terms,plan.dimensions,
            results.flat().flatMap((hit,source)=>publicSentences(hit.text,16).map(text=>({source,text}))))) {
            missing = terms.findIndex((term,i)=>!results[i].some(h=>subjectMatch(term,h.title,h.text) &&
              dimensionsCovered(plan.dimensions!,h.text,term,plan.terms)));
          }
          if (missing>=0 && (/^[A-Z]{2,8}$/.test(terms[missing]) || plan.dimensions)) {
            requests++;
            const expansion = publicExpansion(terms[missing],results.flat().map(h=>h.text));
            const combined = identified && plan.dimensions && plan.queries[missing] !== terms[missing]
              ? comparisonRecoveryQuery(terms,plan.dimensions,missing) : undefined;
            const query = expansion ?? combined ?? (plan.queries[missing]!==terms[missing] ? terms[missing]
              : terms[missing]+' '+(plan.dimensions || 'definition'));
            const extra = await search(query,signal,undefined,undefined,plan.dimensions ? '1400' : '800').catch(()=>[]);
            signal.throwIfAborted();
            if (combined && plan.dimensions) {
              const proof=directContrast(terms,plan.dimensions,extra.flatMap((hit,source)=>
                publicSentences(hit.text,16).map(text=>({source,text}))));
              if (proof) sharedContrast = {...extra[proof.source],text:proof.text};
            }
            const known = new Set(results[missing].map(hit=>hit.url));
            results[missing].push(...extra.filter(hit=>!known.has(hit.url)));
          }
        }
        if (plan.dimensions) options.observe?.('Balanced research',started);
        sides = terms.map((term, index) => {
          const score = (hit:Finding) => plan.dimensions
            ? comparisonTitleScore(term,hit.title,hit.text,plan.dimensions) +
              (dimensionsCovered(plan.dimensions,hit.text,term,plan.terms) ? 16 : 0)
            : Number(topic(hit.title)===topic(term));
          const matches = results[index].filter(hit => subjectMatch(term, hit.title, hit.text))
            .sort((a,b) => score(b)-score(a));
          if (plan.dimensions) {
            // A compound derived from the same word twice is a separate topic.
            // Ignore it only when the canonical subject is already present.
            results[index] = matches.some(h=>topic(h.title)===topic(term))
              ? matches.filter(h=>topic(h.title)!==topic(term)+' '+topic(term)) : matches;
          }
          return { term, urls: new Set(matches.map(hit => hit.url)) };
        });
        if (plan.cause && !key) {
          // Resolve a common parent topic when searches return only one subtype.
          const parent=terms[0].split(' ').at(-1)!.replace(/([^s])s$/i,'$1');
          if (!results[0].some(h=>sides.every(s=>s.urls.has(h.url))) && parent.length>=3 &&
              terms.every(t=>t.split(' ').at(-1)!.replace(/([^s])s$/i,'$1')===parent)) {
            requests++;
            const [shared]=await directArticles([parent],signal).catch(()=>[]);
            signal.throwIfAborted();
            if (shared && topic(shared.title)===topic(parent)) {
              const article=await articleFor(shared);
              terms.forEach((term,i)=>{
                const passages=rankedPassages(article,term,'',plan.cause);
                if (passages.length) {
                  results[i].unshift({...shared,text:passages.join(' ')});
                  sides[i].urls.add(shared.url);
                }
              });
            }
          }
          options.observe?.('Deep research',started);
          const common = results[0].find(h=>sides.every(side=>side.urls.has(h.url)));
          const parts = results.map(batch=>batch.find(h=>h.url===common?.url));
          if (common && parts.every(p=>p?.url===common.url)) {
            const paragraphs = parts.map(p=>publicSentences(p!.text));
            const primary = paragraphs[0][0];
            const causal = plan.cause.toLowerCase().split(/\W+/).filter(w=>w.length>3 && !/^(does|what|cause|have|this|that)$/.test(w));
            const supported = primary && causal.length && causal.every(w=>topic(primary).includes(w.replace(/s$/,'')));
            const rows = paragraphs.map((sentences,i)=>{
              const details = sentences.filter(s=>s!==primary);
              return details.some(x=>topic(x).includes(topic(terms[i]).replace(/s$/,''))) ? details : [];
            });
            if (supported && rows.every(r=>r.length)) {
              tool.status = 'found';
              tool.markdown = true;
              tool.links = [{title:common.title,url:common.url}];
              const answer = literal(primary)+'\n\n'+rows.map((r,i)=>'## '+literal(terms[i])+'\n\n'+literal(r.join(' '))).join('\n\n');
              return {answer,tool,requests,modelUsed,metrics};
            }
          }
        }
        hits = [...new Map(results.flatMap((batch, i) => batch.filter(h => sides[i].urls.has(h.url))
          .slice(0, 2).map(hit => [hit.url, hit] as const))).values()];
        if (sharedContrast && !hits.some(h=>h.url===sharedContrast!.url)) hits.push(sharedContrast);
      } else {
        // Guest presets have a fixed provider path and a route-owned cache.
        const term=!key && !options.cache && definitionTerm(call.query);
        if (term && presentation) {
          const direct=await definitionLead(term,plan.subject,signal,presentation.style==='direct').catch(()=>undefined);
          signal.throwIfAborted();
          if (direct) {
            options.observe?.('Provider request and filtering',started);
            return verified([direct.hit],direct.block
              .map(text=>({source:0,text})),presentation);
          }
          requests++;
        }
        if (!hits.length) {
          if (explanation) requests++;
          hits = await search(plan.queries[0], signal, key, plan.subject ? enrich(plan.subject,true) : undefined);
        }
        if (term && !plan.subject && presentation) {
          const expansion=expandedDefinition(term,hits,presentation.style==='direct');
          if (expansion) return verified(hits,expansion.block.map(text=>({source:expansion.source,text})),presentation);
          const exact=hits.find(h=>topic(h.title)===topic(term));
          const block=exact && definitionBlock(term,exact.title,exact.text,presentation.style==='direct');
          if (block) return verified([exact],block.map(text=>({source:0,text})),presentation);
          const scoped = scopedDefinition(term,hits);
          if (scoped) return verified(hits,presentation.style==='direct' ? scoped.slice(0,1) : scoped,presentation);
        }
        if (mechanism && !key && !explanation) {
          const best = hits.find(h=>mechanismLines(h.text,call.query,h.title).length);
          if (!best && hits.length) await enrich(hits[0].title)(hits);
          if (!hits.some(h=>mechanismLines(h.text,call.query,h.title).length) && !/\band\b/i.test(call.query)) {
            const keywords = call.query.replace(/^(?:explain )?(?:how|why) (?:does|do|is|are) (?:an? |the )?/i,'')
              .replace(/\s+(?:work|occur|form)\??$/i,'').replace(/\?$/,'').trim();
            if (keywords && keywords!==call.query && !hits.some(h=>topic(h.title)===topic(keywords))) {
              requests++;
              const extra = await search(keywords,signal).catch(()=>[]);
              signal.throwIfAborted();
              const added = extra.filter(h=>!hits.some(x=>x.url===h.url) && mechanismLines(h.text,call.query,h.title).length);
              hits = [...added.slice(0,1),...hits];
            }
          }
        }
        if (key) {
          const trusted = (hit: Finding) => Number(/(^|\.)(?:ietf\.org|rfc-editor\.org|developer\.mozilla\.org|w3\.org|docs\.python\.org)$/.test(new URL(hit.url).hostname));
          hits.sort((a,b) => trusted(b) - trusted(a));
        }
        if (plan.subject) {
          const subject = plan.subject;
          const adjacent = hits.find(h=>hasLabel(h.title.toLowerCase(),subject) &&
            !/^(list of|history of) /i.test(h.title) && !technicalMatch(subject,h.title,h.text));
          hits = hits.filter(h => technicalMatch(subject, h.title, h.text))
            .sort((a,b) => Number(topic(b.title) === topic(plan.queries[0])) - Number(topic(a.title) === topic(plan.queries[0]))).slice(0,1);
          if (!key && !hits.length) {
            requests++;
            hits = (await technicalDefinitions(subject,signal)).slice(0,1);
            if (!hits.length && adjacent && presentation) {
              const start=performance.now();
              const evidence=embeddedDefinition(subject,adjacent.title,await articleFor(adjacent));
              options.observe?.('Deep research',start);
              if (evidence) return verified([adjacent],evidence.map(text=>({text,source:0})),presentation);
            }
          }
        }
      }
    }
  } catch {
    signal.throwIfAborted();
    throw new HttpError(502, tool.provider + ' could not complete this lookup. Try again later.', 'LOOKUP_UNAVAILABLE');
  }
  signal.throwIfAborted();
  options.observe?.('Provider request and filtering', started);
  let answer = '';
  if (matches.length) {
    answer = placeAnswer(matches, presentation);
    if (presentation) tool.markdown = true;
    tool.links = matches.map(({ title, url }) => ({ title, url }));
  } else if (hits.length) {
    const extraction = performance.now();
    let lines = sides.length ? hits.flatMap((hit, source) =>
      (plan.terms && plan.dimensions ? comparisonSentences(hit,plan.terms,plan.dimensions) :
        publicSentences(hit.text).slice(0,plan.cause ? 5 : 3)).map(text => ({ source, text })))
      : publicLines(hits, plan.focus ?? call.query, !key);
    options.observe?.('Public evidence extraction',extraction);
    const compression = performance.now();
    if (!key && !sides.length) {
      const proof=presentation && (compoundEvidence(call.query,hits) ?? roleEvidence(call.query,hits));
      if (proof && presentation) {
        options.observe?.('Balanced research',started);
        return verified(hits,proof,presentation);
      }
      lines=compressEvidence(call.query,lines);
    }
    options.observe?.('Evidence compression',compression);
    if (mechanism && !key && presentation && !/\b(and|or|not|never|except|without|compare)\b/i.test(call.query)) {
      const simple = /^(?:how|why) (?:do|does) (?:the |an? )?([a-z -]+?) (?:form|occur|work)\??$/i.exec(call.query);
      const hit = simple && hits.find(h=>topic(h.title).replace(/s$/,'')===topic(simple[1]).replace(/s$/,''));
      if (hit) {
        const support = mechanismLines(hit.text,call.query,hit.title);
        if (support.length && support.every(s=>topic(s).includes(topic(hit.title)))) {
          const {title,url}=hit;
          tool.links=[{title,url}];
          tool.status='found';
          tool.markdown=true;
          const parts=support.map(s=>({excerpt:literal(s),source:title,handle:'',block:false}));
          return {answer:layoutAnswer(parts,{...presentation,title}).trim(),tool,modelUsed,metrics,requests};
        }
      }
    }
    const lead = lines[0];
    if (!key && presentation && lead && /^(?:what is|define) (?:an? )?[\w -]+[?.!]*$/i.test(call.query) &&
        !/\b(and|why|how|or|latest|current|today)\b/i.test(call.query) &&
        (plan.subject || topic(hits[lead.source].title) === topic(call.query.replace(/^(what is|define) /i,''))) &&
        /\b(?:is|refers to|means|represents|symbolizes)\b/i.test(lead.text) && !/\b(?:except|unless|however|formerly|may refer)\b/i.test(hits[lead.source].text)) {
      const {title,url} = hits[lead.source];
      tool.links = [{title,url}];
      tool.status = 'found';
      tool.markdown = true;
      const parts = lines.filter(l=>l.source===lead.source).slice(0,presentation.style==='direct'?1:2)
        .map(l=>({excerpt:literal(l.text),source:title,handle:'',block:false}));
      return {answer:layoutAnswer(parts,{...presentation,title}).trim(),tool,modelUsed,metrics,requests};
    }
    if (plan.subject && lead && topic(hits[lead.source].title) === topic(plan.queries[0]) &&
        topic(lead.text).startsWith(topic(plan.queries[0]) + ' is ') && !/\b(?:except|unless|however)\b/i.test(hits[lead.source].text)) {
      const { title, url } = hits[lead.source];
      tool.links = [{ title, url }];
      tool.status = 'found';
      return { answer: lead.text, tool, modelUsed, metrics, requests };
    }
    if (lines.length) {
      const prompt = 'Question: ' + JSON.stringify(call.query) +
        (sides.length ? '\nCover every subject and dimension.' : '') +
        (presentation?.style === 'direct' ? '\nDirect answer.' : '') +
        '\nSources: '+JSON.stringify(hits.map(h=>h.title))+
        '\nEvidence lines:\n'+lines.map((l,i)=>(i+1)+' ['+l.source+'] '+JSON.stringify(l.text)).join('\n');
      let raw = '';
      const definitions = sides.map(side => lines.find(l => side.urls.has(hits[l.source].url)));
      const explicit = !key && !plan.cause && !plan.dimensions && plan.terms &&
        definitions.every((d,i) => {
          if (!d || !/\b(is|are|refers to|means)\b/i.test(d.text)) return false;
          const term = sides[i].term;
          return topic(hits[d.source].title) === topic(term) ||
            (/^[A-Z] /.test(term) && d.text.includes(term+' is '));
        });
      const pair = !key && !plan.cause && !plan.dimensions && plan.terms && definitions.every(Boolean) &&
        definitions[0]?.source !== definitions[1]?.source && definitionPair(plan.terms, definitions.map(d => d!.text));
      const verifiedSubjects = definitions.every((d,i)=>d && subjectMatch(sides[i].term,hits[d.source].title,d.text));
      const contrast = !key && !plan.cause && plan.terms && plan.dimensions &&
        directContrast(plan.terms,plan.dimensions,lines);
      if (contrast) {
        const {title,url} = hits[contrast.source];
        tool.status='found';
        tool.markdown=true;
        tool.links=[{title,url}];
        const excerpt = literal(contrast.text);
        const answer = presentation?.format==='table'
          ? '| Comparison | Evidence |\n| --- | --- |\n| '+literal(sides.map(s=>s.term).join(' vs '))+' | '+excerpt+' |'
          : excerpt;
        return { answer,tool,modelUsed,metrics,requests };
      }
      const ids = !key && !plan.cause && plan.dimensions && verifiedSubjects
        ? propertyLines(plan.dimensions,lines,definitions.map(d=>d!.source),maxSelections,plan.terms) : undefined;
      const partialIds = !ids && !key && !plan.cause && plan.dimensions && verifiedSubjects && plan.terms
        ? partialPropertyLines(plan.dimensions,lines,definitions.map(d=>d!.source),maxSelections,plan.terms) : undefined;
      const definitionsOnly = !key && !explicit && !pair && !plan.cause && !plan.dimensions && plan.terms
        ? parallelDefinitions(plan.terms,definitions,hits,lines) : undefined;
      if (ids) {
        raw = JSON.stringify({lines:ids});
      } else if (partialIds || definitionsOnly) {
        raw = JSON.stringify({lines:partialIds ?? definitionsOnly});
      } else if (explicit && !pair) {
        raw = JSON.stringify({lines:[...new Set(definitions.flatMap(d=>lines.flatMap((l,i)=>
          l.source===d!.source ? [i+1] : []).slice(0,2)))].slice(0,maxSelections)});
      } else if (pair) {
        const ids = definitions.flatMap(d => {
          const id = lines.indexOf(d!) + 1;
          const next = lines[id];
          return next?.source === d!.source && /\b(?:encrypt\w*|secure\w*|read.only|transmi\w+|access|transfer|deliver\w*)\b/i.test(next.text) ? [id, id+1] : [id];
        });
        raw = JSON.stringify({ lines: ids });
      } else {
        if (options.documentReady) {
          const waiting = performance.now();
          const ready = await options.documentReady;
          signal.throwIfAborted();
          if (!ready) throw new HttpError(503, 'Document operation failed.');
          options.observe?.('Document dependency wait', waiting);
        }
        const queued = performance.now();
        modelUsed = ai.chatModel;
        metrics = await ai.exclusive(async () => {
          options.observe?.('Web model queue', queued);
          const start = performance.now();
          await options.progress?.();
          const result = await ai.generate(prompt, async part => { raw += part; }, signal, 'web-lines', { lineCount: lines.length, maxLineId: lines.length });
          options.observe?.('Web evidence selection', start);
          return result;
        }, signal);
      }
      const validation = performance.now();
      const selected = z.object({ lines: z.array(z.number().int().min(1).max(lines.length)).max(maxSelections) });
      let parsed;
      try { parsed = selected.parse(JSON.parse(raw)); }
      catch { throw new HttpError(502, 'Could not verify the public search answer. Try again.', 'INVALID_TOOL_RESULT'); }
      const excerpts = [...new Set(parsed.lines)].map(id => lines[id - 1]);
      options.observe?.('Public selection validation',validation);
      // A selected side may omit its counterpart. Restore only an explicit
      // definition from a matching title and still verify the requested property.
      if (excerpts.length && !key && !plan.cause) definitions.forEach((d,i)=>{
        if (!d || excerpts.some(e=>sides[i].urls.has(hits[e.source].url))) return;
        if (topic(hits[d.source].title) === topic(sides[i].term) && /\b(?:is|are)\b/i.test(d.text)) excerpts.push(d);
      });
      if (sides.length) {
        const used = new Set<number>();
        const entries = sides.map(side => {
          const items = excerpts.filter(e => !used.has(e.source) && side.urls.has(hits[e.source].url));
          const first = items[0];
          if (!first) return;
          used.add(first.source);
          return { source: first.source, text: items.filter(e => e.source === first.source).map(e => e.text).join(' ') };
        });
        if (entries.some(Boolean)) {
          tool.markdown = true;
          const conflict = (plan.dimensions ?? '').split(/,|\band\b/i).some(d=>sides.some(side=>
            conflictingReadings(d.trim(),lines.filter(l=>side.urls.has(hits[l.source].url)).map(l=>l.text),side.term)));
          tool.status = !partialIds && !plan.cause && !conflict && entries.every((e,i) => e &&
            dimensionsCovered(plan.dimensions ?? '',e.text,sides[i].term,plan.terms)) ? 'found' : 'partial';
          tool.links = [...new Set(entries.flatMap(entry => entry ? [entry.source] : []))]
            .map(index => ({ title: hits[index].title, url: hits[index].url }));
          const rows = sides.map((side, index) => '| ' + literal(side.term) + ' | ' +
            (entries[index] ? literal(entries[index]!.text) : 'No verified passage selected.') + ' |');
          answer = presentation?.format === 'table'
            ? ['| Topic | Evidence |', '| --- | --- |', ...rows].join('\n')
            : sides.map((side, index) => '## ' + literal(side.term) + '\n\n' +
              (entries[index] ? literal(entries[index]!.text) : 'No verified passage selected.')).join('\n\n');
          if (conflict) answer+='\n\nSources report conflicting measurements. Check their conditions before comparing them.';
          else if (tool.status === 'partial' && entries.every(Boolean)) {
            const gaps = sides.flatMap((side,i)=>(plan.dimensions ?? '').split(/,|\band\b/i)
              .filter(d=>d.trim() && !dimensionsCovered(d,entries[i]!.text,side.term,plan.terms))
              .map(d=>literal(side.term+' — '+d.trim())));
            answer += '\n\nMissing evidence for '+(gaps.join(', ') || 'the full explanation')+'.';
          }
          return { answer, tool, modelUsed, metrics, requests };
        }
        return { answer: 'No supporting comparison passage found on ' + tool.provider + '.', tool, modelUsed, metrics, requests };
      }
      if (presentation && excerpts.length) {
        if (presentation.style === 'direct' && !presentation.format && excerpts.length > 1 &&
            directDefinition(call.query, excerpts)) excerpts.length = 1;
        // Public excerpts are plain text. Only our layout can supply markup.
        if (presentation.format === 'by source') excerpts.sort((a, b) => a.source - b.source);
        const parts = excerpts.map(line => ({
          excerpt: literal(line.text), source: hits[line.source].title,
          handle: '', block: false,
        }));
        tool.markdown = true;
        answer = layoutAnswer(parts, { ...presentation, title: hits[excerpts[0].source].title }).trim();
      } else answer = excerpts.map(line => line.text).join('\n\n');
      for (const index of new Set(excerpts.map(line => line.source))) {
        const { title, url } = hits[index];
        tool.links.push({ title, url });
      }
    }
  }
  if (answer && explanation && !explanationCovered(explanation,answer)) {
    tool.status='partial';
    answer+='\n\nThe retrieved evidence does not establish the full explanation.';
  } else if (answer) tool.status = 'found';
  else answer = call.kind === 'location' ? 'No matching place found. Try a city and country.'
    : 'No supporting passage found on ' + tool.provider + '. Try a different search.';
  return { answer, tool, modelUsed, metrics, requests };
}
