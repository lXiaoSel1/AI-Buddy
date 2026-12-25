import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {createSnapshotStorage,readJson} from './storage.mjs';
import {localFailure} from './local-ai-capabilities.mjs';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keys=['connectionId','characterId','personaId','lifeId','operationId','conversationId'];
const safeScope=scope=>Object.fromEntries(keys.filter(key=>scope[key]!=null).map(key=>[key,digest(scope[key])]));
const matches=(record,selector)=>Object.entries(selector).every(([k,v])=>record.scope[k]===v);

const storeError=()=>localFailure('LOCAL_AI_STORE','本机会话记录不完整或无法保存，已停止本次请求。请核对本机记录和官方会话。');
const object=value=>value!=null&&typeof value==='object'&&!Array.isArray(value);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const validSessionId=v=>typeof v==='string'&&/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,255}$/.test(v);
const log=(list,max)=>Array.isArray(list)&&list.length<=max&&list.every(hash)&&new Set(list).size===list.length;
const only=(record,fields)=>object(record)&&Object.keys(record).every(k=>fields.includes(k));
const seal=(key,row,accounts)=>digest([key,accounts[row.scope.connectionId],...keys.map(k=>row.scope[k]),
  row.sessionId,row.lastMessageId,row.historyHash]);
function verified(value){
  if(value===undefined)return {version:1,usage:{},sessions:{},accounts:{},recent:[],usedSessions:[]};
  if(!only(value,['version','usage','sessions','accounts','recent','usedSessions'])||value.version!==1||
    !object(value.accounts)||!object(value.sessions)||!object(value.usage)||!log(value.recent,256)||
    value.usedSessions!==undefined&&!log(value.usedSessions,512)||
    !Object.entries(value.accounts).every(([key,id])=>hash(key)&&hash(id)))throw storeError();
  const ids=new Set();
  for(const [key,row] of Object.entries(value.sessions)){
    if(!hash(key)||!only(row,['scope','sessionId','lastMessageId','historyHash','binding'])||
       !only(row.scope,keys)||!keys.every(k=>k==='operationId'&&!Object.hasOwn(row.scope,k)||hash(row.scope[k]))||
       !hash(value.accounts[row.scope.connectionId])||!validSessionId(row.sessionId)||ids.has(row.sessionId)||
       !hash(row.lastMessageId)||!hash(row.historyHash))throw storeError();
    ids.add(row.sessionId);
    // Pre-binding development snapshots can retain usage, but cannot authorize a resume.
    if(!Object.hasOwn(row,'binding')){
      delete value.sessions[key];
      const token=digest(row.sessionId),old=value.usedSessions??[];
      value.usedSessions=[...old.filter(id=>id!==token).slice(-511),token];
    }else if(row.binding!==seal(key,row,value.accounts))throw storeError();
  }
  const counters=['turns','input','output','unknown'];
  for(const [key,row] of Object.entries(value.usage)){
    if(!hash(key)||!only(row,['connection',...counters])||!hash(row.connection)||!hash(value.accounts[row.connection])||
       !counters.every(k=>Number.isSafeInteger(row[k])&&row[k]>=0)||row.unknown>row.turns)throw storeError();
  }
  return value;
}

