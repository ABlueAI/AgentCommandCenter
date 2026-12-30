'use strict';
// Run: node app/pane-copy-app-integration.test.js   (npm test runs it; Linux: under xvfb-run -a)
//
// S74: text selected in a pane whose program has taken the mouse, as Claude Code does, can be copied.
// xterm reports the mouse to such a program, and each report clears the selection. The running app is
// used: + Shell opens a pane, the switches Claude Code sends are written into its terminal (so the
// check doesn't depend on what Windows' console passes on), and the mouse and keys are real. What the
// terminal sends to the program is kept, and so is the clipboard, which a stand-in replaces: nobody's
// own is read or changed. The fixed part is renderer/tts-selection.js.
//
// The planted run takes the fix's listeners away: the selection must be lost, or this proves nothing.
//
// Not covered: a real Claude Code, which also marks a drag itself, and whether Windows' console hands
// Claude Code's mouse switches to Mako.

const fs = require('fs');
const path = require('path');
const { runScenario } = require('./e2e/cut-checks.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('pane-copy-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

const isWindows = process.platform === 'win32';
const WORDS = 'COPYTHESEWORDSPLEASE';
const MARK = 'made-up clipboard';
const FRAME = `\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[Hfirst line\r\n${WORDS} tail\r\nlast line`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

/* global terms */
async function openPane(m, planted) {
  const { page } = m;
  await page.evaluate((bare) => {
    const api = window.ccTTSSelection;
    const real = window.makoRealFallback || (window.makoRealFallback = api.installMouseTrackingSelectionFallback);
    api.installMouseTrackingSelectionFallback = bare ? () => ({ dispose() {} }) : real;
  }, planted);
  const before = await page.evaluate(() => terms.size);
  await page.click('.tab[data-tab="terminals"]');
  await page.click('#newTermShell');
  await m.waitFor((n) => {
    const t = [...terms.values()][n];
    if (!t) return false;
    const b = t.term.buffer.active;
    return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).some((l) => /^PS .*>/.test(l));
  }, before, 'the prompt', 45000);
  await page.evaluate((n) => [...terms.values()][n].term.focus(), before);
  // The program now waits, so it draws nothing over the text.
  if (isWindows) await page.keyboard.type('while ($true) { Start-Sleep 60 }');
  await page.keyboard.press('Enter');
  const shown = () => page.evaluate((n) => { const b = [...terms.values()][n].term.buffer.active; return `${b.cursorX},${b.cursorY} ${Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join('\n')}`; }, before);
  // Written over too early, the shell's echo would land in the frame: wait until it has been still for a second.
  let last = await shown();
  for (let still = 0, tries = 0; still < 5; tries++) {
    if (tries > 100) throw new Error('the pane never came to rest');
    await sleep(200);
    const now = await shown();
    still = now === last ? still + 1 : 0;
    last = now;
  }
  await page.evaluate(([n, frame]) => new Promise((done) => {
    const { term } = window.makoPane = [...terms.values()][n];
    window.makoSent = '';
    term.onData((d) => { window.makoSent += d; });
    term.write(frame, done);
  }), [before, FRAME]);
}

function toolsFor(m) {
  const { page } = m;
  const at = (word, along) => page.evaluate(([w, n]) => {
    const { term } = window.makoPane; const b = term.buffer.active;
    let y = -1, x = -1;
    for (let i = 0; i < term.rows && y < 0; i++) { x = b.getLine(b.viewportY + i).translateToString(true).indexOf(w); if (x >= 0) y = i; }
    if (y < 0) throw new Error(`"${w}" is not on the pane's screen`);
    const r = term.element.querySelector('.xterm-screen').getBoundingClientRect();
    return { x: r.left + (x + n + 0.5) * r.width / term.cols, y: r.top + (y + 0.5) * r.height / term.rows };
  }, [word, along]);
  const t = {
    selected: () => page.evaluate(() => window.makoPane.term.getSelection()),
    mode: () => page.evaluate(() => window.makoPane.term.modes.mouseTrackingMode),
    active: () => page.evaluate(() => document.activeElement === window.makoPane.term.textarea),
    // What the terminal sent to the program since the last call.
    sent: () => page.evaluate(() => { const s = window.makoSent; window.makoSent = ''; return s; }),
    clipboard: () => m.app.evaluate(() => globalThis.makoClip.text),
    setClipboard: (text) => m.app.evaluate((_e, v) => { globalThis.makoClip.text = v; }, text),
    async hover(word, along) { const p = await at(word, along); await page.mouse.move(p.x - 3, p.y); await page.mouse.move(p.x, p.y); await sleep(150); },
    async drag(shift, to) {
      const a = await at(WORDS, 0), b = await at(to || WORDS, 7);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2 + 2, a.y); await page.mouse.move(b.x + 2, b.y); await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      await sleep(200);
      return t.selected();
    },
    async click(word, along, button) { const p = await at(word, along); await page.mouse.click(p.x, p.y, { button }); await sleep(300); },
    async wheel(word) { const p = await at(word, 1); await page.mouse.move(p.x, p.y); await page.mouse.wheel(0, 240); await sleep(300); },
    async key(k) { await page.keyboard.press(k); await sleep(300); },
  };
  return t;
}

