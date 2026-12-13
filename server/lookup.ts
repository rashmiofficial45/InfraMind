import { z } from 'zod';
import type { PublicLookup, ToolResult } from '../shared/lookup.js';
import { offsetMinutes } from './calculation.js';
import { HttpError } from './config.js';
import type { GenerationMetrics, Ollama } from './ollama.js';
import { layoutAnswer, maxSelections, selectionGoal, type Presentation } from './answer-layout.js';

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

async function search(query: string, signal: AbortSignal, key?: string): Promise<Finding[]> {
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
    exintro: '1', explaintext: '1', exchars: '800', exlimit: '3', format: 'json', formatversion: '2',
  }, signal));
  return (data.query?.pages ?? []).sort((a,b) => a.index - b.index).slice(0, 3)
    .filter(p => p.extract && !/may (?:also )?refer to:/i.test(p.extract))
    .map(p => ({ title: p.title, url: 'https://en.wikipedia.org/?curid=' + p.pageid, text: plain(p.extract!) }));
}

function publicSentences(text: string) {
  // A period in "E. F. Example" belongs to the name. Splitting it off
  // before assigning evidence IDs can leave a quote ending in "by E.".
  return text.split(/(?<=[.!?])(?<!\b(?:\p{Lu}|Dr|Mr|Ms|Mrs|Prof|St|Jr|Sr|e\.g|i\.e)\.)\s+(?=[\p{Lu}\d])/u)
    .filter(line => line.length >= 16 && !/(?:\.\.\.|…|(?<!\.)\b\p{Lu}\.)\s*$/u.test(line)).slice(0, 5);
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

async function comparePlaces(call: PublicLookup, tool: ToolResult, signal: AbortSignal, presentation?: Presentation) {
  const names = call.places!;
  const results = await Promise.allSettled(names.map(name => location(name, signal)));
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
    if (difference) return { tool, modelUsed: undefined, metrics: undefined, requests: names.length, answer: [difference, ...details, body].join('\n\n') };
    tool.status = 'partial';
    details.push('A verified time zone was unavailable for the calculation.');
  }
  return { tool, modelUsed: undefined, metrics: undefined, requests: names.length, answer: [body, ...details].filter(Boolean).join('\n\n') };
}

export async function runLookup(call: PublicLookup, signal: AbortSignal, ai: Ollama, key?: string, presentation?: Presentation) {
  const tool: ToolResult = { ...call, provider: provider(call.kind, key), status: 'empty', links: [] };
  if (call.kind === 'location' && call.places) return comparePlaces(call, tool, signal, presentation);
  let modelUsed: string | undefined;
  let metrics: GenerationMetrics | undefined;
  let requests = 1;
  let hits: Finding[] = [];
  let sides: { term: string; urls: Set<string> }[] = [];
  let matches: Place[] = [];
  try {
    if (call.kind === 'location') matches = (await location(call.query, signal)).slice(0, 3);
    else {
      const pair = /^(?:compare|(?:explain|show) the differences? between) (.+?) (?:with|and|versus|vs\.?) (.+?)(?: for .+)?[?.!]*$/i.exec(call.query);
      if (pair) {
        const terms = pair.slice(1, 3);
        requests = terms.length;
        const batches = await Promise.allSettled(terms.map(term => search(term, signal, key)));
        signal.throwIfAborted();
        if (batches.every(batch => batch.status === 'rejected')) throw new Error('Search unavailable');
        const results = batches.map(batch => batch.status === 'fulfilled' ? batch.value : []);
        sides = terms.map((term, index) => {
          const tokens = topic(term).split(' ').filter(word => word.length > 1);
          const other = topic(terms[1 - index]).split(' ');
          const distinguishing = tokens.filter(word => !other.includes(word));
          const required = distinguishing.length ? distinguishing : tokens;
          const matches = results[index].filter(hit => required.some(word => (' ' + topic(hit.title) + ' ').includes(' ' + word + ' ')));
          return { term, urls: new Set(matches.map(hit => hit.url)) };
        });
        hits = [...new Map([results[0][0], results[1][0], ...results[0], ...results[1]]
          .flatMap(hit => hit ? [[hit.url, hit] as const] : [])).values()].slice(0, 5);
      } else hits = await search(call.query, signal, key);
    }
  } catch {
    signal.throwIfAborted();
    throw new HttpError(502, tool.provider + ' could not complete this lookup. Try again later.', 'LOOKUP_UNAVAILABLE');
  }
  signal.throwIfAborted();
  let answer = '';
  if (matches.length) {
    answer = placeAnswer(matches, presentation);
    if (presentation) tool.markdown = true;
    tool.links = matches.map(({ title, url }) => ({ title, url }));
  } else if (hits.length) {
    const lines = publicLines(hits, call.query, !key);
    if (lines.length) {
      const prompt = 'Question: ' + JSON.stringify(call.query) + (presentation ? '\n' + selectionGoal(presentation) : '') +
        '\nSource titles: ' + JSON.stringify(hits.map(h => h.title)) +
        '\nEvidence lines:\n' + lines.map((line, i) => (i + 1) + ' [source ' + line.source + ']. ' + JSON.stringify(line.text)).join('\n');
      let raw = '';
      modelUsed = ai.chatModel;
      metrics = await ai.exclusive(() => ai.generate(prompt, async part => { raw += part; }, signal, 'lines'), signal);
      const selected = z.object({ lines: z.array(z.number().int().min(1).max(lines.length)).max(maxSelections) });
      let parsed;
      try { parsed = selected.parse(JSON.parse(raw)); }
      catch { throw new HttpError(502, 'Could not verify the public search answer. Try again.', 'INVALID_TOOL_RESULT'); }
      const excerpts = [...new Set(parsed.lines)].map(id => lines[id - 1]);
      if (sides.length) {
        const used = new Set<number>();
        const entries = sides.map(side => {
          const entry = excerpts.find(excerpt => !used.has(excerpt.source) && side.urls.has(hits[excerpt.source].url));
          if (entry) used.add(entry.source);
          return entry;
        });
        if (entries.some(Boolean)) {
          tool.markdown = true;
          tool.status = entries.every(Boolean) ? 'found' : 'partial';
          tool.links = [...new Set(entries.flatMap(entry => entry ? [entry.source] : []))]
            .map(index => ({ title: hits[index].title, url: hits[index].url }));
          const rows = sides.map((side, index) => '| ' + literal(side.term) + ' | ' +
            (entries[index] ? literal(entries[index]!.text) : 'No verified passage selected.') + ' |');
          answer = presentation?.format === 'table'
            ? ['| Topic | Evidence |', '| --- | --- |', ...rows].join('\n')
            : sides.map((side, index) => '## ' + literal(side.term) + '\n\n' +
              (entries[index] ? literal(entries[index]!.text) : 'No verified passage selected.')).join('\n\n');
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
  if (answer) tool.status = 'found';
  else answer = call.kind === 'location' ? 'No matching place found. Try a city and country.'
    : 'No supporting passage found on ' + tool.provider + '. Try a different search.';
  return { answer, tool, modelUsed, metrics, requests };
}
