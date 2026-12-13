import test from 'node:test';
import assert from 'node:assert/strict';
import { webPlan, subjectMatch, technicalMatch, dimensionsCovered } from './web-plan.js';
import { fieldCoverage, evidenceGroups } from './field-coverage.js';
import { readGroupedSelection, indexEvidence, readLineSelection } from './grounding.js';
import { guestPlaces, runLookup } from './lookup.js';
import { readConfig } from './config.js';
import { Ollama } from './ollama.js';
import { presentationFor } from './answer-layout.js';
import { complexDemoPassages } from './demo-corpus.js';
import { mixedLookup } from '../shared/lookup.js';

const sources = complexDemoPassages.map((p,i) => ({...p,id:i+1,score:1,keyword:1,semantic:1}));
const ai = new Ollama(readConfig({ OLLAMA_URL: 'http://127.0.0.1:1' }));
const signal = new AbortController().signal;
const lines = indexEvidence(sources, '');
for (const [question,count] of [
  ['Outline Harbor west ownership, schedule and maintenance length.',3],
  ['Compare both Harbor regions across owner, retry limit, timeout, maintenance window and snapshot tag.',10],
] as const) test('Field coverage: ' + question, () => {
  const plan = fieldCoverage(question,lines);
  assert.equal(plan?.count,count);
  const answer = readLineSelection(JSON.stringify({lines:plan!.ids}),lines,sources,undefined,question,presentationFor(question,'auto'));
  assert.equal(answer.state,'answered');
  assert.match(answer.text!, count===3 ? /Fridays/ : /amber/);
  if (count===10) assert.match(answer.text!,/blue/);
});

test('Unknown fields and conflicting versions must use the selector', () => {
  const q = 'List Harbor west ownership and schedule.';
  const extra = {line:50,title:'Harbor-west.txt',source:51,text:'Ownership is assigned to a different operator.'};
  assert.equal(fieldCoverage(q,[...lines,extra]),undefined);
  assert.equal(fieldCoverage('List Harbor west ownership and price.',lines),undefined);
});

for (const [question,expected] of [
  ['List the conditions to delete a Premium Quartz record under legal hold.',/two reviewers/],
  ['Give me a cross-service summary of Cobalt cache verification, Harbor west recovery and Quartz retention.',/below 12/],
] as const) test('Reserve related evidence: ' + question, () => {
  const groups = evidenceGroups(question,lines)!;
  const selection = readGroupedSelection(JSON.stringify({lines:[groups.at(-1)![0]]}),groups,lines,sources,question,presentationFor(question,'auto'));
  assert.match(selection!.selection.text!,expected);
  assert.equal(readGroupedSelection('{"lines":[]}',groups,lines,sources,question,presentationFor(question,'auto')),undefined);
});

test('Public comparisons retain the common domain and preserve uppercase record names', () => {
  assert.deepEqual(webPlan('Explain the difference between an A record and a CNAME record in DNS as a table.').queries,['A record DNS','CNAME record DNS']);
  assert.equal(subjectMatch('A record','Wildcard DNS record','A wildcard DNS record is a record.'),false);
  assert.equal(subjectMatch('RAM','Ram pickup','The Ram pickup is a truck.'),false);
  assert.ok(subjectMatch('SMTP','Simple Mail Transfer Protocol','Simple Mail Transfer Protocol (SMTP) is a standard.'));
  assert.equal(dimensionsCovered('ordering and overhead','Ordered delivery.'),false);
});

for (const word of ['thread','branch','package','deployment']) test('Mixed search scopes only public noun: '+word, async t => {
  const {external} = mixedLookup('Who owns the private fleet?; web: What is a '+word+'?', 'auto')!;
  t.mock.method(globalThis,'fetch',async (url:URL) => {
    assert.equal(url.searchParams.get('gsrsearch'),'software '+word);
    return Response.json({batchcomplete:true,query:{pages:[
      {pageid:1,index:1,title:word,extract:'An unrelated dictionary meaning.'},
      {pageid:2,index:2,title:'Software '+word,extract:'Software '+word+' is a synthetic technical example.'},
    ]}});
  });
  const r = await runLookup(external!,signal,ai,undefined,undefined,{technical:true});
  assert.equal(r.tool.status,'found');
  assert.equal(r.tool.links.length,1);
  assert.doesNotMatch(r.answer,/unrelated/);
  assert.equal(r.modelUsed,undefined);
});

test('Reject a tangential product title and preserve an explicitly scoped question',()=>{
  assert.equal(technicalMatch('container','Container Linux','A software product.'),false);
  assert.deepEqual(webPlan('What is a shipping container?',true).queries,['What is a shipping container?']);
});

test('Distinct abbreviation definitions keep a supporting sentence and both links',async t=>{
  t.mock.method(globalThis,'fetch',async (url:URL)=>{
    const id=url.searchParams.get('gsrsearch')==='ABC'?1:2;
    const title=id===1?'ABC':'XYZ';
    return Response.json({batchcomplete:true,query:{pages:[{pageid:id,title,index:1,extract:title+' is a synthetic protocol. It uses encryption for secure transfer.'}]}});
  });
  const r=await runLookup({kind:'web',query:'Compare ABC and XYZ'},signal,ai);
  assert.equal(r.tool.links.length,2);
  assert.match(r.answer,/encryption/);
  assert.equal(r.modelUsed,undefined);
});

test('Only guest place metadata is reused and expiry forces a new lookup',async t=>{
  const cache=guestPlaces();
  t.mock.method(globalThis,'fetch',async (url:URL)=>Response.json({results:[{
    name:url.searchParams.get('name'),latitude:10,longitude:20,timezone:'UTC',
  }]}));
  const run=()=>runLookup({kind:'location',query:'Compare Oslo with Paris',places:['Oslo','Paris']},signal,ai,undefined,undefined,{cache});
  assert.equal((await run()).requests,2);
  assert.equal((await run()).requests,0);
  cache.get('Oslo')!.expires=0;
  assert.equal((await run()).requests,1);
});

test('Single named procedure excludes unrelated instructions and preserves cross-page caveats', async () => {
  const {planEvidence} = await import('./grounding.js');
  const pages = ['Open the auth console.', 'Never continue on error.', 'Restart the network switch.'].map((text,i) =>
    ({...sources[0],id:i+1,text,title:i===2?'Switch maintenance':'Birch gateway',recordId:i===2?'b':'a'}));
  const q='How do I check the Birch gateway?';
  assert.deepEqual(planEvidence(pages,q,q).lines.map(l=>l.source),[1,2]);
  const both='How do I check the Birch gateway and switch maintenance?';
  assert.equal(planEvidence(pages,both,both).lines.length,3);
});

test('An equivalent duplicate in a single passage needs no second selection', () => {
  const result=fieldCoverage('What is Fern database connection pool size?',lines);
  assert.equal(result?.ids.length,1);
});

test('Ownership shortcut requires an explicit matching subject and no conflicting owners', () => {
  const question = 'Who owns Birch?';
  const statement = {title:'Birch.md',text:'Birch is owned by Arbor.',source:1,line:1};
  assert.equal(fieldCoverage(question,[statement])?.count,1);
  assert.equal(fieldCoverage(question,[statement,{...statement,text:'Birch is owned by Elm.'}]),undefined);
  assert.equal(fieldCoverage(question,[{...statement,text:'Pine is owned by Elm.'}]),undefined);
});
