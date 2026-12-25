import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ModelRouter} from '../src/model-router.mjs';
import {connectionIdentity} from '../src/service-identity.mjs';

const kinds=['claude-code','antigravity'];
async function sandbox(t,options={}){
  const dataRoot=await mkdtemp(join(tmpdir(),'buddy-local-ai-'));
  const external=[];
  const router=await new ModelRouter({dataRoot,codex:{defaultModel:'test',setEnabled(){}},
    fetchImpl:()=>{external.push('api');throw Error('network disabled')},...options}).ready;
  t.after(async()=>{await router.close();await rm(dataRoot,{recursive:true,force:true});assert.deepEqual(external,[])});
  return Object.assign(router,{fixtureRoot:dataRoot});
}

test('official subscriptions are distinct, keyless and fail closed without trusted billing evidence',async t=>{
  const router=await sandbox(t);
  for(const kind of kinds){
    assert.ok(router.view().presets.some(x=>x.kind===kind),kind);
    const saved=await router.save({kind,model:'default',subscriptionEligible:true,capabilities:{chat:true}});
    assert.equal(saved.keyConfigured,false);
    assert.equal(saved.local.subscriptionEligible,false);
    assert.equal(connectionIdentity(saved).billingRoute,'unknown');
    assert.match(router.resolveConnection({enabled:true,connectionId:saved.id}).error,/订阅/);
    await assert.rejects(router.activate(saved.id),{code:'LOCAL_AI_UNVERIFIED'});
    await assert.rejects(router.test(saved),{code:'LOCAL_AI_UNVERIFIED'});
    for(const fields of [{key:'unused'},{baseUrl:'https://example.org'},{protocol:'anthropic'}]){
      await assert.rejects(router.save({...saved,...fields}),/API|协议/);
    }
  }
  assert.equal((await router.save({kind:'claude',model:'x'})).protocol,'anthropic');
  assert.equal((await router.save({kind:'gemini',model:'y'})).protocol,'gemini');
  assert.equal((await router.save({kind:'codex',model:'z'})).protocol,'codex');
});

test('a file check cannot become an account check, alter billing or leak program paths',async t=>{
  const router=await sandbox(t);
  const state=await router.inspectLocal({kind:'antigravity',executable:'C:\\Program Files\\missing-test-fixture\\agy.exe'});
  assert.equal(state.installed,false);
  assert.equal(state.subscriptionEligible,false);
  assert.equal(state.accountQuota,null);
  assert.equal(state.interactiveSession,false);
  assert.equal(state.gameHost,false);
  assert.equal(state.workExecution,false);
  assert.doesNotMatch(JSON.stringify(state),/Program Files/);
  await assert.rejects(router.inspectLocal({kind:'gemini'}),/本机/);
  await assert.rejects(router.inspectLocal({kind:'claude-code',executable:'\\\\remote\\share\\claude.exe'}),/完整路径/);
  assert.deepEqual(router.view().profiles,[]);
});

test('connection settings separate official sessions, suppress unverified activation and label Codex billing',async t=>{
  const {renderToStaticMarkup}=await import('react-dom/server');
  const {createElement:h}=await import('react');
  const {ModelSettings}=await import('../src/model-settings.mjs');
  const router=await sandbox(t);
  const local=await router.save({kind:'claude-code'});
  await router.save({kind:'codex',model:'fixture'});
  globalThis.window={whale:{models:{}}};
  try{
    const html=renderToStaticMarkup(h(ModelSettings,{initial:router.view()}));
    assert.match(html,/本机 AI/);
    assert.match(html,/API 服务/);
    assert.match(html,/Antigravity/);
    assert.match(html,/计费未确认/);
    const button=html.match(new RegExp('<button[^>]*data-model-use="'+local.id+'"[^>]*>'))?.[0];
    assert.ok(button?.includes('disabled'),button);
  }finally{delete globalThis.window}
});

import {randomUUID} from 'node:crypto';
function harness(t,params={}){
  const runtime=params.kind??kinds[0],state={kind:runtime,loggedIn:true,officialRuntime:true,
    version:runtime==='claude-code'?'2.1.296':'1.6.0',integrationApproved:true,
    route:'personal-subscription',extraCredits:false,quotaAvailable:true,
    toolIsolation:true,supportedVersion:true,serviceAvailable:true,accountRef:'opaque-fixture',
    expiresAt:Date.now()+60000,models:[{id:'fixture'}],...params.state};
  return sandbox(t,{localRuntime:{discover:async()=>({installed:true,path:'fixture.exe',version:state.version}),
      verify:async()=>structuredClone(state),spawnImpl:params.spawnImpl},audit:params.audit}).then(async router=>{
    const draft={kind:runtime,model:'fixture'};
    const profile=await router.save(draft);
    await router.inspectLocal(profile);
    return {state,profile,router};
  });
}
const gather=async stream=>Array.fromAsync(stream);
const turn=(id=randomUUID(),characterId='alice')=>({
  messages:[{role:'user',content:[{type:'text',text:'你好'}]}],system:'仅角色对话',incremental:true,
  cacheContext:{kind:'private',version:1,sessionUuid:'local-only',native:{
    requestId:id,scope:{connectionId:'',personaId:'reader',lifeId:'initial',characterId,conversationId:'dialogue'},
    historyHash:'start',parentMessageId:null}}
});
function request(profile,options=turn()){
  options.cacheContext.native.scope.connectionId=profile.id;
  return options;
}
test('inspection blocks accounts and versions it cannot trust, including status changes before a turn',async t=>{
  const {router,state,profile}=await harness(t);
  assert.ok((await router.inspectLocal(profile)).subscriptionEligible);
  await router.activate(profile.id);
  router.setEnabled(true);
  const ready={...state};
  for(const invalid of [{extraCredits:true},{extraCredits:null},{loggedIn:false},{loggedIn:null},
    {route:'api'},{route:'enterprise'},{quotaAvailable:false},{quotaAvailable:null},
    {toolIsolation:false},{supportedVersion:false},{integrationApproved:false},{expiresAt:1}]){
    Object.assign(state,ready,invalid);
    assert.equal((await router.inspectLocal(profile)).subscriptionEligible,false);
    await assert.rejects(gather(router.stream(request(profile))),/订阅|额度|登录/);
  }
  Object.assign(state,ready);
  await router.inspectLocal(profile);
  for(const opts of [{purpose:'choices'},{purpose:'group'},{gameBinding:true},{purpose:'plugin:example'},{purpose:'work'},{cacheContext:undefined}]){
    await assert.rejects(gather(router.stream({...request(profile),...opts})),{code:'LOCAL_AI_SCOPE'});
  }
  state.extraCredits=true;
  await assert.rejects(gather(router.stream(request(profile))),{code:'LOCAL_AI_CREDITS'});
});

