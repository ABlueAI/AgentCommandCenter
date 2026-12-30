'use strict';
// Run: node app/renderer/message-choices.test.js
//
// S81: the message box's Repo, Tier and Model lists (message-choices.js), with a small stand-in DOM.
// What main does with a pick is tested in composer/composer-send.test.js.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { attach, TIERS, MODELS } = require('./message-choices');
const picks = require('../composer/message-picks');

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.className = ''; this.textContent = ''; this.disabled = false; this.value = ''; }
  get firstChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  appendChild(c) { this.children.push(c); return c; }
  insertBefore(c, ref) { if (ref) this.children.splice(this.children.indexOf(ref), 0, c); else this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  querySelectorAll(sel) { const n = sel.slice(1); const out = []; for (const c of this.children) { if (c.className.split(' ').includes(n)) out.push(c); out.push(...c.querySelectorAll(sel)); } return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const doc = { createElement: (t) => new El(t) };
function rig(names = ['AgentCommandCenter', 'site.v2']) {
  const box = new El('form');
  const row = box.appendChild(new El('div')); row.className = 'mk-chips';
  for (let i = 0; i < 3; i += 1) row.appendChild(new El('span')).className = 'mk-chip mk-chip-mode';
  const mic = row.appendChild(new El('button')); mic.className = 'mk-btn';
  const r = { names, logs: [], row, mic };
  r.choices = attach({ doc, box, repos: () => { if (r.names instanceof Error) throw r.names; return r.names; }, log: (l) => r.logs.push(l) });
  [r.repo, r.tier, r.model] = row.children;
  return r;
}
const values = (el) => el.children.map((o) => o.value);

const queue = [];
const test = (name, fn) => queue.push([name, fn]);

test('three lists replace the fixed labels, on auto, and what else is in the row stays after them', () => {
  const r = rig();
  assert.deepEqual(r.row.children.map((c) => c.tag), ['select', 'select', 'select', 'button']);
  assert.deepEqual(r.choices.read(), { repo: 'auto', tier: 'auto', model: 'auto' });
  assert.deepEqual([r.repo, r.tier, r.model].map((s) => s.children[0].textContent), ['Repo: auto', 'Tier: auto', 'Model: auto']);
  assert.deepEqual([r.repo, r.tier, r.model].map((s) => s.attrs['aria-label']), ['Repo for this message', 'Tier for this message', 'Model for this message']);
});

test('they work only while Send does, and say why', () => {
  const r = rig();
  assert.ok([r.repo, r.tier, r.model].every((s) => s.disabled && /once Send does/.test(s.attrs.title)));
  r.choices.setRunning(true);
  assert.ok([r.repo, r.tier, r.model].every((s) => !s.disabled && /this message only/.test(s.attrs.title)));
  r.choices.setRunning(undefined);
  assert.ok([r.repo, r.tier, r.model].every((s) => s.disabled));
});

test('every tier and model offered is one main takes', () => {
  assert.deepEqual(TIERS.map(([v]) => v), Object.keys(picks.TIERS));
  assert.deepEqual(MODELS, Object.entries(picks.MODELS));
  for (const [model] of MODELS) assert.equal(picks.pickLine({ model }, {}).ok, true, model);
});

test('a message that went out puts the lists back on auto; a refused one keeps them', async () => {
  const r = rig();
  r.repo.value = 'site.v2'; r.tier.value = '3';
  const seen = [];
  let res = await r.choices.send('hi', async (t, p) => { seen.push([t, p]); return { ok: false, reason: 'busy' }; });
  assert.equal(res.reason, 'busy');
  assert.deepEqual(r.choices.read(), { repo: 'site.v2', tier: '3', model: 'auto' });
  res = await r.choices.send('hi', async () => { r.tier.value = '1'; return { ok: true, notice: 'n' }; });
  assert.deepEqual(res, { ok: true, notice: 'n' });
  assert.deepEqual(r.choices.read(), { repo: 'auto', tier: '1', model: 'auto' }, 'a pick changed during the send is for the next message');
  assert.deepEqual(seen, [['hi', { repo: 'site.v2', tier: '3', model: 'auto' }]]);
  r.repo.value = 'site.v2';
  await assert.rejects(r.choices.send('hi', async () => { throw new Error('ipc'); }), /ipc/);
  assert.equal(r.repo.value, 'site.v2');
});

test('the repository list follows the rail: a pick stays through a re-read, and one that left goes to auto and is logged', () => {
  const r = rig(['a', 'a', 'bad name', '..\u001b']);
  assert.deepEqual(values(r.repo), ['auto', 'a']);
  r.names = ['a', 'b']; r.choices.setRunning(true);
  assert.deepEqual(values(r.repo), ['auto', 'a', 'b']);
  r.repo.value = 'b';
  const same = r.repo.children[2];
  r.choices.setRunning(true);
  assert.equal(r.repo.children[2], same, 'no redraw when nothing changed, so an open list stays open');
  assert.equal(r.repo.value, 'b');
  r.names = ['a']; r.choices.setRunning(true);
  assert.equal(r.repo.value, 'auto');
  assert.ok(r.logs.some((l) => /Repo is back on auto/.test(l)));
});

test('a list that can\'t be read offers auto and is logged once', () => {
  const r = rig(new Error('x'));
  r.choices.setRunning(true); r.choices.setRunning(true);
  assert.deepEqual(values(r.repo), ['auto']);
  assert.equal(r.logs.length, 1);
});

test('no chip row: null, nothing built', () => {
  assert.equal(attach({ doc, box: null, repos: () => [] }), null);
  assert.equal(attach({ doc, box: new El('form'), repos: () => [] }), null);
});

test('app.js sends through the lists and turns them on with Send', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(app, /messageChoices\.send\(text, \(t, picks\) => cc\.composerSend\(t, picks\)\)/);
  assert.match(app, /brainStage\.setComposerState\(s\); if \(messageChoices\) messageChoices\.setRunning\(s === 'running'\);/);
  assert.equal((app.match(/brainStage\.setComposerState\(/g) || []).length, 1, 'one place tells both');
});

let passed = 0;
let failed = 0;
(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { failed += 1; process.stdout.write(`  x FAIL: ${name}\n    ${e && e.stack}\n`); }
  }
  process.stdout.write(`\nmessage-choices: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
