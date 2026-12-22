import os,json,urllib.request,urllib.error,sys,re,uuid
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
opener=urllib.request.build_opener(NoRedirect)
def get(path):
    req=urllib.request.Request("https://developers.hostinger.com/api/"+path, headers={"Accept":"application/json","Authorization":"Bearer "+os.environ["HOSTINGER_API_TOKEN"]})
    try:
        with opener.open(req,timeout=20) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit("Hostinger HTTP "+str(e.code))
def rows(path):
    items=[]
    for page in range(1,31):
        data=get("hosting/v1/"+path+("?page=" if "?" not in path else "&page=")+str(page))
        if isinstance(data,list):return items+data
        items.extend(data["data"])
        if len(items)>=int(data.get("meta",{}).get("total",len(items))):return items
    sys.exit("Inventory incomplete")
sites=rows("websites")
orders=rows("orders")
parents={str(s["order_id"]) for s in sites if s.get("domain") in ("growcdx.com","cm.growcdx.com")}
active=[o for o in orders if str(o.get("id")) in parents and o["status"]=="active" and re.search("cloud|business",str(o.get("plan","")),re.I)]
print("PLAN",len(active)==1,"PARENT",any(s.get("domain")=="growcdx.com" for s in sites))
zone=get("dns/v1/zones/growcdx.com")
if not isinstance(zone,list):sys.exit("Unexpected DNS response")
for label in ["sportive-demo","dawakegypt"]:
    domain=label+".growcdx.com"
    taken=any(s.get("domain")==domain for s in sites)
    dns=any(x["name"].rstrip(".").lower() in {label,domain,"www."+label,"www."+domain} for x in zone)
    print("DEMO",domain,"existing site",taken,"existing DNS",dns)
found=False
for inst in rows('git/installations?provider=github&status=active'):
    iid=str(uuid.UUID(inst["uuid"]))
    repos=rows('git/installations/'+iid+'/repositories')
    if any(str(r.get("owner","")).lower()=="oudoo" and r.get("name","").lower()=="dawak-egypt" for r in repos):
        found=True
        break
print("PRIVATE_SOURCE_AVAILABLE",found)
