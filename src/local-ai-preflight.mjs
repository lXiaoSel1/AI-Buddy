import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {isolatedEnvironment} from './local-ai-process.mjs';
import {eligibility,freshUntil,modelCatalog} from './local-ai-capabilities.mjs';

export async function fileDigest(path,marker){
  const stat=await lstat(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>1024**3||
     await realpath(path)!==resolve(path))return null;
  const hash=createHash('sha256');
  let tail=Buffer.alloc(0),found=!marker;
  for await(const chunk of createReadStream(path,{highWaterMark:1024*1024})){
    hash.update(chunk);
    if(!found){
      found=chunk.includes(marker)||Buffer.concat([tail,chunk.subarray(0,marker.length)]).includes(marker);
      tail=chunk.subarray(-marker.length);
    }
  }
  return found?hash.digest('hex'):null;
}
export async function matches(path,stamp){
  return typeof stamp==='string'&&await fileDigest(path)===stamp;
}

function loginEnd(input){
  // An unknown end date imposes no extension to a separate short-lived proof.
  if(input==null)return 8.64e15;
  if(typeof input==='string'){
    if(!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/.test(input))return 0;
    const end=Date.parse(input);
    return freshUntil(end)&&new Date(end).toISOString().slice(0,19)===input.slice(0,19)?end:0;
  }
  return freshUntil(input)?input:0;
}

function supportsUsage(version){
  const parts=/^(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  if(!parts)return false;
  const [major,minor,patch]=parts.slice(1).map(Number);
  return major>1||major===1&&(minor>5||minor===5&&patch>=22);
}

function approvedEvidence(base,plan,pin){
  if(!plan||!freshUntil(plan.expiresAt)||['kind','version','sha256'].some(k=>plan[k]!==pin[k]))
    return {...base,loggedIn:true};
  return {...base,loggedIn:plan.loggedIn!==false,expiresAt:Math.min(base.expiresAt,plan.expiresAt),
    route:plan.route,accountRef:plan.accountRef,serviceAvailable:plan.serviceAvailable,
    extraCredits:plan.extraCredits,quotaAvailable:plan.quotaAvailable,quotaResetAt:plan.quotaResetAt,
    toolIsolation:plan.toolIsolation,integrationApproved:plan.integrationApproved,models:modelCatalog(plan),
    sessionResume:plan.sessionResume===true,usageReporting:plan.usageReporting===true};
}

async function confirmUsage(evidence,model,pin,command){
  if(evidence.quotaAvailable===false)return evidence;
  const unknown={...evidence,quotaAvailable:null,quotaResetAt:null};
  const {kind,version}=evidence;
  if(!supportsUsage(version)||typeof pin.decodeUsage!=='function'||
      !eligibility({kind,model},evidence).subscriptionEligible)return unknown;
  try{
    const result=await command(['usage','--json']);
    // There is no assumed generic vendor JSON format. The approved build
    // owns a decoder and must match the same opaque account and model.
    const quota=await pin.decodeUsage(JSON.parse(result.stdout));
    if(!quota||quota.accountRef!==evidence.accountRef||quota.model!==model||
       typeof quota.available!=='boolean'||!freshUntil(quota.expiresAt))return unknown;
    return {...evidence,quotaAvailable:quota.available,quotaModel:model,
      quotaResetAt:freshUntil(quota.resetAt)?quota.resetAt:null,
      expiresAt:Math.min(evidence.expiresAt,quota.expiresAt)};
  }catch{return unknown}
}

// Only the host can approve an exact build and supply billing evidence.
// A discovered executable, a signed-in process or a renderer setting cannot approve a route.
export function officialStatusCheck({approvedProgram,checkPlan,execFileImpl=promisify(execFile)}={}){
  return async({kind,file,model})=>{
    const claude=kind==='claude-code';
    if(typeof approvedProgram!=='function'||typeof checkPlan!=='function'||!file?.installed||!file.version||!file.path||
      !claude&&kind!=='antigravity'||basename(file.path).toLowerCase()!==(claude?'claude.exe':'agy.exe'))return null;
    let cwd;
    const root=resolve(tmpdir());
    try{
      const pin={...await approvedProgram({kind,version:file.version})};
      if(pin.kind!==kind||pin.version!==file.version||!/^[0-9a-f]{64}$/.test(pin.sha256))return null;
      cwd=await mkdtemp(join(root,'buddy-status-'));
      const command=async args=>{
        if(!await matches(file.path,pin.sha256))throw Error('unverified runtime');
        return execFileImpl(file.path,args,{cwd,env:isolatedEnvironment(cwd),shell:false,
          windowsHide:true,timeout:8000,maxBuffer:128*1024,encoding:'utf8'});
      };
      const result=await command(claude?['auth','status']:['login','--status'])
        .catch(e=>e?.code===1&&!e.signal&&!e.killed?null:Promise.reject(e));
      const base={kind,version:file.version,officialRuntime:true,supportedVersion:true,expiresAt:Date.now()+60000};
      if(!result)return {...base,loggedIn:false};
      if(claude){
        const auth=JSON.parse(result.stdout);
        if(auth?.loggedIn===false||auth?.authMethod==='none')return {...base,loggedIn:false};
        if(auth?.loggedIn!==true)return null;
        if(auth.authMethod!=='claude.ai')return {...base,loggedIn:true,route:'unsupported'};
        const end=loginEnd(auth.loginExpiresAt);
        if(!end)return {...base,loggedIn:false};
        base.expiresAt=Math.min(base.expiresAt,end);
      }
      // Discard stdout, stderr, account names and configuration directories.
      // A successful 'agy login --status' alone says nothing about an API key or the plan.
      const plan=await checkPlan({kind,version:file.version,sha256:pin.sha256});
      const evidence=approvedEvidence(base,plan,pin);
      const checked=claude?evidence:await confirmUsage(evidence,model,pin,command);
      return await matches(file.path,pin.sha256)?checked:null;
    }catch{return null}
    finally{if(cwd&&dirname(cwd)===root)await rm(cwd,{recursive:true,force:true,maxRetries:3,retryDelay:50});}
  };
}
