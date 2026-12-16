import test from 'node:test';
import assert from 'node:assert/strict';
import { pdfSupport, proseWindow } from './claim-evidence.js';
import { planDocumentQuestion } from './chat-plan.js';

test('a year and a subject alone do not support an unrelated attribute', () => {
  const q = 'Which agency sponsored the marine expedition in 2021?';
  assert.equal(pdfSupport(q, [{ text: 'Annual marine report for 2021.' }]), false);
  assert.equal(pdfSupport(q, [{ text: 'The marine expedition was sponsored by NOAA.' }]), true);
});
test('prose compression preserves ties, their neighbors and conditions', () => {
  const lines = Array.from({length: 15}, (_,i) => ({
    source: 1, text: i===2 || i===10 ? 'Coastal bird migration.' : i===7 ? 'Except in winter.' : 'Background.'
  }));
  const q = 'Describe coastal bird migration.';
  assert.deepEqual(proseWindow(q,lines), [1,2,3,6,7,8,9,10,11].map(i=>lines[i]));
  assert.equal(proseWindow('List all coastal bird migration steps',lines),lines);
  lines[14].text = 'Describe additional observations.';
  assert.equal(proseWindow(q,lines),lines);
});
test('relative years require a matching field and a unique anchor', () => {
  const prev = 'What was operating income in fiscal year 2021?';
  const ask = (q:string) => planDocumentQuestion(q,[prev],'auto').resolved;
  assert.equal(ask('How large was that operating income one year earlier?'),prev.replace('2021','2020'));
  const other = 'How large was that sales increase one year earlier?';
  assert.equal(ask(other),other);
});
test('explicit backward references keep the user topic, topic changes discard it', () => {
  const prior='How does the activity monitor work?';
  const ask=(q:string)=>planDocumentQuestion(q,[prior],'auto').resolved;
  assert.equal(ask('What benefit does that monitor provide?').endsWith(prior),true);
  const q='New topic: what does that label mean?';
  assert.equal(ask(q),q);
});

import { focus } from './claim-evidence.js';
import { hierarchy } from './document-tree.js';

const sample = {id:1, page:1, recordId:'r',part:1,kind:'document' as const,title:'Manual',
  keyword:1,semantic:1,score:1,text:''};
test('an FAQ that echoes the question cannot displace its adjacent answer', () => {
  const q='What does the controller return on startup?';
  const lines=[q,'It emits a readiness signal.'].map(text=>({text,source:1}));
  assert.ok(focus(q,lines,[sample]).includes(lines[1]));
});
test('a pair of dated events outranks a passage mentioning only the years',()=>{
  const rows=['2020 and 2021 events','May 23, 2020 events','June 17, 2021 events']
    .map((text,i)=>({...sample,recordId:String(i),text,embedding:[1,0]}));
  assert.deepEqual(hierarchy('Which events occurred in May 2020 and June 2021 respectively?',
    [1,0],rows,2).map(x=>x.recordId),['1','2']);
});

import { pdfSentences, compactFacts } from './claim-evidence.js';
import { planEvidence, readLineSelection } from './grounding.js';

