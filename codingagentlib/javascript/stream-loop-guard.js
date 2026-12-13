/* Bounded detector for repeated token cycles in incrementally streamed text. */
(function(root){'use strict';
const FORMAT='codingagentlib/stream-loop-guard/v1',MAX_TOKENS=96,MAX_TOKEN_CHARS=256;
class StreamLoopGuard{
 constructor(){this.tokens=[];this.pending='';this.finding=null;this.totalTokens=0;}
 push(chunk){if(typeof chunk!=='string')throw Error('Stream chunks must be text.');if(this.finding)return this.finding;for(const char of chunk){const code=char.charCodeAt(0);if(code>=65&&code<=90||code>=97&&code<=122||code>=48&&code<=57||char==='_'){if(this.pending.length<MAX_TOKEN_CHARS)this.pending+=char.toLowerCase();}else this.#flush();}return this.finding;}
 finish(){if(!this.finding)this.#flush();return this.finding;}
 #flush(){if(!this.pending)return;const token=this.pending;this.pending='';this.tokens.push(token);if(this.tokens.length>MAX_TOKENS)this.tokens.shift();this.totalTokens++;const n=this.tokens.length;for(let period=1;period<=Math.min(24,Math.floor(n/3));period++){const repetitions=period<=2?12:period===3?4:3;if(period*repetitions>n)continue;let matches=true;for(let index=0;index<period&&matches;index++){const token=this.tokens[n-period+index];for(let repeat=1;repeat<repetitions;repeat++)if(this.tokens[n-(repeat+1)*period+index]!==token){matches=false;break;}}if(matches){this.finding={format:FORMAT,periodTokens:period,repetitions,pattern:this.tokens.slice(n-period)};return;}}}
}
const api={FORMAT,StreamLoopGuard};root.SuiteAgentStreamLoopGuard=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
