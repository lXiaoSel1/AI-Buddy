/** Local, interactive CLI status. Nothing from saved profiles can approve a plan or a binary. */
import {execFile} from 'node:child_process';
import {lstat,readFile,mkdtemp,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {promisify} from 'node:util';
import {digest} from './local-ai-session.mjs';
import {createAgyInspector} from './antigravity-runtime.mjs';
import {discoverLocal} from './local-ai-discovery.mjs';
import {creditsError,isolatedEnvironment,runIsolated} from './local-ai-process.mjs';
import * as acp from './antigravity-acp-provider.mjs';
const execute=promisify(execFile);
const {inspect,verifyFile,lockFile}=createAgyInspector();
export {verifyFile};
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
     list.some(o=>o.id==='uiTheme'?o.type!=='select'||!['system','light','dark'].includes(o.currentValue):
       !['model','mode','thought_level','useG1Credits'].includes(o.id)||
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
  if(typeof group.description!=='string')return null;
  const members=/^Models (?:within|in) this group: ([^\r\n]+)$/.exec(group.description);
  if(!members)return null;
  const names=members[1].split(/,\s*/);
  if(names.some(s=>!s||s!==s.trim())||new Set(names).size!==names.length||!names.includes(name)||
     !Array.isArray(group.buckets)||group.buckets.length!==2)return null;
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
async function discover(profile){
  if(profile?.kind!=='antigravity')return {installed:false};
  return inspect(await discoverLocal(profile));
}
// The CLI can inherit the desktop overage preference. An absent CLI setting
// alone cannot establish that credits are disabled for this ACP session.
function isolatedPolicy(runtime){
  const expected=acp.policyArguments(),args=runtime?.launchArgs;
  return runtime?.file?.clientProof?.policyChecked===true&&Array.isArray(args)&&
    args.length===expected.length&&expected.every((arg,i)=>args[i]===arg);
}
function creditState(config,session){
  const flags=Array.isArray(session?.configOptions)?session.configOptions.filter(o=>o?.id==='useG1Credits'):[];
  if(config?.useG1Credits===true||flags.some(o=>o.currentValue===true))return true;
  if(!checkClientSettings(config)||flags.length>1)return null;
  // Only used after validating the settings parser and the exact ACP launch
  // arguments. An explicit contradiction always takes precedence.
  return (flags.length?flags[0].currentValue:config.useG1Credits)===false?false:null;
}
async function status({kind,file,model},{acquire,settings,command:exec,connect}){
  if(kind!=='antigravity'||!file?.officialPin)return null;
  const root=resolve(tmpdir()),cwd=await mkdtemp(join(root,'buddy-plan-'));
  const base={kind,version:file.version,expiresAt:Date.now()+300000,officialRuntime:true,supportedVersion:true};
  const blocked=(issue,fields={})=>({...base,issue,...fields});
  const changed=()=>blocked('LOCAL_AI_CHANGED');
  let lock;
  const command=async args=>{
    if(!lock.alive())throw Object.assign(Error('Client changed'),{code:'LOCAL_AI_CHANGED'});
    return exec(file.path,args,{cwd,env:isolatedEnvironment(cwd,kind),shell:false,windowsHide:true,
      timeout:10000,maxBuffer:128*1024,encoding:'utf8'});
  };
  try{
    if(file.clientProof?.policyChecked!==true)return blocked('LOCAL_AI_INCOMPATIBLE');
    lock=await acquire(file,kind,cwd);
    if(!lock?.alive())return changed();
    const config=await settings();
    if(!checkClientSettings(config))return config&&Object.hasOwn(config,'useG1Credits')&&config.useG1Credits!==false?
      blocked('LOCAL_AI_CREDITS',{extraCredits:creditState(config)}):blocked('LOCAL_AI_INCOMPATIBLE');
    const who=async()=>{
      const {stdout,stderr}=await command(['login','--status']).catch(e=>{
        if(e.code===1&&!e.killed&&!e.signal)return {stdout:'',stderr:''};
        throw e;
      });
      return googleAccount(stdout+'\n'+stderr);
    };
    const accountRef=await who();
    if(!accountRef)return {...base,loggedIn:false};
    if(!lock.alive())return changed();
    const runtime=await connect({profile:{kind,model},file,runtimeLock:lock,options:{signal:AbortSignal.timeout(14000)}},acp);
    let plan,session;
    try{
      if(!isolatedPolicy(runtime.session))return blocked('LOCAL_AI_INCOMPATIBLE');
      session=await acp.inspectSession(runtime.session);
      const extraCredits=creditState(config,session);
      if(extraCredits!==false)return blocked('LOCAL_AI_CREDITS',{loggedIn:true,extraCredits});
      plan=googlePlan(session);
      if(plan&&model!==plan.defaultModel&&plan.models.some(row=>row.id===model)){
        session=await acp.selectModel(runtime.session,session,model);
        const selected=googlePlan(session);
        if(!selected||selected.defaultModel!==model)return blocked('LOCAL_AI_PLAN',{loggedIn:true});
        plan={...selected,defaultModel:plan.defaultModel};
      }
    }
    finally{await runtime.dispose();}
    if(!plan)return blocked('LOCAL_AI_PLAN',{loggedIn:true});
    let usage;
    try{usage=JSON.parse((await command(['usage','--json'])).stdout);}
    catch(e){if(e.code==='LOCAL_AI_CHANGED'||e.killed||e.code==='ETIMEDOUT')throw e;}
    const actual=plan.models.find(m=>m.id===model)??plan.models.find(m=>m.id===plan.defaultModel);
    const quota=quotaForGoogle(usage,actual);
    if(accountRef!==await who())return null;
    const extraCredits=creditState(await settings(),session);
    if(extraCredits!==false)return blocked('LOCAL_AI_CREDITS',{loggedIn:true,extraCredits});
    if(!lock.alive())return changed();
    if(!quota)return blocked('LOCAL_AI_QUOTA_UNKNOWN',{...plan,loggedIn:true,extraCredits:false});
    return {...base,...plan,accountRef,loggedIn:true,extraCredits:false,quotaAvailable:quota.available,
      quotaResetAt:quota.resetAt,quotaModel:actual.id,route:'personal-subscription',serviceAvailable:true,
      toolIsolation:true,integrationApproved:true,sessionResume:false,usageReporting:false,groupInteraction:true};
  }catch(e){
    if(e.code==='LOCAL_AI_CHANGED')return changed();
    if(e.code==='LOCAL_AI_SIGN_IN')return {...base,loggedIn:false};
    if(e.code==='LOCAL_AI_CREDITS')return blocked(e.code,{loggedIn:true,extraCredits:e.creditsEnabled??null});
    if(['LOCAL_AI_PROTOCOL','LOCAL_AI_MODEL','LOCAL_AI_TOOL'].includes(e.code))return blocked('LOCAL_AI_INCOMPATIBLE');
    throw e;
  }finally{
    try{await lock?.release();}
    finally{if(dirname(resolve(cwd))===root)await rm(cwd,{recursive:true,force:true,maxRetries:3});}
  }
}
export function createGoogleChecks({acquire=lockFile,settings=preferences,command=execute,connect=runIsolated}={}){
  return {
    verify:input=>status(input,{acquire,settings,command,connect}),
    async verifyPlan(session,model,runtime){
      if(!isolatedPolicy(runtime))return false;
      const extraCredits=creditState(await settings(),session);
      if(extraCredits!==false)throw creditsError(extraCredits);
      return googlePlan(session)?.models.some(m=>m.id===model)===true;
    }
  };
}
export const officialClients=Object.freeze({allowedKinds:Object.freeze(['antigravity']),discover,verifyFile,lockFile,...createGoogleChecks()});
