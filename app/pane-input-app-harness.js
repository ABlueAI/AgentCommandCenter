// S74: what a terminal pane does with a long paste, a right-click, and output that arrives while
// Blue is on another tab. APPLICATION harness: real Electron, real preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js` and
// xterm by real key presses and mouse clicks, the way `brain-app-harness.js` does: only main is
// replaced. The clipboard goes through the real `clipboard-ipc.js` over a stand-in clipboard held in
// this process, so nobody's own clipboard is read or changed. The shell's paste question is
// answered by a stand-in for `window.confirm`, because the real one is a Windows dialog. Every
// `pty-write` is recorded where main would receive it, and measured against main's own size limit
// (read from main.js).
//
// Output is one JSON document on stdout; `pane-input-app-integration.test.js` reads it. It holds
// sizes and yes-or-no facts, never the pasted text.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createClipboardIpcHandlers, CLIPBOARD_CHAR_LIMIT } = require('./clipboard-ipc');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
// Software WebGL (SwiftShader), so xterm's own WebGL renderer draws on CI machines with no GPU.
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const INDEX_FILE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD_FILE = path.join(__dirname, 'preload.js');
const STEP_TIMEOUT_MS = 30000;
const LINES = 3000; // under the pane's 5,000 lines of scrollback, so every one must still be there

const limitMatch = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').match(/^const MAX_PTY_WRITE_BYTES = (\d+) \* (\d+);/m);
if (!limitMatch) { process.stderr.write('[pane-input] main.js has no MAX_PTY_WRITE_BYTES line\n'); process.exit(1); }
const MAX_BYTES = Number(limitMatch[1]) * Number(limitMatch[2]);

let paneSequence = 0;
let writes = [];
const refusals = [];
const remote = [];
const consoleErrors = [];
const clip = { text: '', writes: 0, reads: 0 };
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function progress(line) { process.stderr.write(`[pane-input] ${line}\n`); }
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await fn()) return true; await sleep(25); } return false; }
// Waits for something to arrive, then a little longer, so a second copy of it would be seen too.
async function settled(fn) { const ok = await until(fn); await sleep(400); return ok; }

const PRELUDE = `(() => {
  window.__p = {
    pane: (id) => terms.get(id),
    body: (id) => terms.get(id).term.element,
    lines(id) { const b = terms.get(id).term.buffer.active; const out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out; },
    screen(id) { const b = terms.get(id).term.buffer.active; const out = []; for (let i = 0; i < terms.get(id).term.rows; i++) { const l = b.getLine(b.viewportY + i); out.push(l ? l.translateToString(true) : ''); } return out; },
    rect(id) { const r = terms.get(id).term.element.getBoundingClientRect(); return { x: Math.ceil(r.left), y: Math.ceil(r.top), width: Math.floor(r.width), height: Math.floor(r.height) }; },
    log() { const n = document.getElementById('logView'); return n ? n.textContent : ''; },
  };
  return true;
})();`;

function key(keyCode, modifiers) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}
function mouse(at, button, clickCount) {
  win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button, clickCount });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button, clickCount });
}
async function clickOn(selector) {
  const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  if (!at) throw new Error(`nothing matches ${selector}`);
  mouse(at, 'left', 1);
}
// The middle of a cell of the pane's screen (row and column from 0).
async function cell(id, col, row) {
  return run(`(() => { const t = window.__p.pane(${JSON.stringify(id)}).term; const r = t.element.querySelector('.xterm-screen').getBoundingClientRect(); return { x: Math.round(r.left + (${col} + 0.5) * r.width / t.cols), y: Math.round(r.top + (${row} + 0.5) * r.height / t.rows) }; })()`);
}
async function output(id, data) {
  win.webContents.send('pty-data', { id, data });
  await sleep(150);
}
async function openPane(opts) {
  const id = await run(`openInAppTerminal(${JSON.stringify(opts)})`);
  if (!id) throw new Error('no pane was opened');
  if (!await until(() => run(`(() => { const p = window.__p.pane(${JSON.stringify(id)}); return !!p && p.ptyState === 'running' && !p.term.options.disableStdin; })()`))) throw new Error(`pane ${id} never ran`);
  return id;
}
async function focusPane(id) {
  mouse(await cell(id, 2, 1), 'left', 1);
  if (!await until(() => run(`document.activeElement === window.__p.pane(${JSON.stringify(id)}).term.textarea`))) throw new Error(`pane ${id} did not take the focus`);
}

