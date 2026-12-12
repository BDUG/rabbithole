const {test}=require('node:test'),assert=require('node:assert/strict'),{endpoint,parseReply,complete}=require('../src/provider.cjs');
test('endpoint validation and JSON repair input',()=>{assert.equal(endpoint('http://127.0.0.1:8000/api/chat'),'http://127.0.0.1:8000/api/chat');assert.equal(endpoint('http://127.0.0.1:8000/relay',true),'http://127.0.0.1:8000/api/chat');assert.equal(endpoint('http://127.0.0.1:8000',true),'http://127.0.0.1:8000/api/chat');for(const value of ['http://remote.example/chat','https://user:key@example.com','https://example.com?api_key=secret','file:///etc/passwd'])assert.throws(()=>endpoint(value));assert.deepEqual(parseReply('```json\n{"status":"ask"}\n```'),{status:'ask'});assert.equal(parseReply('invalid JSON'),'invalid JSON');});
test('direct model request keeps key in headers and omits artificial output limit',async()=>{const request={instructions:['Public plan only'],sessionId:'id',step:1};const response=await complete({endpoint:'https://example.com/chat',model:'test',transport:'openai'},'private-key',request,null,async(url,options)=>{assert.equal(options.headers.Authorization,'Bearer private-key');assert.ok(!options.body.includes('private-key'));const body=JSON.parse(options.body);assert.equal(body.model,'test');assert.ok(!('max_tokens'in body));return new Response(JSON.stringify({choices:[{message:{content:'{"status":"ask"}'},finish_reason:'stop'}]}));});assert.equal(response.status,'ask');});
test('truncation, auth failure and network failure do not become tool actions',async()=>{const config={endpoint:'https://example.com/chat',transport:'openai'},request={instructions:[]};await assert.rejects(()=>complete(config,'',request,null,async()=>new Response('{}',{status:401})),/HTTP 401/);await assert.rejects(()=>complete(config,'',request,null,async()=>{throw Error('secret network detail');}),/could not be reached/);await assert.rejects(()=>complete(config,'',request,null,async()=>new Response(JSON.stringify({choices:[{message:{content:'{"action":'},finish_reason:'length'}]}))),/truncated/);});
test('native media travels as named provider parts through direct and relay requests',async()=>{
 const media={name:'layout.png',path:'layout.png',kind:'image',mimeType:'image/png',dataUrl:'data:image/png;base64,YQ=='};
 for(const transport of ['openai','relay']){let calls=0;const request={instructions:['Inspect references, return structured actions'],events:[{kind:'user',value:{status:'reference_files',attachments:[media]}}]};
 for(let step=1;step<=2;step++){request.step=step;await complete({endpoint:'https://example.com/chat',transport,model:'vision'},'',request,null,async(url,options)=>{calls++;const body=JSON.parse(options.body),parts=body.messages[1].content;assert.equal(parts[2].type,'image_url');assert.equal(parts[2].image_url.url,media.dataUrl);assert.match(parts[1].text,/layout.png/);assert.ok(!parts[0].text.includes('base64,'));return Response.json(transport==='relay'?{text:'{"status":"ask"}'}:{choices:[{message:{content:'{"status":"ask"}'}}]});});}assert.equal(calls,2);}
});
test('multipart responses preserve split structured text and never execute media or refusal blocks',async()=>{
 const config={endpoint:'https://example.com/chat',transport:'openai'},request={instructions:[]};
 const reply=await complete(config,'',request,null,async()=>Response.json({choices:[{message:{content:[{type:'text',text:'{"status":'},{type:'image_url',image_url:{url:'https://example.com/output.png'}},{type:'output_text',text:'"ask"}'}]}}]}));
 assert.equal(reply.status,'ask');
 for(const content of [[{type:'image_url',image_url:{url:'https://example.com/output.png'}}],[{type:'refusal',text:'{"status":"done"}'}]])await assert.rejects(()=>complete(config,'',request,null,async()=>Response.json({choices:[{message:{content}}]})),/no text/);
 await assert.rejects(()=>complete(config,'',request,null,async()=>Response.json({choices:[{message:{content:[{type:'text',text:'{"status":"done"}'}]},finish_reason:'length'}]})),/truncated/);
});
test('routed relay requests use current server routes and preserve video as native input',async()=>{
 const video={name:'clip.mp4',path:'clip.mp4',kind:'video',mimeType:'video/mp4',dataUrl:'data:video/mp4;base64,YQ=='};
 await complete({endpoint:'http://127.0.0.1:8000/api/chat',transport:'relay'},'',
  {instructions:['Inspect video'],events:[{kind:'user',value:{status:'reference_files',attachments:[video]}}]},null,async(url,options)=>{
   const body=JSON.parse(options.body);assert.ok(!('routingRevision'in body));
   assert.equal(body.messages[1].content[2].type,'video_url');assert.equal(body.messages[1].content[2].video_url.url,video.dataUrl);
   return Response.json({text:'{"status":"ask"}'});
  });
});

