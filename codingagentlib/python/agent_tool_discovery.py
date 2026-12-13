"""Read-only lookup of registered tool descriptions, never tool execution."""
import copy
import json
import re

FORMAT='codingagentlib/tool-discovery-v1'
PURPOSE_GROUPS=(('workspace','Workspace files and code',('file','files','workspace','code','edit','patch','diagnostic','symbol','git','change')),('commands','Commands and runtimes',('command','terminal','node','python','process')),('web','Web and browser research',('web','browser','research','fetch')),('knowledge','Project knowledge and data',('knowledge','database','catalog','rag','graph')),('memory','Conversation and project memory',('memory','history')),('skills_workflows','Skills and workflows',('skill','workflow')),('scripts','Managed scripts and environments',('script','python_env')),('agents','Agents and delegation',('agent','fleet','delegate')))
PROGRESSIVE_CORE=('read_project_instructions','discover_tools','discover_host_tools','list_files','read_file','search','read_context','read_history','read_command_output','run_command','nodejs','python3','write_file','replace_text','apply_edits','read_current_project','apply_project','read_script','write_script','run_script','script_run','memory_read','memory_recall','skill_read','catalog_read','workflow_read')

def _schema_characters(tools):
    return len(json.dumps(tools,ensure_ascii=False,separators=(',',':')))

def progressive(tools,goal='',events=(),target=32,acceptance_rules=()):
    """Return a bounded current-catalog slice and descriptive routing metadata."""
    if type(target) is not int or not len(PROGRESSIVE_CORE)<=target<=100:raise ValueError('target must be between the progressive core size and 100')
    tools=[copy.deepcopy(tool) for tool in tools if isinstance(tool,dict) and isinstance(tool.get('name'),str)]
    by_name={tool['name']:tool for tool in tools}
    directory=groups(tools);full_chars=_schema_characters(tools)
    if len(tools)<=target or 'discover_tools' not in by_name:
        return tools,{'format':FORMAT,'mode':'full' if len(tools)<=target else 'runtime-unavailable','totalTools':len(tools),'advertisedTools':len(tools),'target':target,'overTarget':len(tools)>target,'fullSchemaCharacters':full_chars,'advertisedSchemaCharacters':full_chars,'directory':directory,'note':'Only current catalog definitions are advertised. Discovery does not grant permissions or execute a tool.'}
    events=list(events or ());boundary=max((i for i,event in enumerate(events) if event.get('kind')=='user'),default=-1)
    recent=events[boundary+1:];chosen=[];seen=set()
    def add(name):
        if len(chosen)<target and name in by_name and name not in seen:chosen.append(name);seen.add(name)
    for name in PROGRESSIVE_CORE:add(name)
    for rule in acceptance_rules or ():
        if isinstance(rule,dict):add(rule.get('tool'))
    tool_events=[event for event in recent if isinstance(event,dict) and event.get('kind') in {'observation','tool_result'}]
    for event in reversed(tool_events):
        value=event.get('value',{}) if isinstance(event.get('value'),dict) else {}
        if value.get('tool') in {'discover_tools','discover_host_tools'} and value.get('ok') is True:
            for tool in value.get('result',{}).get('tools',[]):
                if isinstance(tool,dict):add(tool.get('name'))
            break
    for event in reversed(tool_events[-6:]):
        value=event.get('value') if isinstance(event.get('value'),dict) else {}
        add(value.get('tool'))
    workflows={}
    for event in tool_events:
        value=event.get('value') if isinstance(event.get('value'),dict) else {};result=value.get('result')
        if isinstance(result,dict) and result.get('runId') and str(value.get('tool','')).startswith('workflow_'):
            workflows[result['runId']]=result.get('status')
    if any(status not in {'complete','abandoned'} for status in workflows.values()):
        for name in ('workflow_status','workflow_continue','workflow_abandon'):add(name)
    followup=events[boundary].get('value',{}).get('text','') if boundary>=0 and isinstance(events[boundary],dict) else ''
    query=(str(goal)[:4000]+' '+str(followup)[:1000])[:8000].lower()
    terms=list(dict.fromkeys(re.findall(r'[a-z][a-z0-9_]{2,}',query)))[:64];ranked=[]
    for tool in tools:
        if tool['name'] in seen:continue
        encoded=json.dumps(tool,ensure_ascii=False,sort_keys=True,separators=(',',':'))[:12000].lower();name=tool['name'].lower()
        score=sum((5 if term in name else 0)+(1 if term in encoded else 0) for term in terms)
        ranked.append((-score,name))
    for _,name in sorted(ranked):add(name)
    selected=[by_name[name] for name in chosen]
    return selected,{'format':FORMAT,'mode':'progressive','totalTools':len(tools),'advertisedTools':len(selected),'target':target,'overTarget':len(selected)>target,'fullSchemaCharacters':full_chars,'advertisedSchemaCharacters':_schema_characters(selected),'directory':directory,'note':'Only current catalog definitions are advertised. Discovery does not grant permissions or execute a tool.'}

