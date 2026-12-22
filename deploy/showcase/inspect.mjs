import {HostingerApi} from './hosting-client.mjs'
const api=new HostingerApi()
const rows=x=>Array.isArray(x)?x:(x.data??[])
const targets=['intent-mediumspringgreen-stingray-58.hostingersite.com','fit-cyan-badger-03.hostingersite.com']
await api.start()
try{
 for(const domain of targets){
  const sites=rows(await api.call("hosting_websites_list",{domain})).filter(r=>r.domain===domain)
  if(sites.length!==1){console.log('FAIL unavailable',domain);continue}
  const target={domain,username:sites[0].username}
  const out=await api.call('hosting_nodejs_list-builds',target)
  const builds=rows(out)
  const ssl=await api.call('hosting_ssl_status',target)
  console.log('STAGE inventory',domain,'TLS',ssl.status,'builds',builds.length,builds[0]?.state)
  const raw=JSON.stringify(await api.call("hosting_nodejs_runtime-logs",{...target,period:"1h",levels:["ERROR","WARN"]}))
  const hints=raw.match(/(?:hosted_demo_[a-z_]+|SQLITE_[A-Z_]+|EACCES|ETIMEDOUT|EADDRINUSE|EPIPE|ENOSPC|ERR_HTTP_HEADERS_SENT|ENOMEM|ERR_SQLITE_ERROR|EPERM|TypeError|ReferenceError|RangeError|session store|PrismaClientInitializationError|Segmentation fault|Too many requests|out of memory|permission denied|Database is locked|database is busy|cannot find module|SyntaxError|too many connections|container|ECONNRESET|Passenger|SIGTERM|signal 9|killed|worker failed)/ig)
  console.log('RESULT runtime',domain,'matched issues',hints?.length??0,[...new Set(hints??[])].slice(0,12).join(','))
  if(domain.startsWith("fit-")){
   const hash=(await import('node:crypto')).createHash('sha256').update(JSON.stringify(builds.map(b=>b.uuid))).digest("hex")
   console.log("STAGE demo deployment fingerprint",hash)
  }

 }
}catch(e){console.log("FAIL inventory",e.message.match(/\b[45]\d\d\b/)?.[0]??"unavailable");process.exitCode=1}finally{api.stop()}
