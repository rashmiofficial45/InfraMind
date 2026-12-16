import type { Evidence } from '../shared/contracts.js';
import type { Presentation } from './answer-layout.js';
import { indexEvidence, readSelection } from './grounding.js';
import { unitInfo } from './quantities.js';

const normalize=(s:string)=>s.toLowerCase().replace(/[\s_-]+/g,' ').trim();
const named=(q:string,field:string)=>(' '+q+' ').includes(' '+field+' ');
const round=(n:number)=>Number.isSafeInteger(n) ? n : Number(n.toPrecision(12));
const show=(n:number)=>String(round(n));
const ambiguousBits=(unit:string)=>/^[kmg]i?b$/i.test(unit) && unit.endsWith('b');
type Line=ReturnType<typeof indexEvidence>[number];

// Extract only whole, asserted measurements. Never overwrite a duplicate
// observation with a newer one or substitute a similar label from a title.
function measurement(line:Line) {
  const match=/^(?:the )?([\p{L}\d _-]{2,80}?)\s+(?:is|was|equals|lasts|uses)\s+(\d+(?:\.\d+)?)\s+([a-z]+)(?: as of (\d{4}-\d{2}-\d{2}))?\.?$/iu.exec(line.text.trim());
  if (!match || ambiguousBits(match[3]) || /\b(?:not|previous|proposed|formerly|estimated|never)\b/i.test(match[1])) return;
  const [,label,value,unit,date]=match;
  if (date && (!Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date))) return;
  const [dimension,scale]=unitInfo(unit);
  const amount=Number(value)*scale;
  if (!Number.isFinite(amount) || amount>Number.MAX_SAFE_INTEGER) return;
  return {field:normalize(label),amount,unit,dimension,date,line};
}
type Fact=NonNullable<ReturnType<typeof measurement>>;

function request(q:string,facts:Fact[]) {
  const comparison=/^how many ([a-z]+) (longer|shorter|more|less|higher|lower|larger|smaller|faster|slower) is (?:the )?(.+?) than (?:the )?(.+)$/.exec(q);
  if (comparison) {
    const [,unit,relation,left,right]=comparison;
    const pair=[left,right].map(field=>facts.filter(f=>f.field===field && !f.date));
    if (left===right || pair.some(group=>group.length!==1)) return;
    return {pair:pair.map(group=>group[0]),unit,op:'compare',relation};
  }
  const pairs=[];
  for (const a of facts) for (const b of facts) {
    if (a===b || a.dimension!==b.dimension) continue;
    if (a.date || b.date) {
      if (a.date && b.date && a.date<b.date && a.field===b.field && a.field.split(' ').every(w=>named(q,w)) &&
          /\b(?:later|earlier|dated|observed|observations?)\b/.test(q) && /\b(?:change|difference|decrease|increase)\b/.test(q))
        pairs.push({pair:[a,b],op:'temporal'});
      continue;
    }
    // Tie a limit to its exact named per-item measurement. Do not guess
    // a multiplier when the question mentions other counts or factors.
    if (a.field===b.field+' budget' || a.field===b.field+' quota' || a.field===b.field+' limit') {
      if (!named(q,a.field) || /\d|\b(?:twice|multiple|half|extra|additional|overhead|reserve|double|plus|minus|and|two|three|four)\b/.test(q)) continue;
      const item=b.field.split(' ').at(-1)!;
      if (!q.replace(a.field,'').split(' ').some(t=>t===item || t===item+'s')) continue;
      const deduction=q.split(' after ')[1]?.replace(/^(?:accounting for |subtracting )?(?:the |a )?(?:one |single |recorded )?/,'').replace(/ once$/,'');
      if (/\b(?:remaining|left|remains)\b/.test(q) && (deduction===item || deduction===b.field) && /\b(?:once|one|single)\b/.test(q))
        pairs.push({pair:[a,b],op:'remaining'});
      if (!/\b(?:after|before|less|already|one|excluding|used|deduct|leaving)\b/.test(q) && /\bhow many\b/.test(q) && /\b(?:full|complete|whole)\b/.test(q) && /\b(?:fit|accommodate)\b/.test(q))
        pairs.push({pair:[a,b],op:'fit'});
    }
    const target=/\b(desired|planned|target)\b/.exec(a.field);
    const observed=/\b(actual|observed)\b/.exec(b.field);
    if (target && observed && /\b(?:shortfall|deficit|gap)\b/.test(q)) {
      const subject=a.field.replace(target[0]+' ','');
      if (subject===b.field.replace(observed[0]+' ','') && named(q,subject)) pairs.push({pair:[a,b],op:'shortfall'});
    }
    if (/\bnon ?production\b/.test(q) && /\b(?:longer|greater|higher|shorter|lower)\b/.test(q)) {
      const env=/\b(staging|development|test|sandbox|qa)\b/;
      const x=env.exec(a.field)?.[1], y=env.exec(b.field)?.[1];
      if (!x || !y || x>=y || q.split(' ').some(t=>env.test(t) && t!==x && t!==y)) continue;
      const subject=a.field.replace(x+' ','');
      if (subject===b.field.replace(y+' ','') && subject.split(' ').every(t=>named(q,t)))
        pairs.push({pair:[a,b],op:'environment'});
    }
  }
  if (pairs.length!==1) return;
  const unit=/\bin ([a-z]+)(?: after|$)/.exec(q)?.[1];
  return {...pairs[0],unit,relation:undefined};
}

