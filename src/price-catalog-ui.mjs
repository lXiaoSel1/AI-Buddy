import {t,locale} from './i18n.mjs';
import React,{useState,useEffect} from 'react';
import {Icon} from './ui-icons.mjs';
import {BILLING_ROUTES} from './service-identity.mjs';
import {overrideKey} from './price-key.mjs';
const h=React.createElement;
const known=n=>Number.isFinite(n)&&n>=0;
const identified=id=>!!id&&id.trim()&&id.trim().toLowerCase()!=='unknown';

export function PriceCatalog({revision=0,onCustomize,initialSearch=''}){
 const [provider,setProvider]=useState('all'),[scope,setScope]=useState('all'),[search,setSearch]=useState(initialSearch);
 const [page,setPage]=useState(1),[view,setView]=useState(null),[error,setError]=useState('');
 const [loading,setLoading]=useState(true),[open,setOpen]=useState(null);
 useEffect(()=>{
  let alive=true;
  setLoading(true);setOpen(null);setError('');
  const timer=setTimeout(async()=>{
   try{
    const result=await window.whale.tokens.action('prices-catalog',{provider,scope,search:search.trim(),page});
    if(alive)setView(result);
   }catch(e){if(alive){setError(e.message);setView(null);}}
   finally{if(alive)setLoading(false);}
  },180);
  return()=>{alive=false;clearTimeout(timer);};
 },[provider,scope,search,page,revision]);
 const format=new Intl.NumberFormat(locale(),{maximumSignificantDigits:12});
 const amount=n=>known(n)?format.format(n):t('未提供');
 const rate=(r,k)=>h('td',{key:k,className:'r'+(known(r[k])?'':' m')},known(r[k])?amount(r[k]):'—');
 const labels={custom:t('用户自定义'),catalog:t('更新目录'),bundled:t('内置快照'),missing:t('暂不能估算')};
 function rows(r){
  const key=overrideKey(r),expanded=open===key,missing=r.origin==='missing';
  const route=t(BILLING_ROUTES[r.billingRoute]??BILLING_ROUTES.unknown);
  const customize=h('button',{type:'button',className:'ui-btn sm',disabled:loading,onClick:()=>onCustomize(r)},
   missing?t('去补价格'):r.origin==='custom'?t('编辑价格'):t('设置自定义价格'));
  return [
   h('tr',{key},h('td',null,h('strong',null,r.model),
    h('small',null,identified(r.provider)?r.provider:t('服务平台未确认'),' · ',route),
    missing&&h('small',null,t('没有参考价格，请补充单价。'))),
    h('td',{className:'m'},r.currency||'—'),...['input','output','cacheRead','cacheWrite'].map(k=>rate(r,k)),
    h('td',{className:'r'},missing&&customize,
     h('button',{type:'button',className:'ui-btn ghost sm',disabled:loading,'aria-expanded':expanded,
      onClick:()=>setOpen(expanded?null:key)},t('详情')))),
   expanded&&h('tr',{key:key+'/detail',className:'ws-detail-row'},h('td',{colSpan:7},h('div',{className:'ws-detail'},
    h('span',null,labels[r.origin]??t('未提供'),' · ',r.source?t(r.source):'—'),
    h('span',null,t('计费路线：'),route,' · ',t('价格版本：'),r.priceVersion||'—'),
    h('span',null,t('一小时缓存写入：'),amount(r.cacheWrite1h)),
    ...(r.tiers??[]).map((tier,i)=>h('span',{key:i},
     t('上下文 > '),amount(tier.threshold),t(' · 输入 '),amount(tier.input),t(' / 输出 '),amount(tier.output),
     t(' / 缓存读取 '),amount(tier.cacheRead),t(' / 缓存写入 '),amount(tier.cacheWrite),
     ' / ',t('一小时缓存写入：'),amount(tier.cacheWrite1h))),
    !missing&&customize)))
  ];
 }
 return h('section',{className:'price-catalog','aria-busy':loading},
  h('div',{className:'ws-filters price-filters'},
   h('input',{list:'price-platforms','aria-label':t('服务平台'),value:provider==='all'?'':provider,placeholder:t('全部平台'),
    onChange:e=>{setProvider(e.target.value||'all');setPage(1);}}),
   h('datalist',{id:'price-platforms'},...(view?.providers??[]).filter(identified).map(p=>h('option',{key:p,value:p}))),
   h('span',{className:'ws-inp'},Icon('search'),h('input',{'aria-label':t('模型'),value:search,
    placeholder:t('搜索完整模型名称'),onChange:e=>{setSearch(e.target.value);setPage(1);}})),
   h('select',{'aria-label':t('显示范围'),value:scope,onChange:e=>{setScope(e.target.value);setPage(1);}},
    h('option',{value:'all'},t('全部价格')),h('option',{value:'used'},t('本机使用过的模型')),
    h('option',{value:'custom'},t('自定义价格')))),
  error&&h('p',{role:'alert',className:'ws-errtxt'},error),
  h('div',{className:'table-wrap price-table'},h('table',null,
   h('thead',null,h('tr',null,...[t('平台 / 模型'),t('币种'),t('输入'),t('输出'),t('缓存读取'),t('缓存写入'),'']
    .map((label,i)=>h('th',{key:i,className:i>=2?'r':''},label)))),
   h('tbody',null,...(view?.rows??[]).flatMap(rows)))),
  view?.total>0&&h('div',{className:'ws-pager price-pagination'},
   h('span',null,t('共 '),amount(view.total),t(' 条 · '),t('第 '),view.page,' / ',view.pages),
   h('button',{type:'button',className:'ui-btn sm',disabled:view.page<=1||loading,onClick:()=>setPage(view.page-1)},t('上一页')),
   h('button',{type:'button',className:'ui-btn sm',disabled:view.page>=view.pages||loading,onClick:()=>setPage(view.page+1)},t('下一页'))),
  !loading&&view?.total===0&&h('div',{className:'ws-row-btns'},
   h('span',{className:'ws-muted'},t('没有匹配的模型价格')),
   !!search.trim()&&h('button',{type:'button',className:'ui-btn sm',
    onClick:()=>onCustomize({provider:provider==='all'?'':provider,model:search.trim(),billingRoute:'api',currency:'USD'})},t('去补价格'))));
}
