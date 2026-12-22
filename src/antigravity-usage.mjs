import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {basename} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {setImmediate} from 'node:timers/promises';

export const antigravityPending='反重力正在写入，稍后自动重试';
const incompatible='反重力用量记录格式不兼容';
const digest=value=>createHash('sha256').update(value).digest('hex');
export const isAntigravityDb=path=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.db$/i.test(basename(path));

// readOnly by itself can create -wal and -shm. Immutable ignores the WAL,
// so defer non-checkpointed files and discard a scan if its source changed.
export async function antigravityStamp(path){
 if(!isAntigravityDb(path))throw Error(incompatible);
 const stat=await lstat(path,{bigint:true});
 if(!stat.isFile())throw Error(incompatible);
 for(const suffix of ['-wal','-journal']){
  const side=await lstat(path+suffix).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(side&&(!side.isFile()||side.size))return null;
 }
 return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

// gen_metadata.data can contain prompts and headers. Read wire tags and
// lengths via SQLite slices and jump over every unselected payload in place.
class BadRecord extends Error {}
function range(statement,index,size){
 const read=(start,length)=>{
  const part=statement.get(start+1,length,index)?.part;
  if(!(part instanceof Uint8Array)||part.length!==length)throw new BadRecord();
  return part;
 };
 return {start:0,end:size,read};
}
function integer(cursor){
 let value=0;
 for(let i=0;i<10&&cursor.start<cursor.end;i++){
  const byte=cursor.read(cursor.start++,1)[0];
  value+=(byte&127)*128**i;
  if(byte<128)return value;
 }
 throw new BadRecord();
}
function fields(message,wanted,firstOnly=false){
 const result={};
 if(!message)return result;
 const cursor={...message};
 let count=0;
 while(cursor.start<cursor.end){
  const key=integer(cursor),tag=Math.floor(key/8),wire=key%8;
  if(!tag||tag>0x1fffffff||++count>4096)throw new BadRecord();
  let value;
  if(wire===0)value=integer(cursor);
  else if(wire===2){
   const length=integer(cursor);
   value={...cursor,end:cursor.start+length};
   cursor.start+=length;
  }else if(wire===1||wire===5)cursor.start+=wire===1?8:4;
  else throw new BadRecord();
  if(cursor.start>cursor.end)throw new BadRecord();
  if(wanted.includes(tag)){
   if(value===undefined)throw new BadRecord();
   result[tag]??=value;
   if(firstOnly)break;
  }
 }
 return result;
}
function bytes(part,limit){
 if(!part||typeof part!=='object')return;
 const length=part.end-part.start;
 if(length>0&&length<=limit)return part.read(part.start,length);
}
function timeOf(part){
 if(!part||typeof part!=='object')return null;
 const {1:seconds,2:nanos=0}=fields(part,[1,2]);
 if(!Number.isInteger(seconds)||seconds<1200000000||seconds>4400000000||
    !Number.isInteger(nanos)||nanos<0||nanos>=1e9)return null;
 return new Date(seconds*1000+Math.floor(nanos/1e6)).toISOString();
}
function schema(db,table,column){
 const tableInfo=db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?").get(table);
 if(!tableInfo)return false;
 if(tableInfo.type!=='table'||db.prepare("SELECT count(*) AS n FROM pragma_table_xinfo(?) WHERE name IN ('idx',?) AND hidden=0").get(table,column).n!==2)throw Error(incompatible);
 return true;
}
function stepReader(db){
 if(!schema(db,'steps','metadata'))return ()=>null;
 const length=db.prepare("SELECT length(metadata) AS size FROM steps WHERE idx=? AND typeof(metadata)='blob'");
 const statement=db.prepare('SELECT substr(metadata,?,?) AS part FROM steps WHERE idx=?');
 return packed=>{
  if(packed==null)return null;
  const step=typeof packed==='number'?packed:integer({...packed});
  if(!Number.isSafeInteger(step))return null;
  const size=length.get(step)?.size;
  if(!size||size>524288)return null;
  return timeOf(fields(range(statement,step,size),[1],true)[1]);
 };
}
function decode(record,index,sessionId,stepTime){
 const generator=fields(record,[1,2]);
 const chat=fields(generator[1],[4,9,21]);
 if(!chat[4]||typeof chat[4]!=='object')throw new BadRecord();
 // ChatModelMetadata.4 = ModelUsageStats. Output already includes
 // reasoning. Cache reads/writes, when present, are additional input.
 const stats=fields(chat[4],[2,3,4,5,7,9,11]);
 const usage={input:stats[2],output:stats[3],cacheWrite:stats[4],cacheRead:stats[5],reasoning:stats[9]};
 for(const value of Object.values(usage))if(value!==undefined&&(!Number.isInteger(value)||value>0xffffffff))throw new BadRecord();
 const label=Buffer.from(bytes(chat[21],96)??[]).toString();
 const model=/^[A-Za-z\d_.:/+() -]{1,96}$/.test(label)?label:'';
 const timestamp=timeOf(fields(chat[9],[4],true)[4])??stepTime(generator[2]);
 const id=bytes(stats[11],512)??bytes(stats[7],512);
 const requestId=digest(id??[sessionId,index,timestamp].join(':'));
 return {sessionId,requestId,timestamp,model,usage};
}

export async function* antigravityRecords(path,stop=()=>false){
 const stamp=await antigravityStamp(path);
 if(!stamp){yield {deferred:true};return;}
 const sessionId=digest(basename(path).toLowerCase()),rows=[];
 let db;
 try{
  db=new DatabaseSync(pathToFileURL(path).href+'?mode=ro&immutable=1',{readOnly:true,allowExtension:false,timeout:100});
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;');
  if(!schema(db,'gen_metadata','data'))throw Error(incompatible);
  const data=db.prepare('SELECT substr(data,?,?) AS part FROM gen_metadata WHERE idx=?');
  const stepTime=stepReader(db);
  for(const {idx,size} of db.prepare("SELECT idx,CASE WHEN typeof(data)='blob' THEN length(data) END AS size FROM gen_metadata").iterate()){
   if(rows.length%32===0){await setImmediate();if(stop())return;}
   try{
    if(!Number.isSafeInteger(idx)||idx<0||!size||size>4194304)throw new BadRecord();
    const row=decode(range(data,idx,size),idx,sessionId,stepTime);
    rows.push({row,index:idx});
   }catch(error){
    if(!(error instanceof BadRecord))throw error;
    rows.push({invalid:true});
   }
  }
 }catch{
  if(stamp===await antigravityStamp(path))throw Error(incompatible);
  yield {deferred:true};return;
 }finally{db?.close();}
 if(stamp!==await antigravityStamp(path)){yield {deferred:true};return;}
 yield* rows;
}
