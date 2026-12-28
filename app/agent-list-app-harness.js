// S73 agent list: APPLICATION harness. Real Electron, real preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js`,
// `agent-list.js`, `agent-dom.js` and `styles.css`, the way `aquarium-app-harness.js` does: only
// main is replaced. Each scenario feeds a list of worktrees and PRs, then MEASURES the sidebar's
// live box in layout pixels: how many `.agent-row`s lie fully inside its visible rectangle, how many
// are cut by its edge, whether it scrolls, and where the collapsed groups sit. Nothing here reads
// CSS source text.
//
// Output is one JSON document on stdout; `agent-list-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const INDEX_FILE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD_FILE = path.join(__dirname, 'preload.js');
const STEP_TIMEOUT_MS = 30000;
const REPO = 'D:\\Workspace\\demo-app';
const STORE = 'C:\\Users\\sampleuser\\AppData\\Local\\Mako\\worktrees\\demo-app-1a2b3c4d';

const control = { settings: {}, gate: null, release: () => {}, worktrees: [], prs: [] };
const remote = [];
const consoleErrors = [];
let paneSequence = 0;
const starts = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function progress(line) { process.stderr.write(`[agent-list-harness] ${line}\n`); }
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }

// Fake agents, ids made of letters only so they pass the id rule. `status` is what the row should
// end up as: 'needs' through an open, ready PR on its branch; 'working' through a live pane;
// 'idle' otherwise. Five closed-group worktrees (automatic, other apps, finished) come with each set.
function fixture(statuses) {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const trees = [{ path: REPO, branch: 'main', head: '0'.repeat(40) }];
  const prs = [];
  const working = [];
  statuses.forEach((status, i) => {
    const id = 'ag' + letters[i % 26] + letters[Math.floor(i / 26)] + 'mnop';
    const head = (i + 1).toString(16).padStart(40, 'a');
    const wt = `${STORE}\\${id}`;
    trees.push({ path: wt, branch: `agent/${id}`, head, record: { id, name: null, taskText: `Task number ${i + 1}`, provider: 'claude', createdAt: new Date(Date.UTC(2026, 10, 30, 12, 0, 0) - i * 60000).toISOString(), automatic: false } });
    if (status === 'needs') prs.push({ number: 500 + i, title: `Ready work ${i + 1}`, state: 'OPEN', isDraft: false, headRefName: `agent/${id}`, headRefOid: head });
    if (status === 'working') working.push(wt);
  });
  trees.push({ path: 'D:\\Workspace\\demo-app-sweeper', branch: 'claude/sweeper-status-2026-12-02', head: 'c'.repeat(40) });
  trees.push({ path: 'C:\\Users\\sampleuser\\.codex\\worktrees\\a1f3\\demo-app', branch: 'codex/quick-fix', head: 'd'.repeat(40) });
  trees.push({ path: 'D:\\Workspace\\demo-app\\.claude\\worktrees\\agent-7f3a', branch: 'claude/agent-7f3a', head: 'e'.repeat(40) });
  trees.push({ path: 'D:\\Workspace\\demo-app-done', branch: 'claude/s01-done', head: 'f'.repeat(40) });
  prs.push({ number: 380, title: 'S01: Finished work', state: 'MERGED', isDraft: false, headRefName: 'claude/s01-done', headRefOid: 'f'.repeat(40) });
  return { trees, prs, working };
}

