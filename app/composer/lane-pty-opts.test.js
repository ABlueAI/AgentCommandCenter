'use strict';

// S80 part 2, step 3b (second piece): lanePtyOpts (lane-pty-opts.js), the translation from a claimed
// Composer launch request to the fields pty-start accepts. The launcher's own sets are read from
// app/main.js, so a change there that this translation no longer fits fails here.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lanePtyOpts, MODEL_TO_PTY, REASON, DEFAULT_ROLE } = require('./lane-pty-opts');
const { createLaneLauncher } = require('./lane-launch');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
function setFromMain(name) {
  const m = new RegExp('const ' + name + ' = new Set\\(\\[([^\\]]*)\\]\\);').exec(MAIN);
  assert.ok(m, `main.js still declares ${name} as a literal Set`);
  return new Set(m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean));
}
const VALID_ROLES = setFromMain('VALID_ROLES');
const FENCED_ROLES = setFromMain('FENCED_ROLES');
const VALID_MODELS = setFromMain('VALID_MODELS');
const VALID_EFFORTS = setFromMain('VALID_EFFORTS');
const PTY_LAUNCH_FIELDS = setFromMain('PTY_LAUNCH_FIELDS');

const ROOT = process.platform === 'win32' ? 'C:\\Projects\\AgentCommandCenter' : '/projects/AgentCommandCenter';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
function fields(extra) {
  return { provider: 'claude', repo: 'AgentCommandCenter', model: 'opus-5.6', effort: 'high', tier: 1, role: 'builder', task_id: 't1', lane_id: 'l1', session_id: SESSION, resume: false, ...(extra || {}) };
}
function deps(extra) {
  return { repoDir: (name) => (name === 'AgentCommandCenter' ? ROOT : null), validRoles: VALID_ROLES, fencedRoles: FENCED_ROLES, ...(extra || {}) };
}

test('opus-5.6 and sonnet-5.6 become the launcher names pty-start accepts', () => {
  assert.deepEqual(lanePtyOpts(fields(), deps()), {
    ok: true, opts: { agent: 'claude', role: 'builder', model: 'opus', effort: 'high', cwd: ROOT }, sessionId: SESSION, resume: false, tier: 1,
  });
  assert.equal(lanePtyOpts(fields({ model: 'sonnet-5.6', effort: 'medium' }), deps()).opts.model, 'sonnet');
});

test('the launch map and the model rule name the same models (dispatch-policy.js modelRule)', () => {
  const { modelRule } = require('./dispatch-policy');
  for (const m of Object.keys(MODEL_TO_PTY)) {
    assert.equal(modelRule({ lane_id: 'l1', provider: 'claude', model: m, effort: 'high', tier: 1, files: [] }), null, `${m} passes the model rule`);
  }
  for (const m of ['opus-5.5', 'sonnet-5.5', 'haiku-4.5', 'fable-5.2']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(MODEL_TO_PTY, m), `${m}, which the rule refuses, is not in the launch map`);
  }
});

test('every translated model and effort is in main.js VALID_MODELS and VALID_EFFORTS (no invalid-launch-model)', () => {
  for (const m of Object.values(MODEL_TO_PTY)) assert.ok(VALID_MODELS.has(m), `${m} is a launcher model`);
  for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.ok(VALID_EFFORTS.has(e), `${e} is a launcher effort`);
    assert.equal(lanePtyOpts(fields({ effort: e }), deps()).ok, true);
  }
});

test('the opts hold only fields pty-start already accepts from a pane', () => {
  const r = lanePtyOpts(fields(), deps());
  for (const k of Object.keys(r.opts)) assert.ok(PTY_LAUNCH_FIELDS.has(k), `${k} is a pty-start field`);
  assert.equal('session_id' in r.opts || 'sessionId' in r.opts || 'resumeSessionId' in r.opts, false);
});

test('a model outside Opus 5.6 and Sonnet 5.6 is refused, never mapped (no Haiku, no Fable, no bare alias)', () => {
  for (const m of ['haiku-4.5', 'fable-5.2', 'opus', 'sonnet', 'opus-5.5', 'sonnet-5.5', 'claude-opus-5-6', '', undefined, 'constructor', 'toString', '__proto__']) {
    assert.deepEqual(lanePtyOpts(fields({ model: m }), deps()), { ok: false, reason: REASON.MODEL }, String(m));
  }
});

test('an effort outside the launcher set is refused', () => {
  for (const e of ['extreme', 'HIGH', '', null]) assert.deepEqual(lanePtyOpts(fields({ effort: e }), deps()), { ok: false, reason: REASON.EFFORT });
});

test('a provider other than claude is refused', () => {
  for (const p of ['codex', 'gemini', undefined]) assert.deepEqual(lanePtyOpts(fields({ provider: p }), deps()), { ok: false, reason: REASON.PROVIDER });
});

