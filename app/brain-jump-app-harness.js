// S18: the jump key (F8) on the brain tab. APPLICATION harness: real Electron, real preload, real
// renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js`,
// `needs-you-strip.js` and `brain-stage.js` the way `brain-app-harness.js` does (only main is
// replaced), with real F8 presses through Electron's input pipeline. Every `pty-write` is recorded
// where main would receive it.
//
// Output is one JSON document on stdout; `brain-jump-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
let paneSequence = 0;
const writes = [];
const started = [];
const remote = [];
const consoleErrors = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
const run = (source) => withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label) {
  const end = Date.now() + 8000;
  while (Date.now() < end) { if (await fn()) return; await sleep(20); }
  throw new Error(`never happened: ${label}`);
}
const send = (channel, payload) => win.webContents.send(channel, payload);
const progress = (line) => process.stderr.write(`[brain-jump] ${line}\n`);

// One real key press; returns once the page has had its release, so all the press did is done.
// The release is watched on document, below the strip's own window listener.
async function press(keyCode, modifiers) {
  const before = await run('window.__ups');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await until(() => run(`window.__ups > ${before}`), `the page gets ${keyCode}`);
}
// What Blue sees after a press.
const seen = () => run(`(() => {
  const a = document.activeElement;
  const card = document.querySelector('#makoBrainRight .mk-focus-card, #makoBrainRight [data-action="backToRightNow"]');
  return {
    tab: document.documentElement.getAttribute('data-mako-tab'),
    focusId: brainStage.state().focusId,
    node: a && a.classList.contains('mk-node') ? a.getAttribute('data-task') : null,
    card: !!card,
    terminal: Array.from(terms.keys()).find((id) => terms.get(id).term.textarea === a) || null,
  };
})()`);
async function f8() { await press('F8'); return seen(); }
const brainTab = async () => {
  await run(`document.getElementById('makoTab-brain').click(); true`);
  await until(() => run(`document.documentElement.getAttribute('data-mako-tab') === 'brain'`), 'the brain tab shows');
};
async function openPanes(n) {
  const from = started.length;
  for (let i = 0; i < n; i++) {
    await run(`document.getElementById('makoTab-control').click(); document.getElementById('newTermShell').click(); true`);
    await until(() => started.length === from + i + 1, `pane ${i + 1} opens`);
  }
  await brainTab();
  return started.slice(from);
}
async function status(id, state) {
  send('pane-status-view', { paneId: id, state });
  await sleep(30); // the wait starts when the status arrives: keep two waits apart
}
const nodeState = (id, state) => until(() => run(`(() => { brainRefresh(); const n = brainStage.state().tasks.find((t) => t.id === ${JSON.stringify(id)}); return !!n && n.state === ${JSON.stringify(state)}; })()`), `${id} is ${state}`);

