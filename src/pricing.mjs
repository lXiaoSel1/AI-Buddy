import bundled from './price-snapshot.json' with {type:'json'};
import {join} from 'node:path';
import {createSnapshotStorage,readJson} from './storage.mjs';
import {providerFor,currentModelVendor} from './token-types.mjs';
import {canonicalProvider,overrideKey,validTiers} from './price-key.mjs';
import {canonicalReferenceModel,supplementRate,enrichCatalog,offlineReferenceRows} from './price-reference.mjs';
const defaultCatalog={...bundled,rows:{...offlineReferenceRows,...bundled.rows}};
const finite=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
export function catalogFromModels(data,at=new Date().toISOString()){
 const rows={};for(const [provider,p]of Object.entries(data)){if(!p?.models)continue;for(const [model,m]of Object.entries(p.models)){if(!finite(m.cost?.input)||!finite(m.cost?.output))continue;rows[provider+'/'+model]={provider,model,currency:'USD',input:m.cost.input,output:m.cost.output,cacheRead:m.cost.cache_read,cacheWrite:m.cost.cache_write,tiers:(m.cost.tiers||[]).filter(t=>t.tier?.type==='context'&&finite(t.tier.size)&&finite(t.input)&&finite(t.output)).map(t=>({threshold:t.tier.size,input:t.input,output:t.output,cacheRead:t.cache_read,cacheWrite:t.cache_write})),source:'models.dev'};}}
 if(!Object.keys(rows).length)throw Error('价格目录无有效记录');return {version:at,updatedAt:at,source:'https://models.dev/api.json',rows};
}

function rateTargets(row){
 const model=String(row.model||'').trim();
 const platform=canonicalProvider(row.serviceProvider);
 const vendor=canonicalProvider(row.modelVendor&&row.modelVendor!=='unknown'
  ?currentModelVendor(row.modelVendor,model):providerFor(model.split('/').at(-1)));
 const targets=[];
 if(platform&&platform!=='unknown'){
  targets.push({provider:platform,model,kind:'platform-api'});
  const canonical=canonicalReferenceModel(platform,model);
  if(canonical!==model)targets.push({provider:platform,model:canonical,kind:'platform-api'});
 }
 if(vendor&&vendor!=='unknown'){
  const id=model.split('/').at(-1);
  for(const name of new Set([id,canonicalReferenceModel(vendor,id)])){
   if(!targets.some(c=>c.provider===vendor&&c.model===name))targets.push({provider:vendor,model:name,kind:'model-api'});
  }
 }
 return targets;
}

