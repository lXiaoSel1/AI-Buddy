import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createChatPreferences} from '../src/chat-preferences.mjs';
import {ModelRouter} from '../src/model-router.mjs';

async function restart(t,{chatEnabled=true,searchPolicy}={}){
  const root=await mkdtempDisposable(join(tmpdir(),'agy-isolation-'));
  let router;
  t.after(async()=>{try{await router?.close()}finally{await root.remove()}});
  const calls=[];
  const model='gemini-example';
  let supportedVersion=true;
  const open=()=>new ModelRouter({
    dataRoot:root.path,fetchImpl:assert.fail,searchPolicy,
    codex:{defaultModel:'fixture',setEnabled(value){this.enabled=value;},
      async *stream({model}){
        assert.equal(this.enabled,true);
        calls.push(model);
        yield {type:'text-delta',text:'Codex response'};
      }},
    localRuntime:{discover:async()=>({installed:true,path:'fixture.exe',version:'test'}),
      verify:async()=>({kind:'antigravity',officialRuntime:true,supportedVersion,version:'test',
        loggedIn:true,route:'personal-subscription',extraCredits:false,quotaModel:model,
        serviceAvailable:true,quotaAvailable:true,toolIsolation:true,integrationApproved:true,
        accountRef:'synthetic',expiresAt:Date.now()+60000,models:[{id:model}]}),
      spawnImpl:assert.fail}
  }).ready;
  router=await open();
  const google=await router.save({kind:'antigravity',model});
  await router.inspectLocal(google);
  await router.activate(google.id);
  const codex=await router.save({kind:'codex',model:'independent'});
  await router.close();
  supportedVersion=false;
  router=await open();
  let saved={chatEnabled};
  const preferences=createChatPreferences({provider:router,read:()=>saved,
    write:async()=>{},apply:value=>{saved=value}});
  const binding={enabled:true,connectionId:codex.id};
  const send=()=>router.runCaptured(router.captureConnection(binding),
    ()=>Array.fromAsync(router.stream({messages:[{role:'user',content:'synthetic'}]})));
  return {router,preferences,google,binding,calls,send};
}

test('restoring online chat allows an independently bound Codex while the Google default needs rechecking',async t=>{
  const {router,preferences,google,calls,send}=await restart(t);
  preferences.restore();
  assert.equal((await send())[0].text,'Codex response');
  assert.deepEqual(calls,['independent']);
  assert.equal(router.view().activeId,google.id);
  assert.match(router.resolveConnection().error,/订阅/);
});

test('manual enable keeps Google blocked and explicit off stops both routes without changing the default',async t=>{
  const {router,preferences,google,binding,calls,send}=await restart(t,{chatEnabled:false});
  const sendDefault=()=>Array.fromAsync(router.stream({messages:[]}));
  preferences.restore();
  await assert.rejects(send(),{code:'R95_MODEL_DISABLED'});
  assert.equal((await router.inspectLocal(google)).code,'LOCAL_AI_UNVERIFIED');
  await preferences.save({chatEnabled:true});
  await assert.rejects(sendDefault(),{code:'LOCAL_AI_UNVERIFIED'});
  await assert.rejects(router.activate(google.id),{code:'LOCAL_AI_UNVERIFIED'});
  await assert.rejects(router.runProfile('deleted',sendDefault),/不存在/);
  assert.deepEqual(calls,[]);
  await router.runProfile(binding.connectionId,sendDefault);
  await preferences.save({chatEnabled:false});
  await assert.rejects(send(),{code:'R95_MODEL_DISABLED'});
  await assert.rejects(sendDefault(),{code:'R95_MODEL_DISABLED'});
  assert.deepEqual(calls,['independent']);
  assert.equal(router.view().activeId,google.id);
});

test('the settings switch remains available for a configured independent connection, without enabling Google',async t=>{
  const {router,binding}=await restart(t,{chatEnabled:false});
  const {createElement}=await import('react');
  const {renderToStaticMarkup}=await import('react-dom/server');
  const {ConnectionSelection}=await import('../src/connection-selection.mjs');
  globalThis.window={whale:{models:{}}};
  t.after(()=>{delete globalThis.window});
  const render=()=>renderToStaticMarkup(createElement(ConnectionSelection,{type:'model',initial:router.view()}));
  const toggle=html=>html.match(/<button[^>]*data-model-enabled[^>]*>/)?.[0];
  const html=render();
  assert.match(html,/订阅待核实/);
  assert.doesNotMatch(toggle(html),/disabled/);
  await router.save({kind:'codex',id:binding.connectionId,model:''});
  assert.match(toggle(render()),/disabled/);
  assert.throws(()=>router.setEnabled(true),{code:'LOCAL_AI_UNVERIFIED'});
  await router.remove(binding.connectionId);
  assert.match(toggle(render()),/disabled/);
  assert.throws(()=>router.setEnabled(true),{code:'LOCAL_AI_UNVERIFIED'});
});

test('turning chat off while a bound request waits for search policy cannot restart Codex',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {router,preferences,send,calls}=await restart(t,{searchPolicy:()=>{
    entered.resolve();
    return release.promise;
  }});
  preferences.restore();
  const waiting=send();
  await entered.promise;
  await preferences.save({chatEnabled:false});
  release.resolve(false);
  await assert.rejects(waiting,{code:'ABORT_ERR'});
  assert.deepEqual(calls,[]);
  assert.equal(router.codex.enabled,false);
});
