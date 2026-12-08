import { once } from 'node:events';
import { Router } from 'express';
import { z } from 'zod';
import { strategies } from '../shared/contracts.js';
import type { Citation, Evidence, Turn } from '../shared/contracts.js';
import { account, authenticate, throttle } from './auth.js';
import { requestedAnswerFormat } from './answer-format.js';
import { HttpError, objectId, parse, requiredText } from './config.js';
import { visibleDocuments } from './knowledge.js';
import { Conversation, Document, Incident } from './models.js';
import { recordOperation } from './observability.js';
import type { GenerationMetrics, Ollama } from './ollama.js';
import { abstention, questionComponents, componentPrompt, contextualQuery, linePrompt, needsClarification,
  planComponentEvidence, planEvidence, readComponentSelection, readLineSelection } from './grounding.js';
import type { Retrieval } from './retrieval.js';
import { runbooks, unrelatedQuestions } from './samples.js';

const searchInput = z.object({
  query: requiredText(2000),
  strategy: z.enum(strategies).default('hybrid'),
  corpus: z.enum(['all', 'documents', 'incidents']).default('all'),
});

export const conversationRoutes = Router();
conversationRoutes.get('/', async (req, res) => {
  res.json(await Conversation.find({ ownerId: account(req)._id })
    .select('title updatedAt').sort({ updatedAt: -1 }).limit(50).lean());
});
conversationRoutes.get('/:id', async (req, res) => {
  const viewer = account(req);
  const _id = parse(objectId, req.params.id);
  const conversation = await Conversation.findOne({ _id, ownerId: viewer._id }).lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found.');
  const sources = conversation.turns.flatMap(turn => turn.sources);
  const [docs, incidents] = await Promise.all([
    Document.find({
      _id: { $in: sources.filter(source => source.kind === 'document').map(source => source.recordId) },
      status: 'ready', ...visibleDocuments(viewer.role),
    }).select('_id').lean(),
    Incident.find({
      _id: { $in: sources.filter(source => source.kind === 'incident').map(source => source.recordId) },
      status: 'Resolved',
    }).select('_id').lean(),
  ]);
  const accessible = new Set([...docs, ...incidents].map(record => record._id.toString()));
  const turns = conversation.turns.map(turn => turn.sources.every(source => accessible.has(source.recordId || ''))
    ? turn
    : { ...turn, answer: 'This answer is unavailable because a source was removed or is no longer accessible.', state: 'abstained',
      sources: [], citations: [] });
  res.json({ ...conversation, turns: turns.map(turn => ({ ...turn, state: turn.state === 'insufficient' ? 'abstained' : turn.state })) });
});
conversationRoutes.delete('/:id', async (req, res) => {
  const id = parse(objectId, req.params.id);
  const result = await Conversation.deleteOne({ _id: id, ownerId: account(req)._id });
  if (!result.deletedCount) throw new HttpError(404, 'Conversation not found.');
  res.sendStatus(204);
});