// Facts about what main received, never the text itself.
function received(id, want) {
  const mine = writes.filter((w) => w.id === id).map((w) => w.data);
  const lone = (s) => { const a = s.charCodeAt(0), z = s.charCodeAt(s.length - 1); return (a >= 0xdc00 && a <= 0xdfff) || (z >= 0xd800 && z <= 0xdbff); };
  return {
    writes: mine.length,
    exact: mine.join('') === want,
    units: mine.join('').length, wantUnits: want.length,
    // What a program reads: each write turned into bytes on its own, as main does.
    exactBytes: Buffer.concat(mine.map((s) => Buffer.from(s, 'utf8'))).equals(Buffer.from(want, 'utf8')),
    tooLarge: mine.filter((s) => Buffer.byteLength(s, 'utf8') > MAX_BYTES).length,
    brokenPairs: mine.filter((s) => s && lone(s)).length,
    otherPanes: writes.filter((w) => w.id !== id).length,
  };
}

// Several pages of text: accents, box lines and emoji, with Windows line ends. Every line has another
// length, so wherever the text is cut, some cuts fall inside an emoji.
function longText(target) {
  const out = [];
  let units = 0;
  for (let i = 0; units < target; i++) {
    const line = `line ${i}: ${'x'.repeat(i % 7)}${'\u{1F988}'.repeat(20 + (i % 11))} café ── end`;
    out.push(line);
    units += line.length + 2;
  }
  return out.join('\r\n');
}
const START = '\x1b[200~', END = '\x1b[201~';
const asTyped = (text) => text.replace(/\r\n/g, '\r');

async function scenarioLongPaste() {
  const out = {};
  const id = await openPane({ cli: 'claude', title: 'Long paste' });
  await output(id, '\x1b[?2004hready\r\n'); // as Claude Code does: ask for a paste in one marked piece
  const text = longText(200000);
  const want = START + asTyped(text) + END;
  const piece = await run('PTY_WRITE_CHUNK_UNITS'); // app.js's own piece size
  out.piece = piece;
  out.cutsInsideEmoji = 0;
  for (let at = piece; at < want.length; at += piece) { const c = want.charCodeAt(at - 1); if (c >= 0xd800 && c <= 0xdbff) out.cutsInsideEmoji++; }

  clip.text = text; clip.reads = 0; writes = [];
  await focusPane(id);
  key('V', ['control']);
  await settled(() => writes.reduce((n, w) => n + w.data.length, 0) >= want.length);
  out.claude = { ...received(id, want), reads: clip.reads };

  // The planted faults: the same paste with Mako's splitting replaced.
  const plant = async (source) => {
    await run(`(() => { window.__real = window.__real || ptyWriteChunked; ptyWriteChunked = ${source}; return true; })()`);
    writes = [];
    key('V', ['control']);
    await settled(() => writes.reduce((n, w) => n + w.data.length, 0) >= want.length);
    const got = received(id, want);
    await run('(() => { ptyWriteChunked = window.__real; return true; })()');
    return got;
  };
  out.plantedWhole = await plant('(p, d) => cc.ptyWrite(p, d)');
  out.plantedCut = await plant('(p, d) => { for (let i = 0; i < d.length; i += PTY_WRITE_CHUNK_UNITS) cc.ptyWrite(p, d.slice(i, i + PTY_WRITE_CHUNK_UNITS)); }');
  out.plantedTwice = await plant('(p, d) => { window.__real(p, d); window.__real(p, d); }');

  // One character over the limit: refused in Logs, and the pane gets nothing.
  clip.text = 'y'.repeat(CLIPBOARD_CHAR_LIMIT + 1); writes = [];
  key('V', ['control']);
  out.overLimitSaid = await until(() => run(`/clipboard ${id}\\] read FAILED: clipboard-content-exceeds-limit/.test(window.__p.log())`));
  out.overLimitWrites = writes.length;
  // And the pane still takes the next, ordinary paste.
  clip.text = 'after'; writes = [];
  key('V', ['control']);
  await settled(() => writes.length > 0);
  out.afterOverLimit = received(id, `${START}after${END}`);
  return out;
}

async function scenarioShellPaste() {
  const out = {};
  const id = await openPane({});
  await output(id, 'PS> ');
  const text = longText(60000);
  await run('(() => { window.__asked = 0; window.__answer = false; window.confirm = () => { window.__asked += 1; return window.__answer; }; return true; })()');
  clip.text = text; writes = [];
  await focusPane(id);
  key('V', ['control']);
  out.cancelSaid = await until(() => run(`/clipboard ${id}\\] Paste refused: multiline paste cancelled/.test(window.__p.log())`));
  await sleep(300);
  out.cancelled = { asked: await run('window.__asked'), writes: writes.length };
  await run('(() => { window.__answer = true; return true; })()');
  key('V', ['control']);
  const want = asTyped(text);
  await settled(() => writes.reduce((n, w) => n + w.data.length, 0) >= want.length);
  out.accepted = { asked: await run('window.__asked'), ...received(id, want) };
  return out;
}

