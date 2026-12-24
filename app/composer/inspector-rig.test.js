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
  const det = standInDetector();
  const verdicts = await det.classify(['a', 'b']);
  assert(verdicts.length === 2 && verdicts.every((v) => v.allowed === true), 'the stand-in detector answers one verdict per text');

  const logs = [];
  const rig = await createRig({ log: (l) => logs.push(l) });
  assert(fs.existsSync(rig.dir), 'the rig made its temporary folder');
  assert(/^[0-9a-f]{64}$/.test(rig.token), 'the rig mints a 64-hex token for one caller');
  const { client, transport } = connect(rig, rig.token);
  try {
    process.stdout.write('Through the shim, as the Inspector reaches it\n');
    await withTimeout(client.connect(transport), 10000, 'connect');
    const tools = await withTimeout(client.listTools(), 10000, 'tools/list');
    const names = tools.tools.map((t) => t.name).sort();
    assert(names.join(' ') === 'interrupt pause_all propose_plan read_receipt read_status send_brief start_pane wait', `the eight tools are listed (${names.join(', ')})`);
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
    const i = await call('interrupt', { pane_id: s.ok.pane_id });
    assert(i.ok && i.ok.sent === 'esc', 'interrupt sends Esc');
    const pa = await call('pause_all', {});
    assert(pa.ok && pa.ok.paused === true, 'pause all turns on');
    const p2 = await call('propose_plan', PLAN([LANE({ lane_id: 'l9', files: ['app/z.js'] })], { task_id: 'task-d' }));
    const paused = await call('start_pane', { plan_id: p2.ok.plan_id, lane_id: 'l9' });
    assert(paused.refusal && paused.refusal.code === 'paused', 'nothing new starts while paused');
  } finally {
    await client.close().catch(() => {});
  }

  process.stdout.write('A wrong token\n');
  const wrong = connect(rig, crypto.randomBytes(32).toString('hex'));
  let refusedErr = null;
  try { await withTimeout(wrong.client.connect(wrong.transport), 10000, 'connect with a wrong token'); await wrong.client.listTools(); } catch (e) { refusedErr = e; }
  await wrong.client.close().catch(() => {});
  assert(refusedErr !== null, 'a wrong token gets no session');
  assert(logs.some((l) => /connection refused: unknown token/.test(l)), 'the refusal is logged');

  await rig.stop();
  assert(!fs.existsSync(rig.dir), 'stop removes the rig\'s temporary folder');
}

main()
  .catch((e) => { process.stderr.write(`  x FAIL: ${e && e.stack ? e.stack : e}\n`); failed++; })
  .finally(() => {
    process.stdout.write(`\ninspector-rig: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  });
