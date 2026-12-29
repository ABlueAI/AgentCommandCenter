// S100 part (c), the New agent window: APPLICATION harness. Real Electron, real preload, real renderer,
// only main replaced (as agent-list-app-harness.js does it), and REAL key presses and clicks sent to
// the window. Output is one JSON document on stdout; `new-agent-window-app-integration.test.js` reads
// it. With MAKO_NEW_AGENT_SHOTS set to a folder it only writes a picture at the three sizes row S100 names.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const STEP_MS = 20000;
const SHOTS = process.env.MAKO_NEW_AGENT_SHOTS || '';
const REPO = '/projects/demo-app';
const ROLES = ['builder', 'reviewer', 'codebase-scout', 'web-scout', 'source-scout', 'operator', 'video-scout', 'page-reader', 'plain'];

let win = null;
let made = [];
let started = [];
let paneSequence = 0;
const trees = [{ path: REPO, branch: 'main', head: '0'.repeat(40) }];
const consoleErrors = [];

function withTimeout(p, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), STEP_MS); })]).finally(() => clearTimeout(t));
}
const run = (source, label) => withTimeout(win.webContents.executeJavaScript(source, true), label || source.slice(0, 80));
const until = (cond, label) => run(`(async () => { const end = Date.now() + 10000; while (Date.now() < end) { if (${cond}) return true; await new Promise((r) => setTimeout(r, 25)); } throw new Error('never: ' + ${JSON.stringify(label)}); })()`, label);
const settle = () => new Promise((r) => setTimeout(r, 250));
const isOpen = () => run(`!document.getElementById('modal').classList.contains('hidden')`);

async function press(keyCode, modifiers = []) {
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await settle();
}
async function mouse(sel) {
  const at = await run(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); n.scrollIntoView({ block: 'nearest' }); const q = n.getBoundingClientRect(); return { x: Math.round(q.left + q.width / 2), y: Math.round(q.top + q.height / 2) }; })()`, `find ${sel}`);
  for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...at });
  await settle();
}
const focus = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).focus(); true`, `focus ${sel}`);
async function open() {
  if (await isOpen()) await mouse('#modalCancel');
  await mouse('#newAgent');
  await until(`!document.getElementById('modal').classList.contains('hidden')`, 'the New Agent window opens');
}

const out = {};
const steps = {
  async rows() {
    await open();
    out.rows = await run(`Array.from(document.querySelectorAll('.role-choices .choice')).map((b) => {
      const line = b.querySelector('.role-line');
      const box = line.getBoundingClientRect();
      return { role: b.dataset.role, name: b.querySelector('.role-name').textContent, line: line.textContent,
        oneLine: box.height < 24 && line.scrollWidth <= line.clientWidth + 1 && b.scrollWidth <= b.clientWidth + 1 };
    })`);
    out.labels = await run(`${JSON.stringify(ROLES)}.map((r) => ROLES[r] ? ROLES[r].label : 'Plain')`);
    out.sizes = [];
    // Video Scout has the longest set of options.
    await mouse('.role-choices [data-role="video-scout"]');
    for (const [w, h] of [[1960, 1240], [1280, 800], [980, 640]]) {
      win.setContentSize(w, h);
      await until(`window.innerWidth === ${w}`, `${w} wide`);
      out.sizes.push(await run(`(() => { const q = document.getElementById('modalCreate').getBoundingClientRect(); return { w: ${w}, seen: document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2) === document.getElementById('modalCreate') }; })()`));
    }
    win.setContentSize(1440, 1000);
    await until('window.innerWidth === 1440', 'the usual window');
  },
  // Every role is still there to click, shows its own options, and is the one marked as chosen.
  async chosen() {
    out.chosen = [];
    for (const role of ROLES) {
      await mouse(`.role-choices [data-role="${role}"]`);
      out.chosen.push(await run(`({ role: state.chosenRole, pressed: Array.from(document.querySelectorAll('.role-choices [aria-pressed="true"]')).map((b) => b.dataset.role),
        shown: ['builderOpts', 'targetRow', 'cliRow', 'videoScoutOpts', 'pageReaderOpts'].filter((id) => !document.getElementById(id).classList.contains('hidden')) })`));
    }
  },
  async enterStarts() {
    await open();
    for (const c of 'Fix it') win.webContents.sendInputEvent({ type: 'char', keyCode: c });
    await press('Return');
    await until('terms.size === 1', 'the first pane');
    out.fromName = { made: made.slice(), started: started.length, open: await isOpen() };
    // Click a role, then Enter: the cursor is on that role's row.
    made = [];
    await open();
    await mouse('.role-choices [data-role="plain"]');
    await press('Return');
    await until('terms.size === 2', 'the second pane');
    out.fromRow = { made: made.slice(), open: await isOpen() };
  },
  async enterDoesNot() {
    made = []; started = [];
    const before = await run('terms.size');
    await open();
    out.not = {};
    await press('Return', ['isautorepeat']);
    out.not.held = await isOpen();
    await focus('.role-choices [data-role="reviewer"]');
    await press('Return');
    out.not.otherRow = { open: await isOpen(), role: await run('state.chosenRole') };
    await mouse('.role-choices [data-role="video-scout"]');
    await focus('#analysisFocusInput');
    await press('Return');
    out.not.notes = { open: await isOpen(), text: await run(`document.getElementById('analysisFocusInput').value`) };
    await focus('#videoModelSelect');
    await press('Return');
    out.not.dropdown = await isOpen();
    await press('Escape');
    if (!(await isOpen())) await open();
    await focus('#modalCancel');
    await press('Return');
    out.not.cancel = await isOpen();
    out.not.nothing = { made: made.length, started: started.length, panes: (await run('terms.size')) - before };
  },
};

