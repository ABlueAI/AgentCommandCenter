'use strict';
// Run: node app/renderer/safe-phrase-view.test.js
//
// S79: the safe phrase in Mako's own window (safe-phrase-view.js): the typed-only rule, the status
// and result lines, and that the page loads and mounts it. Fixture values only.

const fs = require('fs');
const path = require('path');
const v = require('./safe-phrase-view');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

process.stdout.write('\ntyped only\n');
for (const t of ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteWordBackward']) {
  assert(v.typedOnlyAllows({ isTrusted: true, inputType: t }, 5), `typing or deleting (${t}) right after a key press is allowed`);
}
for (const t of ['insertFromPaste', 'insertFromDrop', 'insertReplacementText', 'insertFromYank', 'insertFromPasteAsQuotation', 'insertLink', 'historyUndo', 'insertFromDictation', '']) {
  assert(!v.typedOnlyAllows({ isTrusted: true, inputType: t }, 5), `"${t || 'no type'}" is refused (paste, drop, autofill, dictation, undo)`);
}
assert(!v.typedOnlyAllows({ isTrusted: false, inputType: 'insertText' }, 5), 'a synthetic event (a script, not the keyboard) is refused');
assert(!v.typedOnlyAllows({ isTrusted: true, inputType: 'insertText' }, 5000) && !v.typedOnlyAllows({ isTrusted: true, inputType: 'insertText' }, Infinity),
  'an insert with no key press just before it (a script\'s execCommand) is refused');
assert(v.typedOnlyAllows({ isTrusted: true, inputType: 'deleteContentBackward' }, Infinity), 'deleting needs no key-press window');
assert(!v.typedOnlyAllows(null) && !v.typedOnlyAllows({}), 'no event, no input');

process.stdout.write('\nstatus and result lines\n');
assert(v.statusText({ ok: true, state: 'not_set' }).text.includes('No safe phrase is set'), 'not set: says Tier 3 is refused until set');
assert(v.statusText({ ok: true, state: 'ok' }).tone === 'ok', 'set: ok');
assert(/Locked/.test(v.statusText({ ok: true, state: 'ok', lockedUntil: Date.UTC(2026, 11, 8, 12, 0) }).text), 'locked: says until when');
for (const st of ['unavailable', 'unreadable', 'missing', 'changed']) {
  const s = v.statusText({ ok: true, state: st, reason: `reason for ${st}` });
  assert(s.tone === 'bad' && s.text.includes(`reason for ${st}`) && /Windows Hello/.test(s.text), `${st}: refused, named, and points to Hello`);
}
assert(v.statusText({ ok: false, reason: 'untrusted IPC sender' }).tone === 'bad', 'a refused status is shown as a problem, never as set');
assert(v.resultText({ ok: true }, 'approve').text === 'Approved for this lane, once.', 'an approval says it covers this lane once');
assert(/2 tries left/.test(v.resultText({ ok: false, code: 'wrong_phrase', triesLeft: 2 }).text) && /1 try left/.test(v.resultText({ ok: false, code: 'wrong_phrase', triesLeft: 1 }).text), 'a wrong phrase says how many tries are left');
assert(/Not done: Windows Hello did not confirm/.test(v.resultText({ ok: false, code: 'hello_refused', reason: 'Windows Hello did not confirm it is you' }).text), 'a refusal is shown with its reason');
assert(v.resultText(undefined).ok === false, 'no answer is not a success');

