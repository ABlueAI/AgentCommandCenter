'use strict';

// S80: the brain tab's "Raw terminal" (composer-terminal.js), on main's real composer-output.js, with
// a stand-in page, terminal and clock; and how app.js creates the real terminal.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createComposerTerminal, SCROLLBACK, SAYS } = require('./composer-terminal');
const { createComposerOutput, STATES } = require('../composer/composer-output');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (e) { failed += 1; console.log(`  x FAIL: ${name}\n${e.stack}`); }
}

function el(tag) {
  const e = { tag, children: [], attrs: {}, on: {}, hidden: false, textContent: '', className: '' };
  e.replaceChildren = () => { e.children = []; };
  e.appendChild = (c) => { e.children.push(c); return c; };
  e.setAttribute = (k, v) => { e.attrs[k] = v; };
  e.addEventListener = (k, f) => { e.on[k] = f; };
  return e;
}
const settle = () => new Promise((r) => { setImmediate(() => setImmediate(r)); });

function setup(over) {
  const s = { state: 'running', shown: true, terms: [], logs: [], copied: [], timers: [], reads: [], readFails: null, copyOk: true };
  s.out = createComposerOutput({ status: () => ({ state: s.state }), ...(over && over.out) });
  s.host = el('section');
  s.view = createComposerTerminal({
    doc: { createElement: el }, host: s.host, visible: () => s.shown, log: (l) => s.logs.push(l), copy: async (t) => { s.copied.push(t); return s.copyOk; },
    read: async (since) => { s.reads.push(since); if (s.readFails) return s.readFails(); return s.out.read(since); },
    makeTerminal: (size) => {
      if (over && over.noTerminal) throw new TypeError('C:\\secret');
      const t = { size, lines: 32, get buffer() { return { normal: { length: t.lines } }; }, parser: { registerCsiHandler: (id, f) => { t.csi = { id, f }; } }, disposed: false, dispose() { t.disposed = true; }, screen: '', opened: null, selection: '', open(b) { assert.equal(s.box.hidden, false); t.opened = b; if (over && over.openThrows) { b.appendChild(el('div')); throw new RangeError('C:\\secret'); } }, write(x) { t.screen += x; }, reset() { t.screen = ''; },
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
    assert.deepEqual([t.size, t.opened === s.box.children[0], t.screen], [{ cols: 120, rows: 32, scrollback: SCROLLBACK }, true, 'a long reply']);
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
    assert.equal(s.terms[0].screen, 'ccccc');
    assert.match(s.note.textContent, /Older output is no longer kept/);
    await s.pass();
    assert.match(s.note.textContent, /Older output is no longer kept/); // it stays said
  });

  await test('lines the terminal itself drops are named too', async () => {
    const s = setup();
    s.out.add('p', 'x');
    await s.click();
    assert.ok(!/Older output/.test(s.note.textContent));
    s.terms[0].lines = SCROLLBACK + 32;
    await s.pass();
    assert.match(s.note.textContent, /read only.*Older output is no longer kept/);
  });

  await test('opened while a read for the state alone is under way, it still shows all of it', async () => {
    const s = setup();
    s.out.add('p', 'history');
    const first = s.view.refresh();
    s.button.on.click();
    await first;
    await settle();
    assert.equal(s.terms.length, 0);
    await s.pass();
    assert.deepEqual([s.terms.length, s.terms[0].size.cols, s.terms[0].screen], [1, 120, 'history']);
  });

  await test('each state but running and off has its own words', async () => {
    const s = setup();
    await s.click();
    for (const state of [...STATES, 'unknown'].filter((x) => x !== 'running' && x !== 'off')) {
      s.state = state;
      await s.pass();
      assert.ok(SAYS[state], state);
      assert.equal(s.note.textContent, SAYS[state]);
    }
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
    await s.view.refresh();
    assert.equal(s.wrap.hidden, false); // not taken for a pane that is off
    await s.click();
    assert.match(s.note.textContent, /can't be shown/);
    await s.pass();
    assert.deepEqual(s.logs, ['[composer] REFUSED: the raw terminal could not be shown (read-failed: Error)\n']);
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
    assert.deepEqual(s.logs, ['[composer] the raw terminal lost its place and is read again from the start\n']);
  });

  await test('a terminal that cannot be made is shown and logged by its kind only', async () => {
    const s = setup({ noTerminal: true });
    s.out.add('p', 'x');
    await s.click();
    assert.match(s.note.textContent, /can't be shown/);
    assert.deepEqual(s.logs, ['[composer] REFUSED: the raw terminal could not be shown (terminal-not-made: TypeError)\n']);
    assert.equal(s.box.hidden, true);
  });

  await test('a terminal that fails as it opens is taken away before the next try', async () => {
    const s = setup({ openThrows: true });
    await s.click();
    await s.pass();
    assert.deepEqual([s.terms.map((t) => t.disposed), s.box.children[0].children.length, s.logs.length], [[true, true], 0, 1]);
    assert.match(s.logs[0], /terminal-not-made: RangeError/);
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
    s.out.add('p', 'picked');
    await s.click();
    const [t] = s.terms;
    let stopped = 0;
    const key = (code, ctrlKey) => t.key({ type: 'keydown', code, ctrlKey, preventDefault: () => { stopped += 1; } });
    assert.deepEqual([key('Tab', false), key('KeyA', false), key('KeyC', true), stopped, s.copied], [false, false, false, 0, []]);
    t.selection = 'picked';
    assert.equal(key('KeyC', true), false);
    assert.deepEqual([stopped, s.copied], [1, ['picked']]);
    await settle();
    assert.ok(!/Not copied/.test(s.note.textContent));
    s.copyOk = false;
    key('KeyC', true);
    await settle();
    await s.click();
    await s.click();
    assert.match(s.note.textContent, /read only/); // closed and opened again: the note is the terminal's own
    assert.deepEqual([t.csi.id, t.csi.f([3]), t.csi.f([2]), t.csi.f([])], [{ final: 'J' }, true, false, false]);
    key('KeyC', true);
    await settle();
    assert.match(s.note.textContent, /Not copied/);
    await s.pass();
    assert.match(s.note.textContent, /Not copied/); // the next read doesn't wipe it at once
    for (let i = 0; i < 8; i++) await s.pass();
    assert.match(s.note.textContent, /read only/);
  });

  await test('app.js makes it read only: input off, no input handler, no link opens', async () => {
    const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const fn = /\nfunction startComposerTerminal\(\) \{\n[\s\S]*?\n\}\n/.exec(app)[0];
    assert.match(fn, /disableStdin: true/);
    assert.match(fn, /linkHandler: \{ activate: \(\) => \{\} \}/);
    assert.ok(!/onData|ptyWrite|WebLinksAddon/.test(fn));
    assert.ok(!/onData|ptyWrite/.test(createComposerTerminal.toString()));
    assert.equal(app.split('startComposerTerminal()').length, 3);
    assert.match(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), /<script src="composer-terminal\.js"><\/script>/);
  });

  console.log(`composer-terminal: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
