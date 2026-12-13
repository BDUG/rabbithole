/* Canonical headless browser/Node core; transports, provider calls and UI are injected. */
const spec=require('./spec.js'),checks=require('./checks.js'),acceptance=require('./acceptance.js'),context=require('./context.js'),planning=require('./planning.js'),independentReview=require('./independent-review.js'),loop=require('./loop.js'),wisper=require('./wisper.js');
module.exports={...require('./mosaic.js'),...require('./graph-memory.js'),...require('./core.js'),...require('./profile-storage.js'),...require('./adapters.js'),extensions:require('./extensions.js'),adapters:require('./adapters.js'),contracts:require('./contracts.js'),toolRouting:require('./tool-routing.js'),toolDiscovery:require('./tool-discovery.js'),hostTools:require('./host-tools.js'),streamLoopGuard:require('./stream-loop-guard.js'),toolOutputContext:require('./tool-output-context.js'),structuredOutput:require('./structured-output.js'),backgroundTasks:require('./background-tasks.js'),sessionWakeups:require('./session-wakeups.js'),managedPrompts:require('./managed-prompts.js'),langfusePromptAdapter:require('./managed-prompts-langfuse.js'),langsmithPromptAdapter:require('./managed-prompts-langsmith.js'),promptLayerPromptAdapter:require('./managed-prompts-promptlayer.js'),temporalSessionStore:require('./temporal-session-store.js'),prefectSessionStore:require('./prefect-session-store.js'),dbosSessionStore:require('./dbos-session-store.js'),restateSessionStore:require('./restate-session-store.js'),browserCapability:require('./browser-capability.js'),desktopCapability:require('./desktop-capability.js'),workspaceBackend:require('./workspace-backend.js'),workspaceBackendE2B:require('./workspace-backend-e2b.js'),codeMode:require('./code-mode.js'),peerMessaging:require('./peer-messaging.js'),guardrails:require('./guardrails.js'),planApproval:require('./plan-approval.js'),wisper,ContextRegistry:require('./integration.js').ContextRegistry,EmbeddedAgent:require('./embedded.js').EmbeddedAgent,spec,checks,acceptance,context,planning,independentReview,loop};
module.exports.conversationSearch=require('./conversation-search.js');
module.exports.cacheDiagnostics=require('./cache-diagnostics.js');
module.exports.ontology = require('./ontology.js');
module.exports.ontologyMcp = require('./ontology-mcp.js');
Object.defineProperty(module.exports,'LocalRuntime',{enumerable:true,get:()=>require('./local.js').LocalRuntime});
Object.defineProperty(module.exports,'SCRIPT_TOOL_NAMES',{enumerable:true,get:()=>require('./local.js').SCRIPT_TOOL_NAMES});
Object.defineProperty(module.exports,'PROGRAM_TOOL_NAMES',{enumerable:true,get:()=>require('./local.js').PROGRAM_TOOL_NAMES});
Object.defineProperty(module.exports,'providers',{enumerable:true,get:()=>require('./providers.js')});
Object.defineProperty(module.exports,'StateGraph',{enumerable:true,get:()=>require('./state-machine.js').StateGraph});
Object.defineProperty(module.exports,'END',{enumerable:true,get:()=>require('./state-machine.js').END});
Object.defineProperty(module.exports,'treeSearch',{enumerable:true,get:()=>require('./tree-search.js').treeSearch});
Object.defineProperty(module.exports,'beyondReact',{enumerable:true,get:()=>require('./beyond-react.js')});

Object.defineProperty(module.exports,'mcpTransports',{enumerable:true,get:()=>require('./mcp-transports.js')});
Object.defineProperty(module.exports,'a2a',{enumerable:true,get:()=>require('./a2a.js')});
Object.defineProperty(module.exports,'streaming',{enumerable:true,get:()=>require('./streaming.js')});
Object.defineProperty(module.exports,'otelGenai',{enumerable:true,get:()=>require('./otel-genai.js')});
Object.defineProperty(module.exports,'internetResearch',{enumerable:true,get:()=>require('./internet-research.js')});
Object.defineProperty(module.exports,'resultJudge',{enumerable:true,get:()=>require('./result-judge.js')});
Object.defineProperty(module.exports,'agentFleet',{enumerable:true,get:()=>require('./agent-fleet.js')});
Object.assign(module.exports,require('./database.js'));
