// Oracle-only single-slot probe. Use a separate, initially empty runner on
// loopback with only the two installed models mounted read-only.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {request, tasks, grade} from './probes.mjs';

assert.equal(process.platform,'linux');
assert.equal(process.arch,'arm64');
assert.equal(process.env.INFRAMIND_ISOLATED_SELECTOR,'yes');
assert.deepEqual((await readFile('/proc/net/dev','utf8')).trim().split('\n').slice(2).map(l=>l.split(':')[0].trim()),['lo']);
const chat='qwen3.5:4b-q4_K_M', embed='qwen3-embedding:0.6b';
const api='http://127.0.0.1:11434/api/';
async function call(method,body) {
  const r=await fetch(api+method,{redirect:'error',signal:AbortSignal.timeout(180000),
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
  assert(r.ok,'Ollama status '+r.status);
  return r.json();
}
const resident=async()=> (await call('ps')).models.map(r=>({model:r.model,bytes:r.size,context:r.context_length,
  secondsRemaining:Math.round((Date.parse(r.expires_at)-Date.now())/1000)}));
assert.equal((await resident()).length,0);
const ns=n=>Number.isFinite(n)?n/1e6:null;
async function run(label,task,overrides={}) {
  const before=await resident();
  const isEmbed=label.startsWith('embed');
  const body=isEmbed ? {model:embed,input:[label+' Public research relies on relevant evidence.']} :
    task ? {model:chat,...request(task)} : {model:chat,messages:[],options:{num_ctx:4096}};
  const start=performance.now();
  const out=await call(isEmbed?'embed':'chat',{...body,keep_alive:'30m',stream:false,
    ...(!isEmbed ? {options:{...body.options,...overrides}} : {})});
  const ms=performance.now()-start;
  console.log(JSON.stringify({label,before,after:await resident(),ms,load:ns(out.load_duration),
    eval:ns(out.prompt_eval_duration),prompt:out.prompt_eval_count,tokens:out.eval_count,gen:ns(out.eval_duration),
    ...(task?{task:task.id,correct:grade(task,out.message.content,out.done_reason).correct,overrides}:{})}));
}
await run('preload');
await run('after-preload',tasks[1]);
await run('embed-first');
await run('after-embedding',tasks[3]);
await run('embed-varied');
await run('after-switch',tasks[5]);
await run('prefix-repeat',tasks[5]);
// Alternate order and record reloads. Compare only requests with matched
// evaluated token counts. This is a sensitivity check, not a capacity test.
for (const [task,order] of [[tasks[7],[128,512]],[tasks[9],[512,128]]]) {
  for (const batch of order) await run('batch-'+batch,task,{num_thread:2,num_batch:batch});
}
