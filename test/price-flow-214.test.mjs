import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PriceService,catalogFromModels} from '../src/pricing.mjs';
import {UsageQuery,normalizedRequest} from '../src/usage-query.mjs';

async function prices(t, bundle, fetchImpl=async()=>{throw Error('offline')}) {
 const dir=await mkdtempDisposable(join(tmpdir(),'buddy-rate-'));
 t.after(()=>dir.remove());
 return new PriceService({dataRoot:dir.path,bundle,fetchImpl}).ready;
}
const sample=(extra={})=>({tool:'claude',sourceId:'cli',model:'claude-custom',timestamp:'2026-12-25T20:00:00Z',sessionId:'s',cacheIncluded:false,usage:{input:1000000,output:1,cacheRead:0,cacheWrite:0,total:1000001},...extra});

test('missing price opens on an editable API reference and applies to past unknown-platform requests',async t=>{
 const p=await prices(t,{rows:{},version:'offline'}),q=new UsageQuery();
 q.replaceGroup('s',[sample()]);
 const missing=q.query({},p).cost.unpriced[0];
 assert.equal(missing.editRate.provider,'anthropic');
 assert.equal(missing.editRate.billingRoute,'api');
 const draft=p.catalog({scope:'used'},q.priceIdentities.values()).rows[0];
 assert.equal(draft.model,missing.editRate.model);
 assert.equal(draft.currency,'USD');
 await p.save({overrides:[{...draft,input:3,output:0}]});
 assert.equal(q.query({},p).cost.amounts.USD,3);
 await p.save({overrides:[{...draft,input:3,output:0},{...draft,input:7,output:0}]});
 assert.equal(q.query({},p).cost.amounts.USD,7);
 assert.equal(p.catalog({scope:'custom'}).rows[0].input,7);
 await assert.rejects(p.save({overrides:[{...draft,provider:'unknown',input:4,output:1}]}));
});

test('offline and refreshed reference prices match explicit labels, TTL and user overrides',async t=>{
 const v1={anthropic:{models:{'claude-opus-5-5':{cost:{input:4,output:20,cache_read:0.2,cache_write:5}}}}};
 const p=await prices(t,catalogFromModels(v1),async url=>{
  if(url!=='https://models.dev/api.json')throw Error('shard offline');
  return new Response(JSON.stringify(v1));
 });
 const r=normalizedRequest(sample({model:'claude-opus-5-5',cacheWrite1h:1000000,usage:{input:0,output:0,cacheRead:0,cacheWrite:1100000,total:1100000}}));
 assert.equal(p.estimate(r).amount,8.5);
 await p.refresh();
 assert.equal(p.catalog({search:r.model}).rows[0].cacheWrite1h,8);
 assert.equal(p.estimate(r).amount,8.5);
 await p.save({overrides:[{provider:'anthropic',model:r.model,currency:'CNY',input:1,output:1,cacheWrite:2}]});
 assert.equal(p.estimate(r).amount,null);
 assert.equal(p.estimate(r).editRate.currency,'CNY');
 const standard=await prices(t);
 const neon=normalizedRequest(sample({tool:'antigravity',model:'Gemini Neon (XHigh)'}));
 assert.equal(standard.estimate(neon).priceModel,'gemini-4-neon');
 await standard.save({overrides:[{provider:'google',model:neon.model,currency:'USD',input:1,output:0}]});
 assert.equal(standard.estimate(neon).amount,1);
});

test('Gemini subtotals are separate and Claude zero placeholders are excluded only from cost and attribution',async t=>{
 const p=await prices(t),q=new UsageQuery();
 const neon=sample({tool:'antigravity',model:'Gemini Neon (XHigh)',usage:{input:1000000,output:1000000,cacheRead:1000000,total:3000000}});
 const zero=sample({model:'<synthetic>',requestId:'z',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}});
 q.replaceGroup('s',[neon,zero]);
 const first=q.query({},p);
 assert.equal(first.totals.requests,2);
 assert.equal(first.identities.length,1);
 assert.equal(first.cost.allRequests,1);
 assert.equal(first.cost.excludedRequests,1);
 assert.equal(first.cost.pricedRequests,0);
 assert.deepEqual(first.cost.amounts,{});
 assert.equal(first.cost.partials[0].amount,18.15);
 assert.equal(first.cost.partials[0].priceModel,'gemini-4-neon');
 assert.deepEqual(first.cost.partials[0].missing,['cacheWrite']);
 assert.equal(first.cost.unpriced.length,0);
 assert.equal(first.cost.coverage,0);
 q.replaceGroup('s',[{...neon,usage:{...neon.usage,cacheRead:null}}, {...zero,usage:{...zero.usage,output:2,total:2}}]);
 const second=q.query({},p);
 assert.equal(second.cost.excludedRequests,0);
 assert.equal(second.cost.partials.length,1);
 assert.equal(second.cost.partials[0].amount,18);
 assert.deepEqual(second.cost.partials[0].missing,['cacheRead','cacheWrite']);
 assert.equal(second.cost.unpriced.length,1);
 q.replaceGroup('s',[{...neon,usage:{...neon.usage,cacheWrite:0}}]);
 const last=q.query({},p);
 assert.equal(last.cost.partials.length,0);
 assert.equal(last.cost.coverage,1);
 assert.equal(last.cost.amounts.USD,18.15);
});