const MEASURE = `(() => {
  const box = document.querySelector('#agentList .agent-live');
  if (!box) return { box: null };
  const b = box.getBoundingClientRect();
  const EPS = 0.5;
  let fully = 0, cut = 0;
  const rows = Array.from(box.querySelectorAll('.agent-row'));
  for (const r of rows) {
    const q = r.getBoundingClientRect();
    if (q.top >= b.top - EPS && q.bottom <= b.bottom + EPS) fully += 1;
    else if (q.bottom > b.top + EPS && q.top < b.bottom - EPS) cut += 1;
  }
  const heads = Array.from(box.querySelectorAll('.agent-heading'));
  let headsCut = 0;
  for (const h of heads) {
    const q = h.getBoundingClientRect();
    if (!(q.top >= b.top - EPS && q.bottom <= b.bottom + EPS) && q.bottom > b.top + EPS && q.top < b.bottom - EPS) headsCut += 1;
  }
  const groups = Array.from(document.querySelectorAll('#agentList .agent-group-head')).map((g) => {
    const q = g.getBoundingClientRect();
    return { group: g.getAttribute('data-group'), expanded: g.getAttribute('aria-expanded'), top: Math.round(q.top), height: Math.round(q.height), belowBox: q.top >= b.bottom - EPS };
  });
  const rowH = rows.length ? Math.round(rows[0].getBoundingClientRect().height * 100) / 100 : null;
  const pitch = rows.length > 1 ? Math.round((rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top) * 100) / 100 : null;
  return {
    box: { top: Math.round(b.top), height: Math.round(b.height * 100) / 100, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight, scrollTop: box.scrollTop, overflowY: getComputedStyle(box).overflowY, maxHeight: getComputedStyle(box).maxHeight },
    rows: rows.length, fully, cut, headings: heads.length, headsCut, rowH, pitch, groups,
    grid: (() => {
      const g = document.getElementById('agentGrid');
      const gr = g.getBoundingClientRect();
      if (!gr.height) return { shown: false };
      let gFully = 0, gCut = 0;
      const cards = Array.from(g.querySelectorAll('.card'));
      for (const c of cards) {
        const q = c.getBoundingClientRect();
        if (q.top >= gr.top - EPS && q.bottom <= gr.bottom + EPS) gFully += 1;
        else if (q.bottom > gr.top + EPS && q.top < gr.bottom - EPS) gCut += 1;
      }
      return { shown: true, cards: cards.length, groupCards: cards.filter((c) => c.hasAttribute('data-group')).length, headings: g.querySelectorAll('.agent-grid-heading').length, liveFirst: cards.findIndex((c) => c.hasAttribute('data-group')) === -1 || cards.slice(cards.findIndex((c) => c.hasAttribute('data-group'))).every((c) => c.hasAttribute('data-group')), fully: gFully, cut: gCut, scrolls: g.scrollHeight > g.clientHeight, clientHeight: g.clientHeight, capPx: parseFloat(getComputedStyle(g).maxHeight), columns: getComputedStyle(g).gridTemplateColumns.split(' ').length,
        // Each card's own lines at their natural height inside the card: a line squeezed by the
        // fixed card height (its box shorter than its content) or pushed past the card's bottom.
        squeezed: cards.reduce((n, c) => n + Array.from(c.children).filter((k) => k.getBoundingClientRect().height + EPS < k.scrollHeight).length, 0),
        overflowing: cards.reduce((n, c) => { const q = c.getBoundingClientRect(); return n + Array.from(c.children).filter((k) => k.getBoundingClientRect().bottom > q.bottom + EPS).length; }, 0),
        // How many pixels the tallest card's content needs beyond its height (0 when it all fits).
        shortBy: Math.max(0, ...cards.map((c) => Array.from(c.children).reduce((sum, k) => sum + k.scrollHeight, 0) + 10 * (c.children.length - 1) + 2 + 28 + 2 - c.getBoundingClientRect().height)),
        rowHeights: cards.length ? Array.from(cards[0].children).map((k) => k.scrollHeight) : [],
        withStatusLine: cards.filter((c) => c.querySelector('.branch-status')).length };
    })(),
  };
})()`;

