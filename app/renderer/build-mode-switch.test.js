'use strict';
// Run: node app/renderer/build-mode-switch.test.js
//
// S95: the build mode switch in the top bar (build-mode-switch.js): what the button says for each
// answer from main, the payload it sends, the dialog's result line, and the mounted switch on a
// small fake page (read on mount, read again on a repository change, set through the dialog, a
// refusal kept visible). The real page loads and mounts it (index.html, app.js); the Electron run is
// covered by the E2E smoke.

const fs = require('fs');
const path = require('path');
const S = require('./build-mode-switch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const view = (o) => Object.assign({ ok: true, mode: 'steady', label: 'Steady', ends: null, line: 'Steady', notice: null, lanes: 2 }, o);

process.stdout.write('\nwhat the button says\n');
// A fixed clock in 2026, so these 2026 end days read without a year in any year the tests run.
const dec25 = new Date(2026, 11, 25, 12, 0, 0);
{
  const ft = S.chipView(view({ mode: 'full_tilt', label: 'Full tilt', ends: '2026-12-16', line: 'Full tilt until 2026-12-16', lanes: 6 }), dec25);
  assert(ft.text === 'Full tilt to Dec 16' && ft.tone === 'hot' && /6 lanes at once/.test(ft.title) && /Full tilt until 2026-12-16/.test(ft.title), 'full tilt shows its end day short, hot; the tooltip keeps the full date and its lane count');
  const st = S.chipView(view());
  assert(st.text === 'Steady' && st.tone === 'ok' && /2 lanes at once/.test(st.title), 'steady shows plain');
  const off = S.chipView(view({ mode: 'off', label: 'Off', ends: '2026-12-20', line: 'Off until 2026-12-20', lanes: 0 }), dec25);
  assert(off.text === 'Off to Dec 20' && off.tone === 'warn' && /0 lanes at once/.test(off.title), 'off shows its end date as a warning');
  const n = S.chipView(view({ notice: 'Full tilt ended on 2026-12-16; steady since then.' }));
  assert(n.tone === 'warn' && /\(notice\)$/.test(n.text) && /Full tilt ended/.test(n.title), 'the steady notice is shown, never dropped');
  for (const bad of [null, undefined, { ok: false, error: 'untrusted-sender' }, { ok: true }]) {
    const b = S.chipView(bad);
    assert(b.tone === 'bad' && b.text === 'Build mode: not readable' && /starts no new lane/.test(b.title), `an unreadable answer (${JSON.stringify(bad)}) says so, never a mode`);
  }
  assert(/\(the disk said no\)/.test(S.chipView({ ok: false, error: 'not-readable', message: 'the disk said no' }).title), "main's own reason is in the tooltip, not only the word for it");
  assert(S.chipView(view({ line: 'x'.repeat(500) })).text.length <= 60, 'the button text is bounded');
  assert(S.shortLabel(view({ mode: 'full_tilt', ends: '2026-12-30' }), dec25) === 'Full tilt to Dec 30' && S.shortLabel(view({ mode: 'off', ends: '2026-01-02' }), dec25) === 'Off to Jan 2',
    'an end day this year drops the year and leading zero ("Full tilt to Dec 30", "Off to Jan 2")');
  assert(S.shortLabel(view({ mode: 'off', ends: '2027-01-02' }), dec25) === 'Off to Jan 2, 2027' && S.shortLabel(view({ mode: 'full_tilt', ends: '2025-12-30' }), dec25) === 'Full tilt to Dec 30, 2025',
    'an end day in another year shows its year ("Off to Jan 2, 2027"), so next January is never read as this one');
  assert(S.chipView(view({ mode: 'off', ends: '2027-01-02', line: 'Off until 2027-01-02' }), dec25).text === 'Off to Jan 2, 2027', 'the button shows that year too');
  assert(S.shortLabel(view({ mode: 'full_tilt', ends: '2026-12-30' }), new Date(2027, 0, 1, 0, 30)) === 'Full tilt to Dec 30, 2026', 'the year is read from the clock it is given, in local time');
  {
    const y = new Date().getFullYear();
    const want = y === 2026 ? 'Full tilt to Dec 30' : 'Full tilt to Dec 30, 2026';
    assert(S.shortLabel(view({ mode: 'full_tilt', ends: '2026-12-30' })) === want, `with no clock given it reads the real one ("${want}")`);
  }
  assert(S.shortLabel(view({ mode: 'full_tilt', ends: '2026-13-01', line: 'Full tilt until 2026-13-01' })) === 'Full tilt until 2026-13-01' && S.shortLabel(view({ mode: 'turbo', line: 'Turbo' })) === 'Turbo',
    'an end day or mode it can\'t read falls back to main\'s own line, never a made-up date');
  for (const v of [view({ mode: 'full_tilt', ends: '2026-12-30' }), view({ mode: 'off', ends: '2026-12-26' }), view()]) {
    assert(S.chipView(v, dec25).text.length <= 19, `the label is short enough for one line in the top bar ("${S.chipView(v).text}")`);
  }
}

process.stdout.write('\nthe payload and the result line\n');
{
  assert(JSON.stringify(S.requestFrom('Repo', 'steady', '2026-12-16')) === '{"repo":"Repo","mode":"steady"}', 'steady sends no end date');
  assert(JSON.stringify(S.requestFrom('Repo', 'full_tilt', '2026-12-16')) === '{"repo":"Repo","mode":"full_tilt","ends":"2026-12-16"}', 'full tilt sends its end date');
  assert(JSON.stringify(S.requestFrom('Repo', 'off', '')) === '{"repo":"Repo","mode":"off","ends":""}', 'off with no date sends an empty one, for main to refuse with its reason');
  assert(JSON.stringify(S.requestFrom('Repo', 'turbo', 'x')) === '{"repo":"Repo","mode":"turbo"}', 'an unknown mode goes as is, for main to refuse');
  assert(S.resultText(view({ line: 'Full tilt until 2026-12-16' })).text === 'Build mode set: Full tilt until 2026-12-16.', 'a set mode says what it is now');
  const r = S.resultText({ ok: false, error: 'refused', message: 'Full tilt needs an end date; it drops to steady then.' });
  assert(!r.ok && r.text === 'Not set: Full tilt needs an end date; it drops to steady then.', 'main\'s refusal reason is shown word for word');
  assert(/not on the rail/.test(S.resultText({ ok: false, error: 'unknown-repo' }).text), 'a repository not on the rail is named');
  assert(S.resultText({ ok: false, error: 'store-failed', message: 'EPERM: no' }).text === 'Not set: EPERM: no.', "a failed write gives main's own reason");
  assert(/the request failed/.test(S.resultText(undefined).text), 'no answer is a failure, never a success');
  assert(S.MODE_IDS.join() === 'steady,full_tilt,off', 'the three modes, steady first');
}

// A small fake page: enough of the DOM for mount().
function fakeDoc() {
  const byId = new Map();
  function node(tag) {
    const n = {
      tagName: tag.toUpperCase(), children: [], attrs: {}, listeners: {}, textContent: '', value: '', hidden: false, disabled: false, className: '',
      appendChild(c) { this.children.push(c); c.parentNode = this; if (c.attrs && c.attrs.id) byId.set(c.attrs.id, c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') byId.set(String(v), this); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      fire(t, ev) { for (const f of this.listeners[t] || []) f(ev || { preventDefault() {} }); },
      focus() { doc.focused = this; },
    };
    if (tag === 'dialog') {
      n.open = false;
      n.showModal = function () { this.open = true; };
      n.close = function () { this.open = false; };
    }
    return n;
  }
  const doc = { focused: null, createElement: node, createTextNode: (t) => ({ textContent: t }), body: node('body'), byId };
  return doc;
}
const tick = () => new Promise((r) => setImmediate(r));

async function mounted() {
  process.stdout.write('\nthe mounted switch\n');
  const doc = fakeDoc();
  const host = doc.createElement('div');
  const stored = { Repo: view({ mode: 'full_tilt', label: 'Full tilt', ends: '2026-12-16', line: 'Full tilt until 2026-12-16', lanes: 6 }) };
  const calls = [];
  const api = {
    buildModeGet: async (repo) => { calls.push(['get', repo]); return stored[repo] || { ok: false, error: 'unknown-repo' }; },
    buildModeSet: async (p) => {
      calls.push(['set', p]);
      if (p.mode === 'off' && !p.ends) return { ok: false, error: 'refused', message: 'Off needs an end date; it drops to steady then.' };
      stored[p.repo] = view(p.mode === 'off' ? { mode: 'off', label: 'Off', ends: p.ends, line: `Off until ${p.ends}`, lanes: 0 } : {});
      return stored[p.repo];
    },
  };
  const logs = [];
  let repo = 'Repo';
  const sw = S.mount(doc, host, api, () => repo, (l) => logs.push(l), { setInterval: () => {}, now: () => dec25 }); // a real timer would keep this test running
  await tick();
  const btn = doc.byId.get('makoBuildMode');
  assert(host.children[0] === btn && btn.textContent === 'Full tilt to Dec 16' && btn.attrs['data-tone'] === 'hot', 'on mount it reads the mode and shows it next to Pause all');
  assert(calls[0][0] === 'get' && calls[0][1] === 'Repo', 'it asks main for the selected repository by name');

  btn.fire('click');
  const dlg = doc.byId.get('makoBuildModeDialog');
  const select = doc.byId.get('makoBuildModeSelect');
  const ends = doc.byId.get('makoBuildModeEnds');
  assert(dlg.open && select.value === 'full_tilt' && ends.value === '2026-12-16', 'the dialog opens on the mode in force and its end date');

  select.value = 'off'; select.fire('change'); ends.value = '';
  doc.byId.get('makoBuildModeForm').fire('submit');
  await tick();
  assert(dlg.open && doc.byId.get('makoBuildModeResult').textContent === 'Not set: Off needs an end date; it drops to steady then.', 'a refusal keeps the dialog open with main\'s reason');
  assert(btn.textContent === 'Full tilt to Dec 16', 'and the button still shows the mode in force');
  assert(logs.some((l) => /refused for Repo/.test(l)), 'and the refusal reaches Logs');

  ends.value = '2026-12-20';
  const form = doc.byId.get('makoBuildModeForm');
  let stopped = 0;
  const ev = (o) => Object.assign({ preventDefault() { stopped++; } }, o);
  form.fire('keydown', ev({ key: 'Enter', repeat: false }));
  form.fire('keydown', ev({ key: '2', repeat: true }));
  assert(stopped === 0, 'the first Enter and other keys are left to the browser');
  form.fire('keydown', ev({ key: 'Enter', repeat: true }));
  btn.fire('keydown', ev({ key: 'Enter', repeat: true }));
  assert(stopped === 2, 'the repeats of a held Enter do nothing, in the dialog and on the top-bar button');
  form.fire('submit'); form.fire('submit');
  await tick();
  assert(calls.filter((c) => c[0] === 'set').length === 2, 'a second submit while saving sends nothing more');
  assert(!dlg.open && btn.textContent === 'Off to Dec 20' && btn.attrs['data-tone'] === 'warn', 'a set mode closes the dialog and shows at once');
  assert(JSON.stringify(calls.filter((c) => c[0] === 'set').pop()[1]) === '{"repo":"Repo","mode":"off","ends":"2026-12-20"}', 'the set carries the repository, the mode and the end date');

  btn.fire('click');
  select.value = 'steady'; select.fire('change');
  assert(doc.byId.get('makoBuildModeEnds').parentNode.hidden === true, 'steady hides the end date');
  doc.byId.get('makoBuildModeCancel').fire('click');
  assert(!dlg.open && doc.focused === btn, 'Cancel closes the dialog and gives focus back');

  repo = 'Elsewhere';
  await sw.refresh();
  assert(btn.textContent === 'Build mode: not readable' && btn.attrs['data-tone'] === 'bad', 'a repository main refuses shows not readable');
  assert(logs.some((l) => /Elsewhere could not be read \(unknown-repo\)/.test(l)), 'and says why in Logs');

  repo = '';
  await sw.refresh();
  assert(btn.disabled === true, 'no repository selected: the switch is off');

  // A read that comes back after the repository changed is dropped.
  repo = 'Repo';
  let release;
  api.buildModeGet = (r) => new Promise((res) => { release = () => res(stored[r]); });
  const late = sw.refresh();
  repo = 'Other';
  release(); await late;
  assert(btn.textContent !== 'Off until 2026-12-20', 'a late answer for the old repository is not shown');

  api.buildModeGet = async () => { throw new Error('ipc gone'); };
  repo = 'Repo';
  await sw.refresh();
  assert(btn.textContent === 'Build mode: not readable' && /the request failed/.test(logs[logs.length - 1]), 'a failed read is shown and logged');
}

// An end date that passes while Mako stays open: the timer and focus read the mode again.
async function rereads() {
  process.stdout.write('\nreading again while Mako stays open\n');
  const doc = fakeDoc();
  const host = doc.createElement('div');
  let answer = view({ mode: 'full_tilt', label: 'Full tilt', ends: '2026-12-16', line: 'Full tilt until 2026-12-16', lanes: 6 });
  let gets = 0;
  const api = { buildModeGet: async () => { gets++; return answer; }, buildModeSet: async () => answer };
  const timers = [];
  const win = { listeners: {}, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); } };
  S.mount(doc, host, api, () => 'Repo', () => {}, { everyMs: 1000, setInterval: (f, ms) => { timers.push({ f, ms }); }, window: win, now: () => dec25 });
  await tick();
  const btn = doc.byId.get('makoBuildMode');
  assert(btn.textContent === 'Full tilt to Dec 16' && gets === 1, 'it shows full tilt on mount');
  assert(timers.length === 1 && timers[0].ms === 1000, 'it sets one timer at the interval given');
  answer = view({ notice: 'Full tilt ended on 2026-12-16; the mode dropped to steady.' });
  timers[0].f(); await tick();
  assert(gets === 2 && /^Steady \(notice\)$/.test(btn.textContent) && btn.attrs['data-tone'] === 'warn', 'a fake clock past the end date: the timer\'s read shows the drop to steady, with its notice');
  answer = view({ mode: 'off', label: 'Off', ends: '2026-12-20', line: 'Off until 2026-12-20', lanes: 0 });
  for (const f of win.listeners.focus || []) f();
  await tick();
  assert(gets === 3 && btn.textContent === 'Off to Dec 20', 'focus reads it again too');
  const logged = [];
  const doc2 = fakeDoc();
  const t2 = [];
  const noticed = view({ notice: 'Full tilt ended on 2026-12-16; the mode dropped to steady.' });
  S.mount(doc2, doc2.createElement('div'), { buildModeGet: async () => noticed, buildModeSet: async () => noticed }, () => 'Repo', (l) => logged.push(l), { setInterval: (f) => { t2.push(f); }, window: null, now: () => dec25 });
  await tick();
  for (let i = 0; i < 5; i++) { t2[0](); await tick(); }
  assert(logged.length === 1 && /Full tilt ended/.test(logged[0]), 'the same notice read every minute is logged once, not once a minute');
  const doc3 = fakeDoc();
  const nextYear = view({ mode: 'off', label: 'Off', ends: '2027-01-02', line: 'Off until 2027-01-02', lanes: 0 });
  S.mount(doc3, doc3.createElement('div'), { buildModeGet: async () => nextYear, buildModeSet: async () => nextYear }, () => 'Repo', () => {}, { setInterval: () => {}, window: null, now: () => dec25 });
  await tick();
  assert(doc3.byId.get('makoBuildMode').textContent === 'Off to Jan 2, 2027', 'the mounted button shows the year of an end day in another year (its clock from opts.now)');
  const src = fs.readFileSync(path.join(__dirname, 'build-mode-switch.js'), 'utf8');
  assert(/const REREAD_MS = 60 \* 1000;/.test(src), 'the real switch reads again every minute');
}

function wiring() {
  process.stdout.write('\nthe page loads and mounts it\n');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert(html.includes('<script src="build-mode-switch.js"></script>') && html.indexOf('build-mode-switch.js') < html.indexOf('<script src="app.js"></script>'), 'index.html loads it before app.js');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/window\.ccBuildModeSwitch\.mount\(document, slot, cc, buildModeRepo, appendLog\)/.test(app) && /const slot = \$\('#makoStatusSlot'\)/.test(app), 'app.js mounts it in the top bar\'s status slot');
  assert(/fillSafePhraseSettings\(\);\s*mountBuildModeSwitch\(\);/.test(app), 'once the shell has started');
  assert(/if \(buildModeSwitch\) buildModeSwitch\.refresh\(\);/.test(app), 'and reads again on every repository change');
  assert(/could not be placed; the mode in force still applies/.test(app), 'a switch that can\'t be placed says so in Logs');
  const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
  assert(/\.mk-build-mode\[data-tone="hot"\]/.test(css) && /\.mk-build-mode\[data-tone="bad"\]/.test(css), 'its tones are styled from the shared tokens');
}

mounted().then(rereads).then(() => {
  wiring();
  process.stdout.write(`\nbuild-mode-switch: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => { process.stderr.write(`build-mode-switch: crashed: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
