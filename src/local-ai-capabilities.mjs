// This module is shared with the renderer. Only the main process can supply evidence.
export const LOCAL_PRESETS=Object.freeze([
  {kind:'claude-code',name:'本机 Claude Code',protocol:'claude-cli',model:'default',baseUrl:''},
  {kind:'antigravity',name:'本机 Antigravity',protocol:'antigravity-acp',model:'default',baseUrl:''}
].map(Object.freeze));
export const localPreset=kind=>LOCAL_PRESETS.find(p=>p.kind===kind);
export const isSubscription=profile=>!!localPreset(profile?.kind);
// A legacy/captured profile may expose only its protocol. It still cannot
// authorize a plugin, background job or group turn without the live host grant.
export const isSubscriptionConnection=profile=>isSubscription(profile)||LOCAL_PRESETS.some(p=>p.protocol===profile?.protocol);
export const localFailure=(code,message)=>Object.assign(Error(message),{code});
const validModel=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,159}$/.test(id);
const googleEfforts=new Set(['none','low','medium','high','xhigh','max']);
export function modelCatalog(evidence){
  const list=evidence?.models;
  if(!Array.isArray(list)||list.length>512||list.some(m=>!validModel(m?.id)))return [];
  const models=new Map();
  for(const {id,name,reasoningEfforts,defaultReasoningEffort} of list){
    if(models.has(id))continue;
    const google=evidence.kind==='antigravity';
    const named=google&&typeof name==='string'&&name.trim()&&name.length<=160&&!/[\x00-\x1f\x7f]/.test(name);
    const row={id,name:named?name.trim():id};
    if(google&&id===evidence.quotaModel&&Array.isArray(reasoningEfforts)){
      row.reasoningEfforts=[...new Set(reasoningEfforts.filter(level=>googleEfforts.has(level)))];
      if(row.reasoningEfforts.includes(defaultReasoningEffort))row.defaultReasoningEffort=defaultReasoningEffort;
    }
    models.set(id,row);
  }
  return [...models.values()];
}
export function subscriptionDraft(draft,previous,id,name,model){
  const preset=localPreset(draft.kind);
  if(draft.baseUrl||draft.key||draft.keyCiphertext||draft.protocol&&draft.protocol!==preset.protocol)
    throw Error('本机订阅不接受 API Key、服务地址或其他协议');
  if(model&&!validModel(model))throw Error('请使用官方模型 ID');
  const path=String(draft.executable??previous?.executable??'').trim();
  const filename=draft.kind==='claude-code'?'claude.exe':'agy.exe';
  if(path&&(!/^[a-z]:[\\/]/i.test(path)||path.length>1024||/[\x00-\x1f"<>|?*:]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path.slice(2))||path.split(/[\\/]/).at(-1).toLowerCase()!==filename))throw Error('请指定本机 '+filename+' 的完整路径');
  const profile={...preset,id,name,model:model||'default',models:[],executable:path};
  if(profile.kind==='antigravity'){
    const prior=previous?.model===profile.model&&previous.executable===path?previous.reasoningEffort:null;
    const effort=(Object.hasOwn(draft,'reasoningEffort')?draft.reasoningEffort:prior)??null;
    if(effort!==null&&!googleEfforts.has(effort))throw Error('请使用官方客户端支持的推理强度');
    profile.reasoningEffort=effort;
  }
  return profile;
}
export const expiredMessage='订阅核验已过期，请重新检查连接';
export const freshUntil=(expiresAt,now=Date.now())=>Number.isSafeInteger(expiresAt)&&expiresAt>now&&expiresAt<=8.64e15;
const googleIssues=new Map([
  ['LOCAL_AI_SIGNATURE','无法确认 Google 官方签名，未启动客户端。请检查 agy.exe 的来源。'],
  ['LOCAL_AI_INCOMPATIBLE','当前 Antigravity CLI 未通过协议或权限检查，请更新官方客户端后重新检查。'],
  ['LOCAL_AI_CHANGED','官方客户端已更新，请重新检查连接。'],
  ['LOCAL_AI_CREDITS','无法确认 AI Credits 已关闭，已阻止发送。请在官方客户端核对超额使用设置。'],
  ['LOCAL_AI_QUOTA_UNKNOWN','无法核实当前模型的订阅额度，已阻止发送。'],
  ['LOCAL_AI_PLAN','无法核实 Google AI Ultra 套餐或模型权限，已阻止发送。']
]);
export function eligibility(profile,evidence){
  const no=(code,message)=>({subscriptionEligible:false,code,message});
  if(!evidence)return no('LOCAL_AI_UNVERIFIED','尚未核实官方登录、权限隔离和仅订阅计费，无法发送');
  if(!freshUntil(evidence.expiresAt))return no('LOCAL_AI_UNVERIFIED',expiredMessage);
  if(evidence.kind!==profile.kind)return no('LOCAL_AI_UNVERIFIED','无法确认本机订阅身份');
  if(evidence.serviceAvailable===false)return no('LOCAL_AI_SERVICE','官方订阅服务暂时不可用，请稍后重新检查');
  if(evidence.loggedIn===false)return no('LOCAL_AI_SIGN_IN','请先在官方客户端登录订阅账号');
  if(evidence.clientOnly===true)return no('LOCAL_AI_OFFICIAL_ONLY','请在官方 Claude Code 客户端内直接对话，AI 酱不代转个人订阅请求');
  if(evidence.extraCredits===true)return no('LOCAL_AI_CREDITS','请在官方客户端关闭订阅外的额外点数');
  if(profile.kind==='antigravity'&&evidence.issue)
    return no(googleIssues.has(evidence.issue)?evidence.issue:'LOCAL_AI_UNVERIFIED',
      googleIssues.get(evidence.issue)??'无法完成本机订阅核验，请重新检查');
  if(evidence.route&&evidence.route!=='personal-subscription')return no('LOCAL_AI_BILLING','当前计费方式不符合个人订阅要求');
  if(evidence.quotaModel!=null&&evidence.quotaModel!==profile.model)return no('LOCAL_AI_MODEL','模型已切换，请重新检查该模型的套餐额度');
  if(evidence.quotaAvailable===false)return no('LOCAL_AI_QUOTA','套餐额度已用尽，请等待恢复');
  const models=modelCatalog(evidence);
  if(evidence.serviceAvailable!==true||evidence.loggedIn!==true||evidence.route!=='personal-subscription'||
      evidence.extraCredits!==false||evidence.quotaAvailable!==true||typeof evidence.accountRef!=='string'||!evidence.accountRef.trim()||
      evidence.toolIsolation!==true||evidence.integrationApproved!==true||
      !evidence.version||evidence.officialRuntime!==true||evidence.supportedVersion!==true||
      !Number.isFinite(evidence.expiresAt)||evidence.expiresAt<=Date.now()||
      !models.length)
    return no('LOCAL_AI_UNVERIFIED','当前版本无法确认订阅、模型、权限与额外计费，已阻止发送');
  const selected=models.find(m=>m.id===profile.model);
  if(/^(?:default|auto)$/i.test(profile.model)||!selected)return no('LOCAL_AI_MODEL','请选择已核实的订阅模型');
  if(profile.kind==='antigravity'&&profile.reasoningEffort!=null&&!selected.reasoningEfforts?.includes(profile.reasoningEffort))
    return no('LOCAL_AI_EFFORT','当前模型不支持所选推理强度，请重新检查或使用客户端默认值');
  return {subscriptionEligible:true,code:null,message:profile.kind==='antigravity'&&evidence.groupInteraction===true?
    '支持角色私聊和群聊。群聊中只在你发言或点推进后优先回复一次。':'已通过订阅和隔离检查，仅支持角色私聊'};
}
