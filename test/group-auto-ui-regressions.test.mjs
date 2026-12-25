import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {scheduleRenderedAck,createR95ActionClient} from '../src/r95-core-page.mjs';
import {CompanionGroupStage} from '../src/group-stage-ui.mjs';
import {CompanionGroupDialogue} from '../src/companion-ui.mjs';
import {AutoRoundStrip,ChatR95CSS,GroupAutoPanel} from '../src/chat-r95-ui.mjs';
import {CompanionDesignCSS} from '../src/companion-design.mjs';
import {setLocale} from '../src/i18n.mjs';
import {groupDialogueText} from '../src/group-stage.mjs';

const render=(Component,props)=>renderToStaticMarkup(React.createElement(Component,props));
const scope={characterId:'claude',personaId:'default',lifeId:'life',operationId:'operation',channel:'app-group',conversationId:'group'};
const reply={id:'message',role:'assistant',characterId:'deepseek',characterName:'DeepSeek',text:'A complete reply.',status:'presented',autoRequestId:'auto-request'};
const members=['claude','deepseek','chatgpt','hunyuan'];
const names={claude:'Claude',deepseek:'DeepSeek',chatgpt:'GPT',hunyuan:'Hunyuan'};
const auto=overrides=>({id:'current-auto',status:'active',mode:'rounds',roundLimit:6,roundIndex:1,opportunityIndex:1,members,completed:{},pending:null,...overrides});
function state(autoValue=auto(),overrides={}){
 return {activeGroupId:'group',groups:[{id:'group',name:'Group',memberIds:members,personaId:'default'}],characters:members.map(id=>({id,name:names[id]})),personas:[],groupMessages:[{id:'user',role:'user',text:'Start.'},reply],groupRuntime:{status:'idle',queue:[],currentMessage:reply,streaming:null,canRetry:false,canContinue:false},r95:{scope,autoPresentation:{scope,messageId:reply.id,autoRequestId:reply.autoRequestId,characterId:reply.characterId},groupId:'group',settings:{auto:true},lines:[],auto:autoValue},...overrides};
}
const props=value=>({state:value,request:async()=>({ok:true}),chat:{enabled:true}});
test('only one available subscription shows advance, while a failed round cannot be advanced again',()=>{
 const html=(seats,extra={})=>render(CompanionGroupDialogue,props(state(null,{r95:null,groupRuntime:{status:'idle',queue:[],googleFirst:seats,...extra}})));
 assert.doesNotMatch(html([]),/data-google-next/);
 assert.doesNotMatch(html(['claude','chatgpt']),/data-google-next/);
 for(const [extra,blocked] of [[{},false],[{status:'failed',queue:['claude'],canRetry:false,error:'offline'},true]]){
  const action=html(['claude'],extra).match(/data-google-next[^]*?<button([^>]*)>/);
  assert.ok(action);assert.equal(action[1].includes('disabled'),blocked);
 }
 const autoView=render(GroupAutoPanel,{view:{groupId:'group',members:[],settings:{auto:true}},onAction:async()=>{}});
 assert.match(autoView,/<button[^>]*disabled[^>]*>(?:确认成员并开始|Authorize members and start|Confirm members and start)/);
});
async function settle(){for(let i=0;i<16;i++)await Promise.resolve();}
function detailsBlock(html,attribute){
 const start=html.search(new RegExp('<details\\b[^>]*'+attribute+'(?:=|\\s|>)'));
 assert.ok(start>=0,'Expected an accessible progress details control: '+attribute);
 const tokens=/<\/?details\b[^>]*>/g;tokens.lastIndex=start;let depth=0,match;
 while((match=tokens.exec(html))){depth+=match[0].startsWith('</')?-1:1;if(depth===0)return html.slice(start,tokens.lastIndex);}
 assert.fail('Unclosed details control');
}
function target(){const listeners=new Map();return {listeners,addEventListener(event,callback){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(callback);},removeEventListener(event,callback){listeners.get(event)?.delete(callback);},signal(event){for(const fn of listeners.get(event)??[])fn();}};}
function frames({ready=true,send=()=>({acknowledged:true})}={}){
 const previousWindow=globalThis.window,win={...target(),innerWidth:1000,innerHeight:800,getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'})};globalThis.window=win;
 let modal=false,next=1,sendCount=0,errorCount=0;const jobs=new Map(),timers=new Map(),observers=new Set(),errors=[],timerDelays=[];
 const node={dataset:ready?{groupMessageId:reply.id,autoRequestId:reply.autoRequestId}:{},textContent:reply.text,isConnected:true,parentElement:null,getClientRects:()=>[{}],getBoundingClientRect:()=>({width:200,height:50,top:20,left:20,right:220,bottom:70}),getAttribute:()=>null};
 const doc={...target(),hidden:false,documentElement:{},defaultView:win,querySelector:()=>modal?{}:null,querySelectorAll:()=>node.dataset.groupMessageId?[node]:[]};node.ownerDocument=doc;
 class Observer{constructor(callback){this.callback=callback;observers.add(this);}observe(root,options){this.options=options;}disconnect(){observers.delete(this);}}
 const requestFrame=callback=>{const id=next++;jobs.set(id,callback);return id;},cancelFrame=id=>jobs.delete(id),setTimer=(callback,delay)=>{const id=next++;timerDelays.push(delay);timers.set(id,callback);return id;},clearTimer=id=>timers.delete(id);
 let cancel=()=>{};
 return {doc,node,win,jobs,timers,timerDelays,Observer,requestFrame,cancelFrame,setTimer,clearTimer,
  start(extra={}){cancel=scheduleRenderedAck({document:doc,requestFrame,cancelFrame,Observer,setTimer,clearTimer,isReady:()=>!!node.dataset.groupMessageId&&!!node.dataset.autoRequestId&&node.textContent===reply.text,send:()=>{sendCount++;return send(sendCount);},onError:error=>{errorCount++;errors.push(error);},...extra});return cancel;},
  get sent(){return sendCount;},get failed(){return errorCount;},errors,
  frame(){const callbacks=[...jobs.values()];jobs.clear();for(const fn of callbacks)fn();},
  timer(){const callbacks=[...timers.values()];timers.clear();for(const fn of callbacks)fn();},
  mutate(type,attributeName){for(const observer of observers){const options=observer.options,accepted=type==='attributes'?options.attributes&&(!options.attributeFilter||options.attributeFilter.includes(attributeName)):type==='characterData'?options.characterData:options.childList;if(accepted)observer.callback([{type,attributeName,target:node}],observer);}},
  data(){node.dataset.groupMessageId=reply.id;node.dataset.autoRequestId=reply.autoRequestId;this.mutate('attributes','data-group-message-id');this.mutate('attributes','data-auto-request-id');},
  setModal(value){modal=value;},close(){cancel();globalThis.window=previousWindow;}
 };
}
function captureStageRender(value,request,stateSlots=[]){
 const internals=React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
 assert.ok(internals&&'H'in internals,'The installed React dispatcher must be available for a hook-only capture');
 const previous=internals.H,effects=[];let index=0,element;
 internals.H={useRef:initial=>({current:initial}),useState:initial=>{const slot=index++;if(!(slot in stateSlots))stateSlots[slot]=typeof initial==='function'?initial():initial;return [stateSlots[slot],next=>{stateSlots[slot]=typeof next==='function'?next(stateSlots[slot]):next;}];},useLayoutEffect(){},useEffect:(callback,dependencies)=>effects.push({callback,dependencies})};
 try{element=CompanionGroupStage({state:value,request});}finally{internals.H=previous;}
 return {element,effects};
}
function captureStage(value,request=async()=>({ok:true,r95Result:{acknowledged:true}})){
 const {effects}=captureStageRender(value,request),effect=effects.find(row=>row.callback.toString().includes('auto-rendered'));
 assert.ok(effect,'Expected the actual group rendered ACK effect');return effect;
}

test('stale and superseded presentation replies do not leave alerts on the group stage',async t=>{
 const doc=globalThis.document,requestFrame=globalThis.requestAnimationFrame,cancelFrame=globalThis.cancelAnimationFrame;
 let frame,cleanup;
 Object.assign(globalThis,{document:{hidden:false,querySelector:()=>null},requestAnimationFrame:callback=>{frame=callback;return 1;},cancelAnimationFrame:()=>{frame=null;}});
 t.after(()=>{cleanup?.();Object.assign(globalThis,{document:doc,requestAnimationFrame:requestFrame,cancelAnimationFrame:cancelFrame});});
 const value=state(null),pending={...reply,id:'first-pending',status:'pending-presentation'},slots=[];
 value.groupRuntime={...value.groupRuntime,pendingMessage:pending,status:'awaiting-presentation'};
 let reject,resolve,calls=0;
 const request=async(action,{id,requestId})=>{
  assert.equal(action,'companion-group-present');assert.equal(id,value.activeGroupId);
  assert.equal(requestId,value.groupRuntime.pendingMessage.id);calls++;
  return new Promise((done,fail)=>{resolve=done;reject=fail;});
 };
 const capture=()=>captureStageRender(value,request,slots);
 const start=()=>{const effect=capture().effects.find(row=>row.callback.toString().includes('companion-group-present'));assert.ok(effect);cleanup=effect.callback();};
 const html=()=>renderToStaticMarkup(capture().element);

 start();const staleAttempt=frame;staleAttempt();reject(Object.assign(Error('Pending message expired'),{code:'GROUP_PRESENTATION_STALE'}));await settle();
 assert.doesNotMatch(html(),/Pending message expired/);
 staleAttempt();await settle();
 assert.equal(calls,1,'An expired presentation is not retried');

 cleanup();value.groupRuntime.pendingMessage={...pending,id:'second-pending'};
 start();frame();reject(Error('Presentation bridge failed'));await settle();
 assert.match(html(),/role="alert">Presentation bridge failed/);
 frame();resolve({ok:true,presentationDeferred:true});await settle();
 assert.doesNotMatch(html(),/Presentation bridge failed/);

 frame();cleanup();value.groupRuntime.pendingMessage=null;value.groupRuntime.status='idle';
 reject(Error('Obsolete bridge error'));await settle();
 assert.doesNotMatch(html(),/Obsolete bridge error/);
});

test('group ACK wakes when only message data attributes arrive after the initial not-ready check',async t=>{
 const f=frames({ready:false});t.after(()=>f.close());f.start();assert.equal(f.jobs.size,0);f.data();assert.equal(f.jobs.size,1);f.frame();await settle();assert.equal(f.sent,0);f.frame();await settle();assert.equal(f.sent,1);
});
test('group ACK wakes for character data readiness and still waits two frames',async t=>{
 const f=frames();t.after(()=>f.close());f.node.textContent='partial';f.start();f.node.textContent=reply.text;f.mutate('characterData');assert.equal(f.jobs.size,1);f.frame();await settle();assert.equal(f.sent,0);f.frame();await settle();assert.equal(f.sent,1);
});
test('a rejected ACK retries after a timer through fresh hidden/modal and two-frame checks',async t=>{
 const f=frames({send:count=>count===1?Promise.reject(Error('temporary bridge error')):{acknowledged:true}});t.after(()=>f.close());f.start();f.frame();f.frame();await settle();assert.equal(f.sent,1);assert.equal(f.timers.size,1);
 f.doc.hidden=true;f.timer();f.frame();f.frame();await settle();assert.equal(f.sent,1,'A retry must not acknowledge a hidden document');
 f.doc.hidden=false;f.setModal(true);f.doc.signal('visibilitychange');f.frame();f.frame();await settle();assert.equal(f.sent,1,'An open modal still blocks the retry');
 f.setModal(false);f.mutate('attributes','open');f.frame();await settle();assert.equal(f.sent,1);f.frame();await settle();assert.equal(f.sent,2);assert.equal(f.timers.size,0);
});
test('ACK retries are finite and unmount cancels a queued retry',async t=>{
 const f=frames({send:()=>Promise.reject(Error('still unavailable'))});t.after(()=>f.close());const cancel=f.start();f.frame();f.frame();await settle();assert.equal(f.timers.size,1);
 let attempts=0;while(f.timers.size&&attempts++<12){f.timer();f.frame();f.frame();await settle();}
 assert.equal(f.sent,4,'One initial attempt and exactly three communication retries');assert.deepEqual(f.timerDelays,[250,1000,2500]);assert.equal(f.timers.size,0);assert.equal(f.jobs.size,0);f.close();
 const g=frames({send:()=>Promise.reject(Error('temporary'))});t.after(()=>g.close());const stop=g.start();g.frame();g.frame();await settle();assert.equal(g.timers.size,1);stop();assert.equal(g.timers.size,0);g.timer();g.frame();g.frame();await settle();assert.equal(g.sent,1);cancel();
});
test('a non-retryable ACK rejection does not schedule a timer',async t=>{
 const f=frames({send:()=>Promise.reject(Object.assign(Error('stale message'),{retryable:false}))});t.after(()=>f.close());f.start();f.frame();f.frame();await settle();assert.equal(f.sent,1);assert.equal(f.timers.size,0);assert.equal(f.jobs.size,0);
});
test('auto-rendered action requires an explicit acknowledged receipt and preserves retryability',async()=>{
 for(const receipt of [{acknowledged:false,retryable:true,reason:'not-ready'},{acknowledged:false,reason:'stale-message'},{}]){
  const client=createR95ActionClient(async()=>({ok:true,r95Result:receipt}));
  await assert.rejects(client('auto-rendered',{groupId:'group',messageId:reply.id,autoRequestId:reply.autoRequestId,scope}),error=>error.retryable===(receipt.retryable===true));
 }
 const client=createR95ActionClient(async()=>({ok:true,r95Result:{acknowledged:true,duplicate:true}}));assert.deepEqual(await client('auto-rendered',{messageId:reply.id}),{acknowledged:true,duplicate:true});
});
test('the real GroupStage ACK effect depends on streaming readiness, not every streamed character',()=>{
 const noStream=state(),a=state(),b=state();a.groupRuntime={...a.groupRuntime,streaming:{requestId:reply.id,text:'partial'}};b.groupRuntime={...b.groupRuntime,streaming:{requestId:reply.id,text:'a longer partial'}};
 assert.deepEqual(captureStage(a).dependencies,captureStage(b).dependencies,'Changing nonempty stream text must not rebuild the ACK controller');assert.notDeepEqual(captureStage(a).dependencies,captureStage(noStream).dependencies,'Clearing the stream must recheck the stable message DOM');
});
test('the real GroupStage sends the full group/message/request/scope identity through the action client',async t=>{
 const f=frames(),saved=Object.fromEntries(['document','requestAnimationFrame','cancelAnimationFrame','MutationObserver'].map(key=>[key,globalThis[key]]));let cleanup;t.after(()=>{cleanup?.();Object.assign(globalThis,saved);f.close();});Object.assign(globalThis,{document:f.doc,requestAnimationFrame:f.requestFrame,cancelAnimationFrame:f.cancelFrame,MutationObserver:f.Observer});const calls=[];
 const value=state(),occurrenceId='stored-occurrence';
 value.groupRuntime.currentMessage={...reply,occurrenceId};
 value.r95.autoPresentation.occurrenceId=occurrenceId;
 f.node.dataset.groupMessageOccurrence=occurrenceId;
 const effect=captureStage(value,async(action,payload)=>{calls.push({action,payload});return {ok:true,r95Result:{acknowledged:true}};});cleanup=effect.callback();f.frame();f.frame();await settle();assert.deepEqual(calls,[{action:'companion-r95',payload:{action:'auto-rendered',args:{groupId:'group',messageId:reply.id,occurrenceId,autoRequestId:reply.autoRequestId,scope}}}]);
});
test('paused or failed Auto keeps its own compact progress instead of exposing the cumulative manual round',()=>{
 setLocale('zh-CN');const history=[{id:'u',role:'user',text:'Start.'},...Array.from({length:20},(_,index)=>({...reply,id:'old-'+index,characterId:members[index%members.length]}))];
 for(const pending of [null,{characterId:'deepseek',requestId:'failed',status:'failed'}]){const value=state(auto({status:'paused',pending}),{groupMessages:history});value.groupRuntime={...value.groupRuntime,status:pending?'failed':'idle',canRetry:!!pending,queue:pending?['deepseek']:[],error:pending?'Request rejected':null};const html=render(CompanionGroupDialogue,props(value));assert.match(html,/data-auto-strip="group"/);assert.doesNotMatch(html,/data-group-round/);if(pending)assert.match(html,/重试 DeepSeek/);}
});
test('a paused Auto does not hide ordinary interjection continuation or stop controls',()=>{
 setLocale('zh-CN');const user={id:'interjection',role:'user',text:'A new ordinary turn.'},normal={...reply,id:'ordinary-reply',autoRequestId:undefined};
 for(const mode of ['list',undefined]){const value=state(auto({status:'paused'}),{groupMessages:[reply,user,normal],groupRuntime:{mode,roundId:'ordinary-round',status:'awaiting-continue',queue:['claude','chatgpt'],currentMessage:normal,pendingMessage:null,streaming:null,canContinue:true,canRetry:false}}),html=render(CompanionGroupDialogue,props(value));assert.match(html,/Auto 已暂停/);assert.match(html,/data-group-round/);const details=detailsBlock(html,'data-group-progress-details'),controls=html.replace(details,'');assert.match(controls,/data-companion-group-continue="true"/);assert.match(controls,/data-companion-group-stop="true"/);assert.doesNotMatch(controls,/disabled=""[^>]*data-companion-group-continue/);}
 const owned=state(auto({status:'paused',pending:{characterId:'deepseek',status:'failed'}}));owned.groupRuntime={...owned.groupRuntime,mode:'auto',roundId:'auto-round',status:'failed',queue:['deepseek'],canRetry:true,error:'Rejected'};assert.doesNotMatch(render(CompanionGroupDialogue,props(owned)),/data-group-round/);
});
for(const preserveLiteral of [false,true])test('GroupStage ACK exactly matches Dialogue for a name and source prefix'+(preserveLiteral?' explicitly quoted by the user':''),async t=>{
 const label='[2026-10-31; character-statement; group:group]',raw='DeepSeek：'+label+' 台词',message={...reply,text:groupDialogueText(raw,'DeepSeek'),request:{preserveSourceLiteral:preserveLiteral}},user={id:'u-prefix',role:'user',text:preserveLiteral?'请原样引用 '+label:'请继续讨论。'},value=state();value.groupMessages=[user,message];value.groupRuntime={...value.groupRuntime,mode:'auto',currentMessage:message};
 const expected=preserveLiteral?label+' 台词':'台词',html=render(CompanionGroupDialogue,props(value));assert.ok(html.includes('data-auto-request-id="auto-request">'+expected+'</div>'));assert.equal(message.text,label+' 台词','The stored/projected message remains intact');assert.equal(message.request.preserveSourceLiteral,preserveLiteral);
 const f=frames(),saved=Object.fromEntries(['document','requestAnimationFrame','cancelAnimationFrame','MutationObserver'].map(key=>[key,globalThis[key]]));let cleanup;t.after(()=>{cleanup?.();Object.assign(globalThis,saved);f.close();});Object.assign(globalThis,{document:f.doc,requestAnimationFrame:f.requestFrame,cancelAnimationFrame:f.cancelFrame,MutationObserver:f.Observer});let calls=0;f.node.textContent=expected+'wrong';cleanup=captureStage(value,async()=>{calls++;return {ok:true,r95Result:{acknowledged:true}};}).callback();f.frame();f.frame();await settle();assert.equal(calls,0,'A different body must not acknowledge, even when identities match');f.node.textContent=expected;f.mutate('characterData');f.frame();await settle();assert.equal(calls,0);f.frame();await settle();assert.equal(calls,1);assert.equal(message.text,label+' 台词');assert.equal(raw,'DeepSeek：'+label+' 台词');
});
test('Auto progress is collapsed, bounded, scoped to its completed records, and labels silent opportunities',()=>{
 setLocale('zh-CN');const current=auto({completed:{a:{characterId:'claude',roundIndex:0,opportunityIndex:0,status:'presented',messageId:'old'},b:{characterId:'deepseek',roundIndex:0,opportunityIndex:1,status:'silent',evidenceId:'silent-proof'},c:{characterId:'claude',roundIndex:1,opportunityIndex:0,status:'presented',messageId:'current'}}});const value=state(current);value.groupMessages.push({...reply,id:'foreign-old',characterName:'Old session only'});const html=render(CompanionGroupDialogue,props(value)),details=detailsBlock(html,'data-auto-progress-details');assert.doesNotMatch(details.match(/^<details[^>]*>/)[0],/\sopen(?:=|\s|>)/);assert.match(details,/data-auto-round-index="0"/);assert.match(details,/data-auto-round-index="1"/);assert.match(details,/沉默/);assert.doesNotMatch(details,/Old session only/);assert.match(html.replace(details,''),/暂停/);assert.match(html.replace(details,''),/停止/);assert.match(html.replace(details,''),/whg-line-now/,'Collapsing progress must not unmount the reply or its ACK DOM');
});
test('an ended Auto shows a compact summary until a new ordinary user round begins',()=>{
 setLocale('zh-CN');const value=state(auto({status:'ended',roundIndex:6,endedReason:'round-limit'}));let html=render(CompanionGroupDialogue,props(value));assert.match(html,/data-auto-ended/);assert.doesNotMatch(html,/data-group-round/);
 const user={id:'new-user',role:'user',text:'A new ordinary turn.'};value.groupMessages.push(user);value.groupRuntime={status:'queued',queue:['claude'],currentMessage:user,streaming:null,canRetry:false,canContinue:false};html=render(CompanionGroupDialogue,props(value));assert.match(html,/data-group-round/);assert.doesNotMatch(html,/data-auto-ended/);
});
test('ordinary progress defaults to collapsed and leaves continuation and stop outside its details',()=>{
 setLocale('zh-CN');const value=state(null);value.groupRuntime={...value.groupRuntime,status:'awaiting-continue',queue:['claude','chatgpt'],canContinue:true};const html=render(CompanionGroupDialogue,props(value)),details=detailsBlock(html,'data-group-progress-details');assert.doesNotMatch(details.match(/^<details[^>]*>/)[0],/\sopen(?:=|\s|>)/);const controls=html.replace(details,'');assert.match(controls,/data-companion-group-continue/);assert.match(controls,/data-companion-group-stop/);assert.match(controls,/whg-line-now/);
});
test('frameless groups show one round summary and only the three current-round actions',()=>{
 setLocale('zh-CN');
 const user={id:'ordinary-user',role:'user',text:'A new round.'},ordinary={...reply,autoRequestId:undefined};
 const value=state(null,{groupMessages:[user,ordinary]});
 value.groupRuntime={...value.groupRuntime,mode:'list',status:'awaiting-continue',canContinue:true,queue:['claude','chatgpt','hunyuan'],currentMessage:ordinary};
 const html=render(CompanionGroupDialogue,{...props(value),classic:false});
 assert.match(html,/class="lv gx-round-meta">本轮 · 第 2 位 \/ 共 4 位 · 下一位 Claude/);
 const actions=html.slice(html.indexOf('data-group-round="true"'),html.indexOf('data-galgame-input-toggle'));
 assert.match(actions,/<summary class="b">.*展开进度/);
 assert.match(actions,/<button type="button" class="b pri" data-companion-group-continue="true">继续 ▸/);
 assert.match(actions,/<button type="button" class="b" data-companion-group-stop="true">停止本轮/);
 assert.doesNotMatch(actions,/buddy-round-k|buddy-round-current|合影 CG|结束本次聊天/);
 value.r95={...value.r95,auto:auto({status:'paused'})};
 const paused=render(CompanionGroupDialogue,{...props(value),classic:false});
 assert.match(paused,/class="lv gx-round-meta">本轮 · 第 2 位 \/ 共 4 位 · 下一位 Claude/);
 assert.match(paused,/Auto 已暂停/);
 const classic=render(CompanionGroupDialogue,props(value));
 assert.match(classic,/buddy-round-k/);
 assert.match(classic,/buddy-round-current/);
 assert.match(classic,/合影 CG/);
 assert.match(classic,/结束本次聊天/);
});

test('expanded progress bodies have a 120px internal scrolling limit',()=>{
 const css=CompanionDesignCSS+'\n'+ChatR95CSS,body=css.match(/\.buddy-progress-body\s*\{([^}]+)\}/)?.[1];assert.ok(body,'Use one bounded progress body for ordinary and Auto details');assert.match(body,/max-height:\s*120px/);assert.match(body,/overflow(?:-y)?:\s*auto/);
});
test('Auto uses actual wait reasons while non-blocked generation takes precedence and older views stay conservative',()=>{
 setLocale('zh-CN');const waiting={presenting:/等待上一句显示/,input:/等待输入结束/,model:/等待模型/,['awaiting-user']:/等待你的回复/,['not-visible']:/等待对话窗口可见/,ready:/准备下一位/};
 for(const[reason,label]of Object.entries(waiting)){const html=render(AutoRoundStrip,{view:{groupId:'group',auto:auto(),autoWait:{reason,messageId:reply.id,characterId:'deepseek'}},onAction:async()=>{},nameOf:id=>names[id]});assert.match(html,label);}
 const busy=render(AutoRoundStrip,{view:{groupId:'group',auto:auto(),autoWait:{reason:'presenting'}},onAction:async()=>{},nameOf:id=>names[id],busy:true,speaker:'DeepSeek'});assert.match(busy,/DeepSeek/);assert.match(busy,/正在说|正在回复/);assert.doesNotMatch(busy,/等待上一句显示/);
 const legacy=render(AutoRoundStrip,{view:{groupId:'group',auto:auto()},onAction:async()=>{},nameOf:id=>names[id]});assert.match(legacy,/Auto 进行中/);assert.doesNotMatch(legacy,/等待上一句显示/);
});
test('new progress and wait labels have English translations',()=>{
 setLocale('en');try{for(const reason of ['presenting','input','model','awaiting-user','not-visible','ready']){const html=render(AutoRoundStrip,{view:{groupId:'group',auto:auto(),autoWait:{reason}},onAction:async()=>{},nameOf:id=>names[id]});assert.doesNotMatch(html,/[\u3400-\u9fff]/);assert.match(html,/details/);}}finally{setLocale('zh-CN');}
});

