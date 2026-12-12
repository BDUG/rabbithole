/* Host-owned model catalogue and explicit lifecycle; saving never starts a model. */
(() => {
  'use strict';
  const root = document.createElement('section');
  root.id = 'model-hosting';
  root.hidden = true;
  root.innerHTML = `<h3>Lighter local model</h3><p>Configure and start a pinned local model, then choose it as the default or as an input route. This host accepts text only. Starting a model may download weights and consume substantial memory; saving never starts one.</p><p data-enabled></p><div class="actions"><button type="button" data-refresh>Refresh status</button><button type="button" data-add>Add model</button></div><form><div data-models></div><h3>Default and input routes</h3><p>Choose a hosted model here, or a saved provider profile. Input overrides inherit the default when empty.</p><div class="fields" data-routes></div><button type="submit">Save model and routes</button></form><p data-status role="status" aria-live="polite"></p><div data-processes></div>`;
  document.querySelector('#profileLocalSettings').append(root);
  window.addEventListener('relay-profile-selected',event=>{root.hidden=event.detail?.provider!=='local';});
  const $ = selector => root.querySelector(selector);
  let state, busy = false, dirty = false, selectedLocalProfileId = null;
  const fields = {id:'ID', name:'Name', repository:'Hugging Face owner/model', revision:'Pinned commit SHA (40 hex characters)', chatTemplate:'Chat template', maxInputTokens:'Maximum input tokens', maxTokens:'Maximum output tokens', requestTimeoutSeconds:'Inference timeout (seconds)', port:'Port (0 chooses an available port)'};
  const numeric = {maxInputTokens:[1,32768], maxTokens:[1,4096], requestTimeoutSeconds:[1,1800], port:[0,65535]};
  async function request(data) {
    const response = await fetch('/api/model-hosting', {method:data ? 'POST' : 'GET', headers:{'X-Architex-Admin':'1', ...(data ? {'Content-Type':'application/json'} : {})}, ...(data ? {body:JSON.stringify(data)} : {})});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Model hosting request failed');
    return result;
  }
  function button(text, action) {
    const node = document.createElement('button');node.type='button';node.textContent=text;node.onclick=action;return node;
  }
  function entries() {
    return [...$('[data-models]').children].map(card => Object.fromEntries([
      ...Object.keys(fields).map(key => [key, numeric[key] ? Number(card.querySelector(`[name="${key}"]`).value) : card.querySelector(`[name="${key}"]`).value.trim()]), ['inputModalities',['text']]
    ]));
  }
  function add(model) {
    const card=document.createElement('fieldset');const legend=document.createElement('legend');legend.textContent='Hosted model';card.append(legend);
    const grid=document.createElement('div');grid.className='fields';card.append(grid);
    for (const [key,title] of Object.entries(fields)) {
      const label=document.createElement('label');label.textContent=title;
      const input=document.createElement(key==='chatTemplate'?'select':'input');input.name=key;input.required=true;
      if(key==='chatTemplate') for(const value of ['chatml','llama3','lfm3']) input.add(new Option(value,value));
      if(numeric[key]) {input.type='number';[input.min,input.max]=numeric[key];}
      if(key==='revision') input.pattern='[a-fA-F0-9]{40}';
      if(key==='id') input.pattern='[a-zA-Z0-9_-]{1,64}';
      input.value=model[key] ?? '';label.append(input);grid.append(label);
    }
    card.append(button('Remove from catalogue',()=>{card.remove();dirty=true;routes(readRoutes());}));
    $('[data-models]').append(card);
  }
  function readRoutes() {
    const value={inputs:{}};
    for(const select of $('[data-routes]').querySelectorAll('select')) {
      const target=select.value ? JSON.parse(select.value) : null;
      if(select.name==='default') value.default=target;else if(target) value.inputs[select.name]=target;
    }
    return value;
  }
  function profileLabel(model) {
    try {const host=new URL(model.endpoint).hostname;if(['localhost','[::1]'].includes(host)||/^127\.\d+\.\d+\.\d+$/.test(host))return 'Local endpoint';}catch {}
    return 'Remote profile';
  }
  function routes(value) {
    $('[data-routes]').replaceChildren();
    const remoteProfiles=state.remoteProfiles.filter(model=>model.provider!=='local');
    for(const type of ['default',...state.inputTypes]) {
      const label=document.createElement('label');label.textContent=type==='default'?'Default model':`${type} input override`;
      const select=document.createElement('select');select.name=type;
      select.add(new Option(type==='default'?'Choose a default':'Inherit default',''));select.required=type==='default';
      for(const [kind,models] of [['remote',remoteProfiles],['local',entries()]]) for(const model of models) {
        if(type!=='default' && !(model.inputModalities || ['text']).includes(type)) continue;
        const option=new Option(`${kind==='local'?'Hosted local':profileLabel(model)}: ${model.name || model.id}${model.enabled===false?' · inactive':''}`,JSON.stringify({kind,id:model.id}));option.disabled=model.enabled===false;select.add(option);
      }
      let target=type==='default'?value?.default:value?.inputs?.[type];
      if(type==='default'&&selectedLocalProfileId&&entries().length)target={kind:'local',id:entries()[0].id};
      if(target?.kind==='remote'&&state.remoteProfiles.some(model=>model.id===target.id&&model.provider==='local'))target=entries().length?{kind:'local',id:entries()[0].id}:null;
      if(target) select.value=JSON.stringify(target);
      label.append(select);$('[data-routes]').append(label);
    }
  }
  function render(next, catalogue=false) {
    state=next;
    $('[data-enabled]').textContent=state.enabled?'Lighter hosting enabled.':'Hosting disabled. Start the server with --lighter-executable /absolute/path/to/lighter-serve to enable start controls.';
    if(catalogue) {
      $('[data-models]').replaceChildren();state.models.forEach(add);routes(state.routes);dirty=false;
    }
    $('[data-processes]').replaceChildren();
    if(state.routingError) {const error=document.createElement('p');error.textContent=state.routingError;$('[data-processes]').append(error);}
    for(const model of state.models) {
      const process=state.states.find(item=>item.id===model.id);
      const row=document.createElement('div');const title=document.createElement('p');
      title.textContent=`${model.name}: ${process?.status || 'stopped'}${process?.pid ? ` · PID ${process.pid}` : ''}${process?.error ? ` · ${process.error}` : ''}`;row.append(title);
      const active=process && ['starting','ready','stopping'].includes(process.status);
      const start=button('Start',()=>run(async()=>render(await request({action:'start',id:model.id}))));start.disabled=!state.enabled || active;
      const stop=button('Stop',()=>run(async()=>render(await request({action:'stop',id:model.id}))));stop.disabled=!active;
      row.append(start,stop);
      if(process?.logs?.length) {const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Process logs';const log=document.createElement('pre');log.style.whiteSpace='pre-wrap';log.textContent=process.logs.join('\n');details.append(summary,log);row.append(details);}
      $('[data-processes]').append(row);
    }
  }
  async function run(action) {
    if(busy) return;busy=true;root.setAttribute('aria-busy','true');
    const controls=[...root.querySelectorAll('button')];const disabled=controls.map(node=>node.disabled);controls.forEach(node=>node.disabled=true);
    try {await action();$('[data-status]').textContent='Model hosting updated.';}
    catch(error) {$('[data-status]').textContent=error.message;}
    finally {controls.forEach((node,i)=>{if(node.isConnected)node.disabled=disabled[i];});busy=false;root.removeAttribute('aria-busy');}
  }
  window.addEventListener('relay-profile-selected',event=>{selectedLocalProfileId=event.detail?.provider==='local'?event.detail.id:null;if(state)routes(state.routes);});
  $('form').addEventListener('input',()=>{dirty=true;});
  $('[data-models]').addEventListener('change',()=>routes(readRoutes()));
  $('[data-add]').onclick=()=>{if(!state)return;const previous=readRoutes();add({id:'',name:'',repository:'',revision:'',chatTemplate:'chatml',maxInputTokens:1024,maxTokens:128,requestTimeoutSeconds:300,port:0});dirty=true;routes(previous);};
  $('[data-refresh]').onclick=()=>run(async()=>render(await request(),!dirty));
  $('form').onsubmit=event=>{event.preventDefault();run(async()=>render(await request({action:'save',config:{format:'suite-model-hosting',version:1,models:entries(),routes:readRoutes()}}),true));};
  run(async()=>render(await request(),true));
})();
