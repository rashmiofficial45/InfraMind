// Supplemental only. Never run during a scored suite. No lifecycle requests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

assert.match(process.env.MONGODB_URI ?? '', /^mongodb:\/\/im24-db-[a-z0-9]+:27017\/im24$/);
assert.equal(process.env.HOST, '127.0.0.1');
assert.equal(process.env.PORT, '3002');
const root = 'http://127.0.0.1:3002/api';
const headers = {'Content-Type':'application/json'};
async function post(path,body) {
  const response = await fetch(root+path,{method:'POST',redirect:'error',headers,body:JSON.stringify(body),
    signal:AbortSignal.timeout(240000)});
  assert.ok(response.ok, 'HTTP '+response.status);
  return response;
}
const login=await post('/auth/login',{email:process.env.INFRAMIND_ADMIN_EMAIL,password:process.env.INFRAMIND_ADMIN_PASSWORD});
headers.cookie=login.headers.get('set-cookie').split(';')[0];
await login.body.cancel();
async function ask(label,question,mode='web') {
  const start=performance.now();
  const response=await post('/chat',{question,mode,style:'auto'});
  const done=(await response.text()).split('\n').filter(s=>s.startsWith('data: ')).map(s=>JSON.parse(s.slice(6))).find(s=>s.type==='done');
  assert.ok(done?.execution, 'Missing completion');
  const {stages,generations,firstTextMs,toolCalls}=done.execution;
  console.log(JSON.stringify({label,ms:performance.now()-start,state:done.state,firstTextMs,toolCalls,stages,generations}));
  return done.answer;
}
const slow=ask('complex','Why does the ocean look blue from a distance?');
await delay(2500);
await Promise.all([slow,ask('clarify','Is it broken?','private'),ask('simple','What is a volcano?')]);

// Start with a fresh app or wait beyond the 120 s public article TTL after
// the last use of these topics. Provider/network and OS caches are uncontrolled.
const cases=JSON.parse(await readFile('evaluation/refinement/cases.json','utf8')).slice(8);
const previous=new Map();
for (const pass of ['initial','repeat']) {
  for (const {id,question} of cases) {
    const answer=await ask(pass+'-'+id,question);
    if (previous.has(id)) assert.equal(answer===previous.get(id),true,'Changed answer on repeat '+id);
    else previous.set(id,answer);
  }
}
