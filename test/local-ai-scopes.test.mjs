import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createSocialPluginBroker} from '../src/buddy-plugin-services/social-plugin-broker.mjs';
import {createWorkRuntimeBroker} from '../src/work-runtime-broker.mjs';
import {groupPhotoPlanner,validatePhotoPlanner} from '../src/group-cg-planner.mjs';

const local=[
  {id:'a',kind:'claude-code',protocol:'claude-cli'},
  {id:'b',kind:'antigravity',protocol:'antigravity-acp'}
].map(p=>({...p,name:'专用连接 '+p.id,model:'sample-model',local:{subscriptionEligible:true}}));
const legacy=[{id:'c',name:'正常连接',kind:'codex',protocol:'codex',model:'old-model'},
  {id:'d',name:'独立 API',kind:'anthropic',protocol:'anthropic-messages',model:'existing-model'}];
const profiles=local.concat(legacy);
function mock(active=local[0]){
  const captureConnection=b=>b?.enabled?profiles.find(p=>p.id===b.connectionId):active;
  return {enabled:true,state:{profiles,activeId:active.id},captureConnection,selected:()=>active,
    resolveConnection:b=>({connectionId:captureConnection(b)?.id,model:captureConnection(b)?.model,error:null}),
    materialize(){assert.fail('private subscriptions must never even be resolved for work')}};
}
async function directory(t){
  const root=await mkdtemp(join(tmpdir(),'local-ai-scopes-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('a verified private model is unavailable in group photo planning, including inheritance through the lead character',()=>{
  for(const {id} of local){
    const dedicated={enabled:true,connectionId:id},group={entryCharacterId:'guest',memberIds:['guest']};
    const cards={guest:{modelBinding:dedicated}};
    const provider=mock();
    const view=groupPhotoPlanner(group,cards,provider);
    assert.match(view.effective.error??'',/本机订阅不支持群组合影/);
    assert.equal(view.effective.connectionId,id);
    assert.deepEqual(view.options.filter(x=>x.available).map(x=>x.id),['c','d']);
    assert.throws(()=>validatePhotoPlanner(group,cards,provider,dedicated),/本机订阅不支持群组合影/);
    assert.deepEqual(validatePhotoPlanner(group,cards,provider,{enabled:true,connectionId:'d'}),{enabled:true,connectionId:'d'});
  }
});
test('the public plugin management channel cannot enumerate private subscription IDs, labels, models or client paths',async t=>{
  const dataRoot=await directory(t);
  await mkdir(join(dataRoot,'social-core'));
  const provider=mock(),account={ref:'media',label:'media',accountId:'123',enabled:true,generation:1};
  const broker=createSocialPluginBroker({dataRoot,accounts:{list:()=>[account],forPlugin:()=>account,secret:()=>({cookie:"demo"}),get:()=>account},
    verifyBilibiliAccount:async()=>({connected:true,accountId:account.accountId}),transport:{},bridge:{},
    getR95:()=>({socialHost:{},socialCatalog:()=>[]}),getProvider:()=>provider});
  try{
    for(const packageName of ['@ai-buddy/bilibili-companion','@ai-buddy/qq-connect']){
      const result=await broker.handlers['social.context.read']({
        identity:{pluginId:'demo',packageName},payload:{purpose:'manage-plugin'},context:{authority:{kind:'app'}},check:async()=>{}});
      assert.deepEqual(result.managedConnections.filter(p=>p.platform==='model').map(p=>p.ref),['c','d']);
      assert.doesNotMatch(JSON.stringify(result),/专用连接|sample-model|claude-code|antigravity/);
    }
    for(const p of local)await assert.rejects(broker.handlers['social.context.read']({
      identity:{pluginId:'bili',packageName:'@ai-buddy/bilibili-companion'},context:{authority:{kind:'app'}},
      payload:{purpose:'bilibili-activity',characterId:'demo',modelConnectionRef:p.id},check:async()=>{}
    }),{code:'R95_CONNECTION_UNAVAILABLE'});
  }finally{await broker.close()}
});
test('a previously captured connection reference cannot start a local work proxy for a subscription',async t=>{
  const dataRoot=await directory(t),provider=mock();
  const broker=createWorkRuntimeBroker({dataRoot,getProvider:()=>provider,env:{}});
  try{
    for(const {id} of local)await assert.rejects(
      broker.connectionLease({binding:{engine:'claude',connectionRef:id}},{jobId:'demo',connectionRefs:[id]}),
      {code:'WORK_CONNECTION_DENIED'});
  }finally{await broker.close()}
});
