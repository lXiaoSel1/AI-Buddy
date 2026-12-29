// Keep the original request and usage totals. Only prompts and pricing eligibility change.
export function zeroPlaceholder(r){
 if(r.tool!=='claude'||r.model!=='<synthetic>')return false;
 const u=r.usage;
 return ['total','input','output','cacheRead','cacheWrite'].every(k=>u?.[k]===0)&&
  !(u.reasoning||r.cacheWrite5m||r.cacheWrite1h||r.usageQuality?.length);
}

export function* attributionRows(rows){
 for(const row of rows)if(!zeroPlaceholder(row))yield row;
}

function sumEntry(map,fields,count,amount){
 const key=JSON.stringify(fields);
 const entry=map.get(key)||{...fields,requests:0};
 entry.requests+=count;
 if(amount!=null)entry.amount=(entry.amount||0)+amount;
 if(entry.requests>0)map.set(key,entry);
 else map.delete(key);
}

export function foldCost(c,r,sign,excluded){
 const n=sign*(r.usage.requests??1);
 if(excluded){c.excludedRequests+=n;return;}
 c.allRequests+=n;
 const known=Number.isFinite(r.usage.total);
 if(known)c.allTokens+=sign*r.usage.total;
 else c.missingTokenRequests+=n;
 const cost=c.prices.estimate(r);
 const billingRoute=r.billingRoute||'unknown';
 if(cost.amount!=null){
  c.pricedRequests+=n;
  if(known)c.pricedTokens+=sign*r.usage.total;
  c.costs[cost.currency]=(c.costs[cost.currency]||0)+sign*cost.amount;
  const fields={provider:cost.priceProvider,model:cost.priceModel,currency:cost.currency,source:cost.source,
   version:cost.version,basis:cost.priceBasis,billingRoute,priceRoute:cost.priceRoute};
  sumEntry(c.estimates,fields,n,sign*cost.amount);
 }else if(cost.partialAmount!=null){
  const fields={provider:cost.priceProvider,model:r.model,priceModel:cost.priceModel,currency:cost.currency,
   source:cost.source,version:cost.version,basis:cost.priceBasis,billingRoute,priceRoute:cost.priceRoute,missing:cost.missing};
  sumEntry(c.partials,fields,n,sign*cost.partialAmount);
 }else{
  const fields={provider:r.serviceProvider,model:r.model,reason:cost.reason,editRate:cost.editRate,billingRoute};
  sumEntry(c.unpriced,fields,n);
 }
}
