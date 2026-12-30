import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Dropbox,request } from '../sync/clients.mjs';

export function project(sql,agenda,speakers){
  if(sql.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('Invalid snapshot');
  const conversations=sql.prepare('SELECT * FROM records ORDER BY id').all().map(r=>({
    id:r.id,title:r.title,recorded:r.recorded,duration:r.duration,audioPath:r.audio,
    summary:r.summary,segmentsJson:r.segments,suggestionsJson:r.suggestions??null,sourceStamp:r.stamp
  }));
  if(!conversations.length || conversations.some(r=>!Array.isArray(JSON.parse(r.segmentsJson))))throw Error('Invalid archive');
  const tasks=agenda.tasks.map((t,position)=>({
    id:t.id,title:t.text,description:t.description??'',status:t.status??(t.done?'Completed':'Not started'),
    source:t.source||null,createdAt:t.createdAt??null,completedAt:t.completedAt??null,position
  }));
  const names=Object.entries(speakers.names).flatMap(([conversationId,labels])=>
    Object.entries(labels).map(([label,name])=>({conversationId,label,name})));
  return {Conversation:conversations,AgendaTask:tasks,Speaker:names};
}

export async function stage(tables,query){
  const digest=createHash('sha256').update(JSON.stringify(tables)).digest('hex');
  const previous=await query("SELECT digest FROM ImportState WHERE id='snapshot'");
  if(previous.length && previous[0].digest!==digest)throw Error('Staging already contains another snapshot');
  for(const [table,rows] of Object.entries(tables)){
    if(!previous.length)for(const row of rows){
      const keys=Object.keys(row);
      await query('INSERT INTO '+table+' ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+') ON CONFLICT DO NOTHING',Object.values(row));
    }
    const count=await query('SELECT count(*) AS n FROM '+table);
    if(count[0].n!==rows.length)throw Error('Count mismatch');
    for(const row of rows){
      const where=Object.keys(row).map(k=>k+' IS ?').join(' AND ');
      const matches=await query('SELECT 1 AS ok FROM '+table+' WHERE '+where,Object.values(row));
      if(matches.length!==1)throw Error('Content mismatch');
    }
  }
  if(!previous.length)await query("INSERT INTO ImportState VALUES ('snapshot',?,?)",[digest,new Date().toISOString()]);
}

async function main(){
  const {CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:token}=process.env;
  if(!token||!/^[a-f0-9]{32}$/.test(account))throw Error('Missing credentials');
  const dir=await mkdtemp(join(tmpdir(),'personal-stage-'));
  try{
    const db=await Dropbox.connect(process.env);
    const path='/Library/pocket.sqlite';
    const meta=await db.lookup(path);
    if(!meta?.rev||meta.size>80_000_000)throw Error('Snapshot size');
    const res=await request('Dropbox','https://content.dropboxapi.com/2/files/download',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+db.token,'Dropbox-API-Arg':JSON.stringify({path:'rev:'+meta.rev})}},db.options);
    const file=join(dir,'snapshot.sqlite');
    await writeFile(file,new Uint8Array(await res.arrayBuffer()),{mode:0o600});
    const sql=new DatabaseSync(file,{readOnly:true});
    let tables;
    try{
      sql.exec('PRAGMA trusted_schema=OFF');
      tables=project(sql,await db.readJSON('/Library/agenda.json')??{tasks:[]},await db.readJSON('/Library/speakers.json')??{names:{}});
    }finally{sql.close()}
    if(JSON.stringify(tables).length>80_000_000||Object.values(tables).some(rows=>rows.length>3000||rows.some(r=>Buffer.byteLength(JSON.stringify(r))>1_800_000)))throw Error('Free staging safety limit');
    async function api(suffix,body){
      const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database'+suffix,{
        method:body?'POST':'GET',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:body&&JSON.stringify(body)
      });
      const reply=await r.json();
      if(!r.ok||!reply.success)throw Error('D1 request failed');
      return reply.result;
    }
    const name='personal-staging';
    const target=(await api('?name='+name)).find(d=>d.name===name)??await api('',{name,primary_location_hint:'weur'});
    if(target.name!==name||!target.uuid)throw Error('Wrong database');
    const query=async(sql,params=[])=>{
      const [r]=await api('/'+target.uuid+'/query',{sql,params});
      if(!r?.success)throw Error('SQL failure');
      return r.results;
    };
    const schema=await readFile(new URL('./migrations/0001.sql',import.meta.url),'utf8');
    for(const stmt of schema.replace(/^--.*$/gm,'').split(';').filter(x=>x.trim()))
      await query(stmt.replace(/CREATE (TABLE|INDEX) /,'CREATE $1 IF NOT EXISTS '));
    await stage(tables,query);
    const cfg=JSON.parse(await readFile('wrangler.jsonc','utf8'));
    cfg.d1_databases[0].database_id=target.uuid;
    await writeFile('staging.json',JSON.stringify(cfg));
    console.log('Staging snapshot verified');
  }finally{await rm(dir,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(()=>{console.error('Staging stopped. Check permissions, input limits and snapshot consistency.');process.exitCode=1});
