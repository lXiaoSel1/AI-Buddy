import {t} from './i18n.mjs';
import {PriceCatalog} from './price-catalog-ui.mjs';
import React,{useEffect,useState} from 'react';
import {BILLING_ROUTES} from './service-identity.mjs';
import {canonicalProvider,overrideKey,validTiers} from './price-key.mjs';
import {Icon} from './ui-icons.mjs';
const h=React.createElement;
const prices=['input','output','cacheRead','cacheWrite','cacheWrite1h'];
const call=(action,args)=>window.whale.tokens.action(action,args);
export const priceStamp=v=>{const d=new Date(v);if(!v||!/T\d/.test(String(v))||isNaN(d))return v||'—';const p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());};

const known=id=>typeof id==='string'&&id.trim()&&id.trim().toLowerCase()!=='unknown';
const validRoute=id=>id!=='unknown'&&Object.hasOwn(BILLING_ROUTES,id);
const validPrice=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;

function draftFor(row,overrides){
 const model=row?.model??'',billingRoute=row?.billingRoute??'api';
 const provider=known(row?.provider)?row.provider:known(row?.modelVendor)?row.modelVendor:'';
 // Retain the original key when repairing an old placeholder provider or route.
 const editing=row&&(overrides.includes(row)||row.origin==='custom');
 const key=overrideKey(editing?row:{provider,model,billingRoute});
 // Catalog indices can become stale. Use the same key and winner as the estimator.
 const saved=overrides.findLast(entry=>overrideKey(entry)===key);
 const from=saved??row??{};
 return {original:saved?key:null,unattributedModel:from.unattributedModel,model:saved?.model??model,provider:known(saved?.provider)?saved.provider:provider,
  currency:from.currency??'USD',billingRoute:validRoute(billingRoute)?billingRoute:'',
  ...Object.fromEntries(prices.map(k=>[k,from[k]??''])),tiersText:JSON.stringify(from.tiers??[])};
}

function readTiers(text){
 let tiers;
 try{tiers=JSON.parse(text.trim()||'[]');}
 catch{return {error:t('阶梯价格 JSON 格式无效')};}
 if(!validTiers(tiers))return {error:t('阶梯价格无效')};
 return {tiers};
}

function priceRow(draft,entries,parsed){
 const {model,provider,currency,billingRoute}=draft;
 if(!known(provider))return {error:t('请填写服务平台 ID')};
 if(!validRoute(billingRoute))return {error:t('请选择计费路线')};
 const row={model:model.trim(),provider:canonicalProvider(provider),currency:currency.trim().toUpperCase(),billingRoute};
 if(draft.unattributedModel){
  if(row.model!==draft.unattributedModel||billingRoute!=='api')return {error:t('未归属模型只能设置一条同名 API 参考价')};
  row.unattributedModel=draft.unattributedModel;
 }
 const key=overrideKey(row);
 if(key!==draft.original&&entries.has(key))return {
  error:t('相同平台、模型和计费路线已有自定义价格，请编辑原记录。'),collision:entries.get(key)};
 for(const k of prices){
  const value=draft[k];
  if(typeof value==='string'&&!value.trim())continue;
  row[k]=typeof value==='string'?Number(value):value;
 }
 if(!row.model||!['USD','CNY','EUR','GBP','JPY'].includes(row.currency)||!validPrice(row.input)||
    !validPrice(row.output)||prices.some(k=>k in row&&!validPrice(row[k])))
  return {error:t('请填写提供方、模型、币种及有效单价')};
 if(parsed.error)return {error:parsed.error};
 return {row:{...row,tiers:parsed.tiers}};
}

