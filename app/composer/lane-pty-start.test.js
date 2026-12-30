'use strict';

// S80 part 2, step 3b (third piece): createLanePtyStart (lane-pty-start.js), pty-start for a
// Composer lane's pane. A real lane launcher (lane-launch.js) and a fake start path that records
// what main's ordinary pty-start would have been given. The wiring in app/main.js is read from its
// source at the end, so a later change there that skips this path fails here.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLanePtyStart, REASON } = require('./lane-pty-start');
const { createLaneLauncher } = require('./lane-launch');
const os = require('node:os');
const { createSessionMemoryStore } = require('../session-memory');
const { checkResume } = require('../session-resume');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const ROOT = process.platform === 'win32' ? 'C:\\Projects\\AgentCommandCenter' : '/projects/AgentCommandCenter';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BLUE_SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const VALID_ROLES = new Set(['builder', 'reviewer', 'codebase-scout', 'web-scout', 'operator', 'source-scout', 'page-reader']);
const FENCED_ROLES = new Set(['web-scout', 'operator', 'source-scout', 'page-reader']);
const TRUSTED = { sender: 'trusted' };
const UNTRUSTED = { sender: 'other' };

function req(extra) {
  return { provider: 'claude', repo: 'AgentCommandCenter', model: 'opus-5.5', effort: 'high', tier: 1, role: 'builder', task_id: 't1', lane_id: 'l1', session_id: SESSION, resume: false, ...(extra || {}) };
}

function rig(o) {
  const opts = o || {};
  const asked = [];
  const starts = [];
  const logs = [];
  let n = 0;
  const lanes = createLaneLauncher({
    requestPane: (m) => { asked.push(m); return true; },
    randomId: () => (++n).toString(16).padStart(32, '0'),
    setTimer: () => null,
    clearTimer: () => {},
  });
  const start = opts.start || ((e, o2, id, lane) => { starts.push({ e, opts: o2, id, lane }); return { ok: true, id, switchMode: null }; });
  const handler = createLanePtyStart({
    lanes,
    senderRefusal: (e) => (e === TRUSTED ? null : 'untrusted-sender'),
    repoDir: opts.repoDir || ((name) => (name === 'AgentCommandCenter' ? ROOT : null)),
    validRoles: VALID_ROLES,
    fencedRoles: FENCED_ROLES,
    start,
    log: (line) => logs.push(line),
    ...(opts.onStarted ? { onStarted: opts.onStarted } : {}),
  });
  return { lanes, handler, asked, starts, logs };
}

