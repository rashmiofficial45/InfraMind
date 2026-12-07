import { once } from 'node:events';
import { Router } from 'express';
import { z } from 'zod';
import { strategies } from '../shared/contracts.js';
import type { Evidence } from '../shared/contracts.js';
import { account, throttle } from './auth.js';
import { HttpError, objectId, parse, requiredText } from './config.js';
import { visibleDocuments } from './knowledge.js';
import { Conversation, Document, Incident } from './models.js';
import { recordOperation } from './observability.js';
import type { Ollama } from './ollama.js';
import { evidencePrompt } from './rag.js';
import type { Retrieval } from './retrieval.js';
import { runbooks, unrelatedQuestions } from './samples.js';

const noEvidence = 'No relevant evidence was found. Add a runbook or rephrase the question.';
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
    : { ...turn, answer: 'This answer is unavailable because a source was removed or is no longer accessible.', sources: [] });
  res.json({ ...conversation, turns });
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
    const start = performance.now();
    const search = () => retrieval.retrieve(query, account(req).role, strategy, corpus);
    const sources = strategy === 'keyword' ? await search() : await ai.exclusive(search);
    const elapsedMs = Math.round(performance.now() - start);
    await recordOperation('retrieval', sources.length ? 'matched' : 'no match', start, { retrievalMs: elapsedMs });
    res.json({ sources, elapsedMs });
  });

  router.post('/evaluation', aiLimit, async (req, res) => {
    const { strategy } = parse(searchInput.pick({ strategy: true }), req.body);
    const viewer = account(req);
    const docs = await Document.find({
      status: 'ready', ...visibleDocuments(viewer.role),
      ...(strategy === 'keyword' ? {} : { embeddingModel: model }),
      $or: [{ sampleKey: { $in: runbooks.map(sample => sample.key) } }, {
        sampleKey: { $exists: false }, title: { $in: runbooks.map(sample => sample.title) },
      }],
    }).select('sampleKey title').lean();
    const labeledSources = runbooks.map(sample => ({
      expected: sample.title,
      ids: docs.filter(doc => doc.sampleKey === sample.key || (!doc.sampleKey && doc.title === sample.title))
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
    const viewer = account(req);
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close', disconnect);
    const { signal } = controller;
    const start = performance.now();
    let outcome = 'error';
    let retrievalMs: number | undefined;
    let performanceDetails: { tokens?: number; tokensPerSecond?: number } = {};
    let admitted = false;

    async function send(type: string, details: object = {}) {
      signal.throwIfAborted();
      if (!res.write(`data: ${JSON.stringify({ type, ...details })}\n\n`)) {
        await once(res, 'drain', { signal });
      }
    }

    try {
      await ai.exclusive(async () => {
        admitted = true;
        const existing = input.conversationId ? await Conversation.findOne({
          _id: input.conversationId, ownerId: viewer._id,
        }) : null;
        if (input.conversationId && !existing) throw new HttpError(404, 'Conversation not found.');
        if (existing && existing.turns.length >= 40) throw new HttpError(409, 'This conversation has 40 turns. Start a new chat.');
        const incident = input.incidentId ? await Incident.findById(input.incidentId).select('title description').lean() : null;
        if (input.incidentId && !incident) throw new HttpError(404, 'Incident not found.');
        const prior = existing?.turns.slice(-2).map(turn => turn.question.slice(0, 350)) ?? [];
        const incidentContext = incident ? `\nIncident: ${incident.title} — ${incident.description.slice(0, 700)}` : '';
        const question = input.question + incidentContext;
        const startedRetrieval = performance.now();
        let sources = await retrieval.retrieve(question, viewer.role, 'hybrid', 'all', signal);
        if (prior.length && (sources.length === 0 || input.question.length <= 80)) {
          const followup = await retrieval.retrieve(question + '\n' + prior.join('\n'), viewer.role, 'hybrid', 'all', signal);
          if (followup.length) sources = followup;
        }
        retrievalMs = Math.round(performance.now() - startedRetrieval);
        res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }).flushHeaders();
        await send('sources', { sources });

        let answer = noEvidence;
        const state = sources.length ? 'answered' : 'insufficient';
        if (sources.length) {
          answer = '';
          performanceDetails = await ai.generate(evidencePrompt(question, sources, prior), async token => {
            answer += token;
            await send('token', { text: token });
          }, signal);
          if (!answer.trim()) throw new HttpError(502, 'Ollama completed without producing an answer.');
          // Keep streamed output and the saved answer consistent once the final citation set is known.
          const supportedIds = new Set(sources.map(source => source.id));
          answer = answer.replace(/\[(\d+)\]/g, (citation, number) => supportedIds.has(Number(number)) ? citation : '[source unavailable]');
        } else await send('token', { text: answer });

        signal.throwIfAborted();
        const saved = existing ?? new Conversation({ ownerId: viewer._id, title: input.question.slice(0, 80) });
        saved.turns.push({ question, answer, sources, state });
        await saved.save();
        outcome = state;
        await recordOperation('chat', outcome, start, { retrievalMs, ...performanceDetails });
        await send('done', { conversationId: saved._id, answer, state });
        res.end();
      });
    } catch (error) {
      if (admitted && outcome === 'error') {
        await recordOperation('chat', signal.aborted ? 'cancelled' : 'error', start, { retrievalMs });
      }
      if (signal.aborted || res.destroyed) return;
      if (!res.headersSent) throw error;
      await send('error', { error: error instanceof HttpError ? error.message : 'Generation could not finish.' }).catch(() => undefined);
      res.end();
    } finally {
      res.off('close', disconnect);
    }
  });

  return router;
}
