// Issue #1212: no task node lies over the Mako button (the one that opens "What Mako knows").
// APPLICATION harness: real Electron, real preload, real renderer; only main is replaced.
//
// Loads `renderer/index.html` through the REAL `preload.js`, opens made-up agents, and at four
// window sizes measures where the button and the nodes are and what a click at 81 points of the
// button would reach. Then it clicks the middle of the button with a real mouse press.
// MAKO_SHOTS=<folder> also saves a picture at each size; MAKO_SIZES=[[1320,860]] measures others.
//
// Output is one JSON document on stdout; `brain-mako-button-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
const SIZES = process.env.MAKO_SIZES ? JSON.parse(process.env.MAKO_SIZES) : [[1440, 900], [1200, 860], [1024, 768], [980, 640]];
const SHOTS = process.env.MAKO_SHOTS || '';
let paneSequence = 0;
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
async function until(fn, ms) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await fn()) return true; await sleep(20); } return false; }
const send = (channel, payload) => win.webContents.send(channel, payload);
const progress = (line) => process.stderr.write(`[brain-mako-button] ${line}\n`);
// Three frames, so a layout and the ResizeObserver it wakes have both run.
const frames = () => run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');

const MEASURE = `(() => {
  const btn = document.getElementById('makoShark');
  btn.scrollIntoView({ block: 'end' });
  const box = (n) => { const r = n.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; };
  const f = document.getElementById('makoStageField').getBoundingClientRect();
  const b = box(btn);
  const nodes = Array.from(document.querySelectorAll('#makoStageField .mk-node[data-task]')).map((n) => {
    const r = box(n);
    const at = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2);
    return Object.assign(r, { id: n.getAttribute('data-task'), own: !!at && (at === n || n.contains(at)) });
  });
  let free = 0;
  for (let i = 1; i < 10; i++) for (let j = 1; j < 10; j++) {
    const at = document.elementFromPoint(b.l + (b.r - b.l) * i / 10, b.t + (b.b - b.t) * j / 10);
    if (at && (at === btn || btn.contains(at))) free += 1;
  }
  return {
    window: [innerWidth, innerHeight], stage: { t: f.top, h: f.height }, button: b, free, nodes,
    over: nodes.filter((n) => n.l < b.r - 0.5 && b.l < n.r - 0.5 && n.t < b.b - 0.5 && b.t < n.b - 0.5).map((n) => n.id),
    outside: nodes.filter((n) => n.l < f.left - 1 || n.r > f.right + 1 || n.t < f.top - 1 || n.b > f.bottom + 1).map((n) => n.id),
  };
})()`;

async function measureAll(name) {
  const out = [];
  for (const [w, h] of SIZES) {
    win.setContentSize(w, h);
    // A machine with a smaller screen may not give the size asked for; the report says what it was.
    await until(() => run(`innerWidth === ${w} && innerHeight === ${h}`), 1500);
    await frames();
    out.push(Object.assign({ asked: [w, h] }, await run(MEASURE)));
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${name}-${w}x${h}.png`), (await win.webContents.capturePage()).toPNG());
  }
  return out;
}

async function openPanes(states) {
  await run(`document.getElementById('makoTab-control').click(); true`);
  for (const state of states) {
    const n = started.length;
    await run(`document.getElementById('makoTab-control').click(); document.getElementById('newTermShell').click(); true`);
    if (!await until(() => started.length === n + 1)) throw new Error(`pane ${n + 1} did not open`);
    send('pty-data', { id: started[n], data: 'Building the stage\r\n' });
    await sleep(100);
    send('pane-status-view', { paneId: started[n], state });
  }
  await run(`document.getElementById('makoTab-brain').click(); true`);
  if (!await until(async () => { await run('brainRefresh(); true'); return run(`document.querySelectorAll('#makoStageField .mk-node[data-task]').length === ${started.length}`); })) throw new Error('the nodes did not show');
}

const scenarios = {
  // Three agents, as when the fault was found: two waiting, one working (the bottom row).
  async three(out) {
    await openPanes(['attention', 'attention', 'working']);
    out.sizes = await measureAll('three');
    // The smallest size is still up. A press on the button's middle opens What Mako knows.
    const b = out.sizes[out.sizes.length - 1].button;
    const at = { x: Math.round((b.l + b.r) / 2), y: Math.round((b.t + b.b) / 2), button: 'left', clickCount: 1 };
    win.webContents.sendInputEvent(Object.assign({ type: 'mouseDown' }, at));
    win.webContents.sendInputEvent(Object.assign({ type: 'mouseUp' }, at));
    out.opened = await until(() => run(`document.getElementById('makoKnows').hidden === false`), 5000);
    out.focusId = await run('brainStage.state().focusId');
    await run(`document.getElementById('makoKnows').hidden = true; true`);
  },
  // The note under the button's name gets longer (a shark that could not be drawn says why), with
  // no redraw of the nodes: the button grows and must still be free.
  async note(out) {
    const height = 'document.getElementById("makoShark").offsetHeight';
    const before = await run(height);
    await run(`document.getElementById('makoSharkNote').textContent = 'The shark could not be drawn on this graphics card, so its shape stays hidden until Mako starts again'; true`);
    await frames();
    out.grew = (await run(height)) > before;
    out.at = await run(MEASURE);
    await run(`document.getElementById('makoSharkNote').textContent = ''; true`);
  },
  // Eight agents in four rows: the rows move up without leaving the stage or hiding one another.
  async eight(out) {
    await openPanes(['turn ended', 'turn ended', 'working', 'idle', 'idle']);
    out.sizes = await measureAll('eight');
  },
};

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-mako-button-app-harness', { cache: false });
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
    'open-external': () => ({ ok: true }),
    'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records: [] }),
  };
  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
  for (const channel of ['pty-write', 'pty-release', 'pty-kill', 'pty-resize']) ipcMain.on(channel, () => {});

  win = new BrowserWindow({
    show: false, width: 1440, height: 900, useContentSize: true,
    webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.show();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const report = {};
  let fatal = null;
  let reported = false;
  const done = () => {
    if (reported) return;
    reported = true;
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios: report, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 2 * 60 * 1000);
  let at = 'start';
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), STEP_TIMEOUT_MS, 'loadFile');
    if (!await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && !!document.getElementById('makoBrain') && typeof document.getElementById('newTermShell').onclick === 'function'`))) throw new Error('Mako did not start');
    win.focus(); win.webContents.focus();
    for (const [name, fn] of Object.entries(scenarios)) { at = name; report[name] = {}; await fn(report[name]); progress(`${name}: done`); }
  } catch (e) { fatal = { scenario: at, error: String((e && e.message) || e) }; progress(`${at}: FAILED ${fatal.error}`); }
  clearTimeout(watchdog);
  done();
});
