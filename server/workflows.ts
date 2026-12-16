import { coversQuarters, explicitPair, pdfSupport, proseWindow, compactFacts, datedFocus, definition, focus, statusQuote, supportedScope } from './claim-evidence.js';
import { eventDate } from './document-tree.js';
import { quarterlyAnswer, statementAnswer, annualComparison, annualValue, mappedClaims, periodAnswer } from './table-facts.js';
import { disagreement } from './disagreement.js';
import { evidenceGroups, fieldCoverage } from './field-coverage.js';
import type { ExecutionDetails } from '../shared/execution.js';
import { once } from 'node:events';
import { Router } from 'express';
import { z } from 'zod';
import { lookupModes, publicLookup, type PublicLookup, type ToolResult } from '../shared/lookup.js';
import { guestPlaces, mentionsPlace, provider, runLookup } from './lookup.js';
import { strategies } from '../shared/contracts.js';
import type { Citation, Evidence, Turn } from '../shared/contracts.js';
import { account, authenticate, throttle } from './auth.js';
import { answerStyles } from '../shared/answer-style.js';
import { presentationFor } from './answer-layout.js';
import { HttpError, objectId, parse, requiredText } from './config.js';
import { visibleDocuments } from './knowledge.js';
import { requireSpace, withSpaceWrite } from './spaces.js';
import { Conversation, Document, Incident, SpaceFile } from './models.js';
import { recordOperation } from './observability.js';
import type { GenerationMetrics, Ollama } from './ollama.js';
import { abstention, componentPrompt, durationComparison, linePrompt, needsClarification,
  exactPassages, planComponentEvidence, planEvidence, readGroupedSelection, readComponentSelection, readLineSelection, readSelection } from './grounding.js';
import { countAnswer, derivedAnswer, missingMeasure } from './derived.js';
import { numericAnswer } from './quantities.js';
import { demoQuestions } from '../shared/demo.js';
import { executionPlan, planDocumentQuestion } from './chat-plan.js';
import type { Retrieval } from './retrieval.js';
import { runbooks, unrelatedQuestions } from './samples.js';

const searchInput = z.object({
  spaceId: objectId.optional(),
  query: requiredText(2000),
  strategy: z.enum(strategies).default('hybrid'),
  corpus: z.enum(['all', 'documents', 'incidents']).default('all'),
});

export const conversationRoutes = Router();
const historyQuery = z.object({
  scope: z.literal('all').optional(),
  spaceId: objectId.optional(),
  q: z.string().trim().max(80).optional(),
  offset: z.string().regex(/^\d{1,9}$/).transform(Number).optional(),
});
const chatChanges = z.strictObject({
  title: requiredText(80).optional(),
  pinned: z.boolean().optional(),
}).refine(input => input.title !== undefined || input.pinned !== undefined, 'Choose a title or pin status.');