test('a related noun cannot verify an absent action or a different field',()=>{
  const q='Which laboratory designed the coastal wave sensor?';
  assert.equal(pdfSupport(q,[{text:'The coastal wave sensor transmits hourly.'}]),false);
  assert.equal(pdfSupport(q,[{text:'North laboratory designed the coastal wave sensor.'}]),true);
  assert.equal(pdfSupport('What adoption rate did the city publish?',[
    {text:'The city published a discount rate.'}]),false);
});
test('printed page counters do not detach an answer from its sentence',()=>{
  const s='- 4 -\n\nThe library will resume delivery to the\n\nEast Wing in September.';
  assert.ok(pdfSentences(s)?.includes('The library will resume delivery to the East Wing in September.'));
  assert.equal(pdfSentences(s+'\n- Keep this list.'),undefined);
});
test('a comparison preserves evidence at the end of a long retrieval',()=>{
  const docs=[{...sample,text:Array.from({length:60},(_,i)=>'Market share changed by '+i+' percent.').join(' ')},
    {...sample,id:2,recordId:'another',title:'Other',text:'A new survey found market share to be stable.'}];
  const q='Contrast the market share in both reports.';
  const plan=planEvidence(docs,q,q);
  assert.ok(plan.lines.some(l=>l.source===2));
  assert.ok(plan.lines.length<=48);
});
test('amount shortcut requires an unambiguous complete statement',()=>{
  const line={source:1,text:'The monthly allocation was 420.'};
  const q='What was the monthly allocation?';
  assert.equal(compactFacts(q,[line],[sample])?.quotes?.length,1);
  assert.ok(!compactFacts(q,[line,{...line,text:'The monthly allocation was 115.'}],[sample])?.quotes);
});
test('a dated role citation adds only the selected passage header',()=>{
  const text='For release on April 7, 2020\n\nThe coordinator was Amira Lee.';
  const docs=[{...sample,text}];
  const q='Who was the coordinator in 2020?';
  const line={source:1,line:1,text:'The coordinator was Amira Lee.',title:'Manual',format:'prose' as const};
  const answer=readLineSelection('{"lines":[1]}',[line],docs,undefined,q);
  assert.match(answer.text??'',/April 7, 2020/);
});
test('temporal questions allow paraphrased actions and amounts preserve tense',()=>{
  assert.ok(pdfSupport('Which month marked the return of passenger trains?',[
    {text:'The return of passenger trains was in June.'}]));
  assert.ok(!compactFacts('What was the allowance?',[{source:1,text:'The allowance is 160.'}],[sample])?.quotes);
});
test('a subject is not necessarily the actor in a question',()=>{
  assert.ok(pdfSupport('What does bundled delivery mean?', [{text:'Packages arrive in one shipment.'}]));
  assert.ok(pdfSupport('What interval does the paper recommend?', [{text:'Repeat every six weeks.'}]));
});

test('a trailing reason uses the same subject, separate questions still decompose',()=>{
  assert.equal(planDocumentQuestion('How do bees navigate and why?',[],'auto').requirements.length,0);
  assert.equal(planDocumentQuestion('Where do bees nest and what do they eat?',[],'auto').requirements.length,2);
});
test('an acronym needs its expansion and a passive pair needs the right source',()=>{
  assert.equal(pdfSupport('What does ABC stand for?', [{text:'CHAPTER ABOUT ABC 10'}]),false);
  assert.ok(pdfSupport('What does ABC stand for?', [{text:'Adaptive beam control (ABC) works here.'}]));
  const question = 'Which two coastal stations were closed?';
  const line = {source:1,text:'North and South were closed.'};
  assert.equal(pdfSupport(question,[line],[{...sample,text:'Inland stations. '+line.text}]),false);
  assert.ok(pdfSupport(question,[line],[{...sample,text:'Coastal stations. '+line.text}]));
});
test('priority must apply to the requested field',()=>{
  const q='If multiple route entries exist, which takes priority?';
  assert.ok(!pdfSupport(q,[{text:'The first hostname takes priority.'}]));
  assert.ok(pdfSupport(q,[{text:'The first route takes priority.'}]));
});
test('dated comparisons cite both source headers without borrowing dates',()=>{
  const q='Compare the 2021 targets.';
  const docs=['March','April'].map((month,i)=>({...sample,id:i+1,recordId:month,
    title:month,text:'For release on '+month+' 1, 2021\n\nThe target is '+(i+1)+' units.'}));
  const lines=docs.map(d=>({line:d.id,source:d.id,title:d.title,text:d.text.split('\n').at(-1)!,format:'prose' as const}));
  const selected=readLineSelection('{"lines":[1,2]}',lines,docs,undefined,q);
  assert.match(selected.text??'',/March 1, 2021/);
  assert.match(selected.text??'',/April 1, 2021/);
});
