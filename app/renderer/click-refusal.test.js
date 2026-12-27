'use strict';
// Run: node app/renderer/click-refusal.test.js
// Worker D's checked fixes, item 3a (2026-12-25): a refused click shows its reason beside the
// control and the old value stays showing; Workspace buttons with no repo say "Pick a repo first";
// the New agent window closes on Esc (never while an agent is being created) and keeps Tab inside.

const fs = require('fs');
const path = require('path');
const R = require('./click-refusal');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function el(tag = 'span') {
  const classes = new Set(['hidden']);
  return {
    tag, textContent: '', value: '', focused: false, disabled: false, hiddenAncestor: false,
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    closest(sel) {
      if (sel === '.hidden') return this.hiddenAncestor ? {} : null;
      if (sel === 'details:not([open])') return this.shutDetails || null;
      return null;
    },
    focus() { this.focused = true; doc.activeElement = this; },
  };
}
const doc = { activeElement: null };
const shows = (status, re) => !status.classList.contains('hidden') && status.classList.contains('error') && re.test(status.textContent);

(async () => {
  process.stdout.write('click-refusal: the reason text\n');
  assert(R.reasonOf(new Error("Error invoking remote method 'save-settings': Error: Cannot save settings.json. Check access to the file and try again.")) ===
    'Cannot save settings.json. Check access to the file and try again', 'an IPC rejection is shown as main\'s own reason');
  assert(R.reasonOf({ ok: false, error: 'key AIzaSECRET refused' }, 'AIzaSECRET') === 'key [redacted] refused', 'a key inside a reason is redacted');
  for (const v of [null, undefined, {}, { ok: false }, '', 42]) assert(R.reasonOf(v) === 'unknown error', `${JSON.stringify(v)}: unknown error`);
  assert(R.reasonOf('x'.repeat(500)).length === R.MAX_REASON && R.reasonOf('a\nb\u0007c') === 'a b c', 'a reason is cut and kept to one clean line');

  process.stdout.write('click-refusal: the projects folder (📁)\n');
  {
    const status = el(); const logs = []; let refreshed = 0; const saved = [];
    const r = await R.changeProjectsRoot({
      pickFolder: async () => 'D:\\Projects', status, log: (l) => logs.push(l), refresh: async () => { refreshed++; },
      saveRoot: async () => { throw new Error("Error invoking remote method 'save-settings': Error: Cannot save settings.json. Check access to the file and try again."); },
    });
    assert(r.ok === false && shows(status, /^Folder not changed: Cannot save settings\.json\. Check access to the file and try again\.$/), 'a failed save shows its reason beside 📁');
    assert(refreshed === 0, 'the old folder and its repo list stay as they were (no refresh)');
    assert(logs.length === 1 && /projects folder was not saved: Cannot save settings\.json/.test(logs[0]), 'Logs gets the same reason');
    const picked = await R.changeProjectsRoot({ pickFolder: async () => { throw new Error('no window'); }, saveRoot: async (p) => saved.push({ projectsRoot: p }), refresh: async () => { refreshed++; }, status, log: () => {} });
    assert(picked.reason === 'picker-failed' && shows(status, /no window/) && saved.length === 0, 'a failed folder picker says so and saves nothing');
    const cancel = await R.changeProjectsRoot({ pickFolder: async () => null, saveRoot: async (p) => saved.push({ projectsRoot: p }), refresh: async () => { refreshed++; }, status, log: () => {} });
    assert(cancel.reason === 'cancelled' && saved.length === 0 && status.classList.contains('hidden'), 'a cancelled pick changes nothing and clears an old message');
    const ok = await R.changeProjectsRoot({ pickFolder: async () => 'E:\\Work', saveRoot: async (p) => saved.push({ projectsRoot: p }), refresh: async () => { refreshed++; }, status, log: () => {} });
    assert(ok.ok && saved.length === 1 && saved[0].projectsRoot === 'E:\\Work' && refreshed === 1 && status.classList.contains('hidden'), 'a good pick is saved, then the repos are listed');
  }

  process.stdout.write('click-refusal: the Gemini key Save\n');
  {
    const KEY = 'AIzaSyntheticNotARealKey000000000000000';
    const input = el('input'); input.value = ` ${KEY} `; const status = el(); const logs = []; let saved = 0;
    const r = await R.saveSecret({ input, status, tag: 'key', log: (l) => logs.push(l), onSaved: () => { saved++; },
      store: async () => ({ ok: false, error: `that is not an AI Studio key: ${KEY}` }) });
    assert(r.ok === false && shows(status, /^Not saved: that is not an AI Studio key: \[redacted\]\.$/), 'a refusal shows its reason beside Save');
    assert(input.value === ` ${KEY} ` && input.focused && saved === 0, 'what was typed stays, so it can be fixed');
    assert(!status.textContent.includes(KEY) && !logs.join('').includes(KEY) && logs.length === 1, 'the key is never shown or logged');
    const thrown = await R.saveSecret({ input, status, tag: 'key', log: (l) => logs.push(l), onSaved: () => { saved++; },
      store: async () => { throw new Error(`Error invoking remote method 'set-gemini-key': Error: bad ${KEY}`); } });
    assert(thrown.ok === false && shows(status, /^Not saved: bad \[redacted\]\.$/) && !logs.join('').includes(KEY), 'a rejected save is shown too, the key redacted');
    const empty = el('input'); empty.value = '  ';
    assert((await R.saveSecret({ input: empty, status: el(), tag: 'key', log: () => {}, onSaved: () => {}, store: async () => { throw new Error('not called'); } })).reason === 'empty' && empty.focused, 'an empty field is focused, nothing sent');
    const ok = await R.saveSecret({ input, status, tag: 'key', log: () => {}, onSaved: () => { saved++; }, store: async (k) => ({ ok: k === KEY }) });
    assert(ok.ok && input.value === '' && saved === 1 && status.classList.contains('hidden'), 'a stored key clears the field and the message');
  }

  process.stdout.write('click-refusal: Clear (Gemini key and agent token)\n');
  for (const tag of ['key', 'agent token']) {
    const status = el(); const logs = []; let cleared = 0;
    const r = await R.clearSecret({ status, tag, log: (l) => logs.push(l), onCleared: () => { cleared++; }, remove: async () => ({ ok: false, error: 'the credential store is locked' }) });
    assert(r.ok === false && shows(status, /^Not cleared: the credential store is locked\.$/) && cleared === 0, `${tag}: a refused Clear shows why and keeps the stored line`);
    assert(logs.length === 1 && logs[0] === `[${tag}] clear failed: the credential store is locked\n`, `${tag}: Logs gets the reason`);
    const thrown = await R.clearSecret({ status, tag, log: () => {}, onCleared: () => { cleared++; }, remove: async () => { throw new Error('ipc gone'); } });
    assert(thrown.ok === false && shows(status, /ipc gone/) && cleared === 0, `${tag}: a rejected Clear is shown too`);
    const ok = await R.clearSecret({ status, tag, log: () => {}, onCleared: () => { cleared++; }, remove: async () => ({ ok: true }) });
    assert(ok.ok && cleared === 1 && status.classList.contains('hidden'), `${tag}: a done Clear shows "not stored" and drops the message`);
  }

  process.stdout.write('click-refusal: Workspace buttons with no repo\n');
  {
    const alerts = [];
    assert(R.needRepo('', (m) => alerts.push(m)) === false && alerts[0] === 'Pick a repo first (set your projects root with 📁).', 'no repo: "Pick a repo first"');
    assert(R.needRepo('D:\\Projects\\mako', (m) => alerts.push(m)) === true && alerts.length === 1, 'a chosen repo goes ahead, no message');
  }

  process.stdout.write('click-refusal: the New agent window\'s keys\n');
  {
    const a = el('input'); const b = el('button'); const hiddenBtn = el('button'); hiddenBtn.hiddenAncestor = true; const off = el('button'); off.disabled = true; const c = el('button');
    const root = { querySelectorAll: () => [a, b, hiddenBtn, off, c] };
    let open = true; let busy = false; let closes = 0;
    const keys = R.createModalKeys({ root, isOpen: () => open, isBusy: () => busy, close: () => { closes++; }, doc });
    const key = (k, shiftKey = false) => { const e = { key: k, shiftKey, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } }; keys(e); return e; };
    let e = key('Escape');
    assert(closes === 1 && e.prevented && e.stopped, 'Esc closes it and never reaches the pane behind');
    busy = true; e = key('Escape');
    assert(closes === 1 && e.prevented && e.stopped, 'while an agent is being created, Esc does nothing and still stops there');
    busy = false;
    c.focus(); e = key('Tab');
    assert(doc.activeElement === a && e.prevented, 'Tab from the last control goes back to the first');
    a.focus(); e = key('Tab', true);
    assert(doc.activeElement === c && e.prevented, 'Shift+Tab from the first goes to the last (hidden and disabled skipped)');
    a.focus(); e = key('Tab');
    assert(doc.activeElement === a && !e.prevented && e.stopped, 'Tab inside the window moves normally and stays out of the pane behind');
    const shut = {}; const summary = el('summary'); summary.tagName = 'SUMMARY'; summary.parentElement = shut; summary.shutDetails = shut;
    const inside = el('button'); inside.shutDetails = shut;
    const withDetails = R.createModalKeys({ root: { querySelectorAll: () => [a, summary, inside] }, isOpen: () => true, isBusy: () => false, close: () => {}, doc });
    summary.focus(); const t = { key: 'Tab', shiftKey: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} }; withDetails(t);
    assert(doc.activeElement === a && t.prevented, 'a closed <details>: its summary is the last stop, the controls inside it are skipped');
    const odd = el('div'); const own = R.createModalKeys({ root: { querySelectorAll: () => [a, c], contains: (n) => n === odd }, isOpen: () => true, isBusy: () => false, close: () => {}, doc });
    odd.focus(); const t2 = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {} }; own(t2);
    assert(doc.activeElement === odd && !t2.prevented, 'a focused control inside the window that the list does not name keeps the browser\'s own Tab');
    doc.activeElement = null; key('Tab');
    assert(doc.activeElement === a, 'Tab with focus outside the window comes back into it');
    open = false; e = key('Escape');
    assert(closes === 1 && !e.prevented && !e.stopped, 'a closed window leaves Esc to everything else');
  }

  process.stdout.write('click-refusal: wired in app.js and index.html\n');
  {
    const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const on = (id) => { const at = app.indexOf(`$('#${id}').onclick`); return at < 0 ? '' : app.slice(at, app.indexOf('\n', app.indexOf(');', at))); };
    assert(/clickRefusal\.changeProjectsRoot\(/.test(app.slice(app.indexOf("$('#changeRoot').onclick"), app.indexOf("$('#openVscode').onclick"))) && /status: \$\('#rootStatus'\)/.test(app), '📁 runs changeProjectsRoot with its status line');
    for (const id of ['openVscode', 'openTerminal', 'openGithub']) assert(/clickRefusal\.needRepo\(state\.repo, alert\) && /.test(on(id)), `${id} says "Pick a repo first" with no repo`);
    const save = app.slice(app.indexOf("$('#geminiKeySave').onclick"), app.indexOf("$('#geminiKeyInput').onkeydown"));
    assert(/clickRefusal\.saveSecret\(/.test(save) && /status: \$\('#geminiKeyStatus'\)/.test(save) && !/appendLog\([^)]*key\b/.test(save.replace(/tag: 'key'/, '')), 'Gemini Save runs saveSecret beside its button, nothing logs the key');
    const gclear = app.slice(app.indexOf("$('#geminiKeyClear').onclick"), app.indexOf('// ABlueAgent token banner'));
    assert(/clickRefusal\.clearSecret\(/.test(gclear) && /status: \$\('#geminiKeyClearStatus'\)/.test(gclear) && (gclear.match(/updateKeyBanner/g) || []).length === 1, 'Gemini Clear runs clearSecret beside it; "no key" only through onCleared');
    const tclear = app.slice(app.indexOf("$('#agentTokenClear').onclick"), app.indexOf('// new-agent modal'));
    assert(/clickRefusal\.clearSecret\(/.test(tclear) && /status: \$\('#agentTokenClearStatus'\)/.test(tclear), 'token Clear runs clearSecret beside it');
    for (const id of ['rootStatus', 'geminiKeyStatus', 'geminiKeyClearStatus', 'agentTokenClearStatus']) {
      assert(new RegExp(`<span id="${id}" class="click-status hidden" role="status" aria-live="polite"></span>`).test(html), `index.html has the ${id} status line`);
    }
    assert(html.indexOf('<script src="click-refusal.js"></script>') !== -1 && html.indexOf('<script src="click-refusal.js"></script>') < html.indexOf('<script src="app.js"></script>'), 'click-refusal.js loads before app.js');
    const openM = app.slice(app.indexOf('function openModal() {'), app.indexOf('function closeModal() {'));
    const closeM = app.slice(app.indexOf('function closeModal() {'), app.indexOf('\n}\n', app.indexOf('function closeModal() {')));
    assert(/window\.addEventListener\('keydown', modalKeys, true\)/.test(openM) && /window\.removeEventListener\('keydown', modalKeys, true\)/.test(closeM), 'openModal listens for the keys on window\'s capture phase; closeModal stops');
    assert(/isBusy: \(\) => !!videoSubmission \|\| creatingIn\.has\(modalOpening\)/.test(app) && /if \(!modalKeys\) modalKeys = newModalKeys\(\);/.test(openM) && /\$\('#modalCreate'\)\.onclick = \(\) => trackAgentCreate\(createAgent\(\)\);/.test(app), 'Esc counts a Video Scout submission and a Create click made in this opening of the window');
  }

  // Worker E's fix of worker D's last look (NO on 74223f2): a picked folder that isn't a usable vault
  // is refused before it is saved, so its refusal must be written beside "Change vault folder"; a
  // redraw alone shows the old, unchanged vault as if nothing happened. Runs app.js's own handler.
  process.stdout.write('click-refusal: Change vault folder (app.js onChooseVault)\n');
  {
    const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
    const start = app.indexOf('  onChooseVault: (_e, done) => {');
    const end = app.indexOf('\n  onPhrase:', start);
    assert(start !== -1 && end > start, 'app.js has the onChooseVault handler');
    const src = app.slice(start + '  onChooseVault: '.length, end).replace(/,\s*$/, '');
    const run = async (answer) => {
      const seen = { shown: [], refused: [], refreshed: 0 };
      const cc = { knowsChooseVault: async () => (answer instanceof Error ? Promise.reject(answer) : answer) };
      // eslint-disable-next-line no-new-func
      const handler = new Function('cc', 'knowsRefusedLine', 'knowsRefresh', 'controlDispatchRefresh', `return (${src});`)(
        cc, (where, r) => seen.refused.push(r.reason), () => { seen.refreshed++; }, () => {});
      handler(null, (r) => seen.shown.push(r));
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return seen;
    };
    for (const reason of ['not-readable', 'network-path', 'not-set', 'not-allowed', 'picker-failed', 'settings-write-failed']) {
      const s = await run({ ok: false, reason, detail: 'x' });
      assert(s.shown.length === 1 && s.shown[0].reason === reason && s.refused[0] === reason && s.refreshed === 0,
        `a ${reason} refusal is shown beside the button and logged, with no redraw that hides it`);
    }
    const c = await run({ ok: false, reason: 'cancelled' });
    assert(c.shown.length === 0 && c.refused.length === 0 && c.refreshed === 1, 'a cancelled pick says nothing and redraws');
    const ok = await run({ ok: true });
    assert(ok.shown.length === 0 && ok.refused.length === 0 && ok.refreshed === 1, 'a saved folder redraws the panel');
    const thrown = await run(new Error('ipc gone'));
    assert(thrown.shown.length === 1 && thrown.shown[0].reason === 'read-failed', 'a failed call is shown too');
  }

  process.stdout.write(`click-refusal: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`${e && e.stack}\n`); process.exit(1); });
