'use strict';

// Host simulation only: these callbacks do not capture or control the real desktop.
const {createDesktopCapability}=require('../javascript/desktop-capability.js');
const capability=createDesktopCapability({
  sessionId:'demo-session',
  capture:async()=>({
    screenId:'primary',revision:'frame-1',width:1,height:1,
    mimeType:'image/png',
    dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII='
  }),
  approve:async({action})=>{
    // Replace with a host prompt that displays the complete action before approval.
    console.log('Host approval requested:',action.type);
    return true;
  },
  execute:async({action})=>({simulated:true,actionType:action.type}),
  onEvent:event=>console.log('Audit:',event.kind,event.actionType)
});

(async()=>{
  const frame=await capability.captureScreen();
  console.log('Capture result:',frame.status,frame.screenshot?.screenId,frame.screenshot?.revision);
  if(frame.status==='completed'){
    const result=await capability.perform({type:'click',screenId:frame.screenshot.screenId,screenRevision:frame.screenshot.revision,x:0,y:0});
    console.log('Input result:',result.status,result.observation);
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
