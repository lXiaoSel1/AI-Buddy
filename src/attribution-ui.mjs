import {t} from './i18n.mjs';
import React,{useEffect,useState} from 'react';
import {PLATFORM_NAMES,platformLabel,BILLING_ROUTES} from './service-identity.mjs';
import {StatisticsModal} from './statistics-modal.mjs';
import {Icon} from './ui-icons.mjs';
const h=React.createElement;
export function AttributionSettings({sources=[],sourceId,model,from,to,rawChannel,timeZone}){
 const fresh=()=>({sourceId:sourceId||'',platform:'',model:model||'',from:from||'',to:to||'',rawChannel:rawChannel||'',billingRoute:'unknown',timeZone});
 const [view,setView]=useState({rules:[]}),[draft,setDraft]=useState(()=>sourceId?fresh():null),[preview,setPreview]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const legacy=draft?.id&&view.rules.some(r=>r.id===draft.id&&!r.model);
 const ready=draft?.sourceId&&draft.platform.trim()&&(legacy||draft.model?.trim());
 useEffect(()=>{let live=true;window.whale.tokens.action('attribution-get').then(r=>{if(live)setView(r);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[]);
 const edit=r=>{setDraft(r?{...r}:fresh());setPreview(null);setError('');};
 const set=(k,v)=>{setDraft(s=>({...s,[k]:v}));setPreview(null);setError('');};
 async function run(action,args){
  setBusy(true);setError('');setPreview(null);
  try{
   const result=await window.whale.tokens.action(action,args);
   if(action==='attribution-preview')setPreview(result);
   else{setView(result);setDraft(null);}
  }catch(e){setError(e.message);}finally{setBusy(false);}
 }
 const field=(label,control,key)=>h('label',{className:'ws-fld',key},h('span',null,label),control);
 return h('section',{'data-attribution':true,className:'ws-stack'},h('div',{className:'ui-note'},Icon('info',{size:16}),h('div',{className:'spacer'},t("只补充未确认平台。原日志和 Token 数量保持不变，删除规则即可恢复。")),view.rules.length>0&&h('button',{className:'ui-btn sm primary',onClick:()=>edit()},Icon('plus'),t("添加归属规则"))),!draft&&error&&h('p',{role:'alert',className:'ws-errtxt'},error),
  !view.rules.length&&h('div',{className:'ws-card ws-empty'},Icon('search',{size:40}),h('b',null,t("还没有归属规则")),h('p',null,t("在用量详情里遇到「未知平台」时，可以在这里说明它实际走的是哪个服务平台。")),h('button',{className:'ui-btn primary',onClick:()=>edit()},Icon('plus'),t("添加归属规则"))),
  ...view.rules.map(r=>h('section',{className:'ws-card ws-src connection-card',key:r.id},h('div',{className:'ws-src-head'},h('span',{className:'ws-tool-ico'},Icon('link')),h('div',null,h('b',null,platformLabel(r.platform)),h('small',null,(sources.find(s=>s.id===r.sourceId)?.name||r.sourceId)+' · '+(r.model||t('全部模型'))+' · '+(r.from||t("最早"))+' — '+(r.to||t("至今")))),h('span',{className:'ws-tag'},t(BILLING_ROUTES[r.billingRoute])+t(" · 用户指定"))),h('div',{className:'ws-src-foot'},h('small',{className:'ws-muted'},r.timeZone),h('span',{className:'spacer'}),h('button',{className:'ui-btn sm',disabled:busy,onClick:()=>edit(r)},t("编辑")),h('button',{className:'ui-btn sm danger',disabled:busy,onClick:()=>run('attribution-remove',{id:r.id})},t("删除"))))),
  draft&&h(StatisticsModal,{title:draft.id?t("编辑归属规则"):t("添加归属规则"),onClose:()=>{if(!busy)setDraft(null); },footer:h(React.Fragment,null,h('button',{className:'ui-btn',disabled:busy||!ready,onClick:()=>run('attribution-preview',draft)},Icon('search'),t("预览影响")),h('span',{className:'spacer'}),h('button',{className:'ui-btn',disabled:busy,onClick:()=>setDraft(null)},t("取消")),h('button',{className:'ui-btn primary',disabled:busy||!ready||!preview,onClick:()=>run('attribution-save',preview.rule)},t("保存")))},
   h('div',{className:'ws-fgrid'},
    field(t('来源'),h('select',{value:draft.sourceId,disabled:busy,onChange:e=>set('sourceId',e.target.value)},
     h('option',{value:'',disabled:true},t('请选择来源')),
     draft.sourceId&&!sources.some(s=>s.id===draft.sourceId)&&h('option',{value:draft.sourceId},draft.sourceId),
     ...sources.map(s=>h('option',{key:s.id,value:s.id},s.name)))),
    field(t('完整模型 ID'),h('input',{value:draft.model??'',disabled:busy,placeholder:legacy?t('全部模型'):t('完整模型 ID'),onChange:e=>set('model',e.target.value)})),
    field(t('服务平台'),h(React.Fragment,null,
      h('input',{list:'attribution-platforms',value:draft.platform,disabled:busy,onChange:e=>set('platform',e.target.value),placeholder:t('平台 ID 或自定义名称')}),
      h('datalist',{id:'attribution-platforms'},...Object.entries(PLATFORM_NAMES).map(([id,name])=>h('option',{key:id,value:id},name))))),
    field(t('计费路线'),h('select',{value:draft.billingRoute,disabled:busy,onChange:e=>set('billingRoute',e.target.value)},
      ...Object.entries(BILLING_ROUTES).map(([id,name])=>h('option',{key:id,value:id},t(name))))),
    ...['from','to'].map(k=>field(k==='from'?t('开始日期（可空）'):t('结束日期（可空）'),
      h('input',{type:'date',value:draft[k],disabled:busy,onChange:e=>set(k,e.target.value)}),k)),
    field(t('原始调用通道（可空）'),h('input',{value:draft.rawChannel,disabled:busy,onChange:e=>set('rawChannel',e.target.value)}))),
   h('p',{className:'ws-muted'},t('日期以 ')+draft.timeZone+t(' 固定保存。')),
   !draft.to&&h('p',{className:'ws-muted'},t('未填结束日期时，后续匹配的记录也会应用这条规则。')),
   legacy&&!draft.model&&h('p',{className:'ws-muted'},t('这条旧规则适用于来源下的全部模型。')),
   preview&&h('div',{className:'ui-note',role:'status'},Icon('info',{size:16}),h('div',null,t("将补充 ")+preview.affected+t(" 次未确认请求；")+preview.confirmed+t(" 次已有明确归属，不会覆盖。"))),error&&h('p',{role:'alert',className:'ws-errtxt'},error)));
}
