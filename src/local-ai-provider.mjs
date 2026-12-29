import {randomUUID} from 'node:crypto';
import {takeGoogleTurn} from './google-group-turn.mjs';
import {createModelSubmission} from './model-submission.mjs';
import {codexMessageText} from './codex-thread-wire.mjs';
import {LocalSessions,digest} from './local-ai-session.mjs';
import {runIsolated,protocolError,cancelled} from './local-ai-process.mjs';
import * as antigravity from './antigravity-acp-provider.mjs';
import * as claude from './claude-code-provider.mjs';
import {officialStatusCheck} from './local-ai-preflight.mjs';
import {discoverLocal} from './local-ai-discovery.mjs';
import {eligibility,freshUntil,localFailure,localPreset,modelCatalog} from './local-ai-capabilities.mjs';

const validMessage=m=>{
  if(!['assistant','user'].includes(m?.role))return false;
  if(typeof m.content==='string')return !!m.content.trim();
  return Array.isArray(m.content)&&m.content.length>0&&m.content.every(p=>
    p?.type==='text'&&typeof p.text==='string')&&m.content.some(p=>p.text.trim());
};
const validation=Symbol('connection test');
const tri=v=>typeof v==='boolean'?v:null;
const sameProgram=(a,b)=>a.path===b.path&&a.version===b.version&&a.clientProof?.sha256===b.clientProof?.sha256;

