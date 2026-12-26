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

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const ROOT = process.platform === 'win32' ? 'C:\\Projects\\AgentCommandCenter' : '/projects/AgentCommandCenter';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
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
    ...(opts.now ? { now: opts.now } : {}),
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
    ...(opts.makeWorktree ? { makeWorktree: opts.makeWorktree } : {}),
    ...('authorityLevel' in opts ? { authorityLevel: opts.authorityLevel } : {}),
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

  // ---- S80 part 2b: each lane in its own git worktree ------------------------------------------
  const WT = process.platform === 'win32' ? 'D:\\Mako\\worktrees\\AgentCommandCenter-a1b2c3' : '/srv/mako/worktrees/AgentCommandCenter-a1b2c3';

  await test('without makeWorktree every lane is still refused by name, never started in the shared checkout', async () => {
    const r = rig();
    const handler = createLanePtyStart({ lanes: r.lanes, senderRefusal: () => null, repoDir: () => ROOT, validRoles: VALID_ROLES, fencedRoles: FENCED_ROLES, start: () => { throw new Error('started'); }, worktrees: false });
    const answer = r.lanes.launch(req());
    assert.deepEqual(handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), { ok: false, error: 'lane-worktree-not-wired' });
    assert.deepEqual(await answer, { ok: false, reason: 'lane-worktree-not-wired' });
  });

  await test('with makeWorktree the pane starts in the new worktree, made from the rail repository, with the request\'s own fields', async () => {
    const made = [];
    const r = rig({ makeWorktree: async (repo, f) => { made.push({ repo, lane: f.lane_id, starts: r.starts.length }); return { ok: true, dir: WT }; } });
    const answer = r.lanes.launch(req());
    const res = await r.handler.handle(TRUSTED, { cols: 100 }, 'pty3', r.asked[0].request_id);
    assert.equal(res.ok, true);
    assert.deepEqual(made, [{ repo: ROOT, lane: 'l1', starts: 0 }], 'the worktree is made before any start, from the repository folder main looked up');
    assert.equal(r.starts.length, 1);
    assert.equal(r.starts[0].opts.cwd, WT, 'never the shared checkout');
    assert.equal(r.starts[0].opts.cols, 100);
    assert.equal(r.starts[0].lane.sessionId, SESSION);
    assert.equal((await answer).pane_id, 'pty3');
  });

  await test('onStarted hears the lane\'s worktree with a worktree, and null without one', async () => {
    const heard = [];
    const r = rig({ makeWorktree: async () => ({ ok: true, dir: WT }), onStarted: (id, f, where) => heard.push(where) });
    r.lanes.launch(req());
    await r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id);
    const r2 = rig({ onStarted: (id, f, where) => heard.push(where) });
    r2.lanes.launch(req());
    r2.handler.handle(TRUSTED, {}, 'pty2', r2.asked[0].request_id);
    assert.deepEqual(heard, [{ worktree: WT }, { worktree: null }]);
    assert.ok(Object.isFrozen(heard[0]));
  });

  await test('a worktree that is refused, malformed, rejected or thrown refuses the lane, starts nothing and says so in Logs', async () => {
    const cases = [
      [() => ({ ok: false, reason: 'worktree-creation-failed\nsecond line' }), /lane worktree not made \[worktree-creation-failed second line\]/],
      [() => ({ ok: true, dir: 'relative/dir' }), /lane worktree not made \[no folder\]/],
      [() => ({ ok: true, dir: `${WT}\n` }), /lane worktree not made \[no folder\]/],
      [() => ({ ok: true }), /lane worktree not made/],
      [() => null, /lane worktree not made/],
      [async () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); }, /lane worktree threw \[EACCES\]/],
      [() => { throw new TypeError('sync'); }, /lane worktree threw \[TypeError\]/],
    ];
    for (const [makeWorktree, logged] of cases) {
      const r = rig({ makeWorktree });
      const answer = r.lanes.launch(req());
      assert.deepEqual(await r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), { ok: false, error: REASON.WORKTREE_FAILED });
      assert.equal(r.starts.length, 0);
      assert.deepEqual(await answer, { ok: false, reason: REASON.WORKTREE_FAILED });
      assert.ok(r.logs.some((l) => logged.test(l)), r.logs.join('|'));
    }
  });

  await test('a refusal before the worktree (sender, fields, role, resume) makes no worktree', async () => {
    let made = 0;
    const r = rig({ makeWorktree: async () => { made++; return { ok: true, dir: WT }; } });
    r.lanes.launch(req({ role: 'web-scout' }));
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id).error, 'lane-role-fenced');
    r.lanes.launch(req({ resume: true }));
    assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[1].request_id).error, REASON.RESUME);
    r.lanes.launch(req());
    assert.equal(r.handler.handle(UNTRUSTED, {}, 'pty1', r.asked[2].request_id).error, REASON.SENDER);
    assert.equal(r.handler.handle(TRUSTED, { cwd: '/x' }, 'pty1', r.asked[2].request_id).error, REASON.RENDERER_FIELDS);
    assert.equal(made, 0);
    assert.throws(() => createLanePtyStart({ senderRefusal() {}, repoDir() {}, start() {}, validRoles: new Set(), fencedRoles: new Set(), lanes: r.lanes, makeWorktree: 'x' }), /makeWorktree/);
  });

  await test('a request that expires while its worktree is made starts no pane, and Logs name the worktree left', async () => {
    let clock = 1000;
    const r = rig({ now: () => clock, makeWorktree: async () => { clock += 61 * 1000; return { ok: true, dir: WT }; } });
    const answer = r.lanes.launch(req());
    const res = await r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id);
    assert.deepEqual(res, { ok: false, error: 'lane-request-expired' });
    assert.equal(r.starts.length, 0, 'no pane after the adapter was told the launch failed');
    assert.match((await answer).reason, /expired/);
    assert.ok(r.logs.some((l) => l.includes('lane pane not started after its worktree [lane-request-expired]') && l.includes(WT)), r.logs.join('|'));
    assert.equal(r.lanes.pending(), 0);
  });

  await test('a request still open after a slow worktree starts its pane once', async () => {
    let clock = 1000;
    const r = rig({ now: () => clock, makeWorktree: async () => { clock += 59 * 1000; return { ok: true, dir: WT }; } });
    const answer = r.lanes.launch(req());
    assert.equal((await r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id)).ok, true);
    assert.equal(r.starts.length, 1);
    assert.equal((await answer).pane_id, 'pty1');
  });

  await test('makeWorktree without the launcher\'s live check is refused at creation', () => {
    assert.throws(() => createLanePtyStart({ senderRefusal() {}, repoDir() {}, start() {}, validRoles: new Set(), fencedRoles: new Set(), lanes: { claim() {}, started() {}, failed() {} }, makeWorktree: async () => ({}) }), /live check/);
  });

  await test('a start that throws after the worktree answers the adapter and rejects, never a silent success', async () => {
    const r = rig({ makeWorktree: async () => ({ ok: true, dir: WT }), start: () => { throw new Error('boom'); } });
    const answer = r.lanes.launch(req());
    await assert.rejects(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), /boom/);
    assert.deepEqual(await answer, { ok: false, reason: REASON.START_THREW });
  });

  // ---- S80 part 2b: the lane's authority level, from main's own setting ------------------------
  await test('a lane runs at the stored level, or medium when none is stored, as an ordinary pane would', async () => {
    for (const [stored, want] of [['minimum', 'minimum'], ['medium', 'medium'], ['high', 'high'], [undefined, 'medium'], [null, 'medium']]) {
      const r = rig({ authorityLevel: () => stored });
      r.lanes.launch(req());
      assert.equal(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id).ok, true);
      assert.equal(r.starts[0].opts.authority, want, String(stored));
    }
    const r = rig();
    r.lanes.launch(req());
    r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id);
    assert.equal('authority' in r.starts[0].opts, false, 'without authorityLevel nothing is added');
  });

  await test('Maximum, an unknown level and an unreadable setting refuse the lane before any worktree is made', async () => {
    const cases = [[() => 'maximum', REASON.AUTHORITY_MAXIMUM], [() => 'bypassPermissions', REASON.AUTHORITY_UNKNOWN],
      [() => 7, REASON.AUTHORITY_UNKNOWN], [() => { throw new Error('settings'); }, REASON.AUTHORITY_UNREADABLE]];
    for (const [authorityLevel, reason] of cases) {
      let made = 0;
      const r = rig({ authorityLevel, makeWorktree: async () => { made++; return { ok: true, dir: WT }; } });
      const answer = r.lanes.launch(req());
      assert.deepEqual(r.handler.handle(TRUSTED, {}, 'pty1', r.asked[0].request_id), { ok: false, error: reason });
      assert.equal(made, 0);
      assert.equal(r.starts.length, 0);
      assert.deepEqual(await answer, { ok: false, reason });
    }
    assert.throws(() => createLanePtyStart({ senderRefusal() {}, repoDir() {}, start() {}, validRoles: new Set(), fencedRoles: new Set(), lanes: rig().lanes, authorityLevel: 'high' }), /authorityLevel/);
  });

  await test('the renderer cannot set the lane\'s level', async () => {
    const r = rig({ authorityLevel: () => 'minimum' });
    r.lanes.launch(req());
    assert.equal(r.handler.handle(TRUSTED, { authority: 'high' }, 'pty1', r.asked[0].request_id).error, REASON.RENDERER_FIELDS);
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
    assert.match(wiring, /start: startPtyPane/);
    assert.match(wiring, /log: \(line\) => tlog\(line, 'error'\)/, 'its refusals reach Logs as errors');
    assert.match(wiring, /onStarted: \(paneId, fields, where\) => lanePaneCalls\.noteLanePane\(paneId, fields, where\)/);
    assert.match(main, /\n  worktreeOf: \(paneId\) => lanePaneCalls\.worktreeOf\(paneId\),\n/, "the Composer reads each lane's worktree from the lane pane calls");
    assert.match(wiring, /railRepoNames\(\)\.includes\(name\)/, 'the folder is a repository on the rail, from main\'s own list');
    // S80 part 2b: each lane's worktree is made by the New agent dialog's own path, and no lane is
    // ever started with worktrees switched off or in the shared checkout.
    assert.match(wiring, /makeWorktree: makeLaneWorktree/);
    assert.match(wiring, /authorityLevel: \(\) => loadSettings\(\)\.authority,/, "the level is main's own stored setting");
    assert.doesNotMatch(wiring, /worktrees: false/);
    assert.match(main, /async function makeLaneWorktree\(repoDir, fields\) \{/);
    const laneFn = main.slice(main.indexOf('async function makeLaneWorktree('), main.indexOf('\n}\n', main.indexOf('async function makeLaneWorktree(')));
    assert.match(laneFn, /knownRepo\(repoDir\)/);
    assert.match(laneFn, /launcherAuthorizer\.authorize\(known\.repo, \{ repoRootsOnly: true \}\)/);
    assert.match(laneFn, /makeAgentWorktree\(/);
    const newAgent = main.slice(main.indexOf("ipcMain.handle('new-agent',"), main.indexOf('\n});', main.indexOf("ipcMain.handle('new-agent',")));
    assert.match(newAgent, /return makeAgentWorktree\(repo, \{ name, taskText, provider \}, refuse\);/, 'the New agent dialog and a lane share one creation path');
    // The start path takes the lane's session id only for a role pane, and refuses one already running.
    const fn = main.slice(main.indexOf('function startPtyPane(e, opts, id, lane) {'), main.indexOf("ipcMain.on('pty-write'"));
    assert.match(fn, /const laneSessionId = lane && launch\.kind === LAUNCH_KIND\.ROLE \? lane\.sessionId : null;/);
    assert.match(fn, /if \(laneSessionId && new Set\(paneSessions\.values\(\)\)\.has\(laneSessionId\)\) return refuse\('lane-session-running'\);/);
    assert.match(fn, /const claudeSessionId = resumeSessionId \|\| laneSessionId\n/);
    assert.ok(fn.indexOf('const laneSessionId') > fn.indexOf('const resumeSessionId = resumeCheck.sessionId;')
      && fn.indexOf('const laneSessionId') < fn.indexOf('prepareAdmissionPaneLaunch('), 'after the resume check, before the admission claim');
  });

  // Test review run 1 on #917 (pr-test-analyzer, MEDIUM): main.js's makeLaneWorktree itself, run
  // from its source with its four helpers stubbed, so a reshaped answer from makeAgentWorktree, or a
  // lost refusal, fails here and not only on Blue's PC.
  await test('main.js makeLaneWorktree: its refusals and its answer', async () => {
    const vm = require('node:vm');
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const from = main.indexOf('async function makeLaneWorktree(repoDir, fields) {');
    const until = main.indexOf('\n}\n', from) + 3;
    assert.ok(from >= 0 && until > from, 'makeLaneWorktree is in main.js');
    // Objects made inside the vm have its own prototypes: compare them as plain data.
    const j = (x) => JSON.parse(JSON.stringify(x));
    function run(o) {
      const calls = [];
      const ctx = {
        knownRepo: (dir) => { calls.push(['knownRepo', dir]); return o.known || { ok: true, repo: 'REPO' }; },
        launcherAuthorizer: { authorize: (repo, opts) => { calls.push(['authorize', repo, opts]); return o.auth || { ok: true, dir: ROOT }; } },
        validateDisplayName: (n) => (o.nameOk === false ? { ok: false } : { ok: true, name: n }),
        makeAgentWorktree: async (repo, meta, refuse) => { calls.push(['make', repo, meta, typeof refuse]); return typeof o.made === 'function' ? o.made(refuse) : o.made; },
        refuseLaunch: (label, reason, detail) => { calls.push(['refuseLaunch', label, reason, detail]); return { ok: false, error: reason, detail }; },
        // S80 part 2c (e): the fresh base, with git stubbed (lane-base.test.js tests freshBase itself).
        freshLaneBase: async (run) => { calls.push(['freshBase', typeof run]); return o.fresh || { ok: true, branch: 'main', commit: 'a'.repeat(40) }; },
        runHelper: async () => '',
        boundedDetail: (t) => String(t || ''),
        tlog: (line) => calls.push(['tlog', line]),
        process: { env: {} },
      };
      vm.runInNewContext(main.slice(from, until) + '\nthis.makeLaneWorktree = makeLaneWorktree;', ctx, { filename: 'main.js' });
      return { fn: ctx.makeLaneWorktree, calls };
    }
    const unknown = run({ known: { ok: false, code: 'projects-folder-unreadable' } });
    assert.deepEqual(j(await unknown.fn(ROOT, { lane_id: 'l1' })), { ok: false, reason: 'projects-folder-unreadable' });
    assert.equal(unknown.calls.length, 1, 'an unknown repository makes nothing');
    const noCode = run({ known: { ok: false } });
    assert.deepEqual(j(await noCode.fn(ROOT, {})), { ok: false, reason: 'unknown-repo' });
    const denied = run({ auth: { ok: false, reason: 'not-a-repo-root' } });
    assert.deepEqual(j(await denied.fn(ROOT, { lane_id: 'l1' })), { ok: false, reason: 'not-a-repo-root' });
    assert.ok(!denied.calls.some((c) => c[0] === 'make'), 'a refused root makes nothing');
    const good = run({ made: { ok: true, worktree: 'W', id: 'x' } });
    assert.deepEqual(j(await good.fn(ROOT, { lane_id: 'l1' })), { ok: true, dir: 'W' });
    const make = good.calls.find((c) => c[0] === 'make');
    assert.deepEqual(j(good.calls.find((c) => c[0] === 'authorize')[2]), { repoRootsOnly: true });
    assert.deepEqual(make[1], { ok: true, dir: ROOT }, 'the authorized repository is what is made from');
    assert.deepEqual(j(make[2]), { name: 'Composer lane l1', taskText: null, provider: 'claude', base: 'a'.repeat(40) });
    assert.ok(good.calls.findIndex((c) => c[0] === 'freshBase') < good.calls.findIndex((c) => c[0] === 'make'), 'the base is fetched first');
    assert.ok(good.calls.some((c) => c[0] === 'tlog' && /lane l1 starts from origin\/main at a{12}$/.test(c[1])), 'the base is named in Logs');
    // S80 part 2c (e): a remote that can't be fetched refuses the lane, visibly, and makes nothing.
    const stale = run({ fresh: { ok: false, reason: 'lane-base-fetch-failed', detail: 'fatal: offline' } });
    assert.deepEqual(j(await stale.fn(ROOT, { lane_id: 'l1' })), { ok: false, reason: 'lane-base-fetch-failed' });
    assert.ok(!stale.calls.some((c) => c[0] === 'make'), 'no worktree from a stale copy');
    assert.deepEqual(stale.calls.find((c) => c[0] === 'refuseLaunch'), ['refuseLaunch', 'Composer lane worktree', 'lane-base-fetch-failed', 'fatal: offline']);
    assert.equal(make[3], 'function');
    const unnamed = run({ nameOk: false, made: { ok: true, worktree: 'W' } });
    await unnamed.fn(ROOT, { lane_id: 'l1' });
    assert.equal(unnamed.calls.find((c) => c[0] === 'make')[2].name, null, 'a name the check refuses makes an unnamed agent');
    const failedMake = run({ made: (refuse) => refuse('worktree-creation-failed', 'git said no') });
    assert.deepEqual(j(await failedMake.fn(ROOT, { lane_id: 'l1' })), { ok: false, reason: 'worktree-creation-failed' });
    const empty = run({ made: null });
    assert.deepEqual(j(await empty.fn(ROOT, { lane_id: 'l1' })), { ok: false, reason: 'worktree-creation-failed' });
  });

  console.log(`lane-pty-start: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
