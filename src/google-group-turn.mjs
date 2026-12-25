import {localFailure,isSubscriptionConnection} from './local-ai-capabilities.mjs';

export const needsHuman=()=>localFailure('LOCAL_AI_HUMAN','Google 订阅角色只能紧接你的发言或本次手动推进。请重新发言或推进。');
export function googleSeats(group,cards,provider){
  const seats=[];
  for(const id of new Set(group.memberIds)){
    if(group.mutedIds?.includes(id))continue;
    const profile=provider.captureConnection?.(cards[id]?.modelBinding);
    if(profile?.kind==='antigravity')seats.push({id,profile});
  }
  return seats;
}
export function expectedGoogle(seats){
  if(seats.length!==1)return null;
  const [{id,profile}]=seats;
  return {characterId:id,connectionId:profile.id,model:profile.model};
}
export function planHumanQueue({group,cards,provider,queue,body,forceCharacterId,replayed=false,googleExpected}){
  const seats=googleSeats(group,cards,provider);
  const current=expectedGoogle(seats);
  if(googleExpected!==undefined&&(!!current!==!!googleExpected||current&&(
     current.characterId!==googleExpected.characterId||current.connectionId!==googleExpected.connectionId||current.model!==googleExpected.model)))throw needsHuman();
  const ordinary=queue.filter(id=>!isSubscriptionConnection(provider.captureConnection?.(cards[id]?.modelBinding)));
  if(!seats.length)return {queue:ordinary};
  if(seats.length!==1)throw localFailure('LOCAL_AI_MULTIPLE','群内只能有一位未静音的 Google 订阅角色，请调整角色连接或静音其他订阅角色');
  const [{id,profile}]=seats;
  if(replayed||!body?.trim()&&forceCharacterId!==id)throw needsHuman();
  const status=provider.localAI?.status(profile);
  if(status?.groupInteraction!==true)throw localFailure('LOCAL_AI_SCOPE',status?.message||'请先在 AI 连接核实 Google 订阅');
  return {queue:[id,...ordinary],seat:{id,profile,reason:body?.trim()?'send':'advance'}};
}

// The renderer never receives a ticket. The grant lives only until the first attempt.
// A transport cannot make one out of saved fields, a prompt, a copied request or group history.
const pending=new WeakMap();
const keys=['connectionId','conversationId','characterId','personaId','lifeId','operationId'];
export function bindGoogleTurn({profile,scope,requestId,reason,current}){
  if(profile?.kind!=='antigravity'||profile.id!==scope?.connectionId||!requestId||
     !['send','advance'].includes(reason)||!current())throw needsHuman();
  const ticket=Object.freeze({});
  pending.set(ticket,{scope:{...scope},requestId,model:profile.model,reason,current,until:Date.now()+110000});
  return ticket;
}
export function takeGoogleTurn(ticket,{profile,scope,requestId}){
  const state=pending.get(ticket);
  pending.delete(ticket);
  if(!state||profile?.kind!=='antigravity'||profile.model!==state.model||profile.id!==state.scope.connectionId||
    requestId!==state.requestId||keys.some(k=>state.scope[k]!==scope?.[k]))throw needsHuman();
  const assertCurrent=()=>{if(Date.now()>=state.until||!state.current())throw needsHuman();};
  assertCurrent();
  return {reason:state.reason,assertCurrent};
}
