// Emulates only the documented wire at the process boundary. Cannot launch a CLI or use a network.
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
const [kind,caseId,...args]=process.argv.slice(2);
const preview=/^preview-(cheng|lan)(-slow)?$/.test(caseId);
const slow=preview&&caseId.endsWith('-slow');
async function* response(payload){
  if(caseId==='group-voice'||caseId==='private-voice'){
    const text=process.env.AI_BUDDY_SYNTHETIC_LINE;
    if(!text||text.length>80)fail('fixture line');
    for(const record of [...(caseId==='group-voice'?[{type:'decision',speak:true}]:[]),{type:'segment',text,performance:{emotion:'happy',strength:'mild',delivery:'温柔地开心。'}},
         {type:'control',emotion:'cheerful',interactionTarget:caseId==='group-voice'?'group':'user',affectionTarget:'none',affection:0}])yield JSON.stringify(record)+'\n';
    return;
  }
  if(!preview){yield '你';yield '好';return;}
  const content=JSON.parse(payload.slice(payload.indexOf('\n')+1));
  const text=content.messages.at(-1).text;
  if(!text)fail('empty');
  const cheng=caseId.startsWith('preview-cheng');
  const line=/雨|伞/u.test(text)?(cheng?'雨还没停。/我把伞放在渡口的石阶旁了，/一起走吧。':'钟楼顶能避雨。/你上来的时候慢点，/木梯有点滑。'):
    /茶|吃|饭/u.test(text)?(cheng?'渡口那家店还开着。/我想喝杯热茶，/你呢？':'钟楼后面有家小馆。/上回那碗汤，/我还惦记着呢。'):
    cheng?'去渡口吧。/听说最后一班船/会经过芦苇滩。':'我带你去老钟楼。/赶在日落前上去，/还能看见对岸亮灯。';
  for(const chunk of line.split('/')){
    await new Promise(r=>setTimeout(r,slow?2800:120));
    yield chunk;
  }
}
const reply=object=>process.stdout.write(JSON.stringify(object)+'\n');
const fail=reason=>{console.error(reason);process.exit(2)};
const arg=name=>args[args.indexOf(name)+1];
if(process.env.ANTHROPIC_API_KEY||process.env.GEMINI_API_KEY||process.env.NODE_OPTIONS)fail('env');
if(kind==='claude-code'){
  if(!args.includes('--tools')||arg('--tools')!==''||!args.includes('--safe-mode')||!args.includes('--strict-mcp-config')||!args.includes('--disable-slash-commands')||args.includes('--bare'))fail('permissions');
  const sid=args.includes('--resume')?arg('--resume'):arg('--session-id');
  for await(const line of createInterface({input:process.stdin})){
    const payload=JSON.parse(line);
    if(payload.type!=='user'||!preview&&!JSON.stringify(payload.message).includes('你好'))fail('payload');
    if(caseId==='hang'){setInterval(()=>{},1000);continue;}
    if(caseId==='invalid'){process.stdout.write('{bad-data}\n');continue;}
    if(caseId!=='no-init')reply({type:'system',subtype:'init',model:caseId==='model-drift'?'wrong':arg('--model'),session_id:sid,
      ...(caseId!=='unknown-key'&&{apiKeySource:caseId==='key-source'?'apiKeyHelper':'none'}),tools:caseId==='tools'?['Bash']:[],mcp_servers:[]});
    if(['overage','warning-unknown','included-warning','rejected'].includes(caseId))reply({type:'rate_limit_event',session_id:sid,
      rate_limit_info:caseId==='rejected'?{status:'rejected',errorCode:'credits_required'}:
        {status:'allowed_warning',...(caseId!=='warning-unknown'&&{overageEnabled:caseId==='overage'})}});
    if(caseId==='server-tool')reply({type:'stream_event',session_id:sid,event:{type:'content_block_start',content_block:{type:'server_tool_use',name:'hidden'}}});
    const category={quota:'rate_limit',auth:'authentication_failed',credit:'billing_error',overload:'overloaded'}[caseId];
    if(category){reply({type:'assistant',session_id:sid,error:category,message:{content:[{type:'text',text:'secret'}]}});continue}
    if(caseId==='error'){reply({type:'result',session_id:sid,is_error:true,subtype:'success',result:'secret error'});continue}
    let result='';
    for await(const text of response(payload.message.content)){
      result+=text;
      reply({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text}}});
    }
    reply({type:'result',subtype:'success',is_error:false,result,session_id:sid,...(caseId==='billed-other'&&{modelUsage:{elsewhere:{inputTokens:2}}}),usage:{input_tokens:12,output_tokens:2}});
  }
}

