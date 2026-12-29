'use strict';

// S80 part 2, step 3b (first piece): createLaneLauncher (lane-launch.js), the main-owned launch
// requests the Composer's adapter sends to the app. A fake window and a hand-driven clock.

const assert = require('node:assert/strict');
const { createLaneLauncher, LaneLaunchError, DEFAULT_TTL_MS } = require('./lane-launch');
const { createClaudeAdapter } = require('./adapters');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
function req(extra) {
  return { provider: 'claude', repo: 'AgentCommandCenter', model: 'opus-5.5', effort: 'high', tier: 1, role: 'builder', task_id: 't1', lane_id: 'l1', session_id: SESSION, resume: false, ...(extra || {}) };
}

function rig(opts) {
  const o = opts || {};
  let clock = 1000;
  const timers = [];
  const asked = [];
  let n = 0;
  const lanes = createLaneLauncher({
    requestPane: o.requestPane || ((m) => { asked.push(m); return true; }),
    now: () => clock,
    setTimer: (fn, ms) => { const t = { fn, at: clock + ms, done: false }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.done = true; },
    randomId: o.randomId || (() => (++n).toString(16).padStart(32, '0')),
    ttlMs: o.ttlMs,
  });
  return {
    lanes, asked,
    tick(ms) { clock += ms; },
    advance(ms) { clock += ms; for (const t of timers) if (!t.done && t.at <= clock) { t.done = true; t.fn(); } },
  };
}

function code(fn) {
  try { fn(); } catch (e) { assert.ok(e instanceof LaneLaunchError, String(e)); return e.code; }
  return 'no-throw';
}

