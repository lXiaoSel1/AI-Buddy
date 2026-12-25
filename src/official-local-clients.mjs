/** Local, interactive CLI status. Nothing from saved profiles can approve a plan or a binary. */
import {execFile} from 'node:child_process';
import {lstat,readFile,mkdtemp,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join,basename,dirname,resolve} from 'node:path';
import {promisify} from 'node:util';
import {digest} from './local-ai-session.mjs';
import {matches} from './local-ai-preflight.mjs';
import {discoverLocal} from './local-ai-discovery.mjs';
import {isolatedEnvironment,runIsolated} from './local-ai-process.mjs';
import * as acp from './antigravity-acp-provider.mjs';
const execute=promisify(execFile);
// Windows x64 binaries verified against the vendor Authenticode publishers.
// Pinning covers agy, which lacks a Windows VERSIONINFO resource.
const clients={
  antigravity:{file:'agy.exe',version:'1.6.4',sha:'a96005a611213c9136a0d54c3b842076c2ee93ee7fd40455e24bd84da1203018'}
};
const tested=new Map([['gemini-helium','Gemini Helium']]);
export function googleAccount(text){
  const match=/^Signed in as ([^@\s]+@[^@\s]+) \(Google OAuth\)\.?$/.exec(text.trim());
  return match?digest(['Google OAuth',match[1].toLowerCase()]):null;
}
export function googlePlan(result){
  const tier=result?._meta?.antigravity?.tier,list=result?.configOptions;
  if(tier?.id!=='g1-ultra-tier'||tier.name!=='Google AI Ultra'||!Array.isArray(list))return null;
  const byId=new Map(list.map(o=>[o.id,o]));
  if(byId.size!==list.length||byId.get('mode')?.currentValue!=='default'||
     list.some(o=>!['model','mode','thought_level','useG1Credits'].includes(o.id)||
       o.id==='useG1Credits'&&o.currentValue!==false))return null;
  const options=byId.get('model')?.options;
  if(!Array.isArray(options))return null;
  const ids=options.flatMap(o=>o.options??[o]).map(o=>o.value);
  const models=[...tested.keys()].filter(id=>ids.includes(id)).map(id=>({id}));
  return models.length?{models,tier:tier.name}:null;
}
export function quotaForGoogle(usage,model){
  if(usage?.status!=='SUCCESS'||usage.num_turns!==0||usage.command?.name!=='usage'||!tested.has(model))return null;
  const groups=usage.command.data?.groups?.filter(g=>g.name==='Gemini Models');
  if(groups?.length!==1)return null;
  const [group]=groups;
  const names=group.description?.replace(/^Models within this group: /,'').split(/,\s*/);
  if(!names?.includes(tested.get(model))||group.buckets?.length!==2)return null;
  const limits=['weekly','5h'].map(window=>group.buckets.find(b=>b.window===window&&b.id==='gemini-'+window));
  if(limits.some(b=>!b||!Number.isFinite(b.remaining_fraction)||b.remaining_fraction<0||b.remaining_fraction>1||
      !(Date.parse(b.reset_time)>Date.now())))return null;
  const exhausted=limits.filter(b=>!b.remaining_fraction);
  return {available:!exhausted.length,resetAt:exhausted.length?Math.max(...exhausted.map(b=>Date.parse(b.reset_time))):null};
}
export function checkClientSettings(settings){
  if(!settings||typeof settings!=='object'||Array.isArray(settings))return false;
  return (!Object.hasOwn(settings,'useG1Credits')||settings.useG1Credits===false)&&
    !['gcp','hooks','modelProvider','customModelsConfig','statusLine','title','sandboxProxy'].some(k=>Object.hasOwn(settings,k));
}
async function preferences(){
  const root=join(homedir(),'.gemini');
  const file=join(root,'antigravity-cli','settings.json');
  for(const path of [join(root,'config','hooks.json'),join(root,'antigravity-cli','hooks.json')]){
    try{await lstat(path);return null}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  try{
    const info=await lstat(file);
    if(!info.isFile()||info.isSymbolicLink()||info.size>128*1024)return null;
    return JSON.parse(await readFile(file,'utf8'));
  }catch(e){if(e.code==='ENOENT')return {};throw e;}
}
export async function verifyFile(file,kind){
  const pin=clients[kind];
  return !!pin&&!!file?.path&&basename(file.path).toLowerCase()===pin.file&&
    await matches(file.path,pin.sha);
}
async function discover(profile){
  if(!Object.hasOwn(clients,profile?.kind))return {installed:false};
  const result=await discoverLocal(profile);
  if(result.installed&&await verifyFile(result,profile.kind)){
    return {...result,officialPin:true,version:clients[profile.kind].version};
  }
  return result;
}
async function status({kind,file,model}){
  if(!Object.hasOwn(clients,kind)||!file.officialPin||file.version!==clients[kind].version)return null;
  const root=resolve(tmpdir()),cwd=await mkdtemp(join(root,'buddy-plan-'));
  const command=async args=>{
    if(!await verifyFile(file,kind))throw Error('Client changed');
    return execute(file.path,args,{cwd,env:isolatedEnvironment(cwd),shell:false,windowsHide:true,
      timeout:10000,maxBuffer:128*1024,encoding:'utf8'});
  };
  try{
    const base={kind,version:file.version,expiresAt:Date.now()+300000,officialRuntime:true,supportedVersion:true};
    const who=async()=>{
      const {stdout,stderr}=await command(['login','--status']);
      return googleAccount(stdout+'\n'+stderr);
    };
    const accountRef=await who();
    if(!accountRef)return {...base,loggedIn:false};
    const config=await preferences();
    if(!checkClientSettings(config))return {...base,loggedIn:true,extraCredits:config?.useG1Credits===true?true:null};
    if(!await verifyFile(file,kind))return null;
    const runtime=await runIsolated({profile:{kind,model},file,options:{signal:AbortSignal.timeout(14000)}},acp);
    let plan;
    try{plan=googlePlan(await acp.inspectSession(runtime.session));}
    finally{await runtime.dispose();}
    if(!plan)return {...base,loggedIn:true};
    const usage=JSON.parse((await command(['usage','--json'])).stdout);
    const actual=plan.models.some(m=>m.id===model)?model:plan.models[0].id;
    const quota=quotaForGoogle(usage,actual);
    if(!quota||!checkClientSettings(await preferences())||accountRef!==await who()||!await verifyFile(file,kind))return null;
    return {...base,...plan,accountRef,loggedIn:true,extraCredits:false,quotaAvailable:quota.available,
      quotaResetAt:quota.resetAt,quotaModel:actual,route:'personal-subscription',serviceAvailable:true,
      toolIsolation:true,integrationApproved:true,sessionResume:false,usageReporting:false,groupInteraction:true};
  }finally{if(dirname(resolve(cwd))===root)await rm(cwd,{recursive:true,force:true,maxRetries:3});}
}
export const officialClients=Object.freeze({allowedKinds:Object.freeze(Object.keys(clients)),discover,verify:status,
  verifyPlan:(session,model)=>googlePlan(session)?.models.some(m=>m.id===model)===true,verifyFile});