function PriceForm({draft,setDraft,busy,save,cancel,edit,entries}){
 const parsed=readTiers(draft.tiersText);
 const {error,row,collision}=priceRow(draft,entries,parsed);
 function editHour(tier,value){
  const tiers=parsed.tiers.map(item=>item===tier?{...item,cacheWrite1h:value===''?undefined:Number(value)}:item);
  setDraft({...draft,tiersText:JSON.stringify(tiers)});
 }
 const change=key=>e=>setDraft({...draft,[key]:e.target.value});
 const labels={provider:t('服务平台 ID'),model:t('完整模型 ID'),currency:t('币种'),
  input:t('输入 / 百万 Token'),output:t('输出 / 百万 Token'),cacheRead:t('缓存读取 / 百万 Token'),
  cacheWrite:t('缓存写入 / 百万 Token'),cacheWrite1h:t('一小时缓存写入 / 百万 Token')};
 return h('div',{className:'ws-card quota-editor ws-price-form'},
  draft.unattributedModel&&h('p',{className:'ws-muted'},t('该参考价也用于同名且厂商和平台均未知的请求，不会修改服务归属。')),
  h('p',{className:'ws-muted'},draft.billingRoute==='api'&&t('API 参考价仅用于估算，不代表实际扣款。')+' ',
   t('输入和输出单价必填。缓存单价未知请留空，免费才填 0。')),
  h('div',{className:'ws-fgrid'},
   h('label',{className:'ws-fld'},h('span',null,t('计费路线')),
    h('select',{disabled:busy,value:draft.billingRoute,onChange:change('billingRoute')},
     !draft.billingRoute&&h('option',{value:'',disabled:true},t('未确认')),
     ...Object.entries(BILLING_ROUTES).filter(([key])=>validRoute(key)).map(([key,label])=>h('option',{key,value:key},t(label))))),
   ...Object.entries(labels).map(([key,label])=>h('label',{key,className:'ws-fld'},h('span',null,label),
    h('input',{...(prices.includes(key)?{type:'number',min:0,step:'any'}:{type:'text'}),disabled:busy,value:draft[key],onChange:change(key)})))),
  parsed.tiers?.length>0&&h('div',{className:'ws-fgrid'},...parsed.tiers.map(tier=>
   h('label',{className:'ws-fld',key:tier.threshold},
    h('span',null,t('上下文 > '),tier.threshold,' · ',labels.cacheWrite1h),
    h('input',{type:'number',min:0,step:'any',disabled:busy,value:tier.cacheWrite1h??'',
     onChange:e=>editHour(tier,e.target.value)})))),
  h('details',{className:'ws-details'},h('summary',null,t('上下文阶梯价格')),
   h('p',{className:'note'},t('阶梯按上下文 Token 数生效。每档填写 threshold、input 和 output，可另填 cacheRead、cacheWrite、cacheWrite1h。')),
   h('textarea',{disabled:busy,value:draft.tiersText,onChange:change('tiersText'),'aria-label':t('上下文阶梯价格')})),
  error&&h('div',{role:'status',className:'ws-row-btns'},h('span',{className:'ws-muted'},error),
   collision&&h('button',{type:'button',className:'ui-btn sm',disabled:busy,onClick:()=>edit(collision)},t('编辑价格'))),
  h('div',{className:'ws-row-btns'},h('span',{className:'spacer'}),
   h('button',{type:'button',className:'ui-btn',disabled:busy,onClick:cancel},t('取消')),
   h('button',{type:'button',className:'ui-btn primary',disabled:busy||!row,onClick:()=>save(row)},t('保存'))));
}

