import React from 'react';
import {Segmented} from './ui-controls.mjs';
import {Icon} from './ui-icons.mjs';
import {t} from './i18n.mjs';
import {isSubscription,expiredMessage,freshUntil} from './local-ai-capabilities.mjs';

const h=React.createElement;

// Renderer snapshots never extend an eligibility check. Only repaint on expiry,
// without polling the official client or checking an account in the background.
function currentProfile(profile,now){
  const local=profile?.local;
  if(!local||!local.subscriptionEligible&&!local.expiresAt||freshUntil(local.expiresAt,now))return profile;
  return {...profile,local:{installed:local.installed,version:local.version,checkedAt:local.checkedAt,
    desktopInstalled:local.desktopInstalled,desktopVersion:local.desktopVersion,models:[],
    interactiveSession:false,subscriptionEligible:false,code:'LOCAL_AI_UNVERIFIED',message:expiredMessage}};
}
export function useLocalView(snapshot,edit){
  const [tick,wake]=React.useReducer(n=>n+1,0);
  const now=Date.now();
  const profiles=snapshot?.profiles??[];
  const next=[...profiles,edit].reduce((min,p)=>freshUntil(p?.local?.expiresAt,now)?Math.min(min,p.local.expiresAt):min,Infinity);
  React.useEffect(()=>{
    if(!Number.isFinite(next))return;
    const timer=setTimeout(wake,Math.max(1,Math.min(next-Date.now(),2147483647)));
    return ()=>clearTimeout(timer);
  },[next,tick]);
  return {view:snapshot&&{...snapshot,profiles:profiles.map(p=>currentProfile(p,now))},draft:currentProfile(edit,now)};
}

export function LocalAIChoices({presets,create,busy}){
  const local=presets.filter(item=>item.kind==='codex'||isSubscription(item));
  return h('section',{className:'ws-card ws-set'},
    h('h2',{className:'ws-sec'},t('本机 AI')),
    h('div',{className:'ws-srow'},h('div',null,
      h('b',null,t('使用自己的官方客户端')),
      h('small',null,t('新连接仅限套餐内用量。未确认登录、计费和权限隔离前无法发送。')))),
    h('div',{className:'ws-inline',style:{flexWrap:'wrap'}},...local.map(item=>
      h('button',{key:item.kind,className:'ui-btn sm','data-local-ai':item.kind,disabled:busy,onClick:()=>create(item.kind)},t(item.name)))),
    presets.some(p=>p.kind==='openai')&&h('div',{className:'ws-srow'},h('div',null,h('b',null,t('API 服务')),
      h('small',null,t('独立配置服务地址和密钥，按服务商规则计费。'))),
      h('button',{className:'ui-btn sm',disabled:busy,onClick:()=>create('openai')},t('添加 API'))));
}

