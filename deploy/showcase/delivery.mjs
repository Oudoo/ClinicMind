// This workflow is restricted to the newly provisioned Dawak demonstration website.
import { HostingerApi } from './hosting-client.mjs'
import { createHash,randomBytes } from 'node:crypto'
import { writeFile,unlink } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
const app='dawak'
const sport=app==='sportive'
const domain='fit-cyan-badger-03.hostingersite.com'
const sourceDigest='0405f699f76b50233c278ceeb62d0aa3cba09a6cf16885a350d8c5c2d6938018', siteDigest='70357e0a595dd9e3d854cbc354e2409ef76482a303c6439ab4ff8899ba3fb7ee'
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
    if(result.ok&&(sport?v.ok===true&&v.database==='up':v.status==='ok'&&v.database?.reachable===true)){
      const brand=await fetch('https://'+domain+'/api/branding',{redirect:'error',signal:AbortSignal.timeout(12000)})
      if(!brand.ok||(await brand.json()).currency!=='EGP')continue
      const entry=await fetch('https://'+domain+'/index.html',{redirect:'error',signal:AbortSignal.timeout(12000)})
      if(!entry.ok||!(await entry.text()).includes('/js/app.js'))continue
      console.log('RESULT health verified',domain)
      return
    }
   }catch{}
   if([4,13].includes(i)&&last>=500)await call('hosting_nodejs_restart-application',target)
   await sleep(10000)
 }
 throw new Error('GUARD HTTPS health unavailable '+last)
}

async function upload(file,target){
 const params={appType:'express',nodeVersion:24,entryFile:'server.js',buildScript:null,outputDirectory:null}
 const res=await call('hosting_deploy',{domain,path:file,type:'nodejs',packageManager:'npm',rootDirectory:'.',...params})
 const uuid=res?.buildUuid
 check(typeof uuid==='string'&&uuid.length>12,'no build receipt')
 console.log('STAGE accepted build',domain)
 let built=false
 for(let i=0;i<120;i++){
   await sleep(9000)
   const row=await call('hosting_nodejs_build',{...target,uuid})
   check(row.uuid===uuid,'unexpected build')
   if(row.state==='completed'){built=true;break}
   if(/^(failed|error|cancel)/.test(row.state))throw new Error('GUARD deployment build failed')
 }
 check(built,'build pending')
 console.log('STAGE build complete',domain)
 return uuid
}
async function writeSettings(target,env){
 await call("hosting_nodejs_replace-environment-variables",{...target,env_vars:Object.entries(env).map(([key,value])=>({key,value}))})
 const seen=await variables(target)
 check(Object.keys(env).every(k=>seen.has(k)) && Object.keys(env).length===seen.size,'unexpected settings')
}
async function main(){
 await client.start()
 const all=rows(await call('hosting_websites_list',{per_page:100}))
 const found=all.filter(s=>s.domain===domain)
 check(found.length===1&&mark(found[0])===siteDigest,'new site identity changed')
 const site=found[0], username=site.username, target={username,domain}
 check(/^u[0-9]+$/.test(username),'unrecognized account')
 check(site.root_directory.startsWith('/home/'+username+'/') && site.root_directory.includes('public_html')&&!site.root_directory.includes('..'),'unexpected site root')
 check(!all.some(s=>s.username===username&&s.domain!==domain&&(s.root_directory===site.root_directory||s.root_directory?.startsWith(site.root_directory+'/'))),'shared directory')
 const builds=async()=>rows(await call('hosting_nodejs_list-builds',{...target,per_page:10}))
 const previous=await builds()
 const digest=versions=>hash(JSON.stringify(versions.map(b=>b.uuid)))
 check(previous.length===2&&previous[0].state==='completed'&&digest(previous)==='5c30170db1f0dd3fa084911be37f84ac123f2a03124051a0d3ddefb5b5051fc5','unexpected demo version')

 const existing=await variables(target)
 check(existing.size===6&&['NODE_ENV','DEMO_MODE','SESSION_SECRET','DATA_DIR','PUBLIC_BASE_URL','TRUST_PROXY_HOPS'].every(k=>existing.has(k)),'unexpected demo settings')
 const reader=randomBytes(48).toString('base64url')
 await writeSettings(target,{NODE_ENV:'production',DEMO_TRANSFER_READ:reader})
 const boot=await upload(path.resolve('deploy/showcase/ingress'),target)
 console.log('STAGE waiting for verified release',domain)
 let payload
 for(let i=0;i<105;i++){
   try{
     const r=await fetch('https://'+domain+'/release',{headers:{authorization:'Bearer '+reader,'cache-control':'no-store'},signal:AbortSignal.timeout(18000),redirect:'error'})
     if(r.status===200){
       const bytes=new Uint8Array(await r.arrayBuffer())
       if(hash(bytes)===sourceDigest){payload=bytes;break}
     }
     if([9,21].includes(i)&&r.status>=500)await call('hosting_nodejs_restart-application',target)
   }catch{}
   await sleep(6000)
 }
 check(payload&&hash(payload)===sourceDigest,'private upload missing or mismatched')
 console.log('STAGE verified pinned app release')
 const history=await builds()
 check(history.length===3&&history[0].uuid===boot&&digest(history.slice(1))===digest(previous),'unexpected build history')
 const keys=await variables(target)
 check(keys.size===2&&keys.has('NODE_ENV')&&keys.has('DEMO_TRANSFER_READ'),'settings changed')
 const env={NODE_ENV:'production',DEMO_MODE:'true',SESSION_SECRET:randomBytes(48).toString('base64url'),DATA_DIR:'/home/'+username+'/dawak-egypt-demo-data/'+domain,PUBLIC_BASE_URL:'https://'+domain,TRUST_PROXY_HOPS:'1'}
 await writeSettings(target,env)
 const file=path.join(process.env.RUNNER_TEMP,'demo-'+randomBytes(16).toString('hex')+'.zip')
 await writeFile(file,payload,{flag:'wx',mode:0o600})
 payload.fill(0)
 try{ await upload(file,target) }finally{await unlink(file)}
 await verifyHealth(target)
}
main().catch(e=>{
 const reason=e.message.startsWith('GUARD ')?e.message:e.message.match(/\b[45]\d\d\b|ETIMEDOUT|ENETUNREACH|unknown operation|not found|ECONNRESET|Pre-upload request failed|invalid settings|unrecognized/i)?.[0]??'provider response unavailable'
 console.error('FAIL',domain,stage,reason)
 process.exitCode=1
}).finally(()=>client.stop())
