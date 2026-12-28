import test from 'node:test';
import assert from 'node:assert/strict';
import * as acp from '../src/antigravity-acp-provider.mjs';

const choices=(...values)=>values.map(value=>({value,name:value.toUpperCase()}));
const config=(model='neon',effort='low',levels=['low','high'])=>[
  {id:'mode',type:'select',currentValue:'default'},
  {id:'model',type:'select',currentValue:model,options:choices('neon','helium')},
  ...(effort===null?[]:[{id:'thought_level',type:'select',currentValue:effort,options:choices(...levels)}]),
  {id:'useG1Credits',currentValue:false}
];

// A setting reply is followed by a separate copy on the next RPC's event stream.
function peer({initial=config(),model='helium',effort,selected=config(model,'medium',['medium','high']),
  adjusted=config(model,effort,['medium','high']),verify=true,onPrompt,onChange}={}){
  const sessionId='blank',queue=[],calls=[],sessionResult={sessionId,configOptions:initial,_meta:{verified:true}};
  const update=event=>queue.push({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:event}});
  const notify=configOptions=>update({sessionUpdate:'config_option_update',configOptions});
  const session={
    cwd:'isolated',file:{officialPin:true,version:'1.6.4'},profile:{model,reasoningEffort:effort},prompt:'Hello',
    events:{async next(){assert.ok(queue.length,'missing fixture reply');return {done:false,value:queue.shift()};}},
    verifyPlan(result,id){calls.push(['verify',id]);return result===sessionResult&&verify;},
    async submit(id){calls.push(['submit',id]);},
    send({id,method,params}){
      const answer=result=>queue.push({jsonrpc:'2.0',id,result});
      calls.push(method==='session/set_config_option'?[params.configId,params.value]:[method]);
      if(method==='initialize')return answer({protocolVersion:1,agentInfo:{version:'1.6.4'}});
      if(method==='session/new')return answer(sessionResult);
      assert.equal(params.sessionId,sessionId);
      if(method==='session/set_config_option'){
        const next=params.configId==='model'?selected:adjusted;
        onChange?.({notify,update,next,params});
        answer({configOptions:next});
        notify(structuredClone(next));
        return;
      }
      assert.equal(method,'session/prompt');
      onPrompt?.({notify,update});
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Hello'}});
      answer({stopReason:'end_turn'});
    }
  };
  return {session,calls,sessionResult};
}

test('empty ACP inspection can select a named model and read its own effort menu without submitting',async()=>{
  for(const [initial,selected] of [
    [config(),config('helium','medium',['medium','high'])],
    [config(),config('helium',null)],
    [config('neon',null),config('helium')]
  ]){
    const {session,calls}=peer({initial,selected});
    const result=await acp.inspectSession(session);
    const next=await acp.selectModel(session,result,'helium');
    assert.deepEqual(next,{...result,configOptions:selected});
    assert.deepEqual(result.configOptions,initial);
    await acp.selectModel(session,next,'helium');
    assert.deepEqual(calls,[['initialize'],['session/new'],['model','helium']]);
  }
});

test('before one prompt, verify the original plan then set model and live effort despite delayed notifications',async()=>{
  for(const early of [true,false]){
    const {session,calls}=peer({effort:'high',initial:config('neon','low',['low']),
      onChange:({notify,next})=>{if(early)notify(next);}});
    assert.deepEqual(await Array.fromAsync(acp.exchange(session)),[{type:'text-delta',text:'Hello'}]);
    assert.deepEqual(calls,[['initialize'],['session/new'],['verify','helium'],['model','helium'],
      ['thought_level','high'],['submit','blank'],['session/prompt']]);
  }
});

test('default effort never changes the model default and current selections need no redundant setter',async()=>{
  for(const effort of [null,undefined,'low']){
    const {session,calls}=peer({model:'neon',effort});
    await Array.fromAsync(acp.exchange(session));
    assert.deepEqual(calls,[['initialize'],['session/new'],['verify','neon'],['submit','blank'],['session/prompt']]);
  }
});

test('an unverified plan, unsupported option, or mismatched readback aborts before submit',async()=>{
  const enabled=config('helium');enabled.at(-1).currentValue=true;
  const mode=config('helium','high');mode[0].currentValue='full-access';
  const extra=[...config('helium'),{id:'speed',currentValue:'high'}];
  const duplicate=[...config('helium'),{id:'thought_level',currentValue:'high'}];
  for(const [options,code] of [
    [{verify:false},'LOCAL_AI_PROTOCOL'],[{model:'missing'},'LOCAL_AI_MODEL'],
    [{effort:'low'},'LOCAL_AI_MODEL'],[{effort:'high',selected:config('helium',null)},'LOCAL_AI_MODEL'],
    [{effort:'high',model:'neon',initial:config('neon','high',['low'])},'LOCAL_AI_MODEL'],
    [{effort:'high',adjusted:config('helium','medium')},'LOCAL_AI_MODEL'],
    [{effort:'high',adjusted:config('helium','high',['medium'])},'LOCAL_AI_MODEL'],
    [{selected:config('neon')},'LOCAL_AI_MODEL'],[{selected:enabled},'LOCAL_AI_CREDITS'],
    [{selected:extra},'LOCAL_AI_PROTOCOL'],[{selected:duplicate},'LOCAL_AI_PROTOCOL'],
    [{selected:config('helium','bogus')},'LOCAL_AI_MODEL'],
    [{effort:'high',adjusted:mode},'LOCAL_AI_PROTOCOL'],
    [{effort:'high',onChange:({notify,params})=>{if(params.configId==='thought_level')notify(mode);}},'LOCAL_AI_PROTOCOL'],
    [{onChange:({update})=>update({sessionUpdate:'tool_call'})},'LOCAL_AI_TOOL']
  ]){
    const {session,calls}=peer(options);
    await assert.rejects(Array.fromAsync(acp.exchange(session)),{code});
    assert.ok(!calls.some(([kind])=>kind==='submit'||kind==='session/prompt'));
    if(options.verify===false)assert.deepEqual(calls,[['initialize'],['session/new'],['verify','helium']]);
  }
});

test('after the final setter no older values, extra options or tool events are accepted',async()=>{
  for(const [onPrompt,code] of [
    [({notify})=>notify(config('helium','medium',['medium','high'])),'LOCAL_AI_PROTOCOL'],
    [({notify})=>notify(config('neon','high')),'LOCAL_AI_MODEL'],
    [({notify})=>notify(config('helium',null)),'LOCAL_AI_PROTOCOL'],
    [({notify})=>notify([...config('helium','high'),{id:'speed',currentValue:'fast'}]),'LOCAL_AI_PROTOCOL'],
    [({update})=>update({sessionUpdate:'current_mode_update',currentModeId:'full-access'}),'LOCAL_AI_TOOL']
  ]){
    const {session,calls}=peer({effort:'high',onPrompt});
    await assert.rejects(Array.fromAsync(acp.exchange(session)),{code});
    assert.equal(calls.filter(([kind])=>kind==='session/prompt').length,1);
  }
});
