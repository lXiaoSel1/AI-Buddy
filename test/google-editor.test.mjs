import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {LocalAIEditor} from '../src/local-ai-settings.mjs';
import {setLocale} from '../src/i18n.mjs';

const neon={id:'gemini-4-neon',name:'Gemini Neon',reasoningEfforts:['low','medium','high','xhigh'],defaultReasoningEffort:'high'};
const carbon={id:'gemini-4-carbon',name:'Gemini Carbon',reasoningEfforts:['low','medium','high']};
const fixed={id:'gemini-pro-orchestrator',name:'Orchestrator (Carbon)',reasoningEfforts:[]};
function render(row,reasoningEffort=null,kind='antigravity',status){
 const models=row?[neon,carbon,fixed]:[];
 const local=status??(row?{subscriptionEligible:true,expiresAt:Date.now()+1e5,models,quotaModel:row.id}:null);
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
 assert.doesNotMatch(render(null,null,'claude-code'),/获取模型列表|推理强度/);
});
test('Antigravity shows the detected CLI version and how to check an update without sending',()=>{
 const status={installed:true,version:'2.8.17',desktopInstalled:true,desktopVersion:'9.4.1'};
 const text=local=>render(null,null,'antigravity',local).replace(/<[^>]*>/g,' ');
 const zh=text(status);
 assert.doesNotMatch(zh,/1\.6\.4/);
 assert.match(zh,/CLI 版本\s+2\.8\.17\b/);
 assert.match(zh,/桌面应用\s+9\.4\.1\b/);
 assert.match(text(),/CLI 版本\s+待核实/);
 assert.match(zh,/Antigravity CLI 更新后.*检查连接/);
 assert.match(zh,/检查连接（不发消息）/);
 assert.match(zh,/Google AI Ultra.*关闭 Use AI Credits/);
 assert.match(zh,/群聊只在你发言或点推进后/);
 assert.doesNotMatch(render(null,null,'claude-code'),/Antigravity|Google AI Ultra|Use AI Credits/);
 try{
  setLocale('en');
  const en=text(status);
  assert.doesNotMatch(en,/1\.6\.4|[\u4e00-\u9fff]/);
  assert.match(en,/CLI version\s+2\.8\.17\b/);
  assert.match(en,/updating Antigravity CLI.*Check without sending/);
  assert.match(en,/Google AI Ultra.*turn off Use AI Credits/i);
 }finally{setLocale('zh-CN')}
});
test('blocked Antigravity connections retain the specific check result in both languages',()=>{
 const cases=[
  ['无法确认 Google 官方签名，未启动客户端。请检查 agy.exe 的来源。',/Google’s signature/],
  ['当前 Antigravity CLI 未通过协议或权限检查，请更新官方客户端后重新检查。',/protocol or permissions/],
  ['无法确认 AI Credits 已关闭，已阻止发送。请在官方客户端核对超额使用设置。',/AI Credits are off/],
  ['官方客户端已更新，请重新检查连接。',/has been updated/],
  ['无法核实当前模型的订阅额度，已阻止发送。',/plan allowance/],
  ['无法核实 Google AI Ultra 套餐或模型权限，已阻止发送。',/access to this model/],
  ['官方账号或客户端版本已变化，请重新核实订阅连接',/account or client version/],
  ['客户端提示已开启额外点数，本轮已停止。请在官方账户中核对费用。',/extra credits are enabled/],
  ['客户端无法确认额外点数已关闭，本轮已停止。请在官方账户中核对费用。',/extra credits are off/],
  ['模型已切换，请重新检查该模型的套餐额度',/model has changed/],
 ];
 try{
  for(const [message,english] of cases){
   const view=()=>render(null,null,'antigravity',{installed:true,subscriptionEligible:false,message});
   setLocale('zh-CN');
   assert.ok(view().includes(message),message);
   setLocale('en');
   const en=view();
   assert.match(en,english,message);
   assert.doesNotMatch(en,/[\u4e00-\u9fff]/);
  }
 }finally{setLocale('zh-CN')}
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
