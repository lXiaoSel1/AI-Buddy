import {protocolError,toolError,delta,authError,creditsError,billingError,quotaError,serviceError,modelError} from './local-ai-process.mjs';

// The prompt and private history travel only over stdin. Do not use --bare (changes auth).
export function argumentsFor({profile,sessionId,resume}){
  return ['-p','--input-format','stream-json','--output-format','stream-json','--verbose',
    '--include-partial-messages','--safe-mode','--disable-slash-commands','--tools','',
    '--disallowedTools','*','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--max-turns','1',
    '--model',profile.model,
    resume?'--resume':'--session-id',sessionId];
}

export async function* exchange(session){
  const {send,events,options,submit,prompt,sessionId,child,exited}=session;
  await submit(sessionId);
  send({type:'user',message:{role:'user',content:prompt}});
  child.stdin.end();
  let text='',result=null,model=null;
  const errors=new Map([
    ['authentication_failed',authError],['oauth_org_not_allowed',billingError],['account_on_hold',billingError],
    ['billing_error',billingError],['cloud_credential_error',billingError],['rate_limit',quotaError],
    ['overloaded',serviceError],['server_error',serviceError],['model_not_found',modelError]
  ]);
  for await(const msg of events){
    options.signal.throwIfAborted();
    if(msg.session_id&&msg.session_id!==sessionId)throw protocolError();
    const error=msg.type==='assistant'?msg.error:msg.error_category;
    if(error)throw (errors.get(error)??protocolError)();
    if(msg.type==='system'&&msg.subtype==='api_retry')throw serviceError();
    // These are stop signals only. They arrive after submission, so their absence
    // cannot replace the separate preflight for every turn.
    if(msg.type==='rate_limit_event'){
      const info=msg.rate_limit_info;
      if(info?.status==='rejected'||info?.errorCode==='credits_required')throw quotaError();
      if(info?.overageEnabled===true||info?.status==='allowed_warning'&&info.overageEnabled!==false)
        throw creditsError(info?.overageEnabled);
      if(!['allowed','allowed_warning'].includes(info?.status)||info.errorCode!=null)throw protocolError();
    }
    if(msg.parent_tool_use_id||msg.type==='control_request'||msg.subtype==='permission_denied'||
       msg.type==='system'&&(msg.tools?.length||msg.mcp_servers?.length)||
       /(?:^|_)tool_(?:use|result)$/u.test(msg.event?.content_block?.type)||msg.message?.content?.some?.(part=>/(?:^|_)tool_(?:use|result)$/u.test(part.type)))throw toolError();
    if(msg.type==='system'&&msg.subtype==='init'){
      if(model||msg.session_id!==sessionId||!Array.isArray(msg.tools)||!Array.isArray(msg.mcp_servers))throw protocolError();
      if(msg.apiKeySource!=='none'||msg.apiProvider!=null&&msg.apiProvider!=='firstParty')throw billingError();
      if(typeof msg.model!=='string'||!msg.model.trim()||msg.model!==session.profile.model)throw modelError();
      model=msg.model;
    }
    if(['assistant','stream_event','result'].includes(msg.type)&&!model)throw protocolError();
    const observed=msg.message?.model??msg.event?.message?.model;
    if(observed&&observed!==model)throw modelError();
    if(msg.type==='stream_event'&&msg.event?.delta?.type==='text_delta'){
      if(result||typeof msg.event.delta.text!=='string')throw protocolError();
      text+=msg.event.delta.text;
      yield delta(msg.event.delta.text);
    }
    if(msg.type!=='result')continue;
    if(result||msg.is_error!==false||msg.subtype!=='success'||msg.session_id!==sessionId||msg.permission_denials?.length||
       typeof msg.result!=='string'||!msg.result.trim()||text&&msg.result!==text)throw protocolError();
    if(msg.modelUsage!=null&&(!msg.modelUsage||typeof msg.modelUsage!=='object'||Array.isArray(msg.modelUsage)||
       Object.keys(msg.modelUsage).some(id=>id!==model)))throw modelError();
    result=msg;
  }
  if(!result||!await exited)throw protocolError();
  if(!text)yield delta(result.result);
  return {sessionId,input:result.usage?.input_tokens,output:result.usage?.output_tokens};
}
