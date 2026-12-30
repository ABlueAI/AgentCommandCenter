'use strict';
// Run: node app/renderer/plan-card-starts.test.js
//
// S80: the plan card's Start for a Tier 3 lane (the safe phrase) and for Opus at max effort. On the
// real dispatch core, event log, Claude adapter, safe phrase, its IPC handler and its window
// (safe-phrase-view.js), with stand-in panes and a small fake document. Fixture phrases only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { needsOf, createSpecialStarts, PHRASE_MINUTES } = require('./plan-card-starts');
const { askForLane } = require('./safe-phrase-view');
const { isBlueClick } = require('./brain-conversation');
const sp = require('../composer/safe-phrase');
const policy = require('../composer/dispatch-policy');
const { createSafePhraseIpc } = require('../safe-phrase-ipc');
const { createEventLog } = require('../composer/event-log');
const { createClaudeAdapter } = require('../composer/adapters');
const { createSendPath } = require('../composer/send-path');
const { createDispatchCore } = require('../composer/dispatch-server');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const PHRASE = 'fixture only lantern copper seventeen';
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-card-starts-'));

function fakeDoc() {
  function node(tag) {
    const on = {};
    const n = {
      tag, children: [], attrs: {}, value: '', disabled: false, textContent: '', className: '', parent: null,
      setAttribute(k, v) { n.attrs[k] = String(v); }, getAttribute(k) { return n.attrs[k]; },
      appendChild(c) { c.parent = n; n.children.push(c); return c; },
      addEventListener(t, fn) { (on[t] = on[t] || []).push(fn); },
      fire(t, props) { const ev = { type: t, isTrusted: true, preventDefault() {}, ...props }; for (const fn of on[t] || []) fn(ev); },
      focus() {}, close() {}, showModal() {},
      remove() { if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n); },
    };
    return n;
  }
  const body = node('body');
  const find = (id, from = body) => (from.attrs.id === id ? from : from.children.map((c) => find(id, c)).find(Boolean) || null);
  return { body, createElement: node, find };
}
const until = async (test) => { for (let i = 0; i < 400; i++) { if (test()) return true; await new Promise((r) => setTimeout(r, 5)); } return false; };

// The version the core's model rule allows today, so a change of version (#1037) doesn't fail this file.
const V = ['5.6', '5.5'].find((v) => !policy.modelRule({ provider: 'claude', model: `opus-${v}`, effort: 'high' }, {}));

const LANE = (o) => ({ lane_id: 'l1', does: 'change the sign-in', provider: 'claude', model: `opus-${V}`, effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 3, context: 'the brief', ...o });

