import test from 'node:test';import assert from 'node:assert/strict';import {chunkText,cosine,rank,evidencePrompt} from './rag.js';
test('chunk overlap and empty input',()=>{assert.deepEqual(chunkText('a b c d e',3,1),['a b c','c d e']);assert.deepEqual(chunkText(' '),[]);assert.throws(()=>chunkText('a',3,3));});
test('cosine similarity and invalid dimensions',()=>{assert.equal(cosine([1,0],[1,0]),1);assert.equal(cosine([1,0],[0,1]),0);assert.equal(cosine([1],[1,2]),-1);});
test('relevant evidence ranks first and unrelated evidence is omitted',()=>{const c=[{title:'Disk',text:'disk capacity',embedding:[0,1]},{title:'CPU',text:'cpu utilization',embedding:[1,0]}];assert.equal(rank('CPU utilization',[1,0],c)[0].title,'CPU');assert.equal(rank('CPU utilization',[1,0],c).length,1);});
test('prompt includes bounded numbered evidence',()=>{assert.match(evidencePrompt('why?', [{title:'CPU',part:1,text:'check top'}]),/\[1\] CPU/);});
test('fractional overlap is rejected',()=>{assert.throws(()=>chunkText('a b c d',3,.5),/Invalid chunk/);});
test('hybrid matching ignores invalid vectors even when keywords match',()=>{
  const chunks=[{title:'CPU',text:'cpu load',embedding:[1]},{title:'CPU',text:'cpu load',embedding:[NaN,0]}];
  assert.deepEqual(rank('CPU load',[1,0],chunks),[]);
});
test('weak semantic similarity and one generic term do not create evidence for an unrelated query', () => {
  const evidence = [{ title: 'Proxy logs', text: 'Record the request timestamp.', embedding: [0.35, Math.sqrt(1 - 0.35 ** 2)] }];
  for (const strategy of ['semantic', 'keyword', 'hybrid'] as const) {
    assert.deepEqual(rank('Where do I submit a vacation request?', [1, 0], evidence, 4, strategy), []);
  }
  assert.equal(rank('timestamp', [], evidence, 4, 'keyword').length, 1);
});
