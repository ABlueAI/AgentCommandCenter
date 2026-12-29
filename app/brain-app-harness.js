// S18 brain tab: APPLICATION harness. Real Electron, real preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js`,
// `shell-nav.js`, `in-focus-card.js` and `brain-stage.js`, the way `shell-nav-app-harness.js` does:
// only main is replaced. `pty-start` succeeds without a process, PTY output and pane-status views
// are sent on the same channels main uses (`pty-data`, `pane-status-view`), and every `pty-write`
// is recorded at the process boundary, so "a card answer reaches the pane" is measured where main
// would receive it.
//
// Output is one JSON document on stdout; `brain-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
// S82: "What Mako knows" runs on the REAL main-side modules over a fixture vault on disk; only the
// sender gate (always trusted here), the folder picker and the OS opener are stand-ins.
const { createVaultKnows } = require('./composer/vault-knows');
const { createTopics } = require('./composer/topics');
const { createKnowsIpc } = require('./composer/knows-ipc');
const { createDailyNotes } = require('./composer/daily-notes');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
// Software WebGL (SwiftShader), so the shark's real renderer draws on CI machines and containers
// with no GPU. Harness only: the app itself asks for the high-performance GPU.
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const INDEX_FILE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD_FILE = path.join(__dirname, 'preload.js');
const STEP_TIMEOUT_MS = 30000;
// Pictures of the real brain tab for a person to compare with the approved shark: set MAKO_SHOT_DIR
// to a folder and the harness writes PNGs there (empty, then with live tasks). Nothing otherwise.
const SHOT_DIR = process.env.MAKO_SHOT_DIR || '';
const shots = [];
async function shot(name) {
  if (!SHOT_DIR) return;
  const img = await win.webContents.capturePage();
  if (img.isEmpty()) { shots.push(`${name}: empty capture, not written`); process.stderr.write(`[brain-harness] picture ${name} came back empty\n`); return; }
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), img.toPNG());
  shots.push(`${name}: written`);
}

const ipc = { ptyStart: [], ptyWrite: [], ptyKill: [], openExternal: [] };
let paneSequence = 0;
const control = { settings: {}, noteAsks: [], noted: { ok: true, noted: [] }, gate: null, release: () => {}, saves: [], failSave: false };
const remote = [];
const consoleErrors = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function progress(line) { process.stderr.write(`[brain-harness] ${line}\n`); }
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PRELUDE = `(() => {
  window.__t = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async waitFor(fn, ms) { const end = Date.now() + (ms || 10000); while (Date.now() < end) { try { if (fn()) return true; } catch {} await new Promise((r) => setTimeout(r, 25)); } return false; },
    shown(sel) { const n = document.querySelector(sel); if (!n) return null; const r = n.getBoundingClientRect(); return getComputedStyle(n).display !== 'none' && r.width > 0 && r.height > 0; },
    nodes() { return Array.from(document.querySelectorAll('#makoStageField .mk-node[data-task]')).map((n) => ({ id: n.getAttribute('data-task'), state: n.getAttribute('data-state'), y: (() => { const r = n.getBoundingClientRect(); return r.top + r.height / 2; })(), cls: n.className })); },
    groups() { return Array.from(document.querySelectorAll('#makoStageField .mk-node[data-group]')).map((n) => ({ key: n.getAttribute('data-group'), text: n.textContent })); },
    log() { const n = document.getElementById('logView'); return n ? n.textContent : ''; },
  };
})();`;

const PERMISSION = [
  '● Bash(npm test)',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don\'t ask again for npm test commands in this project',
  '   3. No, and tell Claude what to do differently (esc)',
  '',
].join('\r\n');
const QUESTION = ['Which store should the history use?', '❯ 1. Adapter', '  2. Port', ''].join('\r\n');

