// Only normalize known Google labels for API price lookup. Keep reported model IDs intact.
// https://antigravity.google/docs/models/ and https://aistudio.google.com/docs/models
const googleIds={neon:'gemini-4-neon',hydrogen:'gemini-4-hydrogen',helium:'gemini-helium'};
const retrievedAt='2026-12-29T17:52:47Z';
export const offlineReferenceRows=Object.fromEntries([
  [googleIds.neon,3,15,0.15],
  [googleIds.hydrogen,1.5,7.5,0.075],
  [googleIds.helium,1.5,7.5,0.075]
].map(([model,input,output,cacheRead])=>['google/'+model,{
  provider:'google',model,currency:'USD',input,output,cacheRead,tiers:[],
  source:'https://aistudio.google.com/docs/pricing#'+model,retrievedAt
}]));

export function canonicalReferenceModel(vendor,model){
  if(vendor!=='google'||typeof model!=='string')return model;
  const label=model.trim().toLowerCase();
  const id=/^(gemini-4-neon|gemini-4-hydrogen|gemini-helium)(?:-(?:low|medium|high|xhigh))?$/.exec(label);
  if(id)return id[1];
  const match=/^(?:gemini )?(neon|hydrogen|helium|4 neon|4 hydrogen)(?: \((?:low|medium|high|xhigh|extra|extra high)\))?$/.exec(label);
  return match?googleIds[match[1].replace(/^4 /,'')]:model;
}

// USD per million text tokens from the direct provider shard, retrievedAt above.
// v1 cache_write loses the TTL. Only pair verified schedules with identical v1 prices.
const shard='https://models.dev/experimental/v2.0/providers/anthropic.json';
const schedule=(input,output,cacheRead,cacheWrite,cacheWrite1h)=>({input,output,cacheRead,cacheWrite,cacheWrite1h});
const offlineSchedules={
  'claude-opus-5-5':schedule(4,20,0.2,5,8),
  'claude-opus-5-6':schedule(4,20,0.2,5,8),
  'claude-opus-5':schedule(5,25,0.5,6.25,10),
  'claude-opus-4-8':schedule(5,25,0.5,6.25,10),
  'claude-opus-4-7':schedule(5,25,0.5,6.25,10),
  'claude-opus-4-6':schedule(5,25,0.5,6.25,10),
  'claude-opus-4-5':schedule(5,25,0.5,6.25,10),
  'claude-opus-4-5-20251101':schedule(5,25,0.5,6.25,10),
  'claude-sonnet-5-6':schedule(2,10,0.1,2.5,4),
  'claude-sonnet-5-5':schedule(2,10,0.1,2.5,4),
  'claude-sonnet-5':schedule(2,10,0.2,2.5,4),
  'claude-sonnet-4-6':schedule(3,15,0.3,3.75,6),
  'claude-haiku-5-5':{...schedule(0.1,0.5,0.01,0.125,0.2),
    tiers:[{threshold:100000,...schedule(0.5,2.5,0.05,0.625,1)}]},
  'claude-haiku-4-5':schedule(1,5,0.1,1.25,2),
  'claude-haiku-4-5-20251001':schedule(1,5,0.1,1.25,2),
  'claude-fable-5':schedule(10,50,1,12.5,20),
  'claude-fable-5-1':schedule(10,50,0.25,12.5,20),
  'claude-fable-5-2':schedule(8,40,0.2,10,16)
};
for(const model of ['claude-opus-5-6','claude-fable-5-2']){
  offlineReferenceRows['anthropic/'+model]={
    provider:'anthropic',model,currency:'USD',...offlineSchedules[model],tiers:[],
    source:'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',retrievedAt
  };
}
function published(rate){
  return rate?.provider==='anthropic'&&typeof rate.model==='string'&&rate.model.startsWith('claude-')&&
    rate.currency==='USD'&&rate.origin!=='custom'&&(!rate.billingRoute||rate.billingRoute==='api')&&
    (rate.source==='models.dev'||rate.source==='https://models.dev/api.json');
}
function compatible(rate,reference){
  return ['input','output','cacheRead','cacheWrite'].every(k=>rate[k]===reference[k]);
}
function addHour(rate,reference,at){
  if(rate.cacheWrite1h!=null)return rate;
  return {...rate,cacheWrite1h:reference.cacheWrite1h,cacheWrite1hSource:shard,cacheWrite1hRetrievedAt:at};
}
function applySchedule(rate,reference,at){
  if(!reference||!compatible(rate,reference))return rate;
  const tiers=rate.tiers??[],expected=reference.tiers??[];
  if(!Array.isArray(tiers)||tiers.length!==expected.length||
    !tiers.every((tier,i)=>tier?.threshold===expected[i].threshold&&compatible(tier,expected[i])))return rate;
  const base=addHour(rate,reference,at);
  if(tiers.every(t=>t.cacheWrite1h!=null))return base;
  return {...base,tiers:tiers.map((tier,i)=>addHour(tier,expected[i],at))};
}
export function supplementRate(rate){
  return published(rate)&&!rate.cacheWrite1hConflict?applySchedule(rate,offlineSchedules[rate.model],retrievedAt):rate;
}