(async () => {
  await test('needs requestPane', () => {
    assert.throws(() => createLaneLauncher({}), /requestPane/);
  });

  await test('the window gets only the request id and a label, never the launch fields', async () => {
    const r = rig();
    const p = r.lanes.launch(req());
    assert.equal(r.asked.length, 1);
    assert.deepEqual(Object.keys(r.asked[0]).sort(), ['label', 'request_id']);
    assert.match(r.asked[0].request_id, /^[0-9a-f]{32}$/);
    assert.equal(r.asked[0].label, 't1 / l1');
    assert.ok(!JSON.stringify(r.asked[0]).includes('opus'));
    assert.equal(r.lanes.pending(), 1);
    const fields = r.lanes.claim(r.asked[0].request_id);
    assert.equal(fields.model, 'opus-5.5');
    assert.equal(fields.role, 'builder');
    assert.ok(Object.isFrozen(fields));
    r.lanes.started(r.asked[0].request_id, 'pane-7');
    assert.deepEqual(await p, { ok: true, pane_id: 'pane-7', session_id: SESSION });
    assert.equal(r.lanes.pending(), 0);
  });

  await test('a request is read once: a second claim, or an answer after the first, is refused', async () => {
    const r = rig();
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    r.lanes.claim(id);
    assert.equal(code(() => r.lanes.claim(id)), 'claimed');
    r.lanes.started(id, 'pane-1');
    await p;
    assert.equal(code(() => r.lanes.claim(id)), 'answered');
    assert.equal(code(() => r.lanes.started(id, 'pane-2')), 'answered');
    assert.equal(code(() => r.lanes.failed(id, 'x')), 'answered');
  });

  await test('an unknown or malformed id is refused, and nothing is answered', () => {
    const r = rig();
    assert.equal(code(() => r.lanes.claim('f'.repeat(32))), 'unknown');
    assert.equal(code(() => r.lanes.claim('not-an-id')), 'bad_id');
    assert.equal(code(() => r.lanes.claim({ request_id: 'x' })), 'bad_id');
    assert.equal(code(() => r.lanes.claim(undefined)), 'bad_id');
  });

  await test('a pane can\'t be reported started before pty-start read its request', async () => {
    const r = rig();
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    assert.equal(code(() => r.lanes.started(id, 'pane-1')), 'not_claimed');
    assert.equal(r.lanes.pending(), 1);
    r.lanes.failed(id, 'the window closed');
    assert.deepEqual(await p, { ok: false, reason: 'the window closed' });
  });

  await test('live: a claimed, open request passes; an unclaimed, expired or answered one throws by name', async () => {
    const r = rig();
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    assert.equal(code(() => r.lanes.live(id)), 'not_claimed');
    r.lanes.claim(id);
    assert.equal(r.lanes.live(id), true);
    r.tick(DEFAULT_TTL_MS);
    assert.equal(code(() => r.lanes.live(id)), 'expired');
    assert.match((await p).reason, /expired/, 'the adapter hears the expiry');
    assert.equal(code(() => r.lanes.started(id, 'pane-1')), 'expired');
    const r2 = rig();
    r2.lanes.launch(req());
    const id2 = r2.asked[0].request_id;
    r2.lanes.claim(id2);
    r2.lanes.started(id2, 'pane-2');
    assert.equal(code(() => r2.lanes.live(id2)), 'answered');
  });

  await test('an expired request answers the adapter and can\'t be claimed', async () => {
    const r = rig({ ttlMs: 5000 });
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    r.advance(5000);
    const res = await p;
    assert.equal(res.ok, false);
    assert.match(res.reason, /expired/);
    assert.equal(code(() => r.lanes.claim(id)), 'expired');
    assert.equal(r.lanes.pending(), 0);
  });

  await test('a claim at the deadline is refused even before the timer fires', async () => {
    const r = rig({ ttlMs: 5000 });
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    r.tick(5000); // the clock reaches the deadline; the timer hasn't run
    assert.equal(code(() => r.lanes.claim(id)), 'expired');
    assert.match((await p).reason, /expired/);
    const q = rig({ ttlMs: 5000 });
    const p2 = q.lanes.launch(req());
    q.tick(4999);
    q.lanes.claim(q.asked[0].request_id);
    q.lanes.started(q.asked[0].request_id, 'pane-3');
    assert.equal((await p2).ok, true);
    assert.equal(DEFAULT_TTL_MS, 60000);
  });

  await test('a bad pane id from pty-start is a refusal that says a pane may be running', async () => {
    const r = rig();
    const p = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    r.lanes.claim(id);
    r.lanes.started(id, '../x');
    const res = await p;
    assert.equal(res.ok, false);
    assert.match(res.reason, /may be running/);
  });

  await test('no window to ask, or a throwing one, refuses at once', async () => {
    const a = rig({ requestPane: () => false });
    const ra = await a.lanes.launch(req());
    assert.equal(ra.ok, false);
    assert.match(ra.reason, /no window/);
    const b = rig({ requestPane: () => { throw new Error('webContents destroyed'); } });
    const rb = await b.lanes.launch(req());
    assert.match(rb.reason, /webContents destroyed/);
    const c = rig({ requestPane: () => ({ ok: false, reason: 'window hidden' }) });
    assert.match((await c.lanes.launch(req())).reason, /window hidden/);
    assert.equal(a.lanes.pending() + b.lanes.pending() + c.lanes.pending(), 0);
  });

  await test('the request\'s fields are checked before anything is asked', async () => {
    const bad = [
      [{ provider: 'codex' }, /not wired/],
      [{ repo: '../etc' }, /repository name/],
      [{ repo: 'C:\\x' }, /repository name/],
      [{ model: 'Opus 5.5; rm' }, /model/],
      [{ effort: 'ultra' }, /effort/],
      [{ tier: 4 }, /tier/],
      [{ tier: '1' }, /tier/],
      [{ role: 'Builder --x' }, /role/],
      [{ task_id: 'T 1' }, /task_id/],
      [{ lane_id: '' }, /lane_id/],
      [{ session_id: 'nope' }, /session_id/],
      [{ session_id: undefined }, /session_id/],
      [{ session_id: null, resume: true }, /resume needs/],
      [{ resume: 'yes' }, /resume/],
      [{ command: 'claude --dangerously-skip-permissions' }, /unknown field "command"/],
      [{ cwd: 'C:\\' }, /unknown field "cwd"/],
    ];
    for (const [extra, re] of bad) {
      const r = rig();
      const res = await r.lanes.launch(req(extra));
      assert.equal(res.ok, false, JSON.stringify(extra));
      assert.match(res.reason, re, JSON.stringify(extra));
      assert.equal(r.asked.length, 0, JSON.stringify(extra));
    }
    const r = rig();
    assert.equal((await r.lanes.launch(null)).ok, false);
    assert.equal((await r.lanes.launch([])).ok, false);
    // a role-less lane and a fresh session are fine
    const ok = rig();
    const p = ok.lanes.launch(req({ role: null, session_id: null }));
    assert.equal(ok.lanes.claim(ok.asked[0].request_id).role, null);
    ok.lanes.started(ok.asked[0].request_id, 'pane-9');
    assert.deepEqual(await p, { ok: true, pane_id: 'pane-9' });
  });

  await test('a reused or malformed random id never opens a second request', async () => {
    const r = rig({ randomId: () => 'a'.repeat(32) });
    const p = r.lanes.launch(req());
    const res = await r.lanes.launch(req({ lane_id: 'l2' }));
    assert.equal(res.ok, false);
    assert.match(res.reason, /fresh/);
    assert.equal(r.asked.length, 1);
    r.lanes.failed('a'.repeat(32), 'closed');
    await p;
    assert.equal((await r.lanes.launch(req())).ok, false, 'a spent id is not fresh either');
    const m = rig({ randomId: () => 'xyz' });
    assert.match((await m.lanes.launch(req())).reason, /fresh/);
    const t = rig({ randomId: () => { throw new Error('no entropy'); } });
    assert.match((await t.lanes.launch(req())).reason, /no entropy/);
  });

  await test('the Claude adapter starts a lane through it', async () => {
    const r = rig();
    const records = [];
    const log = { append: (ev) => { records.push(ev); return { ok: true, record: ev }; } };
    const adapter = createClaudeAdapter({
      log, records: [], launch: r.lanes.launch, write: () => ({ ok: true }), status: () => null,
      lastMessage: () => undefined, mintSessionId: () => SESSION, fencedRoles: new Set(), isPaused: () => false,
    });
    const started = adapter.start({ provider: 'claude', repo: 'AgentCommandCenter', model: 'opus-5.5', effort: 'high', tier: 1, task_id: 't1', lane_id: 'l1', role: 'builder' });
    await new Promise((res) => setImmediate(res));
    assert.equal(r.asked.length, 1, 'the adapter asked for one pane');
    const fields = r.lanes.claim(r.asked[0].request_id);
    assert.equal(fields.session_id, SESSION);
    assert.equal(fields.resume, false);
    r.lanes.started(r.asked[0].request_id, 'pane-5');
    const out = await started;
    assert.equal(out.pane_id, 'pane-5');
  });

  process.stdout.write(`\nlane-launch.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})();
