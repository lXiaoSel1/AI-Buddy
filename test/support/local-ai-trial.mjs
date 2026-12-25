// This offline preview only runs from the development tools. It cannot enable a real connection.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ModelRouter} from '../../src/model-router.mjs';
import {apply} from '../../src/adapted/game-core.ts';
import {createDeferredSaves} from '../../src/deferred-saves.mjs';
import {restrictedFileService} from '../../src/storage.mjs';
import {createCompanionService} from '../../src/companion-service.mjs';
import {companionFixture,memoryStore} from '../support/audit-harness.mjs';

const peer=fileURLToPath(new URL('../fixtures/local-ai-peer.mjs',import.meta.url));
const roles=new Map([['cheng','claude'],['lan','gpt']]);
const allowed=['claude-code','antigravity'];
export async function createTrialChat({root,proof}){
  const sessions=new Map(),cleanups=[];
  proof.offlineChat={};
  let row={busy:false},task=null,closing=false;
  async function open(kind){
    const saved=sessions.get(kind);
    if(saved)return saved;
    const dataRoot=join(root,'chat-'+kind);
    const tally=proof.offlineChat[kind]={started:0,completed:0,resumed:0,quotaBlocked:0,cancelled:0};
    const state={kind,version:'offline-fixture',loggedIn:true,officialRuntime:true,integrationApproved:true,
      serviceAvailable:true,supportedVersion:true,toolIsolation:true,accountRef:'synthetic-'+kind,
      quotaAvailable:true,route:'personal-subscription',extraCredits:false,models:[{id:'fixture'}]};
    const router=await new ModelRouter({dataRoot,codex:{defaultModel:'preview',setEnabled(){}},
      timeoutMs:12000,fetchImpl:()=>assert.fail('Network is disabled'),
      audit:event=>{if(event.type==='local-ai-turn')row.resumed=event.resume;},
      localRuntime:{
        discover:async()=>({installed:true,path:'simulated-only',version:state.version}),
        verify:async()=>({...state,expiresAt:Date.now()+60000}),
        spawnImpl(file,args,options){
          assert.equal(file,'simulated-only');
          assert.equal(row.kind,kind);
          assert.ok(row.busy&&!row.started&&!closing&&!row.aborting);
          row.started=true;
          tally.started++;
          // No user-supplied program, arguments, directory or environment.
          const mode='preview-'+row.role+(row.scenario==='slow'?'-slow':'');
          const child=spawn(process.execPath,[peer,kind,mode,...args],options);
          const write=child.stdin.write.bind(child.stdin);
          child.stdin.write=(line,...rest)=>{
            const sent=JSON.parse(String(line));
            if(sent.method==='session/prompt'||sent.type==='user')row.submitted=true;
            return write(line,...rest);
          };
          return child;
        }
      }}).ready;
    cleanups.push(()=>router.close());
    const profile=await router.save({kind,model:'fixture'});
    await router.inspectLocal(profile);
    await router.activate(profile.id);
    router.setEnabled(true);
    const header={id:'whale-companion-local',cwd:dataRoot,events:[]};
    const services={fs:restrictedFileService(dataRoot),sandboxPolicy:{resolve:()=>({workspaceRoot:dataRoot})},
      sessions:{list:()=>[header]},workspaceRegistry:{list:()=>[{path:dataRoot}]},agentDefaultModel:router,
      sessionQuery:{listSessions:async()=>[header],listEvents:async()=>[]}};
    let service;
    const engine=apply({
      deferredSaveRegistry:createDeferredSaves(),deferredSaveScope:dataRoot,llm:router,language:()=> 'zh-CN',
      dshHomePath:(...parts)=>join(dataRoot,'galgame',...parts),inject:(_keys,fn)=>fn(services),on(){},emit(){},
      effect(fn){const cleanup=fn();if(typeof cleanup==='function')cleanups.push(cleanup);},
      companionSignal:id=>service?.signalFor(id),
      captureCompanionDelta:value=>{
        if(row.busy&&row.kind===kind&&!row.aborting&&typeof value.text==='string')row.partial+=value.text;
        return service?.captureDelta(value);
      }
    },{enabled:true,singleChatSelection:true,chatModel:'fixture',strictModelErrors:true});
    cleanups.push(async()=>{try{await engine.flushSaves()}finally{engine.releaseDeferredSaves()}});
    await engine.handleAction('settings-get',{});
    const fixture=await companionFixture();
    fixture.cards.claude.name='阿澄';
    fixture.cards.gpt.name='阿岚';
    fixture.conversations.conversation.messages=[];
    const store=memoryStore(fixture);
    service=await createCompanionService({store,engine,provider:router,dataRoot,getLanguage:()=> 'zh-CN',
      automaticWorkAllowed:()=>false,r95Options:{tickAllowed:()=>false}});
    cleanups.push(async()=>{await service.close();await store.flush()});
    const result={router,profile,state,service,store,tally};
    sessions.set(kind,result);
    return result;
  }
  async function run({kind,role,body,scenario}){
    const {router,profile,state,service,store,tally}=await open(kind);
    if(row.aborting||closing)return;
    if(scenario==='quota'){
      const count=tally.started;
      state.quotaAvailable=false;
      try{
        const result=await router.inspectLocal(profile);
        assert.equal(result.subscriptionEligible,false);
        await assert.rejects(router.activate(profile.id),{code:'LOCAL_AI_QUOTA'});
        assert.equal(tally.started,count);
        tally.quotaBlocked++;
        row.code=result.code;
      }finally{state.quotaAvailable=true}
      return;
    }
    await router.inspectLocal(profile);
    const id=roles.get(role);
    if(store.state.activeCharacterId!==id)await service.action('companion-character-select',{id});
    if(row.aborting||closing)return;
    const result=await service.chat({text:body.trim()});
    const reply=result.companion?.messages.at(-1);
    if(row.aborting||closing)return;
    assert.equal(reply?.role,'assistant');
    await service.action('companion-private-present',{conversationId:result.companion.activeConversationId,
      id:reply.id,occurrenceId:reply.occurrenceId});
    tally.completed++;
    if(row.resumed)tally.resumed++;
    row.code='ok';
    row.text=reply.text;
  }
  function progress(){return {...row,usage:sessions.get(row.kind)?.router.view().profiles[0].local.usage??null}}
  async function start({kind,role,body,scenario='normal'}){
    assert.ok(!closing&&!row.busy&&allowed.includes(kind)&&roles.has(role));
    assert.ok(['normal','slow','quota'].includes(scenario)&&typeof body==='string'&&body.trim()&&body.length<=160);
    row={kind,role,scenario,busy:true,partial:'',submitted:false,started:false,resumed:false};
    task=run({kind,role,body,scenario}).catch(error=>{
      if(!row.aborting)row.code=error?.code==='LOCAL_AI_QUOTA'?error.code:'TRIAL_ERROR';
    }).finally(async()=>{
      await sessions.get(kind)?.router.localAI.settle();
      if(row.aborting&&row.code!=='ok'){
        row.code='ABORT_ERR';
        if(proof.offlineChat[kind])proof.offlineChat[kind].cancelled++;
      }
      row.partial='';
      row.busy=false;
    });
    return progress();
  }
  async function cancel(){
    if(row.busy&&!row.code){
      row.aborting=true;
      const item=sessions.get(row.kind);
      if(item)await item.service.action('companion-chat-cancel',{conversationId:item.store.state.activeConversationId});
    }
    await task;
    return progress();
  }
  return {start,progress,cancel,async close(){
    closing=true;
    await cancel();
    for(const cleanup of cleanups.reverse())await cleanup();
    sessions.clear();
  }};
}
