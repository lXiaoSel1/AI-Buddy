import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as prices from '../src/price-reference.mjs';

test('only known Google model names and reasoning labels resolve to an API reference',()=>{
  for(const [model,id] of [
    ['Gemini Neon (XHigh)','gemini-4-neon'],
    ['Gemini Hydrogen (High)','gemini-4-hydrogen'],
    ['Gemini Helium (High)','gemini-helium'],
    ['Hydrogen (Medium)','gemini-4-hydrogen'],
    ['Helium (Low)','gemini-helium'],
    ['gemini-4-neon-xhigh','gemini-4-neon'],
    ['Gemini 4 Neon','gemini-4-neon'],
    ['Gemini Helium (Extra)','gemini-helium'],
  ]){
    assert.equal(prices.canonicalReferenceModel('google',model),id);
    assert.equal(prices.canonicalReferenceModel('openrouter',model),model);
  }
  for(const model of ['Gemini Neon (Turbo)','Gemini Neon (High) preview','Orchestrator (Neon)',
    'gemini-4-neon-experimental','gemini-4-helium','<synthetic>',null]){
    assert.equal(prices.canonicalReferenceModel('google',model),model);
  }
});

test('offline Google prices are per million tokens, standard API only, with no future write surcharge',()=>{
  for(const [model,input,output,read] of [
    ['gemini-4-neon',3,15,0.15],['gemini-4-hydrogen',1.5,7.5,0.075],['gemini-helium',1.5,7.5,0.075]
  ]){
    const rate=prices.offlineReferenceRows['google/'+model];
    assert.deepEqual([rate.provider,rate.model,rate.currency,rate.input,rate.output,rate.cacheRead,rate.cacheWrite],
      ['google',model,'USD',input,output,read,undefined]);
    assert.equal(rate.source,'https://aistudio.google.com/docs/pricing#'+model);
    assert.ok(Number.isFinite(Date.parse(rate.retrievedAt)));
  }
});

const shard='https://models.dev/experimental/v2.0/providers/anthropic.json';
const opus=Object.freeze({provider:'anthropic',model:'claude-opus-5-5',currency:'USD',input:4,output:20,
  cacheRead:0.2,cacheWrite:5,source:'models.dev',tiers:[],retrievedAt:'2026-10-11T19:38:02Z'});

test('offline 1h prices require matching published USD rates and preserve explicit values, origins and dates',()=>{
  const rate=prices.supplementRate(opus);
  assert.equal(rate.cacheWrite1h,8);
  assert.equal(rate.cacheWrite1hSource,shard);
  assert.ok(Number.isFinite(Date.parse(rate.cacheWrite1hRetrievedAt)));
  assert.equal(rate.source,opus.source);
  assert.equal(rate.retrievedAt,opus.retrievedAt);
  assert.equal(prices.supplementRate(rate),rate);
  for(const changed of [{input:1},{output:22},{cacheRead:0},{cacheWrite:2},{currency:'EUR'},{origin:'custom'},
    {source:undefined},{billingRoute:'subscription'},{model:'claude-opus-5-5-alt'},{provider:'openrouter'},
    {cacheWrite1h:0},{cacheWrite1h:21},{tiers:[{threshold:999,input:4,output:20}]}]){
    const row={...opus,...changed};
    assert.equal(prices.supplementRate(row),row);
  }
});

const haiku={...opus,model:'claude-haiku-5-5',input:0.1,output:0.5,cacheRead:0.01,cacheWrite:0.125,
  tiers:[{threshold:100000,input:0.5,output:2.5,cacheRead:0.05,cacheWrite:0.625}]};