import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const peer=fileURLToPath(new URL('./fixtures/local-ai-peer.mjs',import.meta.url));
function protocol(kind,caseId='success'){
  const calls=[];
  return {kind,calls,spawnImpl(_file,args,options){
    const child=spawn(process.execPath,[peer,kind,caseId,...args],options);
    const data={args,cwd:options.cwd,env:Object.keys(options.env),sent:[],child};
    const write=child.stdin.write.bind(child.stdin);
    child.stdin.write=(line,...rest)=>{data.sent.push(JSON.parse(String(line)));return write(line,...rest)};
    calls.push(data);
    return child;
  }};
}
async function online(t,fixture){
  const scope=await harness(t,fixture);
  await scope.router.activate(scope.profile.id);
  scope.router.setEnabled(true);
  return scope;
}
test('Claude submits one isolated turn over stdin, streams once and records usage without API billing',async t=>{
  const fixture=protocol('claude-code'),log=[];
  const {router,profile}=await online(t,{...fixture,audit:e=>log.push(e)});
  const events=[],opts=request(profile);
  opts.onModelLifecycle=e=>events.push(e.phase);
  const parts=await gather(router.stream(opts));
  assert.deepEqual(parts.filter(p=>p.type==='text-delta').map(p=>p.text),['你','好']);
  assert.equal(parts.at(-1).reason.kind,'stop');
  assert.equal(fixture.calls.length,1);
  const call=fixture.calls[0];
  assert.ok(!JSON.stringify(call.args).includes('你好'));
  assert.equal(call.args.includes('--resume'),false);
  assert.ok(!call.env.some(name=>/key|token|proxy|mcp|claude|vertex|gemini/i.test(name)));
  assert.deepEqual(events,['preparing','send-attempt','confirmed','complete']);
  const usage=router.view().profiles[0].local.usage;
  assert.deepEqual([usage.turns,usage.input,usage.output],[1,12,2]);
  assert.doesNotMatch(JSON.stringify(log),/你好|opaque-fixture|仅角色对话/);
  await assert.rejects(gather(router.stream(opts)),{code:'LOCAL_AI_DUPLICATE'});
  assert.equal(fixture.calls.length,1);
});

test('Antigravity negotiates ACP in an isolated directory, declines permissions and never retries a turn',async t=>{
  for(const mode of ['success','permission','tools','version','stop']){
    const fixture=protocol('antigravity',mode);
    const {router,profile}=await online(t,fixture);
    const run=gather(router.stream(request(profile)));
    if(mode==='success'){
      const parts=await run;
      assert.deepEqual(parts.filter(p=>p.type==='text-delta').map(p=>p.text),['你','好']);
      assert.equal(router.view().profiles[0].local.usage.input,15);
    }else await assert.rejects(run,{code:['permission','tools'].includes(mode)?'LOCAL_AI_TOOL':'LOCAL_AI_PROTOCOL'});
    assert.equal(fixture.calls.length,1);
    const {sent}=fixture.calls[0];
    assert.equal(sent.filter(msg=>msg.method==='session/prompt').length,mode==='version'?0:1);
    if(mode==='permission')assert.equal(sent.at(-1).result.outcome.outcome,'cancelled');
  }
});

import {access} from 'node:fs/promises';
test('session pointers require host commit and matching history, role, account and model',async t=>{
  for(const kind of kinds){
    const fixture=protocol(kind);
    const {router,profile,state}=await online(t,fixture);
    const scope=()=>request(profile);
    const send=async(parent='start',role='alice',action='commit')=>{
      const options=scope(),meta=options.cacheContext.native;
      meta.scope.characterId=role;
      meta.parentMessageId=parent;
      meta.historyHash=parent;
      await gather(router.stream(options));
      if(action==='commit')await router.commitPrivateThread(meta.requestId,{lastMessageId:meta.requestId,historyHash:meta.requestId});
      else await router.discardPrivateThread(meta.requestId);
      return meta.requestId;
    };
    const resumed=()=>fixture.calls.at(-1).args.includes('--resume')||fixture.calls.at(-1).sent.some(m=>m.method==='session/resume');
    const first=await send();
    assert.equal(resumed(),false);
    const second=await send(first);
    assert.equal(resumed(),true);
    const other=await send(second,'bob');
    assert.equal(resumed(),false);
    const third=await send(other,'alice','discard');
    assert.equal(resumed(),false);
    const fourth=await send(third);
    assert.equal(resumed(),false);
    await router.deletePrivateThreads({conversationId:'dialogue'});
    await send(fourth);
    assert.equal(resumed(),false);
    state.accountRef='other-account';
    assert.equal((await router.inspectLocal(profile)).subscriptionEligible,false);
    await assert.rejects(gather(router.stream(scope())),{code:'LOCAL_AI_CHANGED'});
    for(const {cwd} of fixture.calls)await assert.rejects(access(cwd),{code:'ENOENT'});
  }
});

