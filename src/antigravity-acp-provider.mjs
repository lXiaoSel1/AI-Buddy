import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {delta,protocolError,toolError,creditsError,authError,sessionError,modelError} from './local-ai-process.mjs';

export async function argumentsFor({cwd}){
  const path=join(cwd,'.agents','agents');
  await mkdir(path,{recursive:true});
  await writeFile(join(path,'ai-buddy-chat.md'),[
    '---','name: ai-buddy-chat','description: Text only conversation','mainAgent: true',
    'subagent: false','tools: []','excludeDefaultComponents: true','mcpServers: []',
    'commandExecutionPolicy: off','---','Reply only in text. Do not use tools.'
  ].join('\n'),{flag:'wx'});
  // Never inherit a permissive working directory. Version/permission verification is a separate gate.
  return policyArguments();
}
export function policyArguments(){
  const settings={useG1Credits:false,allowNonWorkspaceAccess:false,permissions:{deny:[
    'read_file(*)','write_file(*)','read_url(*)','execute_url(*)','download_url(*)','command(*)','mcp(*)'
  ]}};
  return ['--settings',JSON.stringify(settings),'acp','--process-per-session','--agent','ai-buddy-chat','--sandbox','--include-default-customizations=false'];
}
export function cancel(session){
  if(session.activeId)session.send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:session.activeId}});
}

function readConfig(list,modelId){
  if(!Array.isArray(list))throw modelError();
  const models=list.filter(o=>o?.id==='model'||o?.category==='model'||modelId&&o?.id===modelId);
  const model=models[0];
  if(models.length!==1||typeof model.id!=='string'||!model.id||typeof model.currentValue!=='string'||!model.currentValue||
    modelId&&model.id!==modelId)throw modelError();
  const extras=list.filter(o=>o!==model);
  if(new Set(extras.map(o=>o?.id)).size!==extras.length)throw protocolError();
  const values=extras.map(o=>{
    if(!o||typeof o.id!=='string'||!o.id||!['string','number','boolean'].includes(typeof o.currentValue))throw protocolError();
    if(o.id==='useG1Credits'&&o.currentValue!==false)throw creditsError(o.currentValue);
    return [o.id,o.currentValue];
  });
  const thought=extras.find(o=>o.id==='thought_level');
  if(thought&&!agyOptionAvailable(thought,thought.currentValue))throw modelError();
  const signature=JSON.stringify(values.filter(([id])=>id!=='thought_level').sort(([a],[b])=>a.localeCompare(b)));
  return {model,thought,signature};
}
function checkPinned(config,expected){
  if(config.model.currentValue!==expected.model.currentValue)throw modelError();
  if(config.signature!==expected.signature||config.thought?.currentValue!==expected.thought?.currentValue)throw protocolError();
}
async function* rpc(session,method,params,onConfig){
  const id=++session.sequence;
  session.send({jsonrpc:'2.0',id,method,params});
  // A single stream spans the complete handshake and turn. Never close it between RPCs.
  while(true){
    const {done,value:msg}=await session.events.next();
    if(done||msg.jsonrpc!=='2.0')throw protocolError();
    if(msg.error){
      if(msg.id!==id||msg.result||msg.method)throw protocolError();
      if(msg.error.code===-32000)throw authError();
      if(msg.error.code===-32002)throw sessionError();
      throw protocolError();
    }
    if(!msg.method){
      if(msg.id!==id||!msg.result||typeof msg.result!=='object'||Array.isArray(msg.result))throw protocolError();
      return msg.result;
    }
    if(msg.id!=null){
      const deny=msg.method==='session/request_permission'
        ?{result:{outcome:{outcome:'cancelled'}}}
        :{error:{code:-32601,message:'Client capability disabled'}};
      session.send({jsonrpc:'2.0',id:msg.id,...deny});
      throw toolError();
    }
    if(msg.method!=='session/update')continue;
    const {sessionId,update}=msg.params??{};
    if(!update||session.activeId&&session.activeId!==sessionId)throw protocolError();
    if(['tool_call','tool_call_update'].includes(update.sessionUpdate))throw toolError();
    // Loading history precedes the authoritative session configuration. Once
    // pinned, a mode or parameter change needs a new verification first.
    if(session.activeId&&update.sessionUpdate==='current_mode_update')throw toolError();
    if(update.sessionUpdate==='config_option_update'){
      if(onConfig)onConfig(update.configOptions);
      else if(session.pinned)checkPinned(readConfig(update.configOptions,session.pinned.model.id),session.pinned);
    }
    if(method!=='session/prompt')continue;
    if(update.sessionUpdate==='agent_message_chunk'&&update.content?.annotations?.audience?.length&&
      !update.content.annotations.audience.includes('user'))continue;
    if(update.sessionUpdate!=='agent_message_chunk')continue;
    if(update.content?.type!=='text'||typeof update.content.text!=='string')throw protocolError();
    if(update.content.text.trim())session.visible=true;
    yield delta(update.content.text);
  }
}

