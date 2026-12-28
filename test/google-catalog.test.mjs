import {test} from 'node:test';
import assert from 'node:assert/strict';
import {googlePlan,quotaForGoogle} from '../src/official-local-clients.mjs';

const options=[
 ['gemini-4-neon','Gemini Neon'],['gemini-4-carbon','Gemini Carbon'],
 ['gemini-helium','Gemini Helium'],['gemini-4-hydrogen','Gemini Hydrogen'],
 ['gemini-pro-orchestrator-neon','Orchestrator (Neon)'],['gemini-pro-orchestrator','Orchestrator (Carbon)'],
 ['claude-opus-5-5','Claude Opus 5.5'],['claude-sonnet-5-5','Claude Sonnet 5.5']
].map(([value,name])=>({value,name}));
function plan(){
 return {_meta:{antigravity:{tier:{name:'Google AI Ultra',id:'g1-ultra-tier'}}},configOptions:[
  {id:'model',type:'select',currentValue:'gemini-4-neon',options:structuredClone(options)},
  {id:'thought_level',type:'select',currentValue:'high',options:['low','medium','high','xhigh'].map(value=>({value}))},
  {id:'mode',currentValue:'default'}
 ]};
}
const group=(name,prefix,entries,remaining)=>({name,description:'Models within this group: '+entries.map(x=>x.name).join(', '),
 buckets:['weekly','5h'].map(window=>({id:prefix+'-'+window,window,remaining_fraction:remaining,reset_time:new Date(Date.now()+60000).toISOString()}))});
const usage=()=>({status:'SUCCESS',num_turns:0,command:{name:'usage',data:{groups:[
 group('Gemini Models','gemini',options.slice(0,6),.5),group('Claude and GPT models','3p',options.slice(6),0)
]}}});
test('an Ultra connection lists the ACP names in order and attaches thought levels to the selected model only',()=>{
 const a=googlePlan(plan());
 assert.deepEqual(a.models.map(m=>[m.id,m.name]),options.map(m=>[m.value,m.name]));
 assert.equal(a.defaultModel,'gemini-4-neon');
 assert.deepEqual(a.models[0].reasoningEfforts,['low','medium','high','xhigh']);
 assert.equal(a.models[0].defaultReasoningEffort,'high');
 assert.equal(a.models[1].reasoningEfforts,undefined);
 const b=plan();b.configOptions[0].currentValue=options[4].value;b.configOptions.splice(1,1);
 assert.deepEqual(googlePlan(b).models[4].reasoningEfforts,[]);
});
test('the Google subscription checks the selected model against its own weekly and five-hour buckets',()=>{
 const rows=googlePlan(plan()).models;
 const u=usage();
 assert.deepEqual(rows.map(m=>quotaForGoogle(u,m)?.available),[true,true,true,true,true,true,false,false]);
 u.command.data.groups[1].buckets.pop();
 assert.equal(quotaForGoogle(u,rows[7]),null);
 assert.equal(quotaForGoogle(u,rows[0]).available,true);
 u.command.data.groups[0].description='Models within this group: Gemini Neon X';
 assert.equal(quotaForGoogle(u,rows[0]),null);
});
test('full unused buckets can have no reset time, partial or expired buckets must still be rejected',()=>{
 const row=googlePlan(plan()).models.at(-1);
 const u=usage(),buckets=u.command.data.groups[1].buckets;
 for(const b of buckets){b.remaining_fraction=1;delete b.reset_time;}
 assert.equal(quotaForGoogle(u,row)?.available,true);
 buckets[0].remaining_fraction=.5;
 assert.equal(quotaForGoogle(u,row),null);
 buckets[0].remaining_fraction=1;buckets[0].reset_time='2000-01-01T00:00:00Z';
 assert.equal(quotaForGoogle(u,row),null);
});
test('reject changed tool policy, extra credits, ambiguous models and invalid thought levels',()=>{
 for(const change of [x=>x.push({id:'useG1Credits',currentValue:true}),x=>x[2].currentValue='auto',
  x=>x[0].options.push(x[0].options[0]),x=>x[0].options[1].name=x[0].options[0].name,
  x=>x[1].currentValue='bogus',x=>x[1].options.push({value:'not-an-effort'})]){
  const value=plan();change(value.configOptions);assert.equal(googlePlan(value),null);
 }
});
