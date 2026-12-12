#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const extensionRoot = path.join(root, 'codingagentlib', 'vscode');
const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
const extensionReadme = fs.readFileSync(path.join(extensionRoot, 'README.md'), 'utf8');
const featurePlaybookPath = path.join(extensionRoot, 'PLAYBOOK.md');
const featurePlaybook = fs.readFileSync(featurePlaybookPath, 'utf8');
const examplesPlaybook = fs.readFileSync(path.join(root, 'codingagentlib', 'EXAMPLES-PLAYBOOK.md'), 'utf8');
const rootReadme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const errors = [];

function requireMentions(values, document, description) {
  const missing = values.filter(value => !document.includes(value));
  if (missing.length) errors.push(`${description} missing from documentation: ${missing.join(', ')}`);
  return missing.length;
}

function exampleFiles(directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...exampleFiles(absolute));
    else if (entry.isFile() && entry.name !== 'README.md'
      && /\.(?:py|cjs|js|rs|sh|json|ya?ml|html|md)$/i.test(entry.name)) {
      result.push(path.relative(root, absolute).split(path.sep).join('/'));
    }
  }
  return result;
}

function checkScreenshotReferences() {
  const targets = [];
  const pattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of featurePlaybook.matchAll(pattern)) {
    const target = match[1].trim().replace(/^<|>$/g, '').split(/[?#]/, 1)[0];
    if (/\.(?:png|jpe?g|gif|webp|svg)$/i.test(target) && !/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      targets.push(target);
    }
  }
  const unique = [...new Set(targets)];
  const outsidePackage = unique.filter(target =>
    !path.resolve(path.dirname(featurePlaybookPath), target).startsWith(extensionRoot + path.sep));
  if (outsidePackage.length) errors.push(`Feature-playbook screenshots are outside the packaged extension: ${outsidePackage.join(', ')}`);
  const missing = unique.filter(target => !fs.existsSync(path.resolve(path.dirname(featurePlaybookPath), target)));
  if (missing.length) errors.push(`Feature-playbook screenshots missing on disk: ${missing.join(', ')}`);
  return new Set(targets).size;
}

function checkPackagedMarkdownLinks(filePath, document) {
  const invalid = [];
  const pattern = /!?(?:\[[^\]]*\])\(([^)]+)\)/g;
  for (const match of document.matchAll(pattern)) {
    const target = match[1].trim().replace(/^<|>$/g, '').split(/[?#]/, 1)[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const resolved = path.resolve(path.dirname(filePath), target);
    const relative = path.relative(extensionRoot, resolved).split(path.sep).join('/');
    const insideExtension = resolved === extensionRoot || resolved.startsWith(extensionRoot + path.sep);
    // VSCE stores the manifest README as lowercase `readme.md`; relative
    // `README.md` links therefore do not resolve from the Linux VSIX.
    const renamedManifestReadme = relative === 'README.md';
    if (!insideExtension || !fs.existsSync(resolved) || renamedManifestReadme) {
      invalid.push(match[1]);
    }
  }
  if (invalid.length) errors.push(`Packaged documentation links escape the extension or target missing files (${path.relative(root, filePath)}): ${[...new Set(invalid)].join(', ')}`);
  return invalid.length;
}

function checkFeatureMatrix() {
  const lines = featurePlaybook.split(/\r?\n/);
  const heading = lines.indexOf('## Pick a workflow');
  if (heading < 0) {
    errors.push('Feature playbook has no Pick a workflow matrix.');
    return { rows: 0, sections: 0 };
  }
  const rows = [];
  let index = heading + 1;
  while (index < lines.length && !lines[index].startsWith('|')) index += 1;
  for (; index < lines.length && lines[index].startsWith('|'); index += 1) {
    if (lines[index].includes('](#') && /\.(?:png|jpe?g|webp)/i.test(lines[index])) rows.push(lines[index]);
  }
  const sections = [...featurePlaybook.matchAll(/^## \d+\. /gm)];
  if (!rows.length) errors.push('Feature-playbook workflow matrix has no screenshot-backed rows.');
  if (rows.length !== sections.length) {
    errors.push(`Feature matrix has ${rows.length} workflow rows for ${sections.length} numbered sections.`);
  }
  return { rows: rows.length, sections: sections.length };
}

function checkExampleWalkthroughs(files) {
  const lines = examplesPlaybook.split(/\r?\n/);
  const missing = [];
  for (const file of files) {
    const shortPath = file.replace(/^codingagentlib\//, '');
    const mention = lines.findIndex(line => line.includes(file) || line.includes(shortPath));
    if (mention < 0) continue; // Path coverage reports this separately.
    let start = mention;
    while (start >= 0 && !/^#{1,6} /.test(lines[start])) start -= 1;
    let end = mention + 1;
    while (end < lines.length && !/^#{1,6} /.test(lines[end])) end += 1;
    const section = lines.slice(Math.max(start, 0), end).join('\n');
    const steps = [...section.matchAll(/^\s*\d+\.\s+/gm)].length;
    if (steps < 2) missing.push(`${file} (guide section has ${steps} ordered steps)`);
  }
  if (missing.length) errors.push(`Examples lack a step-by-step walkthrough: ${missing.join(', ')}`);
  return files.length - missing.length;
}

const settingIds = Object.keys(manifest.contributes?.configuration?.properties || {});
const commandTitles = (manifest.contributes?.commands || []).map(command => command.title);
const views = Object.values(manifest.contributes?.views || {}).flat();
const missingSettings = requireMentions(settingIds, extensionReadme, 'VS Code setting IDs');
const missingCommands = requireMentions(commandTitles, featurePlaybook, 'VS Code command titles');
const unmentionedViews = views.filter(view => !featurePlaybook.includes(view.name) && !featurePlaybook.includes(view.id));
if (unmentionedViews.length) errors.push(`VS Code views missing from feature playbook: ${unmentionedViews.map(view => view.name).join(', ')}`);
checkPackagedMarkdownLinks(path.join(extensionRoot, 'README.md'), extensionReadme);
checkPackagedMarkdownLinks(featurePlaybookPath, featurePlaybook);

const inventories = [
  'codingagentlib/examples',
  'codingagentlib/rust/examples',
  'codingagentlib/vscode/examples',
].flatMap(directory => exampleFiles(path.join(root, directory)));
const missingExamplePaths = inventories.filter(file => !examplesPlaybook.includes(file)
  && !examplesPlaybook.includes(file.replace(/^codingagentlib\//, '')));
if (missingExamplePaths.length) errors.push(`Example source/resource paths missing from walkthrough: ${missingExamplePaths.join(', ')}`);
const guidedExamples = checkExampleWalkthroughs(inventories.filter(file => !missingExamplePaths.includes(file)));
const screenshotCount = checkScreenshotReferences();
const matrix = checkFeatureMatrix();
requireMentions(
  ['codingagentlib/vscode/PLAYBOOK.md', 'codingagentlib/EXAMPLES-PLAYBOOK.md'],
  rootReadme,
  'Root README playbook links',
);

console.log(`Setting IDs: ${settingIds.length}; absent: ${missingSettings}.`);
console.log(`Command titles: ${commandTitles.length}; absent: ${missingCommands}.`);
console.log(`Contributed views: ${views.length}; absent: ${unmentionedViews.length}.`);
console.log(`Example source/resource paths: ${inventories.length}; absent: ${missingExamplePaths.length}.`);
console.log(`Examples in stepwise sections: ${guidedExamples}/${inventories.length}.`);
console.log(`Feature workflows: ${matrix.rows}; numbered walkthroughs: ${matrix.sections}; screenshot references: ${screenshotCount}.`);

if (errors.length) {
  for (const error of errors) console.error(`FAIL ${error}`);
  process.exitCode = 1;
} else {
  console.log('VS Code documentation coverage passed.');
}
