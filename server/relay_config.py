"""Provider configuration and protocol adapters owned exclusively by the relay."""
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import urllib.parse
from server import multimodal

# Extra provider headers carry gateway credentials (for example Cloudflare
# Access service tokens) that a protocol adapter cannot know about. They are
# user-supplied, so names stay strict RFC 7230 tokens and may never set
# routing, body-framing or hop-by-hop fields: those belong to the relay.
HEADER_NAME = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")
FORBIDDEN_HEADERS = {'host','content-length','content-type','connection','transfer-encoding','te','trailer','trailers','upgrade','expect','cookie','set-cookie','proxy-authorization','proxy-authenticate','keep-alive'}
MAX_HEADERS = 20
MAX_PARAMETERS = 50

def custom_parameters(value):
    """Validate provider-specific JSON parameters while reserving relay fields."""
    if not isinstance(value,dict) or len(value)>MAX_PARAMETERS:
        raise ValueError('Configure a JSON object with at most %d extra request parameters' % MAX_PARAMETERS)
    reserved={'model','messages','contents','systeminstruction','system','stream','temperature','max_tokens','max_completion_tokens','maxoutputtokens','inferenceconfig','generationconfig','modalities','audio','text','providers','settings','previous_history','chatbot_global_action'}
    result={}
    for key,item in value.items():
        if not isinstance(key,str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}',key) or key.lower() in reserved:
            raise ValueError('Invalid or relay-reserved extra request parameter name')
        try: encoded=json.dumps(item,allow_nan=False)
        except (TypeError,ValueError) as error: raise ValueError('Extra request parameters must contain valid JSON values') from error
        if len(encoded)>100000: raise ValueError('An extra request parameter exceeds 100 KB')
        result[key]=item
    return result

def custom_headers(value):
    """Validate a profile's extra request headers and return a fresh copy."""
    if not isinstance(value, dict) or len(value) > MAX_HEADERS:
        raise ValueError('Configure at most %d extra provider headers' % MAX_HEADERS)
    result = {}
    for name, content in value.items():
        if not isinstance(name, str) or not HEADER_NAME.match(name) or name.lower() in FORBIDDEN_HEADERS:
            raise ValueError('Invalid extra provider header name')
        if not isinstance(content, str) or len(content) > 10000 or any(c in content for c in '\r\n\0'):
            raise ValueError('Invalid extra provider header value')
        if any(existing.lower() == name.lower() for existing in result):
            raise ValueError('Duplicate extra provider header name')
        result[name] = content
    return result

