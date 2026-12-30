import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BLOCK, contentHash, fileHash, rootPath, stablePath, extractAudioUrl, audioInfo, needsSync, renderTranscript } from '../apps/sync/core.mjs';
import { Dropbox, Pocket } from '../apps/sync/clients.mjs';
import { syncAll } from '../apps/sync/index.mjs';
const rec={id:'abc',title:'Test',recording_at:'2026-12-27T12:00:00Z',updated_at:'2026-12-27T12:30:00Z',transcript:{segments:[{start:0,text:'Test',speakerName:'Sam'}]},summarizations:[{overview:'Original summary'}]};
const root='/Pocket Recordings';
const jsonResponse=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
test('Dropbox hash uses raw block digests, not hex strings',async()=>{
  const data=Buffer.alloc(BLOCK+631,123);
  const expected=createHash('sha256').update(createHash('sha256').update(data.subarray(0,BLOCK)).digest()).update(createHash('sha256').update(data.subarray(BLOCK)).digest()).digest('hex');
  assert.equal(contentHash(data),expected);
  const dir=await mkdtemp(join(tmpdir(),'pocket-test-'));
  try{await writeFile(join(dir,'audio'),data);assert.equal(await fileHash(join(dir,'audio')),expected);}finally{await rm(dir,{recursive:true,force:true});}
});
test('stable recording path survives title edits and never contains path traversal',()=>{
  assert.equal(stablePath(root,rec),stablePath(root,{...rec,title:'../../bad'}));
  assert.notEqual(stablePath(root,rec),stablePath(root,{...rec,id:'ABC'}));
  assert.throws(()=>rootPath('/a/../b'));
});
test('audio URL and extension variants; reject non-HTTPS and text response',()=>{
  assert.equal(extractAudioUrl({download_url:'https://example.com/f.m4a'}),'https://example.com/f.m4a');
  assert.throws(()=>extractAudioUrl({url:'http://example.com/f'}));
  assert.equal(audioInfo(new Headers({'content-type':'audio/mp4'}),'https://example.com/file').filename,'recording.m4a');
  assert.equal(audioInfo(new Headers({'content-type':'application/octet-stream','content-disposition':'attachment; filename="source.wav"'}),'https://example.com/f').filename,'recording.wav');
  assert.throws(()=>audioInfo(new Headers({'content-type':'text/html'}),'https://example.com/f'));
});
test('Pocket pagination retrieves every record and detail includes summary and transcript',async()=>{
  const called=[]; const pocket=new Pocket('test',{fetcher:async(url,options)=>{
    called.push(url); assert.equal(options.headers.Authorization,'Bearer test');
    if(url.includes('page=1'))return jsonResponse({success:true,data:[rec],pagination:{has_more:true}});
    if(url.includes('page=2'))return jsonResponse({success:true,data:[{...rec,id:'2'}],pagination:{has_more:false}});
    return jsonResponse({success:true,data:rec});
  }});
  assert.equal((await pocket.list()).length,2); assert.equal((await pocket.detail('abc')).id,'abc'); assert.match(called[2],/include_transcript=true&include_summarizations=true/);
});
test('Dropbox session uploads exact bytes in sequential order and verifies hash',async()=>{
  const data=Buffer.alloc(17*1024*1024+1,49); const uploaded=[];let offset=0;
  const db=new Dropbox('test',{fetcher:async(url,opts)=>{
    const args=JSON.parse(opts.headers['Dropbox-API-Arg']); uploaded.push(opts.body);
    if(url.endsWith('/start')) {offset+=opts.body.length;return jsonResponse({session_id:'session'});}
    assert.equal(args.cursor.offset,offset);offset+=opts.body.length;
    if(url.endsWith('/finish')){assert.equal(args.commit.autorename,false);return jsonResponse({size:data.length,content_hash:contentHash(data)});}
    return new Response(null,{status:200});
  }});
  const dir=await mkdtemp(join(tmpdir(),'pocket-test-'));
  try{const file=join(dir,'audio');await writeFile(file,data);const result=await db.uploadFile('/backup/recording.m4a',file,data.length);assert.deepEqual(Buffer.concat(uploaded),data);assert.equal(result.content_hash,contentHash(data));}finally{await rm(dir,{recursive:true,force:true});}
});
test('Dropbox refuses a mismatched uploaded hash',async()=>{
  const db=new Dropbox('test',{fetcher:async()=>jsonResponse({size:1,content_hash:'wrong'})});
  await assert.rejects(db.write('/x',Buffer.from('a')),/verification failed/);
});
function fixture(details=rec){
  const files=new Map();let downloads=0;let current=details;
  const pocket={list:async()=>[{...current}],detail:async()=>({...current}),download:async(_,path)=>{downloads++;await writeFile(path,'audio');return {filename:'recording.m4a',size:5};}};
  const dropbox={mkdir:async()=>{},readJSON:async(p)=>files.has(p)?JSON.parse(files.get(p)):null,write:async(p,bytes)=>files.set(p,Buffer.from(bytes)),uploadFile:async(p,local,size)=>{files.set(p,Buffer.from('audio'));return {content_hash:'test'};}};
  const dirs=new Map();
  dropbox.mkdir=async path=>{if(!dirs.has(path)) dirs.set(path,{id:'id:'+path,path_display:path,'.tag':'folder'});};
  dropbox.lookup=async path=>dirs.get(path)||[...dirs.values()].find(d=>d.id===path);
  dropbox.rpc=async(route,{from_path:a,to_path:b,autorename})=>{
    assert.equal(route,'move_v2');
    assert.equal(autorename,false);
    assert.ok(!dirs.has(b));
    const metadata={...dirs.get(a),path_display:b};
    dirs.delete(a);dirs.set(b,metadata);
    for(const [p,data] of [...files]) if(p.startsWith(a+'/')){files.delete(p);files.set(b+p.slice(a.length),data);}
    return {metadata};
  };
  return {pocket,dropbox,files,downloads:()=>downloads,update:r=>{current=r;}};
}
test('sync archives all files, then skips completed unchanged recording',async()=>{
  const f=fixture(); const first=await syncAll({...f,root});assert.equal(first.completed,1);
  for (const name of ['recording.m4a','transcript.json','transcript.md','summaries.json','summary.md','metadata.json']) assert.ok([...f.files.keys()].some(p=>p.endsWith('/'+name)));
  const second=await syncAll({...f,root});assert.equal(second.skipped,1);assert.equal(f.downloads(),1);
  f.update({...rec,updated_at:'2026-12-28T00:00:00Z'});assert.equal((await syncAll({...f,root})).completed,1);assert.equal(f.downloads(),2);
});
test('pending transcript or summary does not mark record complete, later completes',async()=>{
  const f=fixture({...rec,summarizations:null});assert.equal((await syncAll({...f,root})).pending,1);assert.equal((await syncAll({...f,root})).pending,1);assert.equal(f.downloads(),1);
  f.update(rec);assert.equal((await syncAll({...f,root})).completed,1);assert.equal(f.downloads(),1);
});
test('failed metadata write is retried, not incorrectly marked complete',async()=>{
  const f=fixture();const write=f.dropbox.write;let fail=true;
  f.dropbox.write=async(p,bytes)=>{if(fail&&p.endsWith('metadata.json'))throw new Error('test failure');return write(p,bytes);};
  assert.equal((await syncAll({...f,root})).failed,1);fail=false;assert.equal((await syncAll({...f,root})).completed,1);
});
test('render preserves source text and source timestamps without guessing units',()=>assert.match(renderTranscript(rec.transcript),/\[0\] Sam: Test/));
test('revision detection includes incomplete and changed records',()=>{
  assert.equal(needsSync(rec,{complete:true,revision:rec.updated_at}),false);
  assert.equal(needsSync(rec,{complete:false,revision:rec.updated_at}),true);
});
test('Pocket audio download preserves bytes and original extension',async()=>{
  const data=Buffer.from([0,1,2,3,0xff,0x00]);
  const pocket=new Pocket('test',{fetcher:async(url,options)=>{
    if(url.includes('/audio-url'))return jsonResponse({success:true,data:{url:'https://example.com/raw.wav'}});
    assert.equal(options.headers['Accept-Encoding'],'identity');
    return new Response(data,{headers:{'content-type':'audio/wav','content-length':String(data.length)}});
  }});
  const {readFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'pocket-test-'));
  try{const file=join(dir,'recording');const info=await pocket.download('abc',file);assert.equal(info.filename,'recording.wav');assert.deepEqual(await readFile(file),data);}finally{await rm(dir,{recursive:true,force:true});}
});

