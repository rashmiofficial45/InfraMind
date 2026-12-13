import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { tasks, request, digest, grade } from './probes.mjs';

const [model, mode='all'] = process.argv.slice(2);
assert(model && /^[a-z0-9_.-]+:[a-z0-9_.-]+$/i.test(model) && !/cloud/i.test(model), 'Specify one installed local model tag.');
assert(['all', 'describe', 'paired'].includes(mode));
if (mode === 'describe') {
  for (const task of tasks) console.log(JSON.stringify({id:task.id,condition:task.condition,body:request(task)}));
  process.exit(0);
}

assert(process.platform === 'linux' && process.arch === 'arm64', 'Run on Oracle ARM staging only.');
const shared = process.env.INFRAMIND_STAGING_CONTROL === 'resident-4b';
if (shared) {
  assert.equal(model,'qwen3.5:4b-q4_K_M');
  assert.equal(process.env.OLLAMA_URL,'http://inframind-ollama-1:11434');
} else {
  assert.equal(process.env.INFRAMIND_ISOLATED_SELECTOR,'yes');
  const devices = (await readFile('/proc/net/dev','utf8')).trim().split('\n').slice(2);
  assert.deepEqual(devices.map(x=>x.split(':')[0].trim()),['lo'], 'Isolate any other model on loopback only.');
}
const api = shared ? 'http://inframind-ollama-1:11434/api/' : 'http://127.0.0.1:11434/api/';
const matches = row => row.name === model || row.model === model;
async function list(path) {
  const reply = await fetch(api+path, { redirect:'error', signal:AbortSignal.timeout(10000) });
  assert(reply.ok, 'Ollama inventory unavailable');
  return (await reply.json()).models;
}
const installed = (await list('tags')).find(matches);
assert(installed && !installed.remote_model && !installed.remote_host, 'Requested model must be installed locally.');
const duration = ns => Number.isFinite(ns) && ns >= 0 ? ns/1e6 : null;
const rate = (n,ns) => ns > 0 && Number.isFinite(n) ? n*1e9/ns : null;
const suite = mode === 'paired' ? tasks.filter(t=>t.condition !== 'probe') : tasks;
for (const [index,task] of suite.entries()) {
  const active = await list('ps');
  const loaded = active.some(matches);
  if (shared) assert(loaded, 'Stop when the shared 4B is no longer resident.');
  const payload = request(task);
  const body = JSON.stringify({model,...payload});
  const start = performance.now();
  const reply = await fetch(api+'chat',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(200000),
    headers:{'Content-Type':'application/json'}});
  assert(reply.ok && reply.body, 'Ollama HTTP '+reply.status);
  let raw='', firstTokenMs=null, final;
  for await (const line of createInterface({input:Readable.fromWeb(reply.body),crlfDelay:Infinity})) {
    if (!line.trim()) continue;
    const frame=JSON.parse(line);
    assert(!frame.error,'Ollama returned an error');
    if (frame.message?.content) {
      firstTokenMs ??= performance.now()-start;
      raw += frame.message.content;
    }
    if (frame.done) final=frame;
  }
  const ms=performance.now()-start;
  assert(final,'Incomplete Ollama response');
  const {id,condition,category}=task;
  console.log(JSON.stringify({model,modelDigest:installed.digest,index,id,condition,category,
    requestSha256:digest(payload),loaded,residentCount:active.length,lines:task.lines.length,
    ...grade(task,raw,final.done_reason), ms,firstTokenMs,
    load:duration(final.load_duration),prompt:final.prompt_eval_count,eval:duration(final.prompt_eval_duration),
    tokens:final.eval_count,gen:duration(final.eval_duration),serverMs:duration(final.total_duration),
    promptTps:rate(final.prompt_eval_count,final.prompt_eval_duration),generationTps:rate(final.eval_count,final.eval_duration),
    stop:final.done_reason}));
}
