import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair, SignJWT} from 'jose';
import {createHash} from 'node:crypto';
import handler,{identity,storageRequest} from './api/apple.js';
const {publicKey,privateKey}=await generateKeyPair('RS256');
const hash=value=>createHash('sha256').update(value).digest();
const email='owner@example.test',owner=hash(email).toString('hex');
const app='dev.ketanrajpal.personal';
const sign=changes=>new SignJWT({sub:'123',email,email_verified:true,nonce:'nonce',iss:'https://appleid.apple.com',aud:app,...changes}).setIssuedAt().setExpirationTime('5m').setProtectedHeader({alg:'RS256'}).sign(privateKey);
test('Apple token must be authentic, fresh, nonce-bound and match the verified owner',async()=>{
 const verify=async changes=>identity(await sign(changes),app,'nonce',null,publicKey,owner);
 assert.ok(await verify({}));
 for(const changes of [{nonce:'different'},{email_verified:false},{email:'other@example.test'},{iss:'wrong'},{aud:app+'.web'}])await assert.rejects(verify(changes));
 await assert.rejects(identity(await sign({}),app,'nonce',null,(await generateKeyPair('RS256')).publicKey,owner));
});
test('web hybrid login binds the code',async()=>{
 const token=await sign({aud:app+'.web',c_hash:hash('code').subarray(0,16).toString('base64url')});
 assert.ok(await identity(token,app+'.web','nonce','code',publicKey,owner));
 await assert.rejects(identity(token,app+'.web','nonce','other',publicKey,owner));
});
test('storage gateway restricts paths and writes',()=>{
 assert.equal(storageRequest('save',{items:{},path:'/other'})[1].path,'/Library/personal.json');
 assert.equal(storageRequest('index',{})[1].path,'/Library/pocket.sqlite');
 assert.equal(storageRequest('play',{path:'/Pocket Recordings/2026/01/Meet/recording.m4a'})[0],'get_temporary_link');
 for(const path of ['/other','/Pocket Recordings/2026/01/../recording.wav','/Library/pocket.sqlite'])assert.throws(()=>storageRequest('play',{path}));
 assert.throws(()=>storageRequest('delete',{}));
});
test('no session means no library access',async()=>{
 for(const op of ['notes','meta','save','index','play','agenda','tasks']){
 const r={setHeader(){},status(s){this.code=s;return this},json(){}};
 await handler({method:'POST',query:{op},headers:{'content-type':'application/json'}},r);
 assert.equal(r.code,401);
 }
});
test('agenda is isolated and revision protected',()=>{
 const task={id:'12345678-1234-1234-abcd-123456789012',source:'rec',text:'Call Sam',done:false};
 const [,args,data]=storageRequest('tasks',{rev:'abcdef',tasks:[task],path:'/other'});
 assert.equal(args.path,'/Library/agenda.json');
 assert.equal(args.mode.update,'abcdef');
 assert.equal(args.strict_conflict,true);
 assert.equal(JSON.parse(data).tasks[0].source,'rec');
 const rich={...task,status:'In progress',description:'Details',createdAt:'2026-12-29T12:00:00Z'};
 const round=t=>JSON.parse(storageRequest('tasks',{rev:'',tasks:[t]})[2]).tasks[0];
 assert.deepEqual(round(rich),rich);
 assert.throws(()=>round({...rich,done:true}));
 assert.throws(()=>round({...rich,status:'invalid'}));
 assert.throws(()=>round({...rich,createdAt:'invalid'}));
 assert.throws(()=>round({...rich,description:'x'.repeat(4001)}));
 assert.throws(()=>storageRequest('tasks',{rev:'',tasks:[task,task]}));
 assert.throws(()=>storageRequest('tasks',{rev:'bad!',tasks:[]}));
 assert.throws(()=>storageRequest('tasks',{rev:'',tasks:[{...task,text:''}]}));
});
test('speaker aliases are private, revision checked and isolated from the archive',async()=>{
 const names={abc:{'Speaker 1':'Sam'}};
 const [,args,body]=storageRequest('renameSpeakers',{names,rev:'abcd',path:'/other'});
 assert.equal(args.path,'/Library/speakers.json');
 assert.equal(args.mode.update,'abcd');
 assert.equal(args.strict_conflict,true);
 assert.deepEqual(JSON.parse(body).names,names);
 assert.throws(()=>storageRequest('renameSpeakers',{names:{abc:{speaker:''}},rev:''}));
 for(const op of ['speakers','renameSpeakers']){
  const r={setHeader(){},status(s){this.code=s;return this},json(){}};
  await handler({method:'POST',query:{op},headers:{'content-type':'application/json'}},r);
  assert.equal(r.code,401);
 }
});
test('retired web login and cookie sessions cannot open the library',async()=>{
 for(const [method,op,expected] of [['GET','start',405],['POST','agenda',401]]){
  const res={setHeader(){},status(s){this.code=s;return this},json(){}};
  await handler({method,query:{op},headers:{'content-type':'application/json'},cookies:{'__Host-session':'retired'}},res);
  assert.equal(res.code,expected);
 }
});
