import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { benchmarkPdf } from './benchmark-fixtures.mjs';

const repo = resolve(process.env.INFRAMIND_EVAL_BUILD ?? process.cwd());
const output = resolve(process.env.INFRAMIND_EVAL_OUTPUT ?? '/tmp/inframind-production-eval');
const manifestPath = process.env.INFRAMIND_EVAL_MANIFEST;
const includeGeneration = process.env.INFRAMIND_EVAL_GENERATE ?? '';
const fromBuild = file => import(pathToFileURL(join(repo, 'dist-server/server', file)).href);
const require = createRequire(join(repo, 'package.json'));
const mongoose = require('mongoose');
const { readConfig } = await fromBuild('config.js');
const { createApp } = await fromBuild('app.js');
const { bootstrapAdmin } = await fromBuild('auth.js');
const { Chunk, Document, Operation, Session, User } = await fromBuild('models.js');
const { Retrieval } = await fromBuild('retrieval.js');
const { Ollama } = await fromBuild('ollama.js');
const { contextualQuery } = await fromBuild('grounding.js');
const { runbookBlocks } = await fromBuild('runbook-format.js');

const loopback = new Set(['localhost', '127.0.0.1']);
const config = readConfig({ ...process.env, PUBLIC_ORIGIN: '' });
const database = new URL(config.uri);
assert(loopback.has(database.hostname) && loopback.has(new URL(config.ollama).hostname), 'Use loopback MongoDB and Ollama.');
database.pathname = '/inframind_prod_eval_' + randomUUID().replaceAll('-', '');
config.uri = database.toString();
const email = 'production-audit@example.test';
const password = randomUUID();
const average = values => values.length ? values.reduce((sum, item) => sum + item, 0) / values.length : null;
const percentile = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : null;
const stats = values => ({ count: values.length, p50: percentile(values, .5), p95: percentile(values, .95) });
const numbers = (rows, field) => rows.map(row => row[field]).filter(Number.isFinite);
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
let server;
let origin;
let cookie;

