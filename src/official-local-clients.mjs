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
// Only the original Helium identity was verified without an ACP display name.
const agyLegacyHeliumId='gemini-helium';
const thoughtLevels=new Set(['none','low','medium','high','xhigh','max']);
function quotaGroup(id,name){
  if(/^gemini-/.test(id)&&/^(Gemini |Orchestrator \()/.test(name))return ['Gemini Models','gemini'];
  if(/^claude-/.test(id)&&/^Claude /.test(name))return ['Claude and GPT models','3p'];
  return null;
}
export function googleAccount(text){
  const match=/^Signed in as ([^@\s]+@[^@\s]+) \(Google OAuth\)\.?$/.exec(text.trim());
  return match?digest(['Google OAuth',match[1].toLowerCase()]):null;
}
export function googlePlan(result){
  const tier=result?._meta?.antigravity?.tier,list=result?.configOptions;
  if(tier?.id!=='g1-ultra-tier'||tier.name!=='Google AI Ultra'||!Array.isArray(list))return null;
  if(list.some(o=>!o||typeof o.id!=='string'))return null;
  const byId=new Map(list.map(o=>[o.id,o]));
  if(byId.size!==list.length||byId.get('mode')?.currentValue!=='default'||
     list.some(o=>!['model','mode','thought_level','useG1Credits'].includes(o.id)||
       o.id==='useG1Credits'&&o.currentValue!==false))return null;
  const {options,currentValue}=byId.get('model')??{};
  if(!Array.isArray(options))return null;
  const thought=byId.get('thought_level');
  if(thought&&!Array.isArray(thought.options))return null;
  const levels=thought?.options.map(o=>o?.value)??[];
  if(thought&&(!levels.includes(thought.currentValue)||levels.some(v=>!thoughtLevels.has(v))||
     new Set(levels).size!==levels.length))return null;
  const models=[],seen=new Set(),names=new Set();
  for(const item of options.flatMap(o=>Array.isArray(o?.options)?o.options:[o])){
    const id=item?.value,name=item?.name;
    if(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,159}$/.test(id)||seen.has(id))return null;
    seen.add(id);
    if(id===agyLegacyHeliumId&&name==null){
      if(names.has('Gemini Helium'))return null;
      names.add('Gemini Helium');
      models.push({id});continue;
    }
    if(typeof name!=='string'||name.length>128||/[\x00-\x1f,]/.test(name)||!quotaGroup(id,name))continue;
    if(names.has(name)||name!==name.trim())return null;
    names.add(name);
    const row={id,name};
    if(id===currentValue){
      row.reasoningEfforts=levels;
      row.defaultReasoningEffort=thought?.currentValue??null;
    }
    models.push(row);
  }
  if(!models.length)return null;
  return {models,defaultModel:models.find(m=>m.id===currentValue)?.id??null,tier:tier.name};
}
export function quotaForGoogle(usage,model){
  if(usage?.status!=='SUCCESS'||usage.num_turns!==0||usage.command?.name!=='usage')return null;
  const id=typeof model==='string'?model:model?.id;
  const name=model?.name??(id===agyLegacyHeliumId?'Gemini Helium':null);
  const groupInfo=quotaGroup(id,name),all=usage.command.data?.groups;
  if(!groupInfo||!Array.isArray(all))return null;
  const [groupName,prefix]=groupInfo;
  const groups=all.filter(g=>g?.name===groupName);
  if(groups?.length!==1)return null;
  const [group]=groups;
  if(typeof group.description!=='string'||!group.description.startsWith('Models within this group: '))return null;
  const names=group.description.slice('Models within this group: '.length).split(/,\s*/);
  if(!names.includes(name)||!Array.isArray(group.buckets)||group.buckets.length!==2)return null;
  const limits=['weekly','5h'].map(window=>group.buckets.find(b=>b?.window===window&&b.id===prefix+'-'+window));
  if(limits.some(b=>!b||!Number.isFinite(b.remaining_fraction)||b.remaining_fraction<0||b.remaining_fraction>1||
      // agy omits the reset on untouched full buckets. Never infer time for
      // a partially used or exhausted window, or accept an expired timestamp.
      !(!Object.hasOwn(b,'reset_time')&&b.remaining_fraction===1)&&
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
    try{
      const session=await acp.inspectSession(runtime.session);
      plan=googlePlan(session);
      if(plan&&model!==plan.defaultModel&&plan.models.some(row=>row.id===model)){
        const selected=googlePlan(await acp.selectModel(runtime.session,session,model));
        if(!selected||selected.defaultModel!==model)return null;
        plan={...selected,defaultModel:plan.defaultModel};
      }
    }
    finally{await runtime.dispose();}
    if(!plan)return {...base,loggedIn:true};
    const usage=JSON.parse((await command(['usage','--json'])).stdout);
    const actual=plan.models.find(m=>m.id===model)??plan.models.find(m=>m.id===plan.defaultModel);
    const quota=quotaForGoogle(usage,actual);
    if(!checkClientSettings(await preferences())||accountRef!==await who()||!await verifyFile(file,kind))return null;
    if(!quota)return {...base,...plan,loggedIn:true,extraCredits:false};
    return {...base,...plan,accountRef,loggedIn:true,extraCredits:false,quotaAvailable:quota.available,
      quotaResetAt:quota.resetAt,quotaModel:actual.id,route:'personal-subscription',serviceAvailable:true,
      toolIsolation:true,integrationApproved:true,sessionResume:false,usageReporting:false,groupInteraction:true};
  }finally{if(dirname(resolve(cwd))===root)await rm(cwd,{recursive:true,force:true,maxRetries:3});}
}
export const officialClients=Object.freeze({allowedKinds:Object.freeze(Object.keys(clients)),discover,verify:status,
  verifyPlan:(session,model)=>googlePlan(session)?.models.some(m=>m.id===model)===true,verifyFile});
