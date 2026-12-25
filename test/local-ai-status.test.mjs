import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempDisposable,writeFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {officialStatusCheck} from '../src/local-ai-preflight.mjs';
import {eligibility} from '../src/local-ai-capabilities.mjs';
import {LocalAIProvider} from '../src/local-ai-provider.mjs';

const active='permitted-model',other='different-model';
const future=()=>Date.now()+60_000;
const kindA='antigravity',kindC='claude-code';
async function demo(t,kind,version=kind===kindA?'1.5.22.0':'2.1.318.0'){
  const root=await mkdtempDisposable(join(await realpath(tmpdir()),'isolated-login-'));
  t.after(()=>root.remove());
  const name=kind===kindA?'agy.exe':'claude.exe';
  const sha256=createHash('sha256').update(name).digest('hex');
  const file={path:join(root.path,name),installed:true,version};
  await writeFile(file.path,name);
  const profile={id:'local',kind,model:active};
  const state={file,profile,pin:{kind,version,sha256},calls:[],proofs:[],
    auth:{loggedIn:true,authMethod:'claude.ai',loginExpiresAt:null,account:'account@invalid.test',secret:'private-field'},
    plan:{kind,version,sha256,accountRef:'opaque-id',integrationApproved:true,toolIsolation:true,serviceAvailable:true,
      route:'personal-subscription',extraCredits:false,quotaAvailable:true,expiresAt:future(),
      models:[{id:active},{id:other}],raw:'private-field'},
    quota:{accountRef:'opaque-id',model:active,available:true,expiresAt:future(),origin:'private-field'}};
  // The fixture decoder is supplied only by the host for this exact build.
  // Its input shape is deliberately synthetic, not an assumed vendor schema.
  state.usage={fake:true,value:state.quota};
  state.pin.decodeUsage=body=>body?.fake?body.value:null;
  const verify=officialStatusCheck({
    approvedProgram:async()=>state.pin,
    checkPlan:async request=>{state.proofs.push(request);await state.onPlan?.();return state.plan},
    execFileImpl:async(path,args,options)=>{
      assert.equal(path,file.path);
      assert.equal(options.shell,false);
      assert.equal(options.windowsHide,true);
      assert.ok(options.maxBuffer<=131072);
      state.calls.push(args);
      if(args[0]==='usage'){
        assert.deepEqual(args,['usage','--json']);
        if(state.failed)throw Object.assign(Error('private-field'),{code:1});
        if(state.bad)return {stdout:'{invalid'};
        return {stdout:JSON.stringify(state.usage)};
      }
      assert.deepEqual(args,kind===kindA?['login','--status']:['auth','status']);
      return {stdout:JSON.stringify(state.auth)};
    }
  });
  state.provider=new LocalAIProvider({discover:async()=>file,verify,dataRoot:root.path,spawnImpl:assert.fail});
  state.read=async(model=active)=>verify({kind,file,model});
  state.decision=async()=>eligibility(profile,await state.read());
  return state;
}

test('Claude account dates cap a proof. Expired and malformed dates cannot be turned into a live subscription',async t=>{
  const demoC=await demo(t,kindC);
  for(const end of [new Date(Date.now()-1000).toISOString(),'yesterday',false,'2035-13-01T00:00:00Z','2035-02-30T00:00:00Z']){
    demoC.auth.loginExpiresAt=end;
    assert.equal((await demoC.decision()).subscriptionEligible,false);
  }
  assert.deepEqual(demoC.proofs,[]);
  const until=Date.now()+30_000;
  demoC.auth.loginExpiresAt=new Date(until).toISOString();
  const result=await demoC.read();
  assert.equal(result.expiresAt,until);
  assert.equal(eligibility(demoC.profile,result).subscriptionEligible,true);
  assert.doesNotMatch(JSON.stringify({result,proofs:demoC.proofs}),/account@invalid|private-field/);
  demoC.auth.loginExpiresAt=null;
  demoC.plan=undefined;
  assert.equal((await demoC.decision()).subscriptionEligible,false);
});

