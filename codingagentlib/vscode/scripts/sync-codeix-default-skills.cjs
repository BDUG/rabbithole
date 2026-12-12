'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../../..');
const seedPath = path.join(root, 'server/skill_sources/seed.json');
const outputPath = path.join(__dirname, '../src/codeix-default-skills.json');
const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
const skills = seed.documents.filter(document => document.kind === 'skill');
const sourceIds = new Set(skills.map(document => document.source));
const sources = Object.fromEntries(seed.sources.filter(source => sourceIds.has(source.id)).map(source => {
  if (source.license !== 'MIT' || !/^[a-f0-9]{40}$/i.test(source.revision || '')) {
    throw Error(`Refusing to bundle ${source.id}: expected a pinned MIT source.`);
  }
  return [source.id, { repository:source.repository, revision:source.revision, license:source.license, url:source.url }];
}));
if (!skills.length || skills.some(skill => !sources[skill.source] || typeof skill.content !== 'string')) {
  throw Error('The codeiX seed contains a skill without verified source attribution.');
}
const artifact = {
  app:'codeiX', seed:'server/skill_sources/seed.json', sources,
  skills:skills.map(skill => ({
    id:skill.id, name:skill.name, description:skill.description,
    contentHash:crypto.createHash('sha256').update(skill.content).digest('hex'),
    source:skill.source, content:skill.content,
  })),
};
const text = JSON.stringify(artifact, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(outputPath, 'utf8') !== text) {
    console.error('Bundled VS Code codeiX skills are stale; run node codingagentlib/vscode/scripts/sync-codeix-default-skills.cjs.');
    process.exitCode = 1;
  } else console.log(`PASS: ${skills.length} pinned MIT codeiX skills match the server seed.`);
} else {
  fs.writeFileSync(outputPath, text);
  console.log(`Wrote ${skills.length} pinned MIT codeiX skills to ${path.relative(root, outputPath)}.`);
}
