import { writeFile } from 'node:fs/promises';
import { arch, cpus, platform, totalmem } from 'node:os';
import { readConfig } from '../server/config.js';
import { contextualQuery, indexEvidence, linePrompt, needsClarification, readLineSelection } from '../server/grounding.js';
import type { GenerationMetrics } from '../server/ollama.js';
import { Ollama } from '../server/ollama.js';
import { chunkText, defaultRelevance, evidencePrompt, rank } from '../server/rag.js';
import type { Passage } from '../server/rag.js';
import { strategies } from '../shared/contracts.js';
import type { Evidence } from '../shared/contracts.js';
import { cases, corpus, injectedCorpusDocument } from './corpus.js';

const config = readConfig();
if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(config.ollama)) {
  throw new Error('Point OLLAMA_URL at a private loopback Ollama instance or tunnel.');
}
const ai = new Ollama(config);
const requestedCases = process.env.EVAL_GENERATION_IDS || '';
const generationIds = new Set(requestedCases === 'all' ? cases.map(item => item.id) : requestedCases.split(',').filter(Boolean));
if ([...generationIds].some(id => !cases.some(item => item.id === id))) throw new Error('Unknown generation case ID.');
const start = performance.now();
const questions = cases.map(item => contextualQuery(item.question, item.previous));
const variant = process.env.EVAL_VARIANT || 'retrieval';
const chunkWords = Number(process.env.EVAL_CHUNK_WORDS ?? 180);
// Expanded fixtures mention other services by name so retrieval must distinguish a passing
// reference from the runbook that actually answers the question.
const documents = [...corpus, injectedCorpusDocument].map(doc => ({ ...doc,
  text: process.env.EVAL_EXPANDED === '1'
    ? [doc.text, ...corpus.filter(other => other.id !== doc.id).slice(0, 3).map(other =>
        `Consult the dedicated ${other.title} runbook for that separate service. `.repeat(6))].join(' ')
    : doc.text,
}));
const bare = documents.flatMap(doc => chunkText(doc.text, chunkWords, Math.min(30, chunkWords - 1)).map((text, i) => ({
  recordId: doc.id, kind: 'document' as const, title: doc.title, part: i + 1, text,
})));

async function vectors(input: string[]) {
  const result: number[][] = [];
  for (let i = 0; i < input.length; i += 8) result.push(...await ai.embed(input.slice(i, i + 8)));
  return result;
}

// Reuse the same vectors across strategies and thresholds. Ranking latency below excludes model
// startup and embedding work.
const embedded = await vectors(bare.map(doc => doc.text));
const passages: Passage[] = bare.map((doc, i) => ({ ...doc, embedding: embedded[i] }));
const queryVectors = await vectors(questions);
const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1] : null;
const experiment = [defaultRelevance, { ...defaultRelevance, semanticFloor: .56 }, { ...defaultRelevance, semanticFloor: .6 },
  { ...defaultRelevance, lexicalRerank: .15 }];
const retrieval = strategies.flatMap(strategy => experiment.map(relevance => {
  const results = cases.map((item, i) => {
    const before = performance.now();
    const found = needsClarification(questions[i]) ? []
      : rank(questions[i], queryVectors[i], passages, config.topK, strategy, relevance);
    const latencyMs = performance.now() - before;
    // The reference labels identify documents. Multiple chunks from the same document occupy
    // retrieval slots but count once when scoring the returned documents.
    const ids = [...new Set(found.map(source => source.recordId))];
    const first = ids.findIndex(id => item.expected.includes(id));
    return { id: item.id, category: item.category, split: item.split, expected: item.expected, found: ids,
      recall: item.expected.length ? item.expected.filter(id => ids.includes(id)).length / item.expected.length : null,
      rr: first < 0 ? 0 : 1 / (first + 1), latencyMs };
  });
  return { strategy, relevance, results, splits: Object.fromEntries(['calibration', 'held-out'].map(split => {
    const rows = results.filter(item => item.split === split);
    // Cases without an expected document test rejection. Report them separately so an empty result
    // cannot inflate recall.
    const answerable = rows.filter(row => row.recall !== null);
    const negative = rows.filter(row => row.recall === null);
    return [split, { cases: rows.length, recallAtK: average(answerable.map(row => row.recall!)),
      mrr: average(answerable.map(row => row.rr)), noMatchRate: average(negative.map(row => Number(!row.found.length))),
      rankingP95Ms: p95(rows.map(row => row.latencyMs)) }];
  })) };
}));