export function workflowRoutes(ai: Ollama, retrieval: Retrieval, model: string) {
  const router = Router();
  const aiLimit = throttle(15, 'AI request limit reached. Try again in a minute.');

  router.post('/retrieve', aiLimit, async (req, res) => {
    const { query, strategy, corpus } = parse(searchInput, req.body);
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close', disconnect);
    if (res.destroyed) disconnect();
    const { signal } = controller;
    const start = performance.now();
    let startedRetrieval: number | undefined;
    let embeddingMs: number | undefined;
    let stage: 'queue' | 'retrieval' | 'embedding' = 'queue';
    const search = async () => {
      const role = (await authenticate(req)).role;
      stage = 'retrieval';
      startedRetrieval = performance.now();
      return retrieval.retrieve(query, role, strategy, corpus, signal,
        ms => { embeddingMs = ms; }, current => { stage = current; });
    };
    try {
      const sources = strategy === 'keyword' ? await search() : await ai.exclusive(search, signal);
      signal.throwIfAborted();
      const elapsedMs = Math.round(performance.now() - start);
      await recordOperation('retrieval', sources.length ? 'matched' : 'no match', start, {
        stage: 'completed', retrievalMs: performance.now() - (startedRetrieval ?? start), embeddingMs, sourceCount: sources.length,
      });
      if (!signal.aborted) res.json({ sources, elapsedMs });
    } catch (error) {
      await recordOperation('retrieval', signal.aborted ? 'cancelled' : 'failed', start, {
        stage,
        errorCode: signal.aborted ? 'CLIENT_CANCELLED' : error instanceof HttpError && error.code ? error.code : 'RETRIEVAL_FAILED',
        retrievalMs: startedRetrieval === undefined ? undefined : performance.now() - startedRetrieval, embeddingMs,
      });
      if (!signal.aborted) throw error;
    } finally {
      res.off('close', disconnect);
    }
  });

  router.post('/evaluation', aiLimit, async (req, res) => {
    const { strategy } = parse(searchInput.pick({ strategy: true }), req.body);
    const viewer = account(req);
    const docs = await Document.find({
      status: 'ready', ...visibleDocuments(viewer.role),
      ...(strategy === 'keyword' ? {} : { embeddingModel: model }),
      sampleKey: { $in: runbooks.map(sample => sample.key) },
    }).select('sampleKey title').lean();
    const labeledSources = runbooks.map(sample => ({
      expected: sample.title,
      ids: docs.filter(doc => doc.sampleKey === sample.key)
        .map(doc => doc._id.toString()),
    }));
    if (labeledSources.some(source => !source.ids.length)) {
      throw new HttpError(409, 'Load the synthetic sample runbooks for this embedding model before running the evaluation.');
    }
    const cases: { query: string; expected: string | null; ids: string[] }[] = runbooks.flatMap((runbook, index) =>
      runbook.queries.map(query => ({ query, ...labeledSources[index] })),
    );
    cases.push(...unrelatedQuestions.map(query => ({ query, expected: null, ids: [] })));
    const evaluate = async () => {
      const start = performance.now();
      const ranks = await retrieval.compareQueries(cases.map(testCase => testCase.query), viewer.role, strategy, docs.map(doc => doc._id.toString()));
      const results = cases.map((testCase, i) => {
        const sources = ranks[i];
        const rank = sources.findIndex(source => testCase.ids.includes(source.recordId)) + 1;
        return {
          query: testCase.query, expected: testCase.expected, rank: rank || null,
          matches: sources.length, passed: testCase.expected ? rank > 0 : sources.length === 0,
        };
      });
      const positives = results.filter(result => result.expected);
      const negatives = results.filter(result => !result.expected);
      const elapsedMs = Math.round(performance.now() - start);
      await recordOperation('evaluation', 'completed', start, { retrievalMs: elapsedMs });
      return {
        strategy, model: strategy === 'keyword' ? null : model, results,
        hitRate: positives.filter(result => result.passed).length / positives.length,
        firstHitRate: positives.filter(result => result.rank === 1).length / positives.length,
        noMatchRate: negatives.filter(result => result.passed).length / negatives.length,
        elapsedMs,
      };
    };
    res.json(strategy === 'keyword' ? await evaluate() : await ai.exclusive(evaluate));
  });

  router.post('/chat', aiLimit, async (req, res) => {
    const input = parse(z.object({
      question: requiredText(2000), conversationId: objectId.optional(), incidentId: objectId.optional(),
    }), req.body);
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close', disconnect);
    if (res.destroyed) disconnect();
    const { signal } = controller;
    const start = performance.now();
    let outcome = 'failed';
    let stage: 'queue' | 'retrieval' | 'embedding' | 'generation' | 'validation' | 'persistence' = 'queue';
    let startedRetrieval: number | undefined;
    let retrievalMs: number | undefined;
    let sourceCount: number | undefined;
    let citationCount: number | undefined;
    let performanceDetails: GenerationMetrics = {};
    let queueMs: number | undefined;
    let embeddingMs: number | undefined;
    let firstResponseMs: number | undefined;

    async function send(type: string, details: object = {}) {
      signal.throwIfAborted();
      if (!res.write(`data: ${JSON.stringify({ type, ...details })}\n\n`)) {
        await once(res, 'drain', { signal });
      }
    }

    try {
      await ai.exclusive(async () => {
        queueMs = performance.now() - start;
        const viewer = await authenticate(req);
        const existing = input.conversationId ? await Conversation.findOne({
          _id: input.conversationId, ownerId: viewer._id,
        }) : null;
        if (input.conversationId && !existing) throw new HttpError(404, 'Conversation not found.');
        if (existing && existing.turns.length >= 40) throw new HttpError(409, 'This conversation has 40 turns. Start a new chat.');
        const incident = input.incidentId ? await Incident.findById(input.incidentId).select('title description').lean() : null;
        if (input.incidentId && !incident) throw new HttpError(404, 'Incident not found.');
        const incidentContext = incident ? `\nIncident: ${incident.title} — ${incident.description.slice(0, 700)}` : '';
        const question = contextualQuery(input.question, existing?.turns.at(-1)?.question) + incidentContext;
        const parts = questionComponents(input.question);
        stage = 'retrieval';
        startedRetrieval = performance.now();
        const sources = needsClarification(question) ? [] : await retrieval.retrieve(
          question, viewer.role, 'hybrid', 'all', signal, ms => { embeddingMs = ms; }, current => { stage = current; }, parts,
        );
        retrievalMs = performance.now() - startedRetrieval;
        sourceCount = sources.length;
        res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }).flushHeaders();
        await send('sources', { sources });

        let state: Turn['state'] = 'abstained';
        let answer = abstention;
        let citations: Citation[] = [];
        const plan = planEvidence(sources, input.question, question);
        const scoped = parts.length ? planComponentEvidence(sources, parts) : undefined;
        if (plan.conflict && !plan.lines.length) {
          answer = 'The matching runbooks document different connection pool sizes. Specify the service or environment.';
        }
        if ((scoped?.lines ?? plan.lines).length) {
          const format = requestedAnswerFormat(plan.question.split(/\n(?:Previous topic|Incident):/)[0]);
          let proposal = '';
          stage = 'generation';
          const prompt = scoped ? componentPrompt(question, scoped) : linePrompt(plan.question, plan.lines, format);
          performanceDetails = await ai.generate(prompt, async token => {
            proposal += token;
          }, signal, 'lines');
          stage = 'validation';
          const coverage = scoped && readComponentSelection(proposal, scoped, sources);
          const checked = coverage?.selection ?? readLineSelection(proposal, plan.lines, sources, format, plan.question);
          if (checked.state === 'invalid') {
            throw new HttpError(502, 'Ollama returned an invalid grounded response.', 'INVALID_MODEL_RESPONSE');
          }
          if (checked.state === 'answered') {
            state = plan.partial || coverage?.missing.length ? 'partial' : 'answered';
            answer = checked.text;
            if (coverage?.missing.length) {
              answer += '\n\nInsufficient verified evidence for question item ' + coverage.missing.join(', ') + '.';
            }
            citations = checked.citations;
          }
        }
        citationCount = citations.length;
        const citedIds = new Set(citations.map(citation => citation.sourceId));
        const citedSources = sources.filter(source => citedIds.has(source.id));
        // The browser receives only validated evidence, never provisional model text.
        await send('citations', { citations, sources: citedSources });
        firstResponseMs = performance.now() - start;
        for (const [index, excerpt] of answer.split('\n\n').entries()) {
          await send('token', { text: index ? '\n\n' + excerpt : excerpt });
        }

        signal.throwIfAborted();
        stage = 'persistence';
        const saved = existing ?? new Conversation({ ownerId: viewer._id, title: input.question.slice(0, 80) });
        saved.turns.push({ question: input.question, answer, sources: citedSources, citations, state });
        await saved.save();
        outcome = state;
        await recordOperation('chat', outcome, start, {
          stage: 'completed', retrievalMs, embeddingMs, queueMs, firstResponseMs, sourceCount, citationCount, ...performanceDetails,
        });
        await send('done', { conversationId: saved._id, answer, state, sources: citedSources, citations });
        res.end();
      }, signal);
    } catch (error) {
      const errorCode = signal.aborted ? 'CLIENT_CANCELLED' : error instanceof HttpError && error.code
        ? error.code : `${stage.toUpperCase()}_FAILED`;
      if (outcome === 'failed') {
        await recordOperation('chat', signal.aborted ? 'cancelled' : 'failed', start, {
          stage, errorCode, embeddingMs, queueMs, firstResponseMs, sourceCount, citationCount, ...performanceDetails,
          retrievalMs: retrievalMs ?? (startedRetrieval === undefined ? undefined : performance.now() - startedRetrieval),
        });
      }
      if (signal.aborted || res.destroyed) return;
      if (!res.headersSent) throw error;
      await send('error', { state: 'failed', code: errorCode,
        error: error instanceof HttpError ? error.message : 'Generation could not finish.' }).catch(() => undefined);
      res.end();
    } finally {
      res.off('close', disconnect);
    }
  });

  return router;
}