async function scenario(name, statuses, openGroups) {
  progress(`${name}: loading`);
  const f = fixture(statuses);
  control.worktrees = f.trees;
  control.prs = f.prs;
  control.settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', selectedRepo: REPO, uiLayout: 'tabs', uiTab: 'control' };
  if (openGroups) control.settings.agentGroupsOpen = openGroups;
  control.gate = new Promise((r) => { control.release = r; });
  await withTimeout(win.loadFile(INDEX_FILE), STEP_TIMEOUT_MS, `${name}: loadFile`);
  control.release();
  const want = statuses.length;
  const waitRows = (n) => run(`(async () => { const end = Date.now() + 10000; while (Date.now() < end) { if (document.querySelectorAll('#agentList .agent-live .agent-row').length === ${n} && document.querySelectorAll('#agentList .agent-group-head').length > 0) return true; await new Promise((r) => setTimeout(r, 25)); } return false; })()`);
  if (!(await waitRows(want))) throw new Error(`${name}: the live rows never appeared`);
  for (const wt of f.working) {
    await run(`openInAppTerminal({ worktree: ${JSON.stringify(wt)}, cli: 'claude', title: 'Builder' }); true`);
  }
  // Wait until the statuses the fixture asked for are on screen (PR data lands after the refresh).
  const needs = statuses.filter((s) => s === 'needs').length;
  const working = statuses.filter((s) => s === 'working').length;
  const settled = await run(`(async () => { const end = Date.now() + 10000; while (Date.now() < end) {
    const n = document.querySelectorAll('#agentList .agent-live .agent-row .dot.st-needs').length;
    const w = document.querySelectorAll('#agentList .agent-live .agent-row .dot.st-working').length;
    if (n === ${needs} && w === ${working}) return true; await new Promise((r) => setTimeout(r, 25)); } return false; })()`);
  if (!settled) throw new Error(`${name}: the statuses never settled`);
  // A pane opening shows the Terminals view; measure the grid on the Agents view.
  await run(`document.querySelector('.tab[data-tab="agents"]').click(); true`);
  await run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const out = { statuses: { needs, working, idle: want - needs - working } };
  out.top = await run(MEASURE);
  // Scrolled to the end: the last row must be reachable and nothing past the box shows.
  await run(`(() => { const b = document.querySelector('#agentList .agent-live'); b.scrollTop = b.scrollHeight; return true; })()`);
  out.bottom = await run(MEASURE);
  out.lastRowReachable = await run(`(() => { const b = document.querySelector('#agentList .agent-live'); const rows = b.querySelectorAll('.agent-row'); const q = rows[rows.length - 1].getBoundingClientRect(); const r = b.getBoundingClientRect(); return q.bottom <= r.bottom + 0.5 && q.top >= r.top - 0.5; })()`);
  // A status push re-renders the list; the box keeps where it was scrolled.
  const before = out.bottom.box.scrollTop;
  await run(`scheduleAgentRender(); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  out.scrollKeptAfterRender = (await run(MEASURE)).box.scrollTop === before;
  try { await withTimeout(win.loadURL('about:blank'), 10000, 'park'); } catch { /* the result stands */ }
  return out;
}

// S100 (b): real clicks on the list's rows, with the page's own layout engine. A row is found by its
// task text; the front pane is read from the screen (what sits at the middle of the panes' area).
async function clickScenario() {
  const f = fixture(['idle', 'idle', 'idle', 'idle']);
  control.worktrees = f.trees; control.prs = f.prs; control.settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', selectedRepo: REPO, uiLayout: 'tabs', uiTab: 'control', agentGroupsOpen: ['automatic', 'other', 'finished'] }; control.gate = null;
  await withTimeout(win.loadFile(INDEX_FILE), 20000, 'load');
  const agents = f.trees.slice(1, 5).map((t) => t.path);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (src) => { const end = Date.now() + 10000; while (Date.now() < end) { if (await run(src)) return true; await pause(50); } return false; };
  if (!(await until(`document.querySelectorAll('#agentList .agent-live .agent-row').length === 4 && typeof layoutInstance !== 'undefined'`))) throw new Error('clicks: the rows never appeared');
  await pause(500);
  const click = async (text, part) => {
    const p = await run(`(() => { const r = [...document.querySelectorAll('#agentList .agent-row')].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!r) return null; r.scrollIntoView({ block: 'center' }); const q = r.querySelector(${JSON.stringify(part || '.name')}).getBoundingClientRect(); return { x: Math.round(q.left + Math.min(20, q.width / 2)), y: Math.round(q.top + q.height / 2) }; })()`);
    if (!p) throw new Error(`clicks: no row says ${text}`);
    for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: type === 'mouseMove' ? 0 : 1 });
    await pause(400);
  };
  // Which panes are drawn on screen, by folder, and which is active.
  const seen = () => run(`(() => { const out = { active: (terms.get(activeTermId) || {}).worktree || null, shown: [], count: terms.size, view: (document.querySelector('.tab.active') || {}).dataset ? document.querySelector('.tab.active').dataset.tab : null };
    for (const [, t] of terms) { const q = t.pane.getBoundingClientRect(); if (q.width > 50 && q.height > 50) { const hit = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); if (hit && t.pane.contains(hit)) out.shown.push(t.worktree); } } return out; })()`);
  const agentsView = () => run(`document.querySelector('.tab[data-tab="agents"]').click(); true`);
  const out = { agents, engine: await run('!!layoutInstance') };
  const n0 = starts.length;
  await click('Task number 1'); await pause(600);
  out.closed = { starts: starts.slice(n0), seen: await seen() };
  await run(`openInAppTerminal({ worktree: ${JSON.stringify(agents[1])}, cli: 'claude' }).then(() => true)`); await pause(600);
  const n1 = starts.length;
  await agentsView(); await click('Task number 1');
  out.otherTab = { starts: starts.length - n1, seen: await seen() };
  // Enlarge the second agent's pane by its own button, then click the first agent.
  await click('Task number 2');
  await run(`[...terms.values()].find((t) => t.worktree === ${JSON.stringify(agents[1])}).pane.querySelector('.max').click(); true`); await pause(400);
  out.enlarged = await seen();
  await click('Task number 1');
  out.behindEnlarged = { starts: starts.length - n1, seen: await seen() };
  // The first agent's process ends; its pane stays.
  win.webContents.send('pty-exit', { id: starts[n0].id });
  await pause(300); await agentsView(); await click('Task number 1');
  out.ended = { starts: starts.length - n1, state: await run(`[...terms.values()].find((t) => t.worktree === ${JSON.stringify(agents[0])}).ptyState`), seen: await seen() };
  // Its pane is closed: a double click opens exactly one again.
  await run(`[...terms.values()].find((t) => t.worktree === ${JSON.stringify(agents[0])}).pane.querySelector('.x').click(); true`); await pause(300);
  const n2 = starts.length;
  await run(`(() => { const r = [...document.querySelectorAll('#agentList .agent-row')].find((x) => x.textContent.includes('Task number 1')); r.click(); r.click(); return true; })()`); await pause(700);
  out.reopened = { starts: starts.slice(n2), seen: await seen() };
  // A worktree Mako didn't make: its card, and nothing starts.
  const n3 = starts.length;
  await click('sweeper-status');
  out.notMakos = { starts: starts.length - n3, seen: await seen(), focused: await run(`(document.activeElement.closest('#agentGrid [data-group]') || { getAttribute: () => null }).getAttribute('data-group')`) };
  // Enter on a focused name does the same as a click.
  await run(`[...document.querySelectorAll('#agentList .agent-row')].find((x) => x.textContent.includes('Task number 2')).querySelector('.name').focus(); true`);
  for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' });
  await pause(400);
  out.keyboard = { starts: starts.length - n3, seen: await seen() };
  try { await withTimeout(win.loadURL('about:blank'), 10000, 'park'); } catch { /* the result stands */ }
  return out;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('agent-list-app-harness', { cache: false });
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
  ipcMain.handle('list-repos', () => ({ repos: [REPO], selectedRepo: REPO }));
  ipcMain.handle('list-worktrees', () => control.worktrees.map((w) => Object.assign({}, w)));
  ipcMain.handle('agent-prs', () => ({ ok: true, prs: control.prs.map((p) => Object.assign({}, p)) }));
  ipcMain.handle('repo-github-url', () => '');
  ipcMain.handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  ipcMain.handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  ipcMain.handle('tlog-reset', () => ({ ok: true }));
  ipcMain.handle('pty-reserve', () => ({ ok: true, id: 'pty' + (++paneSequence) }));
  ipcMain.on('pty-release', () => {});
  ipcMain.handle('pty-start', (_e, a, b) => { const id = typeof a === 'string' ? a : b; const opts = typeof a === 'string' ? b : a; starts.push({ id, cwd: opts && opts.cwd, cli: opts && opts.cli }); return { ok: true, id }; });
  ipcMain.on('pty-kill', () => {});
  ipcMain.on('pty-write', () => {});
  ipcMain.on('pty-resize', () => {});
  ipcMain.handle('library-list', () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }));
  ipcMain.handle('clipboard-read', () => ({ ok: true, text: '' }));
  ipcMain.handle('clipboard-write', () => ({ ok: true }));
  ipcMain.handle('open-external', () => ({ ok: true }));

  win = new BrowserWindow({
    show: false, width: 1440, height: 1000,
    webPreferences: { session: ses, preload: PRELOAD_FILE, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const rep = (s, n) => Array(n).fill(s);
  const plan = [
    // The screenshot's mix: three headings, all above the eighth row.
    ['mixed11', [...rep('needs', 3), 'working', ...rep('idle', 7)]],
    // Nine rows of one status first: the Idle heading comes after the eighth row.
    ['needsFirst11', [...rep('needs', 9), ...rep('idle', 2)]],
    // One status only.
    ['idle20', rep('idle', 20)],
    // Exactly eight, with three headings: no scrolling, nothing cut.
    ['exactly8', [...rep('needs', 2), 'working', ...rep('idle', 5)]],
    // Fewer than eight.
    ['five', [...rep('needs', 1), ...rep('idle', 4)]],
    // Every group open: their cards follow the live cards in the grid, and their rows sit below the
    // live box in the sidebar; the 8-visible rules still hold.
    ['mixed11Open', [...rep('needs', 3), 'working', ...rep('idle', 7)], ['automatic', 'other', 'finished']],
    ['fiveOpen', [...rep('needs', 1), ...rep('idle', 4)], ['automatic', 'other', 'finished']],
  ];
  const scenarios = {};
  let fatal = null;
  const watchdog = setTimeout(() => {
    process.stdout.write(JSON.stringify({ ok: false, fatal: { scenario: 'watchdog', error: 'over budget' }, scenarios }) + '\n');
    app.exit(1);
  }, 3 * 60 * 1000);
  for (const [name, statuses, openGroups] of plan) {
    try { scenarios[name] = await scenario(name, statuses, openGroups); progress(`${name}: done`); }
    catch (e) { fatal = { scenario: name, error: String((e && e.message) || e) }; progress(`${name}: FAILED ${fatal.error}`); break; }
  }
  if (!fatal) {
    try { scenarios.clicks = await clickScenario(); progress('clicks: done'); }
    catch (e) { fatal = { scenario: 'clicks', error: String((e && e.message) || e) }; progress(`clicks: FAILED ${fatal.error}`); }
  }
  clearTimeout(watchdog);
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
