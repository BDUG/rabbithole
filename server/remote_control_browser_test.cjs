#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', {
  paths: [path.resolve(__dirname, '../codingagentlib/vscode')],
}));

const UI = path.join(__dirname, 'remote_control', 'ui');
const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const TASK_ID = 'a'.repeat(32);
const DIFF_HASH = 'c'.repeat(64);
let task = null;
let startCount = 0;
const steeringMessages = [];
let server;
let browser;

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function createServer() {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && ASSETS[url.pathname]) {
      const [filename, contentType] = ASSETS[url.pathname];
      const body = fs.readFileSync(path.join(UI, filename));
      const headers = { 'Content-Type': contentType, 'Cache-Control': 'no-store' };
      if (url.pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';
      response.writeHead(200, headers);
      response.end(body);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/session') return sendJson(response, 200, { authenticated: true });
    if (request.method === 'GET' && url.pathname === '/api/workspaces') return sendJson(response, 200, { workspaces: [{ id: 'demo', name: 'Demo project' }] });
    if (request.method === 'GET' && url.pathname === '/api/tasks') return sendJson(response, 200, { tasks: task ? [task] : [] });
    if (request.method === 'POST' && url.pathname === '/api/tasks') {
      const body = await readJson(request);
      task = {
        id: TASK_ID, ...body, status: 'draft', createdAt: Date.now() / 1000,
        updatedAt: Date.now() / 1000, sessionId: null, baseCommit: null,
        summary: null, outcome: null, question: null, error: null,
        runApprovedAt: null, reviewDecision: null, reviewNote: null, reviewedDiffHash: null,
      };
      return sendJson(response, 201, { taskId: task.id, status: task.status });
    }
    const taskMatch = url.pathname.match(/^\/api\/tasks\/([a-f0-9]{32})(?:\/(events|diff|start|answer|steer|stop|review))?$/);
    if (taskMatch && task) {
      const action = taskMatch[2] || '';
      if (request.method === 'GET' && action === '') return sendJson(response, 200, { task });
      if (request.method === 'GET' && action === 'events') return sendJson(response, 200, { events: [], next: 0 });
      if (request.method === 'GET' && action === 'diff') {
        return sendJson(response, 200, { diffHash: DIFF_HASH, patch: 'diff --git a/readme.txt b/readme.txt\n+reviewed change\n', files: ['readme.txt'], fileCount: 1, truncated: false, redacted: false });
      }
      if (request.method === 'POST' && action === 'start') {
        await readJson(request);
        startCount += 1;
        task.status = 'queued';
        task.runApprovedAt = Date.now() / 1000;
        return sendJson(response, 202, { taskId: task.id, status: task.status });
      }
      if (request.method === 'POST' && action === 'answer') {
        const body = await readJson(request);
        task.status = 'ready';
        task.question = null;
        task.reviewNote = null;
        task.lastAnswer = body.answer;
        return sendJson(response, 202, { taskId: task.id, status: task.status });
      }
      if (request.method === 'POST' && action === 'steer') {
        const body = await readJson(request);
        steeringMessages.push(body.message);
        return sendJson(response, 202, { taskId: task.id, status: task.status });
      }
      if (request.method === 'POST' && action === 'review') {
        const body = await readJson(request);
        assert.equal(body.diffHash, DIFF_HASH);
        task.status = body.decision;
        task.reviewDecision = body.decision;
        task.reviewNote = body.note || null;
        return sendJson(response, 202, { taskId: task.id, status: task.status });
      }
      if (request.method === 'POST' && action === 'stop') {
        await readJson(request);
        task.status = 'cancelled';
        return sendJson(response, 202, { taskId: task.id, status: task.status });
      }
    }
    sendJson(response, 404, { error: 'Not found' });
  });
}

async function main() {
  server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept());
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#app-view:not(.hidden)');

  const initialLayout = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    shortButtons: [...document.querySelectorAll('button')].filter(button => {
      const rect = button.getBoundingClientRect();
      return rect.width && rect.height && rect.height < 44;
    }).map(button => button.textContent.trim()),
  }));
  assert.equal(initialLayout.scrollWidth, initialLayout.width, 'mobile PWA should not overflow horizontally');
  assert.deepEqual(initialLayout.shortButtons, [], 'visible mobile buttons should meet the 44px touch target');

  await page.getByRole('button', { name: 'New task' }).click();
  await page.locator('#title').fill('Mobile task');
  await page.locator('#goal').fill('Keep the task running after the browser closes.');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.waitForSelector('#detail-panel .status-pill');
  assert.equal(task.status, 'draft');
  assert.equal(startCount, 0, 'saving a draft must not start a worker');
  await page.getByRole('button', { name: 'Approve run' }).click();
  await page.waitForFunction(() => document.querySelector('#detail-panel .status-pill')?.textContent === 'Queued');
  assert.equal(startCount, 1);

  task.status = 'running';
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByLabel('Steer the active run').fill('Focus on the failing API test.');
  await page.getByRole('button', { name: 'Send steering' }).click();
  assert.equal(task.status, 'running');
  assert.equal(startCount, 1, 'steering must not start or restart a run');
  assert.deepEqual(steeringMessages, ['Focus on the failing API test.']);

  task.status = 'waiting';
  task.question = 'Should I update the docs too?';
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByLabel('Reply to the agent').fill('Yes, update the docs.');
  await page.getByRole('button', { name: 'Send answer' }).click();
  await page.waitForFunction(() => document.querySelector('#detail-panel .status-pill')?.textContent === 'Ready to resume');
  assert.equal(startCount, 1, 'answering a question must not resume a worker');
  await page.getByRole('button', { name: 'Approve resume' }).click();
  await page.waitForFunction(() => document.querySelector('#detail-panel .status-pill')?.textContent === 'Queued');
  assert.equal(startCount, 2);

  task.status = 'review';
  task.summary = 'Run completed';
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Load task diff' }).click();
  await page.getByText('reviewed change').waitFor();
  await page.getByRole('button', { name: 'Accept diff' }).click();
  await page.waitForFunction(() => document.querySelector('#detail-panel .status-pill')?.textContent === 'Accepted');
  assert.equal(task.reviewDecision, 'accepted');

  await context.close();
  await browser.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  process.stdout.write('PASS remote-control PWA mobile workflow: draft, explicit run/resume, answer, diff review, no horizontal overflow, 44px targets\n');
}

main().catch(async error => {
  process.stderr.write((error.stack || String(error)) + '\n');
  try { if (browser) await browser.close(); } catch {}
  try { if (server) await new Promise(resolve => server.close(resolve)); } catch {}
  process.exitCode = 1;
});