TEMPLATES = {
 'openai': ('OpenAI', 'openai', 'https://api.openai.com/v1/chat/completions', 'gpt-4o-mini'),
 'anthropic': ('Anthropic Claude', 'anthropic', 'https://api.anthropic.com/v1/messages', 'claude-sonnet-5-5'),
 'cohere': ('Cohere', 'cohere', 'https://api.cohere.com/v2/chat', 'command-a-plus-05-2026'),
 'azure-openai': ('Azure OpenAI', 'openai', 'https://your-resource.openai.azure.com/openai/v1/chat/completions', 'your-deployment'),
 'vertex': ('Google Vertex AI', 'vertex-gemini', 'https://{location}-aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent', 'gemini-3.8-flash'),
 'gemini': ('Google Gemini', 'gemini', 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent', 'gemini-2.5-flash'),
 'mistral': ('Mistral AI', 'openai', 'https://api.mistral.ai/v1/chat/completions', 'mistral-large-latest'),
 'deepseek': ('DeepSeek', 'openai', 'https://api.deepseek.com/chat/completions', 'deepseek-flash'),
 'xai': ('xAI Grok', 'openai', 'https://api.x.ai/v1/chat/completions', 'grok-4.3'),
 'huggingface': ('Hugging Face Inference Providers', 'openai', 'https://router.huggingface.co/v1/chat/completions', 'deepseek-ai/DeepSeek-V4.1-Flash:fastest'),
 'litellm': ('LiteLLM', 'openai', 'http://localhost:4000/v1/chat/completions', 'gpt-4o-mini'),
 'local': ('Lighter local hosting', 'openai', 'http://127.0.0.1:1234/v1/chat/completions', 'local-model'),
 'edenai': ('Eden AI', 'openai', 'https://api.edenai.run/v3/llm/chat/completions', 'openai/gpt-4o-mini'),
 'openrouter': ('OpenRouter', 'openai', 'https://openrouter.ai/api/v1/chat/completions', 'openai/gpt-4o-mini'),
 'vllm': ('vLLM', 'openai', 'http://127.0.0.1:8000/v1/chat/completions', 'your-model'),
 'llama.cpp': ('llama.cpp', 'openai', 'http://127.0.0.1:8080/v1/chat/completions', 'local-model'),
 'ollama': ('Ollama', 'openai', 'http://127.0.0.1:11434/v1/chat/completions', 'llama3.2'),
 'bedrock': ('AWS Bedrock', 'bedrock', 'https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse', 'your-model-id'),
 'baseten': ('Baseten', 'openai', 'https://inference.baseten.co/v1/chat/completions', 'your-model'),
 'anyscale': ('Anyscale private deployment', 'openai', 'https://your-anyscale-endpoint/v1/chat/completions', 'meta-llama/Meta-Llama-3.1-8B-Instruct'),
 'together': ('Together AI', 'openai', 'https://api.together.ai/v1/chat/completions', 'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo'),
 'fireworks': ('Fireworks AI', 'openai', 'https://api.fireworks.ai/inference/v1/chat/completions', 'accounts/fireworks/models/llama-v3p1-8b-instruct'),
 'groq': ('Groq', 'openai', 'https://api.groq.com/openai/v1/chat/completions', 'llama-3.3-70b-versatile'),
 'openllm': ('OpenLLM hosted', 'openai', 'https://www.openllm.sh/v1/chat/completions', 'your-model'),
 'openllm-local': ('OpenLLM local daemon', 'openai', 'http://127.0.0.1:8787/v1/chat/completions', 'your-model'),
}
def preset(provider):
    name, protocol, endpoint, model = TEMPLATES[provider]
    result=dict(id=provider, provider=provider, name=name, protocol=protocol, endpoint=endpoint, model=model, apiKey='', headers={}, parameters={}, enabled=True, upstreamProvider='openai', maxTokens=4096, tokenLimitEnabled=True, temperature=0.2,inputModalities=['text'])
    if protocol=='bedrock': result.update(awsAccessKeyId='',awsSecretAccessKey='',awsSessionToken='',awsRegion='us-east-1')
    if protocol=='vertex-gemini': result.update(vertexProject='your-project-id',vertexLocation='us-central1',inputModalities=['text','image','file'])
    if protocol=='anthropic': result.update(inputModalities=['text','image','file'])
    if protocol=='cohere': result.update(inputModalities=['text','image'])
    return result

def same_destination(old, profile):
    """Credentials remain saved only while the profile still targets the same service."""
    if not old or not all(old.get(key)==profile.get(key) for key in ('provider','endpoint','protocol')):
        return False
    if profile['protocol']=='vertex-gemini':
        return all(old.get(key)==profile.get(key) for key in ('vertexProject','vertexLocation'))
    return True

def normalize(data, previous=None):
    if not isinstance(data, dict) or data.get('format') not in {'architex-relay-providers','architex-provider-configs'} or data.get('version') != 1:
        raise ValueError('Expected relay provider configuration version 1')
    profiles = data.get('profiles')
    if not isinstance(profiles, list) or not 1 <= len(profiles) <= 30:
        raise ValueError('Configure between 1 and 30 provider profiles')
    result = []
    for raw in profiles:
        if not isinstance(raw,dict) or raw.get('provider') not in TEMPLATES:
            raise ValueError('Unknown provider')
        defaults=preset(raw['provider'])
        p = {k: raw.get(k, value) for k, value in defaults.items()}
        p['enabled'] = raw.get('enabled', True)
        if type(p['enabled']) is not bool:
            raise ValueError('Provider enabled must be true or false')
        p['inputModalities']=raw.get('inputModalities',defaults['inputModalities'])
        if not isinstance(p['inputModalities'],list) or not p['inputModalities'] or any(not isinstance(m,str) or m not in {'text','image','audio','video','file'} for m in p['inputModalities']):raise ValueError('Invalid provider input modalities')
        p['inputModalities']=sorted(set(['text',*p['inputModalities']]))
        p['tokenLimitEnabled']=raw.get('tokenLimitEnabled',True)
        if type(p['tokenLimitEnabled']) is not bool:
            raise ValueError('Token limit enabled must be true or false')
        for field in ['id','name','endpoint','model','protocol','upstreamProvider']:
            if not isinstance(p[field],str) or not p[field].strip() or len(p[field]) > (2000 if field=='endpoint' else 200):
                raise ValueError('Invalid provider '+field)
        if p['protocol'] not in {'openai','gemini','eden-v2','bedrock','anthropic','cohere','vertex-gemini'} or not p['upstreamProvider'].replace('-','').replace('_','').isalnum():
            raise ValueError('Invalid provider protocol or upstream')
        if p['protocol']=='anthropic' and (not p['tokenLimitEnabled'] or any(m not in {'text','image','file'} for m in p['inputModalities'])):
            raise ValueError('Anthropic Messages requires an output token limit and supports text, image and PDF input only')
        if p['protocol']=='cohere' and any(m not in {'text','image'} for m in p['inputModalities']):
            raise ValueError('Cohere Chat relay profiles currently support text and image input only')
        if p['protocol']=='vertex-gemini':
            project=p.get('vertexProject','');location=p.get('vertexLocation','')
            if not isinstance(project,str) or not re.fullmatch(r'[a-z][a-z0-9-]{4,28}[a-z0-9]',project):
                raise ValueError('Configure a valid Google Cloud project ID for Vertex AI')
            if not isinstance(location,str) or not (location=='global' or re.fullmatch(r'[a-z]+(?:-[a-z0-9]+)+',location)):
                raise ValueError('Configure a valid Vertex AI location')
            if any(m not in {'text','image','file'} for m in p['inputModalities']):
                raise ValueError('Vertex AI Gemini relay profiles currently support text, image and PDF input only')
        if p['protocol']=='bedrock':
            for field in ('awsAccessKeyId','awsSecretAccessKey','awsSessionToken','awsRegion'):
                if not isinstance(p.get(field),str) or len(p[field])>10000 or any(c in p[field] for c in '\r\n\0'):
                    raise ValueError('Invalid AWS Bedrock credentials or region')
            region_parts=p['awsRegion'].split('-')
            if not 3<=len(region_parts)<=4 or not re.fullmatch(r'[a-z]{2}',region_parts[0]) or not region_parts[-1].isdigit() or any(not re.fullmatch(r'[a-z0-9]+',part) for part in region_parts[1:-1]): raise ValueError('Invalid AWS Bedrock region')
        if type(p['maxTokens']) is not int or not 1 <= p['maxTokens'] <= 32768 or type(p['temperature']) not in (int,float) or not 0 <= p['temperature'] <= 2:
            raise ValueError('Invalid token limit or temperature')
        old = next((old for old in (previous or {}).get('profiles',[]) if old['id']==p['id']),None)
        # Omission retains a stored key only for the same destination and provider.
        if 'apiKey' not in raw:
            p['apiKey'] = old['apiKey'] if same_destination(old,p) else ''
        if p['protocol']=='bedrock':
            for field in ('awsAccessKeyId','awsSecretAccessKey','awsSessionToken'):
                if field not in raw: p[field]=old.get(field,'') if same_destination(old,p) else ''
            if bool(p['awsAccessKeyId']) != bool(p['awsSecretAccessKey']): raise ValueError('Configure both AWS access key ID and secret access key')
        if not isinstance(p['apiKey'],str) or len(p['apiKey'])>10000 or any(c in p['apiKey'] for c in '\r\n\0'):
            raise ValueError('Invalid API key')
        # Extra headers are credentials too: omission retains them only for an
        # unchanged destination, exactly as the API key above.
        same_target=same_destination(old,p)
        if 'clearHeaders' in raw and type(raw['clearHeaders']) is not bool: raise ValueError('Invalid extra-header clearing flag')
        if raw.get('clearHeaders') is True: p['headers']={}
        elif 'headers' not in raw: p['headers']=(old.get('headers') or {}) if same_target else {}
        else: p['headers']={**((old.get('headers') or {}) if same_target else {}),**custom_headers(p['headers'] or {})}
        p['headers'] = custom_headers(p['headers'])
        if 'parameters' not in raw:
            p['parameters'] = (old.get('parameters') or {}) if same_destination(old,p) else {}
        p['parameters'] = custom_parameters(p['parameters'] or {})
        endpoint(p)
        result.append(p)
    ids = {p['id'] for p in result}
    if len(ids)!=len(result) or data.get('activeProfileId') not in ids:
        raise ValueError('Duplicate profile IDs or unknown active profile')
    if not next(p for p in result if p['id']==data['activeProfileId'])['enabled']:
        raise ValueError('The default provider must be enabled')
    origins=data.get('allowedOrigins',[])
    if not isinstance(origins,list) or len(origins)>30 or any(not isinstance(o,str) for o in origins):
        raise ValueError('Invalid allowed origins')
    handoff=data.get('agentHandoff',{'mode':'shadow','primaryProfileId':'','continuationProfileId':'','detectorProfileId':''})
    if not isinstance(handoff,dict) or set(handoff)-{'mode','primaryProfileId','continuationProfileId','detectorProfileId'} or handoff.get('mode','shadow') not in {'off','shadow','auto'}:raise ValueError('Invalid agent handoff configuration')
    handoff={key:handoff.get(key,default) for key,default in [('mode','shadow'),('primaryProfileId',''),('continuationProfileId',''),('detectorProfileId','')]}
    for key in ('primaryProfileId','continuationProfileId','detectorProfileId'):
        if not isinstance(handoff[key],str) or handoff[key] and handoff[key] not in ids:raise ValueError('Unknown handoff provider profile')
    if handoff['continuationProfileId'] and handoff['continuationProfileId']==(handoff['primaryProfileId'] or data['activeProfileId']):raise ValueError('Choose distinct primary and continuation profiles')
    collaboration=data.get('agentCollaboration',{})
    if not isinstance(collaboration,dict) or set(collaboration)-{'mode','members','maxConsultations','interval'}:raise ValueError('Invalid agent collaboration configuration')
    collaboration={'mode':collaboration.get('mode','off'),'members':collaboration.get('members',[]),'maxConsultations':collaboration.get('maxConsultations',2),'interval':collaboration.get('interval',5)}
    if not isinstance(collaboration['mode'],str) or collaboration['mode'] not in {'off','adaptive','always'} or type(collaboration['maxConsultations']) is not int or not 1<=collaboration['maxConsultations']<=8 or type(collaboration['interval']) is not int or not 1<=collaboration['interval']<=1000:raise ValueError('Invalid collaboration strategy or consultation budget')
    members=collaboration['members']
    if not isinstance(members,list) or any(not isinstance(member,dict) or set(member)!={'profileId','role'} or not isinstance(member['profileId'],str) or member['profileId'] not in ids or not isinstance(member['role'],str) or member['role'] not in {'solver','critic'} for member in members):raise ValueError('Choose saved solver or critic profiles')
    if len({member['profileId'] for member in members})!=len(members):raise ValueError('Duplicate collaboration profile')
    return dict(format='architex-relay-providers',version=1,activeProfileId=data['activeProfileId'],profiles=result,allowedOrigins=origins,agentHandoff=handoff,agentCollaboration=collaboration)

def endpoint(p):
    value=(p['endpoint'].replace('{region}',p.get('awsRegion','us-east-1'))
           .replace('{project}',urllib.parse.quote(p.get('vertexProject',''),safe=''))
           .replace('{location}',urllib.parse.quote(p.get('vertexLocation',''),safe=''))
           .replace('{model}',urllib.parse.quote(p['model'],safe='')))
    if p.get('protocol')=='vertex-gemini' and p.get('vertexLocation')=='global':
        parsed=urllib.parse.urlsplit(value)
        if parsed.hostname=='global-aiplatform.googleapis.com':
            value=parsed._replace(netloc='aiplatform.googleapis.com').geturl()
    if any(c.isspace() or ord(c)<32 or ord(c)==127 for c in value):
        raise ValueError('Provider endpoint must be a plain URL without spaces or control characters')
    u=urllib.parse.urlsplit(value)
    if u.scheme!='https' and not (u.scheme=='http' and u.hostname in {'localhost','127.0.0.1','::1'}):
        raise ValueError('Provider endpoint requires HTTPS or loopback HTTP')
    if not u.hostname or u.username or u.password or u.fragment:
        raise ValueError('Invalid provider endpoint URL')
    return value

def _sigv4_headers(p,url,payload,now=None):
    """Sign a Bedrock Runtime request without an SDK dependency."""
    import hashlib, hmac
    from datetime import datetime, timezone
    parsed=urllib.parse.urlsplit(url); region=p.get('awsRegion') or parsed.hostname.split('.')[2]
    access=p.get('awsAccessKeyId') or os.environ.get('AWS_ACCESS_KEY_ID','')
    secret=p.get('awsSecretAccessKey') or os.environ.get('AWS_SECRET_ACCESS_KEY','')
    token=p.get('awsSessionToken') or os.environ.get('AWS_SESSION_TOKEN','')
    if not access or not secret: raise ValueError('Configure AWS credentials in the relay profile or relay environment for Bedrock')
    now=now or datetime.now(timezone.utc); stamp=now.strftime('%Y%m%dT%H%M%SZ'); day=stamp[:8]
    host=parsed.netloc; payload_hash=hashlib.sha256(payload).hexdigest()
    canonical_headers=f'content-type:application/json\nhost:{host}\nx-amz-date:{stamp}\n'+(f'x-amz-security-token:{token}\n' if token else '')
    signed='content-type;host;x-amz-date'+(';x-amz-security-token' if token else '')
    canonical='\n'.join(['POST',parsed.path or '/',parsed.query,canonical_headers,signed,payload_hash])
    scope=f'{day}/{region}/bedrock/aws4_request'; to_sign='AWS4-HMAC-SHA256\n'+stamp+'\n'+scope+'\n'+hashlib.sha256(canonical.encode()).hexdigest()
    def sign(key,value): return hmac.new(key,value.encode(),hashlib.sha256).digest()
    key=sign(('AWS4'+secret).encode(),day);key=sign(key,region);key=sign(key,'bedrock');key=sign(key,'aws4_request')
    signature=hmac.new(key,to_sign.encode(),hashlib.sha256).hexdigest()
    headers={'Content-Type':'application/json','X-Amz-Date':stamp,'Authorization':f'AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={signed}, Signature={signature}'}
    if token: headers['X-Amz-Security-Token']=token
    return headers

def build(p,messages,modalities=None):
    messages=multimodal.messages(messages)
    if p.get('_localHosting'):
        if multimodal.binary(messages):raise ValueError('This Lighter model accepts text input only')
        messages=[{**message,'content':multimodal.text(message['content'])} for message in messages]
    if modalities is not None and modalities not in (['text'],['text','image'],['text','audio']):raise ValueError('Use text, text+image or text+audio response modalities')
    if p['protocol'] in {'anthropic','cohere'} and modalities not in (None,['text']):raise ValueError('This provider protocol supports text output only')
    if p['protocol']=='eden-v2' and (multimodal.binary(messages) or modalities not in (None,['text'])):raise ValueError('Eden v2 text chat does not support multimodal input/output. Choose the OpenAI-compatible Eden v3 protocol or another multimodal provider/model.')
    if p['protocol']=='bedrock' and (multimodal.binary(messages) or modalities not in (None,['text'])):raise ValueError('AWS Bedrock Converse relay currently supports text input and output only.')
    if p['protocol']=='cohere' and any(part.get('type') not in {'text','image_url'} for message in messages if isinstance(message.get('content'),list) for part in message['content']):raise ValueError('Cohere Chat relay profiles currently support text and image input only')
    if p['protocol']=='vertex-gemini' and any(part.get('type') in {'video_url','input_audio'} for message in messages if isinstance(message.get('content'),list) for part in message['content']):raise ValueError('Vertex AI Gemini relay profiles currently support text, image and PDF input only')
    if not p['apiKey'] and p['provider'] not in {'litellm','vllm','llama.cpp','ollama','openllm-local','bedrock'}:
        raise ValueError('Configure an API key in the relay provider settings')
    headers={'Content-Type':'application/json'}
    signed_payload=None
    if p['protocol']=='bedrock':
        system=[{'text':multimodal.text(m['content'])} for m in messages if m['role']=='system']
        turns=[{'role':'assistant' if m['role']=='assistant' else 'user','content':[{'text':multimodal.text(m['content'])}]} for m in messages if m['role']!='system']
        if not turns: raise ValueError('AWS Bedrock Converse requires at least one user or assistant message')
        body={'messages':turns,'inferenceConfig':{'maxTokens':p['maxTokens'],'temperature':p['temperature']}}
        if system: body['system']=system
        if not p.get('tokenLimitEnabled',True): body['inferenceConfig'].pop('maxTokens',None)
        body.update(custom_parameters(p.get('parameters') or {}))
        signed_payload=json.dumps(body).encode('utf-8')
        headers=_sigv4_headers(p,endpoint(p),signed_payload)
    elif p['protocol'] in {'gemini','vertex-gemini'}:
        if p['protocol']=='vertex-gemini':headers['Authorization']='Bearer '+p['apiKey']
        else:headers['x-goog-api-key']=p['apiKey']
        body={**custom_parameters(p.get('parameters') or {}),**dict(systemInstruction={'parts':[{'text':'\n\n'.join(multimodal.text(m['content']) for m in messages if m['role']=='system')}]},contents=[{'role':'model' if m['role']=='assistant' else 'user','parts':multimodal.gemini_parts(m['content'])} for m in messages if m['role']!='system'],generationConfig={'temperature':p['temperature'],'maxOutputTokens':p['maxTokens']})}
    elif p['protocol']=='anthropic':
        headers.update({'x-api-key':p['apiKey'],'anthropic-version':'2026-10-21'})
        system='\n\n'.join(multimodal.text(m['content']) for m in messages if m['role']=='system')
        turns=[]
        for message in messages:
            if message['role']=='system':continue
            content=message['content']
            if isinstance(content,str):turns.append({'role':message['role'],'content':content});continue
            parts=[]
            for part in content:
                if part['type']=='text':parts.append({'type':'text','text':part['text']})
                elif part['type']=='image_url':
                    mime,data=multimodal.inline(part['image_url']['url'],multimodal.IMAGE_TYPES)
                    parts.append({'type':'image','source':{'type':'base64','media_type':mime,'data':data}})
                elif part['type']=='file':
                    mime,data=multimodal.inline(part['file']['file_data'],{'application/pdf'})
                    parts.append({'type':'document','source':{'type':'base64','media_type':mime,'data':data}})
                else:raise ValueError('Anthropic Messages supports text, image and PDF input only')
            turns.append({'role':message['role'],'content':parts})
        body={**custom_parameters(p.get('parameters') or {}),'model':p['model'],'max_tokens':p['maxTokens'],'messages':turns,'stream':False}
        if system:body['system']=system
    elif p['protocol']=='cohere':
        headers['Authorization']='Bearer '+p['apiKey']
        turns=[]
        for message in messages:
            content=message['content']
            if isinstance(content,str):turns.append({'role':message['role'],'content':content});continue
            parts=[]
            for part in content:
                if part['type']=='text':parts.append({'type':'text','text':part['text']})
                elif part['type']=='image_url':parts.append({'type':'image_url','image_url':{'url':part['image_url']['url'],'detail':part['image_url'].get('detail','auto')}})
            turns.append({'role':message['role'],'content':parts})
        body={**custom_parameters(p.get('parameters') or {}),'model':p['model'],'messages':turns,'stream':False,'temperature':p['temperature']}
        if p.get('tokenLimitEnabled',True):body['max_tokens']=p['maxTokens']
    elif p['protocol']=='eden-v2':
        headers['Authorization']='Bearer '+p['apiKey']
        turns=[m for m in messages if m['role']!='system']
        if not turns or turns[-1]['role']!='user': raise ValueError('Eden v2 requires a final user message')
        model=p['model'].removeprefix(p['upstreamProvider']+'/')
        body=dict(providers=[p['upstreamProvider']],text=multimodal.text(turns[-1]['content']),chatbot_global_action='\n\n'.join(multimodal.text(m['content']) for m in messages if m['role']=='system'),previous_history=[{'role':m['role'],'message':multimodal.text(m['content'])} for m in turns[:-1]],temperature=p['temperature'],max_tokens=p['maxTokens'],settings={p['upstreamProvider']:model})
        body.update(custom_parameters(p.get('parameters') or {}))
    else:
        if p['apiKey']:
            if p['provider']=='azure-openai':headers['api-key']=p['apiKey']
            else:headers['Authorization']='Bearer '+p['apiKey']
        if p['provider']=='openrouter': headers['X-Title']='TLAL relay'
        body={**custom_parameters(p.get('parameters') or {}),**dict(model=p['model'],messages=messages,stream=False)}
        model_name=p['model'].lower().removeprefix('openai/')
        deployment=urllib.parse.urlsplit(endpoint(p)).path.lower().split('/deployments/')[-1].split('/')[0]
        if model_name.startswith('gpt-5') or deployment.startswith('gpt-5'):
            body['max_completion_tokens']=p['maxTokens']
        else:
            body.update(temperature=p['temperature'],max_tokens=p['maxTokens'])
    if modalities and modalities!=['text']:
        if p['protocol'] in {'gemini','vertex-gemini'}:body['generationConfig']['responseModalities']=['TEXT','IMAGE'] if 'image' in modalities else ['AUDIO']
        elif p['protocol']=='openai':
            body['modalities']=modalities
            if 'audio' in modalities:body['audio']={'voice':'alloy','format':'wav'}
    if not p.get('tokenLimitEnabled',True):
        body.pop('max_tokens',None)
        body.pop('max_completion_tokens',None)
        if p['protocol'] in {'gemini','vertex-gemini'}:
            body['generationConfig'].pop('maxOutputTokens',None)
    # Applied last so a gateway can override a protocol credential header;
    # body framing stays with the relay because Content-Type is forbidden.
    extra=custom_headers(p.get('headers') or {})
    if p['protocol']=='bedrock' and any(name.lower() in {'authorization','x-amz-date','x-amz-security-token','host','content-type'} for name in extra):
        raise ValueError('AWS Bedrock signing headers are managed by the relay')
    headers.update(extra)
    return dict(url=endpoint(p),headers=headers,body=body,payload=signed_payload)

class ProviderResponseError(ValueError):
    """A safe diagnostic that contains no upstream body or credential values."""
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def response_text(p, data, allow_media=False):
    def fail(code, message):
        raise ProviderResponseError(code, message)
    if not isinstance(data, dict):
        fail('provider_response_invalid', 'Provider returned an unexpected response shape. Check the endpoint and protocol in relay settings.')
    if data.get('error'):
        fail('provider_error', 'Provider reported an error inside its response. Test the provider in relay settings and check model availability, credentials and quota.')
    text = None
    if p['protocol'] == 'bedrock':
        if (data.get('stopReason') or '') in {'guardrail_intervened','content_filtered'}: fail('provider_blocked','Provider blocked the response. Revise the prompt or supplied app content.')
        if data.get('stopReason')=='max_tokens': fail('provider_output_limit','Provider reached the output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        output=data.get('output') or {}; message=output.get('message') or {}; content=message.get('content') or []
        if not isinstance(content,list): fail('provider_response_invalid','Provider returned invalid Bedrock content. Check endpoint and model protocol.')
        text='\n'.join(block['text'] for block in content if isinstance(block,dict) and isinstance(block.get('text'),str))
    elif p['protocol'] == 'gemini':
        if (data.get('promptFeedback') or {}).get('blockReason'):
            fail('provider_blocked', 'Provider blocked the request. Revise the prompt or supplied app content.')
        candidates = data.get('candidates') or []
        if not isinstance(candidates,list) or candidates and not isinstance(candidates[0],dict):fail('provider_response_invalid','Provider returned invalid candidate data. Check the endpoint and model protocol.')
        candidate = candidates[0] if candidates and isinstance(candidates[0], dict) else {}
        reason = candidate.get('finishReason')
        if reason == 'MAX_TOKENS':
            fail('provider_output_limit', 'Provider reached the output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        if reason in {'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'}:
            fail('provider_blocked', 'Provider blocked the response. Revise the prompt or supplied app content.')
        content=candidate.get('content') or {}
        if not isinstance(content,dict):fail('provider_response_invalid','Provider returned invalid content data. Check the endpoint and model protocol.')
        parts=content.get('parts') or []
        if not isinstance(parts,list):fail('provider_response_invalid','Provider returned invalid content parts. Check the endpoint and model protocol.')
        text = '\n'.join(item['text'] for item in parts if isinstance(item, dict) and isinstance(item.get('text'), str) and not item.get('thought'))
    elif p['protocol'] == 'vertex-gemini':
        if (data.get('promptFeedback') or {}).get('blockReason'):
            fail('provider_blocked', 'Provider blocked the request. Revise the prompt or supplied app content.')
        candidates=data.get('candidates') or []
        if not isinstance(candidates,list) or candidates and not isinstance(candidates[0],dict):fail('provider_response_invalid','Provider returned invalid candidate data. Check endpoint and model protocol.')
        candidate=candidates[0] if candidates and isinstance(candidates[0],dict) else {}
        if candidate.get('finishReason') in {'MAX_TOKENS','MODEL_CONTEXT_WINDOW_EXCEEDED'}:
            fail('provider_output_limit','Provider reached its context or output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        if candidate.get('finishReason') in {'SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII'}:
            fail('provider_blocked','Provider blocked the response. Revise the prompt or supplied app content.')
        content=candidate.get('content') or {}
        if not isinstance(content,dict):fail('provider_response_invalid','Provider returned invalid content data. Check endpoint and model protocol.')
        parts=content.get('parts') or []
        if not isinstance(parts,list):fail('provider_response_invalid','Provider returned invalid content parts. Check endpoint and model protocol.')
        text='\n'.join(item['text'] for item in parts if isinstance(item,dict) and isinstance(item.get('text'),str) and not item.get('thought'))
    elif p['protocol'] == 'anthropic':
        reason=data.get('stop_reason')
        if reason in {'max_tokens','model_context_window_exceeded'}:
            fail('provider_output_limit','Anthropic reached its context or output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        if reason=='refusal':fail('provider_blocked','Anthropic declined the response. Revise the prompt or supplied app content.')
        content=data.get('content') or []
        if not isinstance(content,list):fail('provider_response_invalid','Anthropic returned invalid message content. Check endpoint and model protocol.')
        text='\n'.join(block['text'] for block in content if isinstance(block,dict) and block.get('type')=='text' and isinstance(block.get('text'),str))
    elif p['protocol'] == 'cohere':
        reason=str(data.get('finish_reason') or '').lower()
        if reason=='max_tokens':fail('provider_output_limit','Cohere reached its context or output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        if reason=='error':fail('provider_error','Cohere reported an inference error. Check the selected model, credentials and quota.')
        if reason=='tool_call':fail('provider_response_invalid','Cohere returned a tool call, but the relay chat request has no tool handler.')
        message=data.get('message') or {}
        if not isinstance(message,dict):fail('provider_response_invalid','Cohere returned invalid message data. Check endpoint and model protocol.')
        content=message.get('content') or []
        if isinstance(content,str):text=content
        elif isinstance(content,list):text='\n'.join(block['text'] for block in content if isinstance(block,dict) and block.get('type')=='text' and isinstance(block.get('text'),str))
        else:fail('provider_response_invalid','Cohere returned invalid message content. Check endpoint and model protocol.')
    elif p['protocol'] == 'eden-v2':
        result = data.get(p['upstreamProvider']) or {}
        if not isinstance(result, dict):
            fail('provider_response_invalid', 'Provider returned an unexpected response shape. Check the endpoint and protocol in relay settings.')
        if result.get('status') == 'fail' or result.get('error'):
            fail('provider_error', 'Eden AI reported an upstream model error. Check the upstream provider, model, credentials and quota in relay settings.')
        text = result.get('generated_text')
    else:
        choices = data.get('choices') or []
        if not isinstance(choices,list) or choices and not isinstance(choices[0],dict):fail('provider_response_invalid','Provider returned invalid choice data. Check the endpoint and model protocol.')
        choice = choices[0] if choices and isinstance(choices[0], dict) else {}
        message=choice.get('message') or {}
        if not isinstance(message,dict):fail('provider_response_invalid','Provider returned invalid message data. Check the endpoint and model protocol.')
        if message.get('refusal') or isinstance(message.get('content'),list) and any(isinstance(item,dict) and item.get('type')=='refusal' for item in message['content']):
            fail('provider_blocked', 'Provider declined or filtered the response. Revise the prompt or supplied app content.')
        if choice.get('finish_reason') == 'length':
            fail('provider_output_limit', 'Provider reached the output token limit. Increase Max tokens in relay settings or request a smaller app or change.')
        message = choice.get('message') or {}
        if choice.get('finish_reason') == 'content_filter' or message.get('refusal'):
            fail('provider_blocked', 'Provider declined or filtered the response. Revise the prompt or supplied app content.')
        text = message.get('content')
        if not text and isinstance(message.get('audio'),dict):text=message['audio'].get('transcript')
        if isinstance(text, list):
            if any(isinstance(item,dict) and item.get('type')=='refusal' for item in text):fail('provider_blocked','Provider declined or filtered the response. Revise the prompt or supplied app content.')
            text = '\n'.join(item['text'] for item in text if isinstance(item, dict) and item.get('type') == 'text' and isinstance(item.get('text'), str))
    if (not isinstance(text,str) or not text.strip()) and allow_media:
        return ''
    if not isinstance(text, str) or not text.strip():
        fail('provider_empty_response', 'Provider returned no answer text. Check the model and protocol in relay settings; reasoning models may need a larger Max tokens budget.')
    return text

def response_content(p,data):
    limit=None
    try:text=response_text(p,data,allow_media=True)
    except ProviderResponseError as error:
        if error.code!='provider_output_limit':raise
        limit=error;text=''
    try:media=multimodal.output(p,data)
    except (ValueError,TypeError,AttributeError) as error:raise ProviderResponseError('provider_media_invalid','Provider returned invalid media. Check the model and response modality; no media was loaded.') from error
    if limit:
        if not media:raise limit
        if p['protocol']=='bedrock':
            message=((data.get('output') or {}).get('message') or {});partial='\n'.join(x.get('text','') for x in message.get('content',[]) if isinstance(x,dict) and isinstance(x.get('text'),str))
        elif p['protocol'] in {'gemini','vertex-gemini'}:
            candidate=(data.get('candidates') or [{}])[0];partial='\n'.join(x.get('text','') for x in (candidate.get('content') or {}).get('parts',[]) if isinstance(x,dict) and isinstance(x.get('text'),str) and not x.get('thought'))
        elif p['protocol']=='anthropic':
            partial='\n'.join(x.get('text','') for x in data.get('content',[]) if isinstance(x,dict) and x.get('type')=='text' and isinstance(x.get('text'),str))
        else:
            message=(data.get('choices') or [{}])[0].get('message') or {};partial=message.get('content') or ''
            if isinstance(partial,list):partial='\n'.join(x.get('text','') for x in partial if isinstance(x,dict) and isinstance(x.get('text'),str) and x.get('type')=='text')
        return {'text':'','media':media,'incomplete':True,'partialText':partial if isinstance(partial,str) else '', 'warning':'Provider reached its output limit. Returned media is retained; partial text is not an executable plan or accepted edit.'}
    if not text.strip() and not media:response_text(p,data)
    raw_usage=data.get('usage') if isinstance(data.get('usage'),dict) else data.get('usageMetadata',{})
    if not isinstance(raw_usage,dict):raw_usage={}
    if p['protocol']=='cohere' and isinstance(raw_usage.get('tokens'),dict):raw_usage={**raw_usage,**raw_usage['tokens']}
    usage={}
    for key,aliases in [('prompt_tokens',('prompt_tokens','input_tokens','inputTokens','promptTokenCount')),('completion_tokens',('completion_tokens','output_tokens','outputTokens','candidatesTokenCount')),('total_tokens',('total_tokens','totalTokens','totalTokenCount'))]:
        value=next((raw_usage[name] for name in aliases if type(raw_usage.get(name)) is int and raw_usage[name]>=0),None)
        if value is not None:usage[key]=value
    if 'total_tokens' not in usage and 'prompt_tokens' in usage and 'completion_tokens' in usage:
        usage['total_tokens']=usage['prompt_tokens']+usage['completion_tokens']
    return {'text':text,**({'media':media} if media else {}),**({'usage':usage} if usage else {})}

def profile_identity(profile):
    import hashlib
    keys=('id','endpoint','model','protocol','awsRegion','vertexProject','vertexLocation','inputModalities','temperature','tokenLimitEnabled','maxTokens','upstreamProvider','parameters','enabled')
    revision=hashlib.sha256(json.dumps({key:profile.get(key) for key in keys},sort_keys=True).encode()).hexdigest()
    return profile['id']+'@'+revision

class Store:
    def __init__(self,path):
        self.path=Path(path)
        self.lock=threading.RLock()
        self.data=normalize(json.loads(self.path.read_text())) if self.path.exists() else dict(format='architex-relay-providers',version=1,activeProfileId='edenai',profiles=[preset(k) for k in TEMPLATES],allowedOrigins=[])
    def snapshot(self,secrets=False):
        with self.lock: result=json.loads(json.dumps(self.data))
        if not secrets:
            for p in result['profiles']:
                p['hasApiKey']=bool(p.pop('apiKey'))
                for field,flag in [('awsAccessKeyId','hasAwsAccessKey'),('awsSecretAccessKey','hasAwsSecretKey'),('awsSessionToken','hasAwsSessionToken')]: p[flag]=bool(p.pop(field,''))
                # Values may be gateway secrets; expose only which names are set.
                p['headerNames']=sorted(p.pop('headers',{}) or {})
        return result
    def active(self,profile_id=None):
        with self.lock:
            selected=profile_id if profile_id is not None else self.data['activeProfileId']
            profile=next((p for p in self.data['profiles'] if p['id']==selected),None)
            if profile is None:raise ValueError('Unknown provider profile')
            if not profile.get('enabled',True):raise ValueError('Provider profile is disabled. Enable it in relay settings before using it.')
            return dict(profile)
    def handoff(self):
        with self.lock:
            value=self.data.get('agentHandoff',{});roles={}
            for role,key in [('primary','primaryProfileId'),('continuation','continuationProfileId'),('detector','detectorProfileId')]:
                identity=value.get(key) or (self.data['activeProfileId'] if role=='primary' else '')
                profile=next((p for p in self.data['profiles'] if p['id']==identity),None)
                if profile and not profile.get('enabled',True): profile=None
                if profile:
                    roles[role]={'id':profile_identity(profile),'profileId':profile['id'],'modalities':profile.get('inputModalities',['text'])}
                else:roles[role]=None
            return {'mode':value.get('mode','shadow'),**roles}

    def model_profiles(self):
        with self.lock:
            return [dict(id=profile_identity(p),profileId=p['id'],name=p['name'],modalities=p.get('inputModalities',['text']),enabled=p.get('enabled',True)) for p in self.data['profiles'] if p.get('enabled',True)]

    def collaboration(self):
        with self.lock:
            value=self.data.get('agentCollaboration',{'mode':'off','members':[],'maxConsultations':2,'interval':5})
            def reference(profile):
                return {'id':profile_identity(profile),'profileId':profile['id'],'name':profile['name'],'modalities':profile.get('inputModalities',['text'])}
            profiles={profile['id']:profile for profile in self.data['profiles']}
            coordinator=profiles.get(self.data['activeProfileId'])
            if not coordinator or not coordinator.get('enabled',True):
                coordinator=next((p for p in profiles.values() if p.get('enabled',True)),coordinator)
            return {'mode':value['mode'],'maxConsultations':value['maxConsultations'],'interval':value['interval'],'coordinator':reference(coordinator) if coordinator and coordinator.get('enabled',True) else None,'members':[{**reference(profiles[member['profileId']]),'role':member['role']} for member in value['members'] if profiles[member['profileId']].get('enabled',True)]}

    def save(self,data,keep_keys=True):
        with self.lock:
            normalized=normalize(data,self.data if keep_keys else None)
            self.path.parent.mkdir(parents=True,exist_ok=True)
            fd,temp=tempfile.mkstemp(dir=self.path.parent,prefix='.relay-',suffix='.tmp')
            try:
                with os.fdopen(fd,'w') as stream: json.dump(normalized,stream,indent=2)
                os.chmod(temp,0o600)
                os.replace(temp,self.path)
            finally:
                if os.path.exists(temp): os.unlink(temp)
            self.data=normalized
