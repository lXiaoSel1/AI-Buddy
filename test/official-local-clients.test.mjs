import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ModelRouter} from '../src/model-router.mjs';
import {officialClients,googleAccount,googlePlan,quotaForGoogle,checkClientSettings} from '../src/official-local-clients.mjs';
import {eligibility} from '../src/local-ai-capabilities.mjs';
import {LocalAIProvider} from '../src/local-ai-provider.mjs';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('the distributed router only offers Antigravity for new subscriptions and cannot save other CLI drafts',async t=>{
  const root=await mkdtempDisposable(join(tmpdir(),'public-connection-'));
  const router=await new ModelRouter({dataRoot:root.path,localRuntime:officialClients,codex:{defaultModel:'test',setEnabled(){}}}).ready;
  t.after(async()=>{await router.close();await root.remove();});
  const kinds=router.view().presets.map(p=>p.kind);
  assert.ok(kinds.includes('antigravity')&&kinds.includes('claude')&&kinds.includes('codex'));
  assert.ok(!kinds.includes('claude-code'));
  await assert.rejects(router.save({kind:'claude-code',name:'inactive'}),/请选择受支持/);
  assert.equal((await officialClients.discover({kind:'claude-code'})).installed,false);
  assert.equal((await router.save({kind:'antigravity'})).local.subscriptionEligible,false);
});
const fixture=()=>({_meta:{antigravity:{tier:{name:'Google AI Ultra',id:'g1-ultra-tier'}}},configOptions:[
  {id:'mode',currentValue:'default'},{id:'model',currentValue:'gemini-4-neon',options:[{value:'gemini-4-neon'},{value:'gemini-helium'},{value:'claude'},{value:'gemini-pro-orchestrator'}]}]});
const usage=()=>({status:'SUCCESS',num_turns:0,command:{name:'usage',data:{groups:[
  {name:'Gemini Models',description:'Models within this group: Gemini Neon, Gemini Helium',buckets:
    ['weekly','5h'].map(window=>({id:'gemini-'+window,window,remaining_fraction:.12,reset_time:new Date(Date.now()+40000).toISOString()}))}
]}}});
test('only the official signed-in CLI output binds an opaque account reference',()=>{
  const ref=googleAccount('Signed in as fixture@example.org (Google OAuth).\n');
  assert.match(ref,/^[a-f0-9]{64}$/);
  assert.notEqual(googleAccount('Signed in as second@example.org (Google OAuth).'),ref);
  for(const message of ['Signed in as fixture@example.org (API key).','logged in','Signed in as fixture@example.org (Google OAuth).\nUnexpected'])assert.equal(googleAccount(message),null);
});
test('allow only tested ACP plan, explicit Gemini models, no orchestration or credit override',()=>{
  assert.deepEqual(googlePlan(fixture()).models,[{id:'gemini-helium'}]);
  const unverified=fixture();
  unverified.configOptions[1].options=[{value:'gemini-4-neon'}];
  assert.equal(googlePlan(unverified),null);
  assert.equal(quotaForGoogle(usage(),'gemini-4-neon'),null);
  for(const mutation of [s=>delete s._meta,s=>s._meta.antigravity.tier.id='business',s=>s.configOptions[0].currentValue='auto',
    s=>s.configOptions.push({id:'useG1Credits',currentValue:true}),s=>s.configOptions[1].options=[{value:'unknown'}]]){
    const s=fixture();mutation(s);assert.equal(googlePlan(s),null);
  }
});
test('neither an absent nor an exhausted quota bucket can be billed to extra credits',()=>{
  const model='gemini-helium';
  assert.equal(quotaForGoogle(usage(),model).available,true);
  for(const change of [u=>u.status='ERROR',u=>u.num_turns=1,u=>u.command.data.groups[0].buckets.pop(),
    u=>u.command.data.groups[0].buckets[1].remaining_fraction=0,u=>u.command.data.groups[0].buckets[0].remaining_fraction='1',
    u=>u.command.data.groups[0].buckets[0].reset_time='2000-01-01T00:00:00Z',u=>u.command.data.groups[0].description='Gemini Other']){
    const u=usage();change(u);assert.notEqual(quotaForGoogle(u,model)?.available,true);
  }
  assert.equal(quotaForGoogle(usage(),'default'),null);
});
test('unverified charge preferences, custom hooks and alternate providers stop sends',()=>{
  assert.equal(checkClientSettings({}),true);assert.equal(checkClientSettings({useG1Credits:false}),true);
  for(const s of [null,[],{useG1Credits:true},{useG1Credits:'false'},{modelProvider:'api'},{hooks:{}},{gcp:{}},{customModelsConfig:{}}])assert.equal(checkClientSettings(s),false);
});
test('a local Claude plan does not authorize third-party routing',()=>{
  const r=eligibility({kind:'claude-code',model:'x'},{kind:'claude-code',loggedIn:true,expiresAt:Date.now()+90000,clientOnly:true});
  assert.equal(r.code,'LOCAL_AI_OFFICIAL_ONLY');assert.equal(r.subscriptionEligible,false);
});
test('a timed out status preserves discovery details and grants no private or group access',async t=>{
  const root=await mkdtempDisposable(join(tmpdir(),'official-timeout-'));t.after(()=>root.remove());
  const local=new LocalAIProvider({dataRoot:root.path,
    discover:async()=>({installed:true,version:'1.6.4',path:'not-used'}),
    verify:async()=>{throw Object.assign(Error('test timeout'),{code:'ETIMEDOUT'})}});
  const p={id:'test',kind:'antigravity',model:'gemini-helium',protocol:'antigravity-acp'};
  const r=await local.inspect(p);
  assert.equal(r.installed,true);assert.equal(r.version,'1.6.4');
  assert.equal(r.interactiveSession,false);assert.equal(r.groupInteraction,false);
  assert.match(r.message,/超时/);
  assert.throws(()=>local.require(p),{code:'LOCAL_AI_UNVERIFIED'});
});