if(kind==='antigravity'){
  if(!args.includes('acp')||!args.includes('--process-per-session')||arg('--agent')!=='ai-buddy-chat'||
     JSON.parse(arg('--settings')).useG1Credits!==false)fail('args');
  const {readFile}=await import('node:fs/promises');
  const spec=await readFile('.agents/agents/ai-buddy-chat.md','utf8');
  if(!spec.includes('tools: []')||!spec.includes('excludeDefaultComponents: true'))fail('safety');
  let sessionId;
  for await(const line of createInterface({input:process.stdin})){
    const {method,params,id}=JSON.parse(line);
    const answer=result=>reply({jsonrpc:'2.0',id,result});
    const notify=update=>reply({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}});
    if(method==='initialize')answer({protocolVersion:caseId==='version'?2:1,agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}});
    if(['session/new','session/resume','session/load'].includes(method)){
      if(params.mcpServers.length||params.cwd!==process.cwd())fail('context');
      sessionId=params.sessionId??(caseId==='same-session'?'ambiguous-session':randomUUID());
      if(caseId==='auth'||caseId==='stale'){
        reply({jsonrpc:'2.0',id,error:{code:caseId==='auth'?-32000:-32002,message:'secret'}});continue;
      }
      const currentValue=['model-missing','switch-model'].includes(caseId)?'different':'fixture';
      const options=caseId==='switch-model'?[{group:'available',options:[{value:'fixture'}]}]:[{value:currentValue}];
      answer({sessionId,configOptions:[{id:'model',category:'model',currentValue,options},
        ...(caseId==='credits-on'?[{id:'useG1Credits',currentValue:true}]:[]),
        ...(caseId==='duplicate-model'?[{id:'other',category:'model',currentValue:'other'}]:[])]});
    }
    if(method==='session/set_config_option')answer({configOptions:[{id:'model',currentValue:params.value}]});
    if(method==='session/prompt'){
      if(caseId==='session-mode')notify({sessionUpdate:'current_mode_update',currentModeId:'full-access'});
      if(caseId==='config-missing')notify({sessionUpdate:'config_option_update',configOptions:[]});
      if(caseId==='credits-update'||caseId==='config-shift')notify({sessionUpdate:'config_option_update',
        configOptions:[{id:'model',currentValue:'fixture'},caseId==='credits-update'?{id:'useG1Credits',currentValue:true}:{id:'speed',currentValue:'fast'}]});
      if(caseId==='model-drift')notify({sessionUpdate:'config_option_update',configOptions:[{id:'model',currentValue:'different'}]});
      if(params.sessionId!==sessionId||!preview&&!JSON.stringify(params.prompt).includes('你好'))fail('prompt');
      if(caseId==='hang'){setInterval(()=>{},1000);continue}
      if(caseId==='permission'){reply({jsonrpc:'2.0',method:'session/request_permission',id:'approve',params:{sessionId}});continue}
      if(caseId==='tools'){notify({sessionUpdate:'tool_call'});continue}
      notify({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'do not expose'}});
      for await(const text of response(params.prompt[0].text))notify({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
      answer({stopReason:caseId==='stop'?'max_tokens':'end_turn',usage:{inputTokens:15,...(caseId!=='switch-model'&&{outputTokens:2})}});
    }
  }
}
