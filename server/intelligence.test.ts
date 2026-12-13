import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, offsetMinutes } from './calculation.js';
import { planDocumentQuestion } from './chat-plan.js';
import { durationComparison, planComponentEvidence, readComponentSelection } from './grounding.js';
import { presentationFor } from './answer-layout.js';
import type { Evidence } from '../shared/contracts.js';

const evidence = (id: number, title: string, text: string): Evidence =>
  ({ id, recordId: String(id), kind: 'document', title, text, part: 1, score: .9, semantic: .9, keyword: .9 });

test('decomposes a table request with a shared subject and verifies both facts', () => {
  const q = 'Who owns Nimbus south and when does it deploy in a table?';
  const plan = planDocumentQuestion(q, [], 'table');
  assert.equal(plan.complexity, 'reasoning');
  const sources = [evidence(1, 'Nimbus south', 'The Nimbus south owner is Aspen team. Nimbus south deploys on Mondays at 06:15 UTC.')];
  const scoped = planComponentEvidence(sources, plan.requirements);
  assert.equal(scoped.groups.length, 2);
  assert.deepEqual(scoped.groups.map(group => group.ids), [[1], [2]]);
  const checked = readComponentSelection('{"lines":[1,2]}', scoped, sources, presentationFor(q, 'table'));
  assert.deepEqual(checked.missing, []);
  assert.match(checked.selection.text ?? '', /Aspen team/);
  assert.match(checked.selection.text ?? '', /Mondays at 06:15 UTC/);
});

test('the other one resolves only when a recent comparison and a selected entity agree', () => {
  const pair = 'Compare the Kestrel retry limit with the Lark retry limit.';
  assert.equal(planDocumentQuestion('What about the other one?', [pair, 'What is the Lark retry limit?'], 'direct').resolved,
    'What is the Kestrel retry limit?');
  assert.equal(planDocumentQuestion('What about the other one?', ['What is the Lark retry limit?'], 'direct').needsClarification, true);
});

test('duration arithmetic converts units and preserves passage range citations', () => {
  const q = 'Which Aurora region has the longer maintenance window, and by how many minutes?';
  const sources = [
    evidence(1, 'Aurora north', 'Maintenance lasts 1.5 hours. The timeout is 38 seconds.'),
    evidence(2, 'Aurora south', 'Maintenance lasts 48 minutes.'),
  ];
  const answer = durationComparison(q, sources, presentationFor(q));
  assert.match(answer?.text ?? '', /Aurora north has the longer duration by 42 minutes/);
  assert.equal(answer?.citations?.length, 2);
  for (const citation of answer?.citations ?? []) {
    assert.equal(answer?.text[citation.at], '[');
    const range = citation.ranges[0];
    assert.match(sources[citation.sourceId - 1].text.slice(range.start, range.end), /^Maintenance lasts/);
  }
  sources[0].text += ' Annual maintenance lasts 120 minutes.';
  assert.equal(durationComparison(q, sources, presentationFor(q)), undefined);
});

test('compares durations from rows in a cited retention table', () => {
  const q = 'Which Opal tier stays longer and by how many days?';
  const source = evidence(1, 'Opal retention', '| Tier | Keep | Storage |\n| --- | --- | --- |\n| Standard | 11 days | Warm |\n| Premium | 31 days | Cold |');
  const answer = durationComparison(q, [source], presentationFor(q, 'table'));
  assert.match(answer?.text ?? '', /Premium has the longer duration by 20 days/);
  assert.equal(answer?.citations?.length, 1);
});

test('calculator validates operation and arity and rejects overflow or division by zero', () => {
  for (const [operation, expected] of Object.entries({ add: 15, subtract: 5, multiply: 50, divide: 2,
    ratio: 2, percent: 200, min: 5, max: 10, average: 7.5 })) {
    assert.equal(calculate({ operation, operands: [10, 5] }), expected);
  }
  assert.equal(calculate({ operation: 'divide', operands: [10, 0] }), undefined);
  assert.equal(calculate({ operation: 'subtract', operands: [1, 2, 3] }), undefined);
  assert.equal(calculate({ operation: 'multiply', operands: [1e200, 1e200] }), undefined);
});

test('IANA offsets account for summer time and half-hour offsets', () => {
  assert.equal(offsetMinutes('Asia/Kolkata', new Date('2026-01-01')), 330);
  assert.equal(offsetMinutes('Europe/Lisbon', new Date('2026-01-01')), 0);
  assert.equal(offsetMinutes('Europe/Lisbon', new Date('2026-07-01')), 60);
});