test('unavailable audio leaves original text and metadata backed up for retry', async()=>{
  const f=fixture();
  f.pocket.download=async()=>{throw new Error('unavailable')};
  assert.equal((await syncAll({...f,root})).failed,1);
  const read=name=>JSON.parse(f.files.get(stablePath(root,rec)+'/'+name));
  assert.deepEqual(read('transcript.json'),rec.transcript);
  assert.deepEqual(read('summaries.json'),rec.summarizations);
  assert.equal(read('metadata.json').backup.status.audio,false);
});
test('ambiguous upload and changed date and extension reuse one destination',async()=>{
  const f=fixture();
  const upload=f.dropbox.uploadFile;
  f.dropbox.uploadFile=async(...args)=>{await upload(...args);throw new Error('lost response')};
  assert.equal((await syncAll({...f,root})).failed,1);
  f.dropbox.uploadFile=upload;
  f.update({...rec,recording_at:'2020-01-01'});
  const download=f.pocket.download;
  f.pocket.download=async(...args)=>({...await download(...args),filename:'recording.bin'});
  assert.equal((await syncAll({...f,root})).completed,1);
  assert.deepEqual([...f.files.keys()].filter(p=>p.includes('/recording.')),[root+'/2026/12/2026-12-27 - Test/recording.m4a']);
});
test('partial audio is rejected and Pocket token stays on GET requests to Pocket',async()=>{
  const pocket=new Pocket('fake',{fetcher:async(url,opts)=>{
    assert.equal(opts.method??'GET','GET');
    if(url.includes('/audio-url'))return jsonResponse({success:true,data:{url:'https://example.org/file'}});
    assert.equal(opts.headers.Authorization,undefined);
    return new Response('a',{status:206});
  }});
  await assert.rejects(pocket.download('abc','unused'),/partial audio/);
});
test('checkpoint pointing to another recording fails before export',async()=>{
  const f=fixture();
  f.dropbox.readJSON=async()=>({version:1,recordings:{abc:{path:stablePath(root,{...rec,id:'other'})}}});
  await assert.rejects(syncAll({...f,root}),/path mismatch/);
  assert.equal(f.files.size,0);
});
test('creation date alone cannot prove a recording is unchanged',()=>{
  assert.ok(needsSync({created_at:'same'},{revision:'same',complete:true}));
});
test('offline Dropbox credentials are exchanged for a short-lived bearer',async()=>{
  const db=await Dropbox.connect({DROPBOX_APP_KEY:'k',DROPBOX_APP_SECRET:'s',DROPBOX_REFRESH_TOKEN:'r'},{fetcher:async(url,opts)=>{
    assert.equal(url,'https://api.dropboxapi.com/oauth2/token');
    assert.equal(opts.body.get('grant_type'),'refresh_token');
    assert.equal(opts.body.get('refresh_token'),'r');
    return jsonResponse({access_token:'short'});
  }});
  assert.equal(db.token,'short');
});

