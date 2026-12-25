import {open,lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {win32} from 'node:path';

function paths({kind,executable},{home,appData,path}){
  if(executable)return [executable];
  const claude=kind==='claude-code';
  const dirs=[win32.join(home,'.local','bin'),
    ...(!claude?[win32.join(home,'.antigravity','bin')]:[]),
    ...(appData&&!claude?[win32.join(appData,'agy','bin')]:[]),
    ...(appData?[win32.join(appData,'Programs',claude?'Claude':'Antigravity')]:[]),
    ...path.split(';').slice(0,128)];
  return [...new Set(dirs.filter(dir=>/^[a-z]:[\\/]/i.test(dir)).map(dir=>win32.join(dir,claude?'claude.exe':'agy.exe')))];
}

// Bounded, read-only Windows VERSIONINFO resource check. Never run a candidate for discovery.
// A file version is only a display hint. It is not evidence of origin, account or charges.
async function fileVersion(path){
  const file=await open(path,'r');
  try{
    const read=async(pos,len)=>{
      const buffer=Buffer.alloc(len);
      if((await file.read(buffer,0,len,pos)).bytesRead!==len)throw Error('short read');
      return buffer;
    };
    const dos=await read(0,64);
    if(dos.readUInt16LE(0)!==0x5a4d)return null;
    const peOffset=dos.readUInt32LE(60),pe=await read(peOffset,24);
    if(pe.readUInt32LE(0)!==0x4550||pe.readUInt16LE(6)>96)return null;
    const sections=await read(peOffset+24+pe.readUInt16LE(20),pe.readUInt16LE(6)*40);
    for(let i=0;i<sections.length;i+=40){
      if(sections.toString('ascii',i,i+5)!=='.rsrc')continue;
      const data=await read(sections.readUInt32LE(i+20),Math.min(4*1024*1024,sections.readUInt32LE(i+16)));
      const idx=data.indexOf(Buffer.from('VS_VERSION_INFO\0','utf16le'));
      if(idx<0)return null;
      const pos=(idx+32+3)&~3;
      if(data.readUInt32LE(pos)!==0xfeef04bd)return null;
      return [10,8,14,12].map(n=>data.readUInt16LE(pos+n)).join('.');
    }
  }finally{await file.close();}
  return null;
}

async function examine(candidate){
  if(!/^[a-z]:[\\/]/i.test(candidate))return null;
  try{
    const metadata=await lstat(candidate);
    if(!metadata.isFile()||metadata.isSymbolicLink())return null;
    const path=await realpath(candidate);
    if(path.toLowerCase()!==win32.resolve(candidate).toLowerCase())return null;
    return {installed:true,path,version:await fileVersion(path).catch(()=>null)};
  }catch{return null;}
}

export async function discoverLocal(profile,{home=homedir(),appData=process.env.LOCALAPPDATA,path=process.env.PATH??''}={}){
  const missing={installed:false,version:null};
  if(process.platform!=='win32')return missing;
  const gui=profile.kind==='antigravity'&&appData?await examine(win32.join(appData,'Programs','Antigravity','Antigravity.exe')):null;
  const desktop=profile.kind==='antigravity'?{desktopInstalled:!!gui,desktopVersion:gui?.version??null}:{};
  for(const candidate of paths(profile,{home,appData,path})){
    const program=await examine(candidate);
    if(program)return {...program,...desktop};
  }
  return {...missing,...desktop};
}
