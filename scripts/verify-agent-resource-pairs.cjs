#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const resourcesDir = path.join(root, 'profiles', 'resources');
const agentsDir = path.join(root, 'profiles', 'agent-configurations');
const recipesDir = path.join(root, 'profiles', 'recipes');
const AgentProfile = require(path.join(root, 'codingagentlib', 'vscode', 'src', 'agent-profile.cjs'));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function ids(items, label) {
  if (!Array.isArray(items)) throw Error(label + ' must be an array');
  const values = items.map(item => typeof item === 'string' ? item : item?.id);
  if (values.some(id => typeof id !== 'string' || !id.trim())) throw Error(label + ' contains an invalid ID');
  return values;
}

function sameIds(left, right) {
  return left.length === right.length && left.every(id => right.includes(id));
}

const profiles = fs.readdirSync(agentsDir).filter(name => name.endsWith('.agent-profile.json')).sort();
const errors = [];
for (const name of profiles) {
  const file = path.join(agentsDir, name);
  let profile;
  try {
    profile = readJson(file);
    AgentProfile.normalizeProfile(profile);
  } catch (error) {
    errors.push(name + ': invalid Agent Profile: ' + error.message);
    continue;
  }
  const recipeFile = path.join(recipesDir, profile.id + '.recipe.json');
  if (!fs.existsSync(recipeFile)) {
    errors.push(profile.id + ': missing recipe ' + path.basename(recipeFile));
    continue;
  }
  let recipe;
  try { recipe = readJson(recipeFile); }
  catch (error) { errors.push(profile.id + ': invalid recipe JSON: ' + error.message); continue; }
  if (recipe.id !== profile.id) errors.push(profile.id + ': recipe ID does not match Agent Profile ID');
  if (recipe.profiles?.agentConfiguration !== profile.id) {
    errors.push(profile.id + ': recipe points to a different Agent Profile');
  }
  const resourceId = recipe.profiles?.resource;
  const resourceFile = path.join(resourcesDir, resourceId + '.resource-profile.json');
  if (!resourceId || !fs.existsSync(resourceFile)) {
    errors.push(profile.id + ': missing resource profile ' + String(resourceId));
    continue;
  }
  let resource;
  try { resource = readJson(resourceFile); }
  catch (error) { errors.push(profile.id + ': invalid resource profile JSON: ' + error.message); continue; }
  if (resource.id !== resourceId) errors.push(profile.id + ': selected resource file ID does not match recipe');
  try {
    if (!ids(resource.workflows, resource.id + ' workflows').includes(recipe.profiles?.workflow)) {
      errors.push(profile.id + ': recipe workflow is not in resource pack ' + resourceId);
    }
  } catch (error) { errors.push(profile.id + ': ' + error.message); }
  let profileFailed = errors.some(error => error.startsWith(profile.id + ':')) ||
    errors.some(error => error.startsWith(profile.id + ' '));
  for (const [profileCategory, resourceCategory] of [['skills', 'skills'], ['agents', 'agents'], ['workflows', 'workflows']]) {
    let selected, packaged;
    try {
      selected = ids(profile.resources?.[profileCategory], profile.id + ' resources.' + profileCategory);
      packaged = ids(resource[resourceCategory], resource.id + ' ' + resourceCategory);
    } catch (error) { errors.push(profile.id + ' ' + profileCategory + ': ' + error.message); profileFailed = true; continue; }
    const missing = packaged.filter(id => !selected.includes(id));
    const extra = selected.filter(id => !packaged.includes(id));
    if (!sameIds(selected, packaged)) {
      errors.push(profile.id + ' ' + profileCategory + ': missing [' + missing.join(', ') + '], extra [' + extra.join(', ') + ']');
      profileFailed = true;
    }
  }
  let selectedTools = [];
  try { selectedTools = ids(profile.resources?.tools, profile.id + ' resources.tools'); }
  catch (error) { errors.push(profile.id + ' tools: ' + error.message); profileFailed = true; }
  if (selectedTools.length > 20 || new Set(selectedTools.map(id => id.toLowerCase())).size !== selectedTools.length) {
    errors.push(profile.id + ' tools: duplicate IDs or exceeds the 20-reference limit');
    profileFailed = true;
  }
  console.log((profileFailed ? 'FAIL ' : 'PASS ') + profile.id + ' ↔ ' + resource.id);
}
if (errors.length) {
  for (const error of errors) console.error('ERROR ' + error);
  process.exitCode = 1;
} else {
  console.log(profiles.length + ' Agent Profiles match their recipe resource packs. Tool IDs remain host-catalog preferences, outside resource bundles.');
}
