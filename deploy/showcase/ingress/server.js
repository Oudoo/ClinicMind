'use strict';
// One approved package, RAM only. No filesystem, shell, user-provided names, or executable handlers.
const http=require('node:http')
const {createHash,timingSafeEqual}=require('node:crypto')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const dataHash='0405f699f76b50233c278ceeb62d0aa3cba09a6cf16885a350d8c5c2d6938018', senderHash='9b737bd0818462d020b74c731e9282ae1447bb6017a20c4eea65b6d86a4030a3'
const length=3826969, blockSize=196608, parts=Math.ceil(length/blockSize)
const receiver=process.env.DEMO_TRANSFER_READ
const readerHash=receiver&&receiver.length>50?hash('Bearer '+receiver):null
const expires=Date.now()+20*60*1000
const blocks=new Map()
let locked=false
const match=(auth,expected)=>expected&&auth.length>=50&&auth.length<100&&timingSafeEqual(Buffer.from(hash(auth)),Buffer.from(expected))
function clear(){
  for(const b of blocks.values())b.fill(0)
  blocks.clear()
}
setTimeout(clear,20*60*1000).unref()
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store, max-age=0')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Robots-Tag','noindex, nofollow')
  const reply=(code,body='')=>{res.statusCode=code;res.end(body)}
  if(!readerHash||Date.now()>expires)return reply(404)
  if(req.method==='GET'&&req.url==='/api/health')return reply(200,'waiting-for-verified-demo')
  const auth=req.headers.authorization||''
  if(match(auth,readerHash)&&req.url==='/release'&&req.method==='GET'){
    if(blocks.size!==parts)return reply(202)
    const content=Buffer.concat(Array.from({length:parts},(_,i)=>blocks.get(i)))
    if(content.length!==length||hash(content)!==dataHash){clear();return reply(422)}
    res.setHeader('Content-Type','application/octet-stream')
    res.setHeader('Content-Length',length)
    clear()
    res.on('finish',()=>content.fill(0))
    return reply(200,content)
  }
  const index=/^\/parts\/(\d{1,3})$/.exec(req.url)
  if(!index||req.method!=='POST'||!match(auth,senderHash))return reply(404)
  const i=Number(index[1]), expected=Math.min(blockSize,length-blockSize*i)
  if(i>=parts||Number(req.headers['content-length'])!==expected||req.headers['transfer-encoding'])return reply(400)
  if(locked)return reply(409)
  locked=true
  try{
    let count=0
    const chunks=[]
    for await(const b of req){count+=b.length;if(count>expected)return reply(413);chunks.push(b)}
    if(count!==expected)return reply(400)
    const bytes=Buffer.concat(chunks)
    if(hash(bytes)!==["b221e1a4be9feeea680b71e9bfcdd4e8d38631e494d466b28b455b69179ff8cc", "50f06f17ed5af8938064c193dfe7165b21f2f10a0f09fbf8d2be17b87157083b", "f2f95e78a224199d596c651c1d35823876cf45b02494d1c65a8b136ef64c48a3", "19c6c454ea3b493316f06f68b46cd60ed5bb330534a980c48564be6df444f4c7", "6c73f97363bd7d36edd01ecc1fcaf87d61c72516acd3cc8477db18cf62905503", "ced1f934fac5758baab31ed46772bcdecb22bb8a76b626f1fd3a374a82959606", "0ba76e3972fd8680aa23983ddcd647d9b8bddbe50c0e3a4a2016b686fb89247d", "922a572f9220cd5051e8ae4178dafc19084203512ecb67ada68109b2ca97cc62", "f35e273b810a0516754c3269f652bb31e8b190ae8fb755755ed571e77f8b7053", "5c56eec85a57c320acbfc8c3aa8c20b54bf02da9141b7c16e50582e756351cfb", "8511b294dd8c613edbfdc7c0debb17525bb1b3abf4113a59ae8b41eb54bcd89e", "375737d962232c65bd825473c78d5853544a3bb964dc65cd2f6e47f673d5ff3d", "5a9179180f8e6e7b0a16f409524350fb2f5e9cfa4785646df2e217f74d7be131", "43ee803cf4ffdd6adcdd383e08cd921334160572d94fa23edf93f7908e35088d", "75cf99116a684b3517e8bd3beb04ab6d4f1d667fe81bb2da2ab2076c345958d3", "56f155d6d219582271a0c057996ba021f7c3ad8ac828e953297a9e30a8451b4b", "cd6217c7bd620ef3089d710f82cfe7e1a05553e113555814b5484229c8578cb6", "1a330a8fb429bd9065fa7c39430133005d8a888a1876428bc53cccabebab912f", "2eccf3ea7398a8cc5543ce80df3ce8514eb8957d9f7c0904c9dc9c649047f657", "7c5f9dd9cd922eb95fdde39c68992897fc42dc8b551e09ee71beaf61a4f49ae9"][i])return reply(422)
    blocks.set(i,bytes)
    return reply(204)
  }catch{return reply(400)}finally{locked=false}
})
server.requestTimeout=20000
server.listen(Number(process.env.PORT||3000),'0.0.0.0')
