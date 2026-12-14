/** Support-desk host integration: read a ticket and stage a reply for review. */
'use strict';
const {EmbeddedAgent}=require('../javascript');

function createSupportDesk({getTicket,stageReply,onEvent=()=>{}}) {
  if(typeof getTicket!=='function'||typeof stageReply!=='function') throw Error('Provide getTicket and stageReply host callbacks');
  const agent=new EmbeddedAgent({onEvent});
  agent.addTool('get_ticket',async({ticketId})=>{
    const ticket=await getTicket(ticketId);
    if(!ticket||ticket.id!==ticketId) throw Error('Ticket not found');
    return {id:ticket.id,subject:ticket.subject,customerMessage:ticket.customerMessage,status:ticket.status};
  },{description:'Read a support ticket available to this agent',parameters:{type:'object',required:['ticketId'],properties:{ticketId:{type:'string'}},additionalProperties:false}});
  agent.addTool('stage_reply',async({ticketId,body},turn)=>{
    if(typeof body!=='string'||!body.trim()||body.length>4000) throw Error('Reply must contain 1–4000 characters');
    const ticket=await getTicket(ticketId);
    if(!ticket||ticket.id!==ticketId||ticket.status!=='open') throw Error('Ticket is missing or no longer open');
    // Queue for an authorized human. This callback must not send the reply.
    return await stageReply({ticketId,body:body.trim(),expectedRevision:ticket.revision,callId:turn.callId});
  },{permission:'edits',description:'Stage a reply for a human to review; never sends it',parameters:{type:'object',required:['ticketId','body'],properties:{ticketId:{type:'string'},body:{type:'string',maxLength:4000}},additionalProperties:false}});
  return agent;
}
module.exports={createSupportDesk};

if(require.main===module)(async()=>{
  const ticket={id:'T-1042',subject:'Cannot reset my password',customerMessage:'The reset link expired.',status:'open',revision:'7'};
  const drafts=[];
  const agent=createSupportDesk({getTicket:id=>id===ticket.id?{...ticket}:null,stageReply:draft=>{drafts.push(draft);return {queued:true,approved:false};},onEvent:event=>console.log(event.kind)});
  const result=await agent.run({goal:'Draft a helpful response to ticket T-1042',allowEdits:true,model:request=>{
    const seen=request.events.some(e=>e.kind==='observation'&&e.value.tool==='get_ticket'&&e.value.ok);
    const staged=request.events.some(e=>e.kind==='observation'&&e.value.tool==='stage_reply'&&e.value.ok);
    let action=null,status='done',summary='Draft staged for human review.';
    if(!seen){status='act';action={tool:'get_ticket',args:{ticketId:'T-1042'}};}
    else if(!staged){status='act';action={tool:'stage_reply',args:{ticketId:'T-1042',body:'Sorry the link expired. Please request a new password reset link and use it within the stated time. If it still fails, reply here and we will help.'}};}
    return {sessionId:request.sessionId,step:request.step,status,plan:'Read the ticket and prepare a reviewable reply',action,summary};
  }});
  console.log(JSON.stringify({result,drafts},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
