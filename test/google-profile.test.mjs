import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ModelRouter} from '../src/model-router.mjs';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {bindGoogleTurn} from '../src/google-group-turn.mjs';

const kind='antigravity';
const model='gemini-example';
const choices=['none','low','medium','high','xhigh','max'];
const selected={id:model,name:'Gemini Example',reasoningEfforts:choices,defaultReasoningEffort:'high'};
const other={id:'other',name:'Other Model'};
function turn(profile){
  const native={requestId:randomUUID(),scope:{characterId:'actor',personaId:'reader',lifeId:'life',
    conversationId:'dialogue',connectionId:profile.id}};
  return {messages:[{role:'user',content:'你好'}],cacheContext:{kind:'private',sessionUuid:'session',native}};
}
async function fixture(t,{spawnImpl=()=>assert.fail('unexpected chat process')}={}){
  const root=await mkdtempDisposable(join(tmpdir(),'google-profile-'));
  const evidence={kind,officialRuntime:true,supportedVersion:true,version:'test',loggedIn:true,
    route:'personal-subscription',extraCredits:false,quotaModel:model,defaultModel:other.id,
    groupInteraction:true,serviceAvailable:true,quotaAvailable:true,toolIsolation:true,
    integrationApproved:true,accountRef:'private-account',expiresAt:Date.now()+60000,
    models:[other,{...selected,private:'private-metadata'}]};
  const checks=[];
  const open=()=>new ModelRouter({dataRoot:root.path,codex:{setEnabled(){}},fetchImpl:assert.fail,
    localRuntime:{discover:async()=>({installed:true,path:'test-only',version:'test'}),
      verify:async request=>{checks.push(request);return structuredClone(evidence)},spawnImpl}}).ready;
  const router=await open();
  t.after(async()=>{await router.close();await root.remove()});
  return {router,evidence,checks,open};
}

test('Google preview checks the verified concrete model once without authorizing the default placeholder',async t=>{
  const {router,checks}=await fixture(t);
  const draft={kind,model:'default'};
  const preview=await router.inspectLocal(draft);
  assert.equal(preview.subscriptionEligible,true);
  assert.equal(preview.quotaModel,model);
  assert.equal(preview.defaultModel,other.id);
  assert.equal(preview.accountQuota,true);
  assert.deepEqual(preview.models,[other,selected]);
  assert.doesNotMatch(JSON.stringify(preview),/private-account|private-metadata/);
  assert.equal(checks.length,1);
  assert.equal(router.view().profiles.length,0);
  const saved=await router.save({...draft,local:preview});
  await router.inspectLocal(saved);
  assert.equal(router.view().profiles[0].local.subscriptionEligible,false);
  await assert.rejects(router.activate(saved.id),{code:'LOCAL_AI_MODEL'});
});

test('Google stores only the chosen effort, preserving legacy drafts but never restoring a proof',async t=>{
  const {router,open}=await fixture(t);
  const saved=await router.save({kind,model,reasoningEffort:'xhigh',models:[selected],
    local:{subscriptionEligible:true,quotaModel:model,models:[selected]}});
  assert.equal(saved.reasoningEffort,'xhigh');
  assert.deepEqual(saved.models,[]);
  await assert.rejects(router.activate(saved.id),{code:'LOCAL_AI_UNVERIFIED'});
  assert.equal((await router.inspectLocal(saved)).subscriptionEligible,true);
  const renamed=await router.save({kind,model,id:saved.id,name:'Renamed'});
  assert.equal(renamed.reasoningEffort,'xhigh');
  const restarted=await open();
  try{
    const [copy]=restarted.view().profiles;
    assert.equal(copy.reasoningEffort,'xhigh');
    assert.equal(copy.local.subscriptionEligible,false);
    assert.deepEqual(copy.local.models,[]);
  }finally{await restarted.close()}
  for(const reasoningEffort of ['bogus','persistent','ultra',{},42])
    await assert.rejects(router.save({...renamed,reasoningEffort}),/推理/);
  for(const reasoningEffort of [...choices,null]){
    const updated=await router.save({...renamed,reasoningEffort});
    assert.equal(updated.reasoningEffort,reasoningEffort);
    assert.equal(updated.local.subscriptionEligible,true);
  }
  assert.equal((await router.save({kind,model})).reasoningEffort,null);
  assert.equal((await router.save({kind:'claude-code',model,reasoningEffort:'high'})).reasoningEffort,null);
});

test('checking a different model then cancelling does not replace the saved model verification',async t=>{
  const {router,evidence}=await fixture(t);
  const saved=await router.save({kind,model});
  await router.inspectLocal(saved);
  await router.activate(saved.id);
  evidence.quotaModel=other.id;
  assert.equal((await router.inspectLocal({...saved,model:other.id})).subscriptionEligible,true);
  const [active]=router.view().profiles;
  assert.equal(active.model,model);
  assert.equal(active.local.subscriptionEligible,true);
  assert.equal(active.local.quotaModel,model);
});

