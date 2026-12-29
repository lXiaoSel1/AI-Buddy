import React from 'react';
import {t} from './i18n.mjs';
import {TOOL_NAMES,providerLabel} from './token-types.mjs';
import {BILLING_ROUTES,platformLabel} from './service-identity.mjs';
import {dateInZone} from './usage-query.mjs';
import {Icon} from './ui-icons.mjs';

const h=React.createElement;
const number=value=>Number(value).toLocaleString('zh-CN',{maximumFractionDigits:6});
const badge=text=>h('span',{className:'ws-tag'},text);
const note=text=>h('div',{className:'ui-note'},Icon('info',{size:16}),h('div',null,t(text)));
const routeName=id=>t(BILLING_ROUTES[id]||BILLING_ROUTES.unknown);
const routeKnown=row=>row.billingRoute&&row.billingRoute!=='unknown';
const hasPlatform=row=>row.serviceProvider&&row.serviceProvider!=='unknown';

export function IdentityDetails({result,settings,onAttribution}){
 const groups=new Map();
 for(const row of result.identities||[]){
  const key=JSON.stringify([row.tool,row.sourceId,row.modelVendor,row.serviceProvider,row.billingRoute,row.identityAssignment]);
  if(!groups.has(key))groups.set(key,{rows:[],requests:0});
  const group=groups.get(key);
  group.rows.push(row);
  group.requests+=row.usage.requests;
 }
 if(!groups.size)return null;
 return h(React.Fragment,null,h('h3',{className:'ws-sec'},t('服务归属')),
  [...groups].some(([,g])=>!hasPlatform(g.rows[0]))&&h('p',{className:'ws-muted'},
   t('日志未说明服务平台时，仍可按模型参考价估算。仅在需要区分渠道时补充归属。')),
  ...[...groups].map(([key,{rows,requests}])=>{
   const first=rows[0],confirmed=hasPlatform(first),vendor=first.modelVendor!=='unknown'&&first.modelVendor;
   const source=settings?.tokenSources?.sources?.find(s=>s.id===first.sourceId)?.name;
   const labels=[TOOL_NAMES[first.tool]||first.tool,vendor&&providerLabel(vendor)].filter(Boolean);
   return h('details',{key,className:'ws-details ws-plain'},
    h('summary',null,labels.join(' · '),' ',badge(confirmed?platformLabel(first.serviceProvider):t('平台未记录')),
     routeKnown(first)&&badge(routeName(first.billingRoute)),' ',number(requests)+t(' 次请求')),
    source&&h('p',{className:'ws-muted'},t('来源：')+source),
    ...rows.map((row,index)=>h('div',{className:'ws-identity stats-identity',key:index},
     h('div',{className:'ws-identity-head'},h('b',null,row.model||t('模型未提供')),
      h('span',{className:'spacer'}),h('span',{className:'ws-muted ws-tabular'},number(row.usage.requests)+t(' 次请求')),
      !confirmed&&row.model&&row.sourceId&&h('button',{type:'button',className:'ui-btn sm',onClick:()=>onAttribution({
       sourceId:row.sourceId,model:row.model,rawChannel:row.rawChannel||'',from:result.from||'',
       to:result.to||dateInZone(Date.now(),result.timeZone)
      })},t('补充归属'))),
     h('small',null,[confirmed?t('服务平台')+' · '+platformLabel(row.serviceProvider):t('平台未记录'),
      routeKnown(row)?routeName(row.billingRoute):t('计费方式未记录'),
      row.channel&&row.channel!=='unknown'&&row.channel,row.identityAssignment==='user'&&t('用户指定')].filter(Boolean).join(' · ')))));
  }));
}

function priceBasis(row){
 const rate=row.basis==='user'?t('用户自定义')+' · '+routeName(row.priceRoute):t('API 参考价');
 return routeKnown(row)?routeName(row.billingRoute)+' / '+rate:rate;
}

function breakdown(title,rows,partial){
 if(!rows.length)return null;
 return h(React.Fragment,null,h('h3',{className:'ws-sec'},title,' ',badge(rows.length)),
  partial&&h('p',{className:'ws-muted'},t('仅列出已知分项的小计，不计入预估总额和完整覆盖率。缺少用量时无需补价。')),
  h('div',{className:'table-wrap'},h('table',null,
   h('thead',null,h('tr',null,...[t('参考价格 / 模型'),partial?t('已知小计'):t('金额'),partial?t('缺失用量'):t('来源'),t('请求')].map(label=>h('th',{key:label},label)))),
   h('tbody',null,...rows.map((r,index)=>h('tr',{key:index},
    h('td',null,h('b',null,r.model),h('small',null,[platformLabel(r.provider),priceBasis(r)].join(' · '))),
    h('td',{className:'r'},number(r.amount)+' '+r.currency),
    h('td',{title:r.source},partial?r.missing.map(k=>k==='cacheRead'?t('缓存读取'):t('缓存写入')).join(' / '):
     r.source?.startsWith('https://aistudio.google.com/')?'Google':t(r.source)),
    h('td',{className:'r'},number(r.requests))))))));
}

export function CostDetails({cost,onEdit}){
 const {estimates=[],partials=[],unpriced=[],excludedRequests=0}=cost;
 return h(React.Fragment,null,
  note('优先使用匹配的自定义价格。订阅也可按 API 参考价折算，估算金额不代表实际扣款。'),
  breakdown(t('已估算'),estimates,false),
  breakdown(t('部分估算'),partials,true),
  unpriced.length>0&&h(React.Fragment,null,h('h3',{className:'ws-sec'},t('暂未覆盖'),' ',badge(unpriced.length)),
   h('div',{className:'table-wrap'},h('table',null,
    h('thead',null,h('tr',null,...[t('服务平台 / 模型'),t('原因'),t('请求'),''].map(label=>h('th',{key:label},label)))),
    h('tbody',null,...unpriced.map((row,index)=>h('tr',{key:index},
     h('td',null,h('b',null,row.model||t('模型未提供')),h('small',null,platformLabel(row.provider))),
     h('td',null,t(row.reason)),h('td',{className:'r'},number(row.requests)),
     h('td',{className:'r'},row.editRate&&row.model?h('button',{className:'ui-btn ghost sm',onClick:()=>onEdit(row.editRate)},t('去补价格')):t('等待用量记录')))))))),
  !estimates.length&&!partials.length&&!unpriced.length&&h('p',{className:'ws-muted'},t('当前范围还没有能估算的请求。')),
  excludedRequests>0&&h('p',{className:'ws-muted'},t('已排除零用量占位记录')+' · '+number(excludedRequests)));
}
