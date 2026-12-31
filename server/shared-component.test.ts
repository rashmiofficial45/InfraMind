import assert from 'node:assert/strict';
import test from 'node:test';
import type { Evidence } from '../shared/contracts.js';
import { planDocumentQuestion } from './chat-plan.js';
import { planComponentEvidence, readComponentSelection } from './grounding.js';
import { directComponentLines } from './workflows.js';

const question = 'What is the Nimbus east timeout and what is the Nimbus east retry limit?';
const parts = planDocumentQuestion(question, [], 'auto').requirements;
const fact = 'Nimbus east uses a retry limit of three attempts and a timeout of 45 seconds.';
const document = (text: string, id = 1): Evidence => ({
  id, recordId: String(id), title: 'Nimbus-east.md', kind: 'document', text, part: 1, score: 1, keyword: 1, semantic: 1,
});

test('independently supported fields in one sentence need one citation and no model selection', () => {
  const sources = [document(fact)];
  const plan = planComponentEvidence(sources, parts);
  assert.deepEqual(plan.groups.map(group => group.ids), [[1], [1]]);
  const lines = directComponentLines(plan, sources, true);
  assert.deepEqual(lines, [1]);
  const { selection, missing } = readComponentSelection(JSON.stringify({ lines }), plan, sources);
  assert.deepEqual(missing, []);
  assert.equal(selection.state, 'answered');
  assert.equal(selection.text, fact + ' [1]');
  assert.equal(selection.citations.length, 1);
  assert.deepEqual(selection.citations[0].ranges, [{ start: 0, end: fact.length }]);
  assert.deepEqual(directComponentLines(plan, sources, false), []);
  assert.deepEqual(directComponentLines({ ...plan, approximate: true }, sources, true), []);
});

test('qualified, unsupported and conflicting shared fields still need model selection', () => {
  for (const sources of [
    [document(fact.replace('uses', 'might use'))],
    [document('Nimbus east has a retry limit of three attempts and an unspecified timeout.')],
    [document(fact), document(fact.replace('45', '50'), 2)],
  ]) {
    const plan = planComponentEvidence(sources, parts);
    assert.deepEqual(directComponentLines(plan, sources, true), []);
  }
});

test('separate unambiguous lines and partial coverage retain existing behavior', () => {
  for (const [text, expected] of [
    ['Nimbus east has a timeout of 45 seconds. Nimbus east has a retry limit of three attempts.', [1, 2]],
    ['Nimbus east has a timeout of 45 seconds.', [1]],
  ] as const) {
    const sources = [document(text)];
    assert.deepEqual(directComponentLines(planComponentEvidence(sources, parts), sources, false), expected);
  }
});
