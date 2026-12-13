// Offline microbenchmark. This tests dispatch, not the correctness of answers.
import { readFile } from 'node:fs/promises';
import { executionPlan, planDocumentQuestion } from '../../dist-server/server/chat-plan.js';
import { publicLookup } from '../../dist-server/shared/lookup.js';
import { webPlan } from '../../dist-server/server/web-plan.js';
const cases = JSON.parse(await readFile(new URL('./cases.json',import.meta.url)));
const durations=[];
let correct=0;
for(let round=0;round<20;round++){
  const histories=new Map();
  for(const {question,group,mode,id} of cases){
    const history=histories.get(group)??[];
    const start=performance.now();
    const plan=executionPlan(question,mode);
    const call=plan.mixed?plan.external:publicLookup(question,mode);
    if(call?.kind==='web') webPlan(call.query,plan.mixed);
    if(mode!=='web') planDocumentQuestion(plan.document,history,'auto');
    durations.push(performance.now()-start);
    history.push(question);
    histories.set(group,history);
    if(!round){
      const route=plan.mixed?'mixed-'+call?.kind:call?.kind??'private';
      const wanted=id.startsWith('W')?'web':id.startsWith('M')?(question.includes('; location:')?'mixed-location':'mixed-web'):'private';
      if(route===wanted) correct++;
    }
  }
}
durations.sort((a,b)=>a-b);
console.log(JSON.stringify({cases:cases.length,correct,runs:durations.length,ms:[.5,.9,.95].map(p=>durations[Math.ceil(p*durations.length)-1])}));
