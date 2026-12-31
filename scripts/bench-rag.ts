import { performance } from 'node:perf_hooks';
import { availableParallelism, arch, cpus, platform, totalmem } from 'node:os';
import { indexEvidence, linePrompt, planEvidence } from '../server/grounding.js';
import { hierarchy } from '../server/document-tree.js';
import { EmbeddingCache } from '../server/embedding-cache.js';
import { adaptiveOutputBudget } from '../server/prompt-budget.js';
import { measuredCosine, measuredCosineWithNorms, rank, squaredNorm, type Passage } from '../server/rag.js';
import type { Evidence } from '../shared/contracts.js';

// Deterministic PRNG (Mulberry32) so before/after benchmarks are 100% reproducible.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeVector(rand: () => number, dims: number): number[] {
  const v = new Array<number>(dims);
  for (let i = 0; i < dims; i++) v[i] = rand() * 2 - 1;
  return v;
}

const TOPICS = [
  'Harbor east maintenance window lasts 35 minutes for failover verification and DNS TTL checks.',
  'Harbor west maintenance window lasts 50 minutes with primary ingress rotation and TLS audit.',
  'Cobalt resolver cache expires after 28 seconds unless pinned by the upstream health monitor.',
  'Quarterly revenue table:\n| Metric | Q1 2025 | Q2 2025 |\n| --- | --- | --- |\n| Operating cost | $1,200 | $1,500 |',
  'Backup retention policy keeps encrypted snapshots for 30 days inside regional object storage.',
  'Incident escalation requires notifying the on-call SRE lead before draining traffic from node-a.',
];

function makeCorpus(size: number, dims: number, seed = 42): { passages: (Passage & { embeddingNorm?: number })[]; queryVector: number[]; query: string } {
  const rand = rng(seed);
  const queryVector = makeVector(rand, dims);
  const query = 'Compare Harbor east and Harbor west maintenance window durations and failover steps';
  const passages: (Passage & { embeddingNorm?: number })[] = [];
  for (let i = 0; i < size; i++) {
    const emb = makeVector(rand, dims);
    // Inject a few high-similarity signal chunks deterministically.
    if (i % Math.max(1, Math.floor(size / 8)) === 0) {
      for (let d = 0; d < dims; d++) emb[d] = queryVector[d] * 0.85 + emb[d] * 0.15;
    }
    const base = TOPICS[i % TOPICS.length];
    const text = `${base} Record ${i}: checksum sha-${i.toString(16)} timeout ${10 + (i % 90)}s retry ${1 + (i % 5)}.`;
    passages.push({
      recordId: `doc-${i % 20}`,
      passageId: `p-${i}`,
      kind: 'document',
      title: `Runbook-${i % 20}.pdf`,
      part: (i % 50) + 1,
      page: (i % 30) + 1,
      section: `Section ${(i % 8) + 1}`,
      text,
      embedding: emb,
    });
  }
  return { passages, queryVector, query };
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  return {
    n: sorted.length,
    medianMs: Number(pick(0.5).toFixed(3)),
    p90Ms: Number(pick(0.9).toFixed(3)),
    p95Ms: Number(pick(0.95).toFixed(3)),
    p99Ms: Number(pick(0.99).toFixed(3)),
    meanMs: Number((sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(3)),
  };
}

function benchRank(size: number, dims: number, iterations: number, useSimilarity: boolean, withNorms = false) {
  const { passages, queryVector, query } = makeCorpus(size, dims);
  const prepared = withNorms
    ? passages.map(p => ({ ...p, embeddingNorm: squaredNorm(p.embedding!) }))
    : passages;
  const qNorm = squaredNorm(queryVector);
  const scoreRow = (p: (typeof prepared)[number]) =>
    p.embeddingNorm !== undefined
      ? measuredCosineWithNorms(queryVector, p.embedding!, qNorm, p.embeddingNorm)
      : measuredCosine(queryVector, p.embedding!, qNorm);
  // Warmup
  for (let i = 0; i < 3; i++) {
    const scored = useSimilarity
      ? prepared.map(p => ({ ...p, similarity: new Map([[queryVector, scoreRow(p)]]) }))
      : prepared;
    rank(query, queryVector, scored, 4, 'hybrid');
  }
  const times: number[] = [];
  let topIds: string[] = [];
  const cpuBefore = process.cpuUsage();
  const heapBefore = process.memoryUsage().heapUsed;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const scored = useSimilarity
      ? prepared.map(p => ({ ...p, similarity: new Map([[queryVector, scoreRow(p)]]) }))
      : prepared;
    const hits = rank(query, queryVector, scored, 4, 'hybrid');
    times.push(performance.now() - t0);
    topIds = hits.map(h => h.passageId ?? h.recordId);
  }
  const cpu = process.cpuUsage(cpuBefore);
  const heapDeltaMiB = Number(((process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024)).toFixed(2));
  return {
    size,
    dims,
    mode: useSimilarity ? (withNorms ? 'space-cursor-sim+norm' : 'space-cursor-sim') : (withNorms ? 'team-rank+norm' : 'team-rank'),
    ...stats(times),
    cpuUserMs: Number((cpu.user / 1000).toFixed(2)),
    cpuSysMs: Number((cpu.system / 1000).toFixed(2)),
    heapDeltaMiB,
    topIds,
  };
}

