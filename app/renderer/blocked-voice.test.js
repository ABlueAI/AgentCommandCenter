'use strict';
// Run: node app/renderer/blocked-voice.test.js
// S81 (V2, V7): one short spoken line when an agent is blocked on Blue. Timers and the voice are
// stand-ins; brain-app-harness.js runs the same module in the real page.

require('./blocked-voice');
const V = globalThis.ccBlockedVoice;

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const tick = () => new Promise((r) => setImmediate(r));

function rig(over) {
  const r = { tasks: {}, said: [], wanted: [], logs: [], timers: [], stops: 0, on: true, quiet: false, dictating: false, busy: false, voice: true, looking: null, end: null };
  r.v = V.createBlockedVoice(Object.assign({
    read: (id) => r.tasks[id] || null,
    hasVoice: async () => r.voice,
    speak: (text, wanted) => { r.said.push(text); r.wanted.push(wanted); return r.hold ? new Promise((res) => { r.end = res; }) : Promise.resolve(); },
    stop: () => { r.stops += 1; if (r.end) r.end(); },
    isOn: () => r.on, shellState: () => ({ quietSince: r.quiet ? '2026-12-28T17:00:00.000Z' : null }), isDictating: () => r.dictating, isBusy: () => r.busy,
    isLookingAt: (id) => r.looking === id,
    log: (l) => r.logs.push(l),
    setTimer: (fn, ms) => r.timers.push({ fn, ms }),
  }, over));
  r.fire = async () => { const t = r.timers.splice(0); for (const x of t) x.fn(); await tick(); return t.map((x) => x.ms); };
  r.needs = (id, title, kind) => { r.tasks[id] = { state: 'needs', title, prompt: kind ? { kind } : null }; r.v.observe(id, 'attention', ''); };
  return r;
}

