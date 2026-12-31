// Operator Mac only. Start after the approved SSH forward and independent traffic monitor are ready.
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
const chat='qwen3.5:4b-q4_K_M', embed='qwen3-embedding:0.6b';
const pins={
  [chat]:'0bfd9b30a103a15f8293afaf1846a5073890afad5248553f3ea978626372c586',
  [embed]:'ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d'
};
const upstream='http://127.0.0.1:14134';
function fields(o,keys){return o && typeof o==='object' && Object.keys(o).every(k=>keys.includes(k))}
export function permit(path,b){
  if(b?.keep_alive!=='-1m')return false;
  if(path==='/api/embed')return fields(b,['model','keep_alive','input','truncate']) && b.model===embed &&
    b.truncate===false && Array.isArray(b.input) && b.input.length>0 && b.input.every(s=>typeof s==='string' && s.trim());
  if(b.model!==chat || b.stream!==true || b.think!==false ||
    !fields(b.options,['num_ctx','temperature','num_predict']) || b.options.num_ctx!==4096 ||
    b.options.temperature!==0 || !Number.isInteger(b.options.num_predict) || b.options.num_predict<1 || b.options.num_predict>256)return false;
  const common=['model','stream','think','keep_alive','options'];
  if(path==='/api/chat')return fields(b,[...common,'messages','format']) && Array.isArray(b.messages) && b.messages.length>0 &&
    b.messages.every(m=>fields(m,['role','content']) && ['system','assistant','user'].includes(m.role) && typeof m.content==='string' && m.content.trim());
  return path==='/api/generate' && fields(b,[...common,'raw','prompt']) && b.raw===true && typeof b.prompt==='string' && !!b.prompt.trim();
}
function quiet(){
  try{
    const state=JSON.parse(readFileSync(process.env.RC_MONITOR_FILE,'utf8'));
    const age=Date.now()-state.at;
    return age>=0 && age<5000 && state.safe===true && state.productionActive===0 && state.queue===0;
  }catch{return false}
}
async function resident(signal){
  const r=await fetch(upstream+'/api/ps',{signal,redirect:'error'});
  const models=(await r.json()).models;
  return r.ok && models.length===2 && Object.entries(pins).every(([name,digest])=>models.some(m=>
    m.name===name && m.digest===digest && m.context_length===4096 && Date.parse(m.expires_at)>Date.now()+86400000));
}
let busy=false;
export const guard=http.createServer(async(req,res)=>{
  if(req.method==='GET' && req.url==='/gate-ready'){
    res.end(quiet()?'ready':'halt');
    return;
  }
  const tags=req.method==='GET' && req.url==='/api/tags';
  const deny=code=>{res.writeHead(code,{'Retry-After':'5'});res.end()};
  if(!tags && req.method!=='POST')return deny(403);
  if(busy)return deny(429);
  busy=true;
  const control=new AbortController();
  const signal=AbortSignal.any([control.signal,AbortSignal.timeout(185000)]);
  res.on('close',()=>control.abort());
  const timer=setInterval(()=>{if(!quiet())control.abort()},500);
  try{
    let body;
    if(!tags){
      let raw='';
      for await(const chunk of req.setEncoding('utf8')){raw+=chunk;if(raw.length>524288)return deny(413)}
      const b=JSON.parse(raw);
      if(!permit(req.url,b))return deny(403);
      body=JSON.stringify(b);
    }
    if(!quiet() || !await resident(signal) || !quiet())return deny(503);
    const reply=await fetch(upstream+req.url,{signal,method:req.method,body,redirect:'error',headers:{'content-type':'application/json'}});
    res.writeHead(reply.status,{'content-type':reply.headers.get('content-type')||'application/json'});
    await pipeline(Readable.fromWeb(reply.body),res);
  }catch{if(!res.headersSent)deny(503);else res.destroy()}
  finally{clearInterval(timer);busy=false}
});
if(process.argv[1]===import.meta.filename)guard.listen(14135,'127.0.0.1');
