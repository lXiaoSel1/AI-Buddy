import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {build} from 'esbuild';
import {tmpDir} from './support/audit-harness.mjs';

// Real React form, synthetic token IPC. No installed app, account, network or user data.
async function exercise(React,createRoot,PriceEditor){
 const check=(ok,label)=>{if(!ok)throw Error(label);};
 const wait=async isReady=>{
  for(let i=0;i<100;i++){if(isReady())return;await new Promise(resolve=>setTimeout(resolve,16));}
  throw Error('Timed out '+isReady+' '+document.body.innerText.slice(0,450));
 };
 const byText=(selector,text,scope=document)=>[...scope.querySelectorAll(selector)].find(n=>n.textContent===text);
 const button=(text,scope)=>byText('button',text,scope);
 const field=label=>byText('label span',label)?.parentElement.querySelector('input,select');
 const change=(input,value)=>{
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);
  input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));
 };
 const root=createRoot(document.querySelector('main'));
 let model=0,overrides=[],rows=[],writes=0;
 window.whale={tokens:{async action(type,options){
  if(type==='prices-catalog')return structuredClone({rows,overrides,total:rows.length,pages:1,page:1});
  if(type==='prices-save'){overrides=structuredClone(options.overrides);writes++;}
  else check(type==='prices-get',type);
  return structuredClone({overrides,updatedAt:'fixture'});
 }}};
 const mount=props=>root.render(React.createElement(PriceEditor,{key:++model,...props}));
 const input='输入 / 百万 Token',output='输出 / 百万 Token',hour='一小时缓存写入 / 百万 Token';
 const other={provider:'xai',model:'example',billingRoute:'proxy',currency:'CNY',input:0,output:5};
 const tier={threshold:200000,input:3,output:6,cacheWrite1h:11};
 const ref={provider:'anthropic',model:'claude-example',billingRoute:'api',currency:'USD',input:2,output:5,cacheRead:0,tiers:[tier]};
 overrides=[other];
 mount({initialRate:ref});
 await wait(()=>field(hour));
 check(field('服务平台 ID').value==='anthropic'&&field('完整模型 ID').value===ref.model,'missing model not prefilled');
 check(field('计费路线').value==='api'&&field('币种').value==='USD','default currency or route');
 check(field(input).value==='2'&&field(output).value==='5'&&field(hour).value==='','unknown hour must stay blank');
 change(field(hour),'7.5');
 button('保存').click();
 await wait(()=>writes===1&&!button('保存'));
 check(JSON.stringify(overrides[0])===JSON.stringify(other),'unrelated entry changed');
 const saved=overrides[1];
 check(saved.cacheWrite1h===7.5&&saved.cacheWrite==null&&saved.cacheRead===0,'blank and free prices conflated');
 check(JSON.stringify(saved.tiers)===JSON.stringify([tier]),'one-hour tier was lost');

 // The latest duplicate wins, even when an older model price is suggested.
 const account={...ref,billingRoute:'account',input:21};
 overrides=[{...ref,input:4},other,{...saved,input:8},account];
 mount({initialRate:ref});
 await wait(()=>field(input)?.value==='8');
 check(field(hour).value==='7.5','manual price was replaced by catalog');
 change(field(output),'9');
 button('保存').click();
 await wait(()=>writes===2&&!button('保存'));
 check(overrides.length===3&&overrides.some(r=>r.input===8&&r.output===9),'old duplicates mask edited price');
 check(overrides.some(r=>JSON.stringify(r)===JSON.stringify(account)),'other route changed');
 const active=[...document.querySelectorAll('tbody tr')].find(r=>r.innerText.includes('8')&&r.innerText.includes('claude-example'));
 button('删除',active).click();
 await wait(()=>button('确认删除'));
 check(writes===2,'deletion needs confirmation');
 button('确认删除').click();
 await wait(()=>writes===3);
 check(JSON.stringify(overrides)===JSON.stringify([other,account]),'deletion leaked across keys');

 mount({initialRate:{provider:'unknown',billingRoute:'unknown',model:'pending'}});
 await wait(()=>field('完整模型 ID')?.value==='pending');
 check(field('服务平台 ID').value==='','unknown provider must not look valid');
 check(field('计费路线').value!=='api'&&button('保存').disabled,'unknown route silently selected API');
 change(field('服务平台 ID'),'unknown');
 change(field('计费路线'),'api');
 change(field(input),'0');
 change(field(output),'1');
 await wait(()=>field(output).value==='1');
 check(button('保存').disabled,'reserved provider allowed');
 change(field('服务平台 ID'),'example');
 await wait(()=>!button('保存').disabled);
 const tiers=document.querySelector('textarea');
 change(tiers,JSON.stringify([{...tier,cacheWrite1h:-1}]));
 await wait(()=>button('保存').disabled);
 change(tiers,JSON.stringify([tier,tier]));
 await wait(()=>button('保存').disabled);
 change(tiers,'[]');
 change(field(input),'');
 await wait(()=>button('保存').disabled);
 button('保存').click();
 check(writes===3,'blank input or invalid tier accepted');
 change(field(input),'0');
 await wait(()=>!button('保存').disabled);
 button('保存').click();
 await wait(()=>writes===4&&!button('保存'));
 check(overrides.at(-1).input===0&&overrides.at(-1).currency==='USD','explicit zero lost');
 button('添加自定义价格').click();
 await wait(()=>field('服务平台 ID'));
 change(field('服务平台 ID'),'example');
 change(field('完整模型 ID'),'pending');
 change(field(input),'5');
 change(field(output),'10');
 await wait(()=>button('编辑价格'));
 check(button('保存').disabled&&writes===4,'duplicate silently overwritten');
 button('编辑价格').click();
 await wait(()=>field(input).value==='0');

 rows=[{model:'model-x',origin:'missing',provider:'',modelVendor:'anthropic',billingRoute:'api'}];
 mount({initialSearch:'model-x'});
 await wait(()=>button('详情'));
 check(document.body.innerText.includes('没有参考价格'),'missing price was presented as available');
 button('去补价格').click();
 await wait(()=>field('完整模型 ID')?.value==='model-x');
 check(field('服务平台 ID').value==='anthropic'&&field('币种').value==='USD','missing provider fallback');
 check(button('保存').disabled,'blank rates accepted');
 change(field(input),'2');
 change(field(output),'7');
 await wait(()=>!button('保存').disabled);
 button('保存').click();
 await wait(()=>writes===5&&!button('保存'));
 check(overrides.at(-1).provider==='anthropic'&&!('origin' in overrides.at(-1)),'catalog details leaked into saved rate');
 rows=[{...ref,origin:'bundled',cacheWrite1h:7.5,cacheWrite:''}];
 mount({initialSearch:ref.model});
 await wait(()=>button('详情'));
 const cells=[...document.querySelectorAll('tbody tr:first-child td')];
 check(cells[4].innerText==='0'&&cells[5].innerText==='—','unknown displayed as zero');
 button('详情').click();
 await wait(()=>button('设置自定义价格'));
 check(document.body.innerText.includes('7.5')&&document.body.innerText.includes('11'),'one-hour base or tier missing');
 rows=[];
 mount({initialSearch:'untagged'});
 await wait(()=>button('去补价格'));
 button('去补价格').click();
 await wait(()=>field('完整模型 ID')?.value==='untagged');
 check(!field('服务平台 ID').value&&button('保存').disabled,'invented provider for unmatched model');

 const unpricedTier={threshold:300000,input:10,output:24,cacheRead:1};
 mount({initialRate:{...ref,cacheWrite1h:4,tiers:[tier,unpricedTier]}});
 await wait(()=>field('完整模型 ID')?.value===ref.model);
 const tierHour=()=>[...document.querySelectorAll('label')].find(el=>el.textContent.includes('300000')&&el.textContent.includes(hour))?.querySelector('input');
 check(tierHour()?.value==='','one-hour prices must be explicit at each context threshold');
 change(tierHour(),'3.75');
 await wait(()=>JSON.parse(document.querySelector('textarea').value)[1].cacheWrite1h===3.75);
 button('保存').click();
 await wait(()=>writes===6&&!button('保存'));
 const priced=overrides.at(-1);
 check(priced.cacheWrite1h===4&&priced.tiers[0].cacheWrite1h===11&&priced.tiers[1].cacheWrite1h===3.75,'tier updated wrong base');
 check(priced.tiers[1].cacheRead===1,'neighboring price dropped');
 mount({initialRate:ref});
 await wait(()=>field(hour)?.value==='4');
 overrides.push({...other,model:'external-change'});
 change(field(hour),'2.5');
 button('保存').click();
 await wait(()=>document.querySelector('[role=alert]'));
 check(writes===6&&overrides.at(-1).model==='external-change','stale dialog erased a concurrent change');

 const legacy={...ref,provider:'unknown',billingRoute:'unknown',input:3};
 overrides=[other,legacy];
 mount({});
 await wait(()=>button('自定义价格 · 2'));
 button('自定义价格 · 2').click();
 await wait(()=>document.querySelector('.price-row'));
 const old=[...document.querySelectorAll('tbody tr')].find(r=>r.innerText.includes(ref.model));
 button('编辑',old).click();
 await wait(()=>field(input)?.value==='3');
 check(!field('服务平台 ID').value&&!field('计费路线').value&&button('保存').disabled,'legacy unknown presented as valid');
 change(field('服务平台 ID'),'anthropic');
 change(field('计费路线'),'api');
 await wait(()=>!button('保存').disabled);
 button('保存').click();
 await wait(()=>writes===7&&!button('保存'));
 check(overrides.length===2&&overrides[1].provider==='anthropic','legacy invalid row survived repair');
 root.unmount();
}

