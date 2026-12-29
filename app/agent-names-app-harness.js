// S100 part (f), the agent's name everywhere: APPLICATION harness. Real Electron, real preload, real
// renderer and Dockview, with only main replaced (the way agent-list-app-harness.js does it). The names
// go through the REAL agent-records.js file, the REAL session-resume.js offer and the REAL
// dockview-layout-store.js file in a throwaway folder, and "a restart" makes all three again from
// that folder and loads the page anew, with pane ids starting at pty1 again.
//
// Output is one JSON document on stdout; `agent-names-app-integration.test.js` reads it. With
// MAKO_NAMES_SHOTS set to a folder, it also writes a picture at the three sizes row S100 names.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { createAgentRecordStore, makeRecord } = require('./agent-records');
const { createLayoutStore } = require('./dockview-layout-store');
const { offerView } = require('./session-resume');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const STEP_MS = 20000;
const DATA = process.env.MAKO_NAMES_DATA;   // the test's throwaway folder
const SHOTS = process.env.MAKO_NAMES_SHOTS || '';
const REPO = path.join(DATA, 'demo-app');
const IDS = ['agentaaa', 'agentbbb'];
const now = new Date();

let win = null;
let records, layouts, paneSequence, saved, resumeRows, started;
const trees = [{ path: REPO, branch: 'main', head: '0'.repeat(40) }];
const consoleErrors = [];

// What a start of Mako does: read everything from disk again.
function startMain() {
  records = createAgentRecordStore({ userDataDir: DATA });
  layouts = createLayoutStore({ userDataDir: DATA });
  paneSequence = 0;
  started = [];
}
function recordOf(folder) {
  const listed = records.list();
  if (!listed.ok) return { unread: true };
  return { record: listed.records.find((r) => r.worktree === folder) || null };
}