test('relay provider request pins the selected profile and revision',async()=>{
 await complete({endpoint:'http://127.0.0.1:8000/api/chat',transport:'relay',profileId:'provider-a',profileRevision:'provider-a@revision'},'',{instructions:['Use profile'],events:[]},null,async(url,options)=>{
  const body=JSON.parse(options.body);assert.equal(body.profileId,'provider-a');assert.equal(body.profileRevision,'provider-a@revision');assert.equal(body.app,'codingagentlib-vscode');
  return Response.json({text:'{\"status\":\"ask\"}'});
 });
});

test('default loopback transport bypasses global fetch and preserves cancellation',async()=>{
 const http=require('node:http');let calls=0;
 const server=http.createServer((req,res)=>{calls++;assert.equal(req.headers['x-architex-request'],'1');let body='';req.on('data',b=>body+=b);req.on('end',()=>{assert.ok(JSON.parse(body).messages);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:'{"status":"ask"}'}));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const original=global.fetch;global.fetch=()=>{throw Error('Electron/proxy fetch must not handle loopback');};
 try{
  const config={endpoint:`http://127.0.0.1:${server.address().port}/api/chat`,transport:'relay'};
  assert.equal((await complete(config,'',{instructions:[]},null)).status,'ask');assert.equal(calls,1);
  const abort=new AbortController();abort.abort();
  await assert.rejects(()=>complete(config,'',{instructions:[]},abort.signal),e=>e.code==='request_cancelled');
 }finally{global.fetch=original;await new Promise(resolve=>server.close(resolve));}
});

test('connection diagnostics retain only known codes and never raw network details',async()=>{
 const Recovery=require('../src/provider-recovery.cjs');
 for(const code of ['ECONNREFUSED','private-key']){
  await assert.rejects(()=>complete({endpoint:'https://example.com/chat',transport:'openai'},'',{instructions:[]},null,async()=>{throw Object.assign(Error('private-host'),{cause:{code}});}),error=>{
   const report=Recovery.from(error);assert.ok(!JSON.stringify(report).includes('private-'));
   assert.equal(report.advice.some(a=>a.includes('ECONNREFUSED')),code==='ECONNREFUSED');return true;
  });
 }
});

test('relay-wrapped upstream rejections do not retry or expose response bodies',async()=>{
 const {completeWithRetry}=require('../src/provider.cjs'),Recovery=require('../src/provider-recovery.cjs');let calls=0;
 await assert.rejects(()=>completeWithRetry({transport:'relay',endpoint:'http://127.0.0.1:8000/api/chat'},'',{instructions:[]},null,{
  transport:async()=>{calls++;return Response.json({code:'provider_http_error',providerStatus:400,error:'private upstream body'},{status:502});},
  sleep:async()=>assert.fail('A deterministic rejection must not retry')
 }),error=>{assert.equal(error.code,'provider_http');assert.equal(error.status,400);const recovery=Recovery.from(error);assert.match(recovery.title,/HTTP 400/);assert.match(recovery.advice[0],/context limit/);assert.ok(!JSON.stringify(recovery).includes('private upstream'));return true;});
 assert.equal(calls,1);
});

test('relay provider reset metadata reaches the rate-limit recovery path',async()=>{
 const {completeWithRetry}=require('../src/provider.cjs');
 await assert.rejects(()=>completeWithRetry({transport:'relay',endpoint:'http://127.0.0.1:8000/api/chat',maxModelRetries:0},'',{instructions:[]},null,{
  transport:async()=>Response.json({code:'provider_http_error',providerStatus:429,retryAfter:'120',error:'private upstream body'},{status:502}),
 }),error=>{assert.equal(error.code,'provider_rate_limit');assert.equal(error.retryAfterMs,120000);assert.ok(!error.message.includes('private upstream'));return true;});
});

test('configured extra headers reach the provider and cannot rewrite transport-owned fields',()=>{
 const {extraHeaders}=require('../src/provider.cjs');
 const gateway={'CF-Access-Client-Id':'client.access','CF-Access-Client-Secret':'gateway-secret'};
 assert.deepEqual(extraHeaders(gateway),gateway);
 for(const value of [undefined,null])assert.deepEqual(extraHeaders(value),{});
 // Reserved, hop-by-hop and malformed names stay with the transport.
 for(const bad of [{'Content-Type':'text/plain'},{Host:'evil.example'},{'Content-Length':'0'},{Connection:'close'},
  {'Transfer-Encoding':'chunked'},{Cookie:'session=1'},{'Proxy-Authorization':'Basic x'},
  {'X Bad Name':'v'},{'X-Bad:Name':'v'},{'':'v'},{'X-Inject':'a\r\nInjected: 1'},{'X-Null':'a\0b'},
  {'X-Long':'v'.repeat(10001)},{'X-Type':1},{'X-Dup':'a','x-dup':'b'}])assert.throws(()=>extraHeaders(bad));
 assert.throws(()=>extraHeaders([['X-H','v']]));
 assert.throws(()=>extraHeaders(Object.fromEntries(Array.from({length:21},(_,n)=>['X-H'+n,'v']))));
});

test('extra headers travel on direct and relay requests and may override the protocol credential',async()=>{
 const gateway={'CF-Access-Client-Id':'client.access','CF-Access-Client-Secret':'gateway-secret'};
 for(const transport of ['openai','relay']){
  let seen=null;
  await complete({endpoint:'https://example.com/api/chat',transport,model:'test',headers:gateway},'private-key',{instructions:[],sessionId:'id',step:1},null,
   async(url,options)=>{seen=options.headers;return Response.json(transport==='relay'?{text:'{"status":"ask"}'}:{choices:[{message:{content:'{"status":"ask"}'}}]});});
  assert.equal(seen['CF-Access-Client-Id'],'client.access');
  assert.equal(seen['CF-Access-Client-Secret'],'gateway-secret');
  assert.equal(seen['Content-Type'],'application/json');
 }
 // Applied after the protocol header, so a gateway scheme wins when set.
 let auth=null;
 await complete({endpoint:'https://example.com/api/chat',transport:'openai',model:'test',headers:{Authorization:'Token gateway'}},'private-key',{instructions:[]},null,
  async(url,options)=>{auth=options.headers.Authorization;return Response.json({choices:[{message:{content:'{"status":"ask"}'}}]});});
 assert.equal(auth,'Token gateway');
 // An unusable header map fails the attempt instead of sending a broken request.
 await assert.rejects(()=>complete({endpoint:'https://example.com/api/chat',transport:'openai',model:'test',headers:{Host:'evil.example'}},'',{instructions:[]},null,
  async()=>Response.json({choices:[{message:{content:'{"status":"ask"}'}}]})),/Unsupported extra provider header/);
});
