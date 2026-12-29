import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {localFailure} from './local-ai-capabilities.mjs';

export const protocolError=()=>localFailure('LOCAL_AI_PROTOCOL','本机客户端未返回可验证的完整结果，请核查官方会话后再决定是否重发');
export const toolError=()=>localFailure('LOCAL_AI_TOOL','此角色会话禁止调用工具，已中断');
export const modelError=()=>localFailure('LOCAL_AI_MODEL','官方客户端的实际模型与核实结果不符，已停止本轮');
export const authError=()=>localFailure('LOCAL_AI_SIGN_IN','请先在官方客户端登录订阅账号');
export const sessionError=()=>localFailure('LOCAL_AI_SESSION','官方会话已失效，重新检查后可手动开启新对话');
export const creditsError=enabled=>Object.assign(localFailure('LOCAL_AI_CREDITS',
  enabled===true?'客户端提示已开启额外点数，本轮已停止。请在官方账户中核对费用。':'客户端无法确认额外点数已关闭，本轮已停止。请在官方账户中核对费用。'),
  {creditsEnabled:enabled===true?true:null});
export const billingError=()=>localFailure('LOCAL_AI_BILLING','官方客户端返回计费或账号限制，已停止本轮');
export const quotaError=()=>localFailure('LOCAL_AI_QUOTA','套餐限额已触发，请在官方客户端核对可用时间');
export const serviceError=()=>localFailure('LOCAL_AI_SERVICE','官方订阅服务暂时不可用，请稍后重新检查');
export const cancelled=()=>localFailure('ABORT_ERR','本机对话已取消');
export const delta=text=>({type:'text-delta',text});
const encode=value=>JSON.stringify(value)+'\n';
export function isolatedEnvironment(cwd,kind){
  const env={};
  // No key, credential helper, proxy, custom endpoint, hook or loader variables.
  for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','HOME','LANG'])
    if(process.env[key])env[key]=process.env[key];
  env.TMP=env.TEMP=env.TMPDIR=cwd;
  if(kind==='antigravity')env.AGY_CLI_DISABLE_AUTO_UPDATE='true';
  return env;
}
export async function runIsolated(context,adapter){
  const {options,file,spawnImpl=spawn}=context;
  const root=resolve(tmpdir()),cwd=await mkdtemp(join(root,'buddy-session-'));
  let child,forced,exited,abort,lock;
  const dispose=async()=>{
    if(abort)options.signal.removeEventListener('abort',abort);
    if(child){
      // A protocol rejection can abandon a paused ACP iterator with rows still in the pipe.
      // Close the pipe without dispatching the buffered rows. A paused async iterator ignores resume().
      child.stdout.on('error',()=>{}).destroy();
      child.stdin.end();
      if(child.exitCode===null&&child.signalCode===null){
        forced??=setTimeout(()=>child.kill(),250);
      }
      await exited;
      clearTimeout(forced);
    }
    if(dirname(resolve(cwd))===root)await rm(cwd,{recursive:true,force:true,maxRetries:3,retryDelay:60});
  };
  try{
    const env=isolatedEnvironment(cwd,context.profile?.kind);
    const args=await adapter.argumentsFor({...context,cwd});
    if(file.officialPin&&context.lockFile){
      lock=await context.lockFile(file,context.profile.kind,cwd);
      if(!lock?.alive())throw localFailure('LOCAL_AI_CHANGED','官方客户端已更新，请重新检查连接。');
    }
    if(context.runtimeLock&&!context.runtimeLock.alive())
      throw localFailure('LOCAL_AI_CHANGED','官方客户端已更新，请重新检查连接。');
    options.signal.throwIfAborted();
    child=spawnImpl(file.path,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
    let broken=false;
    exited=new Promise(resolve=>{
      child.once('error',()=>{broken=true;resolve(false)});
      child.once('close',code=>resolve(code===0));
    });
    child.stdin.on('error',()=>{broken=true;child.kill()});
    child.stderr.on('error',()=>{}).resume();
    const send=value=>{
      if(broken||!child.stdin.writable)throw protocolError();
      child.stdin.write(encode(value));
    };
    const session={...context,send,cwd,child,exited,
      ...(context.profile?.kind==='antigravity'&&{launchArgs:args})};
    abort=()=>{
      try{adapter.cancel?.(session)}catch{}
      child.stdin.end();
      forced??=setTimeout(()=>child.kill(),120);
    };
    options.signal.addEventListener('abort',abort,{once:true});
    if(options.signal.aborted){abort();throw cancelled()}
    async function* events(){
      let buffer='',bytes=0;
      for await(const chunk of child.stdout.setEncoding('utf8')){
        if(options.signal.aborted)throw cancelled();
        if((bytes+=Buffer.byteLength(chunk))>8*1024*1024)throw protocolError();
        buffer+=chunk;
        let pos;
        while((pos=buffer.indexOf('\n'))!==-1){
          const raw=buffer.slice(0,pos).trim();
          buffer=buffer.slice(pos+1);
          if(!raw)continue;
          let value;
          try{value=JSON.parse(raw)}catch{throw protocolError()}
          if(!value||typeof value!=='object'||Array.isArray(value))throw protocolError();
          options.onStreamActivity?.();
          yield value;
        }
      }
      if(options.signal.aborted)throw cancelled();
      if(buffer.trim()||broken)throw protocolError();
    }
    session.events=events();
    return {session,dispose};
  }catch(error){
    await lock?.release();
    lock=null;
    await dispose();
    if(options.signal.aborted)throw cancelled();
    if(error?.code==='LOCAL_AI_CHANGED')throw error;
    throw protocolError();
  }finally{await lock?.release();}
}
