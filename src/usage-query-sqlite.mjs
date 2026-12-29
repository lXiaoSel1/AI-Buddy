import {currentModelVendor} from './token-types.mjs';
import {UsageQuery,normalizedRequest,dateInZone,emptyAggregate,addUsage} from './usage-query.mjs';
import {UsageRewardOutbox} from './usage-reward-outbox.mjs';
import {readUsageContribution} from './usage-historical-input.mjs';
const fields=['input','output','cacheRead','cacheWrite','reasoning','total'];
const dims=['tool','provider','modelVendor','model','workspace','sourceId','purpose','sessionId'];
export class SqlUsageQuery extends UsageQuery {
 constructor(repository,identityResolver){
  super(identityResolver);this.repository=repository;this.db=repository.db;
  this.db.exec(`CREATE TABLE IF NOT EXISTS usage_contributions(seq INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT UNIQUE NOT NULL,grp TEXT NOT NULL,value TEXT NOT NULL,tool TEXT,provider TEXT,modelVendor TEXT,model TEXT,workspace TEXT,sourceId TEXT,purpose TEXT,sessionId TEXT,timestamp TEXT,search TEXT,input REAL,output REAL,cacheRead REAL,cacheWrite REAL,reasoning REAL,total REAL,requests REAL);
   CREATE INDEX IF NOT EXISTS contributions_group ON usage_contributions(grp);
   CREATE INDEX IF NOT EXISTS contributions_time ON usage_contributions(timestamp,tool,sessionId);
   CREATE INDEX IF NOT EXISTS contributions_session ON usage_contributions(tool,sessionId,timestamp);`);
  this.db.function('buddy_day',{deterministic:true},(time,zone)=>dateInZone(time,zone));
  this.db.function('buddy_vendor',{deterministic:true},currentModelVendor);
  const self=this;this.rows={*values(){for(const r of self.db.prepare('SELECT value FROM usage_contributions ORDER BY seq').iterate())yield readUsageContribution(r.value);},get size(){return self.db.prepare('SELECT COUNT(*) AS n FROM usage_contributions').get().n;}};
  this.groups=null;
  // Only dimension counts are retained, never one key or payload per request.
  const index=repository.meta('queryDimensions');
  if(index){for(const[k,entries]of Object.entries(index.facets))this.facets[k]=new Map(entries);this.priceIdentities=new Map(index.prices);}
  else{
   for(const dim of dims.filter(d=>d!=='sessionId'))for(const r of this.db.prepare(`SELECT ${dim} AS value,COUNT(*) AS n FROM usage_contributions WHERE ${dim} IS NOT NULL AND ${dim}<>'' GROUP BY ${dim}`).iterate())this.facets[dim].set(r.value,r.n);
   for(const r of this.db.prepare(`SELECT value,COUNT(*) AS count FROM usage_contributions GROUP BY json_extract(value,'$.serviceProvider'),model,modelVendor,json_extract(value,'$.billingRoute')`).iterate()){const row=JSON.parse(r.value),identity=Object.fromEntries(['serviceProvider','model','modelVendor','billingRoute'].map(k=>[k,row[k]]));this.priceIdentities.set(JSON.stringify(identity),{...identity,count:r.count});}
  }
  // Re-key the compact dimension counts, leaving old SQLite contributions untouched.
  for(const [key,entry] of [...this.priceIdentities]){
   const vendor=currentModelVendor(entry.modelVendor,entry.model);
   if(vendor===entry.modelVendor)continue;
   const {count,...identity}=entry;
   identity.modelVendor=vendor;
   const id=JSON.stringify(identity),facets=this.facets.modelVendor;
   this.priceIdentities.delete(key);
   this.priceIdentities.set(id,{...identity,count:count+(this.priceIdentities.get(id)?.count||0)});
   const rest=(facets.get(entry.modelVendor)||0)-count;
   if(rest>0)facets.set(entry.modelVendor,rest);
   else facets.delete(entry.modelVendor);
   facets.set(vendor,(facets.get(vendor)||0)+count);
  }
  this.insert=this.db.prepare(`INSERT INTO usage_contributions(key,grp,value,${dims.join(',')},timestamp,search,${fields.join(',')},requests) VALUES(${Array(20).fill('?').join(',')}) ON CONFLICT(key) DO UPDATE SET ${['grp','value',...dims,'timestamp','search',...fields,'requests'].map(k=>k+'=excluded.'+k).join(',')}`);
  this.db.exec('CREATE TEMP TABLE IF NOT EXISTS contribution_seen(key TEXT PRIMARY KEY)');
  this.rewardOutbox=new UsageRewardOutbox(repository);
 }
 saveIndex(){if(!this.dimensionsDirty&&this.repository.meta('queryDimensions'))return;this.repository.meta('queryDimensions',{facets:Object.fromEntries(Object.entries(this.facets).filter(([k])=>k!=='sessionId').map(([k,m])=>[k,[...m]])),prices:[...this.priceIdentities]});this.dimensionsDirty=false;}
 restoreIndex(){this.cache.clear();for(const map of Object.values(this.facets))map.clear();this.priceIdentities.clear();for(const r of this.rows.values())this.facet(r,1);this.dimensionsDirty=true;}
 facet(r,sign){const old=this.facets.sessionId;this.facets.sessionId={get(){return 0;},set(){},delete(){}};try{super.facet(r,sign);}finally{this.facets.sessionId=old;}}
 applyGroupDelta(id,{upserts,removedKeys=[]}){return this.replaceGroup(id,upserts,{partial:true,removedKeys});}
 replaceGroup(id,rows,{partial=false,removedKeys=[]}={}){
  let count=0;
  try{this.repository.transaction(()=>{
   if(!partial)this.db.exec('DELETE FROM contribution_seen');
   const seen=this.db.prepare('INSERT INTO contribution_seen VALUES(?)'),prior=this.db.prepare('SELECT value,grp FROM usage_contributions WHERE key=?');
   const fold=(r,sign)=>{this.facet(r,sign);for(const c of this.cache.values())this.fold(c,r,sign);};
   let i=0;for(const source of rows){const r={...normalizedRequest(source,this.identityResolver(source)),key:id+':'+(source.requestId||i++)},value=JSON.stringify(r),old=prior.get(r.key);
    if(!partial)seen.run(r.key);if(old&&old.grp!==id)throw Error('Contribution key belongs to another group');if(old?.value===value)continue;
    if(old)fold(readUsageContribution(old.value),-1);
    const d={...r,provider:r.serviceProvider,workspace:r.workspace||'未记录项目'};
    this.insert.run(r.key,id,value,...dims.map(k=>d[k]??null),r.timestamp,[r.model,r.workspace,r.sessionId].join(' ').toLowerCase(),...fields.map(k=>r.usage[k]??null),r.usage.requests??1);
    this.rewardOutbox.observe(r,{live:this.rewardLive?.(r)===true});fold(r,1);count++;
   }
   if(partial){for(const key of removedKeys){const old=prior.get(key);if(old&&old.grp===id){fold(readUsageContribution(old.value),-1);this.db.prepare('DELETE FROM usage_contributions WHERE key=? AND grp=?').run(key,id);count++;}}}
   else{const missing='grp=? AND NOT EXISTS(SELECT 1 FROM contribution_seen s WHERE s.key=usage_contributions.key)';
   for(const item of this.db.prepare('SELECT value FROM usage_contributions WHERE '+missing).iterate(id)){fold(readUsageContribution(item.value),-1);count++;}
   this.db.prepare('DELETE FROM usage_contributions WHERE '+missing).run(id);}
   if(count)this.db.prepare("DELETE FROM meta WHERE key='queryDimensions'").run();
  });}catch(e){this.restoreIndex();throw e;}
  if(!count)return;
  this.revision++;this.incrementalUpdates+=count;for(const c of this.cache.values())c.result=null;this.dimensionsDirty=true;
 }
 filter(c){
  const conditions=[],params=[];
  const shift=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString();};
  // Coarse UTC bounds use the time index; exact local-day filtering handles DST.
  if(c.range.from){conditions.push('timestamp>=?');params.push(shift(c.range.from,-1));}
  if(c.range.to){conditions.push('timestamp<?');params.push(shift(c.range.to,2));}
  if(c.range.from){conditions.push('buddy_day(timestamp,?)>=?');params.push(c.zone,c.range.from);}
  if(c.range.to){conditions.push('buddy_day(timestamp,?)<=?');params.push(c.zone,c.range.to);}
  for(const k of dims)if(c.options[k]&&c.options[k]!=='all'){const column=k==='modelVendor'?"CASE WHEN modelVendor IN ('unknown','volcengine') THEN buddy_vendor(modelVendor,model) ELSE modelVendor END":k;
   conditions.push(column+'=?');params.push(c.options[k]);}
  if(c.options.search){conditions.push('instr(search,?)>0');params.push(c.options.search.toLowerCase());}
  const where=conditions.length?'WHERE '+conditions.join(' AND '):'';
  return {where,params};
 }
 *rowsForContext(c){const{where,params}=this.filter(c);for(const r of this.db.prepare(`SELECT value FROM usage_contributions ${where} ORDER BY seq`).iterate(...params))yield readUsageContribution(r.value);}
 sessionPage(c,page,pageSize){
  const signature=this.revision+':'+page+':'+pageSize;
  if(c.pageResult?.signature===signature)return c.pageResult.value;
  this.sessionQueries=(this.sessionQueries||0)+1;
  const{where,params}=this.filter(c);
  const totalSessions=this.db.prepare(`SELECT COUNT(*) AS n FROM (SELECT tool,sessionId FROM usage_contributions ${where} GROUP BY tool,sessionId)`).get(...params).n;
  const sql=`SELECT tool,sessionId,MAX(timestamp) AS lastActivity,MIN(seq) AS position FROM usage_contributions ${where} GROUP BY tool,sessionId ORDER BY lastActivity DESC,position LIMIT ? OFFSET ?`;
  const sessions=[];
  // Keep sorting in SQLite, then stream only the indexed sessions on this page
  // through the same reader and accumulator as the overview and exports.
  const match=where?where+' AND tool=? AND sessionId=?':'WHERE tool=? AND sessionId=?';
  const details=this.db.prepare(`SELECT seq,value FROM usage_contributions ${match}`);
  for(const r of this.db.prepare(sql).iterate(...params,pageSize,(page-1)*pageSize)){
   const usage=emptyAggregate();
   let workspace,model,serviceProvider,lastSeq=-1;
   for(const item of details.iterate(...params,r.tool,r.sessionId)){
    const row=readUsageContribution(item.value);
    addUsage(usage,row.usage);
    if(item.seq===r.position)workspace=row.workspace??undefined;
    if(row.timestamp===r.lastActivity&&item.seq>lastSeq){
     lastSeq=item.seq;model=row.model;serviceProvider=row.serviceProvider;
    }
   }
   sessions.push({key:r.tool+':'+r.sessionId,tool:r.tool,sessionId:r.sessionId,workspace,model,serviceProvider,usage,lastActivity:r.lastActivity});
  }
  const value={totalSessions,sessions};c.pageResult={signature,value};return value;
 }
}