let clock = Date.parse('2026-12-30T08:00:00Z');
function rig() {
  const log = createEventLog({ dir: fs.mkdtempSync(path.join(tmpRoot, 'log-')) });
  log.readBack();
  let file = null, marker = null, n = 0, sids = 0, panes = 0;
  const phrase = sp.createSafePhrase({
    store: { read: () => file, write: (t) => { file = t; } }, marker: { get: () => marker, set: (v) => { marker = v; } },
    encryption: { isAvailable: () => true, encrypt: (s) => Buffer.from(s, 'utf8'), decrypt: (b) => Buffer.from(b).toString('utf8') },
    verifyHello: async () => ({ result: 'verified' }), now: () => clock, log: () => {}, scryptParams: { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 },
  });
  const ipc = createSafePhraseIpc({ assessSender: () => ({ ok: true }), getSafePhrase: () => phrase, logRefusal: () => {}, briefWaits: () => false, laneEdits: () => 0 });
  const launches = [], live = new Map();
  const adapter = createClaudeAdapter({
    log, records: [], write: () => ({ ok: true }), status: (id) => live.get(id) || null, lastMessage: () => undefined,
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`, isPaused: () => false,
    launch: async (req) => { launches.push(req); const id = `pane-${++panes}`; live.set(id, { pane_id: id, state: 'starting', since: '2026-12-30T08:00:00Z', model: req.model, effort: req.effort, tier: req.tier }); return { ok: true, pane_id: id }; },
  });
  const core = createDispatchCore({
    unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['Repo'],
    sendPath: createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => false }),
    sleep: async () => {}, now: () => new Date(clock), randomId: () => `id${++n}`, onEvent: () => {}, worktreeOf: () => '/w/Repo',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock)),
    ...sp.dispatchHooks(phrase),
  });
  return { core, phrase, ipc, launches };
}

async function card(lanes, o = {}) {
  const r = o.rig || rig();
  if (o.untrusted) r.core.noteInput('c1', 'web');
  const p = await r.core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'Repo', lanes, why: 'one part' });
  const plan_id = p.ok && p.ok.plan_id;
  const doc = fakeDoc(), said = [], sent = [], redrawn = [], logged = [];
  const starts = createSpecialStarts({
    plan_id, isBlueClick, log: (reason) => logged.push(reason),
    onApproved: o.onApproved || ((id) => redrawn.push(id)),
    refusalOf: o.refusalOf || (() => null),
    askPhrase: o.askPhrase || ((scope, label) => askForLane(doc, { safePhraseApprove: (s, typed) => r.ipc.handleApprove({}, s, typed) }, scope, label)),
    approve: o.approve || (async (lane_id, kind) => { sent.push(`${kind} ${lane_id}`); r.core.approve({ caller_id: 'c1', plan_id, lane_id, kind }); return { ok: true }; }),
  });
  const last = () => said[said.length - 1] || '';
  return { ...r, proposed: p, plan_id, doc, said, sent, redrawn, logged, last,
    button: (lane, approved) => starts.button(doc, lane, approved, (t) => said.push(t)),
    start: (lane_id) => r.core.handle('c1', 'start_pane', { plan_id, lane_id }),
    // As the keyboard gives it: a key press, the browser's insert, then Enter.
    async type(text) {
      const input = doc.find('makoSafePhraseAskInput');
      input.fire('keydown', { key: 'x' }); input.value = text; input.fire('input', { inputType: 'insertText' });
      input.fire('keydown', { key: 'Enter' });
    } };
}
const code = (r) => (r.refusal ? r.refusal.code : 'started');

(async () => {
  process.stdout.write('which lanes need more than "start"\n');
  for (const model of [`opus-${V}`, `sonnet-${V}`]) {
    for (const effort of ['medium', 'high', 'xhigh', 'max']) {
      const asks = policy.modelRule(LANE({ model, effort }), {});
      assert(needsOf({ tier: 2, model, effort }).max === (!!asks && asks.code === 'model_needs_ask'), `${model} at ${effort}: the same answer as the core's model rule`);
    }
  }
  assert([1, 2, 3].map((tier) => needsOf({ tier }).phrase).join() === 'false,false,true', 'only Tier 3 needs the phrase');
  assert(PHRASE_MINUTES * 60000 === sp.APPROVAL_TTL_MS, 'the minutes shown are the ones the safe phrase keeps');

  process.stdout.write('Tier 3, end to end\n');
  {
    const lane = LANE(), other = LANE({ lane_id: 'l2', files: ['app/b.js'] });
    const c = await card([lane, other]);
    await c.phrase.setPhrase(PHRASE, PHRASE);
    const btn = c.button(lane, false);
    assert(btn.textContent === 'Start with your safe phrase', 'the button says it asks for the phrase');
    c.core.approve({ caller_id: 'c1', plan_id: c.plan_id, lane_id: 'l1', kind: 'start' });
    assert(code(await c.start('l1')) === 'tier_needs_phrase', 'a plain "start" alone is refused by the core, which is the gap');
    btn.fire('click', { isTrusted: false });
    assert(!c.doc.find('makoSafePhraseAsk') && /Only your own click/.test(c.last()), 'a click Blue did not make opens nothing');
    btn.fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    assert(btn.disabled && c.sent.length === 0, 'nothing is approved while the window waits');
    c.button(other, false).fire('click');
    assert(/first/.test(c.last()), 'a second lane waits for the first answer');
    await c.type('fixture only wrong words here');
    await until(() => c.phrase.status().triesLeft === 2);
    assert(c.sent.length === 0 && !!c.doc.find('makoSafePhraseAsk'), 'a wrong phrase approves nothing and the window stays');
    await c.type(PHRASE);
    await until(() => c.redrawn.length);
    await until(() => !btn.disabled);
    assert(c.sent.join() === 'start l1' && c.redrawn.join() === 'l1' && /Approved: l1/.test(c.last()) && /10 minutes/.test(c.last()), 'the right phrase sends "start" for this lane only, and the card says so');
    assert(!JSON.stringify([c.said, c.logged]).includes('fixture'), 'the phrase is on no line of the card or the log');
    assert(code(await c.start('l2')) === 'tier_needs_phrase', 'the other Tier 3 lane still waits for its own phrase');
    assert(code(await c.start('l1')) === 'started' && c.launches.length === 1 && c.launches[0].tier === 3, 'the Composer can now start the lane');
  }
  {
    const lane = LANE();
    const c = await card([lane], { untrusted: true });
    await c.phrase.setPhrase(PHRASE, PHRASE);
    await c.phrase.approve({ kind: 'start', plan_id: c.plan_id, lane_id: 'l1' }, PHRASE);
    assert(code(await c.start('l1')) !== 'started', 'after text from outside, the phrase alone is not enough');
    c.button(lane, false).fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    await c.type(PHRASE);
    await until(() => c.redrawn.length);
    assert(code(await c.start('l1')) === 'started', 'the button gives both, so the lane starts');
  }
  {
    const lane = LANE();
    const c = await card([lane]);
    await c.phrase.setPhrase(PHRASE, PHRASE);
    c.button(lane, false).fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    await c.type(PHRASE);
    await until(() => c.redrawn.length);
    clock += sp.APPROVAL_TTL_MS;
    assert(code(await c.start('l1')) === 'tier_needs_phrase', 'after 10 minutes the phrase no longer counts');
    assert(c.button(lane, true).textContent === 'Start again with your safe phrase', 'the approved lane offers the phrase again');
  }

  process.stdout.write('Opus at max effort\n');
  {
    const lane = LANE({ tier: 2, effort: 'max' });
    const c = await card([lane]);
    c.core.approve({ caller_id: 'c1', plan_id: c.plan_id, lane_id: 'l1', kind: 'start' });
    assert(code(await c.start('l1')) === 'model_needs_ask', 'a plain "start" alone is refused by the core, which is the gap');
    const btn = c.button(lane, false);
    assert(btn.textContent === 'Start at max effort', 'the button names the effort');
    btn.fire('click');
    await until(() => c.redrawn.length);
    assert(c.sent.join() === 'max l1,start l1' && !c.doc.find('makoSafePhraseAsk'), 'the effort first, then "start", and no phrase is asked');
    assert(code(await c.start('l1')) === 'started', 'the lane starts');
  }
  {
    const lane = LANE({ effort: 'max', does: 'd'.repeat(300) });
    const c = await card([lane]);
    await c.phrase.setPhrase(PHRASE, PHRASE);
    const btn = c.button(lane, false);
    assert(btn.textContent === 'Start at max effort, with your safe phrase', 'a lane that needs both says both');
    lane.lane_id = 'l9';
    btn.fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    const words = c.doc.find('makoSafePhraseAsk').children.map((x) => x.textContent).join('\n');
    assert(/Start l1 at max effort: d+…\./.test(words), 'the phrase window names the lane as drawn and the effort, and shows that a long text is cut');
    assert(c.sent.length === 0, 'neither yes is sent while the window waits');
    await c.type(PHRASE);
    await until(() => c.redrawn.length);
    assert(c.sent.join() === 'max l1,start l1' && code(await c.start('l1')) === 'started', 'after the phrase: the effort, then "start", and the lane starts');
  }

  process.stdout.write('what stops it is said on the card\n');
  {
    const lane = LANE();
    const c = await card([lane]);
    assert(c.button(LANE({ tier: 2 }), false) === null && c.button(LANE({ tier: 1 }), false) === null, 'an ordinary lane gets no second button');
    const btn = c.button(lane, false);
    btn.fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    c.doc.find('makoSafePhraseAsk').fire('cancel');
    await until(() => !btn.disabled);
    assert(c.sent.length === 0 && c.last() === 'Not started: you closed the phrase window.', 'closing the window approves nothing and says so');
  }
  const PHRASE_COUNTS = 'Your phrase counts for this lane for 10 minutes. So Mako may still start it.';
  const given = async () => ({ ok: true });
  for (const [label, o, words, logs] of [
    ['a lane the card won\'t start now', { refusalOf: () => 'This lane runs after another.' }, 'This lane runs after another.', ''],
    ['a card that can\'t say whether it may start', { refusalOf: () => { throw new Error('bug'); } }, 'Mako could not finish this; see Logs.', 'click-failed l1'],
    ['a phrase check that refuses', { askPhrase: async () => ({ ok: false, code: 'refused', reason: 'untrusted sender' }) }, 'Not started: untrusted sender.', 'phrase-refused (refused) l1'],
    ['a window that throws', { askPhrase: async () => { throw new Error('no window'); } }, 'Not started: the phrase window failed; see Logs.', 'phrase-failed l1'],
    ['a plan that can\'t be checked again', (() => { let n = 0; return { askPhrase: given, refusalOf: () => { if (n++) throw new Error('bug'); return null; } }; })(), `Not started: the plan could not be checked again; see Logs. ${PHRASE_COUNTS}`, 'recheck-failed l1'],
    ['a "start" main refuses', { askPhrase: given, approve: async () => ({ ok: false, code: 'unknown_plan' }) }, `Not started: unknown_plan. ${PHRASE_COUNTS}`, 'start-refused (unknown_plan) l1'],
    ['a "start" that gets no answer', { askPhrase: given, approve: async () => { throw new Error('sender'); } }, `Not started: Mako did not answer; see Logs. ${PHRASE_COUNTS}`, 'start-failed l1'],
    ['a card that can\'t be drawn again', { askPhrase: given, approve: given, onApproved: () => { throw new Error('dom'); } }, 'Approved: l1. It starts when Mako next asks for it. Your phrase counts for this lane for 10 minutes. The card could not be drawn again; see Logs.', 'redraw-failed l1'],
  ]) {
    const c = await card([LANE()], o);
    const btn = c.button(LANE(), false);
    btn.fire('click');
    await until(() => !btn.disabled);
    assert(c.last() === words && c.redrawn.length === 0 && c.logged.join() === logs, `${label}: "${words}"`);
  }
  {
    // The phrase alone can start a clean plan's lane, so the card must not say only "Not started".
    let n = 0;
    const lane = LANE();
    const c = await card([lane], { refusalOf: () => (n++ ? 'The plan changed.' : null) });
    await c.phrase.setPhrase(PHRASE, PHRASE);
    const btn = c.button(lane, false);
    btn.fire('click');
    await until(() => c.doc.find('makoSafePhraseAsk'));
    await c.type(PHRASE);
    await until(() => !btn.disabled);
    assert(c.sent.length === 0 && c.last() === `Not started: The plan changed. ${PHRASE_COUNTS}`, 'a plan that changed while the window was open: no "start" is sent, and the card says the phrase still counts');
    assert(code(await c.start('l1')) === 'started', 'which is true: the core still lets that lane start');
  }
  for (const [refused, kinds, words] of [
    ['max', 'max', 'Not started: no.'],
    ['start', 'max,start', 'Not started: no. Your yes to max effort is kept for this lane. So Mako may still start it.'],
  ]) {
    const seen = [];
    const lane = LANE({ tier: 2, effort: 'max' });
    const c = await card([lane], { approve: async (id, kind) => { seen.push(kind); return kind === refused ? { ok: false, reason: 'no' } : { ok: true }; } });
    const btn = c.button(lane, false);
    btn.fire('click');
    await until(() => !btn.disabled);
    assert(seen.join() === kinds && c.last() === words && c.redrawn.length === 0, `a refused "${refused}" stops there: "${words}"`);
  }
  {
    const seen = [];
    const c = await card([LANE()], { askPhrase: async (scope) => { seen.push(scope.edits); return { ok: true }; }, approve: async (id, kind, edits) => { seen.push(edits); return { ok: true }; } });
    for (const lane of [LANE({ edits: 2 }), LANE()]) { const btn = c.button(lane, false); btn.fire('click'); await until(() => !btn.disabled); }
    assert(JSON.stringify(seen) === '[2,2,null,null]', 'the version of the lane Blue saw goes with the phrase and with "start", and nothing is made up when the card has none');
  }
  let threw = 0;
  for (const bad of [undefined, { plan_id: 'p' }]) { try { createSpecialStarts(bad); } catch { threw++; } }
  assert(threw === 2, 'a missing connection is refused at once, never a dead button');

  process.stdout.write(`\nplan-card-starts: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { process.stderr.write(`  x FAIL: threw: ${e && e.stack}\n`); process.exitCode = 1; })
  .finally(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }); });