conversationRoutes.get('/', async (req, res) => {
  const { q, offset, spaceId, scope } = parse(historyQuery, req.query);
  if (spaceId) await requireSpace(account(req)._id, spaceId);
  const query = Conversation.find({ ownerId: account(req)._id, ...(spaceId || !scope ? { spaceId: spaceId ?? null } : {}) });
  if (q) query.where('title').regex(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  res.json(await query.select('title updatedAt pinned spaceId')
    .sort({ pinned: -1, updatedAt: -1, _id: -1 }).skip(offset ?? 0).limit(50).lean());
});
conversationRoutes.patch('/:id', async (req, res) => {
  const _id = parse(objectId, req.params.id);
  const { title, pinned } = parse(chatChanges, req.body);
  // Missing pin values keep unpinned and pre-existing chats in the same chronological group.
  const updated = await Conversation.findOneAndUpdate({ _id, ownerId: account(req)._id }, {
    ...(title && { title }),
    ...(pinned === true && { pinned: true }),
    ...(pinned === false && { $unset: { pinned: 1 } }),
  }, { returnDocument: 'after', timestamps: false }).select('title updatedAt pinned spaceId').lean();
  if (!updated) throw new HttpError(404, 'Conversation not found.');
  res.json(updated);
});
conversationRoutes.get('/:id', async (req, res) => {
  const viewer = account(req);
  const _id = parse(objectId, req.params.id);
  const conversation = await Conversation.findOne({ _id, ownerId: viewer._id }).lean();
  if (!conversation) throw new HttpError(404, 'Conversation not found.');
  if (viewer.role === 'guest' && !conversation.spaceId) {
    res.json(conversation);
    return;
  }
  const sources = conversation.turns.flatMap(turn => turn.sources);
  const [docs, incidents] = await Promise.all([
    (conversation.spaceId ? SpaceFile : Document).find({
      _id: { $in: sources.filter(source => source.kind === 'document').map(source => source.recordId) },
      status: 'ready', ...(conversation.spaceId ? { spaceId: conversation.spaceId } : visibleDocuments(viewer.role)),
    }).select('_id').lean(),
    conversation.spaceId ? [] : Incident.find({
      _id: { $in: sources.filter(source => source.kind === 'incident').map(source => source.recordId) },
      status: 'Resolved',
    }).select('_id').lean(),
  ]);
  const accessible = new Set([...docs, ...incidents].map(record => record._id.toString()));
  const turns = conversation.turns.map(turn => turn.sources.every(source => accessible.has(source.recordId || ''))
    ? turn
    : { ...turn, answer: 'This answer is unavailable because a source was removed or is no longer accessible.', state: 'abstained',
      sources: [], citations: [], execution: undefined });
  res.json({ ...conversation, turns: turns.map(turn => ({ ...turn, state: turn.state === 'insufficient' ? 'abstained' : turn.state })) });
});
conversationRoutes.delete('/:id', async (req, res) => {
  const id = parse(objectId, req.params.id);
  const result = await Conversation.deleteOne({ _id: id, ownerId: account(req)._id });
  if (!result.deletedCount) throw new HttpError(404, 'Conversation not found.');
  res.sendStatus(204);
});

export function workflowRoutes(ai: Ollama, retrieval: Retrieval, model: string, searchKey?: string, demo = false) {
  const router = Router();
  const placeCache = demo ? guestPlaces() : undefined;
  const aiLimit = throttle(15, 'AI request limit reached. Try again in a minute.');

  if (demo) {
    let active = 0;
    router.use((req, res, next) => {
      if (req.method !== 'POST' || req.path !== '/chat') throw new HttpError(404, 'Unknown demo route.');
      const { index } = parse(z.strictObject({ index: z.number().int().min(0).max(demoQuestions.length - 1) }), req.body);
      if (active >= 2) throw new HttpError(429, 'Demo is busy. Try again shortly.');
      active++;
      res.once('close', () => { active--; });
      req.visitor = { role: 'guest', _id: 'guest-demo', email: 'Demo' };
      req.body = demoQuestions[index];
      next();
    });
  }

  router.post('/retrieve', aiLimit, async (req, res) => {
    const { query, strategy, corpus, spaceId } = parse(searchInput, req.body);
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
      const viewer = await authenticate(req);
      const role = viewer.role;
      if (spaceId) await requireSpace(viewer._id, spaceId);
      if (role === 'guest' && !spaceId) throw new HttpError(403, 'Select a space first.');
      stage = 'retrieval';
      startedRetrieval = performance.now();
      return retrieval.retrieve(query, role, strategy, corpus, signal,
        ms => { embeddingMs = ms; }, current => { stage = current; }, [], spaceId);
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
      mode: z.enum(lookupModes).default('private'),
      style: z.enum(answerStyles).default('auto'), fileId: objectId.optional(),
      question: requiredText(2000), conversationId: objectId.optional(), spaceId: objectId.optional(), incidentId: objectId.optional(),
    }), req.body);
    if(input.fileId && !input.spaceId) throw new HttpError(400, 'Select a space for this file.');
    // Retired clients may still send auto. Never turn missing evidence into network consent.
    if (input.mode === 'auto') input.mode = 'private';
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close', disconnect);
    if (res.destroyed) disconnect();
    const { signal } = controller;
    const start = performance.now();
    let outcome = 'failed';
    let stage: 'queue' | 'retrieval' | 'embedding' | 'generation' | 'validation' | 'lookup' | 'persistence' = 'queue';
    let startedRetrieval: number | undefined;
    let retrievalMs: number | undefined;
    let sourceCount: number | undefined;
    let citationCount: number | undefined;
    let performanceDetails: GenerationMetrics = {};
    let queueMs: number | undefined;
    let embeddingMs: number | undefined;
    let firstResponseMs: number | undefined;

    const stages: ExecutionDetails['stages'] = [];
    let requestedParts = 1;
    let coveredParts: number | undefined;
    let modelUsed: string | undefined;
    let toolCalls = 0;
    const observe = (name: string, started: number) => stages.push({ name, elapsedMs: Math.round(performance.now() - started) });

    async function send(type: string, details: object = {}) {
      signal.throwIfAborted();
      if (!res.write(`data: ${JSON.stringify({ type, ...details })}\n\n`)) {
        await once(res, 'drain', { signal });
      }
    }

    function begin() {
      if (!res.headersSent) res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }).flushHeaders();
    }

    try {
      const direct = input.mode === 'location' || input.mode === 'web';
      const presentation = presentationFor(input.question, input.style);
      // Layout is applied only when assembling validated quotes. Passing it
      // to the model can change which comparison operands are selected.
      const layout = {...presentation};
      if (input.spaceId && !input.fileId && !presentation.format && presentation.style === 'detailed' &&
          /\b(?:compare|contrast|contradict|agree|disagree|conflicting)\b/i.test(input.question)) {
        layout.format = 'by source';
      }
      const routeStart = performance.now();
      const tasks = executionPlan(input.question, input.mode);
      const lookup = tasks.mixed || /;\s*(?:web|location):/i.test(input.question) ? undefined : publicLookup(input.question, input.mode);
      observe('Intent, decomposition and routing', routeStart);
      if (tasks.mixed && !tasks.external) throw new HttpError(400, 'Choose a short, non-sensitive public clause.');
      if (input.incidentId && input.mode !== 'private') throw new HttpError(400, 'Incident questions stay private.');
      if (direct && !lookup) throw new HttpError(400, 'Use a short public query without private information.');
      // Network I/O may overlap retrieval, but a second model job must not
      // spend its queue budget waiting behind this request's document job.
      let release: ((ready: boolean) => void) | undefined;
      const documentReady = tasks.external ? new Promise<boolean>(resolve => { release = resolve; }) : undefined;
      const prepare = async () => {
        queueMs = performance.now() - start;
        if (!direct) observe('Admission and queue', start);
        const viewer = await authenticate(req);
        if (input.spaceId) await requireSpace(viewer._id, input.spaceId);
        if(input.fileId && !await SpaceFile.exists({_id:input.fileId,spaceId:input.spaceId,status:'ready'}))
          throw new HttpError(404,'File not found in this space.');
        const existing = input.conversationId ? await Conversation.findOne({
          _id: input.conversationId, ownerId: viewer._id, spaceId: input.spaceId ?? null,
        }).select('__v turns.question turns.tool.kind turns.sources.recordId').lean() : null;
        if (input.conversationId && !existing) throw new HttpError(404, 'Conversation not found.');
        if (existing && existing.turns.length >= 40) throw new HttpError(409, 'This conversation has 40 turns. Start a new chat.');
        if ((input.spaceId || viewer.role === 'guest') && input.incidentId) throw new HttpError(403, 'Private incident.');
        const incident = input.incidentId ? await Incident.findById(input.incidentId).select('title description').lean() : null;
        if (input.incidentId && !incident) throw new HttpError(404, 'Incident not found.');
        const generations: GenerationMetrics[] = [];
        const progress = async () => send('progress', { message: 'Selecting relevant evidence…' });
        let streamed = '';
        const finish = async (answer: string, state: Turn['state'], citedSources: Evidence[], citations: Citation[], tool?: ToolResult) => {
          citationCount = citations.length;
          await send('citations', { citations, sources: citedSources, tool });
          firstResponseMs ??= performance.now() - start;
          for (const [index, excerpt] of answer.slice(streamed.length).split('\n\n').entries()) {
            if (index || excerpt) await send('token', { text: index ? '\n\n' + excerpt : excerpt });
          }

          signal.throwIfAborted();
          stage = 'persistence';

          const execution: ExecutionDetails = {
            stages, generations, embeddingMs, elapsedMs: Math.round(performance.now() - start), firstTextMs: Math.round(firstResponseMs),
            evidenceCount: sourceCount ?? tool?.links.length ?? 0, requestedParts, coveredParts, toolCalls, model: modelUsed,
          };
          if (demo) {
            await send('done', { answer, state, sources: citedSources, citations, tool, execution });
            res.end();
            outcome = state;
            return;
          }
          // Append atomically without hydrating or revalidating previous answers and evidence.
          const turn = { question: input.question, answer, sources: citedSources, citations, state, tool, execution };
          let savedId = existing?._id;
          if (existing) {
            const write = await Conversation.updateOne({
              _id: existing._id, ownerId: viewer._id, spaceId: input.spaceId ?? null,
              __v: existing.__v ?? { $exists: false }, 'turns.39': { $exists: false },
            }, { $push: { turns: turn }, $inc: { __v: 1 } }, { runValidators: true });
            if (!write.matchedCount) throw new HttpError(409, 'Conversation changed. Reopen it and retry.');
          } else {
            const saved = await Conversation.create({ ownerId: viewer._id, spaceId: input.spaceId,
              title: input.question.slice(0, 80), turns: [turn] });
            savedId = saved._id;
          }
          outcome = state;
          await recordOperation('chat', outcome, start, {
            stage: 'completed', retrievalMs, embeddingMs, queueMs, firstResponseMs, sourceCount, citationCount, ...performanceDetails,
          });
          await send('done', { conversationId: savedId, answer, state, sources: citedSources, citations, tool, execution });
          res.end();
        };

        // Never wait for a network provider while holding the model queue. A
        // space can be deleted in the meantime, so serialize the final write
        // with space deletion and check access again after the lookup.
        const outside = (call: PublicLookup) => async () => {
          stage = 'lookup';
          const started = performance.now();
          await send('tool', { ...call, provider: provider(call.kind, searchKey) });
          const { tool, answer, modelUsed: lookupModel, metrics, requests } = await runLookup(call, signal, ai, searchKey, presentation, { cache: placeCache, observe, progress });
          modelUsed = lookupModel ?? modelUsed;
          toolCalls += requests;
          if (metrics) { generations.push(metrics); performanceDetails = metrics; }
          observe('Public lookup', started);
          await recordOperation(call.kind, tool.status, started, { stage: 'completed', sourceCount: tool.links.length });
          const save = async () => {
            const owner = await authenticate(req);
            if (input.spaceId) await requireSpace(owner._id, input.spaceId);
            await finish(answer, tool.status === 'found' ? 'answered' : tool.status === 'partial' ? 'partial' : 'abstained', [], [], tool);
          };
          if (input.spaceId) await withSpaceWrite(input.spaceId, save, signal);
          else await save();
        };
        if (direct && lookup) {
          begin();
          return outside(lookup);
        }
        const planningStarted = performance.now();
        const history = (existing?.turns ?? []).slice(-4);
        const recent = history.slice(history.map(turn => Boolean(turn.tool) ||
          Boolean(input.fileId && !turn.sources?.some(source => source.recordId === input.fileId))
        ).lastIndexOf(true) + 1);
        const queryPlan = planDocumentQuestion(tasks.document, demo ? [...(req.body.history ?? [])] : recent.map(turn => turn.question), input.style);
        const incidentContext = incident ? `\nIncident: ${incident.title} — ${incident.description.slice(0, 700)}` : '';
        const question = queryPlan.resolved + incidentContext;
        const parts = tasks.numeric?.parts ?? queryPlan.requirements;
        requestedParts = parts.length || 1;
        observe('Context and query planning', planningStarted);
        let state: Turn['state'] = 'abstained';
        let answer = abstention;
        let citations: Citation[] = [];
        let sources: Evidence[] = [];
        // Overlap provider I/O with retrieval. A public model selection must
        // wait for the document slot to be released, so join outside exclusive().
        const call = tasks.external;
        const publicStarted = performance.now();
        if (call) {
          begin();
          await send('tool', { ...call, provider: provider(call.kind, searchKey) });
        }
        const pending = call && runLookup(call, signal, ai, searchKey, presentation, { technical: true, cache: placeCache, observe, progress, documentReady }).then(
          value => { observe('Public lookup', publicStarted); return { value }; },
          (error: unknown) => { observe('Public lookup failed', publicStarted); return { error }; },
        );
        let documentFailed = false;
        try {
          stage = 'retrieval';
          startedRetrieval = performance.now();
          const ambiguous = queryPlan.needsClarification || needsClarification(question);
          const retrieved = ambiguous ? [] : await retrieval.retrieve(
            question, viewer.role, 'hybrid', 'all', signal, ms => { embeddingMs = ms; }, current => { stage = current; }, parts, input.spaceId, input.fileId, ms=>stages.push({name:'Ranking',elapsedMs:Math.round(ms)}),
          );
          retrievalMs = performance.now() - startedRetrieval;
          if (!ambiguous) observe('Document retrieval', startedRetrieval);
          // A near vector match alone is not evidence about a named place.
          sources = lookup?.kind === 'location'
            ? retrieved.filter(source => (lookup.places ?? [lookup.query]).some(place => mentionsPlace(place, source.title + ' ' + source.text))) : retrieved;
          sourceCount = sources.length;
          begin();
          await send('sources', { sources });

          const evidenceStarted = performance.now();
          const table = input.spaceId && !incidentContext ? periodAnswer(queryPlan.resolved,sources) ?? quarterlyAnswer(question,sources) ?? statementAnswer(question,sources)
            ?? (input.fileId ? annualValue(queryPlan.resolved,sources) : annualComparison(queryPlan.resolved,sources)) : undefined;
          const computed = (input.spaceId && !incidentContext ? countAnswer(question,sources,presentation) : undefined) ?? table ?? (tasks.numeric ? numericAnswer(tasks.numeric, sources, presentation)
            : (!incidentContext && !demo ? derivedAnswer(queryPlan.resolved, sources, presentation) : undefined)
              ?? durationComparison(queryPlan.resolved, sources, presentation));
          const plan = planEvidence(computed ? [] : sources, queryPlan.resolved.split('\n')[0], question);
          const scoped = !computed && parts.length ? planComponentEvidence(sources, parts) : undefined;
          const focusable = !scoped && !plan.partial && !plan.missingClaim && !plan.conflict && plan.lines.length;
          const simple = input.fileId && focusable && queryPlan.resolved===question;
          if (simple) plan.lines = focus(question, plan.lines, sources);
          if (input.spaceId && focusable) plan.lines = datedFocus(question, plan.lines);
          const compact = input.spaceId && focusable && !tasks.numeric && !incidentContext && !plan.support
            ? compactFacts(question, plan.lines, sources) : undefined;
          if (compact) plan.lines = compact.lines;
          const pdf = input.spaceId && focusable && !tasks.numeric && !incidentContext && sources.every(s=>s.page);
          if (pdf && !plan.support && !compact?.quotes) {
            if (!pdfSupport(question,plan.lines,sources)) plan.lines = [];
            else if (!compact) plan.lines = proseWindow(question,plan.lines);
            // Line IDs are local to the final prompt. Source IDs and quote
            // offsets must remain unchanged after filtering or sorting.
            plan.lines = plan.lines.map((line,i)=>({...line,line:i+1}));
          }
          const date = !computed && input.fileId ? eventDate(queryPlan.resolved, sources) : undefined;
          const exact = input.spaceId && !computed && !incidentContext && !plan.conflict && !plan.missingClaim ? exactPassages(question,sources) : undefined;
          const packet = exact ?? (!((simple || pdf) && !plan.lines.length) && !tasks.numeric && !computed && !incidentContext && !plan.conflict &&
            !scoped?.groups.every(group => group.ids.length) && (compact?.quotes ?? date ?? (simple ? definition(question,sources) ?? statusQuote(question,plan.lines) : undefined) ?? plan.support));
          if (plan.conflict && !plan.lines.length) {
            answer = 'The matching runbooks document different connection pool sizes. Specify the service or environment.';
          }
          if (!scoped && !tasks.numeric && plan.missingClaim) answer = plan.missingClaim;
          if (!computed) observe('Evidence selection', evidenceStarted);
          if (queryPlan.needsClarification) answer = 'Which service or option do you mean?';
          if (!coversQuarters(question,sources.map(s=>s.text))) {
            answer = abstention;
          } else if (computed) {
            answer = computed.text;
            citations = computed.citations;
            state = table && "blocked" in table && table.blocked ? 'abstained' : 'partial' in computed && computed.partial ? 'partial' : 'answered';
            if (state === 'answered') coveredParts = requestedParts;
            observe('Calculation and citation verification', evidenceStarted);
          } else if (packet) {
            stage = 'validation';
            const validationStarted = performance.now();
            const selected = readSelection(JSON.stringify({ state: 'answered', quotes: packet }),
              sources, layout.format, layout);
            observe('Citation verification and rendering', validationStarted);
            if (selected.state === 'answered') {
              answer = selected.text + (plan.missingClaim ? '\n\n' + plan.missingClaim : '');
              state = plan.missingClaim ? 'partial' : 'answered';
              citations = selected.citations;
              coveredParts = plan.missingClaim ? 0 : requestedParts;
            }
          } else if (!tasks.numeric && (scoped?.lines ?? plan.lines).length) {
            const { format } = presentation;
            let proposal = '';
            stage = 'generation';
            const conflict = !scoped && !incidentContext ? disagreement(question, plan.lines) : undefined;
            const fields = !conflict && !scoped && !plan.partial && !incidentContext && fieldCoverage(question, plan.lines);
            const groups = scoped ? undefined : evidenceGroups(question, plan.lines);
            if (fields) requestedParts = fields.count;
            if (groups) requestedParts = groups.length;
            const unique = scoped && !scoped.approximate && scoped.groups.every(group => group.ids.length <= 1)
              ? [...new Set(scoped.groups.flatMap(group => group.ids))] : [];
            if (conflict) {
              proposal = JSON.stringify({ lines: conflict.ids });
              answer = conflict.note;
            } else if (fields) {
              proposal = JSON.stringify({ lines: fields.ids });
            } else if (unique.length && scoped && unique.length === scoped.groups.filter(g => g.ids.length).length) {
              // Empty groups cannot be filled by the model. The component
              // reader still verifies each quote and reports missing items.
              proposal = JSON.stringify({ lines: unique });
            } else {
              const promptStart = performance.now();
              const prompt = scoped ? componentPrompt(question, scoped, presentation) :
                linePrompt(plan.question, plan.lines, format, presentation, Boolean(pdf)) +
                (groups ? '\nCover these evidence groups where supported: ' + JSON.stringify(groups) : '');
              observe('Prompt construction', promptStart);
              const generationStarted = performance.now();
              modelUsed = ai.chatModel;
              await progress();
              performanceDetails = await ai.generate(prompt, async token => {
                proposal += token;
              }, signal, 'lines');
              generations.push(performanceDetails);
              observe('Model evidence selection', generationStarted);
              await send('progress',{message:'Checking citations…'});
            }
            stage = 'validation';
            const validationStarted = performance.now();
            const coverage = scoped && readComponentSelection(proposal, scoped, sources, layout);
            const grouped = groups && readGroupedSelection(proposal, groups, plan.lines, sources, plan.question, layout);
            const checked = coverage?.selection ?? grouped?.selection ?? readLineSelection(proposal, plan.lines, sources, layout.format, plan.question, layout);
            const missing = coverage?.missing ?? grouped?.missing;
            if (fields && checked.state === 'answered') coveredParts = requestedParts;
            observe('Citation verification and rendering', validationStarted);
            if (missing && checked.state === 'answered') coveredParts = requestedParts - missing.length;
            if (checked.state === 'invalid') {
              throw new HttpError(502, 'Ollama returned an invalid grounded response.', 'INVALID_MODEL_RESPONSE');
            }
            if (checked.state === 'answered') {
              state = plan.partial || missing?.length || (conflict && !conflict.resolved) ? 'partial' : 'answered';
              answer = checked.text + (conflict ? '\n\n' + conflict.note : '');
              if (missing?.length) {
                answer += '\n\nInsufficient verified evidence for question item ' + missing.join(', ') + '.';
              }
              citations = checked.citations;
            }
          }
          if (state === 'answered' && !computed && !incidentContext) {
            const gap = missingMeasure(question, answer);
            if (gap) {
              state = 'partial';
              answer += '\n\n' + gap;
              coveredParts = Math.max(0, requestedParts - 1);
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          if (!pending || !(error instanceof HttpError) || error.status < 500) throw error;
          documentFailed = true;
          observe('Document processing failed', startedRetrieval ?? planningStarted);
          answer = 'Document processing is temporarily unavailable.';
          state = 'abstained';
          citations = [];
        }
        if (input.mode==='private' && state!=='abstained' && (!mappedClaims(answer,citations,sources) || !supportedScope(queryPlan.resolved,citations,sources))) {
          state='abstained'; answer=abstention; citations=[]; coveredParts=0;
        }
        const citedIds = new Set(citations.map(citation => citation.sourceId));
        if (lookup && state === 'abstained' && answer === abstention) return outside(lookup);
        const cited = sources.filter(source => citedIds.has(source.id));
        const pair=explicitPair(queryPlan.original);
        const mentioned = sources.filter(s => {
          const title = s.title.replace(/\.pdf$/i,'').toLowerCase();
          return title.length>=3 && (' '+queryPlan.original.toLowerCase().replace(/[^a-z0-9]+/g,' ')+' ').includes(' '+title+' ');
        });
        const missingDocument = new Set(mentioned.map(s=>s.recordId)).size>=2 &&
          mentioned.some(s=>!cited.some(c=>c.recordId===s.recordId));
        const missingEntity=missingDocument || pair && pair.slice(2).some(name=>!cited.some(s=>
          new RegExp('\\b'+name+'\\b','i').test(s.title+' '+citations.filter(c=>c.sourceId===s.id)
            .flatMap(c=>c.ranges.map(r=>s.text.slice(r.start,r.end))).join(' '))));
        // A single file cannot substantiate an explicit two-document
        // comparison. Keep verified evidence, but don't claim full coverage.
        if (input.spaceId && !input.fileId && state==='answered' &&
            (missingEntity || (/\b(?:both|two) (?:documents|files|reports|papers|statements)\b/i.test(queryPlan.original) &&
            new Set(cited.map(s=>s.recordId)).size<2))) {
          state='partial';
          coveredParts=0;
          answer+=missingEntity ? '\n\nI could not verify both subjects of the comparison.' : '\n\nOnly one document supports this answer. I could not verify the comparison.';
        }
        if (pending) {
          return async () => {
            stage = 'lookup';
            if (citations.length && state === 'answered') {
              const owner = await authenticate(req);
              if (input.spaceId) await requireSpace(owner._id, input.spaceId);
              await send('citations', { citations, sources: cited });
              firstResponseMs = performance.now() - start;
              streamed = answer;
              await send('token', { text: streamed });
            }
            const response = await pending;
            signal.throwIfAborted();
            if ('error' in response && !(response.error instanceof HttpError)) throw response.error;
            const result = 'value' in response ? response.value : undefined;
            if (result?.metrics) generations.push(result.metrics);
            modelUsed ??= result?.modelUsed;
            toolCalls += result?.requests ?? 1;
            requestedParts++;
            if (coveredParts === undefined && (state !== 'partial' || !citations.length)) {
              coveredParts = state === 'answered' ? requestedParts - 1 : 0;
            }
            if (coveredParts !== undefined && result?.tool.status === 'found') coveredParts++;
            const publicText = result?.answer ?? 'The public lookup failed. Try again later.';
            const complete = state === 'answered' && result?.tool.status === 'found';
            const supported = state !== 'abstained' || (result && result.tool.status !== 'empty');
            if (!supported && (documentFailed || !result)) {
              throw new HttpError(503, 'No result was available after a processing failure.');
            }
            const save = async () => {
              const owner = await authenticate(req);
              if (input.spaceId) await requireSpace(owner._id, input.spaceId);
              await finish(answer + '\n\n## Public lookup\n\n' + publicText,
                complete ? 'answered' : supported ? 'partial' : 'abstained', cited, citations, result?.tool);
            };
            if (input.spaceId) await withSpaceWrite(input.spaceId, save, signal);
            else await save();
          };
        }
        await finish(answer, state, cited, citations);
      };
      // An unscoped clarification cannot retrieve, embed or select evidence.
      // Keep mutable conversations and space writes inside normal admission.
      const clarification = input.mode === 'private' && !input.incidentId && !input.conversationId &&
        !input.spaceId && (!demo || !req.body.history?.length) && needsClarification(input.question);
      const online = await (direct || clarification ? prepare() : ai.exclusive(prepare, signal))
        .then(value => { release?.(true); return value; }, error => { release?.(false); throw error; });
      await online?.();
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