function CustomPrices({entries,edit,remove,busy}){
 const [deleting,confirm]=useState(null);
 return h('div',{className:'table-wrap'},h('table',null,
  h('thead',null,h('tr',null,h('th',null,t('平台 / 模型')),h('th',null,t('币种')),
   h('th',{className:'r'},t('输入')),h('th',{className:'r'},t('输出')),h('th',null))),
  h('tbody',null,...[...entries].map(([key,r])=>h('tr',{className:'price-row',key},
   h('td',null,h('strong',null,r.model),h('small',null,
    known(r.provider)?r.provider:t('服务平台未确认'),' · ',t(BILLING_ROUTES[r.billingRoute||'api']??BILLING_ROUTES.unknown))),
   h('td',{className:'m'},r.currency),h('td',{className:'r'},r.input??'—'),h('td',{className:'r'},r.output??'—'),
   h('td',{className:'r'},
    h('button',{type:'button',className:'ui-btn ghost sm',disabled:busy,
     onClick:()=>deleting===key?confirm(null):edit(r)},deleting===key?t('取消'):t('编辑')),
    h('button',{type:'button',className:'ui-btn ghost sm danger',disabled:busy,onClick:()=>{
     if(deleting===key){confirm(null);remove(key);}else confirm(key);
    }},deleting===key?t('确认删除'):t('删除'))))))));
}

export function PriceEditor({initialSearch='',initialRate,onVersion}){
 const [revision,setRevision]=useState(0),[tab,setTab]=useState(initialRate?'custom':'catalog');
 const [view,setView]=useState(null),[draft,setDraft]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let active=true;
  call('prices-get').then(next=>{
   if(!active)return;
   setView(next);
   if(initialRate)setDraft(draftFor(initialRate,next.overrides??[]));
  }).catch(e=>{if(active)setError(t(e.message));});
  return()=>{active=false;};
 },[]);
 useEffect(()=>{if(view?.updatedAt)onVersion?.(view.updatedAt);},[view?.updatedAt]);
 const overrides=view?.overrides??[],entries=new Map(overrides.map(r=>[overrideKey(r),r]));
 const edit=row=>{setDraft(draftFor(row,overrides));setTab('custom');setError('');};
 async function action(type,args){
  setBusy(true);setError('');
  try{
   if(type==='prices-save'){
    const current=await call('prices-get');
    if(JSON.stringify(current.overrides)!==JSON.stringify(overrides))throw Error(t('自定义价格已变更，请重新打开价格设置。'));
   }
   setView(await call(type,args));setDraft(null);setRevision(n=>n+1);
  }catch(e){setError(t(e.message));}finally{setBusy(false);}
 }
 // Remove only the edited identity, including shadowed copies from legacy saves.
 function replace(key,row){
  const next=overrides.filter(r=>overrideKey(r)!==key);
  if(row)next.push(row);
  void action('prices-save',{overrides:next});
 }
 return h('section',{className:'price-editor'},
  h('div',{className:'ui-seg',role:'tablist','aria-label':t('价格设置')},
   ...[['catalog',t('模型价格目录')],['custom',t('自定义价格')+' · '+entries.size]].map(([id,label])=>
    h('button',{key:id,type:'button',role:'tab','aria-selected':tab===id,disabled:busy,onClick:()=>setTab(id)},label))),
  error&&h('p',{role:'alert',className:'settings-error ws-errtxt'},error),
  !view?!error&&h('p',{className:'ws-muted'},t('读取价格…')):
  tab==='catalog'?h(PriceCatalog,{revision,initialSearch,onCustomize:edit}):
  h('div',{className:'ws-stack'},
   h('div',{className:'ws-row-btns'},h('span',{className:'ws-muted'},t('目录更新于 ')+priceStamp(view.updatedAt)),
    h('span',{className:'spacer'}),
    h('button',{type:'button',className:'ui-btn',disabled:busy||!!draft,onClick:()=>action('prices-refresh')},Icon('refresh'),t('更新价格')),
    h('button',{type:'button',className:'ui-btn primary',disabled:busy||!!draft,onClick:()=>edit(null)},Icon('plus'),t('添加自定义价格'))),
   draft?h(PriceForm,{draft,setDraft,busy,entries,edit,save:row=>replace(draft.original,row),cancel:()=>{setDraft(null);setError('');}}):
   entries.size?h(CustomPrices,{entries,edit,remove:replace,busy}):h('p',{className:'ws-muted'},t('还没有自定义价格。'))));
}
