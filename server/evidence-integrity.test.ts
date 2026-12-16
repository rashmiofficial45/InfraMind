import test from 'node:test';
import assert from 'node:assert/strict';
import { annualComparison, annualValue, periodAnswer, mappedClaims } from './table-facts.js';
import { planDocumentQuestion } from './chat-plan.js';
import { missingClaimEvidence } from './claim-guard.js';
import { compactFacts } from './claim-evidence.js';
import { readSelection } from './grounding.js';

const dates = 'June 30,\n2021\nJune 30,\n2020';
const report = {
  kind: 'document' as const,
  id: 1,
  title: 'Annual',
  recordId: 'a',
  page: 1,
  part: 1,
  score: 1,
  keyword: 1,
  semantic: 1,
  text:
    'Delta Inc.\nConsolidated (unaudited)\n(In thousands)\nThree Months Ended Twelve Months Ended\n' +
    dates +
    '\n' +
    dates +
    '\nOperating income 5 6 -19 10\nRevenue 30 40 450 300',
};
test('flattened PDF uses only complete annual columns, preserving scale and source offsets', () => {
  const result = periodAnswer('Change in operating income from 2020 to 2021', [report])!;
  assert.match(result.text, /-29 thousands/);
  assert.ok(mappedClaims(result.text, result.citations, [report]));
  assert.ok(
    result.citations.every((c) => c.ranges.some((r) => report.text.slice(r.start, r.end).includes('-19 10'))),
  );
  assert.match(periodAnswer('Growth rate of revenue from 2020 to 2021', [report])!.text, /50%/);
});
test('ambiguous or incomplete flattened tables never produce a computed amount', () => {
  for (const text of [
    report.text.replace('450', '—'),
    report.text.replace('450', ''),
    report.text.replace('450', '€450'),
    report.text.replace('450', '450 30'),
    report.text.replace('2020', '2019'),
    report.text + '\nRevenue 20 40 100 30',
    report.text.replace('Consolidated', 'Standalone'),
    report.text.replace('Consolidated', 'Projected'),
    report.text.replace('thousands', 'billions)\n(In thousands'),
  ]) {
    const x = annualValue('What was revenue in fiscal year 2021?', [{ ...report, text }]);
    assert.ok(!x || x.blocked);
  }
});
test('comparison requires a matching issuer and consistent scales', () => {
  const other = {
    ...report,
    recordId: 'b',
    id: 2,
    text: report.text.replaceAll('2021', '2023').replaceAll('2020', '2022'),
  };
  const q = 'Compare Delta annual revenue in fiscal 2020 and fiscal 2023.';
  const x = annualComparison(q, [report, other])!;
  assert.ok(mappedClaims(x.text, x.citations, [report, other]));
  for (const text of [other.text.replace('Delta', 'Nova'), other.text.replace('thousands', 'millions')])
    assert.ok(annualComparison(q, [report, { ...other, text }])?.blocked);
});
test('three-turn arithmetic uses user periods only, clears on topic switches', () => {
  const history = ['What was the revenue in 2020?', 'What about 2021?'];
  const next = planDocumentQuestion('How much did it increase?', history, 'auto');
  assert.equal(next.resolved, 'What is the change in revenue from 2020 to 2021?');
  assert.equal(
    planDocumentQuestion('How much did it increase?', [...history, 'Where is Seattle?'], 'auto')
      .needsClarification,
    true,
  );
  assert.equal(
    planDocumentQuestion('Compare that with the previous company.', history, 'auto').needsClarification,
    true,
  );
});
test('daily matches per day, but annual, different subject and wrong counterparty do not', () => {
  const q = 'What was the daily limit for transfers?';
  for (const text of ['The transfer limit is $50 per day.', 'The transfer limit is $５０ per-day.'])
    assert.equal(missingClaimEvidence([{ text }], q), false);
  for (const text of [
    'The annual transfer limit is $50.',
    'The deposit limit is $50 per day.',
    'Transfer limit. Deposits cost $50 per day.',
  ])
    assert.equal(missingClaimEvidence([{ text }], q), true);
});
test('date evidence cannot cross pages or records, or hide competing claims', () => {
  const header = { ...report, text: 'For release at noon June 10, 2021' };
  const fact = { ...report, id: 2, part: 2, text: 'The farm lending rate of 3 percent applies.' };
  const q = 'What was the farm lending rate in June 2021?';
  const l = { source: 2, text: fact.text };
  const quotes = compactFacts(q, [l], [header, fact])?.quotes;
  assert.equal(quotes?.length, 2);
  assert.equal(
    readSelection(JSON.stringify({ state: 'answered', quotes }), [header, fact]).state,
    'answered',
  );
  for (const other of [
    { ...fact, page: 2 },
    { ...fact, recordId: 'b' },
  ])
    assert.ok(!compactFacts(q, [l], [header, other])?.quotes);
  assert.ok(!compactFacts(q, [l, { ...l, text: l.text.replace('3', '4') }], [header, fact])?.quotes);
});

test('compression keeps detached quantities, formulas and anaphoric follow-ups', () => {
  const lines = [
    'What transfer size should the program use?',
    'A good transfer size varies.',
    'The recommended value is',
    '128 KiB.',
    'The answer depends on the schedule.',
    'Response time is',
    'first dispatch minus arrival.',
  ].map((text) => ({ source: 1, text }));
  for (const q of [
    'What transfer size should the program use?',
    'How do I work out response time instead?',
    'What is the transfer after that?',
  ])
    assert.equal(compactFacts(q, lines, [report]), undefined);
});

test('a field name at the end of a descriptive question cannot trigger an absence rejection', () => {
  const q='Which essential characteristics define the service model?';
  const lines=[{source:1,text:'The model provides five essential characteristics.'}];
  assert.equal(compactFacts(q,lines,[report]),undefined);
});