def purpose_group(tool):
    for key in ('purposeGroup','group','purpose'):
        explicit=tool.get(key)
        if isinstance(explicit,str) and re.fullmatch(r'[a-z][a-z0-9_]{0,39}',explicit):return explicit
    name=str(tool.get('name','')).lower();parts=set(re.split(r'[^a-z0-9]+',name))
    for group,_,terms in PURPOSE_GROUPS:
        if any(term in parts or '_' in term and term in name for term in terms):return group
    return 'other'

def groups(tools):
    labels={group:label for group,label,_ in PURPOSE_GROUPS};counts={}
    for tool in tools:
        if isinstance(tool,dict) and isinstance(tool.get('name'),str):
            group=purpose_group(tool);counts[group]=counts.get(group,0)+1
    return [{'id':group,'label':labels.get(group,group.replace('_',' ')),'count':counts[group]} for group in sorted(counts)]

def search(tools,args):
    query=args.get('query','');names=args.get('names',[])
    offset=args.get('offset',0);limit=args.get('limit',12)
    group=args.get('group','');list_groups=args.get('listGroups',False)
    if not isinstance(query,str) or len(query)>4000 or not isinstance(names,list) or len(names)>20 or any(not isinstance(n,str) for n in names) or type(offset) is not int or not 0<=offset<=1_000_000 or type(limit) is not int or not 1<=limit<=20:raise ValueError('Use query text, up to 20 names and a valid offset (0–1000000)/limit (1–20).')
    if not isinstance(group,str) or len(group)>40 or type(list_groups) is not bool or list_groups and group:raise ValueError('Choose either a purpose group or listGroups.')
    if list_groups:
        result_groups=groups(tools)
        return {'format':FORMAT,'stage':'groups','groups':result_groups,'totalMatches':len(result_groups),'done':True,'note':'Purpose groups are descriptive metadata only. Select a group or search for tool definitions; discovery never grants permissions or executes tools.'}
    terms=set(re.findall(r'[a-z][a-z0-9_]{2,}',query.lower()));ranked=[]
    for tool in tools:
        if group and purpose_group(tool)!=group:continue
        if names and tool['name'] not in names:continue
        haystack=json.dumps(tool).lower()
        score=sum((5 if term in tool['name'].lower() else 0)+(1 if term in haystack else 0) for term in terms)
        if not names and terms and not score:continue
        ranked.append((score,tool))
    ranked.sort(key=lambda row:(-row[0],row[1]['name']))
    selected=ranked[offset:offset+limit]
    definitions=[]
    for _,tool in selected:
        definition=copy.deepcopy(tool);definition['purposeGroup']=purpose_group(tool);definitions.append(definition)
    return {'format':FORMAT,'stage':'definitions','group':group or None,'tools':definitions,'totalMatches':len(ranked),'nextOffset':min(offset+limit,len(ranked)),'done':offset+limit>=len(ranked),'unavailableNames':[n for n in names if not any(t['name']==n for t in tools)],'note':'Descriptions only. Discovery does not grant permissions or execute tools. Current host catalogue and permission checks remain authoritative.'}