(async () => {
  await test('needs each dependency', () => {
    assert.throws(() => createLanePtyStart({}), /senderRefusal/);
    const base = { senderRefusal() {}, repoDir() {}, start() {}, validRoles: new Set(), fencedRoles: new Set() };
    assert.throws(() => createLanePtyStart(base), /lane launcher/);
    assert.throws(() => createLanePtyStart({ ...base, lanes: { claim() {}, started() {}, failed() {} }, validRoles: [] }), /validRoles/);
  });

  await test('a lane starts through the ordinary start path with main-built opts, and the adapter hears the pane id', async () => {
    const r = rig();
    const answer = r.lanes.launch(req());
    const id = r.asked[0].request_id;
    const res = r.handler.handle(TRUSTED, { cols: 120, rows: 30 }, 'pty7', id);
    assert.deepEqual(res, { ok: true, id: 'pty7', switchMode: null });
    assert.equal(r.starts.length, 1);
    assert.deepEqual(r.starts[0].opts, { agent: 'claude', role: 'builder', model: 'opus', effort: 'high', cwd: ROOT, cols: 120, rows: 30 });
    assert.equal(r.starts[0].e, TRUSTED, 'the start path gets the same event, so its own sender check runs too');
    assert.equal(r.starts[0].id, 'pty7');
    assert.deepEqual({ ...r.starts[0].lane }, { sessionId: SESSION, tier: 1 });
    assert.ok(Object.isFrozen(r.starts[0].lane));
    assert.ok(!('sessionId' in r.starts[0].opts) && !('resumeSessionId' in r.starts[0].opts), 'the session id is never a launch field');
    assert.deepEqual(await answer, { ok: true, pane_id: 'pty7', session_id: SESSION });
    assert.equal(r.lanes.pending(), 0);
  });

  await test('sonnet-5.5 starts as sonnet, and no size means pty-start picks its own', async () => {
    const r = rig();
    r.lanes.launch(req({ model: 'sonnet-5.5', effort: 'medium', role: null }));
    r.handler.handle(TRUSTED, {}, 'pty2', r.asked[0].request_id);
    assert.deepEqual(r.starts[0].opts, { agent: 'claude', role: 'builder', model: 'sonnet', effort: 'medium', cwd: ROOT });
  });

  await test('an untrusted sender is refused before the request is claimed', async () => {
    const r = rig();
    r.lanes.launch(req());
    const id = r.asked[0].request_id;
    assert.deepEqual(r.handler.handle(UNTRUSTED, {}, 'pty1', id), { ok: false, error: REASON.SENDER });
    assert.equal(r.starts.length, 0);
    // The request is still unread, so the trusted window can still start it.
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', id).ok, true);
  });

  await test('any launch field from the renderer is refused before the claim, and nothing starts', async () => {
    for (const bad of [{ cwd: '/elsewhere' }, { model: 'haiku' }, { agent: 'claude' }, { role: 'operator' }, { initialPrompt: 'hi' }, { resumeSessionId: SESSION }, { cols: 80, command: 'x' }]) {
      const r = rig();
      r.lanes.launch(req());
      const id = r.asked[0].request_id;
      assert.deepEqual(r.handler.handle(TRUSTED, bad, 'pty1', id), { ok: false, error: REASON.RENDERER_FIELDS }, JSON.stringify(bad));
      assert.equal(r.starts.length, 0);
      assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', id).ok, true, 'the request was not spent by the refused call');
    }
    for (const bad of [null, 'opts', [1], 5]) {
      const r = rig();
      assert.equal(r.handler.handle(TRUSTED, bad, 'pty1', '0'.repeat(32)).error, REASON.RENDERER_FIELDS);
      assert.equal(r.starts.length, 0);
    }
  });

  await test('unknown, malformed and reused request ids are refused with their reason, and nothing starts', async () => {
    const r = rig();
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', 'f'.repeat(32)).error, 'lane-request-unknown');
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', 'not-an-id').error, 'lane-request-bad_id');
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', null).error, 'lane-request-bad_id');
    r.lanes.launch(req());
    const id = r.asked[0].request_id;
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', id).ok, true);
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty2', id).error, 'lane-request-answered');
    assert.equal(r.starts.length, 1, 'a reused id starts no second pane');
  });

  await test('a request lane-pty-opts refuses answers the adapter with that reason', async () => {
    const r = rig({ repoDir: () => null });
    const answer = r.lanes.launch(req());
    const res = r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id);
    assert.deepEqual(res, { ok: false, error: 'lane-repo-not-on-rail' });
    assert.equal(r.starts.length, 0);
    assert.deepEqual(await answer, { ok: false, reason: 'lane-repo-not-on-rail' });
  });

  await test('a fenced role is refused by name, before any start', async () => {
    const r = rig();
    const answer = r.lanes.launch(req({ role: 'web-scout' }));
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id).error, 'lane-role-fenced');
    assert.equal(r.starts.length, 0);
    assert.equal((await answer).ok, false);
  });

  await test('a lane resume is refused as not wired yet, and the adapter hears it', async () => {
    const r = rig();
    const answer = r.lanes.launch(req({ resume: true }));
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id).error, REASON.RESUME);
    assert.equal(r.starts.length, 0);
    assert.deepEqual(await answer, { ok: false, reason: REASON.RESUME });
  });

  await test("pty-start's own refusal reaches the adapter with its reason", async () => {
    const r = rig({ start: () => ({ ok: false, error: 'cwd-not-authorized' }) });
    const answer = r.lanes.launch(req());
    assert.deepEqual(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), { ok: false, error: 'cwd-not-authorized' });
    assert.deepEqual(await answer, { ok: false, reason: 'cwd-not-authorized' });
    const r2 = rig({ start: () => undefined });
    const answer2 = r2.lanes.launch(req());
    assert.equal(r2.handler.handle(TRUSTED, {}, 'pty1', r2.asked[0].request_id), undefined);
    assert.deepEqual(await answer2, { ok: false, reason: REASON.START_REFUSED });
  });

  await test('a start path that throws answers the adapter and throws on, never a silent success', async () => {
    const r = rig({ start: () => { throw new Error('boom'); } });
    const answer = r.lanes.launch(req());
    assert.throws(() => r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), /boom/);
    assert.deepEqual(await answer, { ok: false, reason: REASON.START_THREW });
  });

  await test('a start that answers a bad pane id tells the adapter a pane may be running', async () => {
    const r = rig({ start: () => ({ ok: true, id: 'PTY 1' }) });
    const answer = r.lanes.launch(req());
    r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id);
    const a = await answer;
    assert.equal(a.ok, false);
    assert.match(a.reason, /a pane may be running/);
  });

  await test('onStarted hears a started pane with the request\'s own fields, before the adapter is answered', async () => {
    const noted = [];
    let answered = false;
    const r = rig({ onStarted: (id, f) => noted.push({ id, model: f.model, effort: f.effort, tier: f.tier, answeredYet: answered }) });
    const answer = r.lanes.launch(req()).then((a) => { answered = true; return a; });
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty7', r.asked[0].request_id).ok, true);
    assert.deepEqual(noted, [{ id: 'pty7', model: 'opus-5.5', effort: 'high', tier: 1, answeredYet: false }]);
    assert.equal((await answer).pane_id, 'pty7');
    // A refused start is never noted.
    const r2 = rig({ start: () => ({ ok: false, error: 'cwd-not-authorized' }), onStarted: () => noted.push('refused') });
    r2.lanes.launch(req());
    r2.handler.handle(TRUSTED, {}, 'pty1', r2.asked[0].request_id);
    assert.equal(noted.length, 1);
  });

  // Silent-failure review run 1 on #839: a pane the Composer can't reach is a failed lane, said so.
  await test('an onStarted that throws is logged with the pane id, and the adapter hears the lane failed (a pane may run)', async () => {
    const r = rig({ onStarted: () => { throw new TypeError('bad'); } });
    const answer = r.lanes.launch(req());
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id).ok, true);
    const heard = await answer;
    assert.equal(heard.ok, false);
    assert.match(JSON.stringify(heard), /lane-pane-untracked/);
    assert.ok(r.logs.some((l) => /lane pane pty1 started but not noted as a lane pane \[TypeError\]/.test(l)), r.logs.join('|'));
    assert.throws(() => createLanePtyStart({ senderRefusal() {}, repoDir() {}, start() {}, validRoles: new Set(), fencedRoles: new Set(), lanes: r.lanes, onStarted: 'x' }), /onStarted/);
  });

  // ---- the wiring in app/main.js --------------------------------------------------------------
  await test('main.js sends a pty-start naming a lane request here, and every other call to its ordinary path', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
    const at = main.indexOf("ipcMain.handle('pty-start',");
    assert.ok(at !== -1);
    const line = main.slice(at, main.indexOf('\n', main.indexOf('\n', at) + 1));
    assert.equal(line.split('\n')[0], "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {");
    const body = main.slice(at, main.indexOf('\n});', at));
    const gateAt = body.indexOf("const sender = launcherGate.assess(e);\n  if (!sender.ok) return refusePty('pty-start', sender.reason);");
    assert.ok(gateAt !== -1, 'the dispatcher checks the sender first, for both paths');
    assert.ok(gateAt < body.indexOf('startPtyPane(') && gateAt < body.indexOf('lanePtyStart.handle('));
    assert.match(body, /return laneRequestId === undefined\n\s+\? startPtyPane\(e, opts, id, null\) : lanePtyStart\.handle\(e, opts, id, laneRequestId\);/);
    assert.equal((main.match(/startPtyPane\(e, opts, id, null\)/g) || []).length, 1, 'only the ordinary call passes no lane');
    assert.equal((main.match(/ipcMain\.handle\('pty-start'/g) || []).length, 1);
    const wiring = main.slice(main.indexOf('const lanePtyStart = createLanePtyStart({'), main.indexOf('});', main.indexOf('const lanePtyStart = createLanePtyStart({')));
    assert.match(wiring, /senderRefusal: \(e\) => ipcSenderRefusal\('pty-start', e\)/);
    assert.match(wiring, /validRoles: VALID_ROLES/);
    assert.match(wiring, /fencedRoles: FENCED_ROLES/);
    assert.match(wiring, /start: \(e, opts, id, lane\) => sessionMemory\(\)\.asOwner\('composer', \(\) => startPtyPane\(e, opts, id, lane\)\)/);
    assert.ok(!main.includes('async function startPtyPane('), 'asOwner covers the start only while it is synchronous');
    assert.match(wiring, /log: \(line\) => tlog\(line, 'error'\)/, 'its refusals reach Logs as errors');
    assert.match(wiring, /onStarted: \(paneId, fields\) => lanePaneCalls\.noteLanePane\(paneId, fields\)/);
    assert.match(wiring, /railRepoNames\(\)\.includes\(name\)/, 'the folder is a repository on the rail, from main\'s own list');
    // The start path takes the lane's session id only for a role pane, and refuses one already running.
    const fn = main.slice(main.indexOf('function startPtyPane(e, opts, id, lane) {'), main.indexOf("ipcMain.on('pty-write'"));
    assert.match(fn, /const laneSessionId = lane && launch\.kind === LAUNCH_KIND\.ROLE \? lane\.sessionId : null;/);
    assert.match(fn, /if \(laneSessionId && new Set\(paneSessions\.values\(\)\)\.has\(laneSessionId\)\) return refuse\('lane-session-running'\);/);
    assert.match(fn, /const claudeSessionId = resumeSessionId \|\| laneSessionId\n/);
    assert.ok(fn.indexOf('const laneSessionId') > fn.indexOf('const resumeSessionId = resumeCheck.sessionId;')
      && fn.indexOf('const laneSessionId') < fn.indexOf('prepareAdmissionPaneLaunch('), 'after the resume check, before the admission claim');
  });

  // Issue #1246. main.js's own `start` line runs here, on the real session store and this module; only
  // the process start is a stand-in, which records the pane as startPtyPane does (its recordStart call
  // names no owner, checked below).
  await test('a worker started through main.js\'s own line is recorded as the Composer\'s, so Resume never offers it', async () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
    const at = main.indexOf('const lanePtyStart = createLanePtyStart({');
    const line = /\n  start: (.+),\n/.exec(main.slice(at, main.indexOf('\n});', at)));
    assert.ok(line, 'the start line');
    const call = main.slice(main.indexOf('sessionMemory().recordStart({'), main.indexOf('}));', main.indexOf('sessionMemory().recordStart({')));
    assert.ok(call.length > 0 && !/owner/.test(call), 'pty-start names no owner itself');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-owner-'));
    try {
      const store = createSessionMemoryStore({ userDataDir: dir });
      const startPtyPane = (e, o, id, lane) => {
        const sessionId = lane ? lane.sessionId : BLUE_SESSION;
        const r = store.recordStart({ sessionId, paneId: id, role: o.role, cli: 'claude', worktree: o.cwd, model: o.model, effort: o.effort });
        return r.ok ? { ok: true, id, switchMode: null } : { ok: false, error: r.reason };
      };
      const start = new Function('sessionMemory', 'startPtyPane', `return ${line[1]};`)(() => store, startPtyPane);
      const r = rig({ start });
      const launched = r.lanes.launch(req());
      const res = r.handler.handle(TRUSTED, { cols: 80, rows: 24 }, 'pty1', r.asked[0].request_id);
      assert.equal(res.ok, true, res.error);
      assert.equal((await launched).ok, true);
      startPtyPane(TRUSTED, { role: 'builder', cwd: ROOT }, 'pty2', null); // a pane Blue opens
      store.closeOpen('mako-closed');

      const offer = store.resumeOffer();
      assert.deepEqual(offer.records.map((x) => x.sessionId), [BLUE_SESSION], 'Blue\'s own pane is offered, the worker is not');
      const launch = { ok: true, kind: 'role', role: 'builder', fenced: false };
      const ask = (requested) => checkResume({ requested, launch, cwd: ROOT, offer, running: new Set(), sameFolder: (a, b) => a === b });
      assert.equal(ask(BLUE_SESSION).ok, true);
      assert.deepEqual(ask(SESSION), { ok: false, reason: 'resume-session-not-offered' }, 'and a request naming the worker\'s session is refused');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  console.log(`lane-pty-start: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
