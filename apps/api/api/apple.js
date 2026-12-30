import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createRemoteJWKSet,jwtVerify,SignJWT} from 'jose';

const site='https://personal.ketanrajpal.dev', issuer='https://appleid.apple.com';
const app='dev.ketanrajpal.personal', service=app+'.web';
const owner=process.env.PERSONAL_OWNER_SHA256;
const keys=createRemoteJWKSet(new URL(issuer+'/auth/keys'));
const sha=s=>createHash('sha256').update(s).digest();
function secret(){
  const key=process.env.PERSONAL_SESSION_SECRET;
  if(!key||key.length<48)throw Error('configuration');
  return Buffer.from(key);
}
async function issue(kind,data,ttl){
  return new SignJWT(data).setProtectedHeader({alg:'HS256'}).setIssuer(site).setAudience(kind)
    .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+ttl).sign(secret());
}
async function read(token,kind){
  return (await jwtVerify(token,secret(),{issuer:site,audience:kind,algorithms:['HS256'],requiredClaims:['exp']})).payload;
}
export async function identity(token,audience,nonce,code,key=keys,expected=owner){
  const {payload:p}=await jwtVerify(token,key,{issuer,audience,algorithms:['RS256'],maxTokenAge:'10m',
    requiredClaims:['iat','exp','sub','nonce','email','email_verified']});
  if(!nonce||p.nonce!==nonce||p.aud!==audience||!p.sub)throw Error('binding');
  if(
     ![true,'true'].includes(p.email_verified)||sha(p.email.toLowerCase()).toString('hex')!==expected)throw Error('denied');
  if(audience===service&&(!code||p.c_hash!==sha(code).subarray(0,16).toString('base64url')))throw Error('code');
  return sha(p.sub).toString('hex');
}

let access, until=0;
async function dropbox(route,args,content){
  if(Date.now()>=until){
    const env=process.env;
    const result=await fetch('https://api.dropboxapi.com/oauth2/token',{method:'POST',redirect:'error',
      body:new URLSearchParams({grant_type:'refresh_token',client_id:env.DROPBOX_APP_KEY,client_secret:env.DROPBOX_APP_SECRET,refresh_token:env.DROPBOX_REFRESH_TOKEN})});
    if(!result.ok)throw Error('storage');
    const data=await result.json();
    if(!data.access_token)throw Error('storage');
    access=data.access_token;
    until=Date.now()+Math.max(0,data.expires_in-120)*1000;
  }
  const binary=route==='download'||route==='upload';
  const headers={Authorization:'Bearer '+access};
  if(binary)headers['Dropbox-API-Arg']=JSON.stringify(args);
  if(route!=='download')headers['Content-Type']=binary?'application/octet-stream':'application/json';
  const r=await fetch('https://'+(binary?'content':'api')+'.dropboxapi.com/2/files/'+route,
    {method:'POST',redirect:'error',headers,body:binary?content:JSON.stringify(args)});
  if(r.status===401)until=0;
  return r;
}

