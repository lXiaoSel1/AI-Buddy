import {currentModelVendor} from './token-types.mjs';
const components=['input','cacheRead','cacheWrite','output','total'];

// Only a missing key identifies the old format. Preserve explicit nulls.
export function readUsageContribution(value){
  const row=JSON.parse(value);
  row.modelVendor=currentModelVendor(row.modelVendor,row.model);
  const {usage,rawUsage,knownFields}=row;
  if(row.tool!=='claude'||!usage||Object.hasOwn(usage,'totalInput')||
      row.cacheIncluded!==false||(row.cacheWriteIncluded!=null&&row.cacheWriteIncluded!==false)||
      (row.inputBasis!=null&&row.inputBasis!=='uncached')||
      (row.usageQuality!=null&&(!Array.isArray(row.usageQuality)||row.usageQuality.some(flag=>flag!=='calculated')))||
      !Array.isArray(knownFields)||!rawUsage)return row;
  for(const key of components){
    if(!knownFields.includes(key)||!Number.isSafeInteger(usage[key])||
        usage[key]<0||rawUsage[key]!==usage[key])return row;
  }
  const totalInput=usage.input+usage.cacheRead+usage.cacheWrite;
  if(totalInput+usage.output===usage.total&&
      (!Object.hasOwn(rawUsage,'totalInput')||rawUsage.totalInput===totalInput))usage.totalInput=totalInput;
  return row;
}
