import {LocalAIProvider} from './local-ai-provider.mjs';
import {LOCAL_PRESETS,isSubscription,subscriptionDraft,localFailure} from './local-ai-capabilities.mjs';
import {connectionIdentity} from './service-identity.mjs';
import {defaultContextCapacity} from './context-capacity.mjs';
import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {join} from 'node:path';
import {createSnapshotStorage,readJson} from './storage.mjs';
import {MODEL_PRESETS,API_PROTOCOLS,presetFor,apiBaseUrl,localEndpoint} from './model-presets.mjs';
import {ApiTransport} from './api-transport.mjs';
import {supportsKimiCacheTtl} from './api-cache-capabilities.mjs';
import {profileEffort,validateProfileEffort,cleanModelCatalog} from './reasoning-settings.mjs';
import {modelSystemForSearch,nativeSearchCapability} from './native-search.mjs';
import {imageBudgetForMessages} from './model-images.mjs';
import {ModelImageProbe} from './model-image-probe.mjs';
// Leave the API preset catalog stable for consumers which enumerate every key-backed profile.
const CHAT_PRESETS=Object.freeze([...MODEL_PRESETS,...LOCAL_PRESETS]);
const turnCancelled=cause=>Object.assign(Error('对话已取消',cause?{cause}:undefined),{code:'ABORT_ERR'});
const chatDisabled=()=>Object.assign(Error('联网聊天关闭'),{code:'R95_MODEL_DISABLED'});
const cancelledTurn=signal=>signal?.reason?.cause?.code==='R95_MODEL_DISABLED'?signal.reason:turnCancelled();
export class ModelRouter{
  #imageProbes;
  #notifyBackgroundTurns;
  get supportsSubmissionLifecycle(){return true;}
  constructor({codex,dataRoot,crypto,localRuntime,legacy=false,onChange=()=>{},notifyBackgroundTurns=true,onUsage=()=>{},onActivity=()=>{},audit=()=>{},fetchImpl,timeoutMs=110000,gameIdleTimeoutMs=120000,storeName='model-connections.json',presets=CHAT_PRESETS,protocols=API_PROTOCOLS,outputLimit=()=>8192,searchPolicy=()=>false,onNativeSearch=()=>{}}){
    if(!Number.isSafeInteger(gameIdleTimeoutMs)||gameIdleTimeoutMs<1||gameIdleTimeoutMs>2147483647)throw RangeError('Invalid game model idle timeout');
    this.#notifyBackgroundTurns=notifyBackgroundTurns;
    if(localRuntime?.allowedKinds)presets=presets.filter(p=>!isSubscription(p)||localRuntime.allowedKinds.includes(p.kind));
    this.localAI=new LocalAIProvider({...localRuntime,dataRoot,audit});
    Object.assign(this,{codex,dataRoot,crypto,onChange,onActivity,audit,timeoutMs,gameIdleTimeoutMs,presets,protocols,outputLimit,searchPolicy,onNativeSearch});this.store=createSnapshotStorage(join(dataRoot,storeName));this.#imageProbes=new ModelImageProbe({dataRoot});this.enabled=false;this.activeTurns=0;this.turns=new Set();this.controllers=new Set();this.context=new AsyncLocalStorage();this.tail=Promise.resolve();this.transport=new ApiTransport({fetchImpl,onUsage,audit});
    this.ready=readJson(this.store,null).then(async value=>{await this.#imageProbes.ready;this.state=value??{version:1,activeId:legacy?'codex':null,profiles:legacy?[{id:'codex',kind:'codex',name:'本机 Codex 登录',protocol:'codex',baseUrl:'',model:codex.defaultModel,models:[]}]:[]};if(!value)await this.store.writeText(JSON.stringify(this.state));return this;});
  }
  #defaultProfile(){return this.state?.profiles.find(profile=>profile.id===this.state.activeId)??null;}
  selected(){return this.context.getStore()?.profile??this.#defaultProfile();}
  currentTurnSignal(){return this.context.getStore()?.signal??null;}
  currentSelection(){const profile=this.selected();return profile&&profile.model?{provider:profile.id,model:profile.model}:null;}
  get defaultModel(){return this.selected()?.model??'';}
  get currentName(){return this.selected()?.name??'尚未选择模型';}
  get currentKind(){return this.selected()?.kind??null;}
  status(){return {enabled:this.enabled,model:this.defaultModel,provider:this.currentKind,name:this.currentName,busy:this.localAI.busy()||[...this.turns].some(turn=>turn.priority===0)};}
  publicProfile(profile){return {...(isSubscription(profile)?{executable:profile.executable,local:this.localAI.status(profile)}:{}),id:profile.id,kind:profile.kind,name:profile.name,protocol:profile.protocol,baseUrl:profile.baseUrl,model:profile.model,models:profile.models??[],...(this.protocols===API_PROTOCOLS?{reasoningEffort:profileEffort(profile),contextTokens:profile.contextTokens??null,imageCapability:this.imageCapability(profile)}:{}),...(profile.region?{region:profile.region}:{}),...(supportsKimiCacheTtl(profile)?{kimiCacheTtl:profile.kimiCacheTtl==='1h'?'1h':'5m'}:{}),keyConfigured:!!profile.keyCiphertext};}
  view(){return {...this.status(),codexModel:this.codex.defaultModel,activeId:this.state.activeId,allowIndependentChat:this.#allowIndependentChat(this.#defaultProfile()),presets:this.presets,profiles:this.state.profiles.map(profile=>this.publicProfile(profile))};}
  async mutate(fn){const result=this.tail.then(async()=>{await this.ready;const previous=this.state,next=structuredClone(previous);const value=await fn(next);await this.store.writeText(JSON.stringify(next));this.state=next;this.onChange(this.view());return value??this.view();});this.tail=result.catch(()=>{});return result;}
  validateDraft(draft,previous=null){
    if(!draft||typeof draft!=='object'||Array.isArray(draft))throw Error('连接配置格式无效');const preset=this.presets.find(value=>value.kind===draft.kind);if(!preset)throw Error('请选择受支持的厂商');
    const model=String(draft.model??'').trim(),name=String(draft.name??preset.name).trim();if(!name||name.length>80||model.length>200)throw Error('连接名称或模型 ID 无效');
    if(typeof draft.key!=='undefined'&&typeof draft.key!=='string')throw Error('API Key 格式无效');if((draft.key??'').length>8192)throw Error('API Key 过长');
    if(previous&&previous.kind!==draft.kind&&(isSubscription(previous)||isSubscription(draft)))throw Error('请单独新增本机订阅连接，避免改变原角色的计费方式');
    if(isSubscription(draft))return subscriptionDraft(draft,previous,previous?.id??randomUUID(),name,model);
    const protocol=preset.kind==='codex'?'codex':draft.protocol??preset.protocol;if(protocol!=='codex'&&!this.protocols.includes(protocol))throw Error('接口协议无效');if(preset.kind!=='codex'&&protocol==='codex')throw Error('接口协议无效');
    const baseUrl=protocol==='codex'?'':apiBaseUrl(draft.baseUrl??preset.baseUrl);
    let keyCiphertext=previous?.baseUrl===baseUrl?previous.keyCiphertext:undefined;
    if(draft.clearKey)keyCiphertext=undefined;
    if(draft.key?.trim()){if(!this.crypto.isEncryptionAvailable())throw Error('系统密钥加密不可用，请修复 Windows 密钥存储');keyCiphertext=this.crypto.encryptString(draft.key.trim()).toString('base64');}
    const models=cleanModelCatalog(Array.isArray(draft.models)?draft.models:previous?.baseUrl===baseUrl&&previous?.protocol===protocol?previous.models??[]:[]);
    const profile={id:previous?.id??randomUUID(),kind:preset.kind,name,protocol,baseUrl,model,keyCiphertext,models};
    if(['kimi','minimax'].includes(preset.kind)&&draft.region!==undefined){if(!['cn','global'].includes(draft.region))throw Error('请选择中国大陆或国际地区');profile.region=draft.region;}
    if(this.protocols===API_PROTOCOLS){
      const capacity=Object.hasOwn(draft,'contextTokens')?draft.contextTokens:previous?.model===model?previous.contextTokens:null;
      if(capacity!=null&&capacity!==''&&(!Number.isSafeInteger(Number(capacity))||Number(capacity)<2048||Number(capacity)>2000000))throw Error('上下文容量应为 2048–2000000 tokens，未知请留空');
      profile.contextTokens=capacity==null||capacity===''?null:Number(capacity);
      profile.reasoningEffort=profileEffort({...profile,...(Object.hasOwn(draft,'reasoningEffort')?{reasoningEffort:draft.reasoningEffort}:previous&&Object.hasOwn(previous,'reasoningEffort')?{reasoningEffort:previous.reasoningEffort}:{})});
      validateProfileEffort(profile);
      if(supportsKimiCacheTtl(profile)){
        const ttl=draft.kimiCacheTtl??(previous&&supportsKimiCacheTtl(previous)?previous.kimiCacheTtl:null)??'5m';
        if(ttl!=='5m'&&ttl!=='1h')throw Error('Kimi 缓存时长只能选 5 分钟或 1 小时');
        profile.kimiCacheTtl=ttl;
      }
    }
    return profile;
  }
  unlocked(id){if(this.localAI.busy(id)||[...this.turns].some(turn=>turn.priority===0&&(id===undefined||turn.profile.id===id||id===this.state.activeId)))throw Error('请等待当前对话完成后再修改或切换连接');}
  cancelBackground(id){for(const turn of this.turns)if(turn.priority>0&&turn.profile.id===id)turn.controller.abort(turnCancelled());}
  async save(draft){return this.mutate(state=>{const previous=draft.id?state.profiles.find(profile=>profile.id===draft.id):null;if(draft.id&&!previous)throw Error('连接不存在');this.unlocked(previous?.id??'new');const profile=this.validateDraft(draft,previous);if(previous)this.cancelBackground(previous.id);const index=state.profiles.findIndex(value=>value.id===profile.id);if(index<0)state.profiles.push(profile);else state.profiles[index]=profile;return this.publicProfile(profile);});}
  async remove(id){return this.mutate(async state=>{this.unlocked(id);const removed=state.profiles.find(p=>p.id===id);if(isSubscription(removed)){this.localAI.forget(removed);await this.localAI.sessions.clear({connectionId:id},true);}if(!state.profiles.some(profile=>profile.id===id))throw Error('连接不存在');this.cancelBackground(id);state.profiles=state.profiles.filter(profile=>profile.id!==id);if(state.activeId===id){state.activeId=null;this.setEnabled(false);}});}
  materialize(profile){if(!profile||!profile.model)throw Error('请先选择连接并填写模型 ID');if(isSubscription(profile)){this.localAI.require(profile);return {...profile};}if(profile.kind==='codex')return {...profile};let key='';if(profile.keyCiphertext){try{key=this.crypto.decryptString(Buffer.from(profile.keyCiphertext,'base64'));}catch{throw Error('API Key 无法解密，请重新填写');}}if(!key&&!localEndpoint(profile.baseUrl))throw Error('请先填写 API Key');return {...profile,key};}
  async activate(id){return this.mutate(state=>{this.unlocked();const profile=state.profiles.find(value=>value.id===id);this.materialize(profile);if(state.activeId!==id)this.cancelBackground(state.activeId);state.activeId=id;if(this.codex.enabled)this.codex.setEnabled(false);});}
  #allowIndependentChat(selected){
    return selected?.kind==='antigravity'&&this.state.profiles.some(profile=>{
      if(profile.id===selected.id||!profile.model||profile.enabled===false||profile.capabilities?.chat===false)return false;
      return profile.kind==='codex'&&profile.protocol==='codex';
    });
  }
  validateChatEnable(){
    const selected=this.#defaultProfile();
    // Chat permission never chooses a fallback. A role-bound turn still has
    // to validate its own profile, as does any turn using the Google default.
    if(!this.#allowIndependentChat(selected))this.materialize(selected);
  }
  setEnabled(value){if(value)this.validateChatEnable();this.enabled=!!value;if(!this.enabled){for(const turn of this.turns)turn.controller.abort(turnCancelled(chatDisabled()));for(const controller of this.controllers)controller.abort();this.codex.setEnabled(false);}this.onChange(this.state?this.view():null);}
  listProviders(){return this.state.profiles.map(profile=>({id:profile.id,name:profile.name}));}
  listModels(id){const profile=this.state.profiles.find(value=>value.id===id);if(!profile)return [];return [...(profile.models??[]),...(profile.model&&!(profile.models??[]).some(value=>value.id===profile.model)?[{id:profile.model,name:profile.model}]:[])].map(model=>({...model,...(this.protocols===API_PROTOCOLS?{imageCapability:this.imageCapability({...profile,model:model.id})}:{})}));}
  resolveModelInfo(providerId,modelId){const profile=this.selected()?.id===providerId?this.selected():this.state.profiles.find(p=>p.id===providerId),effort=profileEffort(profile);return {reasoning:{efforts:effort?[{id:effort}]:[]}};}
  async runTurn(fn,signal,{background=false}={}){await this.ready;return this.scheduleTurn(this.selected(),fn,background?1:0,signal);}
  resolveConnection(binding){const dedicated=binding?.enabled===true,profile=dedicated?this.state?.profiles.find(p=>p.id===binding.connectionId):this.selected();const error=!profile?(dedicated?'角色关联的聊天连接已删除，请重新选择':'尚未选择全局聊天连接'):isSubscription(profile)&&!this.localAI.status(profile).subscriptionEligible?this.localAI.status(profile).message:profile.enabled===false?'角色关联的聊天连接已停用':profile.capabilities?.chat===false?'该连接不支持聊天':!profile.model?'聊天连接未设置模型':null;return {mode:dedicated?'character':'global',connectionId:profile?.id??binding?.connectionId??null,name:profile?.name??'',model:profile?.model??'',error};}
  resolveContextCapacity(binding){
    const profile=binding?.enabled?this.state?.profiles.find(p=>p.id===binding.connectionId):this.selected(),model=profile?.models?.find(m=>m.id===profile.model||m.model===profile.model);
    if(profile?.contextTokens)return {tokens:profile.contextTokens,source:'connection-setting',verified:false};
    const declared=model?.contextWindow??model?.context_window??model?.contextLength??model?.inputTokenLimit??model?.max_input_tokens;
    if(Number.isSafeInteger(declared)&&declared>=2048&&declared<=2000000)return {tokens:declared,source:'model-catalog',verified:true};
    return defaultContextCapacity();
  }
  captureConnection(binding){return structuredClone(binding?.enabled?this.state.profiles.find(p=>p.id===binding.connectionId):this.selected());}
  resolveSearchCapability(binding){const profile=binding?.enabled?this.state?.profiles.find(p=>p.id===binding.connectionId):this.selected();return nativeSearchCapability(profile??{});}
  imageCapability(profile){return this.#imageProbes.capability(profile);}
  ensureImageCapability(profile,options){return this.#imageProbes.ensure(this,profile,options);}
  resolveImageCapability(binding){return this.imageCapability(this.captureConnection(binding));}
  async runCaptured(profile,fn,signal,{background=false}={}){await this.ready;if(!profile)throw Error('聊天连接不存在');return this.scheduleTurn(profile,fn,background?1:0,signal);}
  async runProfile(id,fn,signal,{background=false}={}){await this.ready;const profile=this.state.profiles.find(p=>p.id===id);if(!profile)throw Error('角色关联的聊天连接不存在');const route=this.resolveConnection({enabled:true,connectionId:id});if(route.error)throw Error(route.error);return this.scheduleTurn(profile,fn,background?1:0,signal);}
  async runBackground(profile,fn,signal){await this.ready;return this.scheduleTurn(profile,fn,1,signal);}
  #notifyTurnChange(priority){
    if(priority!==1||this.#notifyBackgroundTurns)this.onChange(this.view());
  }
  // One serial lane per connection: a background job on one provider never
  // delays chat on another, and chat (priority 0) runs before queued
  // background work (priority 1) on the same connection.
  scheduleTurn(profile,fn,priority,signal){
    if(signal?.aborted)return Promise.reject(cancelledTurn(signal));
    const captured=structuredClone(profile);this.materialize(captured);
    this.lanes??=new Map();const key=captured.id??captured.kind??'default';let lane=this.lanes.get(key);if(!lane)this.lanes.set(key,lane={queue:[],running:false,executing:null});
    const controller=new AbortController();signal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    this.activeTurns++;
    // Capture every caller ALS (activity, privacy and budget), then select the
    // frozen connection inside that context. The lane pump belongs to whichever
    // request started it and must not lend that request's scope to queued work.
    const execute=AsyncLocalStorage.bind(()=>this.context.run({profile:this.materialize(captured),signal,background:priority!==0},fn));
    return new Promise((resolve,reject)=>{
      const turn={profile:captured,execute,priority,signal,controller,resolve,reject,abort:()=>{
        const index=lane.queue.indexOf(turn);if(index<0)return;
        lane.queue.splice(index,1);signal?.removeEventListener('abort',turn.abort);this.turns.delete(turn);this.activeTurns--;reject(cancelledTurn(signal));this.#notifyTurnChange(priority);
      }};
      this.turns.add(turn);lane.queue.push(turn);this.#notifyTurnChange(priority);signal?.addEventListener('abort',turn.abort,{once:true});
      if(signal?.aborted)turn.abort();
      queueMicrotask(()=>this.pumpTurns(lane));
    });
  }
  async pumpTurns(lane){
    if(lane.running)return;lane.running=true;
    try{while(lane.queue.length){lane.queue.sort((a,b)=>a.priority-b.priority);const turn=lane.queue.shift();turn.signal?.removeEventListener('abort',turn.abort);lane.executing=turn.profile.id;
      try{if(turn.signal?.aborted)throw cancelledTurn(turn.signal);const result=await turn.execute();if(turn.signal?.aborted)throw cancelledTurn(turn.signal);turn.resolve(result);}catch(error){turn.reject(error);}finally{lane.executing=null;this.turns.delete(turn);this.activeTurns--;this.#notifyTurnChange(turn.priority);}
    }}finally{lane.running=false;}
  }
  requestController(signal,timeout=this.timeoutMs,{idle=false}={}){
    const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);let timer,totalTimer;
    const reset=()=>{clearTimeout(timer);if(timeout>0&&!controller.signal.aborted)timer=setTimeout(()=>controller.abort(idle?Object.assign(Error('模型长时间未返回数据'),{code:'GAME_MODEL_TIMEOUT'}):undefined),timeout);};
    if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});reset();this.controllers.add(controller);
    if(idle){totalTimer=setTimeout(()=>controller.abort(Object.assign(Error('模型回复超过最长等待时间'),{code:'MODEL_TOTAL_TIMEOUT'})),30*60*1000);totalTimer.unref?.();}
    return {controller,reset,dispose:()=>{clearTimeout(timer);clearTimeout(totalTimer);signal?.removeEventListener('abort',abort);this.controllers.delete(controller);}};
  }
  async *stream(options){
    options={...this.requestContext?.getStore(),...options};
    await this.ready;if(!this.enabled)throw Object.assign(Error('联网聊天已关闭'),{code:'R95_MODEL_DISABLED'});const profile=this.materialize(this.selected()),turnSignal=this.context.getStore()?.signal,signal=turnSignal&&options.signal?AbortSignal.any([turnSignal,options.signal]):turnSignal??options.signal;const idle=true,request=this.requestController(signal,options.gameBinding?this.gameIdleTimeoutMs:this.timeoutMs,{idle});
    const activityId='chat:'+randomUUID(),activity={id:activityId,kind:options.purpose==='cg-theme'?'cg-theme':'chat',purpose:options.purpose??'galgame',activityOriginId:options.activityOriginId};this.onActivity({...activity,active:true});
    try{
      if(isSubscription(profile)){
        if(profile.kind==='antigravity'){
          // An earlier role capture cannot select a different level even when
          // both levels are offered by the same checked subscription model.
          const saved=this.state.profiles.find(row=>row.id===profile.id);
          if(saved?.kind!==profile.kind||saved.model!==profile.model||saved.executable!==profile.executable||
            (saved.reasoningEffort??null)!==(profile.reasoningEffort??null))
            throw localFailure('LOCAL_AI_CHANGED','连接状态已变化，请重新核实');
        }
        yield* this.localAI.stream(profile,{...options,background:!!options.background||!!this.requestContext?.getStore()?.background||this.context.getStore()?.background===true,signal:request.controller.signal,onStreamActivity:request.reset});
        request.controller.signal.throwIfAborted();
        return;
      }
      const selectedPolicy=(options.singleSubmission===true||options.gameBinding)?false:await this.searchPolicy({profile:this.publicProfile(profile),purpose:options.purpose??'galgame',activityOriginId:options.activityOriginId}),policy=selectedPolicy===true?{allowed:true}:selectedPolicy&&typeof selectedPolicy==='object'?selectedPolicy:{allowed:false},capability=nativeSearchCapability(profile);
      // Only policy grants tools. A private summary can reuse the prior
      // system wording without inheriting its search capability.
      const allowed=policy.allowed===true&&capability.supported;
      const replay=options.singleSubmission===true&&options.purpose==='chat-window-compact'&&options.cacheContext?.kind==='private';
      const mode=allowed?'available':policy.allowed===true?'unavailable':'plain';
      const system=modelSystemForSearch(options.system,replay?options.replayWireSystemMode:mode);
      const scoped={...options,system,nativeSearch:allowed?{allowed:true,check:policy.check}:undefined,...idle&&{onStreamActivity:request.reset}};
      if(policy.allowed===true&&!capability.supported){
        yield {type:'native-search-status',status:'unavailable',capability,reason:capability.reason};
        if(policy.required)throw Object.assign(Error(capability.reason),{code:'NATIVE_SEARCH_UNAVAILABLE'});
      }
      if(profile.kind==='codex')options.observeWireSystemMode?.(mode,!allowed);
      else if(options.observeWireSystemMode)scoped.observeWireInput=reusable=>options.observeWireSystemMode(mode,reusable);
      // Policy lookup or a yielded status can outlive the user's chat switch.
      request.controller.signal.throwIfAborted();
      if(profile.kind==='codex'){this.codex.setEnabled(true);const args={...scoped,connectionIdentity:connectionIdentity(profile),model:profile.model,reasoningEffort:profileEffort(profile),signal:request.controller.signal};yield* this.observeNativeSearch(this.codex.streamForConnection?this.codex.streamForConnection(profile.id,args):this.codex.stream(args),scoped);}else yield* this.observeNativeSearch(this.streamWithRetry(profile,scoped,request.controller.signal),scoped);
      request.controller.signal.throwIfAborted();
    }catch(error){const reason=request.controller.signal.reason;if(reason?.code==='ABORT_ERR'||idle&&reason?.code==='GAME_MODEL_TIMEOUT')throw reason;throw error;}
    finally{request.controller.abort();request.dispose();this.onActivity({...activity,active:false});}
  }
  withRequestContext(metadata,fn){this.requestContext??=new AsyncLocalStorage();return this.requestContext.run(metadata,fn);}
  withFrozenBudget({outputLimit,contextTokens},fn){if(outputLimit!=='auto'&&(!Number.isSafeInteger(outputLimit)||outputLimit<256||outputLimit>65536)||!Number.isSafeInteger(contextTokens)||contextTokens<2048||contextTokens>2000000)throw Error('Invalid captured request budget');this.budgetContext??=new AsyncLocalStorage();return this.budgetContext.run(Object.freeze({outputLimit,contextTokens}),fn);}
  async *observeNativeSearch(stream,options){for await(const chunk of stream){options.onStreamActivity?.();if(chunk.type?.startsWith('native-search-'))this.onNativeSearch?.({activityOriginId:options.activityOriginId,scope:options.scope,event:structuredClone(chunk)});yield chunk;}}
  // Output limit for one request: the user's setting ('auto' or 256-65536) for
  // callers that follow it, never below the caller's own floor, and never above
  // the model's declared output limit, 65536 or what the context window leaves.
  outputCeiling(profile,options){
    const model=profile.models?.find(m=>m.id===profile.model||m.model===profile.model),declared=Number(model?.maxOutputTokens??model?.max_output_tokens??model?.outputTokenLimit)||65536;
    const capacity=this.budgetContext?.getStore()?.contextTokens??this.resolveContextCapacity({enabled:true,connectionId:profile.id}).tokens;
    const {textMessages,imageTokens}=imageBudgetForMessages(options.messages??[]);
    const input=Buffer.byteLength(JSON.stringify([options.system??'',textMessages]),'utf8')+12+imageTokens;
    return Math.min(declared,65536,Math.max(256,capacity-input-64));
  }
  outputBudget(profile,options){
    if(!options.userLimit)return options.maxTokens;
    const ceiling=this.outputCeiling(profile,options);
    const setting=this.budgetContext?.getStore()?.outputLimit??this.outputLimit();
    if(setting==='auto')return 'auto';
    return Math.max(1,Math.min(Math.max(Number(setting)||8192,Number(options.maxTokens)||0),ceiling));
  }
  // A response cut off by the output limit is retried once with twice the
  // limit (16384 under 'auto'); a second cut-off is an error, never a reply.
  async *streamWithRetry(profile,options,signal){
    let maxTokens=this.outputBudget(profile,options);const started=Date.now();
    for(let attempt=0;;attempt++){
      const parts=[];let finish=null;
      let delivered=false,searchUsed=false;
      for await(const part of this.transport.stream(profile,{...options,maxTokens,signal}))if(part.type==='finish')finish=part;else{searchUsed||=part.type==='native-search-tool'||part.type==='native-search-sources';if(options.incremental){delivered||=part.type==='text-delta'&&!!part.text;yield part;}else parts.push(part);}
      if(finish?.reason?.kind!=='length'){yield* parts;if(finish)yield finish;return;}
      this.audit({type:'model-output-truncated',profileId:profile.id,model:profile.model,purpose:options.purpose??'galgame',maxTokens,attempt});
      if(delivered||searchUsed)throw Object.assign(Error('回复被截断：已显示部分及实际检索记录保留，请重试或继续提问'),{code:'MODEL_OUTPUT_TRUNCATED',partial:delivered});
      // A retry needs time: past half the request timeout it would only be cut off.
      if(options.singleSubmission===true||attempt>=1||Date.now()-started>this.timeoutMs/2)throw Object.assign(Error('回复被截断：模型输出达到上限，可以调高通用设置里的“模型最多输出”后重试'),{code:'MODEL_OUTPUT_TRUNCATED'});
      const ceiling=this.outputCeiling(profile,options);
      maxTokens=maxTokens==='auto'?Math.min(16384,ceiling):Math.min(ceiling,Math.max(256,(Number(maxTokens)||2048)*2));
    }
  }
  draftProfile(draft){const previous=draft.id?this.state.profiles.find(profile=>profile.id===draft.id):null;return this.validateDraft(draft,previous);}
  async testLocal(selection,confirm){
    const {kind,id,model}=selection??{};
    if(typeof confirm!=='function'||!isSubscription({kind})||
      !id||!model||Object.keys(selection).some(k=>!['kind','id','model'].includes(k)))throw Error('需要单独确认已保存的本机连接');
    await this.ready;
    await this.tail;
    const profile=this.state.profiles.find(p=>p.id===id&&p.kind===kind&&p.model===model);
    if(!profile)throw Error('请先保存要测试的本机连接');
    this.unlocked(id);
    const proof=this.localAI.require(profile);
    return this.scheduleTurn(profile,async()=>{
      if(await confirm({kind,model})!==true)return {cancelled:true,attempts:0};
      const now=this.state.profiles.find(p=>p.id===id);
      if(!now||now.kind!==kind||now.model!==model||this.localAI.require(now)!==proof)throw Error('连接已变化，请重新检查');
      const request=this.requestController(this.currentTurnSignal(),this.timeoutMs);
      try{return await this.localAI.validateOnce(now,request.controller.signal)}
      finally{request.controller.abort();request.dispose();}
    },0);
  }
  async inspectLocal(draft){
    await this.ready;
    if(!isSubscription(draft))throw Error('请先选择本机订阅客户端');
    const profile=this.draftProfile(draft);
    return this.localAI.inspect(profile,!!draft.id&&profile.id===draft.id);
  }
  async fetchModels(draft){await this.ready;const profile=this.draftProfile({...draft,reasoningEffort:null});if(isSubscription(profile)){this.localAI.require(profile);return this.localAI.status(profile).models;}if(profile.kind==='codex')return cleanModelCatalog(await this.codex.fetchModels());const request=this.requestController(null,15000);try{return await this.transport.listModels({...this.materialize({...profile,model:profile.model||'model-list'})},request.controller.signal);}finally{request.dispose();}}
  async test(draft){await this.ready;const profile=this.materialize(this.draftProfile(draft));if(isSubscription(profile))throw Error('本机订阅请在角色私聊中手动发送一次消息');if(profile.kind==='codex')throw Error('本机 Codex 请在 Galgame 手动开启聊天验证');const request=this.requestController();try{let output='';for await(const part of this.transport.stream(profile,{messages:[{role:'user',content:'请只回复：连接成功'}],maxTokens:2048,purpose:'connection-test',signal:request.controller.signal}))if(part.type==='text-delta')output+=part.text;return {ok:true,message:'连接成功',model:profile.model};}finally{request.dispose();}}
  async saveModels(id,models){return this.mutate(state=>{const profile=state.profiles.find(value=>value.id===id);if(profile)profile.models=cleanModelCatalog(models);});}
  commitPrivateThread(requestId,metadata){if(this.localAI.sessions.has(requestId))return this.localAI.sessions.commit(requestId,metadata);return this.codex.commitPrivateThread?.(requestId,metadata);}
  discardPrivateThread(requestId){if(this.localAI.sessions.has(requestId))return this.localAI.sessions.discard(requestId);return this.codex.discardPrivateThread?.(requestId);}
  markPrivateThreadsForDeletion(selector){return this.codex.markPrivateThreadsForDeletion?.(selector);}
  async deletePrivateThreads(selector){await this.localAI.sessions.clear(selector);return this.codex.deletePrivateThreads?.(selector);}
  releasePrivateThreads(selector){return this.codex.releasePrivateThreads?.(selector);}
  async close(){
    this.setEnabled(false);
    // Start Codex shutdown immediately. Even a failed close must drain local turns.
    try{await this.codex.close?.();}finally{await this.localAI.settle();}
  }
}
