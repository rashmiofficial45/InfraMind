import test from 'node:test';import assert from 'node:assert/strict';import {chunkRunbook,chunkText,cosine,rank,evidencePrompt} from './rag.js';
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

test('unbroken machine-generated log records cannot create unbounded passages', () => {
  const chunks = chunkText('x'.repeat(30_000));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 1600));
});

test('runbook chunks keep native Markdown headings, lists, tables, and indentation', () => {
  const text = [
    '# Proxy runbook', '## Checks', '', '- Review logs', '  - Inspect the latest request', '',
    '- [ ] Record the timestamp', '- [x] Confirm the upstream', '', '1. Check the routes', '2. Escalate', '',
    '| Symptom | Action |', '| --- | --- |', '| 502 | Check upstream |', '', '```sh', '  check proxy', '```',
  ].join('\n');
  assert.deepEqual(chunkRunbook(text.replaceAll('\n', '\r\n')), [text]);
  assert.deepEqual(chunkRunbook('  '), []);
  assert.deepEqual(chunkRunbook('Simple text.'), chunkText('Simple text.'));
});

test('large checklists split between complete items within the passage budget', () => {
  const items = Array.from({ length: 50 }, (_, index) => `- [ ] Check service ${index} and record the result.`);
  const chunks = chunkRunbook(items.join('\n'));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 1600 && chunk.split(/\s+/).length <= 180));
  assert.deepEqual(chunks.join('\n').split('\n'), items);
  assert.ok(chunkRunbook(`# Log\n\n${'🐛'.repeat(3000)}`).every(chunk => chunk.length <= 1600
    && !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(chunk)));
});

test('each oversized comparison table and fenced command excerpt retains its Markdown wrapper', () => {
  const header = '| Host | Action |\n| --- | --- |\n';
  const rows = Array.from({ length: 60 }, (_, index) => `| ${index} | Check service logs and record the latest result |`);
  const tables = chunkRunbook(header + rows.join('\n'));
  assert.ok(tables.length > 1);
  assert.ok(tables.every(table => table.startsWith(header) && table.length <= 1600));
  assert.deepEqual(tables.flatMap(table => table.slice(header.length).split('\n')), rows);

  const commands = Array.from({ length: 80 }, (_, index) => `  show service ${index} --format=json`);
  const snippets = chunkRunbook(`\`\`\`sh\n${commands.join('\n')}\n\`\`\``);
  assert.ok(snippets.length > 1);
  assert.ok(snippets.every(snippet => snippet.startsWith('```sh\n') && snippet.endsWith('\n```') && snippet.length <= 1600));
  assert.deepEqual(snippets.flatMap(snippet => snippet.split('\n').slice(1, -1)), commands);
});

test('a new section heading moves with its checklist when a previous section fills a chunk', () => {
  const introduction = `# Previous section\n\n${'longword '.repeat(170).trim()}`;
  const checklist = '## Next section\n\n- [ ] Review the service recovery steps and record what happened.';
  assert.deepEqual(chunkRunbook(`${introduction}\n\n${checklist}`), [introduction, checklist]);
});

test('a named owner can be stated in passive voice in two different registers',async()=>{
  const {disagreement}=await import('./disagreement.js');
  const {planEvidence,readLineSelection}=await import('./grounding.js');
  const query='Who owns Sable queue?';
  const chunks=[
    'Version 3. Sable queue is owned by Iris team.',
    'The Sable queue owner is Garnet team.',
    'East Sable queue is owned by Lime team.',
    'The Sable queue has a capacity of 14.',
    'Sable queues are reviewed weekly.',
  ].map((text,index)=>({text,title:'Register '+index,recordId:String(index),part:1,kind:'document' as const,embedding:[0,1]}));
  const sources=rank(query,[1,0],chunks).map((x,i)=>({...x,id:i+1}));
  assert.deepEqual(sources.filter(x=>x.keyword===1).map(x=>x.recordId),['0','1']);
  assert.equal(rank(query,[1,0],chunks,4,'semantic').length,0);
  assert.equal(rank('Who owns Sable?',[1,0],chunks).length,0);
  assert.equal(rank(query,[1,0],[{...chunks[0],embedding:[0]}]).length,0);
  const plan=planEvidence(sources,query,query);
  const conflict=disagreement(query,plan.lines);
  assert.equal(conflict?.resolved,false);
  const result=readLineSelection(JSON.stringify({lines:conflict!.ids}),plan.lines,sources,undefined,query);
  assert.equal(result.state,'answered');
  assert.equal(result.citations?.length,2);
});

test('short and long keyword queries count each exact non-stopword once', () => {
  const passage = { title: 'Archive', text: 'archive archive restore backups cache quota disk volume' };
  for (const length of [8, 9]) {
    const terms = 'archive restore backups cache quota disk volume backup index'.split(' ').slice(0, length);
    const [hit] = rank('How do I restore ' + terms.join(' '), [], [passage], 1, 'keyword');
    assert.equal(hit.keyword, 7 / length);
  }
});
