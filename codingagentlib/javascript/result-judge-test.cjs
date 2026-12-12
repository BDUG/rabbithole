'use strict';
const assert = require('node:assert/strict');
global.SuiteCodingAgentSpec = require('./spec.js');
const L = require('./loop.js');
const J = require('./result-judge.js');

(async () => {
  // Deterministic precheck catches pending verification without calling judge model
  let judgeCalls = 0;
  const pre = await J.evaluateResult(
    async () => { judgeCalls++; return { verdict: 'pass' }; },
    { goal: 'Edit and test', workingBrief: { verificationPending: true }, events: [] },
    { status: 'done', outcome: 'complete', summary: 'Edited' }
  );
  assert.equal(pre.verdict, 'revise');
  assert.equal(pre.source, 'deterministic_precheck');
  assert.equal(judgeCalls, 0);

  // Full loop integration: judge rejects first completion, accepts revised completion
  const updates = [];
  let modelStep = 0;
  const res = await L.run(
    { id: 'judge-loop', events: [], tools: [], permissions: {} },
    {
      batch: 0,
      record: async () => {},
      finish: async () => {},
      onUpdate: (u) => updates.push(u),
      resultJudge: async () => {
        judgeCalls++;
        if (judgeCalls === 1) {
          return { verdict: 'revise', score: 0.3, summary: 'Need clearer summary', issues: [{ severity: 'error', message: 'Too vague' }] };
        }
        return { verdict: 'pass', score: 0.96, summary: 'Verified and complete' };
      },
      model: async (req) => {
        modelStep++;
        const summary = req.resultJudgment?.verdict === 'revise' ? 'Detailed verified summary' : 'Done';
        return JSON.stringify({ sessionId: req.sessionId, step: req.step, status: 'done', plan: 'Finish', action: null, outcome: 'complete', summary });
      },
    }
  );
  assert.equal(res.status, 'complete');
  assert.equal(res.judgment.verdict, 'pass');
  assert.equal(judgeCalls, 2);
  assert.equal(modelStep, 2);
  assert.ok(updates.some((u) => u.kind === 'result_judgment' && u.judgment.verdict === 'revise'));

  // Fail-open error policy
  const fallback = await J.evaluateResult(
    async () => { throw Error('Judge service timeout'); },
    { goal: 'Test', workingBrief: { verificationPending: false }, events: [] },
    { status: 'done', outcome: 'complete', summary: 'Ok' },
    { precheck: false, onError: 'allow' }
  );
  assert.equal(fallback.verdict, 'pass');
  assert.equal(fallback.source, 'fallback_on_error');

  const cache=new Map(),requests=[];
  const evidenceJudge=async request=>{requests.push(request);return {verdict:'pass',criteria:[{name:'evidence',passed:true}]};};
  const evidence={goal:'x'.repeat(2500)+'goal',events:[{kind:'observation',value:{id:'same',ok:true,result:{text:'old'}}}]};
  const candidate={status:'done',summary:'s'.repeat(1500)+'first'};
  const first=await J.evaluateResult(evidenceJudge,evidence,candidate,{cache});first.criteria[0].passed=false;
  const hit=await J.evaluateResult(evidenceJudge,evidence,candidate,{cache});assert.equal(hit.cached,true);assert.equal(hit.criteria[0].passed,true);
  candidate.summary='s'.repeat(1500)+'changed';assert.equal((await J.evaluateResult(evidenceJudge,evidence,candidate,{cache})).cached,false);
  evidence.events[0].value.result.text='new evidence';assert.equal((await J.evaluateResult(evidenceJudge,evidence,candidate,{cache})).cached,false);
  assert.match(requests.at(-1).recentObservations[0].resultPreview,/new evidence/);
  evidence.events.push({kind:'user',value:{status:'follow_up',text:'New acceptance condition'}});
  assert.equal((await J.evaluateResult(evidenceJudge,evidence,candidate,{cache})).cached,false);
  assert.deepEqual(requests.at(-1).userInstructions,['New acceptance condition']);assert.equal(requests.at(-1).goal,evidence.goal);
  assert.throws(()=>J.normalizeJudgment({}));assert.throws(()=>J.normalizeJudgment({verdict:'pass',criteria:[{name:'checks',passed:'false'}]}));
  assert.equal(J.normalizeJudgment({verdict:'pass',criteria:[{name:'checks',passed:false}]}).verdict,'revise');
  await assert.rejects(J.evaluateResult(async()=>({}),{},candidate));
  const redacted=await J.evaluateResult(async()=>{throw Error('private-provider-credential');},{},candidate,{onError:'allow'});
  assert.ok(!JSON.stringify(redacted).includes('private-provider-credential'));
  console.log('PASS: Result judging agent precheck, cache, retry recovery, and fail-open policy.');
})();