test('one-recording mode limits the archive and skips the same completed item on retry', async()=>{
  const f=fixture();
  f.pocket.list=async()=>[rec,{...rec,id:'other'}];
  f.pocket.detail=async id=>({...rec,id});
  const first=await syncAll({...f,root,oneRecording:true});
  assert.equal(first.discovered,1);
  assert.equal(first.completed,1);
  assert.equal((await syncAll({...f,root,oneRecording:true})).skipped,1);
  assert.equal(f.downloads(),1);
  assert.equal((await syncAll({...f,root})).discovered,2);
});

test('same-day duplicate titles keep separate files and stable names',async()=>{
  const f=fixture();
  f.pocket.list=async()=>[rec,{...rec,id:'other'}];
  f.pocket.detail=async id=>({...rec,id});
  assert.equal((await syncAll({...f,root})).renamed,2);
  assert.equal((await syncAll({...f,root})).renamed,0);
  for(const suffix of ['',' (2)']) assert.ok(f.files.has(root+'/2026/12/2026-12-27 - Test'+suffix+'/metadata.json'));
});
test('lost move response resumes by folder ID without exporting again',async()=>{
  const f=fixture();
  const rpc=f.dropbox.rpc;
  f.dropbox.rpc=async(...args)=>{await rpc(...args);throw Error('lost response');};
  await assert.rejects(syncAll({...f,root}),/lost response/);
  assert.equal((await syncAll({...f,root,renameOnly:true})).renamed,1);
  assert.equal((await syncAll({...f,root})).skipped,1);
  assert.equal(f.downloads(),1);
});
test('title changes move the same folder and sanitize separators',async()=>{
  const f=fixture();
  await syncAll({...f,root});
  f.update({...rec,title:'Meeting / notes: Q4?',updated_at:'2027-01-01'});
  await syncAll({...f,root});
  assert.ok(f.files.has(root+'/2026/12/2026-12-27 - Meeting notes Q4/metadata.json'));
  assert.equal([...f.files.keys()].filter(p=>p.endsWith('metadata.json')).length,1);
});
test('SQLite uploads require the original revision or an absent snapshot',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'snapshot-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path='/Library/pocket.sqlite',file=join(dir,'index');
  const db=new Dropbox('test');
  for(const size of [128,8*1024*1024+1]){
    await writeFile(file,Buffer.alloc(size,1));
    for(const revision of [null,'abc123']){
      const conflict=new Error('conflict');
      db.content=async (route,args)=>{
        if(route==='upload_session/start')return {session_id:'test'};
        const commit=args.commit??args;
        assert.equal(commit.path,path);
        assert.equal(commit.strict_conflict,true);
        assert.equal(commit.autorename,false);
        assert.deepEqual(commit.mode,revision?{'.tag':'update',update:revision}:'add');
        throw conflict;
      };
      await assert.rejects(db.uploadFile(path,file,size,revision),err=>err===conflict);
    }
  }
});
