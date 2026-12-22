import {HostingerApi} from './hosting-client.mjs'
import * as dns from 'node:dns/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {createHash} from 'node:crypto'
const api = new HostingerApi()
const names = ['sportive-demo.growcdx.com','dawakegypt.growcdx.com']
let stage='start'
function demand(ok,reason){ if(!ok)throw new Error('GUARD '+reason) }
async function call(operation,args){
  stage=operation
  return api.call(operation,args)
}
const rows=x=>{const value=Array.isArray(x)?x:x?.data;demand(Array.isArray(value),'inventory format');return value}
const mark=s=>createHash('sha256').update([s.username,s.order_id,s.domain,s.root_directory,s.created_at].join('|')).digest('hex')
async function provision(domain){
  stage="validation"

  const sites=rows(await call('hosting_websites_list',{domain:'growcdx.com',per_page:100}))
  const parent=sites.find(i=>i.domain==='growcdx.com')
  demand(parent&&parent.username&&parent.order_id,'no unambiguous parent')
  demand(!sites.some(s=>s.domain===domain),'name already taken')
  const orders=rows(await call('hosting_orders_list',{per_page:100}))
  const plan=orders.find(o=>String(o.id)===String(parent.order_id)&&o.status==='active'&&/cloud|business/i.test(o.plan?.name??o.plan))
  demand(plan,'hosting plan unsupported')
  const order_id=Number(plan.id)
  demand(Number.isSafeInteger(order_id)&&order_id>0,'invalid order')
  const label=domain.split('.')[0];
  const available=await call('hosting_domains_generate-free-subdomain',{})
  const fresh=available?.domain??available?.subdomain??(typeof available==='string'?available:null)
  if(typeof fresh!=='string'){console.log("PROBLEM free domain schema",Object.keys(available??{}).filter(v=>/^[a-z_]{1,20}$/.test(v)).join(","))}
  demand(typeof fresh==='string'&&/^[a-z0-9-]+\.hostingersite\.com$/.test(fresh),'unexpected free demo hostname')
  domain=fresh
  console.log("DEMO assigned",label,domain)
  const old=rows(await call('hosting_websites_list',{domain,per_page:100}))
  demand(!old.some(x=>x.domain===domain),'free hostname already in use')
  const pending=rows(await call('hosting_websites_list-setups',{order_id,domain}))
  demand(!pending.some(o=>o.domain===domain&&o.status!=='failed'),'existing website setup')
  console.log('STAGE new demo',domain)
  const ack=await call('hosting_websites_start-setup',{order_id,domain}).catch(e=>{
      if(/422|403/.test(e.message)){
        const safe=e.message.replace(/https?:[^ ]*/ig,'[link]').replace(/[^ ]+@[^ ]+/g,'[account]').replace(/\b(u?\d{5,}|[\w-]{25,})\b/gi,'[id]').replace(/[\r\n]/g,' ')
        console.log('PROBLEM validation',safe.slice(0,460))
      }
      throw e
  })
  demand(ack.domain===domain&&ack.username===parent.username,'unexpected setup identity')
  console.log('STAGE accepted',domain)
  for(let attempt=0;attempt<36;attempt++){
    await sleep(11000)
    const setups=rows(await call('hosting_websites_list-setups',{order_id,domain}))
    const own=setups.find(x=>x.domain===domain&&x.username===parent.username&&x.created_at===ack.created_at)
    if(own?.status==='failed')throw new Error('GUARD setup failed')
    if(own?.status!=='completed')continue
    const site=rows(await call('hosting_websites_list',{domain})).find(s=>s.domain===domain)
    if(!site)continue
    demand(site.username===parent.username&&String(site.order_id)===String(order_id)&&site.root_directory&&site.root_directory!==parent.root_directory,'site not isolated')
    console.log('RESULT NEW',domain,mark(site))
    return
  }
  throw new Error('GUARD setup not yet confirmed')
}
try{
  await api.start()
  for(const name of names){
    try{await provision(name)}
    catch(e){
      const reason=e.message.startsWith('GUARD ')?e.message:e.message.match(/\b[45]\d\d\b|ETIMEDOUT|ENETUNREACH|not found|unknown operation/i)?.[0]??'provider response unavailable'
      console.error('FAIL',name,stage,reason)
      process.exitCode=1;break
    }
  }
}finally{api.stop()}
