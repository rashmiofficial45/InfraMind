import test from 'node:test';
import assert from 'node:assert/strict';
import {planEvidence, readLineSelection} from './grounding.js';
import { missingClaimEvidence } from './claim-guard.js';

const missing = (question: string, ...texts: string[]) => missingClaimEvidence(texts.map(text => ({ text })), question);

test('a document heading, a date and a nearby charge do not establish a requested price', () => {
  const question = 'What is the locker rental cost?';
  assert.ok(missing(question, 'Locker rental runs for 12 days.', 'A canoe rental costs $15.'));
  assert.ok(missing(question, 'Locker rental cost pending. Canoe rental costs $15.'));
  assert.ok(missingClaimEvidence([{ title: 'Locker rental cost', text: 'Checked on 7 March.' }], question));
  assert.equal(missing(question, 'Locker rental costs ₹250.'), false);
  assert.equal(missingClaimEvidence([{ title: 'Locker rental', text: 'The price is 15 euros.' }], question), false);
});

test('an explicit request for an individual requires more than the role or team', () => {
  const question = 'Which person approves Lakeside refunds?';
  assert.ok(missing(question, 'The Duty Supervisor approves Lakeside refunds.'));
  assert.ok(missing(question, 'The Harbor Team approves Lakeside refunds.', 'Rita Shin approves parking refunds.'));
  assert.equal(missing(question, 'Zoë Lund approves Lakeside refunds.'), false);
  assert.equal(missing(question, '林敏 approves Lakeside refunds.'), false);
  assert.equal(missing('Who approves Lakeside refunds?', 'The Duty Supervisor approves Lakeside refunds.'), false);
});

test('limits stay scoped to the property, and written values can support an answer', () => {
  const question = 'What is the Sequoia upload limit?';
  assert.ok(missing(question, 'Sequoia upload runs every 10 minutes.', 'Sequoia download limit is 25 MB.'));
  assert.equal(missing(question, 'Sequoia upload limit is 30 MB.'), false);
  assert.equal(missing('What is the retry budget for Spruce?', 'Retry budget: Spruce allows five attempts.'), false);
  assert.equal(missing('What is the Spruce quota?', 'The Spruce quota is unlimited.'), false);
});

test('procedures, compound queries and ordinary naming questions use the normal selection paths', () => {
  for (const q of ['How do I raise a quota?', 'What is the budget and who approves it?', 'What is the service name?', 'Who owns Trillium?']) {
    assert.equal(missing(q, 'See the operating agreement.'), false);
  }
});

test('currency, compact units and table values are scoped to the right entry', () => {
  assert.equal(missing('How much does the permit cost?', 'The permit is free.'), false);
  assert.equal(missing('What is the payment amount?', 'The payment was $22.'), false);
  assert.equal(missing('What is the volume limit?', 'The volume limit is 16GB.'), false);
  const table = '| Resource | Quota | Utilization |\n| --- | --- | --- |\n| Rapids | 7 GB | 85% |\n| Rocks | TBD | 30% |';
  assert.ok(missing('What is the Rocks quota?', table));
  assert.equal(missing('What is the Rapids quota?', table), false);
});

test('asking for a budget owner or a refund policy does not request a price', () => {
  assert.equal(missing('Who owns the Lakeside budget?', 'The Lakeside budget is owned by Purchasing.'), false);
  assert.equal(missing('What is the refund policy?', 'All purchases are final.'), false);
  assert.equal(missing('Who is the named owner of the north gallery?', 'The North Gallery is owned by Priya Patel.'), false);
});

test('an indirect financial question cannot be answered by a schedule or owner alone', () => {
  const q = 'What does the ferry guide say about its annual budget?';
  const entries = ['The crossing lasts 35 minutes.', 'The route owner is Marine Operations.'];
  assert.ok(missing(q, ...entries));
  for (const evidence of ['No budget was approved.', 'Funding is under review.', 'The allocation was $25,000.']) {
    assert.equal(missing(q, ...entries, evidence), false);
  }
  assert.equal(missing('What does the guide say about its upload limit?', 'Upload up to 30 files.'), false);
  assert.equal(missing('What does the report say about the fare?', 'Travel is free.'), false);
});

test('a selected quote must carry the requested scope, even when a better line was available', async () => {
  const question = 'What is the actual production budget for Acorn?';
  const sources = [{
    id: 1, recordId: 'ledger', title: 'Acorn', kind: 'document' as const, part: 1, score: 1, semantic: 1, keyword: 1,
    text: 'Actual prod budget is 45 credits. Desired production budget is 70 credits. Actual staging budget is 16 credits.',
  }];
  const { lines } = planEvidence(sources, question, question);
  assert.equal(lines.length, 3);
  for (const line of lines) {
    const result = readLineSelection(JSON.stringify({ lines: [line.line] }), lines, sources, undefined, question);
    assert.equal(result.state, line.text.includes('45 credits') ? 'answered' : 'abstained');
  }
  const absent = 'What is the Acorn service fee?';
  assert.deepEqual(planEvidence(sources, absent, absent).lines, []);
});

test('explicit currency is preserved across abbreviations, symbols and words', () => {
  const q = 'What is the cabin fee in rupees?';
  assert.ok(missing(q, 'The cabin fee is 75 euros.'));
  assert.equal(missing(q, 'The cabin fee is ₹75.'), false);
  assert.equal(missing(q, 'The cabin fee is INR 75.'), false);
});

test('credits, amounts with omitted units and explicit no-fee language remain usable', () => {
  const question = 'What is the gallery fee?';
  for (const text of ['Gallery admission costs 6 credits.', 'Gallery fee: 12.50.', 'The gallery fee is 20.',
    'There is no fee for the gallery.', 'The gallery is free.', 'Gallery charges are waived.']) {
    assert.equal(missing(question, text), false, text);
  }
  assert.ok(missing(question, 'The gallery fee is updated every 3 months.'));
  assert.ok(missing(question, 'The gallery fee is due in 5 days.'));
  assert.ok(missing(question, 'The gallery budget is 100 credits.'));
});

test('unavailable personal names and missing amounts have distinct explanations',()=>{
  const name='Which person approves the annual payout?';
  const cost='What is the annual fee?';
  assert.match(planEvidence([],name,name).missingClaim!,/personal name/);
  assert.match(planEvidence([],cost,cost).missingClaim!,/amount/);
  assert.equal(planEvidence([],'Who approves release?','Who approves release?').missingClaim,undefined);
});

test('an unrelated technical example cannot identify the person in charge',()=>{
  const q='Who is the director of the museum?';
  assert.ok(missing(q,'GET /museum HTTP/1.1 Host: museum.example'));
  assert.equal(missing(q,'The museum director is Dana Lane.'),false);
});
