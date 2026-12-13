// Run only inside a network-isolated Oracle benchmark container alongside a
// disposable Ollama instance. Never unload a model on the application service.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { lineInstructions, lineFormat } from '../../dist-server/server/grounding.js';

assert.equal(process.env.INFRAMIND_ISOLATED_SELECTOR, 'yes');
assert.deepEqual((await readFile('/proc/net/dev','utf8')).trim().split('\n').slice(2).map(l=>l.split(':')[0].trim()),['lo']);
const url='http://127.0.0.1:11434/api/chat';
const model='qwen3.5:4b-q4_K_M';
const tasks=[
  ['fact','Who operates Birch?', ['Birch is operated by Echo.', 'Oak is owned by Lilac.'],[1]],
  ['document','Which team reviews Aspen and what is the retry policy?', ['Fern reviews Aspen.', 'Birch retries once.', 'Aspen permits two retries.'],[1,3]],
  ['comparison','Compare the uses of a thermometer and a barometer.', ['Thermometers measure temperature.', 'A compass indicates direction.', 'Barometers measure atmospheric pressure.'],[1,3]],
  ['mixed','Report our service owner and the public definition of a queue.', ['Private: Cedar is owned by Jay.', 'Public: a queue holds items waiting for processing.', 'A package contains code.'],[1,2]],
  ['plan','Which operations are needed to sum two document values?', ['Retrieve both operands.', 'Fetch a city map.', 'Add values in common units.'],[1,3]],
  ['long','What action restores Skylark?', [...Array.from({length:44},(_,i)=>'Historical activity '+i+' describes an unrelated nightly audit event for training clusters.'),'To restore Skylark, reopen the gate after the health check.'],[45]],
  ['follow','When does it deploy? Previous topic: Maple owner.', ['Maple deploys on Mondays.', 'Oak deploys on Wednesdays.', 'Maple is owned by Cloud.'],[1]],
];
const defaults=[4096,2,256,false];
for(const [ctx,threads,cap,think,subset,batch=512] of [
  [...defaults,tasks],[2048,2,256,false,tasks.slice(1,3)],
  [4096,1,256,false,tasks.slice(1,3)],[4096,2,64,false,tasks.slice(1,3)],[4096,2,256,true,tasks.slice(1,3)], [4096,2,256,false,tasks.slice(1,3),128]
]){
  for(const [i,[kind,question,lines,expected]] of subset.entries()){
    const start=performance.now();
    const r=await fetch(url,{method:'POST',signal:AbortSignal.timeout(200000),body:JSON.stringify({
      model,stream:false,think,keep_alive:'30m',format:lineFormat,
      options:{num_batch:batch,num_ctx:ctx,num_thread:threads,num_predict:cap,temperature:0},
      messages:[{role:'system',content:lineInstructions},{role:'user',content:'Question: '+JSON.stringify(question)+'\nEvidence lines:\n'+lines.map((l,j)=>(j+1)+'. '+JSON.stringify(l)).join('\n')}]
    })});
    assert(r.ok);
    const b=await r.json();
    let ids;
    try{ids=JSON.parse(b.message.content).lines;}catch{}
    console.log(JSON.stringify({kind,ctx,threads,cap,think,batch,unloaded:i===0,correct:JSON.stringify(ids)===JSON.stringify(expected),
      ms:performance.now()-start,load:b.load_duration/1e6,prompt:b.prompt_eval_count,eval:b.prompt_eval_duration/1e6,
      tokens:b.eval_count,gen:b.eval_duration/1e6,stop:b.done_reason}));
  }
  if (subset === tasks) {
    for (const [path,body] of [
      ['embed',{model:'qwen3-embedding:0.6b',input:'What is the location of the archive?',keep_alive:'30m'}],
      ['chat',{model,think:false,stream:false,format:lineFormat,options:{num_ctx:ctx,num_thread:threads,num_predict:cap,temperature:0},
        messages:[{role:'system',content:lineInstructions},{role:'user',content:'Who owns the vault? 1. Mars owns it. 2. Venus owns the vault.'}]}]
    ]) {
      const start=performance.now();
      const result=await fetch(url.replace('/chat','/'+path),{method:'POST',signal:AbortSignal.timeout(180000),body:JSON.stringify(body)});
      assert(result.ok);
      const b=await result.json();
      const ps=await (await fetch(url.replace('/chat','/ps'))).json();
      console.log(JSON.stringify({kind:'switch-'+path,ms:performance.now()-start,load:b.load_duration/1e6,resident:ps.models.map(m=>m.name)}));
    }
    const unload=await fetch(url,{method:'POST',body:JSON.stringify({model:'qwen3-embedding:0.6b',keep_alive:0,messages:[]})});
    await unload.body.cancel();
  }
  const response=await fetch(url,{method:'POST',body:JSON.stringify({model,keep_alive:0,messages:[]})});
  assert(response.ok);
  await response.body.cancel();
  await delay(3500);
}
