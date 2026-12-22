import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,appendFile,mkdir,readFile,copyFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {defaultTokenSources,TokenSources,validateSource} from '../src/token-sources.mjs';
import {providerFor} from '../src/token-types.mjs';
import {normalizeTokens,parseTokenRecord,fileRecords} from '../src/token-adapters.mjs';
import {GenericTokenLedger,TokenMonitor,mergeSnapshots} from '../src/token-monitor.mjs';
import {UsageLedger} from '../src/ledger.mjs';
import {amount} from '../src/analytics-ui.mjs';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import * as settings from '../src/token-settings.mjs';
test('Antigravity auto-discovery includes desktop, IDE and CLI independently of Gemini CLI',async()=>{
 const home=join(tmpdir(),'Antigravity fixture');
 const registry=await new TokenSources({home,dataRoot:join(home,'data'),env:{GEMINI_CLI_HOME:join(home,'other')}}).init();
 const view=await registry.view(),sources=view.sources.filter(s=>s.tool==='antigravity');
 assert.deepEqual(sources.map(s=>s.path),['antigravity','antigravity-ide','antigravity-cli'].map(dir=>join(home,'.gemini',dir,'conversations')));
 assert.equal(view.tools.antigravity,'Antigravity');
 assert.ok(sources.every(s=>s.enabled&&s.automatic&&s.format==='sqlite'&&s.mode==='request'&&s.cacheIncluded===false&&s.reasoningIncluded===true));
 assert.equal(new Set(sources.map(s=>s.name)).size,3);
 assert.throws(()=>validateSource({...sources[0],format:'jsonl'}),/SQLite/);
});
// Synthetic Antigravity protobuf fields, deliberately including non-metering payloads.
function varint(n){
 const bytes=[];
 while(n>=128){bytes.push(128+n%128);n=Math.floor(n/128);}
 return Buffer.from([...bytes,n]);
}
const uint=(tag,n)=>Buffer.concat([varint(tag*8),varint(n)]);
function nested(tag,...parts){
 const bytes=Buffer.concat(parts.map(p=>Buffer.from(p)));
 return Buffer.concat([varint(tag*8+2),varint(bytes.length),bytes]);
}
const agFile='00000000-0000-4000-8000-000000000001.db';
function agInsert(db,idx,{response='private-response-'+idx,step=idx,ts=1791676799,output=7,input=10,model='gemini-fixture'}={}){
 const stats=nested(4,uint(2,input),output==null?[]:uint(3,output),uint(5,80),nested(8,'private-header'),uint(9,4),nested(11,response));
 const data=Buffer.concat([nested(1,nested(1,'private-instruction'),nested(2,'private-body'),stats,nested(21,model)),nested(2,varint(step)),nested(4,'private-execution')]);
 db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(idx,data);
 if(ts)db.prepare('INSERT OR IGNORE INTO steps VALUES (?,?,?)').run(step,nested(1,uint(1,ts),uint(2,234000000)),'private-step');
}
async function agFixture(t){
 const home=await mkdtemp(join(tmpdir(),'反重力 # % ')),dataRoot=join(home,'data'),dir=join(home,'.gemini','antigravity','conversations'),file=join(dir,agFile);
 await mkdir(dir,{recursive:true});
 function write(fn){const db=new DatabaseSync(file);try{fn(db);}finally{db.close();}}
 write(db=>db.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,metadata BLOB,step_payload TEXT);'));
 const monitors=[];
 t.after(async()=>{for(const monitor of monitors)await monitor.close();await rm(home,{recursive:true,force:true});});
 let latest;
 async function start(){
  const monitor=new TokenMonitor({home,dataRoot,env:{},onUpdate:snapshot=>{latest=snapshot;}});
  monitors.push(monitor);
  return monitor.start();
 }
 return {home,dir,file,write,start,snapshot:()=>latest};
}
const agQuery=m=>m.action('statistics',{tool:'antigravity',preset:'all',timeZone:'UTC'});
test('Antigravity renamed copies share response identity but local fallback IDs stay session scoped',async t=>{
 const f=await agFixture(t);
 f.write(db=>{agInsert(db,0);agInsert(db,1,{response:''});});
 const cli=join(f.home,'.gemini','antigravity-cli','conversations');
 await mkdir(cli,{recursive:true});
 await copyFile(f.file,join(cli,agFile.replace('1.db','2.db')));
 const monitor=await f.start();
 assert.equal((await agQuery(monitor)).totals.requests,3);
 assert.equal(f.snapshot().totals.antigravity.total,291);
 await monitor.close();
 const restarted=await f.start();
 assert.equal((await agQuery(restarted)).totals.total,291);
});
test('Antigravity counts each response once, skips private material and preserves absent fields and true zero',async t=>{
 const f=await agFixture(t);
 f.write(db=>{
  agInsert(db,0);
  agInsert(db,1,{step:0});
  agInsert(db,2,{ts:1791676800,input:0,output:null,model:''});
 });
 const ide=join(f.home,'.gemini','antigravity-ide','conversations');
 await mkdir(ide,{recursive:true});await copyFile(f.file,join(ide,agFile));
 const before=await readFile(f.file);
 const monitor=await f.start();
 const {totals}=await agQuery(monitor);
 assert.equal(totals.requests,3);
 assert.deepEqual([totals.input,totals.output,totals.cacheRead,totals.reasoning,totals.total],[20,14,240,12,194]);
 assert.equal(amount(totals,'cacheWrite'),'未提供');
 assert.match(amount(totals,'output'),/部分/);
 assert.equal(f.snapshot().totals.antigravity.total,194);
 const src=(await monitor.action('get')).sources.find(s=>s.path===f.dir);
 assert.equal(src.missing,1);
 const preview=await monitor.action('preview',src);
 assert.deepEqual(preview.rows.map(r=>r.usage.total),[97,97,null]);
 const html=renderToStaticMarkup(createElement(settings.AntigravityPreview,{preview}));
 assert.match(html,/缓存读取.*缓存写入.*思考/);
 assert.match(html,/gemini-fixture/);
 assert.match(html,/>80<.*>未提供<.*>4</);
 assert.match(html,/>0<.*>未提供</);
 assert.doesNotMatch(html,/private-|未记录项目/);
 assert.equal(preview.rows[2].usage.input,0);
 assert.equal(preview.rows[2].timestamp,'2026-10-11T00:00:00.234Z');
 assert.equal(preview.rows[0].timestamp,'2026-10-10T23:59:59.234Z');
 assert.ok(preview.rows.every(r=>/^[0-9a-f]{64}$/.test(r.requestId)&&/^[0-9a-f]{64}$/.test(r.sessionId)));
 assert.equal(preview.rows[0].serviceProvider,'unknown');
 assert.equal(preview.rows[0].model,'gemini-fixture');
 assert.doesNotMatch(JSON.stringify([preview,f.snapshot()]),/private-|step_payload/);
 assert.deepEqual(await readdir(f.dir),[agFile]);
 assert.deepEqual(await readdir(ide),[agFile]);
 assert.deepEqual(await readFile(f.file),before);
});
test('Antigravity skips non-empty WAL/journal before opening and resumes after checkpoint, refresh and restart',async t=>{
 const f=await agFixture(t);
 f.write(db=>agInsert(db,0));
 const side=f.file+'-wal';
 await writeFile(side,'pending');
 const monitor=await f.start(),source=async()=>(await monitor.action('get')).sources.find(s=>s.path===f.dir);
 assert.equal((await agQuery(monitor)).totals.requests,0);
 assert.match((await source()).status,/正在写入/);
 const preview=await monitor.action('preview',await source());
 assert.equal(preview.rows.length,0);
 assert.equal(preview.deferred,1);
 assert.match(renderToStaticMarkup(createElement(settings.AntigravityPreview,{preview})),/正在写入/);
 assert.deepEqual(await readdir(f.dir),[agFile,agFile+'-wal']);
 assert.equal(await readFile(side,'utf8'),'pending');
 await writeFile(f.file+'-journal','pending');
 await rm(side);
 await monitor.scan(true);
 assert.equal((await agQuery(monitor)).totals.requests,0);
 await rm(f.file+'-journal');
 await monitor.scan(true);
 assert.equal((await agQuery(monitor)).totals.total,97);
 assert.equal((await source()).status,'正常读取');
 await monitor.close();
 f.write(db=>{agInsert(db,1,{response:'private-response-0'});agInsert(db,2,{response:'',ts:1791676800});});
 const restarted=await f.start();
 assert.equal((await agQuery(restarted)).totals.requests,2);
 await restarted.scan(true);
 assert.equal((await agQuery(restarted)).totals.total,194);
 await restarted.close();
 const same=await f.start();
 assert.equal((await agQuery(same)).totals.total,194);
 assert.deepEqual(await readdir(f.dir),[agFile]);
});
test('Antigravity isolates malformed records, skips unrelated files and never substitutes mtime or interprets views',async t=>{
 const f=await agFixture(t);
 f.write(db=>{
  agInsert(db,0,{ts:null});
  db.exec("INSERT INTO gen_metadata VALUES(1,X'0aff'),(2,zeroblob(4194305))");
  agInsert(db,3);
 });
 await writeFile(join(f.dir,'unrelated.db'),'invalid');
 const child=join(f.dir,'nested');
 await mkdir(child);await copyFile(f.file,join(child,agFile));
 const monitor=await f.start();
 const source=(await monitor.action('get')).sources.find(s=>s.path===f.dir);
 const preview=await monitor.action('preview',source);
 assert.equal(preview.files,1);
 assert.equal(preview.invalid,2);
 assert.equal(preview.rows[0].timestamp,null);
 assert.equal(source.missing,3);
 assert.equal((await agQuery(monitor)).totals.requests,1);
 await monitor.close();
 f.write(db=>db.exec('DROP TABLE gen_metadata; CREATE VIEW gen_metadata AS SELECT idx,step_payload AS data FROM steps;'));
 const unsupported=await f.start();
 assert.equal((await unsupported.action('get')).sources.find(s=>s.path===f.dir).status,'反重力用量记录格式不兼容');
 assert.deepEqual((await readdir(f.dir)).sort(),[agFile,'nested','unrelated.db']);
});
const time='2026-10-11T10:00:00Z',source=(tool='custom')=>({id:'test',tool,path:join(tmpdir(),'test.jsonl'),mode:'request',mapping:{id:'id',sessionId:'session',timestamp:'ts',model:'model',input:'usage.in',output:'usage.out',total:'usage.total'}});
test('Provider detection separates tool from model and preserves unknown labels',()=>{for(const [model,vendor] of [['glm-5','zhipu'],['gemini-new','google'],['kimi-new','moonshot'],['doubao-seed','volcengine'],['grok-next','xai']])assert.equal(providerFor(model),vendor);assert.equal(providerFor('future','private'), 'private');});
test('Discovery uses current user, explicit environment overrides and no developer paths',()=>{const home=join(tmpdir(),'中文 用户'),codex=join(home,'custom-codex'),sources=defaultTokenSources({home,env:{CODEX_HOME:codex,APPDATA:join(home,'apps')},dataRoot:join(home,'whale')});assert.ok(sources.some(s=>s.tool==='codex'&&s.path===join(codex,'sessions')));assert.ok(sources.some(s=>s.tool==='roo'));assert.ok(sources.every(s=>s.path.startsWith(home)));});
test('Usage preserves null and true zero; provider accounting includes caches only once',()=>{assert.equal(normalizeTokens({}).total,null);assert.equal(normalizeTokens({input:0,output:0}).total,0);assert.equal(normalizeTokens({input_tokens:10,output_tokens:3,cache_read_input_tokens:8},{cacheIncluded:false}).total,21);assert.equal(normalizeTokens({input:10,output:3,cacheRead:8}).total,13);assert.equal(normalizeTokens({input:10,output:3,thoughts:5},{reasoningIncluded:false}).total,18);assert.equal(normalizeTokens({input:-1,output:1}).total,null);});
test('Gemini JSONL metadata, real message identity and absent usage',()=>{const s=source('gemini'),meta={};assert.deepEqual(parseTokenRecord(s,{sessionId:'g',directories:['/work']},meta,'session-x.jsonl',0),[]);const e=parseTokenRecord(s,{id:'a',type:'gemini',timestamp:time,model:'gemini-new',tokens:{input:10,output:3,cached:8,thoughts:5,total:18}},meta,'session-x.jsonl',1)[0];assert.equal(e.sessionId,'g');assert.equal(e.serviceProvider,'unknown');assert.equal(e.modelVendor,'google');assert.equal(e.usage.total,18);assert.equal(parseTokenRecord(s,{id:'b',type:'gemini',timestamp:time},meta,'session-x.jsonl',2)[0].usage.total,null);});
test('Kimi legacy and current wire count only authoritative usage and separate subagent',()=>{const s=source('kimi'),meta={sessionId:'k'};const e=parseTokenRecord(s,{timestamp:Date.parse(time)/1000,message:{type:'StatusUpdate',payload:{message_id:'m',token_usage:{input_other:10,output:3,input_cache_read:8,input_cache_creation:1}}}},meta,'wire.jsonl',0)[0];assert.equal(e.usage.total,22);assert.equal(e.timestamp,time.replace('Z','.000Z'));assert.equal(parseTokenRecord(s,{type:'context.append_loop_event',event:{type:'step.end',uuid:'step',usage:{inputOther:10,output:3}},time:Date.parse(time)},meta,'wire.jsonl',1).length,0);const modern=parseTokenRecord(s,{type:'usage.record',model:'kimi-k3',usage:{inputOther:10,output:3,inputCacheRead:8,inputCacheCreation:1},time:Date.parse(time)},meta,'wire.jsonl',2)[0];assert.equal(modern.requestId,'step');assert.equal(modern.usage.total,22);});
test('Cline SDK metrics include cache in input; old unknown cache semantics are partial',()=>{const s=source('cline');assert.equal(parseTokenRecord(s,{id:'a',ts:Date.parse(time),modelInfo:{provider:'anthropic',id:'claude'},metrics:{inputTokens:20,outputTokens:3,cacheReadTokens:8,cacheWriteTokens:1}}, {},'x.messages.json',0)[0].usage.total,23);const old=parseTokenRecord(s,{ts:Date.parse(time),say:'api_req_started',text:JSON.stringify({tokensIn:20,tokensOut:3,cacheReads:8})},{},'ui_messages.json',0)[0];assert.equal(old.usage.total,null);});
test('Bounded JSON arrays, wrapped messages and JSONL incomplete tails',async()=>{const dir=await mkdtemp(join(tmpdir(),'whale-token-formats-')),json=join(dir,'x.json'),jsonl=join(dir,'x.jsonl');await writeFile(json,JSON.stringify({sessionId:'x',messages:[{id:'a',text:'中文 ] { " x'},{id:'b'}]}));const rows=[];for await(const r of fileRecords(json,{format:'json'}))rows.push(r);assert.equal(rows[0].metadata.sessionId,'x');assert.equal(rows.filter(r=>r.row).length,2);await writeFile(jsonl,'{"id":1}\n{"id":');let result=[];for await(const r of fileRecords(jsonl,{format:'jsonl'}))result.push(r);assert.equal(result.filter(r=>r.row).length,1);assert.equal(result.at(-1).offset,9);await appendFile(jsonl,'2}\n');result=[];for await(const r of fileRecords(jsonl,{format:'jsonl'},9))result.push(r);assert.equal(result[0].row.id,2);});
test('CSV quoted commas and multiline fields; SQLite is read-only and schemas listed',async()=>{const dir=await mkdtemp(join(tmpdir(),'whale-token-db-')),csv=join(dir,'x.csv'),sql=join(dir,'x.db');await writeFile(csv,'id,model,total\n1,"a,b",12\n2,"a\nb",9\n');const rows=[];for await(const r of fileRecords(csv,{format:'csv'}))rows.push(r.row);assert.equal(rows[0].model,'a,b');assert.equal(rows[1].model,'a\nb');const db=new DatabaseSync(sql);db.exec('CREATE TABLE usage(id TEXT, total INTEGER);INSERT INTO usage VALUES ("a",12)'.replace('"a"',"'a'"));db.close();const bytes=await readFile(sql),records=[];for await(const r of fileRecords(sql,{format:'sqlite',table:'usage'}))records.push(r);assert.equal(records[1].row.total,12);assert.deepEqual(await readFile(sql),bytes);assert.equal(records[0].schema[0].columns[0],'id');});
test('Request corrections, copied sources, same-valued independent requests and missing totals',()=>{const ledger=new GenericTokenLedger(),base={tool:'gemini',sourceId:'a',sessionId:'s',requestId:'r',timestamp:time,model:'gemini',purpose:'work',usage:normalizeTokens({input:10,output:2}),status:'unknown'};ledger.ingest(base);ledger.ingest({...base,sourceId:'b'});assert.equal(ledger.snapshot([]).totals.gemini.total,12);ledger.ingest({...base,usage:normalizeTokens({input:10,output:5})});ledger.ingest({...base,requestId:'second'});ledger.ingest({...base,requestId:'missing',usage:normalizeTokens({})});const s=ledger.snapshot([]);assert.equal(s.totals.gemini.total,27);assert.equal(s.missingRequests,1);assert.equal(s.totals.gemini.requests,3);});
test('Cumulative high water never counts rollback as reset; overlap group secondary excluded',()=>{const l=new GenericTokenLedger();for(const [i,n] of [10,20,3,22].entries())l.ingest({sourceId:'a',tool:'custom',sessionId:'s',requestId:String(i),timestamp:new Date(Date.parse(time)+i*1000).toISOString(),mode:'cumulative',purpose:'work',usage:normalizeTokens({input:n,output:0}),status:'unknown'});assert.equal(l.snapshot([]).totals.custom.total,22);assert.equal(l.snapshot([{id:'a',overlapGroup:'x',primary:false}]).totals.custom,undefined);});
test('Source validation, templates, enable/remove persist and old history remains independent',async()=>{const dir=await mkdtemp(join(tmpdir(),'whale-sources-')),s=await new TokenSources({dataRoot:dir,home:dir,env:{},roots:[]}).init();assert.throws(()=>validateSource({...source(),mode:'cumulative',mapping:{total:'usage.total'}}),/会话/);assert.throws(()=>validateSource({...source(),table:'x;delete'}),/表名称/);const view=await s.action('save',source());assert.equal(view.sources.length,1);assert.equal((await s.action('export')).sources[0].path,'');await assert.rejects(s.action('save',{...source(),id:'other'}),/已有/);await s.action('remove',{id:'test'});assert.equal((await s.view()).sources.length,0);});
test('Unified snapshot leaves existing totals byte equivalent and excludes app from work',()=>{const legacy=new UsageLedger().snapshot(),g=new GenericTokenLedger();g.ingest({tool:'companion',sourceId:'x',sessionId:'a',requestId:'a',timestamp:time,purpose:'emotion',usage:normalizeTokens({input:10,output:2}),status:'unknown'});const result=mergeSnapshots(legacy,g.snapshot([]),[]);assert.deepEqual(result.totals.codex,legacy.totals.codex);assert.deepEqual(result.totals.claude,legacy.totals.claude);assert.equal(result.workTotal,0);assert.equal(result.totals.companion.total,12);});
test('Monitor append, rewrite, checkpoint restart, disabled source and historical work exclusion',async()=>{const dir=await mkdtemp(join(tmpdir(),'whale-multi-')),file=join(dir,'events.jsonl'),dataRoot=join(dir,'data');await mkdir(dataRoot);const row={id:'a',session:'s',ts:time,model:'glm-new',usage:{in:10,out:2}};await writeFile(file,JSON.stringify(row)+'\n');let current;const m=new TokenMonitor({home:dir,env:{},roots:[],dataRoot,onUpdate:v=>current=v});await m.sources.init();await m.sources.action('save',{...source(),path:file});await m.start();assert.equal(current.totals.custom.total,12);assert.equal(current.workSinceStart,0);await appendFile(file,JSON.stringify({...row,id:'b'})+'\n');await m.scan(true);assert.equal(current.totals.custom.total,24);await writeFile(file,JSON.stringify({...row,id:'c',usage:{in:3,out:1}})+'\n');await m.scan(true);assert.equal(current.totals.custom.total,28);await m.close();const again=new TokenMonitor({home:dir,env:{},roots:[],dataRoot,onUpdate:v=>current=v});await again.start();assert.equal(current.totals.custom.total,28);await again.action('toggle',{id:'test',enabled:false});await appendFile(file,JSON.stringify({...row,id:'d'})+'\n');await again.scan(true);assert.equal(current.totals.custom.total,28);await again.close();});
