import {readFileSync,existsSync} from 'node:fs'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import mongoose from 'mongoose'
import {setTimeout as sleep} from 'node:timers/promises'
import {createApp} from '../dist-server/server/app.js'
import {bootstrapAdmin} from '../dist-server/server/auth.js'
import {readConfig} from '../dist-server/server/config.js'
import {SpaceChunk,SpaceFile} from '../dist-server/server/models.js'
const base=process.env.OLLAMA_URL
if(base!=='http://inframind-ollama-1:11434'||process.platform!=='linux')throw Error('Oracle staging only')
const config=readConfig({OLLAMA_URL:base,KEEP_ALIVE:'30m'})
const log=x=>console.log('RESULT '+JSON.stringify(x))
await mongoose.connect('mongodb://127.0.0.1:27930/im30_eval',{serverSelectionTimeoutMS:5000})
const email='testing@inframind.example',password=randomUUID()
await bootstrapAdmin({INFRAMIND_ADMIN_EMAIL:email,INFRAMIND_ADMIN_PASSWORD:password})
const server=createApp(config).listen(0,'127.0.0.1')
await once(server,'listening')
let cookie=''
async function post(path,data){
 const form=data instanceof FormData
 const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:'POST',body:form?data:JSON.stringify(data),headers:{cookie,...(!form&&{'Content-Type':'application/json'})},signal:AbortSignal.timeout(1800000)})
 if(r.status===429){await r.text();await sleep(61000);return post(path,data)}
 if(!r.ok)throw Error(r.status+' '+(await r.text()).slice(0,140))
 if(path==='auth/login')cookie=r.headers.get('set-cookie').split(';')[0]
 if(path!=='chat')return r.json()
 const stream=await r.text()
 const frames=stream.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)))
 const last=frames.at(-1)
 if(last?.type!=='done')throw Error('stream '+last?.type)
 const sources=frames.find(x=>x.type==='sources')?.sources??[]
 return {answer:last.answer,state:last.state,conversationId:last.conversationId,
  streamOK:frames.filter(x=>x.type==='token').map(x=>x.text).join('')===last.answer,
  retrieved:sources.map(s=>s.title),model:last.execution?.model,
  citations:last.citations.map(c=>{
    const s=last.sources.find(x=>x.id===c.sourceId)
    return {title:s?.title,page:s?.page,section:s?.section,marker:last.answer.slice(c.at).startsWith('['+c.sourceId+']'),
      quotes:c.ranges.map(r=>s.text.slice(r.start,r.end))}
  })}
}
try{
 await post('auth/login',{email,password})
 const spaceId=(await post('spaces',{name:'Public documents'}))._id
 const ids={}
 const cases=JSON.parse(readFileSync('lab/cases.json'))
 for(const name of new Set(cases.flatMap(([key])=>key.split(',')))){
 const start=Date.now()
 try{
 const data=readFileSync('/pdf/'+name+'.pdf')
 const body=new FormData()
 body.set('file',new Blob([data],{type:'application/pdf'}),name+'.pdf')
 const x=await post('spaces/'+spaceId+'/files',body)
 ids[name]=x._id
 const ms=Date.now()-start
 const chunks=await SpaceChunk.find({documentId:x._id}).select('page section text').lean()
 log({type:'file',name,ms,parts:x.parts,pages:x.pages,bytes:data.length,missed:x.unindexedPages,
 mapped:new Set(chunks.map(c=>c.page)).size,sections:chunks.filter(c=>c.section).length,
 tables:chunks.filter(c=>/\|\s*---/.test(c.text)).length,
 samples:chunks.flatMap(c=>c.text.split('\n').filter(l=>/total net sales|gross margin|operating income|net income|total assets|total liabilities/i.test(l))).slice(0,12)})
 }catch(e){log({type:'file',name,error:e.message,ms:Date.now()-start})}
 }
 let prior
 for(const [i,[name,question]] of cases.entries()){
 const start=Date.now()
 const fileId=ids[name]
 const id=i+1
 if(!fileId&&!name.includes(',')){log({type:'case',id,error:'unindexed'});continue}
 try{
 const x=await post('chat',{spaceId,fileId,question,mode:'private',conversationId:[5,12].includes(id)?prior:undefined})
 prior=x.conversationId
 delete x.conversationId
 log({type:'case',id,...x,ms:Date.now()-start})
 }catch(e){prior=undefined;log({type:'case',id,error:e.message,ms:Date.now()-start})}
 }
 log({type:'storage',size:(await mongoose.connection.db.stats()).dataSize})
}finally{server.close();await mongoose.disconnect()}