test('Google rejects unlisted and withdrawn effort before starting a chat process',async t=>{
  const {router,evidence}=await fixture(t);
  const saved=await router.save({kind,model,reasoningEffort:'max'});
  await router.inspectLocal(saved);
  await router.activate(saved.id);
  router.setEnabled(true);
  evidence.models=[{...selected,reasoningEfforts:['high']},{...other,reasoningEfforts:['max']}];
  await assert.rejects(Array.fromAsync(router.stream({...turn(saved),reasoningEffort:'high'})),{code:'LOCAL_AI_EFFORT'});
  const state=router.view().profiles[0].local;
  assert.equal(state.subscriptionEligible,false);
  assert.equal(state.code,'LOCAL_AI_EFFORT');
  assert.deepEqual(state.models[1],other);
  const recovered=await router.save({...saved,reasoningEffort:'high'});
  assert.equal(recovered.local.subscriptionEligible,true);
  evidence.quotaModel=other.id;
  assert.equal((await router.inspectLocal(recovered)).code,'LOCAL_AI_MODEL');
  evidence.quotaModel=model;
  evidence.expiresAt=1;
  const stale=await router.inspectLocal(recovered);
  assert.deepEqual(stale.models,[]);
  assert.equal(stale.quotaModel,null);
  assert.equal(stale.defaultModel,null);
  assert.equal(stale.subscriptionEligible,false);
});

// Exercise the real router, isolated provider, session store and ACP adapter.
// Only the external CLI and its account metadata are simulated.
function acp(){
  const calls=[];
  return {calls,spawnImpl(){
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    child.stdin.on('end',()=>child.emit('close',0));
    const write=message=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
    let sessionId,level='high';
    const config=()=>[{id:'model',currentValue:model,options:[{value:model}]},
      {id:'thought_level',type:'select',currentValue:level,options:choices.map(value=>({value}))}];
    child.stdin.on('data',line=>{
      const {id,method,params}=JSON.parse(String(line));
      const answer=result=>write({id,result});
      calls.push(method==='session/set_config_option'?[params.configId,params.value]:method);
      if(method==='initialize')return answer({protocolVersion:1,agentCapabilities:{loadSession:true}});
      if(method==='session/new'||method==='session/load'){
        sessionId=params.sessionId??randomUUID();
        return answer({sessionId,configOptions:config()});
      }
      if(method==='session/set_config_option'){
        level=params.value;
        return answer({configOptions:config()});
      }
      if(method==='session/prompt'){
        write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OK'}}}});
        return answer({stopReason:'end_turn'});
      }
      assert.fail(method);
    });
    return child;
  }};
}

test('Private and manual group turns use the saved effort, and returning to default starts a clean session',async t=>{
  const peer=acp();
  const {router}=await fixture(t,peer);
  const saved=await router.save({kind,model,reasoningEffort:'max'});
  await router.inspectLocal(saved);
  await router.activate(saved.id);
  router.setEnabled(true);
  const opts=turn(saved);
  await Array.fromAsync(router.stream({...opts,reasoningEffort:'low'}));
  await router.commitPrivateThread(opts.cacheContext.native.requestId,{lastMessageId:'one',historyHash:'history'});
  const group=turn(saved);
  group.cacheContext.kind='group';
  group.cacheContext.native.scope.conversationId='group';
  group.purpose='group-chat';
  group.googleTurn=bindGoogleTurn({...group.cacheContext.native,profile:saved,reason:'advance',current:()=>true});
  await Array.fromAsync(router.stream(group));
  await assert.rejects(Array.fromAsync(router.stream(group)),{code:'LOCAL_AI_HUMAN'});
  await router.save({...saved,reasoningEffort:null});
  const next=turn(saved);
  Object.assign(next.cacheContext.native,{parentMessageId:'one',historyHash:'history'});
  await Array.fromAsync(router.stream({...next,reasoningEffort:'max'}));
  await router.discardPrivateThread(next.cacheContext.native.requestId);
  assert.deepEqual(peer.calls,[
    'initialize','session/new',['thought_level','max'],'session/prompt',
    'initialize','session/new',['thought_level','max'],'session/prompt',
    'initialize','session/new','session/prompt'
  ]);
});

test('A stale Google capture cannot impersonate a saved connection with a different effort',async t=>{
  const peer=acp();
  const {router}=await fixture(t,peer);
  const saved=await router.save({kind,model,reasoningEffort:'max'});
  await router.inspectLocal(saved);
  await router.activate(saved.id);
  router.setEnabled(true);
  const stale=router.captureConnection();
  await router.save({...saved,reasoningEffort:'low'});
  await assert.rejects(router.runCaptured(stale,()=>Array.fromAsync(router.stream(turn(saved)))),{code:'LOCAL_AI_CHANGED'});
  assert.deepEqual(peer.calls,[]);
});

test('An effort withdrawn after ACP setup blocks the prompt at the final check',async t=>{
  const peer=acp();
  const {router,evidence}=await fixture(t,peer);
  const saved=await router.save({kind,model,reasoningEffort:'low'});
  await router.inspectLocal(saved);
  await router.activate(saved.id);
  router.setEnabled(true);
  const opts=turn(saved);
  opts.beforeModelSubmit=()=>{evidence.models=[{...selected,reasoningEfforts:['high']}]};
  await assert.rejects(Array.fromAsync(router.stream(opts)),{code:'LOCAL_AI_EFFORT'});
  assert.deepEqual(peer.calls,['initialize','session/new',['thought_level','low']]);
  assert.equal(router.view().profiles[0].local.subscriptionEligible,false);
});
