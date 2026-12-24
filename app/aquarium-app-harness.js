// S20 aquarium tab: APPLICATION harness. Real Electron, real preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js`,
// `shell-nav.js`, `aquarium.js` and `aquarium-engine.js`, the way `shell-nav-app-harness.js` does:
// only main is replaced. `pty-start` succeeds without a process, and pane-status views are sent on
// the channel main uses (`pane-status-view`). A creature's colour is timed in the renderer from just
// after main sends the view (the clock starts when the next page step runs) to the moment the canvas
// shows it; main-to-renderer delivery, a few milliseconds here, is not in the figure.
//
// Output is one JSON document on stdout; `aquarium-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const INDEX_FILE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD_FILE = path.join(__dirname, 'preload.js');
const STEP_TIMEOUT_MS = 30000;

const ipc = { ptyStart: [], ptyWrite: [], ptyKill: [] };
let paneSequence = 0;
const control = { settings: {}, gate: null, release: () => {}, setup: null };
// What main's pane-status-get-setup-state answers, projected as pane-status-ipc.js does.
function setupState(state) {
  return { state, detail: null, versionSupported: state === 'ready', versionReason: null, installedEvents: [], worstCaseStaleMs: 125000 };
}
control.setup = setupState('ready');
const remote = [];
const consoleErrors = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function progress(line) { process.stderr.write(`[aquarium-harness] ${line}\n`); }
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function send(channel, payload) { win.webContents.send(channel, payload); }

const PRELUDE = `(() => {
  window.__t = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async waitFor(fn, ms) { const end = Date.now() + (ms || 10000); while (Date.now() < end) { try { if (fn()) return true; } catch {} await new Promise((r) => setTimeout(r, 25)); } return false; },
    shown(sel) { const n = document.querySelector(sel); if (!n) return null; const r = n.getBoundingClientRect(); return getComputedStyle(n).display !== 'none' && r.width > 0 && r.height > 0; },
    rows() { return Array.from(document.querySelectorAll('#makoCrewList .mk-aq-row')).map((b) => ({ id: b.getAttribute('data-agent-id'), state: b.getAttribute('data-state'), species: b.getAttribute('data-species'), text: b.textContent })); },
    // The colour the canvas shows at a creature's body pixel, as #rrggbb.
    pixel(id) {
      const c = aquarium.creatures().find((x) => x.agentId === id);
      if (!c) return null;
      const d = document.getElementById('makoTank').getContext('2d').getImageData(c.body.x, c.body.y, 1, 1).data;
      return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    },
    // Whether any OTHER creature in a list is drawn over a creature's body pixel, as aquarium.js
    // draw() places it: its sprite box, widened by one zoom step for the hover outline, and the mark
    // over it (the needs-you bubble over an attention fish, the "?" bubble over a hollow, unknown one,
    // whose glyph is drawn in the unknown state's colour, idle grey: issue #555). Pure, so the test
    // can check it on fixtures (coverSelfCheck below).
    coveredAt(me, all, z) {
      const inside = (r) => me.body.x >= r.x && me.body.x < r.x + r.w && me.body.y >= r.y && me.body.y < r.y + r.h;
      return all.some((c) => {
        if (c.agentId === me.agentId) return false;
        if (inside({ x: c.box.x - z, y: c.box.y - z, w: c.box.w + 2 * z, h: c.box.h + 2 * z })) return true;
        const mark = c.state === 'attention' ? window.ccAquarium.BUBBLE_ROWS : c.hollow ? window.ccAquarium.QUESTION_ROWS : null;
        return !!mark && inside({ x: c.box.x + Math.round((c.box.w / z - mark[0].length) / 2) * z, y: c.box.y - (mark.length - 1) * z,
          w: mark[0].length * z, h: mark.length * z });
      });
    },
    coveredByOther(id) {
      const all = aquarium.creatures();
      const me = all.find((x) => x.agentId === id);
      if (!me) throw new Error('no creature for ' + id);
      return window.__t.coveredAt(me, all, aquarium.state().zoom);
    },
    // Fixtures: a fish whose only cover is another fish's "?" bubble, the same fish with that other
    // fish filled (no bubble), and one far away.
    coverSelfCheck() {
      const me = { agentId: 'a', body: { x: 100, y: 100 } };
      const other = (hollow, x) => ({ agentId: 'b', state: hollow ? 'unknown' : 'idle', hollow, box: { x, y: 105, w: 12, h: 8 } });
      return {
        bubble: window.__t.coveredAt(me, [me, other(true, 95)], 1),
        noBubble: window.__t.coveredAt(me, [me, other(false, 95)], 1),
        farAway: window.__t.coveredAt(me, [me, other(true, 300)], 1),
      };
    },
    // A creature's body pixel, read in the same task as the check that nothing else covers it, so
    // both see the same drawn frame. Waits up to ms for a clear moment; says why if none came.
    async clearPixel(id, ms) {
      const t0 = performance.now();
      let px = null;
      let last = 'not checked';
      const clear = await window.__t.waitFor(() => {
        try {
          const covered = window.__t.coveredByOther(id);
          last = covered ? 'covered by another fish or its mark' : 'clear';
          if (covered) return false;
          px = window.__t.pixel(id);
          return true;
        } catch (e) { last = 'error: ' + (e && e.message); return false; }
      }, ms);
      return { clear, px, last, waitedMs: Math.round(performance.now() - t0) };
    },
    // Wait until the canvas shows a creature in a colour; resolves to the milliseconds it took, or -1.
    async colourTime(id, want, ms) {
      const t0 = performance.now();
      const ok = await window.__t.waitFor(() => window.__t.pixel(id) === want, ms || 4000);
      return ok ? Math.round(performance.now() - t0) : -1;
    },
    clickCreature(id) {
      const c = aquarium.creatures().find((x) => x.agentId === id);
      const cv = document.getElementById('makoTank');
      const r = cv.getBoundingClientRect();
      const x = r.left + c.body.x * (r.width / cv.width);
      const y = r.top + c.body.y * (r.height / cv.height);
      cv.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    },
    log() { const n = document.getElementById('logView'); return n ? n.textContent : ''; },
    note() { const n = document.getElementById('makoTankNote'); return n ? { text: n.textContent, error: n.classList.contains('mk-aq-note-error') } : null; },
    // The page's own nth pane id (terms keeps start order), so a step names a pane without splicing
    // a value into the code it runs.
    paneId(n) { return Array.from(terms.keys())[n]; },
  };
})();`;

