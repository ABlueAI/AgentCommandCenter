'use strict';
// Run: node app/renderer/left-running.test.js
// The list of agents a reload left running (left-running.js): what it says, that Stop and Stop all
// close each through the kill boundary the app passes in (cc.ptyKill), that Keep them running leaves
// them and says so, and that a failed ask is said in Logs. The real reload, in the real window, is
// checked by app/e2e/menu-keys.js.

const L = require('./left-running');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

// A small stand-in for the page: elements with children, text, classes, attributes and clicks.
function fakeDoc() {
  const make = (tag) => {
    const e = {
      tagName: tag.toUpperCase(), children: [], parentNode: null, className: '', id: '', type: '', disabled: false,
      attrs: {}, listeners: {}, focused: false, _text: '',
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); this.children = []; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
      click() { for (const fn of this.listeners.click || []) fn(); },
      focus() { this.focused = true; },
      classList: null,
      querySelector(sel) { return all(this).find((x) => x.className.split(' ').includes(sel.replace(/^\./, ''))) || null; },
    };
    e.classList = { add: (c) => { e.className = `${e.className} ${c}`.trim(); }, contains: (c) => e.className.split(' ').includes(c) };
    return e;
  };
  const all = (root) => root.children.flatMap((c) => [c, ...all(c)]);
  const body = make('body');
  return { body, createElement: make, find: (cls) => all(body).filter((x) => x.className.split(' ').includes(cls)) };
}

const NAMES = { pty3: 'Builder · alpha-task', pty4: 'shell', pty7: 'codex · beta' };
function setup(answer, opts) {
  const doc = fakeDoc();
  const kills = [], logs = [];
  const pending = [];
  const lr = L.createLeftRunning({
    doc,
    names: () => NAMES,
    later: (fn, ms) => pending.push([fn, ms]),
    list: () => { const a = typeof answer === 'function' ? answer() : answer; return a instanceof Error ? Promise.reject(a) : Promise.resolve(a); },
    kill: (id) => { if (opts && opts.killThrows === id) throw new Error('gone'); kills.push(id); },
    log: (l) => logs.push(l),
  });
  return { doc, lr, kills, logs, pending };
}

const PANES = [{ id: 'pty3', apps: false }, { id: 'pty4', apps: false }, { id: 'pty7', apps: false }];