test('safe failure and cancellation close child processes and preserve unknown usage',async t=>{
  for(const [kind,mode] of [['claude-code','invalid'],['claude-code','tools'],['claude-code','error'],['claude-code','hang'],['antigravity','hang']]){
    const fixture=protocol(kind,mode),{router,profile}=await online(t,fixture);
    const opts=request(profile),controller=new AbortController();
    opts.signal=controller.signal;
    if(mode==='hang')opts.onTiming=e=>{if(e.name==='request-submitted')setTimeout(()=>controller.abort(),80)};
    await assert.rejects(gather(router.stream(opts)),error=>{
      assert.doesNotMatch(error.message,/secret|bad-data/);
      assert.equal(error.code,mode==='hang'?'ABORT_ERR':mode==='tools'?'LOCAL_AI_TOOL':'LOCAL_AI_PROTOCOL');
      return true;
    });
    assert.equal(router.view().profiles[0].local.usage.unknown,1);
    assert.equal(fixture.calls.length,1);
    const {child,cwd,sent}=fixture.calls[0];
    assert.ok(child.signalCode!==null||child.exitCode!==null);
    if(kind==='antigravity')assert.ok(sent.some(m=>m.method==='session/cancel'));
    await assert.rejects(access(cwd),{code:'ENOENT'});
  }
});

test('the host character chat delivers and presents exactly one reply per explicit user turn',async t=>{
  const {apply}=await import('../src/adapted/game-core.ts');
  const {createDeferredSaves}=await import('../src/deferred-saves.mjs');
  const {restrictedFileService}=await import('../src/storage.mjs');
  const {companionFixture,memoryStore}=await import('./support/audit-harness.mjs');
  const {createCompanionService}=await import('../src/companion-service.mjs');
  const fixture=protocol('claude-code');
  const {router}=await online(t,fixture);
  const root=router.fixtureRoot,header={id:'whale-companion-local',cwd:root,events:[]};
  const services={fs:restrictedFileService(root),sandboxPolicy:{resolve:()=>({workspaceRoot:root})},
    sessions:{list:()=>[header]},workspaceRegistry:{list:()=>[{path:root}]},agentDefaultModel:router,
    sessionQuery:{listSessions:async()=>[header],listEvents:async()=>[]}};
  const effects=[];
  let service,store;
  const engine=apply({
    deferredSaveRegistry:createDeferredSaves(),deferredSaveScope:root,llm:router,language:()=> 'en',
    dshHomePath:(...parts)=>join(root,'galgame',...parts),inject:(_keys,fn)=>fn(services),on(){},emit(){},
    effect(fn){const cleanup=fn();if(typeof cleanup==='function')effects.push(cleanup);},
    companionSignal:id=>service?.signalFor(id),captureCompanionDelta:value=>service?.captureDelta(value),
  },{enabled:true,singleChatSelection:true,chatModel:'fixture',strictModelErrors:true});
  try{
    await engine.handleAction('settings-get',{});
    store=memoryStore(await companionFixture());
    service=await createCompanionService({store,engine,provider:router,dataRoot:root,getLanguage:()=> 'en',
      automaticWorkAllowed:()=>false,r95Options:{tickAllowed:()=>false}});
    for(const text of ['你好，一','你好，二']){
      const result=await service.chat({text});
      const reply=result.companion?.messages.at(-1);
      assert.equal(reply?.role,'assistant');
      assert.equal(reply?.text,'你好');
      await service.action('companion-private-present',{conversationId:result.companion.activeConversationId,id:reply.id,occurrenceId:reply.occurrenceId});
    }
    assert.equal(fixture.calls.length,2);
    assert.equal(fixture.calls[1].args.includes('--resume'),true);
  }finally{
    await service?.close();await store?.flush();await engine.flushSaves();
    engine.releaseDeferredSaves();for(const cleanup of effects)cleanup();
  }
});

test('after a restart, verification is required again and only the committed session may resume',async t=>{
  const fixture=protocol('antigravity');
  const {router,profile,state}=await online(t,fixture);
  const first=request(profile);
  await gather(router.stream(first));
  await router.commitPrivateThread(first.cacheContext.native.requestId,{lastMessageId:'reply',historyHash:'committed'});
  await router.close();
  const second=await new ModelRouter({dataRoot:router.fixtureRoot,codex:{defaultModel:'fixture',setEnabled(){}},
    fetchImpl:assert.fail,localRuntime:{discover:async()=>({installed:true,path:'fixture.exe',version:state.version}),
      verify:async()=>structuredClone(state),spawnImpl:fixture.spawnImpl}}).ready;
  try{
    assert.throws(()=>second.setEnabled(true),{code:'LOCAL_AI_UNVERIFIED'});
    await second.inspectLocal(profile);
    second.setEnabled(true);
    const options=request(profile);
    Object.assign(options.cacheContext.native,{parentMessageId:'reply',historyHash:'committed'});
    await gather(second.stream(options));
    assert.equal(fixture.calls.length,2);
    assert.equal(fixture.calls[1].sent[1].method,'session/resume');
    assert.equal(second.view().profiles[0].local.usage.turns,2);
    await second.discardPrivateThread(options.cacheContext.native.requestId);
    await second.remove(profile.id);
    assert.equal(second.view().profiles.length,0);
  }finally{await second.close()}
});

