import assert from 'node:assert/strict';
import test from 'node:test';
import { presentationFor } from './answer-layout.js';
import { executionPlan } from './chat-plan.js';
import { numericAnswer, numericPlan } from './quantities.js';

function compute(question: string, ...passages: string[]) {
  const sources = passages.map((text,i) => ({
    title:'Report ' + i, id:i+1, kind:'document' as const, recordId:String(i), part:1,
    keyword:1, score:1, semantic:1, text,
  }));
  const plan = numericPlan(question);
  assert.ok(plan);
  const result = numericAnswer(plan,sources,presentationFor(question));
  for (const c of result?.citations ?? []) {
    assert.ok(result!.text.startsWith('[' + c.sourceId + ']',c.at));
    assert.ok(c.ranges.every(r => r.start >= 0 && r.end > r.start && r.end <= passages[c.sourceId-1].length));
  }
  return result;
}

test('prefixed ratios preserve both labels and reject unsupported dimensions',()=>{
  const q='What is the ratio of Birch bandwidth cap to Oak grace period?';
  const result=compute(q,'Birch bandwidth cap is 8 GB.', 'Oak grace period is 5 minutes.', 'Oak bandwidth cap is 4 GB.');
  assert.ok(result?.partial);
  assert.deepEqual(result.citations.map(c=>c.sourceId),[1,2]);
  assert.match(result.text,/dimensionless ratio requires compatible units/i);
  assert.match(result.text,/Birch bandwidth cap \(GB\) and Oak grace period \(minutes\)/);
  assert.doesNotMatch(result.text,/Result|Oak bandwidth cap/);
});

test('a ratio can normalize units, accept single-word labels and remain private in a mixed plan',()=>{
  const q='Find the ratio of Birch to Maple';
  assert.deepEqual(numericPlan(q)?.parts,['Birch','Maple']);
  const result=compute(q,'Birch is 10 minutes.', 'Maple is 120 seconds.');
  assert.ok(result && !result.partial);
  assert.ok(result.text.endsWith('5:1'));
  const mixed=executionPlan(q+'; web: What is a clock?', 'auto');
  assert.deepEqual(mixed.numeric?.parts,['Birch','Maple']);
  assert.equal(mixed.external?.query,'What is a clock?');
});

test('missing quantities are named and adjacent fields cannot replace them',()=>{
  const result=compute('Sum of Finch retries, Lime retries and Mist retries',
    'Finch retries is 13.', 'Lime timeouts is 8.', 'Mist budget is 40 credits.');
  assert.ok(result?.partial);
  assert.match(result.text,/No verified value was found for Lime retries, Mist retries/);
  assert.deepEqual(result.citations.map(c=>c.sourceId),[1]);
  assert.doesNotMatch(result.text,/Result|Lime timeouts|Mist budget/);
  assert.equal(compute('Convert Granite window to minutes','Stone window is 30 seconds.'),undefined);
});

test('conflicts keep both sources and cannot mask a missing operand',()=>{
  const q='Total of River delay and Lake delay in seconds';
  const result=compute(q,'River delay is 1 minute.', 'River delay is 65 seconds.');
  assert.ok(result?.partial);
  assert.match(result.text,/Conflicting values were found for River delay/);
  assert.match(result.text,/No verified value was found for Lake delay/);
  assert.deepEqual(result.citations.map(c=>c.sourceId),[1,2]);
  assert.doesNotMatch(result.text,/Result/);
  const equal=compute(q,'River delay is 1 minute.', 'River delay is 60 seconds.', 'Lake delay is 30 seconds.');
  assert.ok(equal && !equal.partial);
  assert.ok(equal.text.endsWith('90 seconds'));
});