async function shots() {
  for (const [w, h] of [[1960, 1240], [1280, 800], [980, 640]]) {
    win.setContentSize(w, h);
    await until(`window.innerWidth === ${w}`, `${w} wide`);
    await open();
    await settle();
    fs.writeFileSync(path.join(SHOTS, `${w}.png`), (await win.webContents.capturePage()).toPNG());
  }
}

app.whenReady().then(async () => {
  const handle = (name, fn) => ipcMain.handle(name, (_e, ...a) => fn(...a));
  handle('get-settings', () => ({ theme: 'obsidian', projectsRoot: '/projects', selectedRepo: REPO, uiLayout: 'tabs', uiTab: 'control' }));
  handle('save-settings', () => ({ ok: true }));
  handle('list-repos', () => ({ repos: [REPO], selectedRepo: REPO }));
  handle('list-worktrees', () => trees);
  handle('new-agent', (req) => {
    made.push(req);
    const id = `agentaa${trees.length}`;
    trees.push({ path: `/projects/worktrees/${id}`, branch: `agent/${id}`, head: String(trees.length).repeat(40) });
    return { ok: true, worktree: `/projects/worktrees/${id}`, branch: `agent/${id}`, id };
  });
  handle('session-resume-offer', () => ({ ok: true, rows: [] }));
  handle('dockview-layout-load', () => ({ ok: true, layout: null }));
  handle('agent-prs', () => ({ ok: true, prs: [] }));
  handle('repo-github-url', () => '');
  handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  handle('tlog-reset', () => ({ ok: true }));
  handle('pty-reserve', () => ({ ok: true, id: `pty${++paneSequence}` }));
  handle('pty-start', (opts, id) => { started.push(id); return { ok: true, id }; });
  for (const name of ['pty-release', 'pty-kill', 'pty-write', 'pty-resize']) ipcMain.on(name, () => {});
  handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  handle('crew-presets-list', () => ({ ok: true, crews: [] }));
  handle('quick-links-list', () => ({ ok: true, links: [] }));
  handle('quick-links-presets-list', () => ({ ok: true, presets: [] }));
  handle('clipboard-read', () => ({ ok: true, text: '' }));

  const ses = session.fromPartition('new-agent-window-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|blob|data):/.test(d.url) }));
  win = new BrowserWindow({
    show: false, width: 1440, height: 1000, useContentSize: true,
    webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(String(message).slice(0, 300)); });

  let fatal = null;
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), 'loadFile');
    await until(`document.getElementById('newAgent').onclick && state.repo && document.querySelector('.dockview-prototype-status')`, 'the page is up');
  } catch (e) { fatal = `load: ${e.message}`; }
  for (const [name, step] of Object.entries(SHOTS ? { shots } : steps)) {
    if (fatal) break;
    try { await step(); } catch (e) { fatal = `${name}: ${String((e && e.message) || e)}`; }
  }
  if (fatal) { try { out.log = await run(`document.getElementById('logView').textContent.slice(-2500)`); } catch { /* the failure stands */ } }
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, out, consoleErrors: consoleErrors.slice(0, 20) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
