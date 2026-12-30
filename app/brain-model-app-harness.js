// S18: each agent's node and card on the brain tab names the model that agent runs on.
// APPLICATION harness: real Electron, real preload, real renderer, and main's real pane-model.js over
// session records in a temporary folder; the rest of main is replaced.
// MAKO_SHOTS=<folder> also saves pictures.
//
// Output is one JSON document on stdout; `brain-model-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPaneModels } = require('./pane-model');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
const SHOTS = process.env.MAKO_SHOTS || '';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-model-shown-'));
const projectsDir = path.join(root, 'projects');
fs.mkdirSync(path.join(projectsDir, 'D--Workspace-Repo'), { recursive: true });
const sid = (n) => `${String(n).repeat(8)}-2222-4333-8444-555555555555`;
const panes = new Map(); // pane id -> session id
const refusals = [];
let trusted = true;
let calls = 0;
let records = [];
const models = createPaneModels({ projectsDirs: [projectsDir], panes: () => panes.entries(), assessSender: () => ({ ok: trusted, reason: 'harness' }), logRefusal: (l) => refusals.push(l) });
const reply = (n, model, effort) => fs.appendFileSync(path.join(projectsDir, 'D--Workspace-Repo', `${sid(n)}.jsonl`), `${JSON.stringify({ type: 'assistant', isSidechain: false, effort, message: { model, content: [] } })}\n`);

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
async function until(fn, ms) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await fn()) return true; await sleep(25); } return false; }
const send = (channel, payload) => win.webContents.send(channel, payload);
const progress = (line) => process.stderr.write(`[brain-model] ${line}\n`);
const NODES = `Array.from(document.querySelectorAll('#makoStageField .mk-node[data-task]')).map((n) => { const m = n.querySelector('.mk-node-model'); const r = n.getBoundingClientRect(); const mr = m && m.getBoundingClientRect(); return { id: n.getAttribute('data-task'), model: m ? m.getAttribute('data-model') : '', lines: Array.from(n.children).slice(2).map((c) => c.textContent), title: n.title, whole: !m || (mr.left >= n.querySelector('.mk-node-sub').getBoundingClientRect().left - 0.5 && (mr.left >= r.left && mr.right <= r.right + 0.5 && m.scrollWidth <= m.clientWidth && mr.bottom <= r.bottom + 0.5)), box: [r.left, r.top, r.right, r.bottom] }; })`;
const nodeOf = async (id) => (await run(NODES)).find((n) => n.id === id) || {};
async function shot(name) { if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG()); }

async function openPane(state, text) {
  const n = started.length;
  await run(`document.getElementById('makoTab-control').click(); document.getElementById('newTermShell').click(); true`);
  if (!await until(() => started.length === n + 1)) throw new Error(`pane ${n + 1} did not open`);
  send('pty-data', { id: started[n], data: text || 'Building the stage\r\n' });
  await sleep(100);
  send('pane-status-view', { paneId: started[n], state });
  return started[n];
}
const showBrain = async () => {
  await run(`document.getElementById('makoTab-brain').click(); true`);
  if (!await until(() => run(`document.querySelectorAll('#makoStageField .mk-node[data-task]').length === ${started.length}`))) throw new Error('the nodes did not show');
};
const cardModel = (id) => run(`(() => { document.querySelector('#makoStageField .mk-node[data-task="${id}"]').click(); const names = Array.from(document.querySelectorAll('#makoBrainRight .mk-infocus dt')); const at = names.find((n) => n.textContent === 'Model'); return at ? at.nextElementSibling.textContent : null; })()`);