function send(channel, payload) { win.webContents.send(channel, payload); }
// S81: Blue's own click. A real mouse event through Electron's input pipeline (isTrusted in the
// page), unlike el.click() from executeJavaScript, which a permission card must refuse.
async function realClick(selector) {
  const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  if (!at) throw new Error(`realClick: nothing matches ${selector}`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

async function open(name, settings) {
  progress(`${name}: loading`);
  control.settings = settings;
  control.gate = new Promise((r) => { control.release = r; });
  ipc.ptyStart = []; ipc.ptyWrite = []; ipc.ptyKill = [];
  await withTimeout(win.loadFile(INDEX_FILE), STEP_TIMEOUT_MS, `${name}: loadFile`);
  await run(PRELUDE);
  control.release();
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs' && document.getElementById('makoBrain'))`);
}
// The stage view picker (hide the shark): the saved view reaches the renderer when it starts, a
// pick reaches the drawing and the save, and a failed save shows the save-error banner.
async function scenarioSharkView() {
  await open('sharkView', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain', uiSharkView: 'stars', uiSharkGlow: { hot: '#40a8ff', deep: '#7a3cff', strength: 0 } });
  const out = {};
  out.started = await run(`window.__t.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, 15000)`);
  // The inner glow saved on the Settings page: the shark starts with it (0% hides it), and a change
  // there reaches the running drawing at once.
  out.glowAtStart = out.started ? await run(`(() => { const s = sharkRenderer.settings(); return { hot: s.hot, deep: s.deep, core: s.core }; })()`) : null;
  out.glowSetRunning = await run(`shell ? shell.setSharkGlow({ strength: 150 }) : 'no-shell'`);
  out.glowAfterSet = out.started ? await run(`(() => { const s = sharkRenderer.settings(); return { hot: s.hot, deep: s.deep, core: s.core }; })()`) : null;
  out.glowStatusRunning = await run(`document.getElementById('makoSharkGlowStatus').textContent`);
  // S81: a look picked on the Settings page reaches the running drawing with its own glow.
  out.lookSetRunning = await run(`shell ? shell.setSharkLook('rosette') : 'no-shell'`);
  out.lookAfterSet = out.started ? await run(`(() => { const s = sharkRenderer.settings(); return { name: s.name, shell: s.shell, hot: s.hot, deep: s.deep, core: s.core }; })()`) : null;
  out.lookStatusRunning = await run(`document.getElementById('makoSharkLookStatus').textContent`);
  out.lookGlowRunning = await run(`shell ? shell.setSharkGlow({ strength: 50 }) : 'no-shell'`);
  out.lookGlowAfter = out.started ? await run(`(() => { const s = sharkRenderer.settings(); return { name: s.name, core: s.core }; })()`) : null;
  out.pickerAtStart = await run(`document.getElementById('makoStageLook').value`);
  out.showAtStart = out.started ? await run(`sharkRenderer.settings().show`) : null;
  control.saves = [];
  await run(`(() => { const s = document.getElementById('makoStageLook'); s.value = 'glow'; s.dispatchEvent(new Event('change')); return true; })()`);
  out.showAfterPick = out.started ? await run(`sharkRenderer.settings().show`) : null;
  await sleep(200);
  out.savesAfterPick = control.saves.slice();
  control.failSave = true;
  await run(`(() => { const s = document.getElementById('makoStageLook'); s.value = 'shark'; s.dispatchEvent(new Event('change')); return true; })()`);
  await run(`window.__t.waitFor(() => !document.getElementById('preferenceSaveErrors').classList.contains('hidden'), 5000)`);
  control.failSave = false;
  out.failBanner = await run(`(() => { const b = document.getElementById('preferenceSaveErrors'); return { hidden: b.classList.contains('hidden'), text: b.textContent }; })()`);
  out.failLog = await run(`window.__t.waitFor(() => /could not save uiSharkView/.test(window.__t.log()), 5000)`);
  await park();
  return out;
}
// S81: a look saved earlier comes back after a restart: the drawing, the Colours list and the
// shell's state all start on it, with its own glow when none is saved; a bad saved glow also gives
// the look's own; an unknown saved look falls back to Dusk with a Logs line.
async function scenarioSharkLookSaved() {
  const out = {};
  const read = async () => ({
    started: await run(`window.__t.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, 15000)`),
    drawn: await run(`(() => { if (typeof sharkRenderer === 'undefined' || !sharkRenderer) return null; const s = sharkRenderer.settings(); return { name: s.name, hot: s.hot, deep: s.deep, core: s.core }; })()`),
    list: await run(`(() => { const n = document.getElementById('makoSharkColours'); return n ? n.value : null; })()`),
    state: await run(`shell ? shell.getState().sharkLook : null`),
    glow: await run(`shell ? shell.getState().sharkGlow : null`),
    ownGlow: await run(`window.ccShellNav.sharkLookGlow(shell ? shell.getState().sharkLook : 'dusk')`),
    log: await run(`window.__t.log()`),
  });
  await open('sharkLookSaved', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain', uiSharkLook: 'orion' });
  out.orion = await read();
  await park();
  await open('sharkLookBadGlow', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain', uiSharkLook: 'veil', uiSharkGlow: { hot: 'red', deep: 7, strength: 'x' } });
  out.badGlow = await read();
  await park();
  await open('sharkLookUnknown', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain', uiSharkLook: 'blend' });
  out.unknown = await read();
  await park();
  for (const k of Object.keys(out)) {
    out[k].lookLine = /stored shark look not recognised; using Dusk/.test(out[k].log);
    out[k].glowLine = /stored shark glow not recognised; using the look's own glow/.test(out[k].log);
    delete out[k].log;
  }
  return out;
}
// Issue #974 (from #973): a real graphics reset in the running app. WEBGL_lose_context loses and
// restores the shark canvas's own context, so the renderer's webglcontextlost and
// webglcontextrestored events reach app.js's startShark and sharkRestored, not a stand-in. Four
// resets in one session (three restarts, then the limit), then a fresh session where the canvas a
// restart let go sends its own events, which must be ignored.
const SHARK_PAGE = `(() => {
  window.__shark = {
    canvases() { return document.querySelectorAll('#makoSharkHost .mk-shark-canvas').length; },
    canvas() { return document.querySelector('#makoSharkHost .mk-shark-canvas'); },
    ext(c) { const gl = c && (c.getContext('webgl2') || c.getContext('webgl')); return gl ? gl.getExtension('WEBGL_lose_context') : null; },
    note() { const n = document.getElementById('makoSharkNote'); return { text: n.textContent, error: n.classList.contains('mk-shark-error') }; },
    // One reset: lose, wait for the stop note, restore, wait for the stage to answer.
    async reset(want) {
      const c = window.__shark.canvas(); const ext = window.__shark.ext(c); const before = sharkRenderer;
      if (!ext) return { ext: false };
      ext.loseContext();
      await window.__t.waitFor(() => /The shark stopped/.test(window.__shark.note().text), 5000);
      const lostNote = window.__shark.note();
      ext.restoreContext();
      await window.__t.waitFor(() => want.test(window.__shark.note().text), 8000);
      const now = window.__shark.canvas();
      return { ext: true, lostNote, note: window.__shark.note(), canvases: window.__shark.canvases(), newCanvas: !!now && now !== c, newRenderer: !!sharkRenderer && sharkRenderer !== before };
    },
  };
  return true;
})()`;
async function scenarioSharkRestart() {
  const settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' };
  const out = { rounds: [] };
  await open('sharkRestart', settings);
  await run(SHARK_PAGE);
  out.started = await run(`window.__t.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer && window.__shark.canvases() === 1, 15000)`);
  out.loseContext = out.started ? await run(`!!window.__shark.ext(window.__shark.canvas())`) : false;
  out.plainColour = await run(`(() => { const n = document.getElementById('makoSharkNote'); n.classList.remove('mk-shark-error'); return getComputedStyle(n).color; })()`);
  if (out.loseContext) {
    for (let i = 1; i <= 4; i++) {
      const want = i <= 3 ? '/The shark is drawing again/' : '/stays off until Mako restarts/';
      const r = await run(`window.__shark.reset(${want})`);
      const line = i <= 3 ? `the shark started again \\(${i} of 3\\)` : 'already started again 3 times; it stays stopped until Mako restarts';
      // Logs are drawn on the next frame (app.js appendLog), after the stage's note: wait, don't read once.
      r.logLine = await run(`window.__t.waitFor(() => new RegExp(${JSON.stringify(line)}).test(window.__t.log()), 5000)`);
      out.rounds.push(r);
    }
    out.errorColour = await run(`getComputedStyle(document.getElementById('makoSharkNote')).color`);
  }
  await park();
  // A fresh session: one reset, then the canvas it let go sends "lost" and "restored" itself.
  await open('sharkRestartOld', settings);
  await run(SHARK_PAGE);
  const O = {};
  O.started = await run(`window.__t.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer && window.__shark.canvases() === 1, 15000)`);
  if (O.started) {
    await run(`(() => { window.__oldCanvas = window.__shark.canvas(); return true; })()`);
    O.firstNote = (await run(`window.__shark.reset(/The shark is drawing again/)`)).note.text;
    await run(`(() => { window.__kept = sharkRenderer; window.__oldCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })); return true; })()`);
    await sleep(300);
    O.afterOldLost = await run(`(() => { const n = window.__shark.note(); return { text: n.text, error: n.error, sameRenderer: sharkRenderer === window.__kept, clock: !!sharkClock }; })()`);
    await run(`(() => { window.__oldCanvas.dispatchEvent(new Event('webglcontextrestored')); return true; })()`);
    await sleep(300);
    O.afterOldRestored = await run(`({ sameRenderer: sharkRenderer === window.__kept, restarts: sharkRecovery ? sharkRecovery.count() : null })`);
    O.secondNote = (await run(`window.__shark.reset(/The shark is drawing again/)`)).note.text;
    O.restartsAfter = await run(`sharkRecovery ? sharkRecovery.count() : null`);
    O.canvases = await run(`window.__shark.canvases()`);
  }
  out.oldCanvas = O;
  await park();
  return out;
}
async function park() {
  try { await withTimeout(win.loadURL('about:blank'), 10000, 'park'); } catch { /* the scenario's own result stands */ }
}
async function openPanes(n) {
  const before = ipc.ptyStart.length;
  for (let i = 0; i < n; i++) {
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(50);
    await run(`document.getElementById('newTermShell').click(); true`);
    const want = before + i + 1;
    const until = Date.now() + 5000;
    while (ipc.ptyStart.length < want && Date.now() < until) await sleep(25);
  }
  const end = Date.now() + 10000;
  while (ipc.ptyStart.length < before + n && Date.now() < end) await sleep(25);
  return ipc.ptyStart.slice(before);
}

async function scenarioStage() {
  await open('stage', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' });
  const out = {};
  out.mounted = await run(`!!document.getElementById('makoStage') && !!document.getElementById('makoConvo') && !!document.getElementById('makoBrainRight')`);
  out.emptyText = await run(`document.getElementById('makoStageField').textContent`);
  // S81: the drawn conversation from the event log (composer-log-read), as text only.
  await run(`window.__t.waitFor(() => document.querySelectorAll('#makoConvoLog [data-entry]').length >= 4)`);
  out.convo = await run(`[...document.querySelectorAll('#makoConvoLog [data-entry]')].map((n) => ({ entry: n.getAttribute('data-entry'), from: n.getAttribute('data-from'), text: n.textContent }))`);
  out.convoImgs = await run(`document.querySelectorAll('#makoConvoLog img').length`);
  out.convoXss = await run(`window.__convoXss === 1`);
  await run(`window.__t.waitFor(() => !/Loading/.test(document.getElementById('makoSharkNote').textContent))`);
  out.sharkNote = await run(`document.getElementById('makoSharkNote').textContent`);
  // The shark: it draws on the brain tab (or refuses visibly, with its reason), and stops on another tab.
  await run(`window.__t.waitFor(() => (typeof sharkClock !== 'undefined' && sharkClock) || /can't draw/.test(document.getElementById('makoSharkNote').textContent), 12000)`);
  out.sharkStarted = await run(`!!(typeof sharkClock !== 'undefined' && sharkClock)`);
  out.sharkNoteAfter = await run(`document.getElementById('makoSharkNote').textContent`);
  if (out.sharkStarted) { await sleep(600); await shot('brain-tab-empty'); } else if (SHOT_DIR) shots.push('brain-tab-empty: skipped, the shark did not start');
  if (out.sharkStarted) {
    // What this machine's window allows: a CI desktop can report the page hidden, or never run
    // requestAnimationFrame, and then the clock rightly draws nothing. Recorded so the test can say
    // which case it checked.
    out.docHidden = await run(`document.hidden`);
    out.reducedMotion = await run(`window.matchMedia('(prefers-reduced-motion: reduce)').matches`);
    out.framesAtStart = await run(`sharkClock.state().frames`);
    out.rafTicks = await run(`new Promise((r) => { let n = 0; const end = performance.now() + 500; const f = () => { n++; if (performance.now() < end) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); setTimeout(() => r(n), 1500); })`);
    // One frame drawn directly through the real renderer, whatever the window allows.
    out.directDraw = await run(`(() => { try { sharkRenderer.draw({ state: 'thinking', t: 500, dt: 33, voice: 0, motion: true }); return 'ok'; } catch (e) { return 'threw'; } })()`);
    const f0 = await run(`sharkClock.state().frames`);
    await sleep(1000);
    const f1 = await run(`sharkClock.state().frames`);
    out.sharkFramesPerSecond = f1 - f0;
    out.sharkCanvas = await run(`(() => { const c = document.querySelector('#makoSharkHost canvas'); return c ? { w: c.width, h: c.height } : null; })()`);
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(300);
    const h0 = await run(`sharkClock.state().frames`);
    await sleep(700);
    out.sharkFramesHidden = (await run(`sharkClock.state().frames`)) - h0;
    out.sharkRunningHidden = await run(`sharkClock.state().running`);
    await run(`document.getElementById('makoTab-brain').click(); true`);
    await sleep(300);
    out.sharkRunningShown = await run(`sharkClock.state().running`);
    // Issue #906: main says the window is minimized (the 'window-away' channel main.js sends on
    // minimize, restore, hide and show), and the clock stops; it says restored, and it runs again.
    // Motion is forced on first (Windows CI asks for reduced motion, where the clock has already
    // stopped after its still frame, so a stop would prove nothing); the reduced-motion change
    // wakes the clock. The same debugger forces reduced motion on further down.
    const dbg = win.webContents.debugger;
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await sleep(300);
    out.awayMotionOn = await run(`!window.matchMedia('(prefers-reduced-motion: reduce)').matches`);
    out.sharkRunningBeforeAway = await run(`sharkClock.state().running`);
    win.webContents.send('window-away', true);
    await sleep(300);
    const a0 = await run(`sharkClock.state().frames`);
    await sleep(700);
    out.sharkFramesAway = (await run(`sharkClock.state().frames`)) - a0;
    out.sharkRunningAway = await run(`sharkClock.state().running`);
    const b0 = await run(`sharkClock.state().frames`);
    win.webContents.send('window-away', false);
    await sleep(300);
    out.sharkRunningBack = await run(`sharkClock.state().running`);
    out.sharkFramesBack = (await run(`sharkClock.state().frames`)) - b0;
    // The stage's Pause freezes the shark too.
    await run(`document.getElementById('makoStagePause').click(); true`);
    out.sharkPausedWithView = await run(`sharkClock.state().paused`);
    await run(`document.getElementById('makoStagePause').click(); true`);
    // Reduced motion, forced on whatever this machine asks for: the clock draws one still frame and
    // stops. A window resize clears the canvas (setSize), so it must wake the clock for a new still
    // frame, or the shark vanishes until something else happens.
    // (the debugger was attached for the issue #906 step above)
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(300);
    out.stillReduced = await run(`window.matchMedia('(prefers-reduced-motion: reduce)').matches`);
    out.stillRunningBefore = await run(`sharkClock.state().running`);
    const r0 = await run(`sharkClock.state().frames`);
    const [w0, h0px] = win.getContentSize();
    win.setContentSize(w0 - 40, h0px - 30);
    await run(`window.__t.waitFor(() => sharkClock.state().frames > ${r0}, 2000)`);
    out.stillFramesAfterResize = (await run(`sharkClock.state().frames`)) - r0;
    out.stillRunningAfterResize = await run(`sharkClock.state().running`);
    // Blue can grab the shark on the real tab: a free point of the stage hits the canvas (the lines,
    // nodes and label sit above it but leave room), and a real drag there draws a new still frame
    // under reduced motion (onView wakes the stopped clock).
    out.dragPoint = await run(`(() => {
      const f = document.getElementById('makoStageField').getBoundingClientRect();
      const c = document.querySelector('#makoSharkHost canvas');
      for (const [fx, fy] of [[0.5, 0.35], [0.5, 0.25], [0.35, 0.4], [0.65, 0.4], [0.5, 0.5], [0.3, 0.6], [0.7, 0.6]]) {
        const x = Math.round(f.left + f.width * fx), y = Math.round(f.top + f.height * fy);
        if (y > 0 && y < window.innerHeight && document.elementFromPoint(x, y) === c) return { x, y };
      }
      return null;
    })()`);
    if (out.dragPoint) {
      const { x, y } = out.dragPoint;
      const d0 = await run(`sharkClock.state().frames`);
      for (const e of [{ type: 'mouseMove', x, y }, { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
        { type: 'mouseMove', x: x + 60, y: y + 10, button: 'left' }, { type: 'mouseMove', x: x + 120, y: y + 20, button: 'left' },
        { type: 'mouseUp', x: x + 120, y: y + 20, button: 'left', clickCount: 1 }]) { win.webContents.sendInputEvent(e); await sleep(40); }
      await run(`window.__t.waitFor(() => sharkClock.state().frames > ${d0}, 2000)`);
      out.dragFrames = (await run(`sharkClock.state().frames`)) - d0;
      // Back to the approved view (a real double-click), so later pictures show it unturned.
      const r1 = await run(`sharkClock.state().frames`);
      for (const e of [{ type: 'mouseDown', x, y, button: 'left', clickCount: 1 }, { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
        { type: 'mouseDown', x, y, button: 'left', clickCount: 2 }, { type: 'mouseUp', x, y, button: 'left', clickCount: 2 }]) { win.webContents.sendInputEvent(e); await sleep(40); }
      await run(`window.__t.waitFor(() => sharkClock.state().frames > ${r1}, 2000)`);
      out.resetFrames = (await run(`sharkClock.state().frames`)) - r1;
    }
    win.setContentSize(w0, h0px);
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    dbg.detach();
    await sleep(200);
  }
  const ids = await openPanes(3);
  out.paneIds = ids;
  // Pane 1 asks for permission, pane 2 asks a question, pane 3 works.
  send('pty-data', { id: ids[0], data: PERMISSION });
  send('pty-data', { id: ids[1], data: QUESTION });
  send('pty-data', { id: ids[2], data: 'Building the stage\r\n' });
  send('pane-status-view', { paneId: ids[2], state: 'working' });
  await sleep(50);
  send('pane-status-view', { paneId: ids[1], state: 'attention' });
  await sleep(50);
  send('pane-status-view', { paneId: ids[0], state: 'attention' });
  await run(`document.getElementById('makoTab-brain').click(); window.__t.waitFor(() => window.__t.nodes().length === 3 && document.querySelectorAll('#makoConvoCards article').length === 2)`);
  out.nodes = await run(`window.__t.nodes()`);
  await sleep(600); await shot('brain-tab-live-tasks');
  out.counts = await run(`document.getElementById('makoStageCounts').textContent`);
  out.lines = await run(`Array.from(document.querySelectorAll('#makoStageLines line')).map((l) => ({ state: l.getAttribute('data-line'), dash: getComputedStyle(l).strokeDasharray }))`);
  out.cards = await run(`Array.from(document.querySelectorAll('#makoConvoCards article')).map((a) => ({ kind: a.getAttribute('data-kind'), cls: a.className, text: a.textContent.slice(0, 300) }))`);
  out.permissionBorder = await run(`(() => { const a = document.querySelector('#makoConvoCards article[data-kind=permission]'); return a ? getComputedStyle(a).borderTopColor : null; })()`);
  out.needsToken = await run(`getComputedStyle(document.documentElement).getPropertyValue('--mk-status-needs').trim()`);

  // A card answer reaches the pane.
  const w0 = ipc.ptyWrite.length;
  out.allowOnceButtons = await run(`document.querySelectorAll('#makoConvoCards article[data-kind=permission] [data-action=allowOnce]').length`);
  // S81: a synthetic click (code in the page) never answers a permission card.
  await run(`document.querySelector('#makoConvoCards article[data-kind=permission] [data-action=deny]').click(); true`);
  await sleep(150);
  out.syntheticDenyWrites = ipc.ptyWrite.slice(w0);
  out.syntheticDenyNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
  await realClick('#makoConvoCards article[data-kind=permission] [data-action=deny]');
  await sleep(150);
  // #716: a synthetic click never answers a question card either; Blue's own click does.
  const wq = ipc.ptyWrite.length;
  await run(`document.querySelector('#makoConvoCards article[data-kind=question] [data-answer="opt-2"]').click(); true`);
  await sleep(150);
  out.syntheticQuestionWrites = ipc.ptyWrite.slice(wq);
  out.syntheticQuestionNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
  await realClick('#makoConvoCards article[data-kind=question] [data-answer="opt-2"]');
  await sleep(150);
  out.writes = ipc.ptyWrite.slice(w0);

  // A second Deny on the same prompt sends nothing (one answer per prompt).
  const wDup = ipc.ptyWrite.length;
  if (await run(`!!document.querySelector('#makoConvoCards article[data-kind=permission] [data-action=deny]')`)) await realClick('#makoConvoCards article[data-kind=permission] [data-action=deny]');
  await sleep(150);
  out.duplicateWrites = ipc.ptyWrite.slice(wDup);
  // The pane moves on: it works, then asks a new permission for another command.
  send('pane-status-view', { paneId: ids[0], state: 'working' });
  await sleep(50);
  send('pty-data', { id: ids[0], data: PERMISSION.replace(/npm test/g, 'npm run build') });
  send('pane-status-view', { paneId: ids[0], state: 'attention' });
  await run(`window.__t.waitFor(() => /npm run build/.test((document.querySelector('#makoConvoCards article[data-kind=permission]') || {}).textContent || ''))`);
  out.newPermissionShown = await run(`/npm run build/.test((document.querySelector('#makoConvoCards article[data-kind=permission]') || {}).textContent || '')`);
  // The card reads the pane's screen from where it last started working, so the answered request
  // (still on the screen above) is not part of the new card.
  out.oldCommandOnNewCard = await run(`/npm test/.test((document.querySelector('#makoConvoCards article[data-kind=permission]') || {}).textContent || '')`);
  // A click on a node opens In focus; Deny there reaches the pane as Esc.
  await run(`document.querySelector('#makoStageField .mk-node[data-task="${ids[0]}"]').click(); true`);
  out.focusState = await run(`(() => { const c = document.querySelector('#makoBrainRight .mk-infocus'); return c ? c.getAttribute('data-state') : null; })()`);
  const w1 = ipc.ptyWrite.length;
  await run(`document.querySelector('#makoBrainRight [data-action=deny]').click(); true`);
  await sleep(150);
  out.syntheticFocusDenyWrites = ipc.ptyWrite.slice(w1);
  await realClick('#makoBrainRight [data-action=deny]');
  await sleep(150);
  out.denyWrites = ipc.ptyWrite.slice(w1);
  await run(`document.querySelector('#makoBrainRight [data-action=backToRightNow]').click(); true`);
  out.rightNow = await run(`!!document.getElementById('makoRightNow')`);

  // Ctrl+F (a real key event) focuses the find box; typing finds a node by title and by content.
  win.focus();
  win.webContents.focus();
  await run(`document.getElementById('makoStage').focus(); true`);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['control'] });
  await sleep(150);
  out.findFocused = await run(`document.activeElement && document.activeElement.id`);
  out.findByContent = await run(`(() => { const f = document.getElementById('makoStageFind'); f.value = 'history'; f.dispatchEvent(new Event('input')); return { status: document.getElementById('makoStageFindStatus').textContent, focus: (document.querySelector('#makoBrainRight .mk-card-title') || {}).textContent || null }; })()`);
  out.findNone = await run(`(() => { const f = document.getElementById('makoStageFind'); f.value = 'zzzz'; f.dispatchEvent(new Event('input')); return document.getElementById('makoStageFindStatus').textContent; })()`);

  // More than 8 tasks group by repo; a click on the group fans them out.
  await openPanes(6);
  await run(`document.getElementById('makoTab-brain').click(); window.__t.waitFor(() => window.__t.groups().length >= 1)`);
  out.groups = await run(`window.__t.groups()`);
  out.nodesWhenGrouped = await run(`window.__t.nodes().length`);
  await run(`document.querySelector('#makoStageField .mk-node[data-group]').click(); true`);
  out.nodesFanned = await run(`window.__t.nodes().length`);

  // S81 (row S81's test "Ctrl F finds a node after zoom"): fold the group back (the grouping
  // select's change folds every group), then a real Ctrl+F and the query typed as real key events:
  // typing finds the task inside the folded group and opens it while focus stays in the find box;
  // a real Enter then moves keyboard focus to that task's node, marked as a hit.
  await run(`(() => { const s = document.getElementById('makoStageGroup'); s.value = 'repo'; s.dispatchEvent(new Event('change')); return true; })()`);
  out.zoomFolded = await run(`({ groups: window.__t.groups().length, nodes: window.__t.nodes().length })`);
  out.zoomExpectedId = await run(`(() => { const t = brainStage.state().tasks.find((x) => x.prompt && /history/i.test(x.prompt.question || '')); return t ? t.id : null; })()`);
  win.focus();
  win.webContents.focus();
  await run(`document.getElementById('makoStage').focus(); true`);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['control'] });
  await sleep(150);
  out.zoomFindFocused = await run(`document.activeElement && document.activeElement.id`);
  await run(`document.getElementById('makoStageFind').select(); true`);
  for (const ch of 'history') win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
  await sleep(100);
  out.zoomTyped = await run(`(() => { const a = document.activeElement; return { active: a ? a.id : null, groups: window.__t.groups().length, nodes: window.__t.nodes().length }; })()`);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await sleep(150);
  out.zoomFound = await run(`(() => { const a = document.activeElement; return { query: document.getElementById('makoStageFind').value, focusedTask: a ? a.getAttribute('data-task') : null, hit: !!a && a.classList.contains('mk-node-hit'), groups: window.__t.groups().length, nodes: window.__t.nodes().length, status: document.getElementById('makoStageFindStatus').textContent }; })()`);

  // Pane status ages a silent working pane into a stale unknown after about 2 minutes; the stall watch
  // still turns it Stalled after 20 minutes without output. Then it works again, for what follows.
  send('pane-status-view', { paneId: ids[2], state: 'unknown', reason: 'stale' });
  await sleep(50);
  // The third pane is found in the page by its place in `terms`, not by building code from its id;
  // the test checks it is ids[2].
  out.agedOut = await run(`(() => { const id = [...terms.keys()][2]; terms.get(id).brain.lastOutputAt = Date.now() - 21 * 60000; brainRefresh(); const t = brainStage.state().tasks.find((x) => x.id === id); return t ? { id, state: t.state, stalled: t.stalled, word: t.word } : null; })()`);
  out.agedOutExpectedId = ids[2];
  // A usage stop (a 5-hour window full, its reset ahead) shows "Waiting for reset at ..." through the
  // real brainInput, never Stalled (Codex P2 on 06450b6). The usage is set as the stall watch's
  // 30-second read sets it, then cleared again for what follows.
  out.usageStop = await run(`(() => { const id = [...terms.keys()][2]; brainUsage = { ok: true, fiveHour: { usedPercentage: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 } }; terms.get(id).brain.lastOutputAt = Date.now() - 21 * 60000; brainRefresh(); const t = brainStage.state().tasks.find((x) => x.id === id); brainUsage = null; brainRefresh(); return t ? { stalled: t.stalled, needsYou: t.state === 'needs', waiting: /^Waiting for reset at /.test(t.word) } : null; })()`);
  send('pane-status-view', { paneId: ids[2], state: 'working' });
  await sleep(50);
  await run(`terms.get([...terms.keys()][2]).brain.lastOutputAt = Date.now(); brainRefresh(); true`);
  // Issue #463: a pane that keeps failing while it still prints output turns Stalled at the fifth
  // failed try in a row, through the real stall watch and brainInput; a turn that ends normally
  // clears it. Each try prints a line, so silence never stalls it.
  out.triesBefore = null;
  for (let i = 1; i <= 5; i++) {
    send('pty-data', { id: ids[2], data: `try ${i} failed\r\n` });
    send('pane-status-view', { paneId: ids[2], state: 'failed' });
    await sleep(50);
    if (i === 4) out.triesBefore = await run(`(() => { const t = brainStage.state().tasks.find((x) => x.id === [...terms.keys()][2]); return t ? { stalled: t.stalled, word: t.word } : null; })()`);
    if (i < 5) { send('pane-status-view', { paneId: ids[2], state: 'working' }); await sleep(50); }
  }
  out.triedOut = await run(`(() => { const id = [...terms.keys()][2]; const t = brainStage.state().tasks.find((x) => x.id === id); return t ? { state: t.state, stalled: t.stalled, word: t.word, silentMs: Date.now() - terms.get(id).brain.lastOutputAt } : null; })()`);
  send('pane-status-view', { paneId: ids[2], state: 'turn ended' });
  await sleep(50);
  // S18: the finished card's Open PR, by Blue's real clicks. A + Shell pane runs in the project's
  // own folder, so it is refused in words; on an agent's worktree with a PR on its branch, the PR's
  // link goes out through open-external. The lists are set in the page as the agent list would read
  // them, then put back.
  {
    const pid = JSON.stringify(ids[2]);
    await realClick(`.mk-node[data-task=${pid}]`);
    await sleep(100);
    out.openPrDisabled = await run(`(() => { const b = document.querySelector('#makoBrainRight [data-action=openPr]'); return b ? b.disabled : null; })()`);
    const o0 = ipc.openExternal.length;
    await realClick('#makoBrainRight [data-action=openPr]');
    await sleep(150);
    out.openPrShellNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
    out.openPrShellOpened = ipc.openExternal.slice(o0);
    await run(`(() => { window.__openPrSaved = { wts: state.worktrees, prs: state.agentPrs, url: state.githubUrl, wt: terms.get(${pid}).worktree };
      state.worktrees = [{ path: 'D:\\\\Workspace\\\\acc-wt\\\\s18-open-pr', branch: 'claude/s18-open-pr', head: '' }];
      state.agentPrs = [{ number: 77, title: 'S18: Open PR', state: 'OPEN', isDraft: true, headRefName: 'claude/s18-open-pr', headRefOid: '', isCrossRepository: false }];
      state.githubUrl = 'https://github.com/ABlueAI/AgentCommandCenter';
      terms.get(${pid}).worktree = 'D:\\\\Workspace\\\\acc-wt\\\\s18-open-pr'; window.__openPrSaved.unl = worktreesListedFor; return true; })()`);
    // The harness's list-worktrees answers [] (git listed nothing), as main does when git fails:
    // Open PR says git failed, never "another project". Then the list is taken as read.
    const oU = ipc.openExternal.length;
    await realClick('#makoBrainRight [data-action=openPr]');
    await sleep(150);
    out.openPrUnlistedNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
    out.openPrUnlistedOpened = ipc.openExternal.slice(oU);
    await run(`(() => { worktreesListedFor = state.repo; return true; })()`);
    const o1 = ipc.openExternal.length;
    await realClick('#makoBrainRight [data-action=openPr]');
    await sleep(150);
    out.openPrNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
    out.openPrOpened = ipc.openExternal.slice(o1);
    ipc.openExternalRefuse = true;
    await realClick('#makoBrainRight [data-action=openPr]');
    await sleep(150);
    ipc.openExternalRefuse = false;
    out.openPrRefusedNotice = await run(`document.getElementById('makoStageFindStatus').textContent`);
    out.openPrRefusedLog = (await run(`window.__t.log()`)).split('\n').filter((l) => /could not open PR #77/.test(l));
    await run(`(() => { const s = window.__openPrSaved; state.worktrees = s.wts; state.agentPrs = s.prs; state.githubUrl = s.url; terms.get(${pid}).worktree = s.wt; worktreesListedFor = s.unl; return true; })()`);
    await run(`document.querySelector('#makoBrainRight [data-action=backToRightNow]') && document.querySelector('#makoBrainRight [data-action=backToRightNow]').click(); true`);
  }
  send('pane-status-view', { paneId: ids[2], state: 'working' });
  await sleep(50);
  out.triesCleared = await run(`(() => { const t = brainStage.state().tasks.find((x) => x.id === [...terms.keys()][2]); return t ? { stalled: t.stalled } : null; })()`);

  // Queue item 5 (Mako main's read of main 60eff540): the stage is redrawn only on a change, never
  // while the brain tab is hidden, and the events of one frame join into one redraw. Counted at
  // brainStage.update, with the screen rows each redraw read, so the same step measures main too.
  await run(`(() => { const real = brainStage.update; window.__redraws = { n: 0, rows: 0 }; brainStage.update = (inputs) => { window.__redraws.n++; for (const p of inputs) window.__redraws.rows += (p.lines || []).length; return real(inputs); }; window.__unwrapRedraws = () => { brainStage.update = real; }; return true; })()`);
  const statesNow = { [ids[0]]: 'attention', [ids[1]]: 'attention', [ids[2]]: 'working' };
  // Spaced past the 16 ms join, so only the change-only rule (not the join) can keep them from redrawing.
  for (let beat = 0; beat < 10; beat++) { for (const id of ids) send('pane-status-view', { paneId: id, state: statesNow[id] }); await sleep(40); }
  await sleep(300);
  out.repeatHeartbeats = await run(`({ ...window.__redraws })`);
  await run(`window.__redraws = { n: 0, rows: 0 }; document.getElementById('makoTab-control').click(); true`);
  await sleep(100);
  await run(`window.__redraws = { n: 0, rows: 0 }; true`);
  for (let beat = 0; beat < 10; beat++) for (const id of ids) send('pane-status-view', { paneId: id, state: statesNow[id] });
  send('pane-status-view', { paneId: ids[2], state: 'turn ended' });
  await sleep(300);
  out.hiddenChanges = await run(`({ ...window.__redraws, stale: typeof brainStageStale === 'undefined' ? null : brainStageStale })`);
  await run(`window.__redraws = { n: 0, rows: 0 }; document.getElementById('makoTab-brain').click(); true`);
  await sleep(300);
  out.shownAgain = await run(`(() => { const t = brainStage.state().tasks.find((x) => x.id === [...terms.keys()][2]); return { ...window.__redraws, state: t ? t.status : null, stale: typeof brainStageStale === 'undefined' ? null : brainStageStale }; })()`);
  await run(`window.__redraws = { n: 0, rows: 0 }; true`);
  send('pane-status-view', { paneId: ids[2], state: 'working' });
  send('pane-status-view', { paneId: ids[0], state: 'working' });
  send('pane-status-view', { paneId: ids[1], state: 'working' });
  await sleep(300);
  out.burst = await run(`(() => { const ids = ${JSON.stringify(ids)}; return { ...window.__redraws, states: ids.map((id) => { const t = brainStage.state().tasks.find((x) => x.id === id); return t ? t.status : null; }) }; })()`);
  send('pane-status-view', { paneId: ids[0], state: 'attention' });
  send('pane-status-view', { paneId: ids[1], state: 'attention' });
  await sleep(300);
  // The window hidden (document.hidden): a change marks the stage out of date and the window coming
  // back (visibilitychange) redraws it once.
  await run(`window.__redraws = { n: 0, rows: 0 }; Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); true`);
  send('pane-status-view', { paneId: ids[2], state: 'turn ended' });
  await sleep(200);
  out.windowHidden = await run(`({ ...window.__redraws, stale: brainStageStale })`);
  await run(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); true`);
  await sleep(100);
  out.windowShown = await run(`(() => { const t = brainStage.state().tasks.find((x) => x.id === [...terms.keys()][2]); const r = { ...window.__redraws, state: t ? t.status : null, stale: brainStageStale }; delete document.hidden; return r; })()`);
  send('pane-status-view', { paneId: ids[2], state: 'working' });
  await sleep(100);
  await run(`window.__unwrapRedraws(); true`);
  // A pane opened and closed while the brain tab is hidden still joins its finished line.
  const [hiddenPane] = await openPanes(1);
  out.hiddenPaneLabel = await run(`(() => { const t = terms.get(${JSON.stringify(hiddenPane)}); return t && t.brain ? t.brain.label : null; })()`);
  await run(`terms.get(${JSON.stringify(hiddenPane)}).closePane(); true`);
  await sleep(100);
  await run(`document.getElementById('makoTab-brain').click(); true`);
  await sleep(300);
  out.finishedLine = await run(`(document.querySelector('#makoConvoCards .mk-finished-line, .mk-finished-line') || {}).textContent || ''`);

  // Open pane goes to the control room and shows the pane, even when the control room was left on
  // its Logs view.
  await run(`switchTab('logs'); true`);
  out.viewBeforeOpen = await run(`(document.querySelector('.tabpane.active') || {}).dataset.pane || null`);
  await run(`document.getElementById('makoStageFind').value=''; document.getElementById('makoStageFind').dispatchEvent(new Event('input')); document.querySelector('#makoConvoCards article [data-action=openPane]').click(); true`);
  out.afterOpenTab = await run(`document.documentElement.getAttribute('data-mako-tab')`);
  out.viewAfterOpen = await run(`(document.querySelector('.tabpane.active') || {}).dataset.pane || null`);
  out.log = (await run(`window.__t.log()`)).split('\n').filter((l) => l.startsWith('[brain]')).slice(-10);
  await park();
  return out;
}

// S82: a fixture vault with a brief for today, a decision, a session note with an Unsure line and a
// planted note for search. Removed when the harness ends.
const knowsFixture = { root: null, dir: '', opened: [], today: '' };
let harnessDaily = null; // S84's jobs (daily-notes.js), wired with the knows channels below
function makeKnowsVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-brain-knows-'));
  const vault = path.join(root, 'Vault');
  const put = (rel, text) => { const f = path.join(vault, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  put(`Mako/Briefs/${today}.md`, '# Morning brief\n- First: the harness brief line\n');
  // Dated today: the panel shows the 12 newest decisions, the app's own docs/DECISIONS.md included,
  // so a fixed past date drops off the list as the real log grows.
  put('Mako/Projects/AgentCommandCenter/Decisions.md', `- ${today} · The harness decision line\n`);
  put('Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 A-1 Harness task.md', '---\ntitle: Harness task note\ndate: 2026-12-08\n---\n\n## Unsure\n- The harness unsure line\n');
  put('Notes/Planted.md', 'the axolotl almanac\n');
  knowsFixture.root = root;
  knowsFixture.dir = vault;
  knowsFixture.today = today;
}
const DISPATCH_BRIEF = `Add captions to Video Scout\n${'Context for the worker, long enough for the brief schema. '.repeat(5)}`;

// S18, the Activity list while Blue is elsewhere: Mako opens on the control room, a pane asks and is
// answered there, and only then the brain tab is shown. Each change must be listed with its own time.
async function scenarioAway() {
  await open('away', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'control' });
  const out = {};
  const [id] = await openPanes(1);
  out.sent = [];
  for (const state of ['working', 'attention', 'working']) {
    await sleep(700);
    out.sent.push(Date.now());
    send('pane-status-view', { paneId: id, state });
  }
  await sleep(700);
  out.tabHidden = await run(`document.getElementById('makoPanel-brain').hidden || !brainTabShowing()`);
  out.shownAt = Date.now();
  await run(`document.getElementById('makoTab-brain').click(); window.__t.waitFor(() => document.querySelectorAll('#makoActivity .mk-activity-item').length >= 1)`);
  await sleep(200);
  out.entries = await run(`(brainStage.state().activity || []).map((a) => ({ word: a.word, at: a.at }))`);
  out.lines = await run(`Array.from(document.querySelectorAll('#makoActivity .mk-activity-item')).map((n) => n.textContent)`);
  await park();
  return out;
}
// S81 absorb (docs/COMPOSER-V1.md V8): two finished tasks and one still at work, all three with a merged
// PR. Nothing leaves while no note is written or the vault can't be read; then the finished task
// flies into the shark and fades, and Ctrl+F still names it. A second one goes under reduced motion.
async function scenarioAbsorb() {
  const repo = 'D:\\Workspace\\AgentCommandCenter';
  const dir = (n) => `D:\\Workspace\\AgentCommandCenter-${n}`;
  control.worktrees = [{ path: repo, branch: 'main' }, ...['one', 'two', 'three'].map((n) => ({ path: dir(n), branch: `claude/${n}`, head: '0'.repeat(40) }))];
  control.githubUrl = 'https://github.com/ABlueAI/AgentCommandCenter';
  control.prs = ['one', 'two', 'three'].map((n, i) => ({ number: 501 + i, title: n, state: 'MERGED', isDraft: false, headRefName: `claude/${n}`, headRefOid: '0'.repeat(40), isCrossRepository: false }));
  control.noted = { ok: false, reason: 'vault-not-set' };
  control.noteAsks = [];
  await open('absorb', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' });
  const dbg = win.webContents.debugger;
  const motion = (value) => dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  dbg.attach('1.3');
  const out = {};
  try {
    await motion('no-preference');
    for (const n of ['one', 'two', 'three']) { await run(`openInAppTerminal({ worktree: ${JSON.stringify(dir(n))}, title: 'Task ${n}' }); true`); await sleep(250); }
    const ids = await run(`[...terms.keys()]`);
    for (const [i, state] of [[0, 'turn ended'], [1, 'turn ended'], [2, 'working']]) send('pane-status-view', { paneId: ids[i], state });
    await run(`document.getElementById('makoTab-brain').click(); window.__t.waitFor(() => window.__t.nodes().length === 3 && Array.isArray(state.agentPrs) && state.agentPrs.length === 3)`);
    const nodes = async () => (await run(`window.__t.nodes().map((n) => n.id)`)).map((id) => ids.indexOf(id)).sort();
    // The folders are read again once the panes went quiet, as the 5-minute timer does.
    const reread = async () => { await run(`refreshAgents().then(() => true)`); await sleep(100); };
    await run(`brainRefresh(); true`); await reread();
    const ask = async () => { const n = control.noteAsks.length; await run(`brainRightRefresh(); true`); const end = Date.now() + 5000; while (control.noteAsks.length === n && Date.now() < end) await sleep(20); await sleep(100); };
    await ask();
    out.unreadable = await nodes();
    out.unreadableLog = await run(`/no finished task leaves the stage for now: .* could not be checked \\(vault-not-set\\)/.test(window.__t.log())`);
    control.noted = { ok: true, noted: [] };
    await ask();
    out.noNote = await nodes();
    out.asked = control.noteAsks[control.noteAsks.length - 1];
    await run(`window.__t.waitFor(() => typeof sharkClock !== 'undefined' && !!sharkClock, 12000)`);
    await sleep(300); await shot('absorb-1-start');
    // The flight is held half way, so its picture and place don't depend on this machine's speed.
    await run(`(() => { const real = Element.prototype.animate; Element.prototype.animate = function (...a) { const r = real.apply(this, a); if (this.className === 'mk-absorb') { window.__flight = r; r.pause(); r.currentTime = 0; } return r; }; return true; })()`);
    control.noted = { ok: true, noted: [501, 503] };
    await ask();
    const at = (t) => run(`(() => { const c = document.querySelector('.mk-absorb'); const f = document.getElementById('makoStageField').getBoundingClientRect(); if (!c || !window.__flight) return null; window.__flight.currentTime = ${t}; const r = c.getBoundingClientRect(); return { x: (r.left + r.width / 2 - f.left) / f.width, y: (r.top + r.height / 2 - f.top) / f.height, w: r.width, opacity: Number(getComputedStyle(c).opacity), text: c.textContent }; })()`);
    out.flight = [await at(0), await at(750), await at(1099)];
    await at(750); await sleep(100); await shot('absorb-2-middle');
    out.left = await nodes();
    await run(`window.__flight.play(); window.__t.waitFor(() => !document.querySelector('.mk-absorb'), 4000)`);
    out.copyGone = await run(`!document.querySelector('.mk-absorb')`);
    await sleep(200); await shot('absorb-3-end');
    out.paneStays = await run(`terms.size`);
    out.find = await run(`(() => { const f = document.getElementById('makoStageFind'); f.value = 'Task one'; f.dispatchEvent(new Event('input')); const s = document.getElementById('makoStageFindStatus').textContent; f.value = ''; f.dispatchEvent(new Event('input')); return s; })()`);
    out.finishedLine = await run(`(document.querySelector('#makoConvoCards .mk-finished-line') || {}).textContent || ''`);
    out.word = await run(`brainStage.state().activity.map((a) => a.word).filter((w) => /into the shark/.test(w))`);
    // A read that fails after it left changes nothing: no return, no second flight, no second line.
    control.noted = { ok: false, reason: 'notes-not-readable: EBUSY' };
    await ask(); await run(`brainRefresh(); true`);
    out.afterFailedRead = await nodes();
    await run(`state.agentPrsNote = 'Open PRs are missing'; brainRightRefresh(); brainRefresh(); state.agentPrsNote = ''; true`);
    out.afterShortList = await nodes();
    for (const bad of [{}, { ok: true, noted: [501, 503] }]) { control.noted = bad; await ask(); }
    await run(`brainRefresh(); true`);
    out.afterRecovery = [await nodes(), await run(`brainStage.state().activity.filter((a) => /into the shark/.test(a.word)).length`)];
    out.failedReadLogs = await run(`['notes-not-readable: EBUSY', 'prs-incomplete', 'malformed'].map((w) => window.__t.log().split('could not be checked (' + w).length - 1)`);
    // It works again: back on the stage by itself.
    send('pane-status-view', { paneId: ids[0], state: 'working' });
    await run(`window.__t.waitFor(() => window.__t.nodes().length === 3, 3000)`);
    out.back = await nodes();
    // Its turn ends, with the note and the old reading of its folder: it stays until the folder is read
    // again, and then only if it holds no newer commit.
    control.noted = { ok: true, noted: [501] };
    send('pane-status-view', { paneId: ids[0], state: 'turn ended' });
    await run(`window.__t.waitFor(() => { brainRefresh(); return brainStage.state().tasks.some((t) => /one/.test(t.title) && t.state === 'ended'); }, 3000)`);
    await ask(); await run(`brainRefresh(); true`);
    out.staleReading = await nodes();
    control.worktrees = control.worktrees.map((w) => (w.branch === 'claude/one' ? { ...w, head: '1'.repeat(40) } : w));
    await reread(); await ask(); await run(`brainRefresh(); true`);
    out.newerCommit = await nodes();
    // Less motion: the second task only fades, where it stands.
    await motion('reduce');
    control.noted = { ok: true, noted: [502] };
    await ask();
    out.reduced = [await at(0), await at(200)];
    out.reducedLeft = await nodes();
  } finally {
    dbg.detach();
    for (const k of ['worktrees', 'githubUrl', 'prs']) control[k] = null;
  }
  await park();
  return out;
}
async function scenarioKnows() {
  makeKnowsVault();
  // S84: one check writes each job's latest note (the brief, if today's isn't in the fixture yet,
  // and the evening summary), as the app's start-up check does.
  const daily = await harnessDaily.tick();
  control.logRecords = [
    { v: 1, seq: 1, at: '2026-12-09T09:00:00Z', kind: 'intent', action: 'start', task_id: 'video', lane_id: 'lane-a', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 2, brief: DISPATCH_BRIEF, repo: 'AgentCommandCenter' },
    { v: 1, seq: 2, at: '2026-12-09T09:00:05Z', kind: 'state', task_id: 'video', lane_id: 'lane-a', pane_id: 'pane-a', to: 'working' },
  ];
  await open('knows', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' });
  const out = {};
  await run(`document.getElementById('makoTab-brain').click(); window.__t.waitFor(() => !document.getElementById('makoShark').disabled)`);
  out.sharkTitle = await run(`document.getElementById('makoShark').getAttribute('title')`);
  // A click from code must not open it; Blue's real click does.
  await run(`document.getElementById('makoShark').click(); true`);
  await sleep(150);
  out.hiddenAfterCodeClick = await run(`document.getElementById('makoKnows').hidden`);
  await realClick('#makoShark');
  await run(`window.__t.waitFor(() => !document.getElementById('makoKnows').hidden && document.querySelectorAll('#makoKnows [data-section]').length >= 6)`);
  out.sections = await run(`[...document.querySelectorAll('#makoKnows [data-section]')].map((n) => n.getAttribute('data-section'))`);
  // S84: "Right now" shows both jobs' states (refreshed when the tab is shown).
  await run(`window.dispatchEvent(new Event('mako-shell-change')); window.__t.waitFor(() => /Evening summary 22:00/.test((document.getElementById('makoRightNowDaily') || {}).textContent || ''))`);
  out.rightNowDaily = await run(`document.getElementById('makoRightNowDaily').textContent`);
  out.dailyStatus = daily;
  out.panelText = await run(`document.getElementById('makoKnows').textContent`);
  out.decisionDate = knowsFixture.today;
  out.links = await run(`[...document.querySelectorAll('#makoKnows [data-link]')].map((n) => n.getAttribute('data-link'))`);
  // Search finds the planted note (typed value, then Blue's click on Search).
  await run(`document.querySelector('#makoKnows .mk-knows-query').value = 'axolotl'; true`);
  await realClick('#makoKnows .mk-knows-search button[type=submit]');
  await run(`window.__t.waitFor(() => /axolotl/.test(document.querySelector('#makoKnows .mk-knows-results-host').textContent))`);
  out.searchText = await run(`document.querySelector('#makoKnows .mk-knows-results-host').textContent`);
  // Open a line: it reaches main as Obsidian's open-by-path for that file.
  await realClick('#makoKnows .mk-knows-results-host [data-link]');
  const until = Date.now() + 5000;
  while (!knowsFixture.opened.length && Date.now() < until) await sleep(25);
  out.opened = knowsFixture.opened.slice();
  out.plantedPath = path.join(fs.realpathSync(knowsFixture.dir), 'Notes', 'Planted.md');
  // "new topic" by phrase, typed in the panel's box.
  await run(`document.querySelector('#makoKnows .mk-topic-input').value = 'new topic: Harness topic'; true`);
  await realClick('#makoKnows .mk-topic-phrase button[type=submit]');
  await run(`window.__t.waitFor(() => /Harness topic/.test(document.getElementById('makoKnows').textContent) && document.querySelector('#makoKnows [data-topic="harness-topic"]'))`);
  out.topicNote = fs.existsSync(path.join(knowsFixture.dir, 'Mako', 'Topics', 'harness-topic.md'));
  out.topicIndex = fs.readFileSync(path.join(knowsFixture.dir, 'Mako', 'Topics.md'), 'utf8').includes('Harness topic');
  // The control room: Topics and the dispatch log in its Logs view.
  await run(`document.getElementById('makoTab-control').click(); switchTab('logs'); controlDispatchRefresh(); true`);
  await run(`window.__t.waitFor(() => document.querySelectorAll('#controlDispatchLog .mk-dispatch-row').length >= 1 && /Harness topic/.test(document.getElementById('controlTopics').textContent))`);
  out.dispatchRows = await run(`[...document.querySelectorAll('#controlDispatchLog .mk-dispatch-row')].map((n) => n.textContent)`);
  out.controlTopics = await run(`document.getElementById('controlTopics').textContent`);
  // A vault that is missing: "Vault not readable" with the path and reason, never an empty panel.
  knowsFixture.dir = path.join(knowsFixture.root, 'gone');
  await run(`document.getElementById('makoTab-brain').click(); knowsToggle(false); true`);
  await realClick('#makoShark');
  await run(`window.__t.waitFor(() => document.querySelector('#makoKnows [data-knows=refused]'))`);
  out.refusedText = await run(`document.querySelector('#makoKnows [data-knows=refused]').textContent`);
  out.missingPath = knowsFixture.dir;
  control.logRecords = null;
  await park();
  try { fs.rmSync(knowsFixture.root, { recursive: true, force: true }); } catch { /* temp folder; the OS clears it */ }
  return out;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (!details.url.startsWith('file:') && !details.url.startsWith('devtools:') && !details.url.startsWith('about:')) {
      remote.push(details.url.slice(0, 200));
      callback({ cancel: true });
      return;
    }
    callback({ cancel: false });
  });

  ipcMain.handle('get-settings', async () => { await control.gate; return Object.assign({}, control.settings); });
  ipcMain.handle('save-settings', (_e, partial) => {
    control.saves.push(partial);
    if (control.failSave) throw new Error('harness: settings.json could not be written');
    return Object.assign({}, control.settings, partial);
  });
  ipcMain.handle('list-repos', () => ({ repos: ['D:\\Workspace\\AgentCommandCenter'], selectedRepo: 'D:\\Workspace\\AgentCommandCenter' }));
  // The absorb scenario fills these in: the project's folders, its PRs and the PRs with a vault note.
  ipcMain.handle('list-worktrees', () => control.worktrees || []);
  ipcMain.handle('repo-github-url', () => control.githubUrl || '');
  ipcMain.handle('agent-prs', () => (control.prs ? { ok: true, prs: control.prs } : { ok: false, error: 'not in this scenario' }));
  ipcMain.handle('brain-task-notes', (_e, repo, numbers) => { control.noteAsks.push([repo, numbers]); return control.noted; });
  ipcMain.handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  ipcMain.handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  ipcMain.handle('tlog-reset', () => ({ ok: true }));
  // Main issues pane ids (pty-reserve) and the renderer passes the id beside the options, as
  // preload.js sends them since #325 (the same stubs as aquarium-app-harness.js, #401).
  ipcMain.handle('pty-reserve', () => ({ ok: true, id: 'pty' + (++paneSequence) }));
  ipcMain.on('pty-release', () => {});
  ipcMain.handle('pty-start', (_e, _o, id) => { ipc.ptyStart.push(id || 'unknown'); return { ok: true, id }; });
  ipcMain.on('pty-kill', (_e, id) => { ipc.ptyKill.push(id); });
  ipcMain.on('pty-write', (_e, p) => { ipc.ptyWrite.push({ id: p && p.id, data: p && p.data }); });
  ipcMain.on('pty-resize', () => {});
  ipcMain.handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  ipcMain.handle('clipboard-read', () => ({ ok: true, text: '' }));
  ipcMain.handle('clipboard-write', () => ({ ok: true }));
  ipcMain.handle('open-external', (_e, url) => { if (ipc.openExternalRefuse) return { ok: false, reason: 'url-not-allowed' }; ipc.openExternal.push(url); return { ok: true }; });
  // S81: the Composer's event log as main's composer-log-read answers it (app/composer/log-ipc.js).
  // The Composer's reply carries markup, which must be drawn as text; one line could not be read.
  ipcMain.handle('composer-log-read', () => (control.logRecords ? { ok: true, unreadable: 0, truncated: false, records: control.logRecords } : {
    ok: true,
    unreadable: 1,
    truncated: false,
    records: [
      { v: 1, seq: 1, at: '2026-12-08T12:00:00Z', kind: 'message', from: 'blue', text: 'Fix the login page' },
      { v: 1, seq: 2, at: '2026-12-08T12:00:05Z', kind: 'message', from: 'composer', text: '<img src=x onerror="window.__convoXss=1">Two lanes' },
      { v: 1, seq: 3, at: '2026-12-08T12:00:09Z', kind: 'receipt', pane_id: 'pane-a', receipt_state: 'none' },
    ],
  }));
  // S82: the knows-* and topics-phrase channels, as main.js wires them (knows-ipc.js).
  const knows = createVaultKnows({ fs, now: () => new Date(), getVaultDir: () => knowsFixture.dir, getRepoDecisionsFile: () => path.join(__dirname, '..', 'docs', 'DECISIONS.md') });
  const topics = createTopics({ fs, now: () => new Date(), openVault: () => knows.openVault() });
  // S84: the real jobs over the fixture vault; only GitHub is a stand-in (one open PR, one merge).
  harnessDaily = createDailyNotes({
    fs, now: () => Date.now(), openVault: () => knows.openVault(),
    readUsage: () => ({ ok: false, reason: 'usage-file-missing' }),
    fetch: async (url) => {
      const u = new URL(url);
      const json = (body) => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
      if (/\/files$/.test(u.pathname)) return json([{ filename: 'docs/decisions/OSS-harness.md' }]);
      if (u.searchParams.get('state') === 'open') return json([{ number: 41, title: 'Harness open PR', draft: false, labels: [], user: { login: 'ABlueAgent' }, head: { repo: { full_name: 'ABlueAI/AgentCommandCenter' } } }]);
      // Noon on the latest evening summary's day, so it falls inside that summary's 7:30 to 22:00.
      const d = new Date();
      if (d.getHours() < 22) d.setDate(d.getDate() - 1);
      d.setHours(12, 0, 0, 0);
      const at = d.toISOString();
      return json([{ number: 40, title: 'Harness merged PR', merged_at: at, updated_at: at, labels: [], user: { login: 'ABlueAgent' } }]);
    },
  });
  const knowsIpc = createKnowsIpc({
    assessSender: () => ({ ok: true }),
    knows,
    topics,
    daily: harnessDaily,
    openExternal: async (url) => { knowsFixture.opened.push(url); },
    saveVaultDir: () => {},
    chooseFolder: async () => null,
  });
  ipcMain.handle('knows-read', (e, what) => knowsIpc.handleRead(e, what));
  ipcMain.handle('knows-search', (e, query) => knowsIpc.handleSearch(e, query));
  ipcMain.handle('knows-open', (e, link) => knowsIpc.handleOpen(e, link));
  ipcMain.handle('knows-choose-vault', (e) => knowsIpc.handleChooseVault(e));
  ipcMain.handle('topics-phrase', (e, text) => knowsIpc.handlePhrase(e, text));

  win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: { session: ses, preload: PRELOAD_FILE, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const scenarios = {};
  let fatal = null;
  // On its own, before the others: the Activity list with the brain tab hidden.
  try { scenarios.away = await scenarioAway(); progress('away: done'); }
  catch (e) { fatal = { scenario: 'away', error: String((e && e.message) || e) }; progress(`away: FAILED ${fatal.error}`); }
  try { scenarios.absorb = await scenarioAbsorb(); progress('absorb: done'); }
  catch (e) { fatal = { scenario: 'absorb', error: String((e && e.message) || e) }; progress(`absorb: FAILED ${fatal.error}`); }
  const watchdog = setTimeout(() => {
    process.stdout.write(JSON.stringify({ ok: false, fatal: { scenario: 'watchdog', error: 'over budget' }, scenarios }) + '\n');
    app.exit(1);
  }, 3 * 60 * 1000);
  for (const [name, fn] of [['stage', scenarioStage], ['knows', scenarioKnows], ['sharkView', scenarioSharkView], ['sharkLookSaved', scenarioSharkLookSaved], ['sharkRestart', scenarioSharkRestart]]) {
    try { scenarios[name] = await fn(); progress(`${name}: done`); }
    catch (e) { fatal = { scenario: name, error: String((e && e.message) || e) }; progress(`${name}: FAILED ${fatal.error}`); break; }
  }
  clearTimeout(watchdog);
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, shots, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