function withTimeout(p, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), STEP_MS); })]).finally(() => clearTimeout(t));
}
const run = (source, label) => withTimeout(win.webContents.executeJavaScript(source, true), label || source.slice(0, 80));
const until = (cond, label) => run(`(async () => { const end = Date.now() + 10000; while (Date.now() < end) { if (${cond}) return true; await new Promise((r) => setTimeout(r, 25)); } throw new Error('never: ' + ${JSON.stringify(label)}); })()`, label);
const click = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).click(); true`, `click ${sel}`);

// Every place the name shows, read from the page.
const READ = `(async () => {
  const texts = (sel) => Array.from(document.querySelectorAll(sel)).map((n) => n.textContent);
  const out = {
    list: texts('#agentList .agent-row .name'),
    // A pane behind another tab is out of the page, so its header is read from the pane itself.
    panes: Array.from(terms.values()).map((t) => t.pane.querySelector('.term-head .name').textContent),
    tabs: texts('.dv-default-tab-content'),
    // Drawn, not only in the page: how wide each tab's words are, and whether they lie inside the window.
    drawn: Array.from(document.querySelectorAll('.dv-default-tab-content')).map((n) => {
      const q = n.getBoundingClientRect();
      const hit = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      return { width: Math.round(q.width), seen: hit === n };
    }),
    resume: texts('#resumeHost .resume-label'),
    notes: texts('#agentNamesNote').concat(texts('#resumeHost .resume-offer > .resume-warn')),
  };
  document.getElementById('makoPaletteOpen').click();
  out.palette = texts('#makoPaletteList .mk-palette-label').filter((t) => t.startsWith('Agent: '));
  document.getElementById('makoPaletteInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return out;
})()`;

async function load() {
  startMain();
  await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), 'loadFile');
}

async function newAgent(name, task, panes) {
  await click('#newAgent');
  await click('#modal [data-role="builder"]');
  await run(`document.getElementById('taskName').value = ${JSON.stringify(name)}; document.getElementById('agentTaskText').value = ${JSON.stringify(task)}; true`);
  await click('#modalCreate');
  await until(`terms.size === ${panes} && document.querySelectorAll('.dv-default-tab-content').length === ${panes}`, `the pane of agent ${panes}`);
}

async function layout(id, done) {
  await run(`document.getElementById(${JSON.stringify(id)}).click(); true`);
  await until(`document.querySelector('.dockview-prototype-status').textContent.startsWith(${JSON.stringify(done)})`, done);
}

async function shots() {
  if (!SHOTS) return;
  for (const [w, h] of [[1960, 1240], [1280, 800], [980, 640]]) {
    win.setContentSize(w, h);
    await new Promise((r) => setTimeout(r, 700));
    fs.writeFileSync(path.join(SHOTS, `${w}.png`), (await win.webContents.capturePage()).toPNG());
  }
}

const out = {};
const steps = {
  // Blue names one agent and leaves the other without a name.
  async made() {
    await load();
    await until(`document.getElementById('newAgent').onclick && document.querySelector('.dockview-prototype-status')`, 'the page is up');
    await newAgent('Fix the password page', '', 1);
    await newAgent('', 'Add a search bar', 2);
    out.made = await run(READ);
    await layout('dvSaveArrangement', 'Arrangement saved');
    out.savedTitles = Object.values(saved.panels).map((p) => p.title);
    await layout('dvRestoreArrangement', 'Saved arrangement restored');
    out.restored = await run(READ);
    await layout('dvResetArrangement', 'Current arrangement reset');
    out.reset = await run(READ);
    // Side by side in the smallest of the three window sizes: the least room a tab gets.
    win.setContentSize(980, 640);
    await until('window.innerWidth === 980', 'the small window');
    await new Promise((r) => setTimeout(r, 300));
    out.small = await run(READ);
    await shots();
  },
  // A restart: the names come from the file, and pty1 is now the OTHER agent's pane.
  async restarted() {
    resumeRows = IDS.map((id, i) => ({ sessionId: `s${i}`, cli: 'claude', role: 'builder', worktree: path.join(DATA, 'worktrees', id), startedAt: now.toISOString(), stoppedAt: now.toISOString(), stopReason: 'mako-closed' })).reverse();
    await load();
    await until(`document.querySelectorAll('#resumeHost .resume-row').length === 2 && document.querySelectorAll('#agentList .agent-row').length === 2`, 'the offer and the list');
    out.restarted = await run(READ);
    const resume = async (name, n) => {
      await run(`Array.from(document.querySelectorAll('#resumeHost .resume-row')).find((r) => r.textContent.includes(${JSON.stringify(name)})).querySelector('button.accent').click(); true`);
      await until(`document.querySelectorAll('.dv-default-tab-content').length === ${n}`, `resumed ${name}`);
    };
    await resume('Add a search bar', 1);
    await resume('Fix the password page', 2);
    await until(`!document.querySelector('#resumeHost .resume-row')`, 'the offer is used up');
    out.resumed = await run(READ);
    await layout('dvRestoreArrangement', 'Saved arrangement restored');
    out.resumedRestored = await run(READ);
    out.started = started;
  },
  // The names' file can't be read: said on screen, never a silent fall back.
  async unread() {
    fs.writeFileSync(path.join(DATA, 'agent-records.json'), '{broken');
    await load();
    await until(`document.querySelectorAll('#resumeHost .resume-row').length === 2 && document.querySelectorAll('#agentList .agent-row').length === 2`, 'the offer and the list');
    out.unread = await run(READ);
  },
};

app.whenReady().then(async () => {
  const handle = (name, fn) => ipcMain.handle(name, (_e, ...a) => fn(...a));
  handle('get-settings', () => ({ theme: 'obsidian', projectsRoot: DATA, selectedRepo: REPO, uiLayout: 'tabs', uiTab: 'control' }));
  handle('save-settings', () => ({ ok: true }));
  handle('list-repos', () => ({ repos: [REPO], selectedRepo: REPO }));
  handle('list-worktrees', () => trees.map((t) => {
    const r = recordOf(t.path);
    return Object.assign({}, t, r.record ? { record: r.record } : {}, r.unread ? { recordUnread: true } : {});
  }));
  handle('new-agent', (req) => {
    const id = IDS[trees.length - 1];
    const worktree = path.join(DATA, 'worktrees', id);
    const made = makeRecord({ id, repo: REPO, worktree, name: req.name || null, taskText: req.taskText || null, provider: req.provider, createdAt: now.toISOString() });
    const added = made.ok ? records.add(made.record) : made;
    if (!added.ok) throw new Error(`fixture record refused: ${added.reason}`);
    trees.push({ path: worktree, branch: `agent/${id}`, head: String(trees.length).repeat(40) });
    return { ok: true, worktree, branch: `agent/${id}`, id };
  });
  handle('session-resume-offer', () => {
    const agentOf = (p) => recordOf(p).record;
    return { ok: true, rows: offerView(resumeRows || [], { exists: () => true, agentOf }), namesUnread: recordOf('').unread === true };
  });
  handle('session-resume-dismiss', () => ({ ok: true }));
  handle('dockview-layout-save', (l) => { saved = l; return layouts.save(l); });
  handle('dockview-layout-load', () => layouts.load());
  handle('dockview-layout-reset', () => layouts.reset());
  handle('agent-prs', () => ({ ok: true, prs: [] }));
  handle('repo-github-url', () => '');
  handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  handle('tlog-reset', () => ({ ok: true }));
  handle('pty-reserve', () => ({ ok: true, id: `pty${++paneSequence}` }));
  handle('pty-start', (opts, id) => { started.push({ id, folder: path.basename(opts.cwd || opts.worktree || '') }); return { ok: true, id }; });
  for (const name of ['pty-release', 'pty-kill', 'pty-write', 'pty-resize']) ipcMain.on(name, () => {});
  handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  handle('clipboard-read', () => ({ ok: true, text: '' }));
  handle('open-external', () => ({ ok: true }));

  const ses = session.fromPartition('agent-names-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|blob|data):/.test(d.url) }));
  win = new BrowserWindow({
    show: false, width: 1440, height: 1000, useContentSize: true,
    webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(String(message).slice(0, 300)); });

  let fatal = null;
  for (const [name, step] of Object.entries(steps)) {
    try { await step(); } catch (e) { fatal = `${name}: ${String((e && e.message) || e)}`; break; }
  }
  if (fatal) { try { out.log = await run(`document.getElementById('logView').textContent.slice(-2500)`); } catch { /* the failure stands */ } }
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, out, consoleErrors: consoleErrors.slice(0, 20) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
