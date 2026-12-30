import { createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { audioInfo, contentHash, extractAudioUrl, fileHash } from './core.mjs';

export class ApiError extends Error {
  constructor(service, status, data) { super(`${service}: HTTP ${status}`); this.status = status; this.data = data; }
}
const retryable = s => s === 429 || s >= 500;
export async function request(service, url, options = {}, { safe = true, signal, fetcher = fetch, timeout = 120_000 } = {}) {
  const attempts = safe ? 4 : 1;
  for (let i = 0; i < attempts; i++) {
    const attemptSignal = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
    let response;
    try { response = await fetcher(url, {...options, signal: attemptSignal}); }
    catch {
      if (i === attempts - 1 || signal?.aborted) throw new Error(`${service}: network request failed or timed out`);
      await sleep(1000 * 2**i, undefined, {signal}); continue;
    }
    if (response.ok) return response;
    const retryAfter = Number(response.headers.get('retry-after') || 0);
    let errorData;
    try { errorData = await response.json(); } catch {}
    if (i === attempts - 1 || !retryable(response.status)) throw new ApiError(service,response.status,errorData);
    await sleep(Math.min(60_000, Math.max(1000 * 2**i, retryAfter * 1000 || 0)),undefined,{signal});
  }
}
function unwrap(envelope) {
  if (!envelope || envelope.success !== true || !('data' in envelope)) throw new Error('Pocket: unrecognized API envelope');
  return envelope.data;
}
export class Pocket {
  constructor(key, options = {}) { this.key=key; this.options=options; }
  async get(path) {
    const response = await request('Pocket',`https://public.heypocketai.com/api/v1/public/recordings${path}`,{headers:{Authorization:`Bearer ${this.key}`},redirect:'error'},this.options);
    return response.json();
  }
  async list() {
    const records = new Map();
    for (let page=1; page<=10000; page++) {
      const result=await this.get(`?limit=100&page=${page}`);
      const data=unwrap(result);
      if (!Array.isArray(data) || typeof result.pagination?.has_more !== 'boolean') throw new Error('Pocket: unrecognized list or pagination');
      for (const record of data) { if (typeof record.id !== 'string' || !record.id) throw new Error('Pocket: recording missing ID'); records.set(record.id,record); }
      if (!result.pagination.has_more) return [...records.values()];
      if (!data.length) throw new Error('Pocket: empty page with has_more');
    }
    throw new Error('Pocket: pagination safety limit reached');
  }
  async detail(id) {
    const data=unwrap(await this.get(`/${encodeURIComponent(id)}?include_transcript=true&include_summarizations=true`));
    if (!data || data.id !== id) throw new Error('Pocket: unexpected recording details');
    return data;
  }
  async download(id, localFile) {
    const data=unwrap(await this.get(`/${encodeURIComponent(id)}/audio-url?expires_in=3600`));
    const url=extractAudioUrl(data);
    const response=await request('Pocket audio',url,{headers:{'Accept-Encoding':'identity'}},{...this.options,timeout:25*60*1000});
    if (response.status !== 200 || response.headers.has('content-range')) throw new Error('Pocket: partial audio response');
    if (!response.body) throw new Error('Pocket: audio response has no body');
    const info=audioInfo(response.headers,response.url || url);
    try { await pipeline(Readable.fromWeb(response.body),createWriteStream(localFile,{flags:'wx',mode:0o600}),{signal:this.options.signal}); }
    catch { throw new Error('Pocket: audio download interrupted'); }
    const {size}=await stat(localFile);
    const length=response.headers.get('content-length');
    const encoding=response.headers.get('content-encoding');
    if (!size || ((!encoding || encoding==='identity') && length !== null && Number(length)!==size)) throw new Error('Pocket: audio file empty or incomplete');
    return {...info,size};
  }
}
function apiArg(value) { return JSON.stringify(value).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')); }
function verify(meta, size, hash) {
  if (meta?.size !== size || meta?.content_hash !== hash) throw new Error('Dropbox: file verification failed (size or hash mismatch)');
  return meta;
}
function isMissing(error) { return error instanceof ApiError && error.status===409 && error.data?.error?.['.tag']==='path' && error.data.error.path?.['.tag']==='not_found'; }
function folderConflict(error) { return error instanceof ApiError && error.status===409 && error.data?.error?.['.tag']==='path' && error.data.error.path?.['.tag']==='conflict' && error.data.error.path.conflict?.['.tag']==='folder'; }
export class Dropbox {
  constructor(token, options={}) { this.token=token; this.options=options; this.folders=new Set(); }
  static async connect(env,options={}) {
    const body=new URLSearchParams({grant_type:'refresh_token',refresh_token:env.DROPBOX_REFRESH_TOKEN,client_id:env.DROPBOX_APP_KEY,client_secret:env.DROPBOX_APP_SECRET});
    const response=await request('Dropbox OAuth','https://api.dropboxapi.com/oauth2/token',{method:'POST',body,redirect:'error'},options);
    const data=await response.json();
    if (typeof data.access_token!=='string') throw new Error('Dropbox OAuth: token missing');
    return new Dropbox(data.access_token,options);
  }
  async rpc(route,args) {
    const res=await request('Dropbox',`https://api.dropboxapi.com/2/files/${route}`,{method:'POST',headers:{Authorization:`Bearer ${this.token}`,'Content-Type':'application/json'},body:JSON.stringify(args),redirect:'error'},this.options);
    return res.json();
  }
  async content(route,args,bytes,safe=true) {
    const res=await request('Dropbox',`https://content.dropboxapi.com/2/files/${route}`,{method:'POST',headers:{Authorization:`Bearer ${this.token}`,'Content-Type':'application/octet-stream','Dropbox-API-Arg':apiArg(args)},body:bytes,redirect:'error'},{...this.options,safe});
    const text=await res.text(); return text ? JSON.parse(text) : null;
  }
  async lookup(path) {
    try { return await this.rpc('get_metadata',{path}); }
    catch(error) { if(isMissing(error)) return null; throw error; }
  }
  async mkdir(path) {
    let parent='';
    for (const part of path.split('/').filter(Boolean)) {
      parent+=`/${part}`;
      if(this.folders.has(parent)) continue;
      try { await this.rpc('create_folder_v2',{path:parent,autorename:false}); }
      catch(error) { if(!folderConflict(error)) throw error; }
      this.folders.add(parent);
    }
  }
  async readJSON(path) {
    try {
      const res=await request('Dropbox', 'https://content.dropboxapi.com/2/files/download',{method:'POST',headers:{Authorization:`Bearer ${this.token}`,'Dropbox-API-Arg':apiArg({path})},redirect:'error'},this.options);
      const value=await res.json();
      if(value===null) throw new Error('Dropbox: invalid checkpoint');
      return value;
    } catch(error) { if (isMissing(error)) return null; throw error; }
  }
  commit(path) { return {path,mode:'overwrite',autorename:false,mute:true,strict_conflict:false}; }
  async write(path,bytes) {
    const meta=await this.content('upload',this.commit(path),bytes);
    return verify(meta,bytes.length,contentHash(bytes));
  }
  async uploadFile(path,localFile,size,expectedRev) {
    // Snapshot publication is conditional. Preserve existing audio upload semantics.
    const commit=this.commit(path);
    if(expectedRev!==undefined){
      if(expectedRev!==null && (typeof expectedRev!=='string'||!expectedRev)) throw Error('Invalid Dropbox revision');
      commit.mode=expectedRev===null?'add':{'.tag':'update',update:expectedRev};
      commit.strict_conflict=true;
    }
    if (!size) throw new Error('Refusing empty audio file');
    const hash=await fileHash(localFile);
    const handle=await open(localFile,'r');
    const chunkSize=8*1024*1024;
    try {
      const read=async (offset)=>{
        const n=Math.min(chunkSize,size-offset); const bytes=Buffer.alloc(n);
        let count=0; while(count<n){ const {bytesRead}=await handle.read(bytes,count,n-count,offset+count); if(!bytesRead) throw new Error('Local audio file truncated'); count+=bytesRead; }
        return bytes;
      };
      if (size<=chunkSize) return verify(await this.content('upload',commit,await read(0)),size,hash);
      const start=await this.content('upload_session/start',{close:false},await read(0),false);
      if (!start?.session_id) throw new Error('Dropbox: upload session missing');
      let offset=chunkSize;
      while (offset<size) {
        const bytes=await read(offset);
        const cursor={session_id:start.session_id,offset};
        if(offset+bytes.length===size) return verify(await this.content('upload_session/finish',{cursor,commit},bytes,false),size,hash);
        await this.content('upload_session/append_v2',{cursor,close:false},bytes,false);
        offset+=bytes.length;
      }
      throw new Error('Dropbox: upload session incomplete');
    } finally { await handle.close(); }
  }
}
