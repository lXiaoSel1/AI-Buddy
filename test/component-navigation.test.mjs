import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
test('DSH remount, late snapshots, combined setup, back and a single confirmed plan',async t=>{
const host=resolve(import.meta.dirname,'..'),require=createRequire(join(host,'package.json'));
const directory=await mkdtemp(join(tmpdir(),'f3-'));
t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:4}));
const renderer=`import React from 'react';import{createRoot}from'react-dom/client';import{CommunityCenter}from'./src/community-center.mjs';const {ipcRenderer}=window.require('electron');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const state={sources:[],community:{sources:[]},dsh:{installed:[],state:{ready:false}},voicePackages:[],dshComponent:{state:'missing',installation:{state:'installing',phase:'downloading',receivedBytes:40000000,totalBytes:200000000,planId:'p'}}};
let update,plans=0,installs=0,cancels=0,searches=0;
const work={id:'bili',sourceId:'official',title:'Bilibili',packageName:'@ai-buddy/bilibili-companion'};
let current=state,staleOpen;
const api={onUpdate(handler){update=handler;return()=>{update=null}},async action({action,pageSize}){
 if(action==='community-status')return current;
 if(action==='community-open')return new Promise(r=>{staleOpen=()=>r({snapshot:{...state,dshComponent:{state:'missing'}},results:[]})});
 if(action==='community-search'){searches++;return {items:pageSize===50?[work]:[],total:0}}
 if(action==='dsh-component-status')return current.dshComponent;
 if(action==='dsh-component-cancel'){cancels++;return {cancelled:true}}
 if(action==='dsh-plan'){plans++;return {planId:'confirmation',declaredCapabilities:['models.request'],packageRef:{packageName:work.packageName,exactVersion:'2.0.19'}}}
 if(action==='dsh-install'||action==='dsh-component-install')installs++;
 throw Error(action)
}};
const meter=()=>document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow');
const btn=text=>[...document.querySelectorAll('button')].find(b=>b.textContent===text);
const wait=async fn=>{for(let i=0;i<160;i++){if(fn())return;await pause(25)}throw Error('Timeout: '+fn.toString()+' '+document.body.textContent.slice(0,400))};
const send=async patch=>{current={...state,...patch};update(current);await pause(70)};
(async()=>{try{
const rows=[];
for(let i=0;i<2;i++){
 const root=createRoot(document.getElementById('root'));
 const render=intent=>root.render(React.createElement(CommunityCenter,{api,intent}));
 render();await wait(()=>meter()==='40000000'&&btn('取消准备'));
 await send({dshComponent:{...state.dshComponent,installation:{...state.dshComponent.installation,receivedBytes:60000000}}});
 staleOpen();await pause(80);
 rows.push({bytes:meter(),cancel:!!btn('取消准备'),duplicate:!!btn('准备运行组件')});
 if(!i){
  btn('取消准备').click();await wait(()=>cancels===1);
  await send({dshComponent:{state:'missing',installation:{state:'failed',phase:'cancelled'}}});await wait(()=>btn('准备运行组件')&&document.body.textContent.includes('已取消准备运行组件'));
  await send({dshComponent:{state:'missing',installation:{state:'failed',phase:'failed',error:{code:'NETWORK_TIMEOUT'}}}});await wait(()=>document.body.textContent.includes('NETWORK_TIMEOUT'));
  await send({hostDependencies:{state:'preparing',phase:'preparing-ffmpeg',operationId:'abc'},mediaComponents:{ffmpeg:{state:'preparing',receivedBytes:1000000,totalBytes:4000000}}});
  await wait(()=>btn('取消本次安装')&&document.body.textContent.includes('准备视频组件')&&!btn('取消准备'));
  current=state;
 }else{
  render({install:work.packageName,at:1});await wait(()=>document.querySelector('.ext-back')&&meter());
  document.querySelector('.ext-back').click();await wait(()=>!document.querySelector('.ext-back'));
  await send({dshComponent:{state:'ready',installation:{state:'ready',phase:'ready',planId:'p'}}});await wait(()=>document.querySelector('[data-component-result=ready]'));
  if(plans)throw Error('continued abandoned intent');
  await send({});render({install:work.packageName,at:2});await wait(()=>document.querySelector('.ext-back')&&meter());
  if(plans)throw Error('probed busy runtime');
  await send({dshComponent:{state:'ready',installation:{state:'ready',phase:'ready',planId:'p'}}});
  await wait(()=>document.querySelector('input[type=checkbox]'));
  await send({dshComponent:{state:'ready',installation:{state:'ready',phase:'ready',planId:'p'}}});
 }
 root.unmount();await pause(25);
}
ipcRenderer.send('result',{rows,plans,cancels,installs,unsubscribed:update===null});
}catch(e){ipcRenderer.send('result',{error:e.message})}})();
`;
await require('esbuild').build({stdin:{contents:renderer,resolveDir:host,sourcefile:'f3.mjs'},bundle:true,format:'iife',platform:'browser',outfile:join(directory,'renderer.js'),logLevel:'silent'});
await writeFile(join(directory,'index.html'),'<!doctype html><div id="root"></div><script src="renderer.js"></script>');
await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow,ipcMain,session}=require('electron'),fs=require('node:fs'),path=require('node:path');app.setPath('userData',path.join(__dirname,'profile'));app.disableHardwareAcceleration();ipcMain.once('result',(_,v)=>{fs.writeFileSync(path.join(__dirname,'result.json'),JSON.stringify(v));app.quit()});app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest((d,done)=>done({cancel:!d.url.startsWith('file:')&&!d.url.startsWith('data:')}));new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false}}).loadFile(path.join(__dirname,'index.html'))});setTimeout(()=>app.exit(2),30000);`);
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|systemdrive|programfiles|homedrive|homepath)$/i.test(name)));
const code=await new Promise((yes,no)=>{const child=spawn(require('electron'),[join(directory,'main.cjs')],{env,stdio:'ignore',windowsHide:true});child.once('error',no);child.once('exit',yes)});
assert.equal(code,0);const result=JSON.parse(await readFile(join(directory,'result.json'),'utf8'));assert.deepEqual(result,{rows:Array(2).fill({bytes:'60000000',cancel:true,duplicate:false}),plans:1,cancels:1,installs:0,unsubscribed:true});
});