test('a changed executable or missing consent invalidates eligibility before any submission',async t=>{
  const fixture=protocol('claude-code');
  const {router,profile}=await online(t,fixture);
  const opts=request(profile);
  await assert.rejects(router.runBackground(profile,()=>gather(router.stream(opts))),{code:'LOCAL_AI_SCOPE'});
  const first=await router.inspectLocal(profile);
  assert.ok(first.subscriptionEligible);
  router.localAI.discover=async()=>({installed:true,version:'9.9.9',path:'changed.exe'});
  await assert.rejects(gather(router.stream(opts)),{code:'LOCAL_AI_UNVERIFIED'});
  assert.equal(fixture.calls.length,0);
});

test('a plugin cannot reuse a verified private connection, including a granted reference',async t=>{
  const {createModelReferenceBroker}=await import('../src/buddy-plugin-services/model-broker.mjs');
  const fixture=protocol('claude-code'),{router,profile}=await online(t,fixture);
  const broker=createModelReferenceBroker({getProvider:()=>router});
  await assert.rejects(broker.request({connectionRefs:[profile.id]},{
    connectionRef:profile.id,messages:[{role:'user',content:'你好'}]
  }),{code:'BUDDY_MODEL_CONNECTION_DENIED'});
  assert.equal(fixture.calls.length,0);
});

import {mkdir,writeFile} from 'node:fs/promises';
import {discoverLocal} from '../src/local-ai-discovery.mjs';
test('Windows discovers the official agy path separately from the desktop app and never executes either', {skip:process.platform!=='win32'},async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),'buddy-discover-'));
  t.after(async()=>rm(root,{recursive:true,force:true}));
  const cli=join(root,'agy','bin'),desktop=join(root,'Programs','Antigravity');
  const options={home:root,appData:root,path:''};
  await mkdir(desktop,{recursive:true});
  await writeFile(join(desktop,'Antigravity.exe'),'not an executable');
  const profile={kind:'antigravity'};
  const first=await discoverLocal(profile,options);
  assert.equal(first.desktopInstalled,true);
  assert.equal(first.installed,false);
  await mkdir(cli,{recursive:true});
  await writeFile(join(cli,'agy.exe'),'not an executable');
  const second=await discoverLocal(profile,options);
  assert.equal(second.path,join(cli,'agy.exe'));
  assert.equal(second.version,null);
  const router=await sandbox(t,{localRuntime:{discover:()=>first,verify:assert.fail,spawnImpl:assert.fail}});
  const info=await router.inspectLocal(profile);
  assert.equal(info.desktopInstalled,true);
  assert.equal(info.interactiveSession,false);
  assert.match(info.message,/agy\.exe/);
  assert.doesNotMatch(JSON.stringify(info),/buddy-discover/);
});

test('evidence belongs to one saved connection and expires on account, service or model uncertainty',async t=>{
  const fixture=protocol('antigravity'),{router,profile,state}=await online(t,fixture);
  const second=await router.save({kind:profile.kind,model:profile.model,name:'other'});
  assert.equal(second.local.subscriptionEligible,false);
  const original={...state};
  for(const [patch,code] of [
    [{serviceAvailable:false},'LOCAL_AI_SERVICE'],[{serviceAvailable:null},'LOCAL_AI_UNVERIFIED'],[{accountRef:' '},'LOCAL_AI_UNVERIFIED'],
    [{models:[{id:'different'}]},'LOCAL_AI_MODEL'],[{models:42},'LOCAL_AI_UNVERIFIED'],
    [{models:[{id:'fixture'},{id:'https://user:pass@odd.invalid'}]},'LOCAL_AI_UNVERIFIED'],
    [{kind:'claude-code'},'LOCAL_AI_UNVERIFIED'],[{extraCredits:true},'LOCAL_AI_CREDITS']
  ]){
    Object.assign(state,original,patch);
    const info=await router.inspectLocal(profile);
    assert.equal(info.code,code);
    assert.equal(info.interactiveSession,false);
    assert.doesNotMatch(JSON.stringify(info),/odd\.invalid|opaque-fixture/);
    await assert.rejects(gather(router.stream(request(profile))),{code});
  }
  assert.equal(fixture.calls.length,0);
});

test('private scope cannot override explicit background, plugin, image, or tool signals',async t=>{
  const fixture=protocol('claude-code'),{router,profile}=await online(t,fixture);
  for(const extra of [{background:true},{tools:[{name:'side-effect'}]},{nativeSearch:{allowed:true}},
    {messages:[{role:'user',content:[{type:'image',url:'x'}]}]},
    {messages:[{role:'user',content:[{type:'text',text:{data:'你好'}}]}]},
    {messages:[{role:'user',content:[]}]},{messages:[{role:'user',content:'   '}]}]){
    await assert.rejects(gather(router.stream({...request(profile),...extra})),{code:'LOCAL_AI_SCOPE'});
  }
  assert.equal(fixture.calls.length,0);
});