test('the price catalog avoids placeholder prompts and preserves route-like model names',async t=>{
 const p=await prices(t,{rows:{},version:'offline'});
 const q=new UsageQuery();
 q.replaceGroup('s',[sample({model:'<synthetic>',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}})]);
 assert.equal(p.catalog({scope:'used'},q.priceIdentities.values()).total,0);
 const r={provider:'anthropic',model:'m',currency:'USD',input:1,output:1,billingRoute:'proxy'};
 await p.save({overrides:[r,{...r,model:'m@proxy',billingRoute:'api'}]});
 assert.equal(p.catalog({scope:'custom'}).total,2);
 const tier={threshold:400,input:3,output:4};
 await assert.rejects(p.save({overrides:[{...r,tiers:[tier,tier]}]}));
 await assert.rejects(p.save({overrides:[{...r,tiers:[{...tier,threshold:0.1}]}]}));
});
test('editing one legacy unknown provider preserves other invalid placeholders without allowing new ones',async t=>{
 const {createSnapshotStorage}=await import('../src/storage.mjs');
 const dir=await mkdtempDisposable(join(tmpdir(),'buddy-prices-old-'));
 t.after(()=>dir.remove());
 const a={provider:'unknown',model:'claude-a',currency:'USD',input:1,output:1},b={...a,model:'claude-b'};
 await createSnapshotStorage(join(dir.path,'price-settings-v1.json')).writeText(JSON.stringify({overrides:[a,b],catalog:null,autoUpdate:false}));
 const p=await new PriceService({dataRoot:dir.path}).ready;
 await p.save({overrides:[{...a,provider:'anthropic'},b]});
 assert.equal(p.estimate(normalizedRequest(sample({model:'claude-a'}))).amount,1.000001);
 assert.deepEqual(p.view().overrides[1],b);
 await assert.rejects(p.save({overrides:[b,b]}));
});

test('Antigravity short tier labels match the Google catalog and remain searchable',async t=>{
 const p=await prices(t),q=new UsageQuery();
 q.replaceGroup('s',[sample({model:'Hydrogen (Medium)',tool:'antigravity'})]);
 const out=q.query({},p);
 assert.equal(out.identities[0].modelVendor,'google');
 assert.equal(out.identities[0].serviceProvider,'unknown');
 assert.equal(out.cost.estimates[0].model,'gemini-4-hydrogen');
 const matched=p.catalog({scope:'used',search:'Hydrogen (Medium)'},q.priceIdentities.values());
 assert.equal(matched.rows[0].model,'gemini-4-hydrogen');
});

test('unrecognized model can use an explicit model-only reference, never a guessed platform',async t=>{
 const q=new UsageQuery(),p=await prices(t,{rows:{},version:'offline'});
 q.replaceGroup('x',[sample({model:'my-exact-model'})]);
 const draft=q.query({},p).cost.unpriced[0].editRate;
 assert.equal(draft.provider,'');
 assert.equal(draft.unattributedModel,'my-exact-model');
 const rate={...draft,provider:'example',currency:'USD',input:1,output:0};
 await p.save({overrides:[rate]});
 const result=q.query({},p);
 assert.equal(result.cost.amounts.USD,1);
 assert.equal(result.identities[0].serviceProvider,'unknown');
 assert.equal(result.identities[0].billingRoute,'unknown');
 assert.equal(p.estimate(normalizedRequest(sample({model:draft.model,actualProvider:'openrouter'}))).amount,null);
 assert.equal(p.estimate(normalizedRequest(sample({model:'another-model'}))).amount,null);
 await assert.rejects(p.save({overrides:[rate,{...rate,provider:'other'}]}));
});
