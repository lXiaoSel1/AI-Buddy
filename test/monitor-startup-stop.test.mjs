// d2m s-quit-slow：首装时安装器在程序刚就绪就要求退出。用量监控此刻还在首次读 Codex/Claude 历史，
// 关闭要等首次读完（隔离实测：全新数据目录 + 本机真实历史，退出 120 秒后 MONITOR_WORKER_CLOSE_TIMEOUT；
// 监控根为空时 0.5 秒退出）。修法：收到关闭先叫停首次读取，读到哪算哪、照常落盘，下次启动接着读。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMonitorWorkerLifecycle} from '../src/monitor-worker-lifecycle.mjs';
import {TokenMonitor} from '../src/token-monitor.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const meta=id=>({type:'session_meta',timestamp:'2026-10-25T05:00:00Z',payload:{id,cwd:'E:/d2m-monitor-stop',model_provider:'openai'}});
const usage=input=>({type:'event_msg',timestamp:'2026-10-25T05:01:00Z',payload:{type:'token_count',info:{total_token_usage:{input_tokens:input,output_tokens:10}}}});

test('a close request stops startup work at once and still closes after startup settles',async()=>{
  const ready=deferred(),events=[];
  const lifecycle=createMonitorWorkerLifecycle({ready:ready.promise,stop:()=>events.push('stop'),run:async()=>{},
    close:async()=>events.push('close'),postMessage:value=>events.push(value.type)});
  const closing=lifecycle.dispatch({type:'close'});
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(events,['stop'],'先叫停首次读取，关闭本身仍排在启动之后');
  ready.resolve();
  await closing;
  assert.deepEqual(events,['stop','close','closed']);
});

async function sessions(t,count){
  const root=await mkdtemp(join(tmpdir(),'d2m-monitor-stop-')),logs=join(root,'sessions');
  await mkdir(logs,{recursive:true});
  // 清理放在最后一个 after 里：监控关完再删目录（after 按注册顺序执行）。
  const cleanup=[];t.after(async()=>{for(const close of cleanup.reverse())await close();await rm(root,{recursive:true,force:true});});
  const lines=JSON.stringify(meta('x'))+'\n'+(JSON.stringify(usage(100))+'\n').repeat(40);
  for(let index=0;index<count;index++)
    await writeFile(join(logs,`rollout-${String(index).padStart(5,'0')}.jsonl`),lines.replace('"x"',JSON.stringify('s'+index)));
  return {root,logs,dataRoot:join(root,'data'),cleanup};
}
const open=f=>new TokenMonitor({roots:[{provider:'codex',path:f.logs}],home:f.root,dataRoot:f.dataRoot,persistentHistory:true});

test('stopping the monitor during its first history read ends startup early and the next start finishes the read',async t=>{
  const f=await sessions(t,1500);
  const monitor=open(f);
  f.cleanup.push(()=>monitor.close().catch(()=>{}));
  const starting=monitor.start();
  for(const stop=Date.now()+20000;!(monitor.legacy?.progress?.scanned>0)&&Date.now()<stop;)await new Promise(done=>setTimeout(done,2));
  assert.ok(monitor.legacy?.progress?.scanned>0,'首次读取已经开始');
  monitor.stop();
  await starting;
  const read=monitor.legacy.files.size;
  assert.ok(read<1500,`叫停后不再读完全部 1500 个文件（读了 ${read}）`);
  await monitor.close();
  const again=open(f);
  f.cleanup.push(()=>again.close());
  await again.start();
  assert.equal(again.legacy.snapshot().sessions.filter(row=>row.provider==='codex').length,1500,'下次启动接着读，一份不少');
});

test('stopping before the history reader exists skips it entirely',async t=>{
  const f=await sessions(t,3);
  const monitor=open(f);
  f.cleanup.push(()=>monitor.close().catch(()=>{}));
  const starting=monitor.start();
  monitor.stop();
  await starting;
  assert.equal(monitor.legacy,undefined,'没开始的首次读取不再启动');
  await monitor.close();
});