test('no role means the builder role; an unknown role is refused', () => {
  assert.equal(DEFAULT_ROLE, 'builder');
  assert.ok(VALID_ROLES.has(DEFAULT_ROLE) && !FENCED_ROLES.has(DEFAULT_ROLE));
  assert.equal(lanePtyOpts(fields({ role: null }), deps()).opts.role, 'builder');
  assert.equal(lanePtyOpts(fields({ role: 'reviewer' }), deps()).opts.role, 'reviewer');
  for (const r of ['admin', 'video-scout', 'Builder', 7]) assert.deepEqual(lanePtyOpts(fields({ role: r }), deps()), { ok: false, reason: REASON.ROLE }, String(r));
});

test('every fenced role is refused by name (a lane has no prepared sandbox)', () => {
  assert.ok(FENCED_ROLES.size > 0);
  for (const r of FENCED_ROLES) assert.deepEqual(lanePtyOpts(fields({ role: r }), deps()), { ok: false, reason: REASON.FENCED }, r);
});

test('the folder comes from main\'s repository lookup, never from the request', () => {
  assert.deepEqual(lanePtyOpts(fields({ repo: 'Other' }), deps()), { ok: false, reason: REASON.REPO });
  assert.deepEqual(lanePtyOpts(fields({ repo: '../x' }), deps()), { ok: false, reason: REASON.REPO });
  assert.deepEqual(lanePtyOpts(fields(), deps({ repoDir: () => { throw new Error('settings unreadable'); } })), { ok: false, reason: REASON.REPO_LOOKUP });
  for (const bad of ['relative/dir', 7, `${ROOT}\n`, '']) {
    assert.deepEqual(lanePtyOpts(fields(), deps({ repoDir: () => bad })), { ok: false, reason: REASON.REPO_LOOKUP }, JSON.stringify(bad));
  }
});

test('the session id is kept beside the opts; a resume needs one; a malformed one is refused', () => {
  const fresh = lanePtyOpts(fields({ session_id: null }), deps());
  assert.equal(fresh.ok, true);
  assert.equal(fresh.sessionId, null);
  const res = lanePtyOpts(fields({ resume: true }), deps());
  assert.equal(res.resume, true);
  assert.equal(res.sessionId, SESSION);
  assert.deepEqual(lanePtyOpts(fields({ resume: true, session_id: null }), deps()), { ok: false, reason: REASON.SESSION });
  assert.deepEqual(lanePtyOpts(fields({ session_id: SESSION.toUpperCase() }), deps()), { ok: false, reason: REASON.SESSION });
});

test('a refusal reason is a fixed constant, never a request value or a path', () => {
  const values = new Set(Object.values(REASON));
  for (const f of [fields({ model: 'x' }), fields({ repo: 'Other' }), fields({ role: 'admin' }), null, []]) {
    const r = lanePtyOpts(f, deps());
    assert.equal(r.ok, false);
    assert.ok(values.has(r.reason));
  }
});

// Security review run 1 on #839: the tier goes with the opts, and no lane starts in the shared checkout.
test('the lane\'s tier is kept beside the opts; a missing or unknown tier is refused', () => {
  for (const tier of [1, 2, 3]) assert.equal(lanePtyOpts(fields({ tier }), deps()).tier, tier);
  for (const tier of [undefined, null, 0, 4, '1', 1.5]) {
    assert.deepEqual(lanePtyOpts(fields({ tier }), deps()), { ok: false, reason: REASON.TIER }, String(tier));
  }
  assert.ok(!('tier' in lanePtyOpts(fields(), deps()).opts), 'the tier is not a pty-start field');
});

test('worktrees: false refuses every lane by name, after the fields are checked', () => {
  assert.deepEqual(lanePtyOpts(fields(), { ...deps(), worktrees: false }), { ok: false, reason: REASON.WORKTREE });
  assert.deepEqual(lanePtyOpts(fields({ model: 'x' }), { ...deps(), worktrees: false }), { ok: false, reason: REASON.MODEL });
  assert.equal(lanePtyOpts(fields(), { ...deps(), worktrees: true }).ok, true);
});

test('main.js refuses every lane until per-lane worktrees are wired', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
  const at = main.indexOf('const lanePtyStart = createLanePtyStart({');
  assert.match(main.slice(at, main.indexOf('});', at)), /\n  worktrees: false,\n/);
});

test('missing dependencies are a programming error, refused loudly', () => {
  assert.throws(() => lanePtyOpts(fields(), {}), TypeError);
  assert.throws(() => lanePtyOpts(fields(), { repoDir: () => ROOT }), TypeError);
});

test('a request lane-launch.js accepts and claims translates as it was asked', () => {
  let n = 0;
  const lanes = createLaneLauncher({ requestPane: () => true, randomId: () => (++n).toString(16).padStart(32, '0'), setTimer: () => null, clearTimer: () => {} });
  lanes.launch(fields({ model: 'sonnet-5.6', role: null }));
  const claimed = lanes.claim('1'.padStart(32, '0'));
  const r = lanePtyOpts(claimed, deps());
  assert.equal(r.ok, true);
  assert.deepEqual(r.opts, { agent: 'claude', role: 'builder', model: 'sonnet', effort: 'high', cwd: ROOT });
});

process.stdout.write(`\nlane-pty-opts.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
