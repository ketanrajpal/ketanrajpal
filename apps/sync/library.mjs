import {meetingNotes} from './summary.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,stat,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Dropbox,request} from './clients.mjs';
import {renderValue,rootPath} from './core.mjs';
import {validPath} from './folders.mjs';
import {pathToFileURL} from 'node:url';

export async function build(file,root,db) {
  const state=await db.readJSON(root+'/_sync-state.json');
  if(state?.version!==1 || !state.recordings) throw Error('Invalid state');
  const sql=new DatabaseSync(file);
  let changed=0;
  try {
    sql.exec(`PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, stamp TEXT, title TEXT, recorded TEXT, duration REAL, audio TEXT, summary TEXT, segments TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(title,summary,transcript,tokenize='unicode61 remove_diacritics 2');`);
    if(!sql.prepare('PRAGMA table_info(records)').all().some(c=>c.name==='suggestions')){
      sql.exec('ALTER TABLE records ADD COLUMN suggestions TEXT');
    }
    const lookup=sql.prepare('SELECT rowid,stamp FROM records WHERE id=?');
    const put=sql.prepare('INSERT INTO records(id,stamp,title,recorded,duration,audio,summary,segments,suggestions) VALUES(?,?,?,?,?,?,?,?,?)');
    const index=sql.prepare('INSERT INTO search(rowid,title,summary,transcript) VALUES(?,?,?,?)');
    for(const [id,r] of Object.entries(state.recordings)){
      if(!r.audio) continue;
      if(!validPath(root,id,r.path)||!/^recording[.][a-z0-9]+$/.test(r.audio.filename)) throw Error('Invalid path');
      const stamp=JSON.stringify(["meeting-notes-1",r.lastAttempt,r.path,r.revision,r.audio.hash]);
      const old=lookup.get(id);
      if(old?.stamp===stamp) continue;
      const get=name=>db.readJSON(r.path+'/'+name+'.json');
      const [m,t,s]=await Promise.all(['metadata','transcript','summaries'].map(get));
      if(m?.id!==id) throw Error('Archive mismatch');
      const title=m.title||r.title||'Untitled';
      const {summary,tasks}=meetingNotes(s);
      const segments=Array.isArray(t?.segments)?t.segments.map(x=>({
        speaker:String(x.speakerName||(x.speaker??'')),start:x.start,end:x.end,text:x.text||x.originalText||'',
        original:x.originalText!==x.text?x.originalText:undefined
      })):t?[{text:renderValue(t)}]:[];
      if(old) {
        sql.prepare('DELETE FROM search WHERE rowid=?').run(old.rowid);
        sql.prepare('DELETE FROM records WHERE id=?').run(id);
      }
      const row=put.run(id,stamp,title,m.recording_at||m.created_at||'',Number(m.duration)||0,r.path+'/'+r.audio.filename,summary,JSON.stringify(segments),tasks===null?null:JSON.stringify(tasks));
      index.run(row.lastInsertRowid,title,summary,segments.map(x=>[x.speaker,x.text,x.original].join(' ')).join('\n'));
      changed++;
    }
    if(changed)sql.exec("INSERT INTO search(search) VALUES('rebuild')");
    if(sql.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('SQLite integrity check failed');
    sql.exec("INSERT INTO search(search) VALUES('integrity-check')");
    return {changed,total:sql.prepare('SELECT count(*) AS n FROM records').get().n};
  } finally {sql.close();}
}

async function main(){
  const db=await Dropbox.connect(process.env,{signal:AbortSignal.timeout(8*60000)});
  const dir=await mkdtemp(join(tmpdir(),'library-'));
  const file=join(dir,'pocket.sqlite'), path='/Library/pocket.sqlite';
  try{
    await db.mkdir('/Library');
    const existing=await db.lookup(path);
    if(existing){
      if(!existing.rev)throw Error('Missing Dropbox snapshot revision');
      const res=await request('Dropbox','https://content.dropboxapi.com/2/files/download',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+db.token,'Dropbox-API-Arg':JSON.stringify({path})}},db.options);
      await writeFile(file,new Uint8Array(await res.arrayBuffer()));
    }
    const result=await build(file,rootPath(process.env.DROPBOX_ROOT),db);
    if(result.changed||!existing) await db.uploadFile(path,file,(await stat(file)).size,existing?.rev??null);
    console.log('Library index',JSON.stringify(result));
  } finally {await rm(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(e=>{console.error('Index failed',e.status||e.code||'archive error');process.exitCode=1;});
