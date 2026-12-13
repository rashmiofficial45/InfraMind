import { compoundEvidence } from './compound.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dependentEvidence, dependentPlan } from './dependent.js';
import { expandedDefinition, definitionBlock, embeddedDefinition, roleEvidence } from './subject-evidence.js';
import { deviceAction, explanationPlan, explanationCovered, processWindow } from './adaptive.js';
import { jointEvidence, jointPlan } from './joint-research.js';

test('a sibling page must independently define the term, not just a manager',()=>{
  const lead='A plugin manager is a program for installing plugins.';
  assert.equal(embeddedDefinition('plugin','Plugin manager',lead),undefined);
  const fact='A plugin is a software component that adds features to an application.';
  assert.deepEqual(embeddedDefinition('plugin','Plugin manager',lead+' '+fact),[fact]);
  assert.equal(embeddedDefinition('plugin','Plugin manager',lead+' A plugin is not a software component.'),undefined);
});

test('keep continuous qualifications even for direct answers, otherwise defer',()=>{
  const a='A glider is an aircraft.', b='However, some variants have an auxiliary engine.';
  assert.deepEqual(definitionBlock('glider','Glider',a+' '+b,true),[a,b]);
  assert.equal(definitionBlock('glider','Glider',a+' However, some...',true),undefined);
  assert.equal(definitionBlock('glider','Glider','A glider club is a local organization.',true),undefined);
});

test('roles require the subject and mechanism in the correct context',()=>{
  const ask='Explain the role of enzymes in digestion.';
  const hit={title:'Digestive enzymes',text:'Digestive enzymes are important to digestion.'};
  assert.equal(roleEvidence(ask,[hit]),undefined);
  hit.text+=' These enzymes break down large molecules into simpler units.';
  assert.equal(roleEvidence(ask,[hit])?.length,2);
  assert.equal(roleEvidence(ask,[{...hit,title:'Industrial enzymes'}]),undefined);
});

test('dependent venue retrieval keeps geography separate from historical mentions',async()=>{
  const plan=dependentPlan('Which city contains the gallery that displays the Winter Landscape, and which river flows through that city?')!;
  const first={title:'Winter Landscape',url:'1',text:'Winter Landscape is a nineteenth century painting. It is on display at East Gallery in Riverton, Canada.'};
  const city={title:'Riverton',url:'2',text:'Riverton is a fictional city in Canada.'};
  let article=city.text+'\n== History ==\nRiverton was originally located on the Grey River.';
  const get={titles:async ([s]:string[])=>s===first.title?[first]:[city],search:async()=>[],expand:async()=>article};
  assert.ok((await dependentEvidence(plan,get))?.gap);
  article+='\n== Geography ==\nRiverton is located on the river Birch, near a large forest.';
  const result=await dependentEvidence(plan,get);
  assert.equal(result?.gap,undefined);
  assert.deepEqual(result?.rows.map(r=>r.source),[0,0,1]);
  assert.match(result!.rows[2].text,/Birch/);
  assert.equal(dependentPlan('Which city contains the gallery that displays my private file, and which river flows through that city?'),undefined);
});

test('a rank, membership and the requested measurement are independently required',async()=>{
  const plan=dependentPlan('Which is the largest island in the country that contains the Emerald Valley, and how does its area compare with Tide?')!;
  const anchor={title:'Emerald Valley',url:'1',text:'Emerald Valley is in the country Boran, beside a volcano.'};
  const target={title:'Flint',url:'2',text:'Flint is the second largest island in Boran.'};
  let article='Flint has a greater population than Tide.';
  const get={titles:async()=>[anchor],search:async()=>[target],expand:async()=>article};
  assert.equal(await dependentEvidence(plan,get),undefined);
  target.text='Flint is the largest island in Boran.';
  assert.ok((await dependentEvidence(plan,get))?.gap);
  article='Flint has a larger area than Tide.';
  assert.equal((await dependentEvidence(plan,get))?.rows.at(-1)?.text,article);
});

