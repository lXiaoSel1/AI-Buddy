import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

test('offline trial sends only to a fixed simulated peer, resumes committed chats and supports cancellation', {timeout:25000},async t=>{
  const {createTrialChat}=await import('./support/local-ai-trial.mjs');
  const root=await mkdtemp(join(tmpdir(),'buddy-trial-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const proof={},chat=await createTrialChat({root,proof});
  const finish=async()=>{
    for(let i=0;i<175;i++){
      const status=chat.progress();
      if(!status.busy)return status;
      await wait(25);
    }
    assert.fail('The trial did not settle');
  };
  try{
    await assert.rejects(chat.start({kind:'api',role:'lan',body:'你好'}));
    for(const kind of ['claude-code','antigravity']){
      const ask=(role,scenario)=>chat.start({kind,role,scenario,body:'你好，今天去哪？'});
      await ask('cheng');
      await assert.rejects(ask('cheng'));
      const first=await finish();
      assert.equal(first.code,'ok',JSON.stringify(first));
      assert.equal(first.resumed,false);
      assert.match(first.text,/渡口/);
      await ask('cheng');
      assert.equal((await finish()).resumed,true);
      await ask('lan');
      const other=await finish();
      assert.equal(other.code,'ok',JSON.stringify(other));
      assert.equal(other.resumed,false);
      assert.match(other.text,/钟楼/);
      await ask('cheng','quota');
      assert.equal((await finish()).code,'LOCAL_AI_QUOTA');
      assert.equal(proof.offlineChat[kind].started,3);
      await ask('cheng');
      assert.equal((await finish()).resumed,true);
      await ask('lan','slow');
      for(let i=0;i<100&&!chat.progress().submitted;i++)await wait(20);
      assert.equal(chat.progress().submitted,true);
      await chat.cancel();
      const aborted=await finish();
      assert.equal(aborted.code,'ABORT_ERR');
      assert.deepEqual([aborted.usage.turns,aborted.usage.unknown],[5,1]);
      assert.equal(proof.offlineChat[kind].started,5);
    }
    assert.doesNotMatch(JSON.stringify(proof),/你好|渡口|钟楼|sessionId|accountRef/);
  }finally{await chat.close()}
});