// The host owns the transcript. Persist only opaque IDs, aggregate counts and hashed scope keys.
export class LocalSessions{
  #tail=Promise.resolve();
  #state;
  #loading;
  #pending=new Map();
  constructor(root){this.store=createSnapshotStorage(join(root,'local-ai-sessions.json'));}
  async load(){
    this.#loading??=readJson(this.store,undefined).then(value=>{
      this.#state=verified(value);
    }).catch(()=>{throw storeError()});
    await this.#loading;
  }
  mutate(fn){
    const action=this.#tail.then(async()=>{
      await this.load();
      const next=structuredClone(this.#state),result=fn(next);
      if(result===false)return;
      try{await this.store.writeText(JSON.stringify(verified(next)))}
      catch{throw storeError()}
      this.#state=next;
      return result;
    });
    this.#tail=action.catch(()=>{});
    return action;
  }
  linked(id,account){
    const expected=this.#state?.accounts[digest(id)];
    return !expected||expected===digest(account);
  }
  usage(key){return structuredClone(this.#state?.usage[key]??null);}
  has(id){return this.#pending.has(id);}
  isReserved(id,sid){return !!sid&&this.#pending.get(id)?.reserved===sid;}
  claim(key,id,scope,account){
    return this.mutate(state=>{
      const token=digest(id);
      if(state.recent.includes(token)||this.#pending.has(id))
        throw localFailure('LOCAL_AI_DUPLICATE','该消息已提交或状态待确认，不会自动重发');
      if([...this.#pending.values()].some(record=>record.key===key))
        throw localFailure('LOCAL_AI_BUSY','请等待上一条角色回复处理完成');
      if(!this.linked(scope.connectionId,account))throw localFailure('LOCAL_AI_CHANGED','订阅账号已切换，请另建连接');
      state.accounts[digest(scope.connectionId)]=digest(account);
      state.recent=[...state.recent.slice(-255),token];
      const prior=state.sessions[key],owner=safeScope(scope);
      if(prior&&(!matches(prior,owner)||!matches({scope:owner},prior.scope)))throw storeError();
      // Consume before sending. An interrupted submission must never resume an uncertain turn.
      delete state.sessions[key];
      this.#pending.set(id,{key,scope:owner,prior:prior?.sessionId});
      return prior;
    }).catch(error=>{if(error.code!=='LOCAL_AI_DUPLICATE')this.discard(id);throw error;});
  }
  reserve(id,sessionId,resume){
    return this.mutate(state=>{
      const record=this.#pending.get(id);
      const ref=validSessionId(sessionId)&&digest(sessionId),recent=state.usedSessions??[];
      // The ID of a "new" session is supplied by the agent. Prevent an old
      // dialogue from receiving another character's prompt, including a restart
      // after cancellation. The recent log holds hashes with no role/account link.
      if(!record||record.reserved||!ref||resume&&record.prior!==sessionId||
        !resume&&(record.prior===sessionId||recent.includes(ref))||
        Object.values(state.sessions).some(row=>row.sessionId===sessionId)||
        [...this.#pending.values()].some(other=>other!==record&&[other.reserved,other.prior].includes(sessionId)))
        throw localFailure('LOCAL_AI_SESSION','官方客户端的会话标识与当前对话不符，未提交新消息');
      record.reserved=sessionId;
      state.usedSessions=[...recent.filter(token=>token!==ref).slice(-511),ref];
    });
  }
  stage(id,sessionId){
    const record=this.#pending.get(id);
    if(record&&record.reserved===sessionId)record.sessionId=sessionId;
  }
  commit(id,{lastMessageId,historyHash}){
    return this.mutate(state=>{
      const record=this.#pending.get(id);
      if(!record?.sessionId||!lastMessageId||!historyHash)return false;
      const {key,scope,sessionId}=record;
      const row={scope,sessionId,lastMessageId:digest(lastMessageId),historyHash:digest(historyHash)};
      state.sessions[key]={...row,binding:seal(key,row,state.accounts)};
    }).finally(()=>this.discard(id));
  }
  async discard(id){this.#pending.delete(id);}
  clear(selector={},unlink=false){
    const filter=safeScope(selector);
    if(Object.keys(selector).length&&!Object.keys(filter).length)return;
    return this.mutate(state=>{
      let changed=false;
      for(const [id,p] of this.#pending)if(matches(p,filter))this.#pending.delete(id);
      for(const [key,p] of Object.entries(state.sessions))if(matches(p,filter)){delete state.sessions[key];changed=true;}
      if(unlink&&filter.connectionId&&state.accounts[filter.connectionId]){
        delete state.accounts[filter.connectionId];
        for(const key of Object.keys(state.usage))if(state.usage[key].connection===filter.connectionId)delete state.usage[key];
        changed=true;
      }
      return changed;
    });
  }
  count(key,connectionId,result){
    return this.mutate(state=>{
      const connection=digest(connectionId);
      const usage=state.usage[key]??={connection,turns:0,input:0,output:0,unknown:0};
      if(usage.connection!==connection)throw storeError();
      usage.turns++;
      if(!result||![result.input,result.output].every(x=>Number.isSafeInteger(x)&&x>=0))usage.unknown++;
      else {usage.input+=result.input;usage.output+=result.output;}
    });
  }
}