export function storageRequest(op,body){
  const index='/Library/pocket.sqlite',notes='/Library/personal.json';
  const labels='/Library/speakers.json';
  if(op==='speakers')return ['download',{path:labels}];
  if(op==='renameSpeakers'){
    const {rev,names}=body;
    const dict=o=>o&&typeof o==='object'&&!Array.isArray(o);
    const valid=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n&&!/[\x00-\x1f]/.test(s)&&!['__proto__','constructor','prototype'].includes(s);
    if(typeof rev!=='string'||!/^[0-9a-f]{0,64}$/i.test(rev)||!dict(names))throw Error('labels');
    for(const [id,map] of Object.entries(names)){
      if(!valid(id,256)||!dict(map))throw Error('recording');
      for(const [label,name] of Object.entries(map))if(!valid(label,256)||!valid(name,80))throw Error('speaker');
    }
    return ['upload',{path:labels,mode:rev?{'.tag':'update',update:rev}:'add',strict_conflict:true,autorename:false,mute:true},JSON.stringify({version:1,names})];
  }
  const agenda='/Library/agenda.json';
  if(op==='agenda')return ['download',{path:agenda}];
  if(op==='tasks'){
    const {rev,tasks}=body;
    if(!Array.isArray(tasks)||tasks.length>2000||typeof rev!=='string'||!/^[0-9a-f]{0,64}$/i.test(rev))throw Error('agenda');
    const seen=new Set();
    const clean=tasks.map(({id,text,source,done,description="",status=done?"Completed":"Not started",createdAt,completedAt})=>{
      if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id)||seen.has(id)||typeof text!=='string'||!text.trim()||text.length>2000||typeof source!=='string'||source.length>256||typeof done!=='boolean')throw Error('task');
      seen.add(id);
      if(typeof description!=='string'||description.length>4000||!['Not started','In progress','Completed'].includes(status)||done!==(status==='Completed'))throw Error('state');
      for(const date of [createdAt,completedAt])if(date!=null&&(typeof date!=='string'||date.length>30||!Number.isFinite(Date.parse(date))))throw Error('date');
      return {id,text,source,done,description,status,createdAt,completedAt:done?completedAt:undefined};
    });
    return ['upload',{path:agenda,mode:rev?{'.tag':'update',update:rev}:'add',strict_conflict:true,autorename:false,mute:true},JSON.stringify({version:1,tasks:clean})];
  }
  if(op==='meta')return ['get_metadata',{path:index}];
  if(op==='index'||op==='notes')return ['download',{path:op==='index'?index:notes}];
  if(op==='save'){
    const {rev,items}=body;
    if(!items||typeof items!=='object'||Array.isArray(items)|| (rev!=null&&!/^[0-9a-f]+$/i.test(rev)))throw Error('notes');
    return ['upload',{path:notes,mode:rev?{'.tag':'update',update:rev}:'add',strict_conflict:true,autorename:false,mute:true},JSON.stringify({version:1,items})];
  }
  if(op==='play'){
    const root=(process.env.DROPBOX_ROOT||'/Pocket Recordings').replace(/\/+$/,'')+'/';
    const path=body.path;
    if(typeof path!=='string'||!path.startsWith(root)||path.split('/').some(x=>x==='.'||x==='..')||
       /[\\\x00-\x1f]/.test(path)||!/^((\d{4}\/\d{2})|Undated)\/[^/]+\/recording\.[a-z0-9]+$/i.test(path.slice(root.length)))throw Error('path');
    return ['get_temporary_link',{path}];
  }
  throw Error('operation');
}

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  const op=req.query.op;
  const post=req.method==='POST';
  const deny=(status=401)=>res.status(status).json({error:'Access unavailable'});
  if(!post||!req.headers['content-type']?.startsWith('application/json'))return deny(405);
  if(req.headers.origin&&req.headers.origin!==site)return deny(403);
  if(op==='native'){
    if(!/^[a-f0-9]{64}$/.test(owner||""))return deny();
    let stage='request';
    try{
      const {token,proof}=req.body;
      if(!/^[a-f0-9]{64}$/.test(proof))throw Error('proof');
      stage='verification';
      const sub=await identity(token,app,sha(proof).toString('hex'));
      stage='session';
      const session=await issue('native',{owner,sub},86400);
      console.info('Personal sign-in accepted');
      return res.json({session});
    }catch(e){
      // Log only fixed categories. Never log Apple claims, tokens, proofs or user identifiers.
      const reason=['binding','denied','proof','configuration'].includes(e.message)?e.message:
        ['aud','nonce','email','email_verified','iat','exp','iss'].includes(e.claim)?e.claim:
        ['ERR_JWKS_TIMEOUT','ERR_JWKS_NO_MATCHING_KEY','ERR_JWS_SIGNATURE_VERIFICATION_FAILED','ERR_JWS_INVALID'].includes(e.code)?e.code:stage;
      console.warn('Personal sign-in rejected',reason);
      return deny();
    }
  }
  const bearer=req.headers.authorization;
  try{
    if(!bearer?.startsWith('Bearer '))return deny();
    const claims=await read(bearer.slice(7),'native');
    if(!owner||claims.owner!==owner||!claims.sub)return deny();
    if(bearer&&!['index','play','session','agenda','tasks','meta','speakers','renameSpeakers'].includes(op))return deny(403);
  }catch{return deny()}
  if(op==='session')return res.json({ok:true});
  let args;
  try{args=storageRequest(op,req.body)}catch{return deny(400)}
  try{
    if(op==='tasks'&&req.body.rev&&req.body.tasks.some(t=>!t.status)){
      const old=await dropbox(...storageRequest('agenda',{}));
      if(!old.ok)return deny(409);
      const previous=new Map((await old.json()).tasks.map(t=>[t.id,t]));
      const now=new Date().toISOString();
      const tasks=req.body.tasks.map(t=>{
        if(t.status)return t;
        const before=previous.get(t.id);
        if(!before)return {...t,createdAt:now};
        if(before.done===t.done)return {...before,...t};
        return {...before,...t,status:t.done?'Completed':'Not started',completedAt:t.done?now:undefined};
      });
      args=storageRequest(op,{...req.body,tasks});
    }
    const r=await dropbox(...args);
    if(!r.ok){
      if(r.status===409&&['agenda','notes','speakers'].includes(op)&&(await r.json()).error?.path?.['.tag']==='not_found')return op==='speakers'?res.json({names:{},rev:''}):op==='agenda'?res.json({tasks:[],rev:''}):res.status(404).json({missing:true});
      return deny(r.status===409?409:502);
    }
    if(op==='index'){
      res.setHeader('X-Revision',JSON.parse(r.headers.get('Dropbox-API-Result')).rev);
      res.setHeader('Content-Type','application/octet-stream');
      return await pipeline(Readable.fromWeb(r.body),res);
    }
    if(op==='notes'){
      const rev=JSON.parse(r.headers.get('Dropbox-API-Result')).rev;
      res.setHeader('X-Revision',rev);
    }
    const result=await r.json();
    if(op==='speakers')return res.json({names:result.names,rev:JSON.parse(r.headers.get('Dropbox-API-Result')).rev});
    if(op==='agenda')return res.json({tasks:result.tasks,rev:JSON.parse(r.headers.get('Dropbox-API-Result')).rev});
    if(op==='play')return res.json({link:result.link});
    if(op==='notes')return res.json(result);
    return res.json({rev:result.rev});
  }catch{if(!res.headersSent)return deny(502);res.destroy()}
}
