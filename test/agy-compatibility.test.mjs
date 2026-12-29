import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalAIProvider} from '../src/local-ai-provider.mjs';
import {createGoogleChecks} from '../src/official-local-clients.mjs';
import {policyArguments} from '../src/antigravity-acp-provider.mjs';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';

const model='gemini-future',name='Gemini Future';
const profile={id:'saved',kind:'antigravity',model,protocol:'antigravity-acp'};
const file={installed:true,path:'only-in-fixture/agy.exe',version:'2.10.123',officialPin:true,clientProof:{policyChecked:true}};
async function harness(t){
  const root=await mkdtempDisposable(join(tmpdir(),'agy-compat-'));t.after(()=>root.remove());
  const configOptions=[{id:'mode',currentValue:'default'},
    {id:'model',currentValue:model,options:[{value:model,name}]},
    {id:'thought_level',currentValue:'low',options:[{value:'low'},{value:'high'}]}];
  const session={sessionId:'disposable',configOptions,_meta:{antigravity:{tier:{id:'g1-ultra-tier',name:'Google AI Ultra'}}}};
  const group={name:'Gemini Models',description:'Models within this group: '+name,
    buckets:['5h','weekly'].map(window=>({window,id:'gemini-'+window,remaining_fraction:1}))};
  const usage={status:'SUCCESS',num_turns:0,command:{name:'usage',data:{groups:[group]}}};
  const state={session,group,configOptions,settings:{useG1Credits:false},file:{...file},usage,protocolVersion:1,version:file.version};
  const calls=[];
  state.launchArgs=policyArguments();
  const checks=createGoogleChecks({
    acquire:async f=>({alive:()=>f.path===file.path&&f.version===file.version&&!state.changed,release(){}}),
    settings:async()=>state.settings,
    command:async(path,args,{env,shell})=>{
      assert.equal(shell,false);assert.equal(path,file.path);
      assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE,'true');
      calls.push(args.join(' '));
      if(args[0]==='login')return {stdout:'Signed in as '+(state.email??'fixture@example.org')+' (Google OAuth).',stderr:''};
      assert.deepEqual(args,['usage','--json']);
      state.onUsage?.();
      return {stdout:JSON.stringify(usage)};
    },
    connect:async()=>{
      const events=[];
      return {dispose:async()=>calls.push('dispose'),session:{cwd:root.path,file:state.file,launchArgs:state.launchArgs,
        send({id,method}){
          calls.push(method);
          events.push({jsonrpc:'2.0',id,result:method==='initialize'?
            {protocolVersion:state.protocolVersion,agentInfo:{version:state.version}}:session});
        },events:{next:async()=>({done:false,value:events.shift()})}}};
    }
  });
  let locked=false;
  const local=new LocalAIProvider({dataRoot:root.path,discover:async()=>state.file,...checks,
    verifyFile:async()=>true,
    lockFile:async()=>{
      locked=true;
      return {alive:()=>locked&&!state.changedAtLaunch,release:()=>{locked=false}};
    },
    spawnImpl(path,args,{env}){
      assert.equal(locked,true);
      assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE,'true');
      assert.deepEqual(args,policyArguments());
      calls.push('spawn');
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
      child.stdin.on('end',()=>child.emit('close',0));
      const reply=msg=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
      child.stdin.on('data',chunk=>{
        const {id,method}=JSON.parse(chunk);
        calls.push(method);
        if(method==='initialize')reply({id,result:{protocolVersion:1,agentInfo:{version:state.version}}});
        if(method==='session/new'){
          reply({id,result:session});
          state.beforeSubmit?.();
        }
        if(method==='session/prompt'){
          reply({method:'session/update',params:{sessionId:session.sessionId,
            update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok'}}}});
          reply({id,result:{stopReason:'end_turn'}});
        }
      });
      return child;
    }});
  return {inspect:()=>local.inspect(profile),calls,state,verifyPlan:()=>checks.verifyPlan(session,model,state),
    send:()=>local.validateOnce(profile,AbortSignal.timeout(3000))};
}
test('synthetic ACP launch takes a lock and submits exactly once only on matching final evidence',async t=>{
  for(const mode of ['success','lost-lock','same-version-replacement','credit-change']){
    const {inspect,state,send,calls}=await harness(t);
    assert.ok((await inspect()).subscriptionEligible);
    if(mode==='lost-lock')state.changedAtLaunch=true;
    if(mode==='same-version-replacement')state.beforeSubmit=()=>{
      state.file={...state.file,clientProof:{policyChecked:true,sha256:'different'}};
    };
    if(mode==='credit-change')state.beforeSubmit=()=>{state.settings={useG1Credits:true}};
    if(mode==='success'){
      const result=await send();
      assert.equal(result.ok,true);
      assert.equal(result.attempts,1);
    }else await assert.rejects(send(),{code:mode==='credit-change'?'LOCAL_AI_CREDITS':'LOCAL_AI_CHANGED'});
    assert.equal(calls.filter(c=>c==='spawn').length,mode==='lost-lock'?0:1);
    assert.equal(calls.filter(c=>c==='session/prompt').length,mode==='success'?1:0);
  }
});
test('verified new version learns models, effort and subscription with no prompt or persisted evidence',async t=>{
  const {inspect,verifyPlan,calls,state}=await harness(t);
  state.version='v'+file.version;
  const result=await inspect();
  assert.equal(result.subscriptionEligible,true,result.message);
  assert.equal(result.groupInteraction,true);
  assert.equal(result.version,file.version);
  assert.equal(result.models[0].name,name);
  assert.deepEqual(result.models[0].reasoningEfforts,['low','high']);
  assert.deepEqual(calls,['login --status','initialize','session/new','dispose','usage --json','login --status']);
  assert.ok(await verifyPlan());
  assert.doesNotMatch(JSON.stringify(result),/fixture@|only-in-fixture|accountRef|clientProof/);
});
test('an absent credits flag cannot prove overage is disabled, and explicit settings are checked again',async t=>{
  const {inspect,verifyPlan,state}=await harness(t);
  state.settings={};
  const unknown=await inspect();
  assert.equal(unknown.code,'LOCAL_AI_CREDITS');
  assert.equal(unknown.extraCredits,null);
  await assert.rejects(verifyPlan(),{code:'LOCAL_AI_CREDITS',creditsEnabled:null});
  state.configOptions.push({id:'useG1Credits',currentValue:false});
  assert.ok((await inspect()).subscriptionEligible);
  assert.ok(await verifyPlan());
  state.settings={useG1Credits:true};
  assert.equal((await inspect()).extraCredits,true);
  await assert.rejects(verifyPlan(),{code:'LOCAL_AI_CREDITS',creditsEnabled:true});
  state.settings={useG1Credits:false};
  state.configOptions.at(-1).currentValue=true;
  assert.equal((await inspect()).code,'LOCAL_AI_CREDITS');
  await assert.rejects(verifyPlan(),{code:'LOCAL_AI_CREDITS',creditsEnabled:true});
});
test('no allowance proof stays unknown, actual 0 is exhausted, missing model never silently switches',async t=>{
  const {inspect,state}=await harness(t);
  state.group.description='unknown';
  const unknown=await inspect();
  assert.equal(unknown.code,'LOCAL_AI_QUOTA_UNKNOWN');
  assert.equal(unknown.accountQuota,null);
  assert.equal(unknown.subscriptionEligible,false);
  state.group.description='Models within this group: '+name;
  Object.assign(state.group.buckets[0],{remaining_fraction:0,reset_time:new Date(Date.now()+3600000).toISOString()});
  const empty=await inspect();
  assert.equal(empty.code,'LOCAL_AI_QUOTA');
  assert.equal(empty.accountQuota,false);
  state.configOptions[1]={id:'model',currentValue:'gemini-replacement',options:[{value:'gemini-replacement',name}]};
  assert.equal((await inspect()).code,'LOCAL_AI_MODEL');
});
test('a known presentation option and equivalent quota label survive, unsafe and ambiguous variants stop',async t=>{
  const {inspect,state}=await harness(t);
  state.configOptions.push({id:'uiTheme',type:'select',currentValue:'dark'});
  state.group.description='Models in this group: '+name;
  assert.ok((await inspect()).subscriptionEligible);
  state.group.description+=' Of Another Plan';
  assert.equal((await inspect()).code,'LOCAL_AI_QUOTA_UNKNOWN');
  state.group.description='Models in this group: '+name+', '+name;
  assert.equal((await inspect()).code,'LOCAL_AI_QUOTA_UNKNOWN');
  state.group.description='Models in this group: '+name;
  state.configOptions.at(-1).currentValue='auto-approve';
  assert.equal((await inspect()).code,'LOCAL_AI_PLAN');
});
test('a new account, changed safety settings or a lost lock during inspection invalidates the result',async t=>{
  for(const change of [
    s=>s.changed=true,s=>s.settings={useG1Credits:true},s=>s.email='other@example.org'
  ]){
    const {state,inspect,calls}=await harness(t);
    state.onUsage=()=>change(state);
    assert.equal((await inspect()).subscriptionEligible,false);
    assert.ok(!calls.includes('session/prompt'));
  }
});
test('unknown protocol, version drift or tools fail closed before any chat',async t=>{
  const {inspect,state,calls}=await harness(t);
  state.protocolVersion=2;
  assert.equal((await inspect()).code,'LOCAL_AI_INCOMPATIBLE');
  state.protocolVersion=1;state.version='2.10.124';
  assert.equal((await inspect()).code,'LOCAL_AI_INCOMPATIBLE');
  state.version=file.version;
  state.configOptions.push({id:'autoExecute',currentValue:true});
  assert.equal((await inspect()).subscriptionEligible,false);
  assert.ok(!calls.includes('session/prompt'));
});
test('a valid plan alone cannot authorize a launch without the verified restrictions or a live file lock',async t=>{
  const {inspect,state,verifyPlan,calls}=await harness(t);
  state.changed=true;
  assert.equal((await inspect()).code,'LOCAL_AI_CHANGED');
  assert.deepEqual(calls,[]);
  state.changed=false;
  state.file.clientProof={};
  assert.equal((await inspect()).code,'LOCAL_AI_INCOMPATIBLE');
  assert.equal(await verifyPlan(),false);
  state.file.clientProof={policyChecked:true};
  state.launchArgs=state.launchArgs.filter(a=>a!=='--sandbox');
  assert.equal((await inspect()).code,'LOCAL_AI_INCOMPATIBLE');
  assert.equal(await verifyPlan(),false);
});
test('failed discovery reports the right cause without any account calls or paths',async t=>{
  const {state,calls,inspect}=await harness(t);
  for(const issue of ['LOCAL_AI_SIGNATURE','LOCAL_AI_INCOMPATIBLE','LOCAL_AI_CHANGED']){
    state.file={...file,officialPin:false,issue};
    const result=await inspect();
    assert.equal(result.code,issue);
    assert.equal(result.subscriptionEligible,false);
    assert.doesNotMatch(JSON.stringify(result),/only-in-fixture/);
    assert.deepEqual(calls,[]);
  }
});
