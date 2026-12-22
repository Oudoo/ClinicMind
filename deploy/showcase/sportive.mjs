// This workflow is restricted to the newly provisioned, empty demonstration website.
import { HostingerApi } from './hosting-client.mjs'
import { createHash,randomBytes } from 'node:crypto'
import { readFile,writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
const app='sportive'
const sport=app==='sportive'
const domain='intent-mediumspringgreen-stingray-58.hostingersite.com'
const sourceDigest='c60d57d62b80611c164ddbf2bb86ef8944ac38480b6ba69374f0d66cfc7069e3', siteDigest='8127ac50d40949997a0f07ad0d365cc2151f4281530dd06fa99657201240c09c'
const client=new HostingerApi()
const hash=x=>createHash('sha256').update(x).digest('hex')
const mark=s=>hash([s.username,s.order_id,s.domain,s.root_directory,s.created_at].join('|'))
const check=(ok,msg)=>{if(!ok)throw new Error('GUARD '+msg)}
const rows=x=>{const items=Array.isArray(x)?x:x?.data;check(Array.isArray(items),'unexpected response format');return items}
let stage='source'
async function call(name,args){stage=name;return client.call(name,args,20*60*1000)}
async function variables(target){
 const result=await call('hosting_nodejs_list-environment-variables',target)
 const list=rows(result?.env_vars??result?.variables??result)
 return new Set(list.map(v=>typeof v==='string'?v:v.key??v.name))
}
async function verifyHealth(target){
 let last=0
 for(let i=0;i<30;i++){
   try{
    const result=await fetch('https://'+domain+'/api/health',{redirect:'error',signal:AbortSignal.timeout(12000)})
    last=result.status
    const v=await result.json()
    if(result.ok&&(sport?v.ok===true&&v.database==='up':v.status==='ok'&&v.edition==='dawak-egypt'&&v.database?.reachable===true)){
      console.log('RESULT health verified',domain)
      return
    }
   }catch{}
   if([4,13].includes(i)&&last>=500)await call('hosting_nodejs_restart-application',target)
   await sleep(10000)
 }
 throw new Error('GUARD HTTPS health unavailable '+last)
}
async function main(){
 const file=path.resolve('deploy/showcase/application.zip')
 if(sport){
    const result=await fetch('https://raw.githubusercontent.com/Oudoo/Sportive-Hub-Website/519e0c306e08e86478a305f0bda1fa83865e635f/deploy/showcase/application.zip',{redirect:'error',signal:AbortSignal.timeout(45000)})
    check(result.ok,'public release missing')
    await writeFile(file,new Uint8Array(await result.arrayBuffer()),{flag:'wx'})
 }
 check(hash(await readFile(file))===sourceDigest,'archive mismatch')
 await client.start()
 const all=rows(await call('hosting_websites_list',{per_page:100}))
 const found=all.filter(s=>s.domain===domain)
 check(found.length===1&&mark(found[0])===siteDigest,'new site identity changed')
 const site=found[0], username=site.username, target={username,domain}
 check(/^u[0-9]+$/.test(username),'unrecognized account')
 check(site.root_directory.startsWith('/home/'+username+'/') && site.root_directory.includes('public_html')&&!site.root_directory.includes('..'),'unexpected site root')
 check(!all.some(s=>s.username===username&&s.domain!==domain&&(s.root_directory===site.root_directory||s.root_directory?.startsWith(site.root_directory+'/'))),'shared directory')
 const builds=async()=>rows(await call('hosting_nodejs_list-builds',{...target,per_page:10}))
 check((await builds()).length===0,'previous build found')
 const vars=await variables(target)
 const env=sport?{NODE_ENV:'production',DEMO_MODE:'1',APP_URL:'https://'+domain,AUTH_SECRET:randomBytes(48).toString('base64url')}:
 {NODE_ENV:'production',DEMO_MODE:'true',SESSION_SECRET:randomBytes(48).toString('base64url'),DATA_DIR:'/home/'+username+'/dawak-egypt-demo-data/'+domain,PUBLIC_BASE_URL:'https://'+domain,TRUST_PROXY_HOPS:'1'}
 if(vars.size===0){
  await call('hosting_nodejs_replace-environment-variables',{...target,env_vars:Object.entries(env).map(([key,value])=>({key,value}))})
  console.log('STAGE isolated settings saved')
 }
 let keys=await variables(target)
 check(Object.keys(env).every(k=>keys.has(k)),'expected demo keys missing')
 if(sport){
  const dbkeys=['DATABASE_URL','DB_USER','DB_HOST','DB_PORT','DB_NAME','DB_PASSWORD']
  if(!dbkeys.some(k=>keys.has(k))){
   check(keys.size===Object.keys(env).length,'site has unrelated settings')
   await call('hosting_databases_setup-website',target)
   console.log('STAGE dedicated database created')
  }
  for(let i=0;i<10;i++){keys=await variables(target);if(dbkeys.every(k=>keys.has(k)))break;await sleep(4000)}
  check(dbkeys.every(k=>keys.has(k)),'incomplete database setup')
  check(keys.size===Object.keys(env).length+dbkeys.length,'unexpected keys')
 }else{check(keys.size===Object.keys(env).length,'unexpected demo keys')}
 check((await builds()).length===0,'other build detected')
 console.log('STAGE uploading verified source',domain)
 const params=sport?{appType:'next',nodeVersion:22,buildScript:'build:hostinger',outputDirectory:'.next'}:
 {appType:'express',nodeVersion:24,entryFile:'server.js',buildScript:null,outputDirectory:null}
 const res=await call('hosting_deploy',{domain,path:file,type:'nodejs',packageManager:'npm',rootDirectory:'.',...params})
 const uuid=res?.buildUuid
 check(typeof uuid==='string'&&uuid.length>12,'no build receipt')
 console.log('STAGE accepted build',domain)
 let built=false
 for(let i=0;i<120;i++){
   await sleep(15000)
   const row=await call('hosting_nodejs_build',{...target,uuid})
   check(row.uuid===uuid,'unexpected build')
   if(row.state==='completed'){built=true;break}
   if(/^(failed|error|cancel)/.test(row.state))throw new Error('GUARD deployment build failed')
 }
 check(built,'build pending')
 console.log('STAGE build complete',domain)
 await verifyHealth(target)
}
main().catch(e=>{
 const reason=e.message.startsWith('GUARD ')?e.message:e.message.match(/\b[45]\d\d\b|ETIMEDOUT|ENETUNREACH|unknown operation|not found|ECONNRESET|Pre-upload request failed|invalid settings|unrecognized/i)?.[0]??'provider response unavailable'
 console.error('FAIL',domain,stage,reason)
 process.exitCode=1
}).finally(()=>client.stop())
