import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {normalizeDashboardPage} from '../src/dashboard-pages.mjs';

test('native/CLI social menu aliases and legacy sessions resolve to the exact sidebar page identity',()=>{
 for(const [input,expected]of [['shop','r95-shop'],['backpack','r95-inventory'],['social','r95-social'],['sessions','overview'],['','overview'],[null,'overview'],[undefined,'overview']])assert.equal(normalizeDashboardPage(input),expected);
 for(const input of ['overview','settings','galgame','agent-tasks','plugins','actions','r95-shop','r95-inventory','r95-social','data-import','__proto__','constructor'])assert.equal(normalizeDashboardPage(input),input);
});

test('initial hash, native panel:page and actual hashchange subscribe to the same normalization without leaking a listener',async()=>{
 const source=await readFile(new URL('../src/dashboard.mjs',import.meta.url),'utf8');assert.match(source,/useState\(normalizeDashboardPage\(location.hash.slice\(1\)\)\)/);
 const start=source.indexOf('const navigate=p=>'),end=source.indexOf('},[]);',start);assert.ok(start>0&&end>start);
 const pages=[],tabs=[],location={hash:'#shop'},listeners=new Map(),noop=()=>{};
 const subscribe=name=>handler=>{assert.ok(!listeners.has(name));listeners.set(name,handler);return ()=>listeners.delete(name);};
 const window={whale:{onPage:subscribe('page'),onSettings:subscribe('settings'),onUpdate:subscribe('update')},
   addEventListener:(name,fn)=>subscribe(name)(fn),removeEventListener:(name,fn)=>{assert.equal(listeners.get(name),fn);listeners.delete(name);}};
 const cleanup=vm.runInNewContext('(()=>{'+source.slice(start,end)+'})()',
   {window,location,normalizeDashboardPage,setPage:p=>pages.push(p),setVoiceTab:p=>tabs.push(p),setData:noop,setSettings:noop});
 listeners.get('page')('backpack');listeners.get('hashchange')();location.hash='#voice';listeners.get('hashchange')();listeners.get('page')('sessions');
 assert.deepEqual(pages,['r95-inventory','r95-shop','voice','overview']);assert.deepEqual(tabs,[null]);
 cleanup();assert.equal(listeners.size,0);
 const native=await readFile(new URL('../src/pet-menu.mjs',import.meta.url),'utf8');assert.match(native,/open\('shop'\)/);assert.match(native,/open\('backpack'\)/);assert.equal(normalizeDashboardPage('shop'),'r95-shop');assert.equal(normalizeDashboardPage('backpack'),'r95-inventory');
});