const REPORT = /\x1b\[<\d+;\d+;\d+[Mm]/;

async function run(ctx) {
  if (!isWindows) {
    const shim = path.join(ctx.paths.bin, 'powershell.exe');
    fs.writeFileSync(shim, '#!/bin/sh\necho "PS stand-in>"; exec cat >/dev/null\n');
    fs.chmodSync(shim, 0o755);
  }
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
  const m = await ctx.launch();
  await m.app.evaluate(({ clipboard }) => {
    const c = globalThis.makoClip = { text: '' };
    clipboard.readText = () => c.text;
    clipboard.writeText = (text) => { c.text = String(text); };
  });
  const t = toolsFor(m);

  await openPane(m, false);
  assert(await t.mode() === 'any', 'the pane\'s program has taken the mouse');
  for (const [name, shift] of [['a drag', false], ['Shift and a drag', true]]) {
    const picked = await t.drag(shift);
    assert(picked.length >= 6 && WORDS.startsWith(picked), `${name} selects the words (${JSON.stringify(picked)})`);
    await t.sent();
    await t.hover('last line', 2);
    assert(await t.selected() === picked, `${name}: the selection stays when the mouse moves on (${JSON.stringify(await t.selected())})`);
    assert(await t.sent() === '', `${name}: and that movement is not sent to the program`);

    await t.setClipboard(MARK);
    await m.page.evaluate(() => document.activeElement.blur());
    await t.click(WORDS, 3, 'right');
    assert(await t.clipboard() === picked, `${name}: a right-click copies it (${JSON.stringify(await t.clipboard())})`);
    const after = await t.sent();
    assert(!after.includes(MARK), `${name}: and pastes nothing into the program (${JSON.stringify(after)})`);
    assert(await t.active(), `${name}: and the pane has the keyboard, as after any click in it`);

    const again = await t.drag(shift);
    await t.hover('first line', 2);
    await t.setClipboard(MARK);
    await t.sent();
    await t.key('Control+c');
    assert(again === picked && await t.clipboard() === picked, `${name}: Ctrl+C copies it too (${JSON.stringify(await t.clipboard())})`);
    assert(!(await t.sent()).includes('\x03'), `${name}: and the program gets no Ctrl+C`);
  }

  // A right press alone, not yet let go, must not take the keyboard from the pane.
  await t.drag(false);
  await t.hover(WORDS, 3);
  await m.page.mouse.down({ button: 'right' });
  assert(await t.active(), 'a right press on the selection leaves the pane the keyboard');
  await m.page.mouse.up({ button: 'right' });
  await sleep(300);

  // The program still gets the mouse whenever nothing is selected.
  await t.sent();
  await t.hover('last line', 4);
  assert(REPORT.test(await t.sent()), 'with nothing selected, a movement reaches the program');
  await t.click('last line', 1, 'left');
  assert(REPORT.test(await t.sent()) && await t.selected() === '', 'a plain click reaches the program and selects nothing');
  // The program redraws, and the marked words are gone: a marking is still no reason to paste or interrupt.
  // Two rows are marked, and written over with spaces: xterm then gives spaces and a line end, not nothing.
  for (const [name, act] of [['a right-click', () => t.click('first line', 2, 'right')], ['Ctrl+C', () => t.key('Control+c')]]) {
    const was = await t.drag(true, 'last line');
    await m.page.evaluate(() => new Promise((done) => window.makoPane.term.write(`\x1b[2;1H${' '.repeat(40)}\x1b[3;1H${' '.repeat(40)}`, done)));
    await t.setClipboard(MARK);
    await t.sent();
    await act();
    const got = await t.sent();
    assert(/PLEASE tail\s+last/.test(was) && got === '' && await t.clipboard() === MARK, `redrawn away: ${name} sends nothing and leaves the clipboard (${JSON.stringify(got)})`);
    assert(await m.page.evaluate(() => !window.makoPane.term.hasSelection()), `redrawn away: and ${name} ends the marking`);
    await m.page.evaluate((w) => new Promise((done) => window.makoPane.term.write(`\x1b[2;1H${w} tail\x1b[3;1Hlast line`, done)), WORDS);
  }

  assert((await t.drag(true)).length >= 6, 'text is selected again');
  await t.sent();
  await t.click('last line', 1, 'left');
  assert(REPORT.test(await t.sent()) && await t.selected() === '', 'with text selected, a left click ends the selection and reaches the program');
  assert((await t.drag(true)).length >= 6, 'and again');
  await t.sent();
  await t.wheel(WORDS);
  assert(REPORT.test(await t.sent()) && await t.selected() === '', 'with text selected, the wheel ends the selection and reaches the program');
  assert((await t.drag(true)).length >= 6, 'and once more');
  await t.sent();
  await t.key('k');
  assert((await t.sent()).includes('k') && await t.selected() === '', 'with text selected, a key ends the selection and reaches the program');
  await t.setClipboard('one line');
  await t.sent();
  await t.click('last line', 1, 'right');
  assert((await t.sent()).includes('one line'), 'with nothing selected, a right-click still pastes');
  await t.key('Control+c');
  assert((await t.sent()).includes('\x03'), 'and Ctrl+C still reaches the program');

  await openPane(m, true);
  const held = await t.drag(true);
  await t.hover('last line', 2);
  assert(held.length >= 6 && await t.selected() === '', `planted: without the fix the selection is lost at the first movement (${JSON.stringify(await t.selected())})`);
  ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
}

runScenario({ id: 'pane-copy', steps: [], rows: ['S74'], title: 'text selected in a pane whose program took the mouse can be copied', run }, { artifactsDir: null, keep: false })
  .then((r) => {
    assert(!r.error && !r.skipped && r.checks.length > 0 && r.checks.every((x) => x.ok), `the running app did every step (${r.error || r.checks.filter((x) => !x.ok).map((x) => `${x.label}: ${x.detail}`).join('; ') || 'no fault'})`);
  }, (e) => assert(false, `the scenario ran (${e && e.stack})`))
  .then(() => {
    process.stdout.write(`\npane-copy-app-integration: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  });