// Evidence belongs to this process. Never accept it from a settings draft, plugin or persisted profile.
export class LocalAIProvider {
  #checks=new Map();
  #turns=new Set();
  busy(connectionId){return [...this.#turns].some(t=>connectionId==null||connectionId===t.connectionId);}
  async settle(requestId){
    const jobs=[...this.#turns].filter(t=>requestId==null||t.requestId===requestId);
    await Promise.all(jobs.map(t=>t.done));
  }
  constructor({discover=discoverLocal,approvedProgram,checkPlan,verify=officialStatusCheck({approvedProgram,checkPlan}),verifyPlan,verifyFile,lockFile,dataRoot,audit,spawnImpl}={}){
    this.sessions=new LocalSessions(dataRoot);
    Object.assign(this,{discover,verify,verifyPlan,verifyFile,lockFile,dataRoot,audit,spawnImpl});
  }
  key(p){return JSON.stringify([p.id,p.kind,p.executable||'',p.kind==='antigravity'?p.model:null]);}
  forget(p){
    for(const key of this.#checks.keys())if(JSON.parse(key)[0]===p.id)this.#checks.delete(key);
  }
  status(profile,check=this.#checks.get(this.key(profile))){
    const {file,evidence,blocked}=check??{};
    const linked=typeof evidence?.accountRef==='string'&&evidence.accountRef.trim()&&
      this.sessions.linked(profile.id,evidence.accountRef);
    const changed=typeof evidence?.accountRef==='string'&&evidence.accountRef.trim()&&!linked;
    let decision=eligibility(profile,evidence);
    if(file?.installed===false)decision={...eligibility(profile,null),message:profile.kind==='antigravity'
      ?'没有找到 agy.exe，桌面应用不能代替官方命令行版。':'没有找到 claude.exe，请检查官方命令行版的安装位置。'};
    if(changed)decision={subscriptionEligible:false,code:'LOCAL_AI_CHANGED',message:'订阅账号已切换，请另建连接'};
    if(blocked)decision={subscriptionEligible:false,...blocked};
    const enabled=decision.subscriptionEligible;
    const usage=linked?this.sessions.usage(digest([profile.id,evidence.accountRef])):null;
    const available=blocked||changed||!freshUntil(evidence?.expiresAt)?null:evidence;
    const quota=available?.quotaModel!=null&&available.quotaModel!==profile.model?null:available;
    const models=modelCatalog(available);
    const listed=id=>models.some(row=>row.id===id)?id:null;
    return {...decision,usage,installed:tri(file?.installed),version:file?.version??null,
      desktopInstalled:tri(file?.desktopInstalled),desktopVersion:file?.desktopVersion??null,
      loggedIn:blocked?.code==='LOCAL_AI_SIGN_IN'?false:tri(available?.loggedIn),extraCredits:blocked?.code==='LOCAL_AI_CREDITS'?tri(blocked.creditsEnabled):tri(available?.extraCredits),
      accountQuota:blocked?.code==='LOCAL_AI_QUOTA'?false:tri(quota?.quotaAvailable),
      checkedAt:check?.checkedAt??null,expiresAt:available?.expiresAt??null,
      quotaResetAt:freshUntil(quota?.quotaResetAt)?quota.quotaResetAt:null,
      models,tier:available?.tier??null,
      ...(profile.kind==='antigravity'&&{quotaModel:listed(available?.quotaModel),defaultModel:listed(available?.defaultModel)}),
      interactiveSession:enabled,characterProfile:enabled,sessionResume:enabled&&evidence.sessionResume!==false,
      toolIsolation:available?.toolIsolation===true,usageReporting:enabled&&evidence.usageReporting===true,
      groupInteraction:enabled&&profile.kind==='antigravity'&&evidence.groupInteraction===true,
      gameHost:false,workExecution:false,structuredOutput:false};
  }
  async #read(profile,inspection){
    const file=await this.discover(profile);
    if(inspection)inspection.file={...file};
    if(profile.kind==='antigravity'&&file.issue)
      return {file,evidence:{kind:profile.kind,issue:file.issue,expiresAt:Date.now()+60000}};
    const candidate=file.installed&&file.version&&file.path&&this.verify?
      await this.verify({kind:profile.kind,model:profile.model,file:{...file}}):null;
    const evidence=candidate?.version===file.version&&candidate?.kind===profile.kind?structuredClone(candidate):null;
    return {file:{...file},evidence};
  }
  async inspect(profile,remember=true){
    const key=this.key(profile),check={};
    if(remember)this.#checks.set(key,check);
    try{
      const {file,evidence}=await this.#read(profile,check);
      if(evidence)await this.sessions.load();
      if(remember&&this.#checks.get(key)!==check)throw localFailure('LOCAL_AI_CHANGED','连接状态已变化，请重新核实');
      Object.assign(check,{file,evidence,checkedAt:Date.now()});
      // An unsaved preview can show the concrete checked choice. No proof is
      // retained and a saved "default" can never pass the send-time checks.
      if(!remember&&profile.kind==='antigravity'&&profile.model==='default'&&evidence?.quotaModel)
        return this.status({...profile,model:evidence.quotaModel},check);
      return this.status(profile,check);
    }catch(error){
      if(error?.code==='LOCAL_AI_CHANGED'||error?.code==='LOCAL_AI_STORE')throw error;
      check.blocked={code:'LOCAL_AI_UNVERIFIED',message:'无法完成本机订阅核验，请重新检查'};
      if(error?.killed||error?.code==='ETIMEDOUT'||error?.name==='TimeoutError')
        check.blocked.message='官方客户端核验超时，没有发送消息。请稍后重试。';
      return this.status(profile,check);
    }
  }
  async *stream(profile,options){
    const {promise:done,resolve}=Promise.withResolvers();
    const turn={connectionId:profile.id,requestId:options.cacheContext?.native?.requestId,done};
    this.#turns.add(turn);
    const stream=this.#deliver(profile,options);
    // A renderer may stop consuming immediately after a delta. Explicitly release the
    // suspended generator on cancellation so the process and the usage journal also settle.
    const release=()=>{
      options.signal.removeEventListener('abort',cancel);
      this.#turns.delete(turn);
      resolve();
    };
    const cancel=()=>{void stream.return().then(release,release)};
    options.signal.addEventListener('abort',cancel,{once:true});
    try{options.signal.throwIfAborted();yield* stream}finally{release()}
  }
  async *#deliver(profile,options){
    // Pin the pending role and dialogue before verification or filesystem IO yields.
    const source=options.cacheContext?.native;
    const meta={...source,scope:{...source?.scope}},scope=meta.scope;
    const {sessionUuid}=options.cacheContext??{},system=options.system;
    profile={...profile};
    const group=options.cacheContext?.kind==='group'&&options.purpose==='group-chat';
    const grant=group?takeGoogleTurn(options.googleTurn,{profile,scope,requestId:meta.requestId}):null;
    if(!group&&(options.purpose&&options.purpose!=='galgame'||options.cacheContext?.kind!=='private')||
        options.background||options.gameBinding||options.nativeSearch||scope?.connectionId!==profile.id||
        [meta.requestId,scope.characterId,scope.personaId,scope.lifeId,scope.conversationId,sessionUuid].some(v=>typeof v!=='string'||!v.trim())||
        [scope.operationId,meta.parentMessageId,meta.historyHash,system].some(v=>v!=null&&typeof v!=='string')||
        options.tools?.length||options.tools&&typeof options.tools==='object'&&Object.keys(options.tools).length||
        !Array.isArray(options.messages)||options.messages.at(-1)?.role!=='user'||
        !options.messages.every(validMessage))
      throw localFailure('LOCAL_AI_SCOPE','此连接只支持用户主动发起的角色对话');
    const history=options.messages.map(m=>({role:m.role,text:codexMessageText(m)}));
    const checked=this.require(profile);
    const before=this.#checks.get(this.key(profile)).file;
    await this.inspect(profile);
    const fresh=this.require(profile);
    if(group&&(!checked.groupInteraction||!fresh.groupInteraction))throw localFailure('LOCAL_AI_SCOPE','此连接未开放群聊');
    if(fresh.accountRef!==checked.accountRef||!sameProgram(this.#checks.get(this.key(profile)).file,before)){
      this.forget(profile);
      throw localFailure('LOCAL_AI_CHANGED','官方账号或客户端版本已变化，请重新核实订阅连接');
    }
    const adapter=profile.kind==='claude-code'?claude:antigravity;
    const file=this.#checks.get(this.key(profile)).file;
    const usageKey=digest([profile.id,fresh.accountRef]);
    // ACP keeps thought_level on the remote session. Never load a session
    // configured for another level when returning to the client default.
    const level=profile.kind==='antigravity'&&profile.reasoningEffort!=null?[profile.reasoningEffort]:[];
    const key=digest([usageKey,profile.kind,profile.model,fresh.version,file.path,scope.characterId,scope.personaId,
      scope.lifeId,scope.operationId,scope.conversationId,sessionUuid,system,...level]);
    const freeze=safe=>{
      const check=this.#checks.get(this.key(profile));
      if(check?.evidence===fresh&&safe.code!=='ABORT_ERR'){
        const {code,message}=safe;
        if(code==='LOCAL_AI_CHANGED')delete check.evidence;
        check.blocked={code,message,...(code==='LOCAL_AI_CREDITS'&&{creditsEnabled:tri(safe.creditsEnabled)})};
      }
    };
    const prior=await this.sessions.claim(key,meta.requestId,scope,fresh.accountRef).catch(error=>{
      if(error?.code==='LOCAL_AI_STORE')freeze(error);
      throw error;
    });
    const resume=!group&&fresh.sessionResume!==false&&!!(prior&&meta.parentMessageId&&meta.historyHash&&prior.lastMessageId===digest(meta.parentMessageId)&&
      prior.historyHash===digest(meta.historyHash)&&/^[a-zA-Z0-9_.:-]{1,256}$/.test(prior.sessionId));
    const sessionId=resume?prior.sessionId:randomUUID();
    const messages=resume?history.slice(-1):history;
    const purpose=group?(grant.reason==='advance'?'用户点击了群聊推进，请接着上文说一次。':'用户刚刚在群里发言，请直接回应一次。'):'';
    const prompt=purpose+'请只回复角色对话，不得使用任何工具。角色设定和本轮消息如下。\n'+JSON.stringify({instructions:system,messages});
    const submission=createModelSubmission(options,profile.protocol,{requestId:meta.requestId,profileId:profile.id});
    const submit=async sid=>{
      await this.sessions.reserve(meta.requestId,sid,resume);
      await submission.beforeSend();
      // Session initialization and host save checks may take time. Read only
      // trusted metadata again, without starting another chat or sending text.
      options.signal.throwIfAborted();
      const final=await this.#read(profile).catch(()=>null);
      const check=eligibility(profile,final?.evidence);
      if(!check.subscriptionEligible)throw localFailure(check.code,check.message);
      if(group&&final.evidence.groupInteraction!==true)throw localFailure('LOCAL_AI_SCOPE','此连接未开放群聊');
      if(!sameProgram(final.file,file)||
        final.evidence.accountRef!==fresh.accountRef||resume&&final.evidence.sessionResume===false)
        throw localFailure('LOCAL_AI_CHANGED','官方账号或客户端版本已变化，请重新核实订阅连接');
      if(!this.sessions.isReserved(meta.requestId,sid))throw localFailure('LOCAL_AI_SESSION','本次对话已失效，未提交消息');
      if(this.require(profile)!==fresh)throw localFailure('LOCAL_AI_CHANGED','连接状态已变化，请重新核实');
      options.signal.throwIfAborted();
      grant?.assertCurrent();
      submission.attempt();
      try{options.onTiming?.({name:'request-submitted'})}catch{} // Observers never control delivery.
    };
    let runtime,result,completed=false,usageRecorded=false;
    try{
      try{
        await submission.prepare();
        if(file.officialPin&&!await this.verifyFile?.(file,profile.kind))throw localFailure('LOCAL_AI_CHANGED','官方客户端版本已变化，请重新检查');
        runtime=await runIsolated({profile,options,file,prompt,resume,sessionId,submit,verifyPlan:this.verifyPlan,lockFile:this.lockFile,spawnImpl:this.spawnImpl},adapter);
        result=yield* adapter.exchange(runtime.session);
        options.signal.throwIfAborted();
        if(!result||!submission.attempted||!this.sessions.isReserved(meta.requestId,result.sessionId))throw protocolError();
        await submission.confirm();
      }finally{
        // Aborting a paused stream bypasses the catch block. Always settle the child
        // and record a single usage receipt even if either cleanup operation fails.
        try{await runtime?.dispose()}
        finally{
          if(submission.attempted){
            await this.sessions.count(usageKey,profile.id,result);
            usageRecorded=true;
          }
        }
      }
      options.signal.throwIfAborted();
      await submission.complete();
      completed=true;
    }catch(error){
      const safe=options.signal.aborted?cancelled():error?.code?.startsWith('LOCAL_AI_')?error:protocolError();
      freeze(safe);
      throw await submission.failure(safe);
    }finally{
      if(!completed||options.signal.aborted)await this.sessions.discard(meta.requestId);
      if(submission.attempted){
        try{await this.audit?.({type:'local-ai-turn',profileId:profile.id,requestId:meta.requestId,provider:profile.kind,
          model:profile.model,requestedBillingRoute:'subscription',billingRoute:completed?'subscription':'unknown',
          completed,usageRecorded,source:'native-client',resume})}catch{} // No retries for a failed telemetry sink.
      }
    }
    if(options[validation]){
      if([result?.input,result?.output].every(v=>Number.isSafeInteger(v)&&v>=0))
        options[validation].usage={input:result.input,output:result.output};
      await this.sessions.discard(meta.requestId);
    }else if(group)await this.sessions.discard(meta.requestId);
    else this.sessions.stage(meta.requestId,result.sessionId);
    yield {type:'finish',reason:{kind:'stop'}};
  }
  async validateOnce(profile,signal){
    const requestId=randomUUID(),temporary=randomUUID();
    const receipt={startedAt:Date.now(),attempts:0,model:profile.model,ok:false,billingConfirmed:false,usage:null};
    try{
      const options={signal,[validation]:receipt,system:'仅进行本机文字连接验证，无需工具。',
        messages:[{role:'user',content:'你好。请仅回复“连接成功”。'}],
        cacheContext:{kind:'private',sessionUuid:temporary,native:{requestId,scope:{
          characterId:temporary,personaId:temporary,lifeId:temporary,conversationId:temporary,connectionId:profile.id}}},
        onTiming:({name})=>{if(name==='request-submitted')receipt.attempts=1;}};
      for await(const part of this.stream(profile,options))if(part.type==='finish')receipt.ok=true;
    }catch(error){
      if(!receipt.attempts)throw error;
      receipt.code=error.code?.startsWith('LOCAL_AI_')?error.code:'LOCAL_AI_UNKNOWN';
    }finally{
      receipt.completedAt=Date.now();
      try{await this.audit?.({type:'local-ai-validation',profileId:profile.id,provider:profile.kind,requestId,...receipt})}catch{}
    }
    return receipt;
  }
  require(profile){
    if(profile.protocol!==localPreset(profile.kind)?.protocol||profile.baseUrl||profile.keyCiphertext||profile.key)
      throw localFailure('LOCAL_AI_ROUTE','本机订阅的连接配置异常，请重新建立连接');
    const status=this.status(profile);
    if(!status.subscriptionEligible)throw localFailure(status.code,status.message);
    return this.#checks.get(this.key(profile)).evidence;
  }
}
