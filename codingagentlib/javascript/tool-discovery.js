/* Shared bounded lookup for hosts whose tool registry is not model-visible. */
(function(root){'use strict';
const FORMAT='codingagentlib/tool-discovery-v1';
const PURPOSE_GROUPS=[['workspace','Workspace files and code',['file','files','workspace','code','edit','patch','diagnostic','symbol','git','change']],['commands','Commands and runtimes',['command','terminal','node','python','process']],['web','Web and browser research',['web','browser','research','fetch']],['knowledge','Project knowledge and data',['knowledge','database','catalog','rag','graph']],['memory','Conversation and project memory',['memory','history']],['skills_workflows','Skills and workflows',['skill','workflow']],['scripts','Managed scripts and environments',['script','python_env']],['agents','Agents and delegation',['agent','fleet','delegate']]];
function purposeGroup(tool){const explicit=tool?.purposeGroup??tool?.group??tool?.purpose;if(typeof explicit==='string'&&/^[a-z][a-z0-9_]{0,39}$/.test(explicit))return explicit;const name=String(tool?.name||'').toLowerCase(),parts=new Set(name.split(/[^a-z0-9]+/));for(const [id,,terms] of PURPOSE_GROUPS)if(terms.some(term=>parts.has(term)||term.includes('_')&&name.includes(term)))return id;return 'other';}
function groups(tools){const counts=new Map();for(const tool of tools)if(tool&&typeof tool.name==='string'){const id=purposeGroup(tool);counts.set(id,(counts.get(id)||0)+1);}const labels=new Map(PURPOSE_GROUPS.map(([id,label])=>[id,label]));return [...counts].sort(([a],[b])=>a.localeCompare(b)).map(([id,count])=>({id,label:labels.get(id)||id.replace(/_/g,' '),count}));}
function search(tools,args={}){
 if(!Array.isArray(tools)||!args||typeof args!=='object'||Array.isArray(args))throw Error('Tool catalogue and lookup arguments are required.');
 const query=args.query===undefined?'':args.query,names=args.names===undefined?[]:args.names,offset=args.offset===undefined?0:args.offset,limit=args.limit===undefined?12:args.limit,group=args.group===undefined?'':args.group,listGroups=args.listGroups===true;
 if(typeof query!=='string'||Array.from(query).length>4000)throw Error('Query must be text no longer than 4000 characters.');
 if(!Array.isArray(names)||names.length>20||names.some(name=>typeof name!=='string'))throw Error('Names must contain at most 20 exact tool names.');
 if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw Error('Offset must be an integer from 0 to 1000000.');
 if(!Number.isInteger(limit)||limit<1||limit>20)throw Error('Limit must be an integer from 1 to 20.');
 if(typeof group!=='string'||group.length>40||args.listGroups!==undefined&&typeof args.listGroups!=='boolean'||listGroups&&group)throw Error('Choose either a purpose group or listGroups.');
 if(listGroups)return {format:FORMAT,stage:'groups',groups:groups(tools),totalMatches:groups(tools).length,done:true,note:'Purpose groups are descriptive metadata only. Select a group or search for tool definitions; discovery never grants permissions or executes tools.'};
 const terms=[...new Set(query.toLowerCase().match(/[a-z][a-z0-9_]{2,}/g)||[])],known=new Set(tools.map(tool=>tool?.name).filter(name=>typeof name==='string'));
 const ranked=[];
 for(const tool of tools){if(!tool||typeof tool.name!=='string')continue;if(group&&purposeGroup(tool)!==group)continue;if(names.length&&!names.includes(tool.name))continue;const encoded=JSON.stringify(tool).toLowerCase(),score=terms.reduce((total,term)=>total+(tool.name.toLowerCase().includes(term)?5:0)+(encoded.includes(term)?1:0),0);if(!names.length&&terms.length&&!score)continue;ranked.push({tool,score});}
 ranked.sort((left,right)=>right.score-left.score||left.tool.name.localeCompare(right.tool.name));
 const selected=ranked.slice(offset,offset+limit).map(row=>({...JSON.parse(JSON.stringify(row.tool)),purposeGroup:purposeGroup(row.tool)})),nextOffset=Math.min(offset+limit,ranked.length);
 return {format:FORMAT,stage:'definitions',group:group||null,tools:selected,totalMatches:ranked.length,nextOffset,done:nextOffset>=ranked.length,unavailableNames:names.filter(name=>!known.has(name)),note:'Descriptions only. Discovery does not grant permissions or execute tools. Current host catalogue and permission checks remain authoritative.'};
}
const api={search,purposeGroup,groups};root.SuiteAgentToolDiscovery=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
