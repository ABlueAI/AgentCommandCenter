'use strict';

// S80: the brain tab's "Raw terminal" (composer-terminal.js), on main's real composer-output.js, with
// a stand-in page, terminal and clock; and how app.js creates the real terminal.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createComposerTerminal, CUT_NOTE } = require('./composer-terminal');
const { createComposerOutput } = require('../composer/composer-output');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (e) { failed += 1; console.log(`  x FAIL: ${name}\n${e.stack}`); }
}

function el(tag) {
  const e = { tag, children: [], attrs: {}, on: {}, hidden: false, textContent: '', className: '' };
  e.appendChild = (c) => { e.children.push(c); return c; };
  e.setAttribute = (k, v) => { e.attrs[k] = v; };
  e.addEventListener = (k, f) => { e.on[k] = f; };
  return e;
}
const settle = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });

function setup(over) {
  const s = { state: 'running', shown: true, terms: [], logs: [], copied: [], timers: [], reads: [], readFails: null };
  s.out = createComposerOutput({ status: () => ({ state: s.state }), ...(over && over.out) });
  s.host = el('section');
  s.view = createComposerTerminal({
    doc: { createElement: el }, host: s.host, visible: () => s.shown, log: (l) => s.logs.push(l), copy: (t) => s.copied.push(t),
    read: async (since) => { s.reads.push(since); if (s.readFails) return s.readFails(); return s.out.read(since); },
    makeTerminal: (size) => {
      if (over && over.noTerminal) throw new Error('C:\\secret');
      const t = { size, screen: '', opened: null, selection: '', open(b) { assert.equal(s.box.hidden, false); t.opened = b; }, write(x) { t.screen += x; }, reset() { t.screen = ''; },
        getSelection: () => t.selection, attachCustomKeyEventHandler(f) { t.key = f; } };
      s.terms.push(t);
      return t;
    },
    setTimer: (fn) => { s.timers.push(fn); return fn; }, clearTimer: (fn) => { s.timers = s.timers.filter((x) => x !== fn); },
  });
  [s.wrap] = s.host.children;
  [s.button, s.note, s.box] = s.wrap.children;
  s.click = async () => { s.button.on.click(); await settle(); };
  s.pass = async () => { const [fn] = s.timers.splice(0, 1); fn(); await settle(); };
  return s;
}

