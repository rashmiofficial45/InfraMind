import assert from 'node:assert/strict';
import test from 'node:test';
import { Ollama } from './ollama.js';
import { readConfig } from './config.js';
import { componentPrompt, indexEvidence, linePrompt, planComponentEvidence, planEvidence } from './grounding.js';
import {
  adaptiveOutputBudget,
  budgetEvidenceLines,
  calibrateFactor,
  computeEvidenceBudget,
  dedupeExcerpts,
  estimateTokens,
  trimHistoryToBudget,
} from './prompt-budget.js';
import type { Evidence } from '../shared/contracts.js';

test('estimateTokens accounts conservatively for CJK, Devanagari, digits, JSON, and emoji', () => {
  const prose = 'The failover timeout is forty five seconds for every healthy cluster node.';
  const cjk = 'システムの設定は安全に行ってください。タイムアウトは四十五秒です。';
  const devanagari = 'सेवा का टाइमआउट पैंतालीस सेकंड है और यह सुरक्षित है।';
  const digits = '{"values":[1234567890,9876543210,4567890123]}';
  const emoji = '🚨🔥🚀💥';
  const bmpEmoji = '✅⚠️';

  assert.ok(estimateTokens(cjk) > cjk.length * 1.1, 'CJK must exceed naive chars/4');
  assert.ok(estimateTokens(devanagari) > devanagari.length * 0.5, 'Devanagari must be conservative');
  assert.ok(estimateTokens(digits) > digits.length / 3, 'digits/JSON must be denser than prose');
  assert.ok(estimateTokens(emoji) >= 8, 'emoji surrogate pairs must reserve >= 2 tokens each');
  assert.ok(estimateTokens(bmpEmoji) >= 2, 'BMP symbol emoji must reserve conservative tokens');
  assert.ok(estimateTokens(prose) > Math.floor(prose.length / 4.5));
  assert.equal(calibrateFactor(100, 125), 1.25);
  assert.equal(calibrateFactor(100, 500), 2);
  assert.equal(calibrateFactor(100, 10), 0.5);
});

test('adaptiveOutputBudget uses structured metadata instead of fragile compact PDF regexes', () => {
  assert.equal(adaptiveOutputBudget('lines', 256, { lineCount: 2, maxLineId: 2 }), 40);
  assert.equal(adaptiveOutputBudget('lines', 256, { lineCount: 8, maxLineId: 8 }), 48);
  assert.equal(adaptiveOutputBudget('lines', 256, { lineCount: 48, maxLineId: 48 }), 56);
  assert.equal(adaptiveOutputBudget('lines', 256, { lineCount: 120, maxLineId: 120 }), 64);
  assert.equal(adaptiveOutputBudget('web-lines', 256, { lineCount: 3, maxLineId: 3 }), 40);
  assert.equal(adaptiveOutputBudget('lines', 32, { lineCount: 10, maxLineId: 10 }), 32);
  assert.equal(adaptiveOutputBudget('general', 256, { intent: 'clarification' }), 96);
  assert.equal(adaptiveOutputBudget('general', 256, { intent: 'analytical' }), 256);
});

test('planEvidence enforces num_ctx budget, removes duplicates, preserves multi-doc balance and table rows', () => {
  // 12 PDFs × 4 long sections = 48 excerpts exceeding num_ctx 4096 when unfiltered.
  const sources48: Evidence[] = Array.from({ length: 12 }, (_, doc) => ({
    id: doc + 1,
    recordId: `pdf-${doc}`,
    kind: 'document',
    title: `Operations-Guide-${doc}.pdf`,
    part: 1,
    page: doc + 1,
    text: Array.from({ length: 4 }, (_, s) =>
      `Section ${s + 1} doc ${doc}: service parameter configuration timeout retry backoff failover verification threshold metric value ${'x'.repeat(240)}.`,
    ).join('\n\n'),
  }));
  const plan = planEvidence(
    sources48,
    'Compare all services and failover thresholds across these PDFs.',
    'Compare all services and failover thresholds across these PDFs.',
    { contextTokens: 4096, outputTokens: 128 },
  );
  assert.ok(plan.lines.length > 0 && plan.lines.length < 48);
  assert.ok(plan.promptBudget.droppedEvidenceCount > 0);
  assert.equal(plan.promptBudget.promptOverflow, true);
  assert.ok(plan.promptBudget.estimatedPromptTokens <= 4096 - 128);
  // Multi-document balance: every document represented before taking depth-2 excerpts.
  const distinctSources = new Set(plan.lines.map(l => l.source));
  assert.equal(distinctSources.size, 12);

  // Deduplication works for both non-PDF and PDF overlapping excerpts while keeping cross-doc copies.
  const duped = dedupeExcerpts(
    [
      { source: 1, text: 'Short repeated fact.' },
      { source: 1, text: 'Short repeated   fact.' },
      { source: 2, text: 'Short repeated fact.' },
    ],
    id => `doc-${id}`,
    () => undefined,
  );
  assert.equal(duped.length, 2);

  // Table rows remain intact (never sliced mid-row).
  const tableRows = Array.from({ length: 12 }, (_, i) => `| Row-${i} | $${100 + i * 10} | $${120 + i * 12} |`);
  const tableSource: Evidence[] = [{
    id: 1, recordId: 'tbl-1', kind: 'document', title: 'Metrics.pdf', part: 1, page: 1,
    text: ['| Metric | Q1 | Q2 |', '| --- | --- | --- |', ...tableRows].join('\n'),
  }];
  const tblPlan = planEvidence(tableSource, 'Compare Row-0 and Row-11', 'Compare Row-0 and Row-11');
  assert.ok(tblPlan.lines.some(l => l.text.includes('Row-0') && l.text.includes('Row-11')));
});