async function open(name, settings) {
  progress(`${name}: loading`);
  control.settings = settings;
  control.gate = new Promise((r) => { control.release = r; });
  ipc.ptyStart = []; ipc.ptyWrite = []; ipc.ptyKill = [];
  await withTimeout(win.loadFile(INDEX_FILE), STEP_TIMEOUT_MS, `${name}: loadFile`);
  await run(PRELUDE);
  control.release();
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs' && document.getElementById('makoAquarium'))`);
}
async function park() {
  try { await withTimeout(win.loadURL('about:blank'), 10000, 'park'); } catch { /* the scenario's own result stands */ }
}
async function waitStarts(n) {
  const end = Date.now() + 10000;
  while (ipc.ptyStart.length < n && Date.now() < end) await sleep(25);
}

async function scenarioTank() {
  // Motion on, whatever the machine says: a CI desktop can report reduced motion (Windows runners
  // with animations off), and this scenario checks that fish swim. The next scenario turns it off.
  await park(); // the debugger attaches to a loaded page, never to a window that has shown nothing yet
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  try {
    return await tankSteps();
  } finally {
    try { await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] }); dbg.detach(); } catch { /* the next scenario loads fresh */ }
  }
}
async function tankSteps() {
  await open('tank', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'aquarium', uiShowAquarium: true });
  const out = {};
  out.reducedMotion = await run(`window.matchMedia('(prefers-reduced-motion: reduce)').matches`);
  out.mounted = await run(`!!document.getElementById('makoTank') && !!document.getElementById('makoCrewList')`);
  out.tabSelected = await run(`document.documentElement.getAttribute('data-mako-tab')`);
  out.emptyText = await run(`document.getElementById('makoCrewEmpty').hidden ? null : document.getElementById('makoCrewEmpty').textContent`);
  out.canvasLabelEmpty = await run(`document.getElementById('makoTank').getAttribute('aria-label')`);
  out.tankTitle = await run(`document.getElementById('makoTankTitle').textContent`);
  out.placeholderGone = await run(`!document.querySelector('#makoPanel-aquarium .mk-frame-note')`);
  out.startState = await run(`aquarium.state()`);

  // Three panes: a plain shell (a builder), a reviewer and a codebase scout.
  await run(`document.getElementById('makoTab-control').click(); true`);
  await sleep(50);
  await run(`document.getElementById('newTermShell').click(); true`);
  await waitStarts(1);
  await run(`openInAppTerminal({ role: 'reviewer', cli: 'claude', title: 'Reviewer · S20 tank' }); true`);
  await waitStarts(2);
  await run(`openInAppTerminal({ worktree: 'D:\\\\Workspace\\\\AgentCommandCenter', role: 'codebase-scout', cli: 'claude' }); true`);
  await waitStarts(3);
  const ids = ipc.ptyStart.slice(0, 3);
  out.paneIds = ids;
  await run(`document.getElementById('makoTab-aquarium').click(); window.__t.waitFor(() => window.__t.rows().length === 3)`);
  out.rows = await run(`window.__t.rows()`);
  out.creatures = await run(`aquarium.creatures()`);
  out.stored = await run(`${JSON.stringify(ids)}.map((id) => aquarium.creatureFor(id))`);
  out.tokens = await run(`(() => { const s = window.ccUiTokens.SHARED_TOKENS; return { needs: s['status-needs'], working: s['status-working'], ended: s['status-ended'], idle: s['status-idle'] }; })()`);
  out.noteStatusOn = await run(`window.__t.note()`);

  // An enrolled pane that has heard nothing yet: main sends unknown/no-signal. It must not look idle.
  send('pane-status-view', { paneId: ids[0], state: 'unknown', reason: 'no-signal' });
  out.unknownPaneId = await run(`window.__t.paneId(0)`);
  await run(`window.__t.waitFor(() => window.__t.rows().some((r) => r.id === window.__t.paneId(0) && /No signal yet/.test(r.text)))`);
  await sleep(200);
  out.unknownRow = await run(`window.__t.rows().find((r) => r.id === window.__t.paneId(0))`);
  out.unknownCreature = await run(`aquarium.creatures().find((c) => c.agentId === window.__t.paneId(0))`);
  // The other two fish are unknown too, so they swim in the same band; one of them, or its "?"
  // bubble, can be over this fish's body pixel. Sample only once nothing else is drawn there.
  // The longest overlap is a same-way overtake, about 10 s (issue #555's review); 25 s stays inside
  // the 30 s page-step limit.
  out.coverSelfCheck = await run(`window.__t.coverSelfCheck()`);
  const unknownRead = await run(`window.__t.clearPixel(window.__t.paneId(0), 25000)`);
  out.unknownWaitedMs = unknownRead.waitedMs;
  out.unknownClear = unknownRead.clear ? true : unknownRead.last;
  out.unknownPixel = unknownRead.px;

  // Each state reaches the canvas within about 2 seconds of main reporting it.
  out.timing = {};
  send('pane-status-view', { paneId: ids[0], state: 'working' });
  out.timing.working = await run(`window.__t.colourTime(${JSON.stringify(ids[0])}, ${JSON.stringify(out.tokens.working)})`);
  send('pane-status-view', { paneId: ids[1], state: 'attention' });
  out.timing.needs = await run(`window.__t.colourTime(${JSON.stringify(ids[1])}, ${JSON.stringify(out.tokens.needs)})`);
  out.liveNeeds = await run(`document.getElementById('makoAquariumLive').textContent`);
  send('pane-status-view', { paneId: ids[2], state: 'turn ended' });
  out.timing.ended = await run(`window.__t.colourTime(${JSON.stringify(ids[2])}, ${JSON.stringify(out.tokens.ended)})`);
  out.rowsAfter = await run(`window.__t.rows()`);
  out.live = await run(`document.getElementById('makoAquariumLive').textContent`);
  // The needs-you fish rises: it ends up above the others (higher = more urgent).
  await sleep(1500);
  out.after = await run(`aquarium.creatures().map((c) => ({ id: c.agentId, y: c.box.y, state: c.state }))`);
  out.canvasLabel = await run(`document.getElementById('makoTank').getAttribute('aria-label')`);

  // Keyboard focus on a crew row survives the list being rebuilt by a status update.
  await run(`document.querySelector('#makoCrewList .mk-aq-row[data-agent-id=${JSON.stringify(ids[2])}]').focus(); true`);
  send('pane-status-view', { paneId: ids[1], state: 'working' });
  await run(`window.__t.waitFor(() => window.__t.rows().some((r) => r.id === ${JSON.stringify(ids[1])} && r.state === 'working'))`);
  out.focusAfterUpdate = await run(`document.activeElement && document.activeElement.getAttribute('data-agent-id')`);
  send('pane-status-view', { paneId: ids[1], state: 'attention' });
  await run(`window.__t.waitFor(() => window.__t.rows().some((r) => r.id === ${JSON.stringify(ids[1])} && r.state === 'attention'))`);

  // Without reduced motion a working fish swims (so the reduced-motion check below can fail).
  const m0 = await run(`aquarium.creatures().find((c) => c.agentId === ${JSON.stringify(ids[0])}).box.x`);
  await sleep(800);
  out.workingMoved = (await run(`aquarium.creatures().find((c) => c.agentId === ${JSON.stringify(ids[0])}).box.x`)) !== m0;

  // Hidden means stopped: no frames on another tab, frames again back on the aquarium.
  const f0 = await run(`aquarium.state().loop.frames`);
  await sleep(500);
  out.framesShowing = (await run(`aquarium.state().loop.frames`)) - f0;
  await run(`document.getElementById('makoTab-control').click(); true`);
  await sleep(200);
  const h0 = await run(`aquarium.state().loop.frames`);
  await sleep(600);
  out.framesHidden = (await run(`aquarium.state().loop.frames`)) - h0;
  out.loopWhileHidden = await run(`aquarium.state().loop`);
  // A state change while hidden shows as soon as the tab is back.
  send('pane-status-view', { paneId: ids[0], state: 'idle' });
  await sleep(100);
  await run(`document.getElementById('makoTab-aquarium').click(); true`);
  out.timing.idleAfterShow = await run(`window.__t.colourTime(${JSON.stringify(ids[0])}, ${JSON.stringify(out.tokens.idle)})`);

  // A click on a creature opens its pane in the control room.
  await run(`window.__t.clickCreature(${JSON.stringify(ids[1])}); true`);
  await sleep(100);
  out.afterCreatureClick = await run(`({ tab: document.documentElement.getAttribute('data-mako-tab'), active: activeTermId })`);
  // A click on a crew row's button opens its pane too.
  await run(`document.getElementById('makoTab-aquarium').click(); true`);
  await sleep(100);
  await run(`document.querySelector('#makoCrewList .mk-aq-row[data-agent-id=${JSON.stringify(ids[2])}]').click(); true`);
  await sleep(100);
  out.afterRowClick = await run(`({ tab: document.documentElement.getAttribute('data-mako-tab'), active: activeTermId })`);

  const paneShown = (id) => `(() => { const r = terms.get(${JSON.stringify(id)}).pane.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`;
  // From the control room's Agents view: a click on a creature switches it to Terminals and shows the pane.
  await run(`document.getElementById('makoTab-control').click(); document.querySelector('.tab[data-tab="agents"]').click(); true`);
  await sleep(100);
  out.shownOnAgentsView = await run(paneShown(ids[1]));
  await run(`document.getElementById('makoTab-aquarium').click(); true`);
  await sleep(100);
  await run(`window.__t.clickCreature(${JSON.stringify(ids[1])}); true`);
  await sleep(150);
  out.afterAgentsViewClick = await run(`({ tab: document.documentElement.getAttribute('data-mako-tab'), active: activeTermId, shown: ${paneShown(ids[1])} })`);

  // When another pane fills the control room: a maximized pane in the classic grid is restored, a
  // docked pane's tab is brought forward.
  out.docked = await run(`paneIsDocked(${JSON.stringify(ids[0])})`);
  if (!out.docked) {
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(100);
    await run(`terms.get(${JSON.stringify(ids[2])}).pane.querySelector('.max').click(); true`);
    await sleep(100);
    out.maximizedBefore = await run(`paneMaximizer.maximizedId`);
    out.targetShownBefore = await run(paneShown(ids[0]));
    await run(`document.getElementById('makoTab-aquarium').click(); true`);
    await sleep(100);
    await run(`window.__t.clickCreature(${JSON.stringify(ids[0])}); true`);
    await sleep(150);
    out.afterMaximizedClick = await run(`({ tab: document.documentElement.getAttribute('data-mako-tab'), active: activeTermId, maximized: paneMaximizer.maximizedId, shown: ${paneShown(ids[0])} })`);
  } else {
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(100);
    out.targetShownBefore = await run(paneShown(ids[0]));
    await run(`document.getElementById('makoTab-aquarium').click(); true`);
    await sleep(100);
    await run(`window.__t.clickCreature(${JSON.stringify(ids[0])}); true`);
    await sleep(150);
    out.afterDockedClick = await run(`(() => { const p = layoutInstance.api().getPanel(${JSON.stringify(ids[0])}); return { tab: document.documentElement.getAttribute('data-mako-tab'), active: activeTermId, panelActive: !!(p && p.api && p.api.isActive), shown: ${paneShown(ids[0])} }; })()`);
  }

  // A click on empty water opens nothing.
  await run(`document.getElementById('makoTab-aquarium').click(); true`);
  await sleep(100);
  out.emptyClick = await run(`(() => {
    const cv = document.getElementById('makoTank'); const r = cv.getBoundingClientRect();
    const hit = aquarium.hitTest(1, 1);
    cv.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + 1, clientY: r.top + 1 }));
    return { hit, tab: document.documentElement.getAttribute('data-mako-tab') };
  })()`);

  // Closing a pane removes its creature.
  await run(`terms.get(${JSON.stringify(ids[0])}).closePane(); true`);
  await run(`window.__t.waitFor(() => window.__t.rows().length === 2)`);
  out.rowsAfterClose = await run(`window.__t.rows().map((r) => r.id)`);
  out.storedAfterClose = await run(`aquarium.creatureFor(${JSON.stringify(ids[0])})`);
  out.killed = ipc.ptyKill.slice();
  out.writes = ipc.ptyWrite.slice();
  out.log = (await run(`window.__t.log()`)).split('\n').filter((l) => l.startsWith('[aquarium]')).slice(-10);
  await park();
  return out;
}

