import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {SqlUsageQuery} from '../src/usage-query-sqlite.mjs';

function request(id,extra={}){
  return {tool:'claude',sourceId:'legacy-claude',requestId:id,sessionId:id,
    timestamp:'2026-10-10T12:00:00Z',workspace:'fixture',model:'claude-fixture',
    cacheIncluded:false,knownFields:['total','input','output','cacheRead','cacheWrite'],
    usage:{input:12,cacheRead:31,cacheWrite:7,output:3,total:53,requests:1},...extra};
}

function history(t,rows){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');
  const repo={db,meta(){},transaction(fn){
    db.exec('BEGIN');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const writer=new SqlUsageQuery(repo);
  writer.replaceGroup('old',rows);
  writer.rewardOutbox.ack(writer.rewardOutbox.pending().map(row=>row.seq));
  // Reproduce the persisted format from before the input split was introduced.
  db.exec("UPDATE usage_contributions SET value=json_remove(value,'$.usage.totalInput','$.usage.uncachedInput')");
  return {db,query:new SqlUsageQuery(repo)};
}

test('old Claude contributions report complete input in statistics without writing or reissuing rewards',t=>{
  const {db,query}=history(t,[request('a')]);
  db.exec('PRAGMA query_only=ON');
  const prices={revision:1,estimate:()=>({amount:1,currency:'USD'}),info:()=>({})};
  const result=query.query({timeZone:'UTC'},prices);
  assert.equal(result.totals.totalInput,50);
  assert.equal(result.totals.input,12);
  assert.equal(result.totals.total,53);
  assert.equal(result.totals.requests,1);
  assert.equal(result.cost.allTokens,53);
  assert.equal(result.cost.allRequests,1);
  assert.equal(result.cost.pricedTokens,53);
  assert.equal(result.cost.pricedRequests,1);
  assert.equal(result.totals.fieldMissing.totalInput,undefined);
  for(const rows of [result.projects,result.periods,result.tools,result.identities])
    assert.equal(rows[0].usage.totalInput,50);
  assert.deepEqual(query.rewardOutbox.pending(),[]);
});

test('session pages, filters and both exports agree for mixed old and new rows',t=>{
  const {db,query}=history(t,[request('earlier'),request('newer',{timestamp:'2026-10-11T12:00:00Z'})]);
  query.applyGroupDelta('new',{upserts:[request('recent',{sessionId:'earlier',model:'latest',workspace:'other'})]});
  db.exec('PRAGMA query_only=ON');
  const options={timeZone:'UTC',pageSize:1};
  const first=query.query(options),second=query.query({...options,page:2});
  assert.equal(first.totalSessions,2);
  assert.equal(first.sessions[0].sessionId,'newer');
  assert.equal(first.sessions[0].usage.totalInput,50);
  assert.equal(second.sessions[0].usage.totalInput,100);
  assert.equal(second.sessions[0].workspace,'fixture');
  assert.equal(second.sessions[0].model,'latest');
  assert.equal(second.sessions[0].usage.fieldMissing.totalInput,undefined);
  const filtered=query.query({...options,sessionId:'earlier'});
  assert.equal(filtered.totals.totalInput,100);
  assert.deepEqual(filtered.sessions[0].usage,filtered.totals);
  const exported=JSON.parse(query.export(options));
  assert.equal(exported.totals.totalInput,150);
  assert.equal(exported.periods[0].usage.totalInput,100);
  assert.match(query.export(options,'csv'),/"2026-10-10","UTC","24","100","6"/);
  assert.equal(query.scanned,5);
});

test('cached totals subtract historical input once on corrections and both deletion paths',t=>{
  const {query}=history(t,[request('a'),request('b'),request('c')]);
  assert.equal(query.query().totals.totalInput,150);
  const corrected=request('a',{usage:{input:10,cacheRead:20,cacheWrite:10,output:13,total:53,requests:1}});
  query.applyGroupDelta('old',{upserts:[corrected],removedKeys:['old:b']});
  assert.equal(query.query().totals.totalInput,90);
  query.replaceGroup('old',[corrected]);
  const {totals,sessions}=query.query();
  assert.equal(totals.totalInput,40);
  assert.equal(totals.total,53);
  assert.equal(totals.fieldMissing.totalInput,undefined);
  assert.deepEqual(totals,sessions[0].usage);
  assert.deepEqual(query.rewardOutbox.pending(),[]);
});

test('unknown or inconsistent partitions stay missing, explicit null and zero stay distinct',t=>{
  const base=request('sample').usage;
  const uncertain=[
    {tool:'codex'}, {cacheIncluded:true}, {cacheIncluded:undefined}, {cacheWriteIncluded:true},
    {inputBasis:'total'}, {knownFields:undefined}, {knownFields:['input','output','cacheRead','total']},
    {usage:{...base,cacheWrite:null}}, {usage:{...base,total:54}}, {rawUsage:{...base,input:13}},
    {usage:{...base,input:-1,cacheWrite:20}}, {usage:{...base,input:12.5,cacheWrite:6.5}},
    {usageQuality:['conflict']}, {rawUsage:{...base,totalInput:51}},
    {rawUsage:{...base,totalInput:null}}, {cacheWriteIncluded:'unknown'},
  ];
  const {db,query}=history(t,[
    ...uncertain.map((extra,i)=>request('uncertain'+i,extra)),
    request('unknown'),request('modern'),request('zero',{usage:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0,requests:1}})
  ]);
  db.exec("UPDATE usage_contributions SET value=json_set(value,'$.usage.totalInput',NULL) WHERE sessionId='unknown'");
  db.exec("UPDATE usage_contributions SET value=json_set(value,'$.usage.totalInput',77) WHERE sessionId='modern'");
  db.exec('PRAGMA query_only=ON');
  const {totals,sessions}=query.query();
  const byId=new Map(sessions.map(r=>[r.sessionId,r.usage]));
  for(let i=0;i<uncertain.length;i++)assert.equal(byId.get('uncertain'+i).fieldMissing.totalInput,1,'case '+i);
  assert.equal(byId.get('unknown').fieldMissing.totalInput,1);
  assert.equal(byId.get('modern').totalInput,77);
  assert.equal(byId.get('zero').totalInput,0);
  assert.equal(byId.get('zero').fieldMissing.totalInput,undefined);
  assert.equal(totals.totalInput,77);
  assert.equal(totals.fieldMissing.totalInput,uncertain.length+1);
});

test('legacy model labels use the current vendor when filtering without rewriting the ledger',t=>{
 const {query,db}=history(t,[request('spark',{tool:'codex',model:'gpt-5.3-codex-spark'})]);
 db.exec("UPDATE usage_contributions SET modelVendor='volcengine', value=json_set(value,'$.modelVendor','volcengine')");
 const reader=new SqlUsageQuery(query.repository);
 db.exec('PRAGMA query_only=ON');
 const out=reader.query({modelVendor:'openai'});
 assert.equal(out.totals.requests,1);
 assert.equal(out.identities[0].modelVendor,'openai');
 assert.deepEqual(out.facets.modelVendor,['openai']);
 assert.equal(out.sessions.length,1);
 assert.equal(reader.query({modelVendor:'volcengine'}).totals.requests,0);
});
