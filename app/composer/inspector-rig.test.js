'use strict';

// S77: keeps inspector-rig.js (the rig for the row's by-hand MCP Inspector session) working. It
// drives the rig the way the Inspector does: an MCP client that starts dispatch-shim.js over stdio,
// with the rig's pipe name and token. The checks themselves are dispatch-server.test.js's; this
// test only proves the rig serves the real core through the real pipe and cleans up after itself.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { createRig, standInDetector } = require('./inspector-rig');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
}

const SHIM = path.join(__dirname, 'dispatch-shim.js');
const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (lanes, o) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes, ...o });

function connect(rig, token) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SHIM],
    env: { PATH: process.env.PATH || '', MAKO_DISPATCH_PIPE: rig.pipeName, MAKO_DISPATCH_TOKEN: token }, stderr: 'pipe' });
  const client = new Client({ name: 'inspector-rig-test', version: '1' });
  return { client, transport };
}
function answer(res) {
  if (res.structuredContent) return { ok: res.structuredContent };
  const text = res.content && res.content[0] && res.content[0].text;
  try { return JSON.parse(text); } catch { return { raw: text, isError: res.isError }; }
}

async function main() {
  process.stdout.write('The rig\'s source\n');
  const src = fs.readFileSync(path.join(__dirname, 'inspector-rig.js'), 'utf8');
  assert(!/child_process|\.kill\(|process\.kill|taskkill/.test(src), 'the rig starts and kills no process');
  assert(!/\.listen\(\s*\d|listen\(\s*\{\s*port|createServer\([^)]*\)\.listen/.test(src), 'the rig listens on no port');
  assert(!/unguardedAdaptersForTests/.test(src) && /guardAdapter\(\s*createClaudeAdapter\(/.test(src), 'the rig\'s adapter goes through LLM Guard');
  // The rig carries a detector that calls every text clean, so no app file may load it.
  const APP = path.join(__dirname, '..');
  const SKIP = new Set(['node_modules', '.git', '.worktrees', 'dist', 'source-material']);
  const loaders = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(f); continue; }
      if (!e.isFile() || !e.name.endsWith('.js') || e.name.endsWith('.test.js') || e.name === 'inspector-rig.js') continue;
      if (/inspector-rig|standInDetector/.test(fs.readFileSync(f, 'utf8'))) loaders.push(path.relative(APP, f));
    }
  })(APP);
  assert(loaders.length === 0, `no app file loads the rig (${loaders.join(', ') || 'none'})`);
  const det = standInDetector();
  const verdicts = await det.classify(['a', 'b']);
  assert(verdicts.length === 2 && verdicts.every((v) => v.allowed === true), 'the stand-in detector answers one verdict per text');

  const logs = [];
  const rig = await createRig({ log: (l) => logs.push(l) });
  liveRig = rig;
  assert(fs.existsSync(rig.dir), 'the rig made its temporary folder');
  assert(/^[0-9a-f]{64}$/.test(rig.token), 'the rig mints a 64-hex token for one caller');
  const { client, transport } = connect(rig, rig.token);
  try {
    process.stdout.write('Through the shim, as the Inspector reaches it\n');
    await withTimeout(client.connect(transport), 10000, 'connect');
    const tools = await withTimeout(client.listTools(), 10000, 'tools/list');
    const names = tools.tools.map((t) => t.name).sort();
    assert(names.join(' ') === 'interrupt pause_all propose_plan read_note read_receipt read_status send_brief start_pane wait', `the nine tools are listed (${names.join(', ')})`);
    const call = (name, args) => withTimeout(client.callTool({ name, arguments: args }), 10000, name).then(answer);
    const p = await call('propose_plan', PLAN([LANE(), LANE({ lane_id: 'l2', files: ['app/b.js'], tier: 2 })]));
    assert(p.ok && /^plan-/.test(p.ok.plan_id), 'a plan is proposed');
    const h = await call('propose_plan', PLAN([LANE({ model: 'haiku-5.5' })], { task_id: 'task-b' }));
    assert(h.refusal && h.refusal.code === 'model_not_allowed', 'Haiku is refused by the model rule');
    const forged = await call('propose_plan', { ...PLAN([LANE()], { task_id: 'task-c' }), caller_id: 'composer-other' });
    assert(!forged.ok && /caller_id/.test(String(forged.raw)), 'a forged caller_id argument is refused by the schema');
    const t2 = await call('start_pane', { plan_id: p.ok.plan_id, lane_id: 'l2' });
    assert(t2.refusal && t2.refusal.code === 'tier_needs_start', 'Tier 2 waits for Blue\'s start');
    const s = await call('start_pane', { plan_id: p.ok.plan_id, lane_id: 'l1' });
    assert(s.ok && s.ok.state === 'starting' && logs.some((l) => /stand-in launch/.test(l)), 'a Tier 1 lane starts a stand-in pane (no process)');
    const st = await call('read_status', { pane_id: s.ok.pane_id });
    assert(st.ok && st.ok.pane_id === s.ok.pane_id && st.ok.tier === 1, 'read_status answers for its own pane');
    const other = await call('read_status', { pane_id: 'rig-pane-99' });
    assert(other.refusal && other.refusal.code === 'unknown_pane', 'a pane that isn\'t this caller\'s is unknown_pane');
    const b = await call('send_brief', { pane_id: s.ok.pane_id, brief: 'x'.repeat(220), done_checks: ['the tests pass'] });
    assert(b.ok && b.ok.delivery === 'delivered' && logs.some((l) => /stand-in write to .*\\u001b\[200~/.test(l)), 'send_brief is delivered as a bracketed paste through the real send path');
    const i = await call('interrupt', { pane_id: s.ok.pane_id });
    assert(i.ok && i.ok.sent === 'esc', 'interrupt sends Esc');
    const pa = await call('pause_all', {});
    assert(pa.ok && pa.ok.paused === true, 'pause all turns on');
    const p2 = await call('propose_plan', PLAN([LANE({ lane_id: 'l9', files: ['app/z.js'] })], { task_id: 'task-d' }));
    const paused = await call('start_pane', { plan_id: p2.ok.plan_id, lane_id: 'l9' });
    assert(paused.refusal && paused.refusal.code === 'paused', 'nothing new starts while paused');
  } finally {
    await client.close().catch(() => { /* the session is over either way; cleanup is best effort */ });
  }

  process.stdout.write('A new connection with the same token\n');
  const again = connect(rig, rig.token);
  try {
    await withTimeout(again.client.connect(again.transport), 10000, 'reconnect');
    const r2 = await withTimeout(again.client.callTool({ name: 'read_status', arguments: { pane_id: 'rig-pane-1' } }), 10000, 'read_status again').then(answer);
    assert(r2.ok && r2.ok.pane_id === 'rig-pane-1', 'a new connection is the same caller and still sees its pane');
  } finally {
    await again.client.close().catch(() => { /* best effort, as above */ });
  }

  process.stdout.write('A wrong token\n');
  const wrong = connect(rig, crypto.randomBytes(32).toString('hex'));
  let refusedErr = null;
  try {
    await withTimeout(wrong.client.connect(wrong.transport), 10000, 'connect with a wrong token');
    await withTimeout(wrong.client.listTools(), 10000, 'tools/list with a wrong token');
  } catch (e) { refusedErr = e; }
  await wrong.client.close().catch(() => { /* the shim has already exited 1 (wrong token): nothing to close */ });
  assert(refusedErr !== null, 'a wrong token gets no session');
  assert(logs.some((l) => /connection refused: unknown token/.test(l)), 'the refusal is logged');

  liveRig = null;
  await rig.stop();
  assert(!fs.existsSync(rig.dir), 'stop removes the rig\'s temporary folder');
}
let liveRig = null; // stopped in the finally below when a check throws midway, so no folder is left


async function failedStart() {
  process.stdout.write('A rig that can\'t start\n');
  const os = require('os');
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('mako-inspector-')));
  let threw = null;
  // A caller id the token registry refuses makes the build fail after the folder exists.
  try { await createRig({ callerId: 'not a valid id!' }); } catch (e) { threw = e; }
  const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('mako-inspector-') && !before.has(n));
  assert(threw !== null, 'a rig that can\'t start throws');
  assert(after.length === 0, 'and leaves no temporary folder behind');
}

main()
  .then(failedStart)
  .catch((e) => { process.stderr.write(`  x FAIL: ${e && e.stack ? e.stack : e}\n`); failed++; })
  .finally(async () => {
    if (liveRig) await liveRig.stop().catch((e) => process.stderr.write(`  x the rig did not stop: ${e && e.message}\n`));
    process.stdout.write(`\ninspector-rig: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  });