function TestLocalConnection({draft,api,run,busy,enabled,reload,setDraft,setModels}){
  const [receipt,setReceipt]=React.useState(null);
  const check=async()=>{
    const {id,kind,model}=draft;
    try{
      setReceipt({checking:true});
      const result=await api.testLocal({id,kind,model});
      setReceipt(result);
    }catch(e){
      setReceipt({uncertain:true});
      throw e;
    }finally{
      const profile=(await reload()).profiles.find(p=>p.id===id);
      const local=profile?.local??null;
      setModels(local?.models??[]);
      setDraft(old=>old?.id===id&&old.model===model?{...old,local}:old);
    }
  };
  const hasResult=receipt&&!receipt.cancelled&&!receipt.checking;
  return h('section',{className:'ws-inline',style:{flexWrap:'wrap'}},
    h('button',{type:'button',className:'ui-btn sm','data-local-test':true,
      disabled:busy||!enabled||!!hasResult,onClick:()=>run(check)},t('单次消息测试')),
    h('small',{role:'status'},t(receipt?.checking?'等待单独确认或官方回复':receipt?.cancelled?'已取消，没有发送。':
      hasResult?receipt.ok?'收到回复，请在官方客户端核对额外点数及 API 账单。':'结果未确认，先核对用量，未自动重试。':
      enabled?'将在确认后消耗一次真实订阅请求。':'需先保存连接并通过订阅和权限检查。')),
    receipt?.attempts===1&&h('small',null,new Date(receipt.startedAt).toLocaleTimeString(),' · ',
      receipt.usage?t('输入 {input}，输出 {output} tokens').replace('{input}',receipt.usage.input).replace('{output}',receipt.usage.output):t('用量未知')));
}
function GoogleModelFields({draft,models,busy,attr,inspect,select,setDraft,loading}){
  const row=models.find(m=>m.id===draft.model);
  const levels=draft.local?.quotaModel===row?.id?row?.reasoningEfforts:undefined;
  const label=t('推理强度（effort）'),effort=draft.reasoningEffort;
  const hint=loading?t('正在读取本机模型和套餐，不发送消息…'):
    !row?t('获取模型列表后可选择模型和推理强度。'):
    t('已读取 {count} 个模型').replace('{count}',String(models.length));
  const detail=effort&&!levels?.includes(effort)?t('已保存的档位待核实')+' · '+effort:
    levels&&!levels.length?t('此模型使用固定推理强度。'):
    levels&&row.defaultReasoningEffort?t('客户端默认')+' · '+row.defaultReasoningEffort:null;
  return h('div',{className:'ws-fgroup'},
    h('h4',null,t('模型')),
    h('div',{className:'ws-fld ws-span2'},
      h('span',null,t('模型 ID')),
      h('div',{className:'ws-inline',style:{flexWrap:'wrap'}},
        h('select',{...attr('field','model-select'),'aria-label':t('可用模型'),disabled:busy||!models.length,
          value:row?.id??'',onChange:event=>select(event.target.value),style:{flex:'1.2 1 155px',minWidth:0}},
          !row&&h('option',{value:'',disabled:true},t('客户端默认')),
          ...models.map(m=>h('option',{key:m.id,value:m.id,title:m.id},m.name))),
        h('input',{...attr('field','model'),'aria-label':t('模型 ID'),value:draft.model==='default'?'':draft.model,
          style:{flex:'1 1 130px',minWidth:0},autoComplete:'off',spellCheck:false,disabled:busy,placeholder:t('模型 ID'),
          onChange:e=>setDraft({...draft,model:e.target.value,reasoningEffort:null,local:null})}),
        h('button',{type:'button',className:'ui-btn',...attr('action','list'),disabled:busy,onClick:()=>inspect()},
          Icon('refresh'),t('获取模型列表'))),
      h('small',{role:'status'},hint)),
    h('div',{className:'ws-fld'},
      h('span',null,label),
      h(Segmented,{size:'sm',label,...attr('field','reasoningEffort'),disabled:busy||(!levels?.length&&!effort),
        value:effort??'',options:[['',t('模型默认')],...(levels??[]).map(v=>[v,v])],
        onChange:value=>{
          const next={...draft,reasoningEffort:value||null};
          setDraft(next);
          if(draft.local?.code==='LOCAL_AI_EFFORT')void inspect(next);
        }}),
      h('small',null,[detail,t('当前 Antigravity 客户端未提供独立速度选项。')].filter(Boolean).join(' · '))));
}

