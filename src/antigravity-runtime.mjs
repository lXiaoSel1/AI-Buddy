import {execFile,spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {fileDigest,matches} from './local-ai-preflight.mjs';
import {isolatedEnvironment} from './local-ai-process.mjs';
import {policyArguments} from './antigravity-acp-provider.mjs';

const run=promisify(execFile);
const opts={shell:false,windowsHide:true,encoding:'utf8',maxBuffer:128*1024,timeout:8000};
// Check the signer and digest under one read lock. No path is evaluated as PowerShell code.
const signatureScript=[
  "$ErrorActionPreference='Stop'",
  '$p=$env:AI_BUDDY_AGY_CANDIDATE',
  "$f=[IO.File]::Open($p,'Open','Read','Read')",
  'try {',
  '  $s=Get-AuthenticodeSignature -LiteralPath $p',
  "  if($s.Status -ne 'Valid' -or $s.SignatureType -ne 'Authenticode' -or",
  "     $s.SignerCertificate.Subject -notmatch '(?:^|, )CN=Google LLC(?:,|$)' -or",
  "     $s.SignerCertificate.Subject -notmatch '(?:^|, )O=Google LLC(?:,|$)'){exit 1}",
  '  [Console]::WriteLine((Get-FileHash -InputStream $f -Algorithm SHA256).Hash)',
  '  [Console]::Out.Flush()',
  '  [void][Console]::ReadLine()',
  '} finally {$f.Dispose()}'
].join('\n');
function offlineEnvironment(cwd){
  return {...isolatedEnvironment(cwd,'antigravity'),HOME:cwd,USERPROFILE:cwd,LOCALAPPDATA:cwd,APPDATA:cwd,NO_COLOR:'1'};
}
// Keep the Windows read handle until the checked image has actually been
// started. EOF releases it even if the host exits during the handshake.
async function lockGoogleFile(path,cwd){
  if(process.platform!=='win32'||!/^[a-z]:\\/i.test(path))return null;
  const system=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0');
  const child=spawn(join(system,'powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',signatureScript],
    {shell:false,windowsHide:true,cwd,stdio:['pipe','pipe','ignore'],
      env:{...offlineEnvironment(cwd),PSModulePath:join(system,'Modules'),AI_BUDDY_AGY_CANDIDATE:path}});
  let closed=false,output='';
  const alive=()=>!closed&&!child.killed&&child.exitCode===null&&child.signalCode===null;
  const ready=Promise.withResolvers(),done=Promise.withResolvers();
  const stop=()=>{closed=true;ready.resolve(null);};
  child.once('error',stop);
  child.once('close',()=>{stop();done.resolve()});
  child.stdin.on('error',stop);
  child.stdout.on('error',stop).setEncoding('utf8').on('data',chunk=>{
    output+=chunk;
    if(output.length>68){stop();child.kill();}
    else if(output.includes('\n'))ready.resolve(/^[a-f0-9]{64}$/i.test(output.trim())?output.trim().toLowerCase():null);
  });
  const timeout=setTimeout(()=>{stop();child.kill()},15000);
  const sha256=await ready.promise;
  clearTimeout(timeout);
  const release=async()=>{
    closed=true;
    child.stdin.end();
    const force=setTimeout(()=>child.kill(),1000);
    try{await done.promise}finally{clearTimeout(force)}
  };
  if(!sha256||!alive()){await release();return null;}
  return {sha256,alive,release};
}
const requirements=[
  [['--help'],['--settings','acp','login','usage']],
  [[...policyArguments(),'--help'],['--process-per-session','--agent','--sandbox','--include-default-customizations']],
  [['login','--help'],['--status']],
  [['usage','--help'],['--json']]
];
export function createAgyInspector({acquire=lockGoogleFile,execute=run}={}){
  // A proof belongs only to this host instance. Never cache a login, a plan or a quota here.
  const trusted=new WeakSet();
  let cached;
  function known(file,kind){
    const proof=file?.clientProof;
    return kind==='antigravity'&&file?.officialPin===true&&trusted.has(proof)&&
      proof.path===file.path&&proof.version===file.version&&proof.expiresAt>Date.now();
  }
  async function verifyFile(file,kind){
    return known(file,kind)&&await matches(file.path,file.clientProof.sha256).catch(()=>false);
  }
  async function lockFile(file,kind,cwd){
    if(!known(file,kind))return null;
    const lock=await acquire(file.path,cwd);
    if(lock?.sha256===file.clientProof.sha256&&lock.alive())return lock;
    await lock?.release();
    return null;
  }
  async function inspect(file){
    if(!file.installed)return file;
    const {path}=file;
    const root=resolve(tmpdir());
    let version=null,issue='LOCAL_AI_SIGNATURE',cwd,lock;
    const failed=()=>({...file,officialPin:false,version,issue});
    const success=proof=>({...file,officialPin:true,version:proof.version,clientProof:proof});
    try{
      if(basename(path).toLowerCase()!=='agy.exe')return failed();
      // Distinguish agy from a renamed Google application before launching even --version.
      const sha256=await fileDigest(path,'AGY_CLI_DISABLE_AUTO_UPDATE');
      if(!sha256)return failed();
      if(cached?.path===path&&cached.sha256===sha256&&cached.expiresAt>Date.now())return success(cached);
      cwd=await mkdtemp(join(root,'buddy-agy-'));
      const env=offlineEnvironment(cwd);
      lock=await acquire(path,cwd);
      if(lock?.sha256!==sha256)return failed();
      const probe=async args=>{
        issue='LOCAL_AI_CHANGED';
        if(!lock.alive())throw Error('client changed');
        issue='LOCAL_AI_INCOMPATIBLE';
        const {stdout,stderr}=await execute(path,args,{...opts,cwd,env});
        return (stdout+'\n'+stderr).replace(/\x1b\[[0-9;]*m/g,'').trim();
      };
      const raw=await probe(['--version']);
      issue='LOCAL_AI_CHANGED';
      if(!await matches(path,sha256))return failed();
      issue='LOCAL_AI_INCOMPATIBLE';
      version=/^(?:agy(?:\.exe)?\s+)?v?(\d{1,6}\.\d{1,6}\.\d{1,6}(?:\.\d{1,6})?)$/i.exec(raw)?.[1]??null;
      if(!version)return failed();
      for(const [args,required] of requirements){
        const help=await probe(args);
        const names=new Set(help.split(/\r?\n/).map(line=>line.trim().split(/[\s=]/,1)[0]));
        if(!required.every(name=>names.has(name)))return failed();
      }
      // --help alone is insufficient. Fail closed if a CLI silently ignores
      // a safety setting. No login, model session or prompt in these probes.
      for(const key of ['useG1Credits','allowNonWorkspaceAccess','permissions']){
        const args=policyArguments();
        args[1]=JSON.stringify({[key]:'invalid'});
        try{await probe([...args,'--help']);return failed();}
        catch(e){
          if(e.code!==1||e.killed||e.signal||!String(e.stderr).includes(key))return failed();
        }
      }
      issue='LOCAL_AI_CHANGED';
      if(!await matches(path,sha256)||!lock.alive())return failed();
      cached=Object.freeze({path,sha256,version,policyChecked:true,expiresAt:Date.now()+300000});
      trusted.add(cached);
      return success(cached);
    }catch{return failed();}
    finally{
      try{await lock?.release();}
      finally{if(cwd&&dirname(resolve(cwd))===root)await rm(cwd,{recursive:true,force:true,maxRetries:3});}
    }
  }
  return {inspect,verifyFile,lockFile};
}
