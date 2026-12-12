'use strict';

const WebModels = require('../media/web-models.js');

const DEFAULT_OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_RELAY_ENDPOINT = 'http://127.0.0.1:8000/api/chat';

function choices(base = {}) {
  const current = base.transport === 'relay' ? 'Relay' : base.transport === 'web' ? 'Web provider' : 'OpenAI-compatible';
  const currentModel = base.transport === 'relay' ? '' : base.model;
  const out = [
    { id: 'default', label: `Default · ${current}${currentModel ? ' · ' + currentModel : ''}`, description: 'Use the configured primary provider', models: models('default', base) },
    { id: 'openai', label: `OpenAI-compatible${base.transport === 'openai' && base.model ? ' · ' + base.model : ''}`, description: 'Use the configured OpenAI-compatible endpoint, or api.openai.com', models: models('openai', base) },
    { id: 'relay', label: 'Suite relay', description: 'Use the configured relay, or localhost:8000', models: models('relay', base) },
    ...WebModels.providers.map((provider) => ({ id: 'web:' + provider.id, label: provider.name + ' · Web', description: 'Visible browser session · no API key', models: [provider.id] })),
  ];
  return out;
}

function resolve(id, base = {}) {
  if (typeof id === 'string' && id.startsWith('relay-profile:')) { const profileId=id.slice('relay-profile:'.length); if(!profileId)throw Error('Choose an enabled relay profile.'); return {transport:'relay',endpoint:base.relayEndpoint||DEFAULT_RELAY_ENDPOINT,model:'',profileId}; }
  if (typeof id !== 'string' || !choices(base).some((choice) => choice.id === id)) throw Error('Choose a supported model provider.')
  if (id === 'default') return null;
  if (id === 'openai') return {
    transport: 'openai',
    endpoint: base.transport === 'openai' ? base.endpoint : DEFAULT_OPENAI_ENDPOINT,
    model: base.transport === 'openai' ? base.model : 'gpt-4.1',
  };
  if (id === 'relay') return {
    transport: 'relay',
    endpoint: base.transport === 'relay' ? base.endpoint : DEFAULT_RELAY_ENDPOINT,
    model: '',
  };
  const provider = WebModels.provider(id.slice(4));
  return { transport: 'web', endpoint: provider.url, model: provider.id, inputModalities: ['text'], webProviderId: provider.id };
}

function models(id, base = {}) {
  if (id === 'default') return base.transport === 'web' || base.transport === 'relay' ? [] : (base.model ? [base.model] : []);
  if (id === 'openai') return base.transport === 'openai' && base.model ? [base.model] : [];
  if (id === 'relay') return [];
  if (id.startsWith('web:')) return [WebModels.provider(id.slice(4)).id];
  return [];
}

function describe(id, base = {}) {
  const found = choices(base).find((choice) => choice.id === id);
  return found?.label || choices(base)[0].label;
}

module.exports = { DEFAULT_OPENAI_ENDPOINT, DEFAULT_RELAY_ENDPOINT, choices, resolve, models, describe };
