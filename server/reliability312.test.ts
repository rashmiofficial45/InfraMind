import test from 'node:test';
import assert from 'node:assert/strict';
import { countAnswer } from './derived.js';
import { presentationFor } from './answer-layout.js';
import { mappedClaims, quarterlyAnswer, statementAnswer } from './table-facts.js';
import { planDocumentQuestion } from './chat-plan.js';
import { exactPassages } from './grounding.js';
import { supportedScope } from './claim-evidence.js';
const doc = (text: string, id = 1) => ({
  text,
  id,
  recordId: String(id),
  page: 1,
  title: 'Pilot',
  kind: 'document' as const,
  part: 1,
  semantic: 1,
  score: 1,
  keyword: 1,
});
test('counting verifies rate, population, denominator and item', () => {
  const solve = (q: string, t: string) => countAnswer(q, [doc(t)], presentationFor(q));
  const t = 'The bus has 64 places. A total of 24 places were assigned.';
  assert.match(solve('How many places were not assigned?', t)!.text, /40 places/);
  assert.match(solve('What fraction of bus places were assigned as a percentage?', t)!.text, /37.5%/);
  assert.equal(solve('How many places were not assigned?', t.replace('24', '128')), undefined);
  assert.match(
    solve('How many pounds will six students pay for one session?', 'Students pay 17 pounds per session.')!
      .text,
    /102 pounds/,
  );
  assert.equal(
    solve('How many pounds will six students pay for one session?', 'Students pay 17 pounds per year.'),
    undefined,
  );
});
test('quarterly sums and percentages preserve cell coordinates and refuse duplicates', () => {
  const t =
    'Revenue is recorded in pounds.\n\n| Goods | Q1 2023 | Q2 2023 | Q3 2023 | Q4 2023 |\n| --- | --- | --- | --- | --- |\n| Ropes | 40 | 50 | 65 | 45 |\n| Hooks | 18 | 10 | 14 | 9 |';
  const q = 'Give total ropes revenue over all four quarters.';
  const a = quarterlyAnswer(q, [doc(t)])!;
  assert.match(a.text, /200 pounds/);
  assert.ok(mappedClaims(a.text, a.citations, [doc(t)]));
  assert.equal(quarterlyAnswer(q, [doc(t), doc(t, 2)]), undefined);
  assert.equal(quarterlyAnswer(q, [doc(t.replace('40', '—'))]), undefined);
  assert.match(quarterlyAnswer('Combined Q3 2023 revenue for ropes and hooks', [doc(t)])!.text, /79 pounds/);
  const growth = 'How much did ropes grow in percentage terms from Q1 to Q2 2023?';
  assert.match(countAnswer(growth, [doc(t)], presentationFor(growth))!.text, /25%/);
});
test('staging example B-22 computes a change only with matching currency and a nonzero baseline', () => {
  const q = 'How much did blue mug receipts increase in percentage terms from Q1 to Q2 2024?';
  const t = '| Product | Q1 2024 | Q2 2024 |\n| --- | --- | --- |\n| Blue mugs | $1,200 | $1,500 |';
  const solve = (table: string) => countAnswer(q, [doc(table)], presentationFor(q));
  const result = solve(t)!;
  assert.match(result.text, /25%/);
  assert.ok(mappedClaims(result.text, result.citations, [doc(t)]));
  assert.equal(solve(t.replace('$1,500', '€1,500')), undefined);
  assert.equal(solve(t.replace('$1,200', '$0')), undefined);
  assert.equal(solve(t + '\n| Blue mugs | $1,200 | $1,600 |'), undefined);
});
test('collapsed statement rows need exact header, direction, scale and unique edition', () => {
  const t =
    '(euros in thousands)\nYear Ended March 31,\n2025 2024 2023\n\nRent earned 5,010 4,000 3,012 Other fees 920 100 90';
  const q = 'Using the 2025 report, compute the increase in rent earned from 2023 to 2025 in thousands.';
  const a = statementAnswer(q, [doc(t)])!;
  assert.match(a.text, /1998/);
  assert.ok(mappedClaims(a.text, a.citations, [doc(t)]));
  assert.equal(statementAnswer(q, [doc(t.replace('4,000', '–'))]), undefined);
  assert.equal(statementAnswer(q, [doc(t.replace('thousands', 'millions'))]), undefined);
  assert.equal(statementAnswer(q, [doc(t), doc(t, 2)]), undefined);
  assert.equal(statementAnswer(q.replace('increase', 'decrease'), [doc(t)]), undefined);
});
test('relative quarter rolls over and contact needs actual contact evidence', () => {
  assert.equal(
    planDocumentQuestion('And the next quarter?', ['Show Q4 2023 tolls.'], 'auto').resolved,
    'Show Q1 2024 tolls.',
  );
  const t = 'The project director is Sami Lang.';
  assert.ok(exactPassages('Who directs the project?', [doc(t)]));
  assert.equal(
    supportedScope(
      'What is the project director’s phone number?',
      [{ sourceId: 1, at: 0, ranges: [{ start: 0, end: t.length }] }],
      [doc(t)],
    ),
    false,
  );
});
test('two-document totals require two independent compatible records', () => {
  const q = 'How many cases do both evening vans deliver altogether on a Friday?';
  const a = doc('The evening van delivers 31 sealed cases on Fridays.');
  const b = doc('The evening van delivers 19 sealed cases on Fridays.', 2);
  const sum = countAnswer(q, [a, b], presentationFor(q))!;
  assert.match(sum.text, /50 sealed cases/);
  assert.equal(sum.citations.length, 2);
  assert.equal(countAnswer(q, [a, { ...b, recordId: a.recordId }], presentationFor(q)), undefined);
  assert.equal(
    countAnswer(q, [a, { ...b, text: b.text.replace('sealed', 'open') }], presentationFor(q)),
    undefined,
  );
});
