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
  if(builds[0]?.state==='failed'){
    const answer=await api.call('hosting_get-deployment',{domain,buildUuid:builds[0].uuid,fromLine:0})
    const t=JSON.stringify(answer.logs??'')
    const hints=t.match(/(?:P[12]\d\d\d|EACCES|ENOMEM|EPERM|EAGAIN|ETIMEDOUT|ERESOLVE|MODULE_NOT_FOUND|Cannot find module|Missing script|SyntaxError|database connection|Unknown database|PrismaClientInitializationError|Invalid deployment configuration|Cannot find name|Type error|demo database|demo authentication|session secret|module not found|ERROR 1\d\d\d|out of memory|permission denied|cannot fetch|invalid argument|EHOSTUNREACH|npm error [a-z]+|Failed to compile)/ig)
    console.log('PROBLEM build hints',[...new Set(hints??[])].slice(0,14).join(','))
  }
 }
}catch(e){console.log("FAIL inventory",e.message.match(/\b[45]\d\d\b/)?.[0]??"unavailable");process.exitCode=1}finally{api.stop()}
