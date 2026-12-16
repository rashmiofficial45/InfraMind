import test from 'node:test';
import assert from 'node:assert/strict';
import { derivedAnswer, missingMeasure } from './derived.js';
import { presentationFor } from './answer-layout.js';

function solve(question:string,...texts:string[]) {
  const docs=texts.map((text,i)=>({id:i+1,kind:'document' as const,part:1,title:'Measurements '+i,
    text,recordId:String(i),semantic:1,score:1,keyword:1}));
  const result=derivedAnswer(question,docs,presentationFor(question));
  for (const c of result?.citations ?? []) {
    assert.ok(result!.text.startsWith('['+c.sourceId+']',c.at));
    assert.ok(c.ranges.every(r=>r.start>=0 && r.end>r.start && r.end<=texts[c.sourceId-1].length));
  }
  return result;
}

test('preserve direction, even when the stated order is backwards',()=>{
  const q='How many seconds longer is the West backup than the North backup?';
  const a='West backup lasts 3 minutes.', b='North backup is 196 seconds.';
  assert.match(solve(q,a,b)!.text,/north backup exceeds west backup by \*\*16 seconds/);
  assert.equal(solve(q,a,b,'West backup is 2 seconds.'),undefined);
  assert.equal(solve(q,a,b.replace('seconds','kilometers'))!.partial,true);
  assert.equal(solve(q,a,'North backup was 5 seconds as of 2023-02-29.'),undefined);
  assert.equal(solve(q,a,'North backup is 5 seconds unless paused.'),undefined);
});

test('allow one deduction and integral item counts with exact binary arithmetic',()=>{
  const cap='Retail upload budget is 1 GiB.', item='Retail upload is 400 MiB.';
  const q='How much of the Retail upload budget remains in MiB after a single upload?';
  assert.match(solve(q,cap,item)!.text,/1024 − 400 = 624 MiB/);
  assert.equal(solve(q.replace('a single','three'),cap,item),undefined);
  const count='How many complete uploads fit within the Retail upload budget?';
  assert.match(solve(count,cap,item)!.text,/— 2 .+224 MiB/);
  assert.equal(solve(count,cap,'Retail upload is 0 MiB.')!.partial,true);
  assert.equal(solve(count,cap,'Retail download is 400 MiB.'),undefined);
});

test('distinguish allocation, observation and signed authority',()=>{
  const x=solve('What is the shortfall in East capacity?',
    'East target capacity is 27 slots.','East observed capacity is 15 slots.');
  assert.match(x!.text,/12 slots/);
  const t=solve('Show the change in observed Berry delay in seconds.',
    'Berry delay is 1 minute as of 2024-02-29.','Berry delay is 45 seconds as of 2025-01-01.');
  assert.match(t!.text,/decrease of 15 seconds/);
  assert.match(t!.text,/cannot establish/);
  assert.equal(solve('What is the shortfall in East capacity?',
    'East actual capacity is 15 slots.','West desired capacity is 50 slots.'),undefined);
});

test('exclude production from explicitly non-production comparison',()=>{
  const q='Which non-production Valley duration is longer?';
  const a='Valley test duration is 2 days.', b='Valley staging duration is 18 hours.';
  const r=solve(q,a,b,'Valley production duration is 11 days.');
  assert.match(r!.text,/test duration exceeds valley staging duration/);
  assert.doesNotMatch(r!.text,/11 days/);
  assert.equal(solve(q,a,b,'Valley development duration is 60 hours.'),undefined);
});

test('avoid false whole item counts, unsupported conditions and alternate units',()=>{
  const facts=['Retail upload budget is 0.3 MB.','Retail upload is 0.1 MB.'];
  const prompt='How many complete uploads fit within the Retail upload budget';
  assert.match(solve(prompt,...facts)!.text,/— 3 .*0 MB\./);
  assert.equal(solve(prompt+' after one upload?',...facts),undefined);
  assert.equal(solve('What remains of the Retail upload budget after one wholesale upload?',...facts),undefined);
  assert.equal(solve(prompt,facts[0],'Retail upload is 0.1 mb.'),undefined);
  const capacities=['East desired capacity is 60 slots.','East actual capacity is 15 slots.'];
  for(const q of ['What is the percentage shortfall for East capacity?', 'East capacity shortfall and who approved it?', 'East capacity gap in 2020?'])
    assert.equal(solve(q,...capacities),undefined);
  assert.match(solve('How many bytes larger is the East file than the West file?',
    'East file is 1234567890124 bytes.', 'West file is 1234567890123 bytes.')!.text,/1234567890124 − 1234567890123/);
});

test('quoted steps cannot substantiate an absent limit or numerical count',()=>{
  assert.match(missingMeasure('What is the maximum hold in days?', 'Always check the date [2].')!, /limit/);
  assert.equal(missingMeasure('What is the maximum hold in days?', 'No more than 1 day [2].'),undefined);
  assert.match(missingMeasure('Give the document count.', 'Count using the worksheets [1].')!, /numeric/);
});

test('an explicit count in words is not contradicted by a missing-count warning', () => {
  const question = 'What is the default station count?';
  assert.equal(missingMeasure(question, '**The default** is three. [4]'), undefined);
  assert.equal(missingMeasure(question, 'The station count was twelve [2].'), undefined);
  for (const body of ['Follow one of these steps [2].', 'The default is one of several possibilities [3].',
    'The count is not three [1].', 'The count was three years ago [1].']) {
    assert.match(missingMeasure(question, body)!, /numeric/);
  }
});