function benchHierarchy(size: number, dims: number, iterations: number) {
  const { passages, queryVector } = makeCorpus(size, dims);
  const query = 'Compare "failover verification" in Runbook-0 and Runbook-1';
  const qNorm = squaredNorm(queryVector);
  const prepared = passages.map(p => ({ ...p, similarity: new Map([[queryVector, measuredCosine(queryVector, p.embedding!, qNorm)]]) }));
  // Warmup
  hierarchy(query, queryVector, prepared, 4);
  const times: number[] = [];
  let topIds: string[] = [];
  const cpuBefore = process.cpuUsage();
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const hits = hierarchy(query, queryVector, prepared, 4);
    times.push(performance.now() - t0);
    topIds = hits.map(h => h.passageId ?? h.recordId);
  }
  const cpu = process.cpuUsage(cpuBefore);
  return {
    size,
    dims,
    mode: 'hierarchy',
    ...stats(times),
    cpuUserMs: Number((cpu.user / 1000).toFixed(2)),
    cpuSysMs: Number((cpu.system / 1000).toFixed(2)),
    topIds,
  };
}

function benchPrompts() {
  // 1) Worst-case 48 × ~1500-char multi-doc excerpts
  const sources48: Evidence[] = Array.from({ length: 12 }, (_, doc) => ({
    id: doc + 1,
    recordId: `pdf-${doc}`,
    kind: 'document',
    title: `Operations-Guide-${doc}.pdf`,
    part: 1,
    page: doc + 1,
    text: Array.from({ length: 4 }, (__, s) =>
      `Section ${s + 1} doc ${doc}: service parameter configuration timeout retry backoff failover verification threshold metric value ${'x'.repeat(240)}.`
    ).join('\n\n'),
  }));
  const t0 = performance.now();
  const plan = planEvidence(sources48, 'Compare all services and failover thresholds across these PDFs.', 'Compare all services and failover thresholds across these PDFs.');
  const prompt = linePrompt('Compare all services and failover thresholds across these PDFs.', plan.lines, undefined, undefined, true);
  const buildMs = Number((performance.now() - t0).toFixed(3));

  // 2) Compact single-PDF prose lines (verifies legacy regex mismatch)
  const compactSources: Evidence[] = [{
    id: 1, recordId: 'single-pdf', kind: 'document', title: 'Short.pdf', part: 1, page: 1,
    text: 'The timeout is 45 seconds. The retry count is 3 attempts.',
  }];
  const compactLines = indexEvidence(compactSources, 'What is the timeout?');
  const compactPrompt = linePrompt('What is the timeout?', compactLines, undefined, undefined, true);
  const legacyRegexMatches = compactPrompt.match(/^\d+(?: \[source |\. ")/gm)?.length ?? null;

  // 3) Multilingual / CJK text
  const cjkSource: Evidence[] = [{
    id: 1, recordId: 'cjk-1', kind: 'document', title: '日本語ガイド.pdf', part: 1, page: 1,
    text: 'システムの設定は安全に行ってください。タイムアウトは四十五秒です。'.repeat(20),
  }];
  const cjkPlan = planEvidence(cjkSource, 'タイムアウトは？', 'タイムアウトは？');
  const cjkPrompt = linePrompt('タイムアウトは？', cjkPlan.lines, undefined, undefined, true);

  // 4) Large table preservation
  const tableRows = Array.from({ length: 24 }, (_, i) => `| Row-${i} | $${100 + i * 10} | $${120 + i * 12} |`);
  const tableSource: Evidence[] = [{
    id: 1, recordId: 'tbl-1', kind: 'document', title: 'Metrics.pdf', part: 1, page: 1,
    text: ['| Metric | Q1 | Q2 |', '| --- | --- | --- |', ...tableRows].join('\n'),
  }];
  const tablePlan = planEvidence(tableSource, 'Compare Row-0 and Row-23', 'Compare Row-0 and Row-23');
  const tablePrompt = linePrompt('Compare Row-0 and Row-23', tablePlan.lines, undefined, undefined, true);

  return {
    worstCase48: {
      lineCount: plan.lines.length,
      promptChars: prompt.length,
      approxCharsDiv4: Math.ceil(prompt.length / 4),
      estimatedPromptTokens: plan.promptBudget.estimatedPromptTokens,
      promptBudgetTokens: plan.promptBudget.promptBudgetTokens,
      droppedEvidenceCount: plan.promptBudget.droppedEvidenceCount,
      overflow: plan.promptBudget.promptOverflow,
      outputBudget: adaptiveOutputBudget('lines', 256, { lineCount: plan.lines.length, maxLineId: plan.lines.length }),
      buildMs,
    },
    compactPdf: {
      lineCount: compactLines.length,
      promptChars: compactPrompt.length,
      legacyRegexMatches,
      structuredOutputBudget: adaptiveOutputBudget('lines', 256, { lineCount: compactLines.length, maxLineId: compactLines.length }),
      sampleLine: compactPrompt.split('\n').slice(2),
    },
    multilingualCjk: {
      lineCount: cjkPlan.lines.length,
      promptChars: cjkPrompt.length,
      estimatedPromptTokens: cjkPlan.promptBudget.estimatedPromptTokens,
    },
    largeTable: {
      lineCount: tablePlan.lines.length,
      promptChars: tablePrompt.length,
      completeRows: (tablePrompt.match(/Row-\d+/g) ?? []).length,
    },
  };
}

async function benchEmbedCache() {
  const cache = new EmbeddingCache({ maxEntries: 256, maxBytes: 4 * 1024 * 1024, ttlMs: 600_000 });
  const rand = rng(99);
  const sampleVec = makeVector(rand, 1024);
  let upstreamCalls = 0;
  const loader = async (missing: string[]) => {
    upstreamCalls += missing.length;
    await new Promise(r => setTimeout(r, 20));
    return missing.map(() => sampleVec);
  };
  const tCold = performance.now();
  await Promise.all([
    cache.getOrLoadMany(['Compare Harbor east and west'], { model: 'qwen3-embedding:0.6b', scope: 'demo' }, loader),
    cache.getOrLoadMany(['Compare Harbor east and west'], { model: 'qwen3-embedding:0.6b', scope: 'demo' }, loader),
    cache.getOrLoadMany(['Compare Harbor east and west'], { model: 'qwen3-embedding:0.6b', scope: 'demo' }, loader),
  ]);
  const coldCoalescedMs = Number((performance.now() - tCold).toFixed(3));

  const warmTimes: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await cache.getOrLoadMany(['Compare Harbor east and west'], { model: 'qwen3-embedding:0.6b', scope: 'demo' }, loader);
    warmTimes.push(performance.now() - t0);
  }
  return {
    totalRequests: 23,
    upstreamCalls,
    coldCoalescedMs,
    warm: stats(warmTimes),
    stats: cache.getStats(),
  };
}

const dims = Number(process.env.BENCH_DIMS ?? 1024);
const report = {
  phase: process.env.BENCH_LABEL || 'phase2-optimized',
  timestamp: new Date().toISOString(),
  env: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model, cores: availableParallelism(), memoryGiB: Number((totalmem() / 1024 ** 3).toFixed(2)), node: process.version },
  dims,
  retrieval: [
    benchRank(100, dims, 30, false, false),
    benchRank(100, dims, 30, false, true),
    benchRank(1000, dims, 20, false, false),
    benchRank(1000, dims, 20, false, true),
    benchRank(5000, dims, 10, false, false),
    benchRank(5000, dims, 10, false, true),
    benchRank(5000, dims, 10, true, false),
    benchRank(5000, dims, 10, true, true),
    benchRank(12000, dims, 5, true, false),
    benchRank(12000, dims, 5, true, true),
    benchHierarchy(1000, dims, 10),
    benchHierarchy(5000, dims, 5),
  ],
  prompts: benchPrompts(),
  embeddingCache: await benchEmbedCache(),
};

console.log(JSON.stringify(report, null, 2));