test('budgetEvidenceLines keeps top candidate on extreme overflow instead of dropping all evidence', () => {
  const huge = [{ source: 1, line: 1, format: 'prose', text: 'A'.repeat(2000) }];
  const res = budgetEvidenceLines(huge, {
    contextTokens: 512,
    systemTokens: 120,
    questionTokens: 40,
    outputTokens: 64,
    safetyMarginTokens: 64,
  });
  assert.equal(res.lines.length, 1);
  assert.equal(res.overflow, true);
  assert.equal(computeEvidenceBudget({ contextTokens: 200, systemTokens: 150, questionTokens: 40, outputTokens: 64 }).overflow, true);
});

test('trimHistoryToBudget drops oldest turns first and componentPrompt respects budget', () => {
  const history = [
    { question: 'Old question '.repeat(20), answer: 'Old answer '.repeat(40) },
    { question: 'Middle question '.repeat(5), answer: 'Middle answer '.repeat(8) },
    { question: 'Latest question?', answer: 'Latest answer.' },
  ];
  const trimmed = trimHistoryToBudget(history, 160);
  assert.ok(trimmed.droppedCount >= 1);
  assert.equal(trimmed.turns.at(-1)?.question, 'Latest question?');

  const sources: Evidence[] = [
    { id: 1, recordId: 'd1', kind: 'document', title: 'Alpha.pdf', part: 1, page: 1, text: 'Alpha timeout is 30 seconds. ' + 'alpha filler detail. '.repeat(80) },
    { id: 2, recordId: 'd2', kind: 'document', title: 'Beta.pdf', part: 1, page: 1, text: 'Beta retry limit is 5 attempts. ' + 'beta filler detail. '.repeat(80) },
  ];
  const plan = planComponentEvidence(sources, ['What is the Alpha timeout?', 'What is the Beta retry limit?']);
  const prompt = componentPrompt('What is the Alpha timeout and what is the Beta retry limit?', plan, undefined, { contextTokens: 1024, outputTokens: 128 });
  assert.match(prompt, /Alpha timeout is 30 seconds/);
  assert.match(prompt, /Beta retry limit is 5 attempts/);
});

test('Ollama captures done_reason, truncation flag, totalDurationMs, and promptTokensPerSecond', async t => {
  let capturedBody: { options?: { num_predict?: number } } | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    capturedBody = JSON.parse(String(options.body));
    return new Response(
      '{"message":{"content":"{\\"lines\\":[1]}"},"done":true,"done_reason":"length","prompt_eval_count":100,"prompt_eval_duration":500000000,"eval_count":12,"eval_duration":2000000000,"total_duration":2600000000}\n',
    );
  });
  const compactSources: Evidence[] = [{
    id: 1, recordId: 's1', kind: 'document', title: 'Short.pdf', part: 1, page: 1,
    text: 'The timeout is 45 seconds. The retry count is 3 attempts.',
  }];
  const lines = indexEvidence(compactSources, 'What is the timeout?');
  const prompt = linePrompt('What is the timeout?', lines, undefined, undefined, true);
  const metrics = await new Ollama(readConfig({})).generate(prompt, async () => {}, new AbortController().signal, 'lines', {
    lineCount: lines.length,
    maxLineId: lines.length,
  });
  assert.equal(capturedBody?.options?.num_predict, 40);
  assert.equal(metrics.doneReason, 'length');
  assert.equal(metrics.truncated, true);
  assert.equal(metrics.totalDurationMs, 2600);
  assert.equal(metrics.promptTokensPerSecond, 200);
  assert.equal(metrics.tokensPerSecond, 6);
});
