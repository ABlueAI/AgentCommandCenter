'use strict';
// Run: node app/renderer/new-agent-keys.test.js
// S100 part (c): what Enter does in the New agent window. The real page: app/new-agent-window-app-integration.test.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async () => {
    try { await run(); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`new-agent-keys: ${passed} passed, ${failed} failed\n`));

// The two functions as app.js has them; it exports nothing.
const source = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const part = source.split('// ---- S100 (c): Enter in the New Agent window ----')[1].split('// ---- end of S100 (c) ----')[0];
const { createNewAgentKeys, enterMeans } = new Function(`${part}\nreturn { createNewAgentKeys, enterMeans };`)();

const el = (tagName, ...classes) => ({ tagName, classList: { contains: (c) => classes.includes(c) }, setAttribute(k, v) { this[k] = v; } });
const enter = (over = {}) => ({ key: 'Enter', prevented: false, preventDefault() { this.prevented = true; }, ...over });

test('Enter starts from a text box, a tick box, the empty space and the role already chosen', () => {
  for (const t of [el('INPUT'), el('DIV'), el('BUTTON', 'choice', 'active')]) assert.equal(enterMeans(enter(), t, true), 'start');
  assert.equal(enterMeans(enter(), el('BODY'), false), 'start');
});

test('Enter is left to the control everywhere it already means something', () => {
  for (const t of [el('TEXTAREA'), el('SELECT'), el('SUMMARY'), el('BUTTON'), el('BUTTON', 'choice')]) assert.equal(enterMeans(enter(), t, true), 'leave');
  assert.equal(enterMeans(enter(), el('INPUT'), false), 'leave', 'a box outside the window, such as Ctrl K');
});

test('a held Enter, one that picks a word in an input method, and one with another key never start', () => {
  for (const over of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { defaultPrevented: true }, { key: ' ' }]) {
    assert.equal(enterMeans(enter(over), el('INPUT'), true), 'leave', JSON.stringify(over));
  }
});

function keys(start) {
  const box = el('INPUT');
  const choices = [el('BUTTON', 'choice', 'active'), el('BUTTON', 'choice')];
  const s = { open: true, box, choices };
  s.keys = createNewAgentKeys({ modal: { contains: (n) => n === box, querySelectorAll: () => choices }, isOpen: () => s.open, start });
  s.press = () => { const e = enter({ target: box }); s.keys.onKeydown(e); return e; };
  return s;
}

test('a second Enter while the first start is still being checked starts nothing more', async () => {
  let starts = 0;
  let done;
  const s = keys(() => { starts++; return new Promise((r) => { done = r; }); });
  s.press(); assert.equal(s.press().prevented, true);
  assert.equal(starts, 1);
  done(); await new Promise(setImmediate);
  s.press();
  assert.equal(starts, 2, 'after a refusal the next Enter tries again');
});

test('a start that is still running never blocks Enter in the next opening', () => {
  let starts = 0;
  const s = keys(() => { starts++; return new Promise(() => {}); });
  s.press();
  s.open = false; assert.equal(s.press().prevented, false, 'a closed window takes no key');
  s.open = true; s.keys.opened(); s.press();
  assert.equal(starts, 2);
});

test('a start that throws shows its error and frees the key', () => {
  let starts = 0;
  const s = keys(() => { starts++; throw new Error('refused'); });
  assert.throws(() => s.press(), /refused/);
  assert.throws(() => s.press(), /refused/);
  assert.equal(starts, 2);
});

test('the chosen row is announced as chosen', () => {
  const s = keys(() => {});
  s.keys.opened();
  assert.deepEqual(s.choices.map((c) => c['aria-pressed']), ['true', 'false']);
});