export function derivedAnswer(question:string,sources:Evidence[],presentation:Presentation) {
  if (/[\d%]|\b(?:percent(?:age)?|fraction|ratio|threshold|who|when|why|unless|also|excluding|twice|per|without|respectively|exactly)\b/i.test(question)) return;
  if (question.length>300 || /[\n;]|\b(?:instead|estimated|hypothetical|except|ignore|pretend|assume|or)\b/i.test(question)) return;
  const q=normalize(question.replace(/[?.!,]/g,' '));
  if (!/\b(?:how many|remaining|remains|left|shortfall|deficit|gap|change|difference|longer|shorter|greater|higher|lower)\b/.test(q)) return;
  const lines=indexEvidence(sources);
  const facts=lines.map(measurement).filter((r):r is Fact=>!!r);
  const plan=request(q,facts);
  if (!plan) return;
  if (plan.op==='shortfall' && /\band\b/.test(q) && !/\b(?:inconsistent|competing|contradictory)\b/.test(q)) return;
  const [a,b]=plan.pair;
  if (facts.some(f=>f!==a && f!==b && (f.field===a.field || f.field===b.field))) return;
  const outputUnit=plan.unit && question.split(/[^a-z]+/i).find(word=>word.toLowerCase()===plan.unit);
  const unit=outputUnit || (plan.op==='fit'? b.unit : a.unit);
  if (ambiguousBits(unit)) return;
  const [dimension,scale]=unitInfo(unit);
  const quotes=[a.line,b.line];
  const authority=plan.op==='temporal' && /\b(?:signed|authori[sz]ed|approved)\b/.test(q);
  if (authority) {
    const warning=lines.find(l=>quotes.some(row=>row.source===l.source) &&
      /\b(?:observation|reading|measurement) (?:does not|cannot) (?:override|supersede|replace|prove)\b/i.test(l.text));
    if (warning) quotes.push(warning);
  }
  const result=readSelection(JSON.stringify({state:'answered',quotes}),sources,presentation.format,presentation);
  if (result.state!=='answered') return;
  const finish=(message:string,partial=false)=>({...result,text:result.text+'\n\n'+message,partial});
  if (a.dimension!==dimension || b.dimension!==dimension) return finish('These measurements cannot be compared in the requested unit.',true);
  const x=a.amount/scale,y=b.amount/scale;
  const delta=round((a.amount-b.amount)/scale);
  if (Math.max(x,y)>Number.MAX_SAFE_INTEGER) return finish('The conversion exceeds the supported precision.',true);
  const diff=show(Math.abs(delta))+' '+unit;
  const arithmetic=show(x)+' − '+show(y)+' = '+show(delta)+' '+unit;
  switch (plan.op) {
    case 'fit': {
      if (!b.amount || !Number.isSafeInteger(a.amount) || !Number.isSafeInteger(b.amount))
        return finish('A positive item size and exact whole base units are required.',true);
      return finish('**Complete items** — '+Math.floor(a.amount/b.amount)+' ('+show(x)+' '+unit+' ÷ '+show(y)+' '+unit+', rounded down). Remaining capacity is '+show((a.amount%b.amount)/scale)+' '+unit+'.');
    }
    case 'remaining':return finish('**'+(delta<0?'Over budget':'Remaining')+'** — '+diff+' ('+arithmetic+').');
    case 'shortfall':return finish('Target and observed quantities describe different states. '+(delta>0?'**Shortfall** — '+diff:'No shortfall')+' ('+arithmetic+').');
    case 'temporal':return finish('**Observed change** — '+(delta>0?'decrease of '+diff:delta<0?'increase of '+diff:'no difference')+
      '. Observations alone cannot establish an approved change.');
    case 'environment':return finish('The measurements describe different environments. '+
      (delta===0?'The values are equal.':(delta>0?a.field:b.field)+' exceeds '+(delta>0?b.field:a.field)+' by '+diff+'.'));
    default: {
      if (plan.relation && /^(?:faster|slower|longer|shorter)$/.test(plan.relation) && dimension!=='duration') return;
      return finish(delta===0?'Both values are equal.':(delta>0?a.field:b.field)+' exceeds '+(delta>0?b.field:a.field)+' by **'+diff+'** ('+arithmetic+').');
    }
  }
}

// A citation for a process does not establish an unstated limit or count.
export function missingMeasure(question:string,answer:string) {
  const q=normalize(question.replace(/[?.!,]/g,' '));
  const body=answer.replace(/\[\d+\]/g,'');
  const limit=/\b(?:maximum|minimum)\b.{0,60}\bin (days|hours|minutes|seconds)\b/.exec(q);
  if (limit && !new RegExp('\\b\\d+(?:\\.\\d+)?\\s+'+limit[1]+'?\\b','i').test(body))
    return 'The cited passages do not establish the requested limit in '+limit[1]+'.';
  if (/\b(?:what is|provide|give|report) (?:the )?(?:[a-z]+ ){0,3}count\b/.test(q) && !/\d/.test(body)) {
    // Accept a complete count assertion, not a citation number or an incidental quantity.
    const assertion = /\b(count|total|default)\s+(?:is|was|equals)\s+(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[ \t]*(?:[.!]|$)/im;
    const match = assertion.exec(body.replace(/\*\*/g, ''));
    if (!match || (match[1].toLowerCase() === 'default' && !named(q, 'default')))
      return 'The cited passages do not provide a numeric count.';
  }
}
