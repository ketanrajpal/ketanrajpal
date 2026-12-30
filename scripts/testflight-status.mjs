import {sign} from 'node:crypto';
const env=process.env;
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
async function status(){
  const now=Math.floor(Date.now()/1000);
  const head=encode({alg:'ES256',kid:env.KEY_ID,typ:'JWT'})+'.'+encode({iss:env.ISSUER,iat:now,exp:now+300,aud:'appstoreconnect-v1'});
  const jwt=head+'.'+sign('sha256',Buffer.from(head),{key:env.KEY,dsaEncoding:'ieee-p1363'}).toString('base64url');
  async function call(path){
    const url=new URL('https://api.appstoreconnect.apple.com');
    const [route,query='']=path.split('?');
    url.pathname='/v1/'+route;
    url.search=query;
    const r=await fetch(url,{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'}});
    const result=await r.json();
    if(!r.ok)throw new Error('Apple HTTP '+r.status+' '+result.errors?.[0]?.code);
    return result.data;
  }
  const bundle='dev.ketanrajpal.personal';
  const [app]=await call('apps?filter[bundleId]='+bundle);
  if(app?.attributes?.bundleId!==bundle)throw new Error('Bundle unavailable');
  // An uploaded package can be visible here before a build is available.
  const uploads=await call('apps/'+encodeURIComponent(app.id)+'/buildUploads?sort=-uploadedDate&limit=3')
    .catch(()=>call('apps/'+encodeURIComponent(app.id)+'/buildUploads?limit=50')).catch(()=>[]);
  for(const {attributes:a} of uploads.sort((x,y)=>(Date.parse(y.attributes.uploadedDate)||0)-(Date.parse(x.attributes.uploadedDate)||0)).slice(0,3)){
    console.log('Package status',JSON.stringify({version:a.cfBundleVersion,date:a.uploadedDate,state:a.state?.state??(typeof a.state==='string'?a.state:undefined),codes:a.state?.errors?.map(e=>e.code)}));
  }
  const builds=await call('builds?filter[app]='+encodeURIComponent(app.id)+'&sort=-uploadedDate&limit=3');

  for(const build of builds){
    const {version,processingState,expired,uploadedDate,minOsVersion,usesNonExemptEncryption}=build.attributes;
    const detail=await call('builds/'+encodeURIComponent(build.id)+'/buildBetaDetail').catch(()=>null);
    console.log('Build status',JSON.stringify({version,processingState,expired,uploadedDate,minOsVersion,usesNonExemptEncryption,internal:detail?.attributes.internalBuildState}));
  }
  const groups=await call('betaGroups?filter[app]='+app.id);
  for(const group of groups.filter(g=>g.attributes.isInternalGroup)){
    const assigned=await call('betaGroups/'+encodeURIComponent(group.id)+'/relationships/builds?limit=200').catch(()=>null);
    const testers=await call('betaGroups/'+encodeURIComponent(group.id)+'/relationships/betaTesters?limit=200').catch(()=>null);
    console.log('Internal group',JSON.stringify({auto:group.attributes.hasAccessToAllBuilds,testers:testers?.length,versions:assigned?.length!=null?builds.filter(b=>assigned.some(a=>a.id===b.id)).map(b=>b.attributes.version):null}));
  }
}
try { await status(); } catch { console.error('Could not read TestFlight status'); process.exitCode=1; }
