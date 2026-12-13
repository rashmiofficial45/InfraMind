// Run inside the disposable staging container only, after the scored suite.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
const origin='http://127.0.0.1:3002/api';
assert.match(process.env.MONGODB_URI ?? '',/mongodb:\/\/im23-db-[a-z0-9]+:27017\/im23$/);
const login=await fetch(origin+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({email:process.env.INFRAMIND_ADMIN_EMAIL,password:process.env.INFRAMIND_ADMIN_PASSWORD})});
assert.ok(login.ok);
const headers={'Content-Type':'application/json',cookie:login.headers.get('set-cookie').split(';')[0]};
await login.body.cancel();
async function ask(label,question,mode) {
  const start=performance.now();
  const r=await fetch(origin+'/chat',{method:'POST',headers,body:JSON.stringify({question,mode,style:'auto'}),signal:AbortSignal.timeout(190000)});
  const done=(await r.text()).split('\n').filter(s=>s.startsWith('data: ')).map(s=>JSON.parse(s.slice(6))).find(s=>s.type==='done');
  console.log(JSON.stringify({label,status:r.status,ms:performance.now()-start,state:done?.state,calls:done?.execution.generations.length,tools:done?.execution.toolCalls,stages:done?.execution.stages}));
}
const slow=ask('complex','Why does the ocean look blue from a distance?', 'web');
await sleep(2500);
await Promise.all([slow,ask('clarify','Is it broken?','private'),ask('simple','What is a volcano?','web')]);
for (const label of ['first','repeat']) await ask(label,'How do geysers form?','web');
