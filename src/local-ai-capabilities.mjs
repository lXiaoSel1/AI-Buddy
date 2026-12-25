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
export function modelCatalog(evidence){
  const list=evidence?.models;
  if(!Array.isArray(list)||list.length>512||list.some(m=>!validModel(m?.id)))return [];
  return [...new Set(list.map(m=>m.id))].map(id=>({id,name:id}));
}
export function subscriptionDraft(draft,previous,id,name,model){
  const preset=localPreset(draft.kind);
  if(draft.baseUrl||draft.key||draft.keyCiphertext||draft.protocol&&draft.protocol!==preset.protocol)
    throw Error('本机订阅不接受 API Key、服务地址或其他协议');
  if(model&&!validModel(model))throw Error('请使用官方模型 ID');
  const path=String(draft.executable??previous?.executable??'').trim();
  const filename=draft.kind==='claude-code'?'claude.exe':'agy.exe';
  if(path&&(!/^[a-z]:[\\/]/i.test(path)||path.length>1024||/[\x00-\x1f"<>|?*:]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path.slice(2))||path.split(/[\\/]/).at(-1).toLowerCase()!==filename))throw Error('请指定本机 '+filename+' 的完整路径');
  return {...preset,id,name,model:model||'default',models:[],executable:path};
}
export const expiredMessage='订阅核验已过期，请重新检查连接';
export const freshUntil=(expiresAt,now=Date.now())=>Number.isSafeInteger(expiresAt)&&expiresAt>now&&expiresAt<=8.64e15;
export function eligibility(profile,evidence){
  const no=(code,message)=>({subscriptionEligible:false,code,message});
  if(!evidence)return no('LOCAL_AI_UNVERIFIED','尚未核实官方登录、权限隔离和仅订阅计费，无法发送');
  if(!freshUntil(evidence.expiresAt))return no('LOCAL_AI_UNVERIFIED',expiredMessage);
  if(evidence.kind!==profile.kind)return no('LOCAL_AI_UNVERIFIED','无法确认本机订阅身份');
  if(evidence.serviceAvailable===false)return no('LOCAL_AI_SERVICE','官方订阅服务暂时不可用，请稍后重新检查');
  if(evidence.loggedIn===false)return no('LOCAL_AI_SIGN_IN','请先在官方客户端登录订阅账号');
  if(evidence.clientOnly===true)return no('LOCAL_AI_OFFICIAL_ONLY','请在官方 Claude Code 客户端内直接对话，AI 酱不代转个人订阅请求');
  if(evidence.extraCredits===true)return no('LOCAL_AI_CREDITS','请在官方客户端关闭订阅外的额外点数');
  if(evidence.route&&evidence.route!=='personal-subscription')return no('LOCAL_AI_BILLING','当前计费方式不符合个人订阅要求');
  if(evidence.quotaModel!=null&&evidence.quotaModel!==profile.model)return no('LOCAL_AI_MODEL','模型已切换，请重新检查该模型的套餐额度');
  if(evidence.quotaAvailable===false)return no('LOCAL_AI_QUOTA','套餐额度已用尽，请等待恢复');
  if(evidence.serviceAvailable!==true||evidence.loggedIn!==true||evidence.route!=='personal-subscription'||
      evidence.extraCredits!==false||evidence.quotaAvailable!==true||typeof evidence.accountRef!=='string'||!evidence.accountRef.trim()||
      evidence.toolIsolation!==true||evidence.integrationApproved!==true||
      !evidence.version||evidence.officialRuntime!==true||evidence.supportedVersion!==true||
      !Number.isFinite(evidence.expiresAt)||evidence.expiresAt<=Date.now()||
      !modelCatalog(evidence).length)
    return no('LOCAL_AI_UNVERIFIED','当前版本无法确认订阅、模型、权限与额外计费，已阻止发送');
  if(/^(?:default|auto)$/i.test(profile.model)||!modelCatalog(evidence).some(m=>m.id===profile.model))return no('LOCAL_AI_MODEL','请选择已核实的订阅模型');
  return {subscriptionEligible:true,code:null,message:profile.kind==='antigravity'&&evidence.groupInteraction===true?
    '支持角色私聊和群聊。群聊中只在你发言或点推进后优先回复一次。':'已通过订阅和隔离检查，仅支持角色私聊'};
}