(async () => {
  await test('with the Composer pane off nothing shows, and no terminal is made', async () => {
    const s = setup();
    s.state = 'off';
    assert.equal(s.wrap.hidden, true);
    await s.view.refresh();
    assert.equal(s.wrap.hidden, true);
    assert.deepEqual([s.terms.length, s.timers.length, s.logs.length, s.reads], [0, 0, 0, [null]]);
  });

  await test('one click shows all of it at the pane\'s own size, and new output follows', async () => {
    const s = setup();
    s.out.add('pty3', 'a long reply');
    await s.view.refresh();
    assert.deepEqual([s.wrap.hidden, s.button.textContent, s.button.attrs['aria-expanded'], s.box.hidden], [false, 'Raw terminal', 'false', true]);
    await s.click();
    const [t] = s.terms;
    assert.deepEqual([t.size, t.opened === s.box.children[0], t.screen], [{ cols: 120, rows: 32 }, true, 'a long reply']);
    assert.deepEqual([s.button.textContent, s.button.attrs['aria-expanded'], s.box.hidden], ['Hide raw terminal', 'true', false]);
    assert.match(s.note.textContent, /read only/);
    s.out.add('pty3', ', and more');
    await s.pass();
    assert.equal(t.screen, 'a long reply, and more');
    assert.equal(s.timers.length, 1);
  });

  await test('closed it reads no words; opened again it goes on where it was, in the same terminal', async () => {
    const s = setup();
    s.out.add('p', 'one');
    await s.click();
    await s.click();
    assert.deepEqual([s.timers.length, s.box.hidden, s.view.isOpen()], [0, true, false]);
    s.out.add('p', ' two');
    s.reads.length = 0;
    await s.view.refresh();
    assert.deepEqual(s.reads, [null]);
    await s.click();
    assert.deepEqual([s.terms.length, s.terms[0].screen], [1, 'one two']);
  });

  await test('while the brain tab is hidden nothing is read; it catches up after', async () => {
    const s = setup();
    await s.click();
    s.shown = false;
    s.reads.length = 0;
    s.out.add('p', 'later');
    await s.pass();
    assert.deepEqual([s.reads.length, s.timers.length], [0, 1]);
    s.shown = true;
    await s.pass();
    assert.equal(s.terms[0].screen, 'later');
  });

  await test('output that is no longer kept is named, and what is kept is drawn afresh', async () => {
    const s = setup({ out: { maxChars: 5 } });
    s.out.add('p', 'aaaaa');
    await s.click();
    s.out.add('p', 'bbbbb');
    s.out.add('p', 'ccccc');
    await s.pass();
    assert.equal(s.terms[0].screen, `${CUT_NOTE}ccccc`);
  });

  await test('a pane that is not running says so, and keeps its last words', async () => {
    const s = setup();
    s.out.add('p', 'last words');
    await s.click();
    s.state = 'failed';
    await s.pass();
    assert.match(s.note.textContent, /not running.*Logs/);
    assert.equal(s.terms[0].screen, 'last words');
  });

  await test('a read that fails is shown, logged once without its words, and tried again', async () => {
    const s = setup();
    s.readFails = () => { throw new Error('C:\\secret'); };
    await s.click();
    assert.match(s.note.textContent, /can't be shown/);
    await s.pass();
    assert.deepEqual(s.logs, ['[composer] REFUSED: the raw terminal could not be shown (read-failed)\n']);
    s.readFails = () => ({ ok: false, reason: 'x' });
    await s.pass();
    assert.match(s.logs[1], /read-refused/);
    s.readFails = null;
    s.out.add('p', 'back');
    await s.pass();
    assert.equal(s.terms[0].screen, 'back');
    assert.match(s.note.textContent, /read only/);
  });

  await test('a place main no longer knows starts again from the beginning', async () => {
    const s = setup();
    s.out.add('p', 'one');
    await s.click();
    s.out = createComposerOutput({ status: () => ({ state: 'running' }) });
    await s.pass();
    s.out.add('p', 'fresh');
    await s.pass();
    assert.equal(s.terms[0].screen, 'fresh');
    assert.equal(s.logs.length, 0);
  });

  await test('a terminal that cannot be made is shown and logged by its kind only', async () => {
    const s = setup({ noTerminal: true });
    s.out.add('p', 'x');
    await s.click();
    assert.match(s.note.textContent, /can't be shown/);
    assert.deepEqual(s.logs, ['[composer] REFUSED: the raw terminal could not be shown (draw-failed)\n']);
    assert.equal(s.box.hidden, true);
  });

  await test('closing it during a read draws nothing', async () => {
    const s = setup();
    s.out.add('p', 'x');
    s.button.on.click();
    s.button.on.click();
    await settle();
    assert.deepEqual([s.terms.length, s.timers.length, s.view.isOpen()], [0, 0, false]);
  });

  await test('Ctrl+C copies a selection; every key is left to the window', async () => {
    const s = setup();
    await s.click();
    const [t] = s.terms;
    let stopped = 0;
    const key = (code, ctrlKey) => t.key({ type: 'keydown', code, ctrlKey, preventDefault: () => { stopped += 1; } });
    assert.deepEqual([key('Tab', false), key('KeyA', false), key('KeyC', true), stopped, s.copied], [false, false, false, 0, []]);
    t.selection = 'picked';
    assert.equal(key('KeyC', true), false);
    assert.deepEqual([stopped, s.copied], [1, ['picked']]);
  });

  await test('app.js makes it read only: input off, no input handler, no link opens', async () => {
    const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const fn = /\nfunction startComposerTerminal\(\) \{\n[\s\S]*?\n\}\n/.exec(app)[0];
    assert.match(fn, /disableStdin: true/);
    assert.match(fn, /linkHandler: \{ activate: \(\) => \{\} \}/);
    assert.ok(!/onData|ptyWrite|loadAddon/.test(fn));
    assert.ok(!/onData|ptyWrite/.test(createComposerTerminal.toString()));
    assert.equal(app.split('startComposerTerminal()').length, 3);
    assert.match(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), /<script src="composer-terminal\.js"><\/script>/);
  });

  console.log(`composer-terminal: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