test('the frozen complex replay retains all baseline questions, ratings and presentation options', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(new URL('../evaluation/complex/cases.json', import.meta.url), 'utf8'));
  assert.equal(manifest.length, 60);
  assert.equal(new Set(manifest.map((item: { style: string }) => item.style)).size, 14);
  assert.equal(manifest.filter((item: { baseline: { grade: string } }) => ['Full', 'Safe'].includes(item.baseline.grade)).length, 38);
  assert.equal(manifest[0].id, 'D1');
  assert.equal(manifest.at(-1).id, 'T22');
});

test('Harbor baseline regressions retain source spans for ownership and maintenance arithmetic', async () => {
  const { readFile } = await import('node:fs/promises');
  const base = new URL('../evaluation/complex/fixtures/', import.meta.url);
  const east = evidence(1, 'Harbor-east.md', await readFile(new URL('Harbor-east.md', base), 'utf8'));
  const west = evidence(2, 'Harbor-west.txt', await readFile(new URL('Harbor-west.txt', base), 'utf8'));
  const ownership = 'Who owns Harbor east and when does it deploy?';
  const plan = planDocumentQuestion(ownership, [], 'table');
  const scoped = planComponentEvidence([east, west], plan.requirements);
  const chosen = scoped.groups.map(group => group.ids[0]);
  const answer = readComponentSelection(JSON.stringify({ lines: chosen }), scoped, [east, west], presentationFor(ownership, 'table'));
  assert.deepEqual(answer.missing, []);
  assert.match(answer.selection.text ?? '', /Cedar team/);
  assert.match(answer.selection.text ?? '', /03:20 UTC on Tuesdays/);
  const duration = 'Which Harbor region has the longer maintenance window, and by how many minutes?';
  const comparison = durationComparison(duration, [east, west], presentationFor(duration, 'detailed'));
  assert.match(comparison?.text ?? '', /Harbor west has the longer duration by 15 minutes/);
});

test('retention comparisons use the table header when the filename has no field name', () => {
  const question = 'Which Cedar tier stays longer and by how many days?';
  const table = '# Cedar retention\n\n| Tier | Keep | Storage |\n| --- | --- | --- |\n| Bronze | 7 days | warm |\n| Gold | 39 days | cold |';
  const source = evidence(1, 'Cedar.md', table);
  const answer = durationComparison(question, [source], presentationFor(question, 'table'));
  assert.match(answer?.text ?? '', /Gold has the longer duration by 32 days/);
  assert.equal(answer?.citations.length, 1);
  assert.equal(durationComparison(question.replace('Cedar', 'Willow'), [source], presentationFor(question)), undefined);
});

test('a later compound question cannot replace the comparison or silently switch its field', () => {
  const pair = 'Compare the Atlas retry limit with the Vega retry limit.';
  const history = [pair, 'Who owns Atlas and who owns Vega?', 'What is the retry limit?', 'What is the Vega retry limit?'];
  const query = 'What about the other one?';
  assert.equal(planDocumentQuestion(query, history, 'auto').resolved, 'What is the Atlas retry limit?');
  assert.ok(planDocumentQuestion(query, [pair, 'What is the Vega backup time?'], 'auto').needsClarification);
});

test('implicit expected status stays with the procedure, even with another status in scope', () => {
  const sources = [evidence(1, 'Ridge guide', 'Open the Ridge console. Wait for 67 seconds. Check the status is green.'),
    evidence(2, 'Lantern guide', 'The status is pending.')];
  const plan = planDocumentQuestion('How long should I wait in the Ridge console and what status is expected?', [], 'direct');
  const result = planComponentEvidence(sources, plan.requirements);
  assert.deepEqual(result.groups.map(g => g.ids), [[1],[2]]);
  assert.ok(result.lines.every(line => line.source === 1));
  assert.ok(planDocumentQuestion('How long does it take?', ['Who owns Ridge and when does it deploy?'], 'direct').needsClarification);
});

test('contact lookup cannot return a retention policy as an email address', async () => {
  const { planEvidence } = await import('./grounding.js');
  const question = 'List the reviewer names and email addresses for the Ridge policy.';
  const sources = [evidence(1, 'Ridge', 'The Ridge policy requires approval by three reviewers.')];
  assert.equal(planEvidence(sources, question, question).lines.length, 0);
  sources[0].text = 'The Ridge policy contact is Riley at riley@example.test.';
  assert.equal(planEvidence(sources, question, question).lines.length, 1);
});
