import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {LocalAIEditor} from '../src/local-ai-settings.mjs';
import {setLocale} from '../src/i18n.mjs';

const neon={id:'gemini-4-neon',name:'Gemini Neon',reasoningEfforts:['low','medium','high','xhigh'],defaultReasoningEffort:'high'};
const carbon={id:'gemini-4-carbon',name:'Gemini Carbon',reasoningEfforts:['low','medium','high']};
const fixed={id:'gemini-pro-orchestrator',name:'Orchestrator (Carbon)',reasoningEfforts:[]};
function render(row,reasoningEffort=null,kind='antigravity'){
 const models=row?[neon,carbon,fixed]:[];
 const local=row?{subscriptionEligible:true,expiresAt:Date.now()+1e5,models,quotaModel:row.id}:null;
 return renderToStaticMarkup(React.createElement(LocalAIEditor,{
  draft:{kind,model:row?.id??'default',reasoningEffort,local},api:{},models,
  attr:(field,value)=>({['data-model-'+field]:value})
 }));
}
test('Antigravity presents the model controls before diagnostics, including on a new unchecked connection',()=>{
 const empty=render();
 assert.match(empty,/获取模型列表/);
 assert.ok(empty.indexOf('模型 ID')>=0&&empty.indexOf('模型 ID')<empty.indexOf('登录状态'));
 const neonView=render(neon,'xhigh');
 assert.match(neonView,/Gemini Neon/);
 assert.match(neonView,/value="gemini-4-neon"/);
 assert.match(neonView,/已读取 3 个模型/);
 assert.match(neonView,/aria-checked="true"[^>]*>xhigh/);
 assert.doesNotMatch(render(carbon),/>xhigh</);
 assert.doesNotMatch(render(fixed),/>low</);
 assert.doesNotMatch(neonView,/仅支持 Antigravity CLI 1.6.4、Google AI Ultra 和 Gemini Helium/);
 assert.doesNotMatch(render(null,null,'claude-code'),/获取模型列表|推理强度/);
});
test('the Google editor explains unavailable options without pretending to offer a speed tier',()=>{
 assert.match(render(fixed),/固定推理/);
 assert.match(render(neon),/独立速度/);
 assert.doesNotMatch(render(neon),/serviceTier/);
 try{
  setLocale('en');
  assert.match(render(neon),/Gemini Neon/);
  assert.doesNotMatch(render(neon),/[\u4e00-\u9fff]/);
 }finally{setLocale('zh-CN')}
});