async function scenarioRightClick() {
  const out = {};
  const id = await openPane({ cli: 'claude', title: 'Right-click' });
  await output(id, '\x1b[?2004h\x1b[2J\x1b[Halpha bravo charlie\r\nsecond line\r\n');
  await focusPane(id);
  clip.text = 'before'; clip.writes = 0; writes = [];
  // Two quick clicks on a word select it, as in any terminal.
  const word = await cell(id, 8, 0);
  mouse(word, 'left', 1);
  mouse(word, 'left', 2);
  out.selected = await until(() => run(`window.__p.pane(${JSON.stringify(id)}).term.getSelection() === 'bravo'`));
  mouse(word, 'right', 1);
  await settled(() => clip.writes > 0);
  out.copy = { text: clip.text, writes: clip.writes, sent: writes.length, leftSelected: await run(`window.__p.pane(${JSON.stringify(id)}).term.getSelection()`) };
  // Nothing selected now: the same click pastes, once.
  writes = []; clip.reads = 0;
  mouse(word, 'right', 1);
  await settled(() => writes.length > 0);
  out.paste = { ...received(id, `${START}bravo${END}`), reads: clip.reads };
  return out;
}

// How much of the pane's picture is not its background: a pane that came back black has almost none.
async function inked(id) {
  const rect = await run(`window.__p.rect(${JSON.stringify(id)})`);
  const img = await win.webContents.capturePage(rect);
  if (img.isEmpty()) return null;
  const px = img.toBitmap();
  const count = new Map();
  for (let i = 0; i < px.length; i += 4) { const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; count.set(k, (count.get(k) || 0) + 1); }
  const total = px.length / 4;
  return Number((1 - Math.max(...count.values()) / total).toFixed(4));
}
// In front: the middle of the pane's own rectangle, on screen, belongs to that pane.
function inFront(id) {
  return run(`(() => { const e = window.__p.body(${JSON.stringify(id)}); const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.height > 50 && !!at && e.contains(at); })()`);
}
// Which of xterm's renderers draws the pane. app.js falls back from WebGL to the page's own rows
// without a word, and a picture drawn by the fallback says nothing about the one Blue sees.
function renderer(id) {
  return run(`(() => { const s = window.__p.body(${JSON.stringify(id)}).querySelector('.xterm-screen'); if (s.querySelector('.xterm-rows')) return 'page rows'; const live = Array.from(s.querySelectorAll('canvas')).some((c) => { const g = c.getContext('webgl2'); return !!g && !g.isContextLost(); }); return live ? 'webgl' : 'none'; })()`);
}
const rowText = (n, i) => `pane ${n + 1} row ${i} ${'#'.repeat(30 + (i % 20))}`;
async function scenarioHidden() {
  const out = { panes: [] };
  // The panes of the scenarios before this one are closed with their own ✕, one at a time (a pane
  // behind another in the dock is not in the page until it comes to the front).
  if (!await until(() => run(`(() => { const x = document.querySelector('.term-pane .term-head .x'); if (x) x.click(); return terms.size === 0; })()`))) throw new Error('the earlier panes did not close');
  // The second pane opens in front of the first, as a tab of the dock: the first is behind it, and
  // both are behind the brain tab. Each is measured while it is empty and in front.
  const ids = []; out.blankInk = [];
  for (const title of ['Busy one', 'Busy two']) {
    ids.push(await openPane({ cli: 'claude', title }));
    await sleep(300);
    out.blankInk.push(await inked(ids.at(-1)));
  }
  out.firstBehind = !(await inFront(ids[0])) && await inFront(ids[1]);
  await clickOn('#makoTab-brain');
  out.hidden = await until(() => run(`document.documentElement.getAttribute('data-mako-tab') === 'brain' `)) && !(await inFront(ids[0])) && !(await inFront(ids[1]));
  // Both print at once, in turns, as two working agents do.
  for (let from = 0; from < LINES; from += 50) {
    for (const [n, id] of ids.entries()) {
      let chunk = '';
      for (let i = from; i < from + 50; i++) chunk += `${rowText(n, i)}\r\n`;
      win.webContents.send('pty-data', { id, data: chunk });
    }
    await sleep(5);
  }
  const last = (n) => rowText(n, LINES - 1);
  out.arrivedHidden = await until(() => run(`${JSON.stringify(ids.map((id, n) => [id, last(n)]))}.every(([id, l]) => window.__p.lines(id).includes(l))`));
  out.stillHidden = await run(`document.documentElement.getAttribute('data-mako-tab') === 'brain'`);
  await clickOn('#makoTab-control');
  out.back = await until(() => inFront(ids[1]));
  // The pane in front first, then the one behind it, brought forward by a click on its own tab.
  for (const n of [1, 0]) {
    const id = ids[n];
    if (n === 0) {
      const tab = await run(`(() => { const all = document.querySelectorAll('.dv-tab'); if (all.length !== 2) return null; const t = all[0]; const r = t.getBoundingClientRect(); return { x: Math.round(r.left + 12), y: Math.round(r.top + r.height / 2) }; })()`);
      if (!tab) throw new Error('the dock does not show two tabs');
      mouse(tab, 'left', 1);
      out.broughtForward = await until(() => inFront(id));
    }
    await sleep(700);
    const lines = (await run(`window.__p.lines(${JSON.stringify(id)})`)).filter((l) => l !== '');
    const screen = await run(`window.__p.screen(${JSON.stringify(id)})`);
    out.panes[n] = {
      lines: lines.length, wrong: lines.filter((l, i) => l !== rowText(n, i)).length,
      lastOnScreen: screen.includes(last(n)), drawnBy: await renderer(id), ink: await inked(id),
      cols: await run(`window.__p.pane(${JSON.stringify(id)}).term.cols`),
    };
  }
  // The planted fault: the text is all there, but the pane is drawn black.
  await run(`(() => { window.__p.body(${JSON.stringify(ids[0])}).querySelector('.xterm-screen').style.opacity = '0'; return true; })()`);
  await sleep(300);
  out.plantedBlackInk = await inked(ids[0]);
  await run(`(() => { window.__p.body(${JSON.stringify(ids[0])}).querySelector('.xterm-screen').style.opacity = ''; return true; })()`);
  // Blue types in the pane he brought forward: it, and only it, gets the key once.
  writes = [];
  await focusPane(ids[0]);
  win.webContents.sendInputEvent({ type: 'char', keyCode: 'k' });
  await settled(() => writes.length > 0);
  out.typed = received(ids[0], 'k');
  return out;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('pane-input-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = details.url.startsWith('file:') || details.url.startsWith('devtools:') || details.url.startsWith('about:');
    if (!local) remote.push(details.url.slice(0, 200));
    callback({ cancel: !local });
  });
  const clipboard = createClipboardIpcHandlers({
    entryUrl: pathToFileURL(INDEX_FILE).toString(),
    clipboard: { readText: () => { clip.reads += 1; return clip.text; }, writeText: (t) => { clip.writes += 1; clip.text = t; } },
    getTrustedWindow: () => win,
    logRefusal: (line) => refusals.push(line),
  });
  ipcMain.handle('clipboard-read', (e) => clipboard.handleClipboardRead(e));
  ipcMain.handle('clipboard-write', (e, text) => clipboard.handleClipboardWrite(e, text));
  ipcMain.handle('get-settings', () => ({ theme: 'obsidian', uiLayout: 'tabs', uiTab: 'control' }));
  ipcMain.handle('save-settings', (_e, partial) => ({ ...partial }));
  ipcMain.handle('list-repos', () => ({ repos: [], selectedRepo: '' }));
  ipcMain.handle('list-worktrees', () => []);
  ipcMain.handle('repo-github-url', () => '');
  ipcMain.handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  ipcMain.handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  ipcMain.handle('tlog-reset', () => ({ ok: true }));
  ipcMain.handle('pty-reserve', () => ({ ok: true, id: `pty${++paneSequence}` }));
  ipcMain.on('pty-release', () => {});
  ipcMain.handle('pty-start', (_e, _o, id) => ({ ok: true, id }));
  ipcMain.on('pty-kill', () => {});
  ipcMain.on('pty-write', (_e, p) => { writes.push({ id: p && p.id, data: String(p && p.data) }); });
  ipcMain.on('pty-resize', () => {});
  ipcMain.handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  ipcMain.handle('open-external', () => ({ ok: true }));

  win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: { session: ses, preload: PRELOAD_FILE, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.show();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const scenarios = {};
  let fatal = null;
  let reported = false;
  const done = () => {
    if (reported) return;
    reported = true;
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, refusals, maxBytes: MAX_BYTES, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 3 * 60 * 1000);
  try {
    await withTimeout(win.loadFile(INDEX_FILE), STEP_TIMEOUT_MS, 'loadFile');
    await run(PRELUDE);
    if (!await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && typeof document.getElementById('newTermShell').onclick === 'function'`))) throw new Error('Mako did not start');
    win.focus(); win.webContents.focus();
    await run('document.getElementById("makoTab-control").click(); true');
  } catch (e) { fatal = { scenario: 'start', error: String((e && e.message) || e) }; }
  for (const [name, fn] of fatal ? [] : [['longPaste', scenarioLongPaste], ['shellPaste', scenarioShellPaste], ['rightClick', scenarioRightClick], ['hidden', scenarioHidden]]) {
    try { scenarios[name] = await fn(); progress(`${name}: done`); }
    catch (e) { fatal = { scenario: name, error: String((e && e.message) || e) }; progress(`${name}: FAILED ${fatal.error}`); break; }
  }
  clearTimeout(watchdog);
  done();
});