const scenarios = {
  async shown(out) {
    const a = await openPane('working');
    const b = await openPane('attention', ['● Bash(npm test)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)', ''].join('\r\n'));
    const c = await openPane('turn ended');
    const d = await openPane('working');
    panes.set(a, sid(1)); panes.set(b, sid(2)); panes.set(c, sid(3)); // d runs no Claude Code
    reply(1, 'claude-opus-5-6', 'high');
    reply(2, 'claude-sonnet-5-6', 'medium');
    reply(3, 'claude-haiku-4-5-20251001');
    await showBrain();
    // Two marks from the Composer's log on one node: the model still has its own line under them.
    records = [{ v: 1, seq: 1, at: new Date().toISOString(), kind: 'receipt', pane_id: c, receipt_state: 'none' }];
    out.marked = await until(async () => (await nodeOf(c)).lines.length === 3, 12000);
    out.arrived = await until(async () => (await nodeOf(a)).model !== '', 12000);
    out.ids = { a, b, c, d };
    out.nodes = await run(NODES);
    out.permission = await run(`document.querySelector('.mk-card[data-task="${b}"] .mk-card-head .mk-meta').textContent`);
    out.cards = { a: await cardModel(a), d: await cardModel(d) };
    await shot('models-1440');
    // The narrowest window Mako allows: every model is still whole on its node, and no node covers another.
    win.setContentSize(980, 640);
    await until(() => run('innerWidth === 980'), 1500);
    await sleep(300);
    out.small = { width: await run('innerWidth'), nodes: await run(NODES) };
    await shot('models-980');
    win.setContentSize(1440, 900);
  },
  // `/model` in the pane, or a project that swaps it: the next reply names another model, and no status
  // event has to come for the node to follow.
  async switched(out) {
    const id = started[0];
    reply(1, 'claude-haiku-4-5', 'low');
    out.followed = await until(async () => (await nodeOf(id)).model === 'Haiku 4.5 low', 15000);
    out.card = await cardModel(id);
  },
  // Asked for only while the tab is on screen, and at most about every 4 seconds.
  async pace(out) {
    // Right after an answered call: eight redraws over 1.6 seconds ask no more. Then one more call comes.
    calls = 0;
    await until(() => calls > 0, 12000);
    calls = 0;
    for (let i = 0; i < 8; i++) { await run('brainRefresh(); true'); await sleep(200); }
    out.burst = calls;
    out.again = await until(() => calls > 0, 12000);
    await run(`document.getElementById('makoTab-control').click(); true`);
    await sleep(200);
    calls = 0;
    // Opening an agent redraws the hidden stage; it must not read the records either.
    await sleep(4200);
    await openPane('working');
    await sleep(300);
    out.hidden = calls;
    await run(`document.getElementById('makoTab-brain').click(); true`);
  },
  // Its process ends, its pane stays open: main leaves it out, and the last known model stays on it.
  async ended(out) {
    const id = started[1];
    panes.delete(id);
    calls = 0;
    await until(() => calls > 1, 15000);
    await sleep(200);
    out.model = (await nodeOf(id)).model;
  },
  async refused(out) {
    trusted = false;
    const text = `document.getElementById('logView').textContent`;
    out.logged = await until(() => run(`/agents' models could not be read \\(models-failed: untrusted-sender\\)/.test(${text})`), 15000);
    calls = 0;
    out.asked = await until(() => calls > 1, 15000);
    out.lines = await run(`${text}.split('models-failed').length - 1`);
    out.kept = (await nodeOf(started[1])).model;
    trusted = true;
    reply(1, 'claude-fable-5-2', 'high');
    out.recovered = await until(async () => (await nodeOf(started[0])).model === 'Fable 5.2 high', 15000);
  },
};

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-model-app-harness', { cache: false });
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
    'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records }),
    'pane-models': (e) => { calls += 1; return models.handleRead(e); },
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
    fs.rmSync(root, { recursive: true, force: true });
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios: report, refusals, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 2 * 60 * 1000);
  let at = 'start';
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), STEP_TIMEOUT_MS, 'loadFile');
    if (!await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && !!document.getElementById('makoBrain') && typeof document.getElementById('newTermShell').onclick === 'function'`))) throw new Error('Mako did not start');
    for (const [name, fn] of Object.entries(scenarios)) { at = name; report[name] = {}; await fn(report[name]); progress(`${name}: done`); }
  } catch (e) { fatal = { scenario: at, error: String((e && e.message) || e) }; progress(`${at}: FAILED ${fatal.error}`); }
  clearTimeout(watchdog);
  done();
});