test('an account reply alone cannot certify a disabled policy or a changed executable',async t=>{
  for(const kind of [kindC,kindA]){
    const d=await demo(t,kind);
    d.plan.integrationApproved=false;
    assert.equal((await d.decision()).subscriptionEligible,false);
    assert.equal(d.calls.length,1);
    d.plan.integrationApproved=true;
    d.plan.sha256='0'.repeat(64);
    assert.equal((await d.decision()).subscriptionEligible,false);
    d.plan.sha256=d.pin.sha256;
    d.onPlan=()=>writeFile(d.file.path,'replaced');
    assert.equal((await d.decision()).subscriptionEligible,false);
    assert.ok(d.calls.every(([which])=>which!=='usage'));
  }
});

test('official quota is local to a supported binary, model, account and validity window',async t=>{
  const d=await demo(t,kindA);
  const cap=Date.now()+25_000;
  d.quota.expiresAt=cap;
  const valid=await d.read();
  assert.deepEqual(d.calls,[['login','--status'],['usage','--json']]);
  assert.equal(valid.expiresAt,cap);
  assert.equal(eligibility(d.profile,valid).subscriptionEligible,true);
  assert.equal(eligibility({...d.profile,model:other},valid).subscriptionEligible,false);
  assert.doesNotMatch(JSON.stringify({valid,proofs:d.proofs}),/private-field|account@invalid/);
  const ui=await d.provider.inspect(d.profile);
  assert.equal(ui.subscriptionEligible,true);
  assert.equal(ui.accountQuota,true);
  assert.doesNotMatch(JSON.stringify(ui),/opaque-id|private-field|account@invalid|\.exe/);
  assert.equal(d.provider.status({...d.profile,model:other}).subscriptionEligible,false);
  assert.equal(d.provider.status({...d.profile,model:other}).accountQuota,null);
  const preset=await d.provider.inspect({...d.profile,model:'default'});
  assert.equal(preset.subscriptionEligible,false);
  assert.deepEqual(preset.models.map(entry=>entry.id),[active,other]);
  assert.equal(preset.accountQuota,null);
  const reset=Date.now()+100_000;
  d.quota.available=false;
  d.quota.resetAt=reset;
  const limited=await d.provider.inspect(d.profile);
  assert.equal(limited.subscriptionEligible,false);
  assert.equal(limited.accountQuota,false);
  assert.equal(limited.quotaResetAt,reset);
  assert.equal(limited.code,'LOCAL_AI_QUOTA');
});

test('unreadable quota never becomes zero cost, login success or an API key fallback',async t=>{
  const old=await demo(t,kindA,'1.5.21');
  assert.equal((await old.decision()).subscriptionEligible,false);
  assert.deepEqual(old.calls,[['login','--status']]);
  const d=await demo(t,kindA);
  for(const modify of [{model:other},{accountRef:'different'},{available:'true'},{expiresAt:Date.now()-5}]){
    d.usage.value={...d.quota,...modify};
    assert.equal((await d.decision()).subscriptionEligible,false);
  }
  d.usage={fake:false};
  assert.equal((await d.decision()).subscriptionEligible,false);
  d.bad=true;
  assert.equal((await d.decision()).subscriptionEligible,false);
  d.failed=true;
  const check=await d.provider.inspect(d.profile);
  assert.equal(check.subscriptionEligible,false);
  assert.notEqual(check.loggedIn,false);
  assert.doesNotMatch(JSON.stringify(check),/private-field/);
  d.failed=d.bad=false;
  d.usage={fake:true,value:d.quota};
  d.plan.quotaAvailable=false;
  assert.equal((await d.decision()).code,'LOCAL_AI_QUOTA');
  d.plan.quotaAvailable=true;
  delete d.pin.decodeUsage;
  assert.equal((await d.decision()).subscriptionEligible,false);
});