test('the second of three speakers shows the same next member in the line bar and progress popover',()=>{
 setLocale('zh-CN');
 const user={id:'opening',role:'user',text:'Start.'},first={...reply,id:'first',characterId:'claude',characterName:'Claude',autoRequestId:undefined};
 const value=state(null,{groups:[{id:'group',name:'Group',memberIds:members.slice(0,3),personaId:'default'}],groupMessages:[user,first]});
 value.groupRuntime={status:'waiting-model',mode:'list',roundId:'second-of-three',roundNumber:1,roundMembers:members.slice(0,3),
  spokenIds:['claude'],queue:['deepseek','chatgpt'],currentMessage:first};
 const renderDialogue=()=>render(CompanionGroupDialogue,{...props(value),classic:false,galgame:true});
 const server=React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
 const original=server.H;
 let serverDispatcher=original,reset;
 try{
  let replaced=false;
  Object.defineProperty(server,'H',{configurable:true,
   get:()=>serverDispatcher,
   set(value){
    serverDispatcher=value;
    if(!value?.useState||replaced)return;
    replaced=true;
    const useState=value.useState;
    let stateIndex=0;
    // SSR cannot click the disclosure. Initialize the popover's open state
    // while the production JSX still renders both public DOM surfaces.
    value.useState=(initial)=>useState(++stateIndex===10?true:initial);
    reset=()=>{value.useState=useState;};
   }});
  const html=renderDialogue();
  const next=html.match(/data-group-round-member="([^"]+)" data-round-status="next"[^>]*>[\s\S]*?<span class="q-round-name">([^<]+)<\/span>/);
  assert.deepEqual(next?.slice(1),['chatgpt','GPT']);
  assert.match(html,/class="lv gx-round-meta">本轮 · 第 2 位 \/ 共 3 位 · 下一位 GPT</);
 }finally{
  reset?.();
  Object.defineProperty(server,'H',{configurable:true,writable:true,enumerable:true,value:original});
 }
});
