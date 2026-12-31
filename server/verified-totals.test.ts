import assert from 'node:assert/strict';
import test from 'node:test';
import { presentationFor } from './answer-layout.js';
import { executionPlan } from './chat-plan.js';
import { supportedScope } from './claim-evidence.js';
import { numericAnswer } from './quantities.js';
import { mappedClaims } from './table-facts.js';

const seats = 'Which branch has more training room seats, Birch or Willow, and by how many seats?';
const funds = 'What is the total grant amount for the Birch and Willow branches in USD?';
const birch = 'The Birch branch received a grant of USD 125,000 for the pilot. The Birch branch has 80 seats in its training room.';
const willow = 'The Willow branch received a grant of USD 165,000 for the pilot. The Willow branch has 115 seats in its training room.';

function solve(question: string, ...texts: string[]) {
  const sources = texts.map((text, i) => ({
    id: i + 1, recordId: String(i), title: 'Report ' + i + '.pdf', page: i + 1, kind: 'document' as const,
    text, part: 1, score: 1, semantic: 1, keyword: 1,
  }));
  const plan = executionPlan(question, 'private').numeric;
  if (!plan) return;
  const result = numericAnswer(plan, sources, presentationFor(question));
  if (!result) return;
  assert.ok(mappedClaims(result.text, result.citations, sources));
  assert.ok(supportedScope(question, result.citations, sources));
  assert.equal(result.citations.length, 2);
  for (const citation of result.citations) {
    const source = sources[citation.sourceId - 1];
    for (const range of citation.ranges)
      assert.ok(result.text.includes(source.text.slice(range.start, range.end)));
  }
  return result.text;
}

test('a shared measure is retrieved and verified against each named subject', () => {
  assert.deepEqual(executionPlan(funds, 'private').numeric?.parts, ['Birch branch grant', 'Willow branch grant']);
  assert.match(solve(funds, willow, birch)!, /125,000 . 165,000 = 290,000 USD/);
  assert.match(solve(seats, birch, willow)!, /Willow branch has more.*115 − 80 = 35 training room seats/);
  assert.doesNotMatch(solve(seats, birch, willow)!, /USD/);
});

test('unfamiliar labels, money with cents, direction and equality do not rely on source order', () => {
  const q = 'Calculate the combined fee for Moss and Stone offices in EUR.';
  assert.match(solve(q, 'Stone office paid a fee of EUR 0.10.', 'Moss office paid a fee of EUR 5.20.')!, /5.2 \+ 0.1 = 5.3 EUR/);
  const compare = 'Which warehouse has fewer containers, South or North, and by how many?';
  const north = 'North warehouse holds 4,000 containers.';
  assert.match(solve(compare, north, 'South warehouse holds 12 containers.')!, /South warehouse has fewer.*3988 containers/);
  assert.match(solve(compare, north, 'South warehouse holds 4,000 containers.')!, /Equal counts.* = 0 containers/);
});

test('avoid arithmetic if units, context, scope or operands are unverified', () => {
  for (const changed of ['EUR 165,000', 'USD 16,5000', 'USD 165,000 per month', 'USD 165,000 if approved', 'USD 165,000,000,000,000'])
    assert.equal(solve(funds, birch, willow.replace('USD 165,000', changed)), undefined);
  for (const [from, to] of [['grant', 'loan'], ['pilot', 'expansion'], ['Willow', 'Other'], ['received', 'did not receive']])
    assert.equal(solve(funds, birch, willow.replace(from, to)), undefined);
  assert.equal(solve(funds, birch, willow, willow.replace('165,000', '35,000')), undefined);
  assert.equal(solve(seats, birch, willow.replace('training room', 'foyer')), undefined);
  assert.equal(solve(seats, birch, willow.replace('115 seats', '115 tables')), undefined);
  assert.equal(solve(seats, birch, willow.replace('has', 'may have')), undefined);
  assert.equal(solve(seats, birch, willow, willow.replace('115', '45')), undefined);
});
