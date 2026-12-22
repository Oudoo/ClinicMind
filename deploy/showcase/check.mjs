import { HostingerApi } from "./hosting-client.mjs";
const client = new HostingerApi();
const rows = (v) => { if (Array.isArray(v)) return v; if(Array.isArray(v?.data))return v.data; throw new Error("Unexpected list type") };
let operation = "start";
async function request(op, params) {
  operation=op;
  return rows(await client.call(op,params));
}
try {
  await client.start();
  const sites=await request("hosting_websites_list",{per_page:100});
  const orders=await request("hosting_orders_list",{});
  const parents=new Set(sites.filter(x=>["growcdx.com","cm.growcdx.com"].includes(x.domain)).map(x=>String(x.order_id)));
  const plans=orders.filter(x=>parents.has(String(x.id))&&x.status==="active"&&/cloud|business/i.test(x.plan?.name??x.plan));
  console.log("PLAN",plans.length===1,"PARENT",sites.some(x=>x.domain==="growcdx.com"));
  const dns = await import("node:dns/promises");
  for(const label of ["sportive-demo","dawakegypt"]){
    const domain=label+".growcdx.com";
    const validation=await Promise.all([domain,"www."+domain].map(async host=>{
      try {await dns.resolve4(host);return "taken"}catch(e){return e.code==="ENOTFOUND"?"absent":"uncertain"}
    }))
    console.log("DEMO",domain,"existing site",sites.some(s=>s.domain===domain),"DNS root and www",validation.join(","));
  }
  const zone = "growcdx.com";
  const ns = await dns.resolveNs(zone);
  console.log("DEMO DNS provider",ns.every(n=>n.endsWith("dns-parking.com"))?"Hostinger":"Other");
  try {
    const records=await request("dns_records_list",{domain:zone});
    for(const label of ["sportive-demo","dawakegypt"]){
      const domain=label+"."+zone;
      const used=records.some(x=>[domain,label,"www."+domain,"www."+label].includes(x.name.toLowerCase().replace(/\.$/,"")));
      console.log("DEMO",domain,"existing DNS",used);
    }
  } catch(e){console.log("DEMO DNS zone inventory unavailable",e.message.match(/\b[45]\d\d\b/)?.[0])}
  const installations=await request("hosting_git_list-installations",{provider:"github",status:"active"});
  let found=false;
  for(const inst of installations){
    const repos=await request("hosting_git_list-installation-repositories",{uuid:inst.uuid});
    if(repos.some(r=>String(r.owner).toLowerCase()==="oudoo"&&r.name?.toLowerCase()==="dawak-egypt")){found=true;break}
  }
  console.log("PRIVATE_SOURCE_AVAILABLE",found);
} catch(e) {
  console.error("Check failure",operation,e.message.match(/\b[45]\d\d\b|ETIMEDOUT|Unexpected list type|ENETUNREACH|not found|unknown operation/i)?.[0]??"provider response unavailable");
  process.exitCode=1;
} finally {client.stop()}