test('conditional mechanisms cannot drop the operating condition',()=>{
  const plan=explanationPlan('How does a beacon warm a shelter when solar power fails?')!;
  const a='A beacon warms a shelter because it produces heat.';
  const b='A backup cell transfers energy when solar power fails.';
  assert.equal(explanationCovered(plan,a),false);
  assert.deepEqual(processWindow(plan,a+' '+b),[a,b]);
  assert.equal(processWindow(plan,a+'\n== History ==\n'+b),undefined);
  assert.equal(processWindow(plan,a+' '+b+' However, some designs cannot do this.'),undefined);
});

test('joint process requires explicit partner and effect in one continuous passage',()=>{
  const plan=jointPlan('How do Lumen and Ventus work together to regulate airflow?')!;
  const a={title:'Lumen',text:'Lumen is an optical controller.'};
  const b={title:'Ventus',text:'Ventus is an adaptive valve. Pressure sensors allow the valve to regulate airflow. These include Lumen sensors and pressure switches.'};
  assert.equal(jointEvidence(plan,[a,b],[0,1])?.complete,true);
  b.text=b.text.replace('These include','\n== External links ==\nThese include');
  assert.equal(jointEvidence(plan,[a,b],[0,1])?.complete,false);
});

test('a device must perform the requested action on the correct object',()=>{
  const plan=explanationPlan('How does a packet switch distribute traffic?')!;
  const lead='A packet switch is a device for connecting links.';
  const action='The packet switch forwards packets to different output ports.';
  assert.deepEqual(deviceAction(plan,lead+' '+action),[lead,action]);
  assert.equal(deviceAction(plan,lead+' '+action.replace('packets','signals')),undefined);
  assert.equal(deviceAction(plan,lead+' '+action.replace('switch','counter')),undefined);
});

test('a verified acronym redirect must match the subject, not a related system',()=>{
  const article={title:'Public Key Infrastructure',text:'Public key infrastructure (PKI) is a way of managing certificates.'};
  assert.deepEqual(expandedDefinition('PKI',[article],true)?.block,[article.text]);
  assert.equal(expandedDefinition('PKI',[{...article,title:'Private Key Identifier'}],true),undefined);
  assert.equal(expandedDefinition('PKI',[{...article,text:'The service uses public key infrastructure (PKI) to manage keys.'}],false),undefined);
  const other={title:'Private Key Identifier',text:'A private key identifier (PKI) is a property in this example.'};
  assert.equal(expandedDefinition('PKI',[other,article],true),undefined);
});
test('a process list must enumerate every item in the same verified article',()=>{
  const q='Explain the mining cycle including crushing, grinding and separation';
  const lead='The mining cycle is a sequence of industrial processes.';
  const hit={title:'Mining cycle',text:lead+' These stages include crushing, grinding and separation.'};
  assert.equal(compoundEvidence(q,[hit])?.length,2);
  assert.equal(compoundEvidence(q,[{...hit,text:hit.text.replace('crushing','pressing')}]),undefined);
  assert.equal(compoundEvidence(q,[{...hit,text:hit.text+' However, that sequence is obsolete.'}]),undefined);
});

test('joint routing evidence retains how the partner transforms the input',()=>{
  const plan=jointPlan('How do Lumen and Ventus work together to regulate airflow?')!;
  const a={title:'Lumen',text:'Lumen is an optical controller. It maps light levels to target pressure.'};
  const b={title:'Ventus',text:'Ventus is an adaptive valve. Pressure sensors allow the valve to regulate airflow. These include Lumen sensors and pressure switches.'};
  const res=jointEvidence(plan,[a,b],[0,1]);
  assert.deepEqual(res?.selected[1],{source:0,text:'It maps light levels to target pressure.'});
});

test('retain the stated dispatch policy only for the verified subject',()=>{
  const plan=explanationPlan('How does a packet switch distribute traffic?')!;
  const lead='A packet switch is a device for connecting links. The packet switch sends packets to different ports.';
  const rules='The packet switch uses rules to select a destination. Examples include fixed priorities and weighted queues.';
  assert.equal(deviceAction(plan,lead+' '+rules)?.length,4);
  assert.equal(deviceAction(plan,lead+' '+rules.replace('packet switch','device'))?.length,2);
});
