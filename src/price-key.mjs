const aliases={zhipu:'zhipuai',moonshot:'moonshotai',volcengine:'volcengine',qwen:'alibaba',kimi:'kimi-for-coding'};
export function canonicalProvider(id){
 const key=String(id??'').trim();
 return Object.hasOwn(aliases,key)?aliases[key]:key;
}
export function overrideKey(row){
 return JSON.stringify([canonicalProvider(row.provider),String(row.model??'').trim(),row.billingRoute||'api']);
}

export function validTiers(tiers){
 if(!Array.isArray(tiers))return false;
 const thresholds=new Set();
 const price=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
 for(const tier of tiers){
  if(!Number.isSafeInteger(tier?.threshold)||tier.threshold<0||thresholds.has(tier.threshold)||
    !price(tier.input)||!price(tier.output)||['cacheRead','cacheWrite','cacheWrite1h'].some(k=>tier[k]!=null&&!price(tier[k])))return false;
  thresholds.add(tier.threshold);
 }
 return true;
}