test('the entire context schedule must match before adding distinct hourly prices',()=>{
  const rate=prices.supplementRate(haiku);
  assert.equal(rate.cacheWrite1h,0.2);
  assert.equal(rate.tiers[0].cacheWrite1h,1);
  assert.equal(haiku.tiers[0].cacheWrite1h,undefined);
  const explicit={...haiku,tiers:[{...haiku.tiers[0],cacheWrite1h:0}]};
  assert.equal(prices.supplementRate(explicit).tiers[0].cacheWrite1h,0);
  for(const tiers of [[],[{...haiku.tiers[0],threshold:50000}],[{...haiku.tiers[0],output:1}],{},[null]]){
    const modified={...haiku,tiers};
    assert.equal(prices.supplementRate(modified),modified);
  }
});

const catalog=(...rates)=>({source:'https://models.dev/api.json',updatedAt:'2026-12-30T01:00:00Z',
  rows:Object.fromEntries(rates.map(rate=>[rate.provider+'/'+rate.model,rate]))});
const provider=(...models)=>({id:'anthropic',models:Object.fromEntries(models.map(m=>[m.id,m]))});
const next={...opus,model:'claude-new'};
const liveModel={id:next.model,cost:{text:{
  input:{price:4,cache:{read:0.2,write:{'5m':5,'1h':9}}},output:{price:20}
}}};

test('optional provider refresh augments only matching public models, without sending local data',async()=>{
  const other={...opus,provider:'example',model:'private-alias'};
  const raw=catalog(next,other);
  const calls=[];
  const enriched=await prices.enrichCatalog(raw,async(url,options)=>{
    calls.push([url,options]);
    return Response.json(provider(liveModel,{...liveModel,id:'claude-other'}));
  });
  assert.deepEqual(calls.map(([url])=>url),[shard]);
  const options=calls[0][1];
  assert.equal(options.redirect,'error');
  assert.equal(options.credentials,'omit');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.body,undefined);
  assert.deepEqual(Object.keys(enriched.rows),Object.keys(raw.rows));
  assert.equal(enriched.rows['anthropic/claude-new'].cacheWrite1h,9);
  assert.equal(enriched.rows['anthropic/claude-new'].cacheWrite1hSource,shard);
  assert.equal(enriched.rows['anthropic/claude-new'].cacheWrite1hRetrievedAt,raw.updatedAt);
  assert.equal(enriched.rows['example/private-alias'],other);
  assert.equal(next.cacheWrite1h,undefined);
});

test('refresh pairs exact context thresholds without borrowing base, future or differently priced entries',async()=>{
  const tiered={...next,tiers:[{threshold:100000,input:8,output:40,cacheRead:0.4,cacheWrite:10}]};
  const {input,output}=liveModel.cost.text;
  const when={context:{gt:100000}};
  const text={
    input:{...input,overrides:[{when,price:8,cache:{read:0.4,write:{'5m':10,'1h':16}}}]},
    output:{...output,overrides:[{when,price:40}]}
  };
  const get=async model=>(await prices.enrichCatalog(catalog(tiered),
    async()=>Response.json(provider(model)))).rows['anthropic/claude-new'];
  const result=await get({...liveModel,cost:{text}});
  assert.equal(result.cacheWrite1h,9);
  assert.equal(result.tiers[0].cacheWrite1h,16);
  for(const conditional of [{date:{gte:'2030-01-01'}},{context:{gt:100001}},{...when,batch:{equals:true}}]){
    const modified=structuredClone(text);
    modified.input.overrides[0].when=conditional;
    assert.deepEqual(await get({...liveModel,cost:{text:modified}}),{...tiered,cacheWrite1hConflict:true});
  }
});