const line = () => run(`document.getElementById('makoStageFindStatus').textContent`);
const freeze = () => run(`document.getElementById('makoStagePause').click(); true`);
async function scenario(out) {
  const [a, b, c] = await openPanes(3);
  out.ids = [a, b, c];
  // Nothing waits: the stage says so and nothing moves.
  for (const id of [a, b, c]) await status(id, 'working');
  await nodeState(c, 'working');
  out.none = await f8();
  out.noneSaid = await line();

  // b has waited longest, then a; c works.
  await status(b, 'attention'); await status(a, 'attention');
  await nodeState(a, 'needs'); await nodeState(b, 'needs');
  out.lineOnceRed = await line(); // no key pressed: the line about nobody waiting is gone
  out.first = await f8();
  // The stage's own redraw, as its timer runs it, leaves the keyboard on the node.
  await run('brainRefresh(); true');
  out.afterRedraw = await seen();
  out.second = await f8();
  out.wraps = await f8();
  // Ctrl+F8 is not the jump key.
  await press('F8', ['control']);
  out.ctrl = await seen();
  // b is answered: F8 goes to the oldest that still waits.
  await status(b, 'working'); await nodeState(b, 'working');
  out.afterAnswer = await f8();

  // From another node Blue clicked, with "What Mako knows" open over the card.
  await run(`document.querySelector('#makoStageField [data-task="${c}"]').click(); knowsToggle(true); true`);
  out.knowsWasOpen = await run(`!document.getElementById('makoKnows').hidden`);
  out.fromKnows = await f8();
  out.knowsOpen = await run(`!document.getElementById('makoKnows').hidden`);

  // A pane that turned red a moment ago, before any redraw, is found. The status and the key arrive
  // together, so the stage has not drawn it yet.
  await status(a, 'working'); await nodeState(a, 'working');
  out.fresh = await run(`(() => {
    brainStage.focusTask(null);
    window.ccBrainStageTest = brainStage.state().tasks.filter((t) => t.state === 'needs').length;
    brainNoteStatus({ paneId: ${JSON.stringify(c)}, state: 'attention' });
    const drawn = brainStage.state().tasks.filter((t) => t.state === 'needs').length;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', code: 'F8', cancelable: true, bubbles: true }));
    return { before: window.ccBrainStageTest, drawn, focusId: brainStage.state().focusId };
  })()`);
  await status(c, 'attention');

  // A frozen view may be out of date: the key goes to the pane, as in the control room.
  await freeze();
  out.frozen = await f8();
  await brainTab();
  await freeze();
  // In the control room it stays the pane's key, with the stage live and another terminal in front.
  await status(b, 'attention'); await nodeState(b, 'needs');
  await run(`document.getElementById('makoTab-control').click(); layoutInstance.api().getPanel(${JSON.stringify(a)}).api.setActive(); terms.get(${JSON.stringify(a)}).term.focus(); true`);
  out.controlFrom = await seen();
  out.control = [await f8(), await f8()].map((s) => [s.tab, s.terminal]).sort();
  await brainTab();

  // Only a failed agent is red: F8 stops there; a frozen view never says that nothing waits.
  await status(b, 'failed'); await status(c, 'working');
  await nodeState(b, 'needs'); await nodeState(c, 'working');
  await run(`brainStage.focusTask(null); true`);
  out.failed = await f8();
  await freeze();
  out.failedFrozen = await f8();
  out.failedFrozenSaid = await line();
  await status(a, 'attention'); await run('brainRefresh(); true');
  out.lineOnceAsked = await line(); // still frozen
  await status(a, 'working'); await f8();
  await freeze();
  await run('brainRefresh(); true');
  out.lineAfterResume = await line();
  // A redraw that fails: no jump to an old node, no all-clear, and Logs say so.
  await run(`window.__inputs = brainInputs; brainInputs = () => { throw new Error('planted'); }; brainStage.focusTask(null); true`);
  out.broken = await f8();
  out.brokenSaid = await line();
  await run(`brainInputs = window.__inputs; true`);
  // The jump itself fails: the key still reaches the pane that asks.
  await status(a, 'attention'); await nodeState(a, 'needs');
  await run(`window.__jump = brainStage.jumpToRed; brainStage.jumpToRed = () => { throw new Error('planted'); }; true`);
  out.jumpFailed = await f8();
  await run(`brainStage.jumpToRed = window.__jump; true`);
  await brainTab();

  // Claude Code's idle reminder: the status says attention, so the strip counts a and c, but the
  // stage shows their turns as ended (as #1076's screen check does; stood in for here). F8 stays.
  await run(`window.__reminds = new Set(${JSON.stringify([a, c])});
    brainInputs = () => window.__inputs().map((p) => (window.__reminds.has(p.id) && p.status === 'attention' ? { ...p, status: 'turn ended' } : p)); true`);
  await status(b, 'working'); await status(c, 'attention');
  await nodeState(a, 'ended'); await nodeState(c, 'ended'); await nodeState(b, 'working');
  await run(`brainStage.focusTask(null); true`);
  out.remindStrip = await run('needsYouStrip.waiting().length');
  out.remind = await f8();
  await run('brainRefresh(); true');
  out.remindSaid = await line();
  // One that the stage can't read (status unknown) may be asking: the key still reaches its pane.
  await run(`window.__reminds.delete(${JSON.stringify(c)}); window.__inputs2 = brainInputs;
    brainInputs = () => window.__inputs2().map((p) => (p.id === ${JSON.stringify(c)} ? { ...p, status: 'unknown' } : p)); true`);
  await nodeState(c, 'idle');
  out.remindUnknown = [await f8(), (await brainTab(), await f8())];
  await brainTab();
  await run(`brainInputs = window.__inputs; true`);
  await status(a, 'working'); await status(b, 'working');

  // Asking, stalled and failed alike, in the stage's order; then folded by kind, from group to group.
  out.kinds = await run(`(() => {
    const now = Date.now(); const min = 60000;
    const p = (id, status, ago, role, silent) => ({ id, title: id, repo: 'r', role, status, statusSince: now - ago * min, lastOutputAt: now - (silent || 0) * min, lines: [] });
    const red = [p('asks', 'attention', 10, 'scout'), p('stalled', 'working', 30, 'builder', 25), p('failed', 'failed', 20, 'scout')];
    const go = (n) => Array.from({ length: n }, () => { const id = brainStage.jumpToRed(); return [id, brainStage.state().expanded, document.activeElement.getAttribute('data-task')]; });
    brainStage.focusTask(null); brainStage.update(red);
    const few = go(4).map((x) => x[0]);
    const sel = document.getElementById('makoStageGroup');
    sel.value = 'kind'; sel.dispatchEvent(new Event('change'));
    brainStage.focusTask(null);
    brainStage.update(red.concat(Array.from({ length: 7 }, (_, i) => p('w' + i, 'working', 1, 'builder'))));
    const many = go(3);
    sel.value = 'repo'; sel.dispatchEvent(new Event('change'));
    brainRefresh();
    return { few, many };
  })()`);

  // More than 8 agents fold into one node per repo: the folded node opens and the agent has the keyboard.
  const more = await openPanes(7);
  for (const id of more) await status(id, 'working');
  const last = more[more.length - 1];
  await status(c, 'working');
  await status(last, 'attention');
  await nodeState(last, 'needs'); await nodeState(c, 'working');
  await run(`brainStage.focusTask(null); true`);
  out.foldedBefore = await run(`document.querySelectorAll('#makoStageField [data-task]').length`);
  out.folded = await f8();
  out.last = last;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-jump-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = details.url.startsWith('file:') || details.url.startsWith('devtools:') || details.url.startsWith('about:');
    if (!local) remote.push(details.url.slice(0, 200));
    callback({ cancel: !local });
  });
  const handlers = {
    'get-settings': () => ({ theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' }),
    'save-settings': (_e, partial) => ({ ...partial }),
    'list-repos': () => ({ repos: ['D:\\Workspace\\AgentCommandCenter'], selectedRepo: 'D:\\Workspace\\AgentCommandCenter' }),
    'list-worktrees': () => [],
    'repo-github-url': () => '',
    'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }),
    'get-agent-token-status': () => ({ ok: true, hasToken: true }),
    'tlog-reset': () => ({ ok: true }),
    'pty-reserve': () => ({ ok: true, id: `pty${++paneSequence}` }),
    'pty-start': (_e, _o, id) => { started.push(id); return { ok: true, id }; },
    'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
    'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records: [] }),
  };
  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
  ipcMain.on('pty-write', (_e, p) => { writes.push({ id: p && p.id, data: p && p.data }); });
  for (const channel of ['pty-release', 'pty-kill', 'pty-resize']) ipcMain.on(channel, () => {});

  win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.show();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const jump = {};
  let fatal = null;
  let reported = false;
  const done = () => {
    if (reported) return;
    reported = true;
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios: { jump }, writes, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 2 * 60 * 1000);
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), STEP_TIMEOUT_MS, 'loadFile');
    await run(`window.__ups = 0; document.addEventListener('keyup', () => { window.__ups += 1; }, true); true`);
    await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && !!document.getElementById('makoBrain') && typeof document.getElementById('newTermShell').onclick === 'function'`), 'Mako starts');
    win.focus(); win.webContents.focus();
    await scenario(jump);
    progress('done');
  } catch (e) { fatal = { scenario: 'jump', error: String((e && e.message) || e) }; progress(`FAILED ${fatal.error}`); }
  clearTimeout(watchdog);
  done();
});