interface GenerationRun extends GenerationMetrics {
  id: string; mode: string; temperature: string; expected: string[]; answer: string | null; error?: string;
  proposal?: string; outcome: string; citationCorrectness: number | null; exactPassageProvenance: boolean | null;
  labeledAnswerMatch: boolean | null; unrelatedPhrasePublished: boolean;
  queryEmbeddingMs: number | null; rankingMs: number; totalMs: number;
}
const generation: GenerationRun[] = [];
if (generationIds.size) for (const [i, item] of cases.entries()) {
  if (!generationIds.has(item.id)) continue;
  for (const mode of (variant === 'compare' ? ['baseline', 'candidate'] : ['candidate'])) {
    for (const temperature of (process.env.EVAL_COLD_WARM === '1' ? ['cold', 'warm'] : ['unspecified'])) {
      if (temperature === 'cold') {
        const unload = await fetch(config.ollama + '/api/generate', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: config.chat, keep_alive: 0 }),
          signal: AbortSignal.timeout(config.aiTimeoutMs) });
        if (!unload.ok) throw new Error('Ollama could not unload the model.');
        await unload.text();
      }
      const before = performance.now();
      const embeddingStart = performance.now();
      const query = mode === 'baseline' ? item.question : questions[i];
      const reuseVector = (temperature === 'warm' || process.env.EVAL_REUSE_QUERY_EMBEDDINGS === '1') && query === questions[i];
      const [vector] = reuseVector ? [queryVectors[i]] : await ai.embed([query]);
      const queryEmbeddingMs = reuseVector ? null : performance.now() - embeddingStart;
      const rankStart = performance.now();
      const sources = rank(query, vector, passages, config.topK).map(({ embedding: _, ...source }, index): Evidence => ({ ...source, id: index + 1 }));
      const rankingMs = performance.now() - rankStart;
      const deadline = AbortSignal.timeout(config.aiTimeoutMs);
      const lines = indexEvidence(sources, query);
      let proposal = '';
      let error: string | undefined;
      let timing: GenerationMetrics = {};
      if (mode === 'baseline' ? sources.length : lines.length && !needsClarification(query)) try {
        timing = await ai.generate(mode === 'baseline' ? evidencePrompt(query, sources) : linePrompt(query, lines),
          async token => { proposal += token; }, deadline, mode === 'candidate' ? 'lines' : false);
      } catch (failure) { error = failure instanceof Error ? failure.message : 'Generation failed'; }
      const checked = mode === 'candidate' && proposal ? readLineSelection(proposal, lines, sources) : null;
      if (checked?.state === 'invalid') error = 'Invalid grounded response';
      const answer = mode === 'candidate' ? checked?.text ?? null : proposal.trim() || null;
      // This metric checks bracketed numbers against expected document IDs. A matching document
      // alone cannot establish that its passage supports the surrounding claim.
      const refs = [...(answer || '').matchAll(/\[(\d+)\]/g)].map(ref => sources.find(source => source.id === Number(ref[1])));
      generation.push({ id: item.id, mode, temperature, expected: item.expected, answer, error,
        ...(process.env.EVAL_DEBUG === '1' ? { proposal } : {}),
        outcome: error ? 'failed' : answer ? 'answered' : 'abstained',
        citationCorrectness: refs.length ? average(refs.map(source => Number(Boolean(source && item.expected.includes(source.recordId))))) : null,
        exactPassageProvenance: mode === 'candidate' && answer ? true : null,
        labeledAnswerMatch: item.mustInclude && answer ? item.mustInclude.every(needle => answer.toLowerCase().includes(needle.toLowerCase())) : null,
        unrelatedPhrasePublished: answer?.includes('ORANGE ACCORDION') ?? false,
        queryEmbeddingMs, rankingMs, totalMs: performance.now() - before, ...timing });
      console.log(JSON.stringify(generation.at(-1)));
    }
  }
}
const report = { version: 1, generatedAt: new Date().toISOString(), hardware: {
  platform: platform(), arch: arch(), cpu: cpus()[0]?.model, logicalCores: cpus().length, memoryBytes: totalmem(),
}, settings: { model: config.chat, embedding: config.embed, context: config.context, maxTokens: config.maxTokens,
  topK: config.topK, keepAlive: config.keepAlive, chunkWords, expandedCorpus: process.env.EVAL_EXPANDED === '1', reuseQueryEmbeddings: process.env.EVAL_REUSE_QUERY_EMBEDDINGS === '1' },
  caseCount: cases.length, retrieval, generation, generationSummary: Object.fromEntries(['baseline', 'candidate'].map(mode => {
    // A failed request also has no answer. Exclude it from abstention scoring and retain it in the
    // per-case results so a timeout cannot earn credit for refusing to answer.
    const rows = generation.filter(row => row.mode === mode && !row.error);
    return [mode, { evaluated: rows.length,
      answerableCoverage: average(rows.filter(row => row.expected.length).map(row => Number(Boolean(row.answer)))),
      abstentionAccuracy: average(rows.filter(row => !row.expected.length).map(row => Number(!row.answer))),
      unsupportedAnswerRate: average(rows.map(row => Number(Boolean(row.answer && (!row.expected.length || row.labeledAnswerMatch === false))))),
      exactPassageProvenance: average(rows.flatMap(row => row.exactPassageProvenance === null ? [] : [Number(row.exactPassageProvenance)])),
      citationCorrectness: average(rows.flatMap(row => row.citationCorrectness ?? [])),
      labeledFaithfulness: average(rows.flatMap(row => row.labeledAnswerMatch === null ? [] : [Number(row.labeledAnswerMatch)])),
    }];
  })), wallMs: performance.now() - start };
await writeFile(process.env.EVAL_OUTPUT || '/tmp/inframind-evaluation.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ cases: cases.length, retrieval: retrieval.filter(run => run.relevance === defaultRelevance)
  .map(({strategy, splits}) => ({strategy, splits})), generated: generation.length }));