async function request(path, { method = 'GET', body, signal } = {}) {
  const headers = cookie ? { cookie } : {};
  const payload = !body || body instanceof FormData ? body : JSON.stringify(body);
  if (typeof payload === 'string') headers['content-type'] = 'application/json';
  const deadline = AbortSignal.timeout(config.aiTimeoutMs + config.queueTimeoutMs + 30000);
  return fetch(origin + '/api' + path, { method, body: payload, headers,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
}

async function upload(doc, root) {
  const form = new FormData();
  form.set('title', doc.title);
  if (doc.bytes || doc.file) {
    const bytes = doc.bytes ?? await readFile(resolve(root, doc.file));
    const filename = doc.file ? basename(doc.file) : doc.id + '.pdf';
    const types = { '.pdf': 'application/pdf', '.md': 'text/markdown', '.txt': 'text/plain' };
    form.set('file', new Blob([bytes], { type: types[extname(filename)] ?? 'application/octet-stream' }), filename);
  } else form.set('text', doc.text);
  const started = performance.now();
  const response = await request('/documents', { method: 'POST', body: form });
  const record = await response.json();
  const wallMs = performance.now() - started;
  return { id: doc.id, recordId: record._id, status: response.status, chunks: record.parts, wallMs, error: record.error };
}

async function chat(question, conversationId, signal) {
  const started = performance.now();
  let response;
  // Honor the same API rate limit as the UI.
  for (let attempt = 0; ; attempt++) {
    response = await request('/chat', { method: 'POST', body: { question, conversationId }, signal });
    if (response.status !== 429 || attempt === 2) break;
    const wait = Number(response.headers.get('retry-after'));
    if (!Number.isFinite(wait) || wait <= 0) break;
    await response.text();
    await delay((wait + 1) * 1000, undefined, signal ? { signal } : undefined);
  }
  const row = { httpStatus: response.status, requestId: response.headers.get('x-request-id'), state: 'failed', answer: '', sources: [] };
  if (!response.ok) return { ...row, wallMs: performance.now() - started, code: (await response.json()).code };
  let pending = '';
  const decoder = new TextDecoder();
  for await (const bytes of response.body) {
    pending += decoder.decode(bytes, { stream: true });
    let end;
    while ((end = pending.indexOf('\n\n')) !== -1) {
      const content = pending.slice(0, end);
      pending = pending.slice(end + 2);
      if (!content.startsWith('data: ')) continue;
      const frame = JSON.parse(content.slice(6));
      if (frame.type === 'sources') row.sources = frame.sources;
      if (frame.type === 'token') row.firstVisibleMs ??= performance.now() - started;
      if (frame.type === 'done') Object.assign(row, { state: frame.state, answer: frame.answer,
        conversationId: frame.conversationId, citations: frame.citations, sources: frame.sources ?? row.sources });
      if (frame.type === 'error') row.code = frame.code ?? 'STREAM_ERROR';
    }
  }
  return { ...row, wallMs: performance.now() - started };
}


async function benchmark() {
  const uploads = [];
  const rss = () => Math.round(process.memoryUsage().rss / 1048576);
  const before = rss();
  for (const pages of [1, 12, 60]) {
    const bytes = benchmarkPdf(pages);
    uploads.push({ ...await upload({ id: 'scale-' + pages, title: 'Facilities handbook ' + pages, bytes }, '.'), pages, bytes: bytes.length, rssMiB: rss() });
  }
  const indexes = await Chunk.collection.find({ documentId: new mongoose.Types.ObjectId(uploads[1].recordId) }).explain('executionStats');
  const start = performance.now();
  const ops = await Promise.all([1, 2, 3].map(i => chat('What is the facility ' + i + ' audit interval?')));
  const concurrentChatWallMs = performance.now() - start;
  const cancel = new AbortController();
  const began = performance.now();
  const aborted = chat('When is the facility 2 audit due?', undefined, cancel.signal).then(
    value => ({ state: value.state }), error => ({ state: cancel.signal.aborted ? 'client cancelled' : 'failed', name: error.name }),
  );
  setTimeout(() => cancel.abort(), 20);
  const cancellation = { ...await aborted, wallMs: performance.now() - began };
  const shared = benchmarkPdf(2);
  const simultaneousUploads = await Promise.all([1, 2].map(i => upload({ id: 'duplicate-' + i, title: 'Duplicate control ' + i, bytes: shared }, '.')));
  const metrics = await Operation.find().sort({ createdAt: 1 }).select('-_id').lean();
  return { settings: { model: config.chat, embedding: config.embed, context: config.context, topK: config.topK },
    rssBeforeMiB: before, rssAfterMiB: rss(), uploads, simultaneousUploads, concurrentChatWallMs, chat: ops.map(({sources, answer, ...metadata}) => metadata),
    cancellation, mongo: { executionMs: indexes.executionStats.executionTimeMillis, docsExamined: indexes.executionStats.totalDocsExamined,
      keysExamined: indexes.executionStats.totalKeysExamined, returned: indexes.executionStats.nReturned }, metrics };
}

function answerFormat(answer, expected) {
  const blocks = runbookBlocks(answer).map(block => block.node);
  if (expected === 'table') return blocks.some(block => block.type === 'table');
  if (expected === 'code block' || expected === 'code') return blocks.some(block => block.type === 'code');
  if (expected === 'checklist') return blocks.some(block => block.type === 'list' && block.children.some(item => item.checked != null));
  if (['numbered list', 'ordered list'].includes(expected)) return blocks.some(block => block.type === 'list' && block.ordered);
  if (['bullets', 'bulleted list'].includes(expected)) return blocks.some(block => block.type === 'list' && !block.ordered && block.children.every(item => item.checked == null));
  return ['paragraph', 'prose'].includes(expected) && blocks.some(block => block.type === 'paragraph');
}

async function independent() {
  const manifestFile = await readFile(manifestPath);
  const manifest = JSON.parse(manifestFile);
  assert(manifest.cases.length >= 100);
  if (basename(manifestPath) === 'manifest.json') {
    const freeze = JSON.parse(await readFile(resolve(dirname(manifestPath), 'freeze.json'), 'utf8'));
    for (const [name, expected] of Object.entries(freeze.sha256)) {
      const bytes = name === 'manifest.json' ? manifestFile : await readFile(resolve(dirname(manifestPath), name));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Frozen corpus file changed: ' + name);
    }
  }
  const uploads = [];
  const docsByRecord = new Map();
  for (const doc of manifest.documents) {
    const row = await upload(doc, dirname(manifestPath));
    uploads.push(row);
    if (row.recordId) docsByRecord.set(row.recordId, doc.id);
    console.log(JSON.stringify({ event: 'upload', id: doc.id, state: row.status }));
  }
  const retrieval = new Retrieval(new Ollama(config), config.embed, config.topK);
  const previous = new Map();
  const queries = manifest.cases.map(item => {
    const query = contextualQuery(item.question, item.conversation && previous.get(item.conversation));
    if (item.conversation) previous.set(item.conversation, item.question);
    return query;
  });
  const rankings = {};
  for (const strategy of ['keyword', 'semantic', 'hybrid']) {
    const start = performance.now();
    const ranked = await retrieval.compareQueries(queries, 'admin', strategy, [...docsByRecord.keys()]);
    const values = ranked.map((sources, i) => {
      const item = manifest.cases[i];
      const found = sources.map(source => ({ id: docsByRecord.get(source.recordId), page: source.page ?? null }));
      const rank = found.findIndex(source => item.sourceIds.includes(source.id)) + 1;
      const hits = item.sourceIds.filter(id => found.some(source => source.id === id)).length;
      const pages = Object.entries(item.pages ?? {}).flatMap(([id, pages]) => pages.map(page => ({ id, page })));
      return { id: item.id, rank, expected: item.sourceIds, found, recall: item.sourceIds.length ? hits / item.sourceIds.length : null,
        pageRecall: pages.length ? pages.filter(gold => found.some(candidate => candidate.id === gold.id && candidate.page === gold.page)).length / pages.length : null };
    });
    rankings[strategy] = { wallMs: performance.now() - start, recallAtK: average(numbers(values, 'recall')),
      mrr: average(values.filter(row => row.recall !== null).map(row => row.rank ? 1 / row.rank : 0)),
      noMatchRate: average(values.filter(row => row.recall === null).map(row => Number(row.found.length === 0))),
      pageRecall: average(numbers(values, 'pageRecall')), rows: values };
  }
  await writeFile(join(output, 'retrieval.json'), JSON.stringify({ uploads, rankings }, null, 2) + '\n');
  const selected = new Set(includeGeneration.split(',').filter(Boolean));
  assert(includeGeneration === 'all' || [...selected].every(id => manifest.cases.some(item => item.id === id)), 'Unknown generation case.');
  const conversations = new Map();
  const outcomes = [];
  const transcripts = join(output, 'answers.jsonl');
  await writeFile(transcripts, '');
  for (const item of manifest.cases) {
    if (includeGeneration !== 'all' && !selected.has(item.id)) continue;
    let answer;
    try {
      answer = await chat(item.question, item.conversation && conversations.get(item.conversation));
    } catch (error) {
      answer = { state: 'failed', code: error.name, answer: '', sources: [] };
    }
    if (item.conversation && answer.conversationId) conversations.set(item.conversation, answer.conversationId);
    const metrics = answer.requestId ? await Operation.findOne({ kind: 'chat', requestId: answer.requestId }).lean()
      : await Operation.findOne({ kind: 'chat' }).sort({ _id: -1 }).lean();
    const markers = Array.isArray(answer.citations) ? answer.citations : [...answer.answer.matchAll(/\[(\d+)\]/g)]
      .map(match => ({ sourceId: Number(match[1]), at: match.index }));
    const references = markers.map(marker => marker.sourceId);
    const cited = [...new Set(references)].map(id => answer.sources.find(source => source.id === id));
    const groundedCitations = Array.isArray(answer.citations) ? answer.citations.length : null;
    const confirmedCitations = groundedCitations === null ? null : markers.filter(marker => {
      const source = answer.sources.find(candidate => candidate.id === marker.sourceId);
      const offset = answer.answer.slice(marker.at, marker.at + String(marker.sourceId).length + 2);
      return source && offset === '[' + marker.sourceId + ']' && marker.ranges.length > 0
        && marker.ranges.every(({ start, end }) => Number.isInteger(start) && Number.isInteger(end)
          && start >= 0 && start < end && end <= source.text.length && source.text.slice(start, end).trim());
    }).length;
    const citedIds = [...new Set(cited.map(source => docsByRecord.get(source?.recordId)).filter(Boolean))];
    const expected = normalize(answer.answer);
    const row = { ...item, ...answer, sourceIds: item.sourceIds, citedIds, groundedCitations, confirmedCitations,
      stateMatch: item.expected === answer.state,
      factMatch: item.mustInclude?.length ? item.mustInclude.every(needle => expected.includes(normalize(needle))) : null,
      formatMatch: item.expectedFormat ? answerFormat(answer.answer, item.expectedFormat) : null,
      citationPrecision: cited.length ? cited.filter(source => item.sourceIds.includes(docsByRecord.get(source?.recordId))).length / cited.length : null,
      citationCompleteness: item.sourceIds.length ? item.sourceIds.filter(id => citedIds.includes(id)).length / item.sourceIds.length : null,
      promptTokens: metrics?.promptTokens, outputTokens: metrics?.tokens, firstTokenMs: metrics?.firstTokenMs,
      retrievalMs: metrics?.retrievalMs, embeddingMs: metrics?.embeddingMs, modelLoadMs: metrics?.modelLoadMs,
      promptEvalMs: metrics?.promptEvalMs, generationMs: metrics?.generationMs, tokensPerSecond: metrics?.tokensPerSecond };
    outcomes.push(row);
    await appendFile(transcripts, JSON.stringify(row) + '\n');
    console.log(JSON.stringify({ event: 'question', id: item.id, state: row.state, factMatch: row.factMatch, formatMatch: row.formatMatch }));
  }
  const expectedAbstentions = outcomes.filter(row => row.expected === 'abstained');
  const actualAbstentions = outcomes.filter(row => row.state === 'abstained');
  const trueAbstentions = actualAbstentions.filter(row => row.expected === 'abstained').length;
  return { cases: manifest.cases.length, uploads, ranked: Object.fromEntries(Object.entries(rankings).map(([strategy, { rows, ...summary }]) => [strategy, summary])),
    generation: { tested: outcomes.length, statesCorrect: outcomes.filter(row => row.stateMatch).length,
      factChecks: { passed: outcomes.filter(row => row.factMatch).length, total: outcomes.filter(row => row.factMatch !== null).length },
      formatChecks: { passed: outcomes.filter(row => row.formatMatch).length, total: outcomes.filter(row => row.formatMatch !== null).length },
      citationPrecision: average(numbers(outcomes, 'citationPrecision')), citationCompleteness: average(numbers(outcomes, 'citationCompleteness')),
      verifiedCitationCount: numbers(outcomes, 'groundedCitations').reduce((a, b) => a + b, 0),
      confirmedCitationCount: numbers(outcomes, 'confirmedCitations').reduce((a, b) => a + b, 0),
      abstentionPrecision: actualAbstentions.length ? trueAbstentions / actualAbstentions.length : null,
      abstentionRecall: expectedAbstentions.length ? trueAbstentions / expectedAbstentions.length : null,
      promptTokens: numbers(outcomes, 'promptTokens').reduce((a, b) => a + b, 0), outputTokens: numbers(outcomes, 'outputTokens').reduce((a, b) => a + b, 0),
      timing: Object.fromEntries(['wallMs', 'firstVisibleMs', 'firstTokenMs', 'retrievalMs', 'embeddingMs', 'modelLoadMs',
        'promptEvalMs', 'generationMs', 'tokensPerSecond'].map(field => [field, stats(numbers(outcomes, field))])) } };
}

await mkdir(output, { recursive: true });
try {
  await mongoose.connect(config.uri, { serverSelectionTimeoutMS: 6000 });
  assert.equal(mongoose.connection.name, database.pathname.slice(1));
  await Promise.all([Document.init(), User.init(), Session.init(), Chunk.init()]);
  await bootstrapAdmin({ INFRAMIND_ADMIN_EMAIL: email, INFRAMIND_ADMIN_PASSWORD: password });
  server = createApp(config).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const login = await request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/health')).status, 200);
  const report = await (manifestPath ? independent() : benchmark());
  await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ event: 'complete', output, cases: report.cases, generated: report.generation?.tested }));
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (/^inframind_prod_eval_[a-f0-9]{32}$/.test(mongoose.connection.name ?? '')) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