test('activation and turns recheck permission without confusing another character or connection',async t=>{
  const fixture=protocol('claude-code'),{router,profile,state}=await online(t,fixture);
  const other=await router.save({kind:profile.kind,model:profile.model,name:'other'});
  const original=state.accountRef;
  state.accountRef='alternate';
  assert.equal((await router.inspectLocal(other)).subscriptionEligible,true);
  await assert.rejects(gather(router.stream(request(profile))),{code:'LOCAL_AI_CHANGED'});
  assert.equal(fixture.calls.length,0);
  state.accountRef=original;
  await router.inspectLocal(profile);
  await gather(router.stream(request(profile)));
  assert.equal(fixture.calls.length,1);
  assert.equal(router.view().profiles.find(x=>x.id===other.id).local.usage,null);
});

test('wire auth, quota, model drift and prior session failures stay local and never retry',async t=>{
  for(const [kind,mode,code,submitted] of [
    ['antigravity','auth','LOCAL_AI_SIGN_IN',0],['antigravity','stale','LOCAL_AI_SESSION',0],
    ['antigravity','model-missing','LOCAL_AI_MODEL',0],['antigravity','model-drift','LOCAL_AI_MODEL',1],
    ['claude-code','auth','LOCAL_AI_SIGN_IN',1],['claude-code','quota','LOCAL_AI_QUOTA',1],
    ['claude-code','credit','LOCAL_AI_BILLING',1],['claude-code','overload','LOCAL_AI_SERVICE',1],
    ['claude-code','model-drift','LOCAL_AI_MODEL',1],['claude-code','no-init','LOCAL_AI_PROTOCOL',1]
  ]){
    const fixture=protocol(kind,mode),{router,profile}=await online(t,fixture);
    const options=request(profile);
    await assert.rejects(gather(router.stream(options)),error=>{
      assert.equal(error.code,code,kind+' '+mode);
      assert.doesNotMatch(error.message,/secret|opaque-fixture/);
      return true;
    });
    const {local}=router.view().profiles[0];
    assert.equal(local.subscriptionEligible,false);
    assert.equal(local.code,code);
    assert.equal(local.usage?.turns??0,submitted);
    assert.equal(local.usage?.unknown??0,submitted);
    await assert.rejects(gather(router.stream(request(profile))),{code});
    assert.equal(fixture.calls.length,1);
    if(kind==='antigravity')assert.equal(fixture.calls[0].sent.filter(x=>x.method==='session/prompt').length,submitted);
  }
});

test('ACP applies a verified model in a grouped catalog, forbids automatic credits and reports partial usage as unknown',async t=>{
  const fixture=protocol('antigravity','switch-model'),{router,profile}=await online(t,fixture);
  const parts=await gather(router.stream(request(profile)));
  assert.equal(parts.at(-1).reason.kind,'stop');
  const {sent,args}=fixture.calls[0];
  assert.deepEqual(sent.map(x=>x.method),['initialize','session/new','session/set_config_option','session/prompt']);
  assert.equal(sent[2].params.value,'fixture');
  assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).useG1Credits,false);
  assert.ok(args.includes('--sandbox'));
  assert.equal(args.includes('--disable-telemetry'),false);
  assert.equal(router.view().profiles[0].local.usage.unknown,1);
});


test('closing during a paused stream drains the local session and persists an uncertain turn', {timeout:5000},async t=>{
  const fixture=protocol('antigravity'),{router,profile}=await online(t,fixture);
  const options=request(profile);
  const stream=router.stream(options);
  const first=await stream.next();
  assert.equal(first.value.text,'你');
  await assert.rejects(router.remove(profile.id),/等待当前对话/);
  await router.close();
  const usage=router.view().profiles[0].local.usage;
  assert.equal(usage.unknown,1);
  assert.equal(router.localAI.sessions.has(options.cacheContext.native.requestId),false);
  assert.equal(fixture.calls.length,1);
  await assert.rejects(access(fixture.calls[0].cwd),{code:'ENOENT'});
  await stream.return();
});

