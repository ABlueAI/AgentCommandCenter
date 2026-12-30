'use strict';
// Run: node app/renderer/plan-edit-form.test.js
//
// The form behind the plan card's Edit button (docs/COMPOSER-V1.md V3): what it sends, on whose click,
// and what it says after. The last part saves through the real dispatch core. Model-free.

const fs = require('fs');
const path = require('path');
const { changesFrom, savedWords, renderEditForm, EFFORTS, CODEX_EFFORTS } = require('./plan-edit-form');
const { applyEdit, modelsFor } = require('../composer/plan-edit');
const { CODEX_LANE_EFFORTS } = require('../composer/dispatch-policy');
const { createDispatchCore } = require('../composer/dispatch-server');
const { effectiveMode } = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const J = JSON.stringify;
const [OPUS, SONNET] = modelsFor('claude');
const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: OPUS, effort: 'high', model_reason: 'a hard build',
  files: ['app/a.js', 'app/b.js'], check: 'tests pass', tier: 2, context: 'the plan', ...o });
const values = (l, o) => ({ does: l.does, files: l.files.join('\n'), check: l.check, context: l.context, model: l.model, effort: l.effort, tier: String(l.tier), ...o });

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.on = {}; this.value = ''; this.disabled = false; this.textContent = ''; }
  set innerHTML(_v) { throw new Error('innerHTML is never used'); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(t, fn) { this.on[t] = fn; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}
const doc = { createElement: (t) => new El(t) };
const CLICK = { isTrusted: true, type: 'click' };
function open(lane, answer) {
  const r = { saves: [], closed: [] };
  r.box = renderEditForm(doc, lane, modelsFor(lane.provider), {
    save: async (c) => { r.saves.push(c); return typeof answer === 'function' ? answer(c) : answer; },
    close: (a) => r.closed.push(a),
  });
  const all = r.box.all();
  r.all = all;
  r.box_ = (key) => all.find((n) => (n.attrs.id || '').endsWith(`-${key}`));
  r.save = all.find((n) => n.attrs['data-action'] === 'edit-save');
  r.cancel = all.find((n) => n.attrs['data-action'] === 'edit-cancel');
  r.status = all.find((n) => 'data-plan-edit-status' in n.attrs);
  return r;
}

async function main() {
  process.stdout.write('What it sends\n');
  {
    const l = LANE({ context: 'first\r\nsecond' });
    assert(changesFrom(l, values(l)).ok === false, 'nothing changed: nothing is sent');
    assert(changesFrom(l, values(l, { context: 'first\nsecond' })).ok === false, 'a line end the box itself rewrote is no change');
    assert(changesFrom(l, values(l, { files: ' app/a.js \r\n\n app/b.js\n' })).ok === false, 'nor are blank lines and spaces around the files');
    for (const [k, v, want] of [['does', 'other', 'other'], ['check', 'by eye', 'by eye'], ['context', 'more', 'more'], ['files', 'app/a.js', ['app/a.js']], ['files', '', []], ['model', SONNET, SONNET], ['effort', 'low', 'low'], ['tier', '3', 3]]) {
      assert(J(changesFrom(l, values(l, { [k]: v })).changes) === J({ [k]: want }), `only ${k} is sent when only ${k} changed (${J(want)})`);
    }
    assert(changesFrom(l, values(l, { does: '' })).changes.does === '', 'an emptied text goes to Mako, which refuses it with its reason');
    const src = fs.readFileSync(path.join(__dirname, '..', 'composer', 'contracts.js'), 'utf8');
    const m = /const EFFORTS = \[([\s\S]*?)\];/.exec(src);
    assert(m && J([...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1])) === J(EFFORTS), 'the effort levels match contracts.js');
  }

  process.stdout.write('What it shows\n');
  {
    const r = open(LANE({ does: '<b>x</b>' }));
    assert(r.box_('does').value === '<b>x</b>' && r.box_('files').value === 'app/a.js\napp/b.js' && r.box_('tier').value === '2', 'the boxes hold the worker as it is, as plain text');
    assert(['does', 'files', 'check', 'context', 'model', 'effort', 'tier'].every((k) => r.all.some((n) => n.tag === 'label' && n.attrs.for === r.box_(k).attrs.id)), 'every box has its own label');
    assert(J(r.box_('model').children.map((o) => o.attrs.value)) === J([OPUS, SONNET]), 'it offers the models Mako allows, each once');
    assert(open(LANE()).box_('does').attrs.id !== r.box_('does').attrs.id, 'two forms never share an id');
    assert(J(open(LANE({ tier: 3 })).box_('tier').children.map((o) => o.attrs.value)) === '["3"]', 'a Tier 3 worker is offered no lower tier');
    const cx = open(LANE({ provider: 'codex', model: 'gpt-5.5', files: [] }));
    assert(J(CODEX_EFFORTS) === J(CODEX_LANE_EFFORTS) && J(cx.box_('effort').children.map((o) => o.attrs.value)) === J(CODEX_EFFORTS), 'and only the effort levels a review may have');
    assert(!cx.box_('files') && J(cx.box_('model').children.map((o) => o.attrs.value)) === '["gpt-5.5"]', 'a Codex review has no files box and keeps its model');
    cx.box_('does').value = 'review the other part';
    await cx.save.on.click(CLICK);
    assert(J(cx.saves) === J([{ does: 'review the other part' }]), 'and its text can be changed');
    const words = r.all.map((n) => n.textContent).join(' ');
    assert(/cancels a Start/.test(words) && /lost if Mako restarts, or if the Composer makes a new plan/.test(words), 'it says what saving cancels and when the change is lost');
  }

  process.stdout.write('Blue\'s click, and the answers\n');
  {
    const r = open(LANE(), { ok: true, lane: LANE(), approvals_dropped: [], lane_check: { ok: true } });
    r.box_('does').value = 'other';
    await r.save.on.click({ isTrusted: false, type: 'click' }); await r.save.on.click({ isTrusted: true, type: 'keydown' }); await r.save.on.click();
    assert(r.saves.length === 0 && /Only your own click/.test(r.status.textContent), 'a click made by code saves nothing and says so');
    await r.save.on.click(CLICK);
    assert(r.saves.length === 1 && r.closed.length === 1 && r.closed[0].ok === true, 'his own click saves and closes with Mako\'s answer');
    const c = open(LANE()); c.box_('does').value = 'other'; c.cancel.on.click(CLICK);
    assert(c.saves.length === 0 && J(c.closed) === '[null]', 'Cancel sends nothing');
    const none = open(LANE()); await none.save.on.click(CLICK);
    assert(none.saves.length === 0 && none.closed.length === 0 && /Nothing is changed/.test(none.status.textContent), 'Save with nothing changed says so');
    let go; const slow = open(LANE(), () => new Promise((res) => { go = res; }));
    slow.box_('does').value = 'other';
    const first = slow.save.on.click(CLICK); await slow.save.on.click(CLICK); slow.cancel.on.click(CLICK);
    assert(slow.saves.length === 1 && slow.closed.length === 0 && slow.status.textContent === 'Saving…', 'a second click, or Cancel, while saving does nothing');
    go({ ok: false, code: 'x', reason: 'because' }); await first;
    assert(slow.status.textContent === 'Not saved: because.' && slow.closed.length === 0 && slow.box_('does').value === 'other' && !slow.save.disabled && !slow.cancel.disabled, 'a refusal shows its reason and keeps what he typed');
    for (const bad of [undefined, {}, () => { throw new Error('gone'); }]) {
      const b = open(LANE(), bad); b.box_('does').value = 'other'; await b.save.on.click(CLICK);
      assert(/not known whether the change was saved/.test(b.status.textContent) && b.closed.length === 0 && !b.save.disabled, 'no clear answer is never called saved or unsaved');
    }
  }
  {
    const say = (tier, dropped, ok) => savedWords({ ok: true, lane: { tier }, approvals_dropped: dropped, lane_check: { ok } });
    assert(/no longer counts\. Click Start/.test(say(2, ['start'], true)) && /no longer counts\. Click Start/.test(say(1, ['start'], true)), 'a dropped Start is named, with the click it takes now');
    assert(/safe phrase/.test(say(3, [], true)) && !/Click Start/.test(say(3, ['start'], true)), 'a Tier 3 worker asks for the phrase, not for Start');
    assert(say(1, [], true) === 'Your change is saved.', 'nothing more for a Tier 1 worker');
    assert(/still write the same files/.test(say(2, [], false)), 'a file conflict that is left is named');
  }

  process.stdout.write('Through the real dispatch core\n');
  {
    const starts = [];
    const claude = { start: async (s) => { starts.push(s); return { pane_id: 'pane-1' }; }, status: async (id) => ({ pane_id: id, state: 'working' }), receipt: async () => ({ receipt_state: 'none' }), interrupt: async () => {} };
    const core = createDispatchCore({
      unguardedAdaptersForTests: true, log: { append: () => ({ ok: true }) }, adapters: { claude, codex: claude }, repos: () => ['AgentCommandCenter'],
      sendPath: { send: async () => ({}), queuedPanes: () => [], deliverQueued: async () => null, dropQueued: () => {}, isQueued: () => false },
      sleep: async () => {}, onEvent: () => {}, buildMode: () => effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date()),
    });
    const plan = (await core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes: [LANE()] })).ok.plan_id;
    const start = () => core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
    const approve = (edits) => { try { core.approve({ caller_id: 'c1', plan_id: plan, lane_id: 'l1', kind: 'start', edits }); return 'ok'; } catch (e) { return e.code; } };
    approve(0);
    const f = open(LANE(), async (changes) => ({ ok: true, ...(await core.editLane({ caller_id: 'c1', plan_id: plan, lane_id: 'l1', changes })) }));
    f.box_('does').value = 'build the BLUE thing'; f.box_('files').value = 'app/z.js\n'; f.box_('model').value = SONNET;
    await f.save.on.click(CLICK);
    const a = f.closed[0];
    assert(a && a.edits === 1 && /no longer counts\. Click Start/.test(savedWords(a)), 'his change is taken, and the Start he gave before it is named as gone');
    assert((await start()).refusal.code === 'tier_needs_start' && approve(0) === 'lane_changed', 'the worker waits, and a click on the old card approves nothing');
    assert(approve(a.edits) === 'ok' && (await start()).ok && starts[0].model === SONNET, 'his click on the changed worker starts it as he changed it');
    const all = applyEdit({ plan_id: 'p', lanes: new Map([['l1', LANE()]]), started: new Map(), lane_check: { ok: true, conflicts: [] } }, 'l1', changesFrom(LANE(), values(LANE(), { does: 'a', check: 'b', context: 'c', files: 'app/q.js', model: SONNET, effort: 'low', tier: '1' })).changes);
    assert(all.fields && all.fields.length === 7, 'every box of the form is a field Mako lets him change');
  }

  process.stdout.write(`plan-edit-form: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${e && e.stack ? e.stack : e}\n`); process.exit(1); });
