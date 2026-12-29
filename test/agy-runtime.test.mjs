import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createAgyInspector} from '../src/antigravity-runtime.mjs';
import {officialClients} from '../src/official-local-clients.mjs';

const replies={
  '--version':'v2.12.45',
  '--help':'  --settings  allowed\n  acp   connect\n  login    sign in\n  usage   quota',
  'acp --help':'  --agent\n  --include-default-customizations\n  --process-per-session\n  --sandbox\n  --new-switch',
  'usage --help':'  --json',
  'login --help':'  --status'
};
const content='AGY_CLI_DISABLE_AUTO_UPDATE Antigravity ACP Server';
const hash=value=>createHash('sha256').update(value).digest('hex');
async function fixture(t,opts={}){
  const root=await mkdtempDisposable(join(tmpdir(),'test-agy-inspect-'));
  t.after(()=>root.remove());
  const path=join(await realpath(root.path),'agy.exe');
  await writeFile(path,content);
  const calls=[];
  const inspector=createAgyInspector({
    acquire:async file=>{assert.equal(file,path);calls.push('signature');
      return {sha256:hash(content),alive:()=>true,release(){}};},
    execute:async(file,args,{cwd,env,shell})=>{
      assert.equal(file,path);
      assert.equal(shell,false);
      for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])assert.equal(env[k],cwd);
      assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE,'true');
      assert.equal(env.GOOGLE_API_KEY,undefined);
      const key=args[0]==='--settings'?'acp --help':args.join(' ');
      if(args[0]==='--settings'){
        const settings=JSON.parse(args[1]);
        assert.equal(args.at(-1),'--help');
        for(const field of ['useG1Credits','allowNonWorkspaceAccess','permissions']){
          if(settings[field]==='invalid')throw Object.assign(Error('test'),{code:1,stderr:'invalid value for setting "'+field+'"'});
        }
        assert.equal(settings.useG1Credits,false);
        assert.ok(settings.permissions.deny.includes('download_url(*)'));
      }
      calls.push(key);
      return {stdout:'',stderr:replies[key]};
    },...opts
  });
  return {...inspector,calls,file:{installed:true,path,version:'9.9.9'}};
}
test('new signed version with compatible flags is learned offline, pinned to bytes and process',async t=>{
  const {inspect,verifyFile,calls,file}=await fixture(t);
  const found=await inspect(file);
  assert.equal(found.officialPin,true);
  assert.equal(found.version,'2.12.45');
  assert.equal(calls[0],'signature');
  assert.deepEqual(calls.slice(1).sort(),Object.keys(replies).sort());
  assert.ok(await verifyFile({...found},'antigravity'));
  assert.equal(await verifyFile(structuredClone(found),'antigravity'),false);
  assert.equal(await officialClients.verifyFile(found,'antigravity'),false);
  assert.equal((await inspect(file)).version,found.version);
  assert.equal(calls.length,6);
  await writeFile(file.path,content+' replaced');
  assert.equal(await verifyFile(found,'antigravity'),false);
  assert.equal((await inspect(file)).issue,'LOCAL_AI_SIGNATURE');
  assert.equal(calls.length,7);
});
test('signature failure or a changed digest never runs a probe',async t=>{
  for(const acquire of [async()=>null,async()=>({sha256:hash('other'),release(){}}),async()=>{throw Error('sensitive text');}]){
    const {inspect,file,calls}=await fixture(t,{acquire});
    const result=await inspect(file);
    assert.equal(result.issue,'LOCAL_AI_SIGNATURE');
    assert.equal(result.version,null);
    assert.ok(!result.officialPin);
    assert.deepEqual(calls,[]);
  }
});
test('probe requires sandbox, isolated ACP, settings, login and usage flags',async t=>{
  for(const key of Object.keys(replies)){
    const {inspect,file}=await fixture(t,{execute:async(_,args)=>{
      const name=args[0]==='--settings'?'acp --help':args.join(' ');
      return {stdout:name===key?' --sandbox-other --json-in-description':replies[name],stderr:''};
    }});
    assert.equal((await inspect(file)).issue,'LOCAL_AI_INCOMPATIBLE',key);
  }
});
test('replacement during the first probe blocks the other probes',async t=>{
  let count=0;
  const {inspect,file}=await fixture(t,{execute:async(path,args)=>{
    count++;
    await writeFile(path,content+' changed');
    return {stdout:replies[args.join(' ')],stderr:''};
  }});
  assert.equal((await inspect(file)).issue,'LOCAL_AI_CHANGED');
  assert.equal(count,1);
});
test('advertising flags but ignoring malformed safety settings cannot approve an update',async t=>{
  const {inspect,file}=await fixture(t,{execute:async(_,args)=>({
    stdout:replies[args[0]==='--settings'?'acp --help':args.join(' ')],stderr:''
  })});
  assert.equal((await inspect(file)).issue,'LOCAL_AI_INCOMPATIBLE');
});