test('post-handshake billing conflicts, optional credits, hidden tools and changed session configuration stop without automatic retry',async t=>{
  for(const [kind,mode,code,count] of [
    ['claude-code','key-source','LOCAL_AI_BILLING',1],['claude-code','unknown-key','LOCAL_AI_BILLING',1],
    ['claude-code','overage','LOCAL_AI_CREDITS',1],['claude-code','warning-unknown','LOCAL_AI_CREDITS',1],
    ['claude-code','rejected','LOCAL_AI_QUOTA',1],['claude-code','server-tool','LOCAL_AI_TOOL',1],
    ['claude-code','billed-other','LOCAL_AI_MODEL',1],
    ['antigravity','credits-on','LOCAL_AI_CREDITS',0],['antigravity','session-mode','LOCAL_AI_TOOL',1],
    ['antigravity','config-missing','LOCAL_AI_MODEL',1],['antigravity','duplicate-model','LOCAL_AI_MODEL',0],
    ['antigravity','credits-update','LOCAL_AI_CREDITS',1],['antigravity','config-shift','LOCAL_AI_PROTOCOL',1]
  ]){
    const fixture=protocol(kind,mode),log=[];
    const {router,profile}=await online(t,{...fixture,audit:row=>log.push(row)});
    const input=request(profile);
    await assert.rejects(gather(router.stream(input)),error=>error.code===code,kind+' '+mode);
    const {local}=router.view().profiles[0];
    assert.equal(local.subscriptionEligible,false);
    assert.equal(local.usage?.unknown??0,count);
    assert.equal(router.localAI.sessions.has(input.cacheContext.native.requestId),false);
    assert.equal(log.filter(x=>x.type==='local-ai-turn'&&x.billingRoute==='subscription').length,0);
    if(mode==='overage'||mode==='credits-on')assert.equal(local.extraCredits,true);
    if(mode==='warning-unknown')assert.equal(local.extraCredits,null);
    await assert.rejects(gather(router.stream(request(profile))),{code});
    assert.equal(fixture.calls.length,1);
    if(kind==='antigravity')assert.equal(fixture.calls[0].sent.filter(x=>x.method==='session/prompt').length,count);
  }
});
test('a low-quota warning with credits explicitly off remains a single included turn, but never enables a generic model alias',async t=>{
  const fixture=protocol('claude-code','included-warning'),{router,profile,state}=await online(t,fixture);
  assert.equal((await gather(router.stream(request(profile)))).at(-1).type,'finish');
  assert.equal(router.view().profiles[0].local.usage.turns,1);
  for(const alias of ['default','auto']){
    state.models=[{id:alias}];
    const draft=await router.save({kind:profile.kind,model:alias});
    assert.equal((await router.inspectLocal(draft)).subscriptionEligible,false);
  }
});
test('a fresh ACP session that reuses a previous role ID is stopped before any of the next role’s text goes out',async t=>{
  for(const finish of ['commit','discard','forget']){
    const fixture=protocol('antigravity','same-session'),{router,profile}=await online(t,fixture);
    const first=request(profile),id=first.cacheContext.native.requestId;
    await gather(router.stream(first));
    if(finish==='discard')await router.discardPrivateThread(id);
    else await router.commitPrivateThread(id,{lastMessageId:'reply',historyHash:'history'});
    if(finish==='forget')await router.deletePrivateThreads({conversationId:'dialogue'});
    const next=request(profile,turn(randomUUID(),'bob'));
    await assert.rejects(gather(router.stream(next)),{code:'LOCAL_AI_SESSION'});
    assert.deepEqual(fixture.calls.at(-1).sent.map(m=>m.method),['initialize','session/new']);
    assert.equal(router.view().profiles[0].local.usage.turns,1);
    assert.equal(router.localAI.sessions.has(next.cacheContext.native.requestId),false);
  }
});

import {LocalSessions,digest} from '../src/local-ai-session.mjs';
test('a saved session cannot be reassigned across characters by a swapped or damaged local record',async t=>{
 const fixture=protocol('antigravity');
 const {router,profile,state}=await online(t,fixture);
 for(const character of ['alice','ben']){
   const options=request(profile,turn(randomUUID(),character));
   await gather(router.stream(options));
   await router.commitPrivateThread(options.cacheContext.native.requestId,{lastMessageId:'reply',historyHash:'history'});
 }
 const source=JSON.parse(await router.localAI.sessions.store.readText());
 const [a,b]=Object.keys(source.sessions);
 assert.ok(a&&b);
 for(const corrupt of [
   v=>{v.sessions[a].scope=v.sessions[b].scope},
   v=>{[v.sessions[a].sessionId,v.sessions[b].sessionId]=[v.sessions[b].sessionId,v.sessions[a].sessionId]},
   v=>{v.sessions[a].sessionId='..'},
   v=>{v.sessions[a].lastMessageId='bad'},
   v=>{v.sessions[a].historyHash=digest('other')},
   v=>{v.sessions[a].sessionId=v.sessions[b].sessionId},
   v=>{v.accounts={}},
   v=>{v.recent=[null]},
   v=>{v.usedSessions='ok'},
   v=>{v.usage[Object.keys(v.usage)[0]].unknown=-1},
   v=>{v.sessions[a].content='forbidden'},
   v=>{v.accounts[digest(profile.id)]=digest('other')}
 ]){
   const value=structuredClone(source);
   corrupt(value);
   const sessions=new LocalSessions(router.fixtureRoot);
   await sessions.store.writeText(JSON.stringify(value));
   await assert.rejects(sessions.load(),{code:'LOCAL_AI_STORE'},String(corrupt));
   await assert.rejects(sessions.load(),{code:'LOCAL_AI_STORE'});
 }
 for(const data of ['null','{"private-data"',JSON.stringify({version:1})]){
   const sessions=new LocalSessions(router.fixtureRoot);
   await sessions.store.writeText(data);
   await assert.rejects(sessions.load(),e=>e.code==='LOCAL_AI_STORE'&&!e.message.includes('private-data'));
 }
 assert.equal(fixture.calls.length,2);
 assert.equal(router.localAI.sessions.linked(profile.id,state.accountRef),true);
});
test('deleting a conversation during the final send check prevents its prompt on both wires',async t=>{
 for(const kind of kinds){
   const fixture=protocol(kind);
   const {router,profile}=await online(t,fixture);
   const opts=request(profile);
   opts.beforeModelSubmit=()=>router.deletePrivateThreads({conversationId:'dialogue'});
   await assert.rejects(gather(router.stream(opts)),{code:'LOCAL_AI_SESSION'});
   assert.equal(fixture.calls.length,1);
   assert.doesNotMatch(JSON.stringify(fixture.calls[0].sent),/你好|session\/prompt/);
   assert.equal(router.view().profiles[0].local.usage,null);
   assert.equal(router.localAI.sessions.has(opts.cacheContext.native.requestId),false);
 }
});
test('a failed turn receipt never leaves a resumable or busy session and masks local paths',async t=>{
 const fixture=protocol('claude-code'),audit=[];
 const {router,profile}=await online(t,{...fixture,audit:row=>{if(row.type==='local-ai-turn')audit.push(row)}});
 const opts=request(profile),sessions=router.localAI.sessions;
 const save=sessions.store.writeText.bind(sessions.store);
 sessions.store.writeText=(txt,...args)=>{
   if(Object.keys(JSON.parse(txt).usage).length)throw Error('profile at private-path');
   return save(txt,...args);
 };
 await assert.rejects(gather(router.stream(opts)),e=>e.code==='LOCAL_AI_STORE'&&!e.message.includes('private-path'));
 assert.equal(sessions.has(opts.cacheContext.native.requestId),false);
 assert.equal(router.localAI.busy(),false);
 assert.equal(router.view().profiles[0].local.subscriptionEligible,false);
 assert.equal(audit.length,1);
 assert.equal(audit[0].usageRecorded,false);
 sessions.store.writeText=save;
 await router.inspectLocal(profile);
 await assert.rejects(gather(router.stream(opts)),{code:'LOCAL_AI_DUPLICATE'});
 await gather(router.stream(request(profile)));
 assert.equal(fixture.calls.length,2);
 assert.ok(!fixture.calls[1].args.includes('--resume'));
});
test('the accepted role, prompt and request id stay fixed while eligibility is checked',async t=>{
 const fixture=protocol('claude-code');
 const {router,profile,state}=await online(t,fixture);
 const opts=request(profile),original=opts.cacheContext.native.requestId;
 router.localAI.verify=async()=>{
   opts.messages[0].content[0].text='another dialogue';
   opts.cacheContext.native.scope.characterId='misplaced';
   opts.cacheContext.native.requestId='switched';
   return structuredClone(state);
 };
 await gather(router.stream(opts));
 const sent=JSON.stringify(fixture.calls[0].sent);
 assert.match(sent,/你好/);assert.doesNotMatch(sent,/another dialogue/);
 assert.equal(router.localAI.sessions.has(original),true);
 await router.commitPrivateThread(original,{lastMessageId:'reply',historyHash:'hash'});
 const pointers=JSON.parse(await router.localAI.sessions.store.readText());
 assert.equal(Object.values(pointers.sessions)[0].scope.characterId,digest('alice'));
});