function priceDraft(row,reference){
 if(reference){
  const {input,output,currency,cacheRead,cacheWrite,cacheWrite1h,tiers}=reference.rate;
  return {provider:reference.priceProvider,model:reference.priceModel,billingRoute:reference.rate.billingRoute||'api',currency,input,output,cacheRead,cacheWrite,cacheWrite1h,tiers};
 }
 const target=rateTargets(row)[0];
 if(!target&&row.model)return {provider:'',model:row.model,unattributedModel:row.model,billingRoute:'api',currency:'USD'};
 return {provider:target?.provider||'',model:canonicalReferenceModel(target?.provider,target?.model||row.model),billingRoute:'api',currency:'USD'};
}
export class PriceService{
 constructor({dataRoot,fetchImpl=fetch,bundle=defaultCatalog}){this.store=createSnapshotStorage(join(dataRoot,'price-settings-v1.json'));this.fetch=fetchImpl;this.bundle=bundle;this.revision=0;this.ready=readJson(this.store,{overrides:[],catalog:null,autoUpdate:false}).then(s=>{this.state=s;return this;});}
 info(){const c=this.state?.catalog||this.bundle;return {version:c.version,updatedAt:c.updatedAt,source:c.source,autoUpdate:this.state?.autoUpdate||false,overrideCount:this.state?.overrides.length||0};}
 view(){return {...this.info(),overrides:this.state?.overrides||[]};}
 catalog(options={},used=[]){
  const rows=new Map();
  for(const [catalog,origin] of [[this.bundle,'bundled'],[this.state?.catalog,'catalog']]){
   for(const [id,r] of Object.entries(catalog?.rows||{})){
    const split=id.indexOf('/');
    const rate={provider:id.slice(0,split),model:id.slice(split+1),...supplementRate(r),billingRoute:'api',priceVersion:r.retrievedAt||catalog.version,origin};
    rows.set(overrideKey(rate),rate);
   }
  }
  (this.state?.overrides||[]).forEach((r,index)=>{
   rows.set(overrideKey(r),{...r,provider:canonicalProvider(r.provider),billingRoute:r.billingRoute||'api',origin:'custom',overrideIndex:index,priceVersion:'custom-'+this.revision});
  });
  const usedKeys=new Set(),labels=new Map();
  for(const r of used){
   // The index has no counters. Placeholder IDs do not have a model tariff.
   // Non-zero or incomplete events stay visible for review in cost details.
   if(!r.model||r.model==='<synthetic>')continue;
   const picked=this.referenceRate(r),draft=priceDraft(r,picked),key=overrideKey(draft);
   if(!picked&&!rows.has(key))rows.set(key,{...draft,origin:'missing'});
   usedKeys.add(key);
   if(!labels.has(key))labels.set(key,[]);
   if(r.model)labels.get(key).push(r.model.toLowerCase());
  }
  const all=[...rows].map(([key,r])=>({...r,used:usedKeys.has(key)}));
  const providers=[...new Set(all.map(r=>r.provider))].sort(),query=String(options.search||'').toLowerCase();
  const filtered=all.filter(r=>(!options.provider||options.provider==='all'||r.provider===options.provider)&&(!query||r.model.toLowerCase().includes(query)||labels.get(overrideKey(r))?.some(name=>name.includes(query)))&&(options.scope!=='custom'||r.origin==='custom')&&(options.scope!=='used'||r.used)).sort((a,b)=>a.provider.localeCompare(b.provider)||a.model.localeCompare(b.model)||a.billingRoute.localeCompare(b.billingRoute));
  const pages=Math.max(1,Math.ceil(filtered.length/50)),page=Math.min(pages,Math.max(1,Math.floor(Number(options.page)||1)));
  return {...this.view(),providers,total:filtered.length,page,pages,pageSize:50,rows:filtered.slice((page-1)*50,page*50)};
 }
 async save(value){
  await this.ready;
  const overrides=value.overrides??this.state.overrides;
  if(!Array.isArray(overrides)||overrides.length>1000)throw Error('价格配置无效');
  // Preserve legacy placeholders one-for-one so users can repair them independently.
  const existing=new Map();
  for(const row of this.state.overrides){
   const key=JSON.stringify(row);
   existing.set(key,(existing.get(key)||0)+1);
  }
  const modelRates=new Set();
  for(const r of overrides){
   if(r?.unattributedModel!=null){
    if(!r.model||r.model!==r.unattributedModel||r.billingRoute!=='api'||modelRates.has(r.model))
     throw Error('未归属模型只能设置一条同名 API 参考价');
    modelRates.add(r.model);
   }
   const key=JSON.stringify(r);
   if(existing.get(key)){existing.set(key,existing.get(key)-1);continue;}
   if(!r||typeof r!=='object')throw Error('价格配置无效');
   if(r.billingRoute&&!['api','proxy','subscription','account','coding-plan'].includes(r.billingRoute))throw Error('计费路线无效');
   if(typeof r.provider!=='string'||!r.provider.trim()||r.provider.trim().toLowerCase()==='unknown'||
      typeof r.model!=='string'||!r.model.trim()||!['USD','CNY','EUR','GBP','JPY'].includes(r.currency)||
      !finite(r.input)||!finite(r.output))throw Error('请填写提供方、模型、币种及有效单价');
   for(const k of ['cacheRead','cacheWrite','cacheWrite1h'])if(r[k]!=null&&!finite(r[k]))throw Error('缓存价格无效');
   if(!validTiers(r.tiers??[]))throw Error('阶梯价格无效');
  }
  const next={...this.state,overrides,autoUpdate:value.autoUpdate??this.state.autoUpdate};
  await this.store.writeText(JSON.stringify(next));this.state=next;this.revision++;
  return this.view();
 }
 async refresh(){await this.ready;if(this.refreshing)return this.refreshing;this.refreshing=(async()=>{const r=await this.fetch('https://models.dev/api.json',{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok)throw Error('价格更新失败 HTTP '+r.status);const body=await r.text();if(body.length>20*1024*1024)throw Error('价格目录过大');const catalog=await enrichCatalog(catalogFromModels(JSON.parse(body)),this.fetch);const next={...this.state,catalog};await this.store.writeText(JSON.stringify(next));this.state=next;this.revision++;return this.view();})();try{return await this.refreshing;}finally{this.refreshing=null;}}
 async tick(){if(this.state?.autoUpdate&&Date.now()-Date.parse(this.info().updatedAt)>86400000&&Date.now()-(this.lastAttempt||0)>3600000){this.lastAttempt=Date.now();await this.refresh();}}
 referenceRate(r){
  if(this.rateRevision!==this.revision){this.rateCache=new Map();this.overridesByKey=new Map((this.state?.overrides||[]).map(o=>[overrideKey(o),o]));this.rateRevision=this.revision;}
  const kimiChina=r.connectionIdentity?.address==='https://api.moonshot.cn';
  const key=JSON.stringify([r.serviceProvider,r.model,r.modelVendor,r.billingRoute,kimiChina]);if(this.rateCache.has(key))return this.rateCache.get(key);
  let chosen=null;
  const targets=rateTargets(r);
  if(!targets.length&&r.model&&r.model!=='<synthetic>'){
   const exact=this.state?.overrides.find(o=>o.unattributedModel===r.model&&o.model===r.model&&o.billingRoute==='api');
   if(exact)targets.push({provider:canonicalProvider(exact.provider),model:r.model,kind:'model-api',apiOnly:true});
  }
  for(const c of targets){
   const override=(!c.apiOnly&&this.overridesByKey.get(overrideKey({...c,billingRoute:r.billingRoute})))||this.overridesByKey.get(overrideKey(c));
   const id=c.provider+'/'+c.model,bundledRate=this.bundle.rows[id];
   const catalog=this.state?.catalog?.rows[id]?this.state.catalog:this.bundle;
   const publishedRate=catalog.rows[id];
   let rate=override||supplementRate(publishedRate);
   if(!override&&bundledRate?.chinaRate){
    rate=kimiChina?{...bundledRate,...bundledRate.chinaRate}:{
     ...publishedRate,cacheWrite:publishedRate.cacheWrite??bundledRate.cacheWrite,
     cacheWrite1h:publishedRate.cacheWrite1h??bundledRate.cacheWrite1h,
    };
   }
   if(rate){chosen={rate,priceProvider:c.provider,priceModel:c.model,priceBasis:override?'user':c.kind,source:override?'用户自定义':rate.source||catalog.source,version:override?'custom-'+this.revision:rate.retrievedAt??catalog.version};break;}
  }
  this.rateCache.set(key,chosen);return chosen;
 }
 estimate(r){const reference=this.referenceRate(r);
  const fail=reason=>({amount:null,reason});
  const missingPrice=reason=>({...fail(reason),editRate:priceDraft(r,reference)});
  if(!reference)return !r.model||r.model==='<synthetic>'?fail('占位记录缺少真实模型'):missingPrice('缺少该模型的参考价格');
  const {rate}=reference;
  const u=r.usage;
  if(r.usageQuality?.some(issue=>['conflict','invalid-counter','invalid-cache-partition','incomplete-usage'].includes(issue)))return fail('缓存用量字段不完整或冲突');
  if(u.input==null||u.output==null)return fail('输入或输出口径不完整');
  const partitionTotal=u.input+(u.cacheRead??0)+(u.cacheWrite??0);
  const inputTotal=r.usageSchemaVersion===2?u.totalInput??partitionTotal:partitionTotal;
  let chosen=rate;for(const t of [...(rate.tiers||[])].sort((a,b)=>a.threshold-b.threshold))if(inputTotal>t.threshold)chosen={...rate,...t,cacheWrite1h:t.cacheWrite1h};
  const {rate:_,...provenance}=reference;
  const pricing={currency:rate.currency,priceRoute:rate.billingRoute||'api',...provenance};
  const missing=[];
  let amount=0;
  for(const key of ['input','output','cacheRead']){
   const count=u[key];
   if(count==null){missing.push(key);continue;}
   if(count>0&&!finite(chosen[key]))return missingPrice('缺少缓存单价');
   amount+=count*(chosen[key]??0)/1e6;
  }
  const ttlWrite=r.cacheWriteMode==='ttl';
  if((r.cacheWrite5m??0)+(r.cacheWrite1h??0)>(u.cacheWrite??0))return fail('缓存用量字段不完整或冲突');
  if(u.cacheWrite==null&&(r.cacheIncluded!==true||ttlWrite))missing.push('cacheWrite');
  if(u.cacheWrite>0){
   if(ttlWrite&&r.cacheWrite5m==null&&r.cacheWrite1h==null)return fail('缺少缓存写入时长分档');
   const write1h=r.cacheWrite1h??(r.cacheWrite5m==null?0:u.cacheWrite-r.cacheWrite5m);
   const write5m=r.cacheWrite5m??u.cacheWrite-write1h;
   if(write5m<0||write1h<0||write5m+write1h!==u.cacheWrite)return fail('缓存用量字段不完整或冲突');
   if(write5m>0&&!finite(chosen.cacheWrite))return missingPrice('缺少缓存单价');
   if(write1h>0&&!finite(chosen.cacheWrite1h))return missingPrice('缺少一小时缓存写入价格');
   amount+=(write5m*(chosen.cacheWrite??0)+write1h*(chosen.cacheWrite1h??0))/1e6;
  }
  if(missing.length){
   // Only sum known, disjoint counters. A missing partition can change the price tier.
   const incomplete=fail('缺少缓存用量');
   if(r.cacheIncluded!==false||ttlWrite||rate.tiers?.length||!finite(amount))return incomplete;
   return {...incomplete,...pricing,partialAmount:amount,missing};
  }
  return {amount,...pricing};
 }
}
