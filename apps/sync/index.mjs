import {validPath,renameFolders} from './folders.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pocket, Dropbox } from './clients.mjs';
import { available, json, needsSync, renderTranscript, renderValue, revision, rootPath, stablePath } from './core.mjs';

export async function syncRecording({rec, previous, root, pocket, dropbox, force=false,reserve=async()=>{}}) {
  const detail=await pocket.detail(rec.id);
  const rev=revision(detail) || revision(rec);
  const path=previous?.path || stablePath(root,detail);
  // Paths come only from our own state file; prevent accidental writes outside the archive.
  if (!path.startsWith(root+'/') || path.split('/').some(p=>p==='.'||p==='..')) throw new Error('Invalid saved recording path');
  if (!previous?.path) await reserve({path});
  await dropbox.mkdir(path);
  // Preserve Pocket's responses without re-generating its notes or rewriting original words.
  const hasTranscript=available(detail.transcript) && (!Array.isArray(detail.transcript?.segments) || detail.transcript.segments.length > 0);
  const hasSummary=available(detail.summarizations);
  if(hasTranscript) {
    await dropbox.write(`${path}/transcript.json`,json(detail.transcript));
    await dropbox.write(`${path}/transcript.md`,Buffer.from(renderTranscript(detail.transcript)));
  }
  if(hasSummary) {
    await dropbox.write(`${path}/summaries.json`,json(detail.summarizations));
    await dropbox.write(`${path}/summary.md`,Buffer.from(renderValue(detail.summarizations)+'\n'));
  }
  const {transcript,summarizations,...metadata}=detail;
  const saveMetadata=async audio=>{
    const status={audio:Boolean(audio),transcript:hasTranscript,summary:hasSummary};
    await dropbox.write(`${path}/metadata.json`,json({...metadata,backup:{status,audio,at:new Date().toISOString()}}));
  };
  try {
    let audio=rev && previous?.revision===rev && !force ? previous.audio : null;
    if (!audio) {
      const temp=await mkdtemp(join(tmpdir(),'pocket-backup-'));
      try {
        const local=join(temp,'recording');
        const info=await pocket.download(detail.id,local);
        // Reserve the destination before a crash or ambiguous upload can leave an orphan.
        const filename=previous?.filename || previous?.audio?.filename || info.filename;
        await reserve({path,filename});
        const meta=await dropbox.uploadFile(`${path}/${filename}`,local,info.size);
        audio={...info,filename,hash:meta.content_hash};
      } finally { await rm(temp,{recursive:true,force:true}); }
    }
    await saveMetadata(audio);
    return {path,revision:rev,audio,complete:hasTranscript&&hasSummary,lastAttempt:new Date().toISOString(),title:detail.title||null};
  } catch(error) {
    if (!previous?.audio) await saveMetadata(null);
    throw error;
  }
}
function validateState(value) {
  if (value===null) return {version:1,recordings:{}};
  if (value?.version!==1 || !value.recordings || typeof value.recordings!=='object' || Array.isArray(value.recordings)) throw new Error('Invalid sync state; refusing to reset it');
  return value;
}
export async function syncAll({pocket,dropbox,root,force=false,recordingId='',oneRecording=false,renameOnly=false,signal}) {
  await dropbox.mkdir(root);
  const stateFile=`${root}/_sync-state.json`;
  const state=validateState(await dropbox.readJSON(stateFile));
  const entries=Object.assign(Object.create(null),state.recordings);
  state.recordings=entries;
  for (const [id,item] of Object.entries(entries)) {
    if (!item || typeof item!=='object') throw new Error('Invalid checkpoint entry');
    if (item.path || item.complete || item.audio) {
      if (!item.path || !validPath(root,id,item.path)) throw new Error('Checkpoint path mismatch');
    }
    for(const name of [item.filename,item.audio?.filename]) {
      if(name!==undefined && !/^recording[.][a-z0-9]+$/.test(name)) throw new Error('Invalid audio path');
    }
  }
  const rename=()=>renameFolders(entries,dropbox,()=>dropbox.write(stateFile,json(state)),signal);
  const renamed=await rename();
  if(renameOnly) return {renamed,tracked:Object.keys(entries).length};
  const all=recordingId ? [await pocket.detail(recordingId)] : await pocket.list();
  if (oneRecording && all.length>1) all.length=1;
  const queue=all.filter(rec=>needsSync(rec,entries[rec.id],force));
  // Never let persistently unavailable older recordings starve new ones.
  queue.sort((a,b)=>(entries[a.id]?.lastAttempt||'').localeCompare(entries[b.id]?.lastAttempt||''));
  const report={discovered:all.length,skipped:all.length-queue.length,completed:0,pending:0,failed:0,deferred:0};
  for(let i=0;i<queue.length;i++) {
    if(signal?.aborted){report.deferred=queue.length-i;break;}
    const rec=queue[i]; const old=entries[rec.id];
    const reserve=async destination=>{
      if(old?.path && (old.filename || old.audio?.filename)) return;
      entries[rec.id]={...old,...destination,complete:false};
      await dropbox.write(stateFile,json(state));
    };
    try {
      const next=await syncRecording({rec,previous:old,root,pocket,dropbox,force,reserve});
      entries[rec.id]=next;
      if(next.complete) report.completed++; else report.pending++;
    } catch(error) {
      if(signal?.aborted){report.deferred=queue.length-i;break;}
      entries[rec.id]={...entries[rec.id],complete:false,lastAttempt:new Date().toISOString()};
      report.failed++;
      // Do not log titles, transcript text, signed URLs, secrets or API response payloads.
      console.error(`Recording ${i+1}/${queue.length} failed (${error?.status || 'sync error'}); will retry.`);
    }
    // Checkpoint every item: never mark complete until verified files exist in Dropbox.
    await dropbox.write(stateFile,json(state));
  }
  report.renamed=renamed+(signal?.aborted ? 0 : await rename());
  return report;
}
async function main() {
  const env=process.env;
  for(const key of ['POCKET_API_KEY','DROPBOX_APP_KEY','DROPBOX_APP_SECRET','DROPBOX_REFRESH_TOKEN']) if(!env[key]) throw new Error(`Missing configuration: ${key}`);
  const minutes=Number(env.MAX_RUN_MINUTES || 25);
  if(!Number.isFinite(minutes)||minutes<=0||minutes>180) throw new Error('Invalid MAX_RUN_MINUTES');
  const signal=AbortSignal.timeout(minutes*60_000);
  const dropbox=await Dropbox.connect(env,{signal});
  const pocket=new Pocket(env.POCKET_API_KEY,{signal});
  const report=await syncAll({pocket,dropbox,root:rootPath(env.DROPBOX_ROOT),force:env.FORCE==='true',renameOnly:env.RENAME_ONLY==='true',oneRecording:env.ONE_RECORDING==='true',recordingId:env.RECORDING_ID||'',signal});
  console.log(JSON.stringify(report));
  if(report.failed || report.deferred) process.exitCode=1;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(error=>{console.error(error?.message?.startsWith('Missing configuration:')?error.message:`Sync stopped (${error?.status||'configuration, network or state error'}). Check credentials, storage and API access.`);process.exitCode=1;});