// Claude status off (hooks never set up): the tank says so and where to turn it on, and a pane main
// refused to enroll says why. Then status is turned on: the note clears and that pane says to reopen.
async function scenarioStatusOff() {
  control.setup = setupState('disabled');
  try {
    await open('statusOff', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'aquarium', uiShowAquarium: true });
    const out = {};
    out.toolbar = await run(`window.__t.waitFor(() => { const n = document.querySelector('[data-pane-status-setup]'); return n && n.getAttribute('data-pane-status-setup') === 'disabled'; })`);
    out.noteEmptyTank = await run(`window.__t.note()`);
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(50);
    await run(`document.getElementById('newTermShell').click(); true`);
    await waitStarts(1);
    const id = ipc.ptyStart[0];
    send('pane-status-view', { paneId: id, state: 'unknown', reason: 'not-enrolled' });
    await run(`document.getElementById('makoTab-aquarium').click(); window.__t.waitFor(() => window.__t.rows().length === 1 && /Status off/.test(window.__t.rows()[0].text))`);
    await sleep(200);
    out.note = await run(`window.__t.note()`);
    out.row = await run(`window.__t.rows()[0]`);
    out.creature = await run(`aquarium.creatures()[0]`);
    out.paneId = await run(`window.__t.paneId(0)`);
    out.pixel = await run(`window.__t.pixel(window.__t.paneId(0))`);
    out.idle = await run(`window.ccUiTokens.SHARED_TOKENS['status-idle']`);
    // Status is turned on: main pushes the new setup state.
    send('pane-status-setup-state', setupState('ready'));
    out.noteClearedAfterOn = await run(`window.__t.waitFor(() => window.__t.note().text === '')`);
    out.rowAfterOn = await run(`window.__t.rows()[0]`);
    out.log = (await run(`window.__t.log()`)).split('\n').filter((l) => l.startsWith('[aquarium]'));
    await park();
    return out;
  } finally {
    control.setup = setupState('ready');
  }
}

