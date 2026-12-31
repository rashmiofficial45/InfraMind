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
  // A third reading for either field makes the operand choice ambiguous. Retrieval order alone
  // cannot decide which measurement applies.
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
  // Validate the operands as quotes before adding the calculation. The citations support the input
  // values, while the formula explains how the result was obtained.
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
  if ((/^(?:by )?what (?:percentage|percent)\b/.test(q) || /\b(?:percentage|percent) (?:change|increase|decrease|growth|drop|decline)\b/.test(q)) &&
        !/\d\s*(?:%|percent)/i.test(body) ||
      /^(?:how many (?:more|fewer)|what is the combined number of)\b/.test(q) && !/=\s*\d/.test(body))
    return 'The evidence does not establish a verified calculation.';
  if (/\b(?:calculate|compute|how far apart|how many .* pay for|how many .* not |what fraction|percentage terms|how much .* (?:increase|decrease)|absolute drop|by how many|altogether)\b/.test(q) &&
      !/=\s*\*{0,2}\d/.test(body))
    return 'The evidence does not establish a verified calculation.';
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

// "North revenue" names the row "North" only if the passage itself says the table holds revenue.
function rowMatches(subject: string, label: string, table: Line, lines: Line[]) {
  const plain = (text: string) => text.replace(/^the /, '').replace(/ (?:payment|amount|value|sales|receipts)$/, '').replace(/s$/, '');
  if (plain(subject) === plain(label)) return true;
  const words = subject.replace(/^the /, '').replace(/'s\b/g, '').split(' ');
  const row = label.split(' ');
  const measure = words.length === row.length + 1 && row.every((word, i) => word === words[i]) ? words.at(-1)
    : words.length === row.length + 2 && /^(?:in|for|of)$/.test(words[1]) && row.every((word, i) => word === words[i + 2]) ? words[0] : undefined;
  if (!measure || measure.length < 3) return false;
  // The nearest prose line above the table is its caption.
  const caption = lines.filter(line => line.source === table.source && line.line < table.line && !line.text.includes('|')).at(-1)?.text ?? '';
  return new RegExp('\\b' + measure.replace(/[^a-z]/g, '') + '\\b', 'i').test(caption + ' ' + table.text.split('\n').filter(text => !text.trim().startsWith('|')).join(' '));
}

// "What is the percentage change in North revenue from Q1 2026 to Q2 2026?" and "by what percent did
// North revenue change ..." ask for the same calculation. Reduce every wording to a single form.
function percentageQuestion(question: string) {
  const q = question.toLowerCase().trim().replace(/[?.!]+$/, '').replace(/\s+/g, ' ');
  const noun = /^(?:what (?:is|was)|calculate|compute|show(?: me)?|give me) (?:the )?(?:percentage|percent|%) (change|increase|decrease|growth|drop|decline) (?:in|of|for) (.+?) (?:from|between) (q[1-4])(?: (\d{4}))? (?:to|and) (q[1-4]) (\d{4})$/.exec(q);
  const verb = noun ? null : /^(?:by )?(?:what|how much) (?:(?:percentage|percent) )?did (.+?) (grow|increase|rise|decrease|drop|fall|decline|change) (?:in percentage terms |as a percentage )?(?:from|between) (q[1-4])(?: (\d{4}))? (?:to|and) (q[1-4]) (\d{4})(?: in percentage terms| as a percentage| in percent)?$/.exec(q);
  if (verb && !/\bpercent/.test(q)) return q;
  const [word, field, a, ayear, b, byear] = noun ? noun.slice(1) : verb ? [verb[2], verb[1], ...verb.slice(3)] : [];
  if (!field) return q;
  const op = /^(?:grow|growth|increase|rise)$/.test(word) ? 'increase' : word === 'change' ? 'change' : 'decrease';
  return `what percent did ${field} ${op} from ${a} ${ayear ?? byear} to ${b} ${byear}`;
}

// A count must identify the requested unit and both operands. Return only
// validated source excerpts, with a calculation appended after their markers.
export function countAnswer(question: string, sources: Evidence[], presentation: Presentation) {
  const q = percentageQuestion(question)
    .replace(/^what fraction of (.+?)(?:,? as a percentage|\? give a percentage)?$/, 'what percentage of $1');
  if (!/^(?:(?:by )?what (?:percentage|percent)|how many|how much did|(?:what is the )?(?:combined number|total number|sum) of)\b/.test(q)) return;
  const lines = indexEvidence(sources);
  function finish(rows: Line[], formula: string) {
    const quotes = rows.map(({ source, text }) => ({ source, text }));
    const result = readSelection(
      JSON.stringify({ state: 'answered', quotes }),
      sources,
      presentation.format,
      presentation,
    );
    if (result.state === 'answered') return { ...result, text: result.text + '\n\n**' + formula + '**' };
  }
  const price = /^how many ([a-z]+) will (\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) ([a-z -]+) pay for (?:one|a|1) ([a-z]+)$/.exec(q);
  if (price) {
    const count = Number(price[2]) || 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ').indexOf(price[2]);
    const hits = lines.flatMap((line,i) => {
      const m = /^([a-z -]+) pay (\d+) ([a-z]+) per ([a-z]+)\.?$/i.exec(line.text);
      if (!m || normalize(m[3])!==price[1] || normalize(m[4])!==price[4]) return [];
      const group = normalize(m[1]);
      if (group===normalize(price[3])) return [{rows:[line],fee:+m[2]}];
      // An 'other' tariff requires an adjacent explicit exclusion.
      const prior=lines[i-1];
      const free=prior?.source===line.source && /^(?:entry|admission|access) is free for ([a-z]+)s\.$/i.exec(prior.text);
      if (free && group.startsWith('other ') && normalize(price[3])==='non '+normalize(free[1])+' '+group.slice(6))
        return [{rows:[prior,line],fee:+m[2]}];
      return [];
    });
    if (hits.length===1 && !lines.some(l=>/\b(?:discount|surcharge|unless|except|minimum charge)\b/i.test(l.text)) && Number.isSafeInteger(count) && count>0 && Number.isSafeInteger(hits[0].fee*count))
      return finish(hits[0].rows,count+' × '+hits[0].fee+' = '+count*hits[0].fee+' '+price[1]);
  }
  const ratio = /^what (?:percentage|percent) of (?:the )?([a-z ]+?) (?:are|were|is|was) ([a-z]+)$/.exec(q);
  const remainder = /^how many (?:of the )?([a-z ]+) (?:were|are) not ([a-z]+)(?: (?:at|in) ([a-z]+))?$/.exec(q);
  const metric=ratio ?? remainder;
  if (metric) {
    const hits = [];
    for (const row of lines) {
      const capacity = /^(?:the )?([a-z ]+) (?:has|holds|contains) (\d+) ([a-z]+)\.?$/i.exec(row.text);
      if (!capacity) continue;
      const unit=normalize(capacity[3]), title=normalize(row.title.replace(/\.pdf$/i,''));
      const label=normalize(capacity[1])+' '+unit;
      if (metric[3] && metric[3]!==title) continue;
      if (metric[1]!==label && metric[1]!==title+' '+label && metric[1]!==unit) continue;
      const next = lines[row.line];
      const used = next && /^(?:a total of )?(\d+) ([a-z]+) (?:are|were|is|was) ([a-z]+)\.?$/i.exec(next.text);
      if (next?.source !== row.source || !used || normalize(used[2]) !== unit || normalize(used[3]) !== metric[2]) continue;
      const n=Number(used[1]), d=Number(capacity[2]);
      if (d>0 && n<=d && Number.isSafeInteger(d) && Number.isSafeInteger(n*100))
        hits.push({rows:[row,next],formula:remainder ? d+' − '+n+' = '+(d-n)+' '+unit : n+' / '+d+' × 100 = '+show((n*100)/d)+'%'});
    }
    if (hits.length===1) return finish(hits[0].rows,hits[0].formula);
  }
  const diff = /^how many (more|fewer) ([a-z ]+) in ([a-z]+) than (?:in )?([a-z]+)$/.exec(q);
  if (diff && diff[3] !== diff[4]) {
    const pair = diff.slice(3).map((period) =>
      lines.flatMap((row) => {
        const m = /^in ([a-z]+), (\d+) ([a-z ]+)\.?$/i.exec(row.text);
        return m && normalize(m[1]) === period && normalize(m[3]) === diff[2] && Number.isSafeInteger(+m[2])
          ? [{ row, n: +m[2] }]
          : [];
      }),
    );
    if (pair.every((g) => g.length === 1)) {
      const [a, b] = pair.flat();
      if (a.row.source === b.row.source && (diff[1] === 'more' ? a.n >= b.n : a.n <= b.n))
        return finish(
          [a.row, b.row],
          Math.max(a.n, b.n) +
            ' − ' +
            Math.min(a.n, b.n) +
            ' = ' +
            Math.abs(a.n - b.n) +
            ' ' +
            diff[2].split(' ')[0],
        );
    }
  }
  // Sum two independently cited counts only for the same predicate,
  // unit and time qualifier. A repeated chunk is not a second observation.
  const joint=/^how many ([a-z]+) do both ([a-z ]+?) (carry|ship|deliver) (?:altogether|in total) on (?:a )?([a-z]+)$/.exec(q);
  if (joint) {
    const hits=lines.flatMap(line=>{
      const match=/^the ([a-z ]+) (carries|ships|delivers) (\d+) ([a-z ]+) on ([a-z]+)\.$/i.exec(line.text);
      if(!match || normalize(match[1])+'s'!==joint[2] ||
        normalize(match[2]).replace(/ies$/,'y').replace(/s$/,'')!==joint[3] ||
        !normalize(match[4]).split(' ').includes(joint[1]) ||
        normalize(match[5]).replace(/s$/,'')!==joint[4].replace(/s$/,'')) return [];
      return [{line,n:Number(match[3]),unit:normalize(match[4]),doc:sources.find(s=>s.id===line.source)?.recordId}];
    });
    if(hits.length===2){
      const [a,b]=hits;
      if(a.doc && b.doc && a.doc!==b.doc && a.unit===b.unit && (a.unit===joint[1] || a.unit.endsWith(' '+joint[1])) &&
        Number.isSafeInteger(a.n+b.n)) return finish([a.line,b.line],a.n+' + '+b.n+' = '+(a.n+b.n)+' '+a.unit);
    }
  }
  const total =
    /^(?:what is the )?(?:combined number|total number|sum) of ([a-z ]+?)(?: on ([a-z ]+))? across (?:the )?([a-z]+) and ([a-z]+) ([a-z ]+)$/.exec(
      q,
    );
  if (total && total[3] !== total[4]) {
    const subject = total[5].replace(/(ch|sh|s|x)es$/, '$1').replace(/([^s])s$/, '$1');
    const pair = total.slice(3, 5).map((name) =>
      lines.flatMap((row) => {
        const s = sources.find((s) => s.id === row.source)!;
        const m =
          /^(?:the )?([a-z ]+) (?:carries|holds|has|contains|ships|delivers) (\d+) ([a-z ]+)\.?$/i.exec(
            row.text,
          );
        if (
          !m ||
          normalize(m[3]) !== total[1] + (total[2] ? ' on ' + total[2] : '') ||
          !named(normalize(s.title.split('.')[0]), name)
        )
          return [];
        const label = normalize(m[1]);
        return label === subject || label === name + ' ' + subject
          ? [{ row, n: +m[2], doc: s.recordId }]
          : [];
      }),
    );
    if (pair.every((g) => g.length === 1)) {
      const [a, b] = pair.flat();
      if (a.doc && b.doc && a.doc !== b.doc && Number.isSafeInteger(a.n + b.n))
        return finish([a.row, b.row], a.n + ' + ' + b.n + ' = ' + (a.n + b.n) + ' ' + total[1]);
    }
  }
  const change =
    /^(?:by )?what (?:percentage|percent) did (?:the )?(.+?) (increase|decrease|change) from (q[1-4] \d{4}) to (q[1-4] \d{4})$/.exec(q);
  if (change && change[3] !== change[4]) {
    const hits = [];
    for (const row of lines) {
      const cells = row.text
        .split('\n')
        .filter((l) => l.trim().startsWith('|'))
        .map((l) => l.trim().slice(1, -1).split('|').map(cell => cell.trim().toLowerCase()));
      if (cells.length < 3) continue;
      const columns = change.slice(3).map((key) => cells[0].indexOf(key));
      if (columns.some((i) => i < 1 || cells[0].lastIndexOf(cells[0][i]) !== i)) continue;
      for (const data of cells.slice(2)) {
        if (
          !data[0] ||
          data.length !== cells[0].length ||
          !rowMatches(change[1], data[0], row, lines)
        )
          continue;
        const values = columns.map((i) => /^([$£€]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(data[i]));
        const [a, b] = values;
        if (!a || !b || a[1] !== b[1]) return;
        const cents = (v: RegExpExecArray) => Number(v[2].replaceAll(',', '') + (v[3] ?? '').padEnd(2, '0'));
        const x = cents(a),
          y = cents(b);
        if (!x || !Number.isSafeInteger(x * 100) || !Number.isSafeInteger(y * 100)) return;
        if ((change[2] === 'increase' && y < x) || (change[2] === 'decrease' && y > x)) return;
        const [left, right] = change[2] === 'decrease' ? [x, y] : [y, x];
        hits.push({
          row,
          formula:
            '(' +
            left / 100 +
            ' − ' +
            right / 100 +
            ') / ' +
            x / 100 +
            ' × 100 = ' +
            show(((left - right) * 100) / x) +
            '% ' +
            change[2],
        });
      }
    }
    if (hits.length === 1) return finish([hits[0].row], hits[0].formula);
  }
}
