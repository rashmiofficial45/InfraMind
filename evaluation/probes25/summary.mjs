// Read sanitized output offline. Reject incomplete and mismatched comparisons.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tasks, digest, grade, request } from './probes.mjs';

function median(items) {
  const i = items.length >> 1;
  return items.length % 2 ? items[i] : (items[i-1] + items[i]) / 2;
}

function stats(items) {
  const values = items.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!values.length) return {n:0};
  const nearest95 = values[Math.ceil(.95 * values.length)-1];
  return { n:values.length, p50:median(values), p95:nearest95 };
}
const sum = (rows,field) => rows.reduce((n,r)=>n+Number(r[field]),0);

function summarize(rows) {
  const claims = rows.filter(row=>row.required.length);
  const required = claims.reduce((n,r)=>n+r.required.length,0);
  const cited = sum(rows,'selectedCount'), relevant=sum(rows,'supported');
  const timings = ['load','eval','gen','promptTps','generationTps','firstTokenMs','ms'];
  return {
    n:rows.length, valid:sum(rows,'valid'), followed:sum(rows,'followed'),
    complete:sum(rows,'complete'), correct:sum(rows,'correct'),
    incompleteOrWrong:rows.filter(r=>!r.correct).map(r=>r.id+'-'+r.condition),
    relevant, required, cited,
    precision:cited ? relevant/cited : null, recall:required ? relevant/required : null,
    prompt:sum(rows,'prompt'), tokens:sum(rows,'tokens'),
    latency:Object.fromEntries(timings.map(key=>[key,stats(rows.map(x=>x[key]))])),
  };
}

const files=process.argv.slice(2);
assert(files.length, 'Specify one or more probe JSONL files.');
const results = [];
let previous;
for (const file of files) {
  const rows=(await readFile(file,'utf8')).trim().split('\n').map(x=>JSON.parse(x));
  const suite = rows.length === tasks.length ? tasks : tasks.filter(t=>t.condition!=='probe');
  assert.equal(rows.length,suite.length,'Incomplete probe sequence');
  if (previous) assert.equal(previous.length,rows.length,'Cannot compare all to paired only');
  for (const [index,row] of rows.entries()) {
    const task=suite[index];
    assert.equal(row.index,index);
    assert.equal(row.model,rows[0].model);
    assert.equal(row.modelDigest,rows[0].modelDigest);
    assert.equal(row.id,task.id);
    assert.equal(row.condition,task.condition);
    assert.equal(row.requestSha256,digest(request(task)),'Different evidence or options');
    const checked=grade(task,JSON.stringify({lines:row.selected}),row.stop);
    for (const [field,value] of Object.entries(checked)) assert.deepEqual(row[field],value,'Incorrect '+field);
    for (const field of ['ms','prompt','tokens']) assert(Number.isFinite(row[field]),'Missing '+field);
  }
  const paired = {};
  for (const base of rows.filter(r=>r.condition==='B')) {
    const changed=rows.find(r=>r.condition==='C' && r.id===base.id);
    paired[base.id]={exact:[base.correct,changed.correct], missing:[base.missing,changed.missing],
      unsupported:[base.unsupported,changed.unsupported], deltaMs:changed.ms-base.ms,
      deltaPrompt:changed.prompt-base.prompt, loaded:[base.loaded,changed.loaded]};
  }
  const groups={all:rows, B:rows.filter(r=>r.condition==='B'), C:rows.filter(r=>r.condition==='C'),
    probe:rows.filter(r=>r.condition==='probe'), resident:rows.filter(r=>r.loaded), nonresident:rows.filter(r=>!r.loaded)};
  results.push({model:rows[0].model,modelDigest:rows[0].modelDigest,paired,
    groups:Object.fromEntries(Object.entries(groups).filter(([,x])=>x.length).map(([k,x])=>[k,summarize(x)]))});
  previous=rows;
}
console.log(JSON.stringify(results,null,2));