test('a verified status cannot outlive the official expiry in the main process or an already open settings window',async t=>{
 const fixture=protocol('claude-code');
 const {router,profile,state}=await online(t,fixture);
 const {renderToStaticMarkup}=await import('react-dom/server');
 const {createElement:h}=await import('react');
 const {ModelSettings}=await import('../src/model-settings.mjs');
 const {ConnectionSelection}=await import('../src/connection-selection.mjs');
 const stale=router.view();
 assert.equal(stale.profiles[0].local.subscriptionEligible,true);
 t.mock.timers.enable({apis:['Date'],now:state.expiresAt+500});
 globalThis.window={whale:{models:{}}};
 try{
   const current=router.view().profiles[0].local;
   assert.equal(current.subscriptionEligible,false);
   assert.equal(current.loggedIn,null);
   assert.equal(current.extraCredits,null);
   assert.equal(current.accountQuota,null);
   assert.deepEqual(current.models,[]);
   assert.match(current.message,/过期/);
   const display=renderToStaticMarkup(h(ModelSettings,{initial:stale}));
   assert.doesNotMatch(display,/正在使用|已通过订阅/);
   assert.match(display,/过期/);
   const select=renderToStaticMarkup(h(ConnectionSelection,{type:'model',initial:{...stale,enabled:false}}));
   assert.match(select,/订阅待核实/);
   assert.match(select,/过期/);
   await assert.rejects(gather(router.stream(request(profile))),/过期/);
   assert.equal(fixture.calls.length,0);
 }finally{delete globalThis.window;t.mock.timers.reset();}
});

test('recheck the actual account, model and charges after the session handshake and before submitting any prompt',async t=>{
 for(const [index,kind] of kinds.entries()){
   for(const [change,code] of [[{accountRef:'new-billing-identity'},'LOCAL_AI_CHANGED'],
       [{extraCredits:true},'LOCAL_AI_CREDITS'],[{quotaAvailable:false},'LOCAL_AI_QUOTA'],
       [{models:[{id:'other'}]},'LOCAL_AI_MODEL'],[{toolIsolation:false},'LOCAL_AI_UNVERIFIED']]){
     const fixture=protocol(kind);
     const {router,profile,state}=await online(t,fixture);
     const opts=request(profile,turn(randomUUID(),'profile-'+index));
     opts.beforeModelSubmit=()=>Object.assign(state,change);
     await assert.rejects(gather(router.stream(opts)),e=>e.code===code&&e.modelSubmission?.phase==='not-sent');
     assert.equal(fixture.calls.length,1);
     assert.doesNotMatch(JSON.stringify(fixture.calls[0].sent),/你好|session\/prompt/);
     const info=router.view().profiles[0].local;
     assert.equal(info.subscriptionEligible,false);
     assert.equal(info.usage,null);
     assert.equal(router.localAI.sessions.has(opts.cacheContext.native.requestId),false);
     assert.doesNotMatch(JSON.stringify(info),/new-billing-identity|opaque-fixture/);
   }
 }
});

