import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {companionFixture,memoryStore,syntheticEngine} from './support/audit-harness.mjs';
import {createCompanionService} from '../src/companion-service.mjs';
import {takeGoogleTurn} from '../src/google-group-turn.mjs';

async function room(t,{fail=false}={}){
  const tmp=await mkdtempDisposable(join(tmpdir(),'group-human-'));
  let service;
  t.after(async()=>{try{await service?.close();}finally{await tmp.remove();}});
  const fixture=await companionFixture();
  const peer={id:'peer',kind:'codex',model:'sample'};
  const google={id:'test',kind:'antigravity',model:'fixture',protocol:'antigravity-acp'};
  fixture.cards.claude.modelBinding={enabled:true,connectionId:google.id};
  const store=memoryStore(fixture),{engine}=syntheticEngine({getStore:()=>store});
  let profile=peer,attempts=0;
  const seen=[],delivered=[];
  const provider={enabled:true,localAI:{status:()=>({groupInteraction:true})},
    captureConnection:b=>b?.connectionId===google.id?{...google}:peer,
    resolveConnection:b=>({connectionId:b?.connectionId??peer.id,model:'fixture'}),
    currentSelection:()=>({provider:profile.id,model:profile.model}),
    runTurn:fn=>fn(),runProfile:(id,fn)=>{assert.equal(id,peer.id);return fn();},runCaptured:async(p,fn)=>{const old=profile;profile=p;try{return await fn()}finally{profile=old;}},
    async *stream(options){
      if(profile.id===google.id){
        attempts++;
        assert.equal(options.purpose,'group-chat');
        const meta=options.cacheContext.native;
        const turn=takeGoogleTurn(options.googleTurn,{profile,scope:meta.scope,requestId:meta.requestId});
        assert.throws(()=>takeGoogleTurn(options.googleTurn,{profile,scope:meta.scope,requestId:meta.requestId}));
        turn.assertCurrent();seen.push(turn.reason);
        if(fail)throw Error('account offline');
        delivered.push('google');
      }else if(options.purpose==='group-chat')delivered.push('peer');
      yield {type:'text-delta',text:options.purpose==='group-chat'?'{"text":"去湖边吧。","affection":0}':'{"changed":false}'};
      yield {type:'finish',reason:{kind:'stop'}};
    }};
  service=await createCompanionService({store,engine,provider,dataRoot:tmp.path,
    automaticWorkAllowed:()=>false,r95Options:{tickAllowed:()=>false,getRuntimeState:()=>({sleepPhase:'awake',canPresent:true,sleepIntentVersion:1})}});
  const {id}=(await service.action('companion-group-save',{name:'验收',memberIds:['gpt','claude'],mode:'list'})).group;
  const run=(action,args={})=>service.action('companion-group-'+action,{id,...args});
  await run('select');
  const state=()=>service.viewState().groupRuntime;
  const until=async(status)=>{
    for(let i=0;i<500;i++){
      const live=state();
      if(live.status===status)return live;
      if(live.error)assert.fail(live.error);
      await wait(10);
    }
    assert.fail('Group state was '+state().status);
  };
  async function present(characterId){
    const {pendingMessage}=await until('awaiting-presentation');
    assert.equal(pendingMessage.characterId,characterId);
    await run('present',{requestId:pendingMessage.id});
  }
  return {run,until,present,state,seen,delivered,attempts:()=>attempts,service,store,id};
}

test('user, Google, continue, peer. Duplicate delivery, idle time and repeated continue never spend a second turn',async t=>{
  const r=await room(t);
  const send={clientRequestId:'first',text:'去散步吗？'};
  assert.deepEqual(r.state().googleFirst,['claude']);
  await r.run('send',send);
  await r.present('claude');assert.deepEqual(r.delivered,['google']);
  await r.run('continue');await r.present('gpt');await r.run('continue');
  await r.run('send',send);await wait(20);
  assert.deepEqual(r.delivered,['google','peer']);assert.equal(r.attempts(),1);
  assert.deepEqual(r.seen,['send']);
});
test('host or ordinary member speech needs a new advance without inserting fake player text',async t=>{
  const r=await room(t);
  await r.run('member',{op:'mute',characterId:'claude'});
  await r.run('send',{clientRequestId:'host',text:'先听听大家的看法。'});
  await r.present('gpt');
  await r.run('member',{op:'unmute',characterId:'claude'});
  await r.run('continue');assert.equal(r.attempts(),0);
  await r.run('send',{clientRequestId:'one-click',forceCharacterId:'claude'});
  await r.present('claude');
  const messages=r.service.viewState().groupMessages;
  assert.deepEqual(messages.map(m=>m.characterId??m.role),['user','gpt','claude']);
  assert.deepEqual(r.seen,['advance']);assert.equal(r.attempts(),1);
});
test('an interrupted Google attempt has no retry button and a direct retry cannot resubmit it',async t=>{
  const r=await room(t,{fail:true});
  await r.run('send',{clientRequestId:'once',text:'在吗？'});
  const failed=await r.until('failed');assert.equal(failed.canRetry,false);
  await assert.rejects(r.run('retry'),{code:'LOCAL_AI_HUMAN'});
  await r.run('stop');await r.run('send',{clientRequestId:'once',text:'在吗？'});
  assert.equal(r.attempts(),1);
});
test('changing a failed Google seat to an API never unlocks paid retry of the old turn',async t=>{
  const r=await room(t,{fail:true});
  await r.run('send',{clientRequestId:'failed-before-rebind',text:'在吗？'});
  await r.until('failed');
  await r.store.mutate(s=>{s.cards.claude.modelBinding={enabled:true,connectionId:'peer'};});
  assert.deepEqual(r.state().googleFirst,[]);
  assert.equal(r.state().canRetry,false);
  await assert.rejects(r.run('retry'),{code:'LOCAL_AI_HUMAN'});
  assert.equal(r.attempts(),1);assert.deepEqual(r.delivered,[]);
});
test('a displayed Google advance cannot become a regular model call after rebinding',async t=>{
  const r=await room(t);
  const {googleExpected}=r.state();
  assert.deepEqual(googleExpected,{characterId:'claude',connectionId:'test',model:'fixture'});
  await r.store.mutate(s=>{s.cards.claude.modelBinding={enabled:true,connectionId:'peer'};});
  for(const input of [{forceCharacterId:'claude',text:''},{text:'你呢？'}]){
    await assert.rejects(r.run('send',{...input,googleExpected}),{code:'LOCAL_AI_HUMAN'});
  }
  assert.deepEqual(r.delivered,[]);assert.equal(r.attempts(),0);
  await r.run('send',{forceCharacterId:'claude'});
  await r.present('claude');assert.deepEqual(r.delivered,['peer']);
});
test('Auto counts only ordinary speakers and cannot start with just a subscription',async t=>{
  const r=await room(t);
  const auto=(requestId,memberIds)=>r.service.r95.action('auto-start',{requestId,mode:'rounds',rounds:1,memberIds});
  await r.service.r95.action('social-settings',{auto:true});
  await assert.rejects(auto('only-subscription',['claude']),{code:'AUTO_MEMBERS_INVALID'});
  const started=await auto('mixed',['claude','gpt']);
  assert.deepEqual(started.members,['gpt']);
  await r.present('gpt');
  assert.equal(r.attempts(),0);
  assert.deepEqual(r.delivered,['peer']);
});