process.stdout.write('\nthe page loads and mounts it\n');
{
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, 'safe-phrase-view.js'), 'utf8');
  assert(html.indexOf('<script src="safe-phrase-view.js"></script>') !== -1 && html.indexOf('safe-phrase-view.js') < html.indexOf('<script src="app.js"') , 'index.html loads the view before app.js');
  assert(/window\.ccSafePhraseView\.mountSettingsBox\(document, body, cc, appendLog\)/.test(app) && /fillSafePhraseSettings\(\);/.test(app), 'app.js mounts the Settings box');
  assert((src.match(/phraseField\(doc, '/g) || []).length === 3 && /type: 'password'/.test(src) && /autocomplete: 'off'/.test(src), 'every phrase field is a typed-only password field with no autofill');
  assert(!/appendLog\([^)]*\.value|log\([^)]*\.value|console\./.test(src), 'no field\'s value is ever logged');
  assert(/a\.clearPhrase\(\); b\.clearPhrase\(\);/.test(src) && /const p = input\.value; input\.clearPhrase\(\);/.test(src), 'the fields are cleared as soon as the phrase is read');
}

// Review run 1 (#512): the field's guards and the two views' events, on a small fake document,
// so deleting the input revert, the paste guard or the clear-before-send would fail here.
function fakeDoc() {
  function node(tag) {
    const listeners = {};
    const n = {
      tag, children: [], attrs: {}, value: '', disabled: false, hidden: false, textContent: '', className: '',
      parent: null, focused: 0, closed: false, removed: false,
      setAttribute(k, v) { n.attrs[k] = String(v); }, getAttribute(k) { return n.attrs[k]; },
      appendChild(c) { c.parent = n; n.children.push(c); return c; },
      removeChild(c) { n.children = n.children.filter((x) => x !== c); c.parent = null; return c; },
      get firstChild() { return n.children[0] || null; },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      dispatch(t, props) {
        const ev = { type: t, isTrusted: true, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, ...props };
        for (const fn of listeners[t] || []) fn(ev);
        return ev;
      },
      listenerCount(t) { return (listeners[t] || []).length; },
      focus() { n.focused++; }, close() { n.closed = true; }, remove() { n.removed = true; if (n.parent) n.parent.removeChild(n); },
      showModal() { n.attrs.open = ''; },
    };
    return n;
  }
  const body = node('body');
  return { body, createElement: node, find(id, from = body) {
    if (from.attrs.id === id) return from;
    for (const c of from.children) { const r = this.find(id, c); if (r) return r; }
    return null;
  }, all(tag, from = body, out = []) {
    if (from.tag === tag) out.push(from);
    for (const c of from.children) this.all(tag, c, out);
    return out;
  } };
}
const tick = () => new Promise((r) => setImmediate(r));
// A key press and then the browser's insert, as the keyboard gives them.
function type(input, value) {
  input.dispatch('keydown', { key: 'x' });
  input.value = value;
  return input.dispatch('input', { inputType: 'insertText' });
}

(async () => {
  process.stdout.write('\nthe phrase field (fake document)\n');
  {
    const doc = fakeDoc();
    const host = doc.createElement('div');
    v.mountSettingsBox(doc, host, { safePhraseStatus: async () => ({ ok: true, state: 'not_set' }), safePhraseSet: async () => ({ ok: true }), safePhraseReset: async () => ({ ok: true }) }, () => {});
    await tick();
    const a = doc.find('makoSafePhraseNew', host);
    type(a, 'fixture-one');
    assert(a.value === 'fixture-one', 'typing after a key press is kept');
    a.value = 'fixture-one-and-a-script';
    a.dispatch('input', { inputType: 'insertText', isTrusted: false });
    assert(a.value === 'fixture-one', 'an untrusted input puts the last typed value back');
    a.value = 'fixture-one-pasted';
    a.dispatch('input', { inputType: 'insertFromPaste' });
    assert(a.value === 'fixture-one', 'a paste that got past beforeinput is put back');
    const realNow = Date.now;
    a.dispatch('keydown', { key: 'x' });
    Date.now = () => realNow() + 5000;
    try {
      a.value = 'fixture-one-late';
      a.dispatch('input', { inputType: 'insertText' });
      assert(a.value === 'fixture-one', 'an insert long after the last key press (execCommand) is put back');
      const late = a.dispatch('beforeinput', { inputType: 'insertText' });
      assert(late.defaultPrevented, 'beforeinput refuses a late insert');
    } finally { Date.now = realNow; }
    a.dispatch('keydown', { key: 'x', isTrusted: false });
    Date.now = () => realNow() + 5000;
    try {
      assert(a.dispatch('beforeinput', { inputType: 'insertText' }).defaultPrevented, 'a synthetic key press opens no window for an insert');
    } finally { Date.now = realNow; }
    for (const t of ['paste', 'drop', 'dragover', 'copy', 'cut', 'contextmenu']) {
      assert(a.dispatch(t).defaultPrevented, `${t} is prevented`);
    }
    assert(a.dispatch('beforeinput', { inputType: 'insertFromPaste' }).defaultPrevented, 'beforeinput refuses a paste');
    a.dispatch('keydown', { key: 'x' });
    assert(!a.dispatch('beforeinput', { inputType: 'insertText' }).defaultPrevented, 'beforeinput lets typing through');
    assert(a.attrs.type === 'password' && a.attrs.autocomplete === 'off', 'a password field with autofill off');
  }

  process.stdout.write('\nthe Settings box (fake document)\n');
  {
    const doc = fakeDoc();
    const host = doc.createElement('div');
    host.appendChild(doc.createElement('p'));
    let seenAtCall = null; let release; const calls = [];
    const api = {
      safePhraseStatus: async () => ({ ok: true, state: calls.length ? 'ok' : 'not_set' }),
      safePhraseSet: (p, c) => { calls.push([p, c]); seenAtCall = [doc.find('makoSafePhraseNew', host).value, doc.find('makoSafePhraseAgain', host).value]; return new Promise((r) => { release = r; }); },
      safePhraseReset: async () => ({ ok: true }),
    };
    v.mountSettingsBox(doc, host, api, () => {});
    await tick();
    const a = doc.find('makoSafePhraseNew', host); const b = doc.find('makoSafePhraseAgain', host);
    const setBtn = doc.find('makoSafePhraseSet', host); const resetBtn = doc.find('makoSafePhraseReset', host);
    assert(!setBtn.hidden && resetBtn.hidden, 'with no phrase set, only "Set the phrase" shows');
    type(a, 'fixture-two'); type(b, 'fixture-two');
    setBtn.dispatch('click');
    assert(calls.length === 1 && calls[0][0] === 'fixture-two' && calls[0][1] === 'fixture-two', 'both entries go to main');
    assert(seenAtCall && seenAtCall[0] === '' && seenAtCall[1] === '', 'both fields are cleared before the call is made');
    assert(setBtn.disabled && resetBtn.disabled, 'the buttons are disabled while it saves');
    type(a, 'fixture-two');
    assert(a.value === 'fixture-two', '(after clearing, the field still takes typing)');
    a.clearPhrase();
    a.value = 'fixture-old'; a.dispatch('input', { inputType: 'insertText', isTrusted: false });
    assert(a.value === '', 'after clearing, a revert goes back to empty, never to the sent phrase');
    release({ ok: true });
    await tick(); await tick();
    const result = doc.find('makoSafePhraseResult', host);
    assert(result.textContent === 'Safe phrase set.' && !setBtn.disabled, 'the result shows and the buttons come back');
    assert(setBtn.hidden && !resetBtn.hidden, 'once set, only "Set a new one" shows');
    setBtn.dispatch('click');
    await tick();
    assert(calls.length === 1 && /Type the phrase twice/.test(result.textContent), 'an empty field sends nothing');
    // A status call that throws is shown as not available and logged.
    const doc2 = fakeDoc(); const host2 = doc2.createElement('div'); const logs = [];
    v.mountSettingsBox(doc2, host2, { safePhraseStatus: async () => { throw new Error('boom'); } }, (l) => logs.push(l));
    await tick(); await tick();
    const st2 = doc2.find('makoSafePhraseStatus', host2);
    assert(/not available/.test(st2.textContent) && st2.attrs['data-tone'] === 'bad' && logs.length === 1, 'a failed status check shows "not available" and is logged');
  }

  process.stdout.write('\nthe lane approval dialog (fake document)\n');
  {
    const doc = fakeDoc();
    const p = v.askForLane(doc, { safePhraseApprove: async () => ({ ok: true }) }, { session: 's1', lane: 'l1', action: 'start' }, 'Lane one');
    const dlg = doc.find('makoSafePhraseAsk');
    assert(dlg && dlg.attrs.open === '', 'the dialog opens as a modal in Mako\'s own window');
    const ev = dlg.dispatch('cancel');
    const r = await p;
    assert(r.ok === false && r.code === 'cancelled' && ev.defaultPrevented && dlg.removed, 'Escape (the dialog\'s cancel event) resolves "cancelled" and removes the dialog');
  }
  {
    const doc = fakeDoc(); const sent = [];
    const p = v.askForLane(doc, { safePhraseApprove: async (scope, phrase) => { sent.push([scope, phrase, doc.find('makoSafePhraseAskInput').value]); return { ok: true }; } }, { session: 's1', lane: 'l1', action: 'start' }, 'Lane one');
    const input = doc.find('makoSafePhraseAskInput');
    type(input, 'fixture-three');
    input.dispatch('keydown', { key: 'Enter' });
    const r = await p;
    assert(r.ok === true && sent.length === 1 && sent[0][1] === 'fixture-three' && sent[0][2] === '', 'Enter sends the phrase once, with the field already cleared');
    assert(sent[0][0].lane === 'l1', 'the lane\'s own scope goes with it');
  }
  {
    const doc = fakeDoc(); let n = 0;
    const p = v.askForLane(doc, { safePhraseApprove: async () => { n++; return { ok: false, code: 'locked', reason: 'locked', lockedUntil: Date.now() + 60000 }; } }, { session: 's1', lane: 'l1', action: 'start' }, 'Lane one');
    const dlg = doc.find('makoSafePhraseAsk'); const input = doc.find('makoSafePhraseAskInput');
    const [ok, cancel] = doc.all('button', dlg);
    type(input, 'fixture-wrong');
    ok.dispatch('click');
    await tick(); await tick();
    assert(ok.disabled === true && n === 1, 'after a "locked" answer, Approve stays disabled');
    assert(/Locked after three wrong tries/.test(dlg.children[dlg.children.length - 1].textContent), 'the lockout is shown');
    cancel.dispatch('click');
    const r = await p;
    assert(r.code === 'cancelled', 'Cancel still closes it');
  }
  {
    const doc = fakeDoc(); let n = 0;
    const p = v.askForLane(doc, { safePhraseApprove: async () => { n++; return { ok: false, code: 'lane_moved_on', reason: 'the lane changed' }; } }, { session: 's1', lane: 'l1', action: 'start' }, 'Lane one');
    const dlg = doc.find('makoSafePhraseAsk'); const input = doc.find('makoSafePhraseAskInput');
    const [ok, cancel] = doc.all('button', dlg);
    type(input, 'fixture-three'); ok.dispatch('click');
    await tick(); await tick();
    assert(ok.disabled === true && /the lane changed/.test(dlg.children[dlg.children.length - 1].textContent), 'a lane that changed meanwhile: the reason is shown and Approve stays disabled');
    type(input, 'fixture-three'); input.dispatch('keydown', { key: 'Enter' });
    await tick(); await tick();
    assert(n === 1 && input.value === '', 'Enter can\'t send the phrase again from the window that names the old lane');
    cancel.dispatch('click');
    assert((await p).code === 'cancelled', 'Cancel closes it');
  }
  {
    const doc = fakeDoc(); let n = 0;
    const p = v.askForLane(doc, { safePhraseApprove: async () => { n++; return n === 1 ? { ok: false, code: 'wrong_phrase', reason: 'wrong', triesLeft: 2 } : { ok: true }; } }, { session: 's1', lane: 'l1', action: 'start' }, 'Lane one');
    const dlg = doc.find('makoSafePhraseAsk'); const input = doc.find('makoSafePhraseAskInput');
    const [ok] = doc.all('button', dlg);
    ok.dispatch('click');
    await tick();
    assert(n === 0, 'an empty field sends nothing');
    type(input, 'fixture-wrong'); ok.dispatch('click');
    await tick(); await tick();
    assert(!ok.disabled && /2 tries left/.test(dlg.children[dlg.children.length - 1].textContent), 'a wrong phrase leaves Approve on and shows the tries left');
    type(input, 'fixture-right'); ok.dispatch('click');
    const r = await p;
    assert(r.ok === true && n === 2, 'the next right phrase approves');
  }

  process.stdout.write(`\nsafe-phrase-view: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { process.stderr.write(`  x FAIL: the view tests threw: ${e && e.stack}\n`); process.exitCode = 1; });