const usd=part=>part?.currency===undefined||part.currency==='USD';
function textPrices(input,output){
  if(!usd(input)||!usd(output)||!usd(input?.cache))return null;
  const {read,write}=input?.cache??{};
  const prices=schedule(input?.price,output?.price,read,write?.['5m'],write?.['1h']);
  return Object.values(prices).every(n=>Number.isFinite(n)&&n>=0)?prices:null;
}
function contextThreshold(rule){
  const when=rule?.when,threshold=when?.context?.gt;
  return Number.isSafeInteger(threshold)&&threshold>0&&
    Object.keys(when).length===1&&Object.keys(when.context).length===1?threshold:null;
}
function readSchedule(model){
  if(!usd(model)||!usd(model.cost)||!usd(model.cost?.text))return null;
  const {input,output}=model.cost?.text??{};
  const base=textPrices(input,output),ins=input?.overrides??[],outs=output?.overrides??[];
  if(!base||!Array.isArray(ins)||!Array.isArray(outs)||ins.length!==outs.length)return null;
  const tiers=[];
  for(const [i,rule] of ins.entries()){
    const threshold=contextThreshold(rule),prices=textPrices(rule,outs[i]);
    if(!prices||!threshold||threshold!==contextThreshold(outs[i])||threshold<=(tiers.at(-1)?.threshold??0))return null;
    tiers.push({threshold,...prices});
  }
  return {...base,tiers};
}
async function loadModels(fetchImpl,signal){
  const response=await fetchImpl(shard,{credentials:'omit',redirect:'error',signal});
  const maxBytes=512*1024;
  if(!response.ok||response.redirected||(response.url&&response.url!==shard)||
    Number(response.headers.get('content-length'))>maxBytes)return null;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,body='';
  for await(const chunk of response.body){
    size+=chunk.byteLength;
    if(signal.aborted||size>maxBytes)return null;
    body+=decoder.decode(chunk,{stream:true});
  }
  const data=JSON.parse(body+decoder.decode());
  return data?.id==='anthropic'&&data.models&&typeof data.models==='object'&&
    !Array.isArray(data.models)?data:null;
}
async function optionalModels(fetchImpl){
  const controller=new AbortController();
  let timer;
  const timeout=new Promise(resolve=>{timer=setTimeout(resolve,4000,null)});
  try{return await Promise.race([loadModels(fetchImpl,controller.signal),timeout]);}
  catch{return null;}
  finally{clearTimeout(timer);controller.abort();}
}
export async function enrichCatalog(catalog,fetchImpl){
  const eligible=Object.entries(catalog.rows).filter(([id,row])=>published(row)&&id==='anthropic/'+row.model&&
    (row.cacheWrite1h==null||Array.isArray(row.tiers)&&row.tiers.some(t=>t?.cacheWrite1h==null)));
  if(!eligible.length)return catalog;
  const provider=await optionalModels(fetchImpl);
  const rows={...catalog.rows};
  for(const [id,row] of eligible){
    if(!provider||!Object.hasOwn(provider.models,row.model)){
      rows[id]=supplementRate(row);
      continue;
    }
    const model=provider.models[row.model];
    const reference=usd(provider)&&model?.id===row.model?readSchedule(model):null;
    const enriched=applySchedule(row,reference,catalog.updatedAt);
    // A conflicting entry is different from an unavailable feed. Persist this
    // distinction so that reopening the catalog cannot restore an older price.
    if(enriched===row){
      rows[id]={...row,cacheWrite1hConflict:true};
    }else{
      delete enriched.cacheWrite1hConflict;
      rows[id]=enriched;
    }
  }
  return {...catalog,rows};
}