test('price editor and catalog preserve rate identities, unknowns and unedited prices',{timeout:30000},async t=>{
 const dir=tmpDir('price-editor',{t}),require=createRequire(import.meta.url);
 const code="import React from 'react';import {createRoot} from 'react-dom/client';import {PriceEditor} from './src/price-editor.mjs';"+
  'window.result=('+exercise.toString()+')(React,createRoot,PriceEditor).then(()=>({ok:true}),e=>({error:e.stack}))';
 await build({stdin:{contents:code,resolveDir:resolve(import.meta.dirname,'..')},bundle:true,platform:'browser',outfile:join(dir,'renderer.js'),logLevel:'silent'});
 await writeFile(join(dir,'index.html'),'<meta charset="utf-8"><main></main><script src="renderer.js"></script>');
 await writeFile(join(dir,'main.cjs'),`
  const {app,BrowserWindow,session}=require('electron'),fs=require('node:fs'),path=require('node:path');
  app.setPath('userData',path.join(__dirname,'profile'));
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(async()=>{
   session.defaultSession.webRequest.onBeforeRequest((d,done)=>done({cancel:!d.url.startsWith('file:')}));
   const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false,sandbox:true}});
   await win.loadFile(path.join(__dirname,'index.html'));
   const result=await win.webContents.executeJavaScript('window.result');
   fs.writeFileSync(path.join(__dirname,'result.json'),JSON.stringify(result));
   app.quit();
  });
  setTimeout(()=>app.exit(2),20000);
 `);
 const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,PATH:process.env.PATH,USERPROFILE:dir,HOME:dir,APPDATA:dir,LOCALAPPDATA:dir,TEMP:dir,TMP:dir};
 const exit=await new Promise((yes,no)=>{
  const child=spawn(require('electron'),[join(dir,'main.cjs')],{cwd:dir,env,windowsHide:true,stdio:'ignore'});
  child.once('error',no);child.once('exit',yes);
 });
 assert.equal(exit,0);
 const result=JSON.parse(await readFile(join(dir,'result.json'),'utf8'));
 assert.ok(result.ok,result.error);
});