export function LocalAIEditor({draft,api,busy,run,setDraft,models,setModels,attr,reload,saved}){
  const info=currentProfile(draft,Date.now()).local;
  if(info?.message===expiredMessage)models=[];
  const claude=draft.kind==='claude-code';
  const state=(v,yes,no)=>t(v==null?'待核实':v?yes:no);
  const [loading,setLoading]=React.useState(false);
  const inspect=(target=draft)=>run(async()=>{
    setLoading(true);
    try{
      let result=await api.inspectLocal(target);
      const model=!claude&&(!target.model||target.model==='default')?
        result.quotaModel??result.defaultModel??target.model:target.model;
      if(target.id&&model!==target.model)result=await api.inspectLocal({...target,model});
      setModels(result.models??[]);
      setDraft(old=>old?.kind===target.kind&&old?.id===target.id&&old?.executable===target.executable&&old?.model===target.model?
        {...old,model,local:result}:old);
    }catch(error){
      setModels([]);
      setDraft(old=>old?{...old,local:null}:old);
      throw error;
    }finally{setLoading(false);}
  });
  // One check when explicitly opening the editor. Never poll saved connections.
  React.useEffect(()=>{
    if(!claude&&!busy&&!models.some(m=>m.id===draft.model&&m.reasoningEfforts))void inspect();
  },[draft.kind,draft.id]);
  const select=model=>{
    const next={...draft,model,reasoningEffort:null,local:null};
    setDraft(next);
    void inspect(next);
  };
  const choose=async()=>{
    const executable=await api.chooseLocal(draft.kind);
    if(executable){setDraft(old=>({...old,executable,local:null,model:'default',reasoningEffort:null}));setModels([]);}
  };
  const facts=[
    [t('命令行程序'),state(info?.installed,'已发现','未发现')],
    [claude?t('文件版本'):t('CLI 版本'),info?.version||t('待核实')],
    [t('当前套餐'),info?.tier||t('待核实')],
    [t('登录状态'),state(info?.loggedIn,'已登录','未登录')],
    [t('额外计费'),state(info?.extraCredits,'已开启','已关闭')],
    [t('套餐额度'),state(info?.accountQuota,'可用','已用尽')],
    [t('连接协议'),claude?'Claude Code CLI':'Antigravity ACP'],
    [t('工具权限隔离'),state(info?.installed?info.toolIsolation:null,'已验证','尚未验证')],
    [t('角色私聊'),state(info?.interactiveSession,'可用','尚未开放')],
    ...(!claude?[[t('群聊发言'),state(info?.groupInteraction,'真人后优先一次','尚未开放')]]:[]),
    ...(!claude&&info?.desktopInstalled!=null?[[t('桌面应用'),info.desktopVersion||state(info.desktopInstalled,'已发现','未发现')]]:[]),
    ...(info?.checkedAt?[[t('上次检查'),new Date(info.checkedAt).toLocaleTimeString()]]:[]),
    ...(info?.quotaResetAt?[[t('额度恢复'),new Date(info.quotaResetAt).toLocaleString()]]:[])
  ];
  return h(React.Fragment,null,
    !claude&&h(GoogleModelFields,{draft,models,busy,attr,select,inspect,setDraft,loading}),
    h('div',{className:'ws-fgroup'},
    h('h4',null,t('仅使用订阅套餐')),
    h('p',{className:'ui-note',role:'status','data-subscription-status':true,
      style:{margin:0,color:info?.subscriptionEligible?'var(--buddy-ok, #92e6cf)':'var(--buddy-warn, #f2d4a6)'}},
      t(info?.message??'检查后显示官方客户端、登录和套餐。核实前不会发送，也不会切换到 API。')),
    h('div',{className:'ws-inline',style:{flexWrap:'wrap'}},
      h('button',{type:'button',className:'ui-btn sm',...attr('action','inspect'),disabled:busy,onClick:()=>inspect()},t('检查连接（不发消息）')),
      h('button',{type:'button',className:'ui-btn sm',disabled:busy,onClick:()=>run(choose)},t('指定已安装程序')),
      h('button',{type:'button',className:'ui-btn sm',disabled:busy,onClick:()=>run(()=>api.localHelp(draft.kind))},t('官方安装与登录指南'))),
    claude&&h('small',null,t('仅检查官方 Claude Code 的版本、登录和套餐，个人订阅请在官方客户端使用。')),
    !claude&&h('small',null,t('Antigravity CLI 更新后，请点「检查连接」重新核验。仅限 Google AI Ultra 个人订阅，请在官方客户端关闭 Use AI Credits。群聊只在你发言或点推进后优先回复一次。')),
    h('div',{className:'ws-fgrid',style:{gridTemplateColumns:'repeat(auto-fit,minmax(min(128px,100%),1fr))',gap:'12px',margin:'6px 0'}},...facts.map(([label,value])=>
      h('div',{key:label,className:'ws-fld',style:{gap:2,overflowWrap:'anywhere'}},
        h('span',{style:{fontSize:12,color:'var(--buddy-muted,#a7bad6)'}},label),h('b',{style:{fontSize:14}},value)))),
    draft.executable&&h('small',{style:{overflowWrap:'anywhere'}},draft.executable,' ',
      h('button',{type:'button',className:'ui-btn sm',disabled:busy,onClick:()=>{setModels([]);setDraft(old=>({...old,executable:'',local:null,model:'default',reasoningEffort:null}));}},t('恢复自动检测'))),
    claude&&h('label',{className:'ws-fld'},h('span',null,t('官方模型')),
      h('select',{...attr('field','model'),value:draft.model,disabled:busy||!models.length,
        onChange:event=>setDraft({...draft,model:event.target.value,local:null})},
        !models.some(m=>m.id===draft.model)&&h('option',{value:draft.model},draft.model==='default'?t('客户端默认'):draft.model),
        ...models.map(m=>h('option',{value:m.id,key:m.id},m.name)))),
    api.testLocal&&h(TestLocalConnection,{key:JSON.stringify([draft.id,draft.model,draft.executable,draft.reasoningEffort]),draft,api,run,busy,
      enabled:!!(reload&&saved&&draft.kind===saved.kind&&draft.model===saved.model&&draft.executable===saved.executable&&
        (draft.reasoningEffort??null)===(saved.reasoningEffort??null)&&info?.subscriptionEligible),
      reload,setDraft,setModels}),
    info?.usage&&h('section',{className:'ui-note'},
      h('b',null,t('本连接的会话用量')),
      h('p',null,t('提交 {turns} 次，输入 {input} tokens，输出 {output} tokens，另有 {unknown} 次用量未知。')
        .replace('{turns}',info.usage.turns).replace('{input}',info.usage.input)
        .replace('{output}',info.usage.output).replace('{unknown}',info.usage.unknown)),
      h('small',null,t('数据来自官方会话回报，未重复计入 API 用量。余额以官方客户端为准。'))),
    h('small',null,t('本机订阅仅用于私聊和手动群聊，不用于合影、牌局、工作或后台任务。')),
    h('small',null,t('删除本体记录不会删除官方客户端历史。'))));
}