(async () => {
  process.stdout.write('\nwhat a pane is called\n');
  eq(L.describePane({ id: 'pty3' }, 'Builder · alpha-task'), 'Builder · alpha-task', 'the name the page noted');
  eq(L.describePane({ id: 'pty3' }, 'a\u001b[31mb'), 'a[31mb', 'control characters are dropped from a noted name');
  eq(L.describePane({ id: 'pty9', apps: true }, ''), 'Apps pane (pty9)', 'an apps pane with no note');
  eq(L.describePane({ id: 'pty4' }), 'An agent (pty4)', 'a pane with no note is named by its number');
  eq(L.heading(1), '1 agent is still running from before Mako\'s page reloaded', 'one');
  eq(L.heading(3), '3 agents are still running from before Mako\'s page reloaded', 'several');

  process.stdout.write('\nthe page\'s notes of pane names\n');
  {
    const store = new Map();
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
    const logs = [];
    const n = L.createPaneNotes(storage, (l) => logs.push(l));
    eq(n.read(), {}, 'nothing noted yet');
    assert(n.note('pty1', 'shell') && n.note('pty2', 'Builder · alpha-task'), 'two names are noted');
    assert(!n.note('../x', 'x') && !n.note('pty3', '   '), 'a bad id or an empty name is not noted');
    eq(n.read(), { pty1: 'shell', pty2: 'Builder · alpha-task' }, 'both are read back');
    n.forget('pty1');
    eq(n.read(), { pty2: 'Builder · alpha-task' }, 'a closed pane is forgotten');
    n.note('pty5', 'codex · beta');
    n.keepOnly(['pty5']);
    eq(n.read(), { pty5: 'codex · beta' }, 'keepOnly drops panes no longer live');
    for (let i = 10; i < 260; i++) n.note(`pty${i}`, `pane ${i}`);
    const kept = Object.keys(n.read());
    assert(kept.length === 200 && kept.includes('pty259') && !kept.includes('pty5'), 'at most 200 names are kept, the newest');
    store.set(L.NOTES_KEY, '{not json');
    eq(n.read(), {}, 'unreadable notes read as none');
    assert(logs.some((l) => /unreadable/.test(l)), 'and that is said in Logs');
    store.set(L.NOTES_KEY, JSON.stringify({ pty1: 'ok', __proto__x: 'no', pty2: 5 }));
    eq(n.read(), { pty1: 'ok' }, 'only pane ids with a text name are read');
    const broken = L.createPaneNotes({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } }, (l) => logs.push(l));
    eq(broken.read(), {}, 'storage that can\'t be read gives no names');
    assert(!broken.note('pty1', 'x'), 'a note that can\'t be written says false');
    assert(logs.some((l) => /couldn't read the pane names noted.*denied/.test(l)), 'a failed read is said in Logs');
  }

  process.stdout.write('\nnothing left running\n');
  {
    const { doc, lr, logs } = setup({ ok: true, panes: [] });
    eq(await lr.show(), { shown: 0, error: false, ids: [] }, 'no box');
    eq(doc.body.children.length, 0, 'nothing is added to the page');
    eq(logs, [], 'nothing is logged');
  }

  process.stdout.write('\nthree left running: Stop one, then Stop all\n');
  {
    const { doc, lr, kills, logs } = setup({ ok: true, panes: PANES });
    eq(await lr.show(), { shown: 3, error: false, ids: ['pty3', 'pty4', 'pty7'] }, 'three are shown');
    const box = doc.body.children[0];
    assert(box && box.id === 'leftRunning' && box.getAttribute('role') === 'alertdialog', 'one box, an alert dialog');
    assert(box.textContent.includes('3 agents are still running') && box.textContent.includes('Pause all'), 'it says how many and why they matter');
    assert(box.textContent.includes('Builder · alpha-task') && box.textContent.includes('codex · beta'), 'each is named as the page noted it');
    const rows = doc.find('left-running-row');
    eq(rows.map((r) => r.getAttribute('data-pane')), ['pty3', 'pty4', 'pty7'], 'one row per pane, in main\'s order');
    assert(doc.find('left-running-stop-all')[0].focused, 'the keyboard starts on Stop all');
    rows[1].querySelector('.left-running-stop').click();
    eq(kills, ['pty4'], 'Stop closes that pane only');
    assert(rows[1].classList.contains('left-running-stopped') && rows[1].querySelector('.left-running-stop').disabled, 'its row is marked stopped');
    rows[1].querySelector('.left-running-stop').click();
    eq(kills, ['pty4'], 'a second click on a stopped pane sends nothing');
    doc.find('left-running-stop-all')[0].click();
    eq(kills, ['pty4', 'pty3', 'pty7'], 'Stop all closes the rest, each once');
    eq(doc.body.children.length, 0, 'the box goes once every one is stopped');
    assert(logs.filter((l) => l.startsWith('[left running] asked main to stop')).length === 3, 'each stop is in Logs, as a request to main');
  }

  process.stdout.write('\nmain is asked again once all are stopped\n');
  {
    let answer = { ok: true, panes: PANES.slice(0, 2) };
    const { doc, lr, logs, pending } = setup(() => answer);
    await lr.show();
    doc.find('left-running-stop-all')[0].click();
    eq(pending.length, 1, 'one check is scheduled once every row is stopped');
    eq(pending[0][1], 3000, 'three seconds later');
    answer = { ok: true, panes: [PANES[1]] };
    await pending[0][0]();
    await new Promise((r) => setImmediate(r));
    const rows = doc.find('left-running-row');
    eq(rows.map((r) => r.getAttribute('data-pane')), ['pty4'], 'a pane main still runs is listed again, with its Stop');
    assert(logs.some((l) => /main still runs shell; it is listed again/.test(l)), 'and Logs says so');
  }
  {
    const { lr, logs } = setup({ ok: true, panes: [] });
    eq(await lr.checkStopped([{ id: 'pty3' }]), { relisted: 0, error: false }, 'none still running: nothing is listed');
    assert(logs.some((l) => /main confirms 1 agent\(s\) stopped/.test(l)), 'and main\'s word is in Logs');
  }
  {
    const { lr, logs } = setup(new Error('gone'));
    eq(await lr.checkStopped([{ id: 'pty3' }]), { relisted: 0, error: true }, 'a check that fails is an error');
    assert(logs.some((l) => /couldn't check with main that the agents stopped: gone/.test(l)), 'said in Logs');
  }

  process.stdout.write('\nkeep them running\n');
  {
    const { doc, lr, kills, logs } = setup({ ok: true, panes: PANES.slice(0, 2) });
    await lr.show();
    doc.find('left-running-hide')[0].click();
    eq(kills, [], 'nothing is stopped');
    eq(doc.body.children.length, 0, 'the box goes');
    assert(logs.some((l) => /2 agent\(s\) left running with no pane/.test(l)), 'Logs says they are still running');
  }

  process.stdout.write('\na stop that fails\n');
  {
    const { doc, lr, kills, logs } = setup({ ok: true, panes: PANES.slice(0, 1) }, { killThrows: 'pty3' });
    await lr.show();
    doc.find('left-running-stop')[0].click();
    eq(kills, [], 'nothing was closed');
    assert(logs.some((l) => /couldn't stop Builder · alpha-task: gone/.test(l)), 'the failure is in Logs');
    eq(doc.body.children.length, 1, 'the box stays, so it can be tried again');
  }

  process.stdout.write('\nan ask that fails\n');
  {
    const { doc, lr, logs } = setup(new Error('No handler registered'));
    eq(await lr.show(), { shown: 0, error: true }, 'a rejected ask is an error');
    assert(logs.some((l) => /couldn't ask main.*No handler registered/.test(l)), 'and is said in Logs');
    eq(doc.body.children.length, 0, 'no box');
  }
  {
    const { lr, logs } = setup({ ok: false, error: 'untrusted-sender' });
    eq(await lr.show(), { shown: 0, error: true }, 'a refused ask is an error');
    assert(logs.some((l) => /didn't list .*untrusted-sender/.test(l)), 'with main\'s reason in Logs');
  }
  {
    const { doc, lr } = setup({ ok: true, panes: [{ id: '../x' }, null, { id: 'pty2' }] });
    eq(await lr.show(), { shown: 1, error: false, ids: ['pty2'] }, 'an id that isn\'t a pane id is left out');
    assert(doc.body.textContent.includes('An agent (pty2)'), 'a pane with no noted name is named by its number');
  }

  process.stdout.write(`\nleft-running: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
