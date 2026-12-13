import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { tasks, request, grade, digest } from './probes.mjs';

test('paired controls preserve the exposed questions and evidence under expansion', ()=>{
  const cases=JSON.parse(readFileSync(new URL('../adaptive/cases.json',import.meta.url)));
  assert.equal(tasks.length,16);
  assert.equal(new Set(tasks.map(x=>x.id)).size,12);
  assert(new Set(tasks.map(x=>x.category)).size>=10);
  const compact=tasks.filter(t=>t.condition==='B');
  assert.equal(compact.length,4);
  for (const b of compact) {
    const c=tasks.find(t=>t.id===b.id && t.condition==='C');
    assert.equal(c.question,cases.find(item=>item.id===c.id).question);
    assert.deepEqual(c.lines.slice(0,b.lines.length),b.lines);
    assert.deepEqual(c.required,b.required);
    assert.equal(c.lines.length,b.lines.length+2);
    assert(c.plan && !b.plan);
  }
});

test('requests omit gold labels and preserve the selector response contract', ()=>{
  const hashes=new Set();
  for (const t of tasks) {
    assert(t.lines.every(([s,text])=>t.titles[s] && text));
    const body=request(t);
    assert.equal(body.format.properties.lines.maxItems,8);
    assert.equal(body.options.temperature,0);
    assert.equal(body.think,false);
    assert.deepEqual(request({...t,required:[999],category:'test',id:'test'}),body);
    assert(!hashes.has(digest(body)));
    hashes.add(digest(body));
    assert(grade(t,JSON.stringify({lines:[...t.required].reverse()}),'stop').correct);
  }
});

test('invalid, duplicate and truncated selections fail closed', ()=>{
  const t = tasks[0];
  for (const raw of ['null','{','[]','{"lines":[0]}','{"lines":["1"]}','{"lines":[11]}','{"lines":[1],"bad":true}']) {
    const result=grade(t,raw,'stop');
    assert(!result.valid && !result.complete && !result.correct);
    assert.equal(result.selected,null);
  }
  for (const [ids,stop] of [[[1,1,3,4],'stop'],[t.required,'length']]) {
    const result=grade(t,JSON.stringify({lines:ids}),stop);
    assert(result.valid && !result.followed && !result.correct);
  }
});

test('completeness, relevance and warranted refusals are separate', ()=>{
  const t=tasks[0];
  const included=grade(t,'{"lines":[1,2,3,4]}','stop');
  assert(included.complete && !included.correct);
  assert.deepEqual(included.unsupported,[2]);
  const omitted=grade(t,'{"lines":[1,4]}','stop');
  assert(!omitted.complete);
  assert.deepEqual(omitted.missing,[3]);
  const conflict=tasks.find(t=>t.id==='conflict');
  assert(grade(conflict,'{"lines":[]}','stop').correct);
  assert(!grade(conflict,'{"lines":[1]}','stop').complete);
});