async function main() {
  process.stdout.write('\nthe words\n');
  const t = (title, kind) => ({ title, prompt: kind ? { kind } : null });
  eq(V.lineFor([t('Fix login', 'question')]), 'Fix login has a question for you.', 'a question');
  eq(V.lineFor([t('Fix login', 'permission')]), 'Fix login asks for your permission.', 'a permission request');
  eq(V.lineFor([t('Fix login')]), 'Fix login needs you.', 'a prompt Mako can\'t read');
  eq(V.lineFor([t('A'), t('B', 'question')]), '2 agents need you.', 'several agents are one line');
  eq(V.lineFor([{ title: 'Fix login', stalled: true, prompt: null }]), 'Fix login has stalled.', 'a stall');
  eq(V.lineFor([]), '', 'nobody: nothing');
  eq(V.lineFor([t('🔨│ \u0000')]), 'An agent needs you.', 'a name with nothing to say');
  assert(V.spokenName('word '.repeat(40)).length <= 60, 'a long name is cut');

  process.stdout.write('\nonce for each wait\n');
  {
    const r = rig();
    r.needs('p1', 'Fix login', 'question');
    r.v.observe('p1', 'attention', '');
    eq(r.said, [], 'nothing before the pane\'s screen has settled');
    eq(await r.fire(), [V.SETTLE_MS], 'one timer');
    eq(r.said, ['Fix login has a question for you.'], 'then one line');
    r.v.observe('p1', 'unknown', 'stale'); r.v.observe('p1', 'attention', '');
    await r.fire();
    eq(r.said.length, 1, 'a status that aged out and came back is the same wait');
    r.v.observe('p1', 'working', ''); r.v.observe('p1', 'attention', '');
    await r.fire();
    eq(r.said.length, 2, 'a new wait after work is said again');
  }
  {
    const r = rig();
    r.needs('p1', 'A'); r.needs('p2', 'B');
    await r.fire();
    eq(r.said, ['2 agents need you.'], 'two that stop together are one line');
  }

  process.stdout.write('\nwhen Mako stays silent\n');
  {
    const r = rig();
    r.tasks.p1 = { state: 'ended', title: 'A', prompt: null }; r.v.observe('p1', 'attention', '');
    await r.fire();
    eq(r.said, [], 'Claude\'s idle reminder on a finished pane');
    r.needs('p2', 'B'); r.v.observe('p2', 'working', '');
    await r.fire();
    eq(r.said, [], 'answered before the line');
    r.needs('p3', 'C'); r.tasks.p3 = null;
    await r.fire();
    eq(r.said, [], 'a pane that closed');
    r.looking = 'p4'; r.needs('p4', 'D');
    await r.fire();
    eq(r.said, [], 'the pane Blue has the cursor in');
  }
  for (const [key, value, what] of [['quiet', true, 'quiet hours'], ['on', false, 'the switch off']]) {
    const r = rig();
    r[key] = value; r.needs('p1', 'A');
    await r.fire();
    r[key] = !value;
    eq([r.said.length, r.timers.length], [0, 0], `${what}: nothing, and nothing later for that wait`);
  }
  {
    const r = rig(); r.voice = false;
    r.needs('p1', 'A'); await r.fire(); r.needs('p2', 'B'); await r.fire();
    eq([r.said.length, r.logs.length], [0, 1], 'no voice on this PC: nothing is downloaded or said, and Logs say so once');
    assert(/isn't on this PC yet/.test(r.logs[0]), 'the log line says why');
  }

  process.stdout.write('\na stalled agent is told once\n');
  {
    const r = rig();
    const stall = (id, title) => { r.tasks[id] = { state: 'needs', stalled: true, title, prompt: null }; };
    r.v.observe('p1', 'working', ''); stall('p1', 'Fix login'); r.looking = 'p1';
    r.v.stalled(['p1']);
    eq(await r.fire(), [V.SETTLE_MS], 'one timer');
    eq(r.said, ['Fix login has stalled.'], 'one line, also with the cursor in that pane');
    r.v.stalled(['p1']); r.v.observe('p1', 'failed', ''); r.v.observe('p1', 'working', ''); r.v.stalled([]); r.v.stalled(['p1']);
    await r.fire();
    eq([r.said.length, r.timers.length], [1, 0], 'not again on the next checks, a retry, or a short sign of life');
    r.v.observe('p1', 'turn ended', ''); r.v.observe('p1', 'working', ''); r.v.stalled(['p1']);
    await r.fire();
    eq(r.said.length, 2, 'a stall in a later turn is said');
  }
  {
    const r = rig(); r.dictating = true;
    r.tasks.p1 = { state: 'needs', stalled: true, title: 'A', prompt: null }; r.v.stalled(['p1']); r.needs('p2', 'B');
    await r.fire(); r.v.observe('p1', 'failed', ''); r.v.observe('p1', 'working', ''); r.dictating = false; await r.fire();
    eq(r.said, ['2 agents need you.'], 'a stall that waited for the microphone survives a retry, and joins a question in one line');
  }
  {
    const r = rig(); r.v.stalled(['p1']); r.tasks.p1 = { state: 'working', stalled: false, title: 'A', prompt: null };
    await r.fire();
    eq(r.said, [], 'moving again before the line: nothing');
  }
  for (const [key, value] of [['quiet', true], ['on', false]]) {
    const r = rig(); r[key] = value;
    r.tasks.p1 = { state: 'needs', stalled: true, title: 'A', prompt: null }; r.v.stalled(['p1']);
    await r.fire(); r[key] = !value; r.v.stalled(['p1']); await r.fire();
    eq(r.said, [], `${key} = ${value}: a stall is not said, nor later`);
  }

  process.stdout.write('\nwhile the voice or the microphone is in use\n');
  for (const key of ['busy', 'dictating']) {
    const r = rig(); r[key] = true;
    r.needs('p1', 'A');
    await r.fire(); await r.fire();
    eq(r.said, [], `${key}: it waits`);
    r[key] = false;
    eq(await r.fire(), [V.RETRY_MS], `${key}: it asks again every second`);
    eq(r.said, ['A needs you.'], `${key}: then says it`);
  }
  {
    const r = rig(); r.hold = true;
    r.v.hush(); eq(r.stops, 0, 'hush with nothing being said never stops Blue\'s own read aloud');
    r.needs('p1', 'A'); await r.fire();
    eq(r.wanted[0](), true, 'after the voice model loaded: still wanted');
    r.needs('p2', 'B'); await r.fire();
    eq(r.said.length, 1, 'a second line waits for the first');
    r.v.observe('p1', 'working', '');
    eq(r.wanted[0](), false, 'answered while the voice model loaded: no longer wanted');
    r.v.hush(); await tick();
    eq(r.stops, 1, 'Blue starts to dictate: Mako stops talking');
    await r.fire();
    eq(r.said, ['A needs you.', 'B needs you.'], 'then the second line');
  }
  {
    const r = rig({ read: () => { throw new TypeError('secret text'); } });
    r.v.observe('p1', 'attention', ''); await r.fire();
    assert(r.logs.length === 1 && /REFUSED.*TypeError/.test(r.logs[0]) && !/secret/.test(r.logs[0]), 'a failure is in Logs by its kind, without the text');
  }
  process.stdout.write(`\nblocked-voice: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exitCode = 1; });
