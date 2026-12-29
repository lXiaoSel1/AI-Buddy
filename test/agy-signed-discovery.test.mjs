import {test} from 'node:test';
import assert from 'node:assert/strict';
import {officialClients} from '../src/official-local-clients.mjs';
import {mkdtempDisposable,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Explicit opt-in. Only exercise package identity and offline help,
// never a profile, account, model or ACP session.
test('installed signed agy can be recognized after an in-place update without account access',
  {skip:!process.env.AI_BUDDY_TEST_SIGNED_AGY},async t=>{
  const file=await officialClients.discover({kind:'antigravity',executable:process.env.AI_BUDDY_TEST_SIGNED_AGY});
  assert.equal(file.installed,true);
  assert.equal(file.officialPin,true);
  assert.match(file.version,/^\d+\.\d+\.\d+/);
  assert.equal(await officialClients.verifyFile(file,'antigravity'),true);
  assert.equal(await officialClients.verifyFile({...file,version:'0.0.0'},'antigravity'),false);
  assert.equal(await officialClients.verifyFile(file,'claude-code'),false);
  const root=await mkdtempDisposable(join(tmpdir(),'agy-lock-test-'));
  t.after(()=>root.remove());
  const lock=await officialClients.lockFile(file,'antigravity',root.path);
  assert.ok(lock);
  try{
    assert.equal(lock.alive(),true);
    assert.equal(lock.sha256,file.clientProof.sha256);
    assert.equal(file.clientProof.policyChecked,true);
  }finally{await lock.release();}
  assert.equal(lock.alive(),false);
  const executable=join(await realpath(root.path),'agy.exe');
  await writeFile(executable,'AGY_CLI_DISABLE_AUTO_UPDATE Antigravity ACP Server');
  const unsigned=await officialClients.discover({kind:'antigravity',executable});
  assert.equal(unsigned.issue,'LOCAL_AI_SIGNATURE');
  assert.equal(unsigned.officialPin,false);
  console.log('verified Antigravity CLI',file.version);
});