test('a different identity, currency, ambiguous TTL or incompatible schedule never supplies the missing rate',async()=>{
  const raw=provider(liveModel);
  for(const edit of [
    obj=>{obj.id='other'},
    obj=>{obj.currency='CNY'},
    (_,m)=>{m.id='alias'},
    (_,m)=>{m.cost.currency='EUR'},
    (_,m)=>{m.cost.text.input.price=3},
    (_,m)=>{m.cost.text.output.price=0},
    (_,m)=>{m.cost.text.input.cache.write=5},
    (_,m)=>{m.cost.text.input.cache.write['5m']=1},
    (_,m)=>{m.cost.text.input.cache.write['1h']=-1},
    (_,m)=>{m.cost.text.input.cache.write['1h']='9'},
    (_,m)=>{m.cost.text.input.overrides=[{when:{date:{gte:'2030-01-01'}}}]}
  ]){
    const data=structuredClone(raw);
    edit(data,data.models[next.model]);
    const result=await prices.enrichCatalog(catalog(next),async()=>Response.json(data));
    const row=result.rows['anthropic/claude-new'];
    assert.equal(row.cacheWrite1h,undefined,String(edit));
    assert.deepEqual(row,data.id==='other'?next:{...next,cacheWrite1hConflict:true});
  }
});

test('provider failure and excessive declared or streamed bytes preserve verified offline prices only',async()=>{
  const raw=catalog(next,opus);
  const json=JSON.stringify(provider(liveModel));
  for(const fetchImpl of [
    async()=>{throw Error('offline')},
    async()=>new Response('bad json'),
    async()=>new Response(json,{status:403}),
    async()=>new Response(json,{headers:{'content-length':'9000000'}}),
    async()=>new Response(' '.repeat(600000)+json)
  ]){
    const got=await prices.enrichCatalog(raw,fetchImpl);
    assert.equal(got.rows['anthropic/claude-new'],next);
    assert.equal(got.rows['anthropic/claude-opus-5-5'].cacheWrite1h,8);
    assert.equal(got.rows['anthropic/claude-opus-5-5'].cacheWrite1hRetrievedAt,prices.supplementRate(opus).cacheWrite1hRetrievedAt);
  }
});

test('a stalled optional request cannot prevent the primary refresh from finishing',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let signal;
  const pending=prices.enrichCatalog(catalog(opus),async(_,options)=>{
    signal=options.signal;
    return new Promise(()=>{});
  });
  t.mock.timers.tick(5000);
  const fallback=await pending;
  assert.ok(signal.aborted);
  assert.equal(fallback.rows['anthropic/claude-opus-5-5'].cacheWrite1h,8);
});

test('an incompatible live entry prevents a later offline lookup from resurrecting an obsolete price',async()=>{
  const row={...liveModel,id:opus.model};
  for(const change of [
    model=>{model.cost.text.input.price=8},
    model=>{model.cost.text.input.cache.write['5m']=6},
    model=>{model.cost.text.input.overrides=[{when:{date:{gte:'2027-01-02'}}}]},
    model=>{model.cost.currency='CNY'},
    model=>{delete model.cost.text.input.cache.write['1h']}
  ]){
    const conflict=structuredClone(row);
    change(conflict);
    const result=await prices.enrichCatalog(catalog(opus),async()=>Response.json(provider(conflict)));
    const saved=JSON.parse(JSON.stringify(result.rows['anthropic/claude-opus-5-5']));
    assert.equal(saved.cacheWrite1hConflict,true);
    assert.equal(prices.supplementRate(saved).cacheWrite1h,undefined);
    assert.equal(saved.cacheWrite,5);
  }
  const current=await prices.enrichCatalog(catalog(opus),async()=>Response.json(provider(row)));
  assert.equal(prices.supplementRate(current.rows['anthropic/claude-opus-5-5']).cacheWrite1h,9);
});

test('offline Opus 5.6 and Fable 5.2 include full, independently sourced API token rates',()=>{
  for(const [model,expected] of [
    ['claude-opus-5-6',[4,20,0.2,5,8]],
    ['claude-fable-5-2',[8,40,0.2,10,16]]
  ]){
    const rate=prices.offlineReferenceRows['anthropic/'+model];
    assert.deepEqual([rate.input,rate.output,rate.cacheRead,rate.cacheWrite,rate.cacheWrite1h],expected);
    assert.equal(rate.source,'https://platform.claude.com/docs/en/build-with-claude/prompt-caching');
    assert.equal(rate.currency,'USD');
    assert.equal(rate.model,model);
    assert.equal(rate.provider,'anthropic');
  }
});