test('official status commands use only an approved binary and reduce the response to login type before an independent check',async t=>{
  const {officialStatusCheck}=await import('../src/local-ai-preflight.mjs');
  for(const kind of kinds){
    const calls=[],proofs=[];
    const runtime=kind==='claude-code'?'claude.exe':'agy.exe';
    const file={installed:true,version:'2.1.296.0',path:join(tmpdir(),runtime)};
    let approved=false,exit=0,json={loggedIn:true,authMethod:'claude.ai',configDirectory:'test directory',email:'user@example.invalid',secret:'SHOULD_NOT_LEAK'};
    const {createHash}=await import('node:crypto');
    const {writeFile}=await import('node:fs/promises');
    const dir=await mkdtemp(join(await realpath(tmpdir()),'buddy-cli-check-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    file.path=join(dir,runtime);
    await writeFile(file.path,'fixture');
    const stamp={kind,version:file.version,sha256:createHash('sha256').update('fixture').digest('hex')};
    const verify=officialStatusCheck({
      approvedProgram:async()=>approved?stamp:null,
      checkPlan:async input=>{proofs.push(input);return {route:'personal-subscription',loggedIn:true,extraCredits:false};},
      execFileImpl:async(path,args,options)=>{
        assert.equal(path,file.path);
        assert.equal(options.shell,false);
        assert.ok(options.windowsHide&&options.timeout>0&&options.maxBuffer<=131072);
        assert.ok(!Object.keys(options.env).some(k=>/key|token|proxy|claude|vertex|gemini/i.test(k)));
        calls.push(args);
        if(exit)throw Object.assign(Error('user@example.invalid'),{code:exit,stdout:JSON.stringify(json)});
        return {stdout:JSON.stringify(json)};
      }
    });
    assert.equal(await verify({kind,file}),null);
    assert.deepEqual(calls,[]);
    approved=true;
    const ok=await verify({kind,file});
    assert.equal(ok.loggedIn,true);
    assert.equal(ok.version,file.version);
    assert.equal(ok.kind,kind);
    assert.deepEqual(calls,[kind==='claude-code'?['auth','status']:['login','--status']]);
    assert.equal(proofs.length,1);
    assert.doesNotMatch(JSON.stringify({proofs,ok}),/SHOULD_NOT_LEAK|user@example|test directory/);
    if(kind==='claude-code'){
      for(const authMethod of ['api_key','oauth_token','api_key_helper','third_party','other']){
        json.authMethod=authMethod;
        const check=await verify({kind,file});
        assert.ok(!check||check.route!=='personal-subscription');
      }
      json.authMethod='claude.ai';
    }
    exit=1;
    assert.equal((await verify({kind,file})).loggedIn,false);
    exit=2;
    assert.equal(await verify({kind,file}),null);
    assert.equal(proofs.length,1);
    const attempts=calls.length;
    await writeFile(file.path,'different program');
    assert.equal(await verify({kind,file}),null);
    assert.equal(calls.length,attempts);
  }
});

test('a connection test needs a separate trusted click, uses a fresh disposable role, and never activates a saved connection',async t=>{
  for(const kind of kinds){
    const fixture=protocol(kind),events=[];
    const {router,profile}=await harness(t,{...fixture,audit:e=>events.push(e)});
    const {id,model}=profile;
    const selected={kind,id,model};
    let popups=0;
    await assert.rejects(router.test(profile),/角色私聊|单独/);
    await assert.rejects(router.testLocal({...selected,model:'changed'},()=>true));
    await assert.rejects(router.testLocal({...selected,text:'replace the test'},()=>true));
    await assert.rejects(router.testLocal(selected));
    assert.deepEqual(await router.testLocal(selected,()=>false),{cancelled:true,attempts:0});
    assert.equal(fixture.calls.length,0);
    const ask=Promise.withResolvers();
    const started=Promise.withResolvers();
    const first=router.testLocal(selected,async p=>{
      popups++;started.resolve();
      assert.deepEqual(p,{kind,model});
      return ask.promise;
    });
    await started.promise;
    await assert.rejects(router.testLocal(selected,()=>{popups++;return true}),/等待|进行/);
    ask.resolve(true);
    const result=await first;
    assert.equal(popups,1);
    assert.equal(result.attempts,1);
    assert.equal(result.ok,true);
    assert.equal(result.model,model);
    assert.ok(result.completedAt>=result.startedAt);
    assert.equal(result.usage.input,kind==='claude-code'?12:15);
    assert.equal(result.billingConfirmed,false);
    assert.equal(fixture.calls.length,1);
    assert.match(JSON.stringify(fixture.calls[0].sent),/连接成功/);
    assert.doesNotMatch(JSON.stringify({result,events}),/你好|opaque-fixture|连接成功/);
    assert.equal(router.view().profiles[0].local.usage.turns,1);
    assert.equal(router.view().activeId,null);
    assert.equal(router.status().enabled,false);
    assert.equal(router.status().busy,false);
    assert.equal(events.filter(e=>e.type==='local-ai-validation'&&e.attempts===1).length,1);
  }
});

test('connection test refuses drift and preserves the uncertainty of a submitted turn without trying again',async t=>{
  const fixture=protocol('antigravity','stop'),log=[];
  const {router,profile,state}=await harness(t,{...fixture,audit:e=>log.push(e)});
  const selection={kind:profile.kind,id:profile.id,model:profile.model};
  await assert.rejects(router.testLocal(selection,()=>{state.extraCredits=true;return true}),{code:'LOCAL_AI_CREDITS'});
  assert.equal(fixture.calls.length,0);
  state.extraCredits=false;
  await router.inspectLocal(profile);
  const result=await router.testLocal(selection,()=>true);
  assert.equal(result.ok,false);
  assert.equal(result.attempts,1);
  assert.equal(result.billingConfirmed,false);
  assert.equal(result.usage,null);
  assert.equal(fixture.calls.length,1);
  assert.equal(router.view().profiles[0].local.usage.unknown,1);
  assert.equal(log.filter(e=>e.type==='local-ai-validation'&&e.attempts===1&&!e.ok).length,1);
  assert.equal(router.status().busy,false);
});