async function* openSession(session){
  const {cwd,resume,sessionId}=session;
  session.sequence=0;
  const init=yield* rpc(session,'initialize',{protocolVersion:1,clientInfo:{name:'ai-buddy',version:'2.1.4'},clientCapabilities:{}});
  if(init.protocolVersion!==1)throw protocolError();
  const version=init.agentInfo?.version;
  if(session.file?.officialPin&&(typeof version!=='string'||version.replace(/^v/i,'')!==session.file.version))throw protocolError();
  const flags=init.agentCapabilities;
  const restore=flags?.sessionCapabilities?.resume?'session/resume':flags?.loadSession?'session/load':null;
  if(resume&&!restore)throw protocolError();
  const result=yield* rpc(session,resume?restore:'session/new',{cwd,mcpServers:[],...(resume?{sessionId}:{})});
  const sid=result.sessionId??(resume?sessionId:null);
  if(typeof sid!=='string'||!/^[a-zA-Z0-9_.:-]{1,256}$/.test(sid)||resume&&sessionId!==sid)throw protocolError();
  session.activeId=sid;
  return result;
}
// Only create an empty ACP session. Status never sends a prompt or executes tools.
export async function inspectSession(session){
  const first=await openSession(session).next();
  if(!first.done)throw protocolError();
  return first.value;
}
function agyOptionAvailable(option,value){
  return typeof value==='string'&&value.trim()!==''&&(!option?.type||option.type==='select')&&
    Array.isArray(option?.options)&&option.options.some(row=>row?.value===value||
      Array.isArray(row?.options)&&row.options.some(choice=>choice?.value===value));
}
async function changeOption(session,before,option,value){
  if(!agyOptionAvailable(option,value))throw modelError();
  const changingModel=option===before.model;
  let announced;
  function validate(list,notification){
    const next=readConfig(list,before.model.id);
    if(next.signature!==before.signature)throw protocolError();
    // agy may deliver the previous setter's echo during the following RPC.
    // Accept only the exact prior values until the new state is announced.
    if(notification&&!announced&&next.model.currentValue===before.model.currentValue&&
      next.thought?.currentValue===before.thought?.currentValue)return;
    if(next.model.currentValue!==(changingModel?value:before.model.currentValue))throw modelError();
    if(!changingModel&&(next.thought?.currentValue!==value||!agyOptionAvailable(next.thought,value)))throw modelError();
    if(announced)checkPinned(next,announced);
    announced=next;
  }
  const params={sessionId:session.activeId,configId:option.id,value};
  const reply=await rpc(session,'session/set_config_option',params,list=>validate(list,true)).next();
  if(!reply.done)throw protocolError();
  validate(reply.value.configOptions,false);
  session.pinned=announced;
  return reply.value.configOptions;
}
export async function selectModel(session,result,model){
  if(!session.activeId||result.sessionId!=null&&result.sessionId!==session.activeId)throw protocolError();
  const before=readConfig(result.configOptions,session.pinned?.model.id);
  if(session.pinned)checkPinned(before,session.pinned);
  if(before.model.currentValue===model){
    session.pinned=before;
    return result;
  }
  const configOptions=await changeOption(session,before,before.model,model);
  return {...result,configOptions};
}
export async function* exchange(session){
  const {profile,prompt,submit}=session;
  const result=yield* openSession(session),sid=session.activeId;
  if(session.file?.officialPin&&await session.verifyPlan?.(result,profile.model,session)!==true)throw protocolError();
  await selectModel(session,result,profile.model);
  if(profile.reasoningEffort!=null){
    const {thought}=session.pinned;
    if(!agyOptionAvailable(thought,profile.reasoningEffort))throw modelError();
    if(thought.currentValue!==profile.reasoningEffort)
      await changeOption(session,session.pinned,thought,profile.reasoningEffort);
  }
  await submit(sid);
  const turn=yield* rpc(session,'session/prompt',{sessionId:sid,prompt:[{type:'text',text:prompt}]});
  if(turn.stopReason!=='end_turn'||!session.visible)throw protocolError();
  return {sessionId:sid,input:turn.usage?.inputTokens,output:turn.usage?.outputTokens};
}
