'use strict';
// One approved package, RAM only. No filesystem, shell, user-provided names, or executable handlers.
const http=require('node:http')
const {createHash,timingSafeEqual}=require('node:crypto')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const dataHash='40dcc783eb8adb8bae29f9e53cb0a05721aa2045d03bf012197812ae4f6571ac', senderHash='72829415bf1ce9cc81c130a90c8394ae3ccaf3faf3475ed27b857de77c3043aa'
const length=3826525, blockSize=196608, parts=Math.ceil(length/blockSize)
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
    if(hash(bytes)!==["fb72773e378c334f9bcee668df8ab5022782f555fe938896feac6b1fe808a511", "960414a7b2e6f6339036f798b378f8e50084b69f1f31ce3eba10eb50e779f439", "4c4eb52cad344b852a770810e60e9be0091f528a63e7b05e224c064e801832e2", "224bed9980a5d4425f87856369a10f1a453112ae8455d2363ade98a7d75077e6", "21004d3057485f3d45e18502f664a72f42d2003aef7fceb3dedfd3cd73239ecd", "b1eae98c03c700a6bd6b035eda41f3d427c878cac276f1aea2e8da90c67ec30c", "0258b71a841a28d23b071360d3cc52ea4a8cf8665032d0f26c04fc99ca40cbf0", "a6bef9ec2e2851320b6cd3a000b9a57568c64b51cf17e41c0e9c6b7ba7ddb1d5", "2173d73c12137e2f3d248c26e12e749ae2383fb9ff698296f927cbd4094397e5", "d8a87433131e564c1d55abf945b2763e3fe8a6c66c4ba372286ee3eac8896f9b", "07c2cf3cac27fab83731e18bb616fd3d5088986e819b1995cad5ccdcdde20b76", "e7cbe9442bbf019d934eac9c777ca552ab37e3c7307c7e2f6aa88dbff829bd39", "01da45c7c9b64ddb10807ad72485644cb73accd57f34a8688840ecaa9e23b318", "cc84bb274c6c954861a0e3e57703d811ace68ac184ab107ead900c4d443fa3cb", "22a31495c33049b083d5ebc24413c49012eab672e23a10e3ab659785f0f1526c", "4a2adb2f037ae5b53deea8c229a50ae6f95b84b7e4138b12c5cc3f83c7f30597", "d1f477b356361f4dc4353c71a8a3ec44b138b9d18100adada40d0cf483e41bfd", "b9bc250c706273634523a96f42f4556ab4847cb95c51c35acd561e3b2fe5911a", "256a0ab16705e22a33cf2fcad417f587f003b2d0229baf29360b0f7f78afc195", "87f602d3714f92197f82915e494de76b541e74ce81d4f49dd342bceef9385970"][i])return reply(422)
    blocks.set(i,bytes)
    return reply(204)
  }catch{return reply(400)}finally{locked=false}
})
server.requestTimeout=20000
server.listen(Number(process.env.PORT||3000),'0.0.0.0')