// Under reduced motion the fish hold still but keep their colours.
async function scenarioReducedMotion() {
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  try {
    await open('reducedMotion', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'aquarium', uiShowAquarium: true });
    const out = {};
    out.matches = await run(`window.matchMedia('(prefers-reduced-motion: reduce)').matches`);
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(50);
    await run(`document.getElementById('newTermShell').click(); true`);
    await waitStarts(1);
    const id = ipc.ptyStart[0];
    send('pane-status-view', { paneId: id, state: 'working' });
    await run(`document.getElementById('makoTab-aquarium').click(); window.__t.waitFor(() => window.__t.rows().length === 1)`);
    const want = await run(`window.ccUiTokens.SHARED_TOKENS['status-working']`);
    out.colourMs = await run(`window.__t.colourTime(${JSON.stringify(id)}, ${JSON.stringify(want)})`);
    const f0 = await run(`aquarium.state().loop.frames`);
    const a = await run(`aquarium.creatures()[0].box`);
    await sleep(800);
    const b = await run(`aquarium.creatures()[0].box`);
    out.moved = a.x !== b.x || a.y !== b.y;
    // Frames drawn in that same window, so "held still" is measured while the tank was drawing.
    out.framesInWindow = (await run(`aquarium.state().loop.frames`)) - f0;
    await park();
    return out;
  } finally {
    try { await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [] }); dbg.detach(); } catch { /* the next scenario loads fresh */ }
  }
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('aquarium-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (!details.url.startsWith('file:') && !details.url.startsWith('devtools:') && !details.url.startsWith('about:')) {
      remote.push(details.url.slice(0, 200));
      callback({ cancel: true });
      return;
    }
    callback({ cancel: false });
  });

  ipcMain.handle('get-settings', async () => { await control.gate; return Object.assign({}, control.settings); });
  ipcMain.handle('save-settings', () => ({ ok: true }));
  ipcMain.handle('list-repos', () => ({ repos: ['D:\\Workspace\\AgentCommandCenter'], selectedRepo: 'D:\\Workspace\\AgentCommandCenter' }));
  ipcMain.handle('list-worktrees', () => []);
  ipcMain.handle('repo-github-url', () => '');
  ipcMain.handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  ipcMain.handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  ipcMain.handle('tlog-reset', () => ({ ok: true }));
  ipcMain.handle('pane-status-get-setup-state', () => ({ ok: true, setup: Object.assign({}, control.setup) }));
  // Main issues pane ids (pty-reserve) and the renderer passes the id beside the options, as
  // preload.js sends them since #325.
  ipcMain.handle('pty-reserve', () => ({ ok: true, id: 'pty' + (++paneSequence) }));
  ipcMain.on('pty-release', () => {});
  ipcMain.handle('pty-start', (_e, _o, id) => { ipc.ptyStart.push(id || 'unknown'); return { ok: true, id }; });
  ipcMain.on('pty-kill', (_e, id) => { ipc.ptyKill.push(id); });
  ipcMain.on('pty-write', (_e, p) => { ipc.ptyWrite.push({ id: p && p.id, data: p && p.data }); });
  ipcMain.on('pty-resize', () => {});
  ipcMain.handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  ipcMain.handle('clipboard-read', () => ({ ok: true, text: '' }));
  ipcMain.handle('clipboard-write', () => ({ ok: true }));
  ipcMain.handle('open-external', () => ({ ok: true }));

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
  const watchdog = setTimeout(() => {
    process.stdout.write(JSON.stringify({ ok: false, fatal: { scenario: 'watchdog', error: 'over budget' }, scenarios }) + '\n');
    app.exit(1);
  }, 3 * 60 * 1000);
  for (const [name, fn] of [['tank', scenarioTank], ['statusOff', scenarioStatusOff], ['reducedMotion', scenarioReducedMotion]]) {
    try { scenarios[name] = await fn(); progress(`${name}: done`); }
    catch (e) { fatal = { scenario: name, error: String((e && e.message) || e) }; progress(`${name}: FAILED ${fatal.error}`); break; }
  }
  clearTimeout(watchdog);
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
