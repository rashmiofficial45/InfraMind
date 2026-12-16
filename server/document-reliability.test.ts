import { hierarchy } from './document-tree.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { presentationFor } from './answer-layout.js';
import { planDocumentQuestion } from './chat-plan.js';
import { coversQuarters } from './claim-evidence.js';
import { countAnswer, missingMeasure } from './derived.js';
import { exactPassages } from './grounding.js';
import { mappedClaims } from './table-facts.js';

function file(id: number, title: string, text: string) {
  return {
    id,
    title,
    recordId: String(id),
    text,
    kind: 'document' as const,
    page: 1,
    part: 1,
    keyword: 1,
    semantic: 1,
    score: 1,
  };
}

test('quarter and year must occur together and all requested periods must be covered', () => {
  const q = 'From Q4 2022 to Q1 2023';
  assert.ok(coversQuarters(q, ['Q4 2022', 'Q1 2023']));
  assert.ok(!coversQuarters(q, ['Q4 2023', 'Q1 2022']));
  assert.ok(!coversQuarters(q, ['Q4 2022']));
});

test('table percentages follow the requested header order and reject zero denominators', () => {
  const q = 'What percent did Hardware decrease from Q4 2022 to Q1 2023?';
  const solve = (base: number) =>
    countAnswer(
      q,
      [
        file(
          1,
          'Bills',
          '| Item | Q1 2023 | Q4 2022 |\n| --- | --- | --- |\n| Hardware | 24 | ' + base + ' |',
        ),
      ],
      presentationFor(q),
    );
  assert.match(solve(32)!.text, /25% decrease/);
  assert.equal(solve(0), undefined);
  assert.equal(solve(-32), undefined);
  assert.ok(missingMeasure(q, '24 [1] 32 [2]'));
});

test('ratio requires adjacent values in the same units, file and source', () => {
  const q = 'What percent of studio desks are booked?';
  const solve = (used: string) =>
    countAnswer(q, [file(1, 'Rent', 'The studio has 50 desks. ' + used)], presentationFor(q));
  assert.match(solve('11 desks are booked.')!.text, /22%/);
  assert.equal(solve('11 rooms are booked.'), undefined);
  assert.equal(solve('55 desks are booked.'), undefined);
});

test('combining counts requires two independent records and maps both operand citations', () => {
  const q = 'What is the combined number of crates across the East and West trucks?';
  const sources = [
    file(1, 'East.pdf', 'The truck carries 13 crates.'),
    file(2, 'West.pdf', 'The truck carries 7 crates.'),
  ];
  const result = countAnswer(q, sources, presentationFor(q))!;
  assert.match(result.text, /20 crates/);
  assert.ok(mappedClaims(result.text, result.citations, sources));
  assert.equal(result.citations.length, 2);
  sources[1].recordId = '1';
  assert.equal(countAnswer(q, sources, presentationFor(q)), undefined);
});

test('difference keeps event, month and direction and rejects ambiguous counts', () => {
  const q = 'How many fewer tickets sold in July than in June?';
  const rows = 'In June, 35 tickets sold. In July, 22 tickets sold.';
  const solve = (text: string) => countAnswer(q, [file(1, 'Sales', text)], presentationFor(q));
  assert.match(solve(rows)!.text, /13 tickets/);
  assert.equal(solve(rows + ' In July, 18 tickets sold.'), undefined);
  assert.equal(solve(rows.replace('22', '39')), undefined);
});

test('departure time and location can be supported by one sentence', () => {
  const q = 'Which platform does West use for its morning train, and when does it leave?';
  const s = file(1, 'West', 'The West morning train leaves at 09:20 from Platform 9.');
  assert.equal(exactPassages(q, [s])?.length, 1);
  assert.equal(
    exactPassages(q, [{ ...s, text: 'The West morning train leaves from Platform 9.' }]),
    undefined,
  );
  const follow = planDocumentQuestion('What about on Fridays?', [q], 'auto');
  assert.match(follow.resolved, /Friday,/);
});

test('one error code can carry forward, but unrelated reset conditions must not attach', () => {
  const q = planDocumentQuestion('When can I reset it?', ['What does error R23 mean?'], 'auto').resolved;
  const s = file(1, 'Faults', 'For error R23, close the vent. Do not reset the unit until the fan stops.');
  assert.equal(exactPassages(q, [s])?.length, 2);
  assert.equal(exactPassages(q, [{ ...s, text: s.text.replace('R23', 'R45') }]), undefined);
});


test('standalone page banners do not displace comparison evidence', () => {
  const docs = ['North', 'South'].flatMap((name, i) => [
    { ...file(i, name, 'DAILY REPORT / ' + name.toUpperCase()), embedding: [1, 0] },
    { ...file(i, name, name + ' closes at 12:10 on Monday.'), part: 2, embedding: [0.8, 0.6] },
  ]);
  const hits = hierarchy('Compare Monday closing times for North and South.', [1, 0], docs, 2);
  assert.equal(hits.length, 2);
  assert.ok(hits.every(hit => hit.text.includes('12:10')));
});

test('direct ownership selection requires a single positive statement', () => {
  const q = 'Who is responsible for archiving?';
  const source = file(1, 'Policy', 'The archiving owner is the Records Team.');
  assert.equal(exactPassages(q, [source])?.length, 1);
  assert.equal(exactPassages(q, [source, file(2, 'Other', 'The archiving owner is Jae.')]), undefined);
  assert.equal(exactPassages(q, [file(3, 'Draft', 'The archiving owner is unknown.')]), undefined);
});
