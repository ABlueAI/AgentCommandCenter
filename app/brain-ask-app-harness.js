// S81: Ask why, Ask Mako and What next? on the brain tab's In-focus card.
// APPLICATION harness: real Electron, real preload, real renderer; only main is replaced.
//
// Opens three made-up agents (waiting, working, finished), clicks their nodes and the card's ask
// buttons with real mouse presses, then presses Send. What reaches main's `composer-send` and
// `pty-write` is recorded here, at the process boundary.
// MAKO_SHOTS=<folder> also saves a picture. Output is one JSON document on stdout;
// `brain-ask-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
const SHOTS = process.env.MAKO_SHOTS || '';
let paneSequence = 0;
let composerState = 'off';
const started = [];
const sent = [];
const writes = [];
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
const progress = (line) => process.stderr.write(`[brain-ask] ${line}\n`);

// A real mouse press on the middle of one element, scrolled into view first.
async function press(selector) {
  const at = await run(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return null; n.scrollIntoView({ block: 'center' }); const r = n.getBoundingClientRect(); const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); const hit = document.elementFromPoint(x, y); return { x, y, own: !!hit && (hit === n || n.contains(hit)) }; })()`);
  if (!at || !at.own) throw new Error(`nothing to press at ${selector}`);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}
const BUTTON = (id) => `#makoBrainRight [data-action="${id}"]`;
const look = (id) => run(`(() => { const b = document.querySelector(${JSON.stringify(BUTTON('X'))}.replace('X', ${JSON.stringify(id)})); const i = document.getElementById('makoMessageInput'); return { disabled: b ? b.disabled : null, title: b ? b.getAttribute('title') : null, text: i.value, focused: document.activeElement === i, caretAtEnd: i.selectionStart === i.value.length, note: document.getElementById('makoMessageNote').textContent, sendOff: document.getElementById('makoMessageSend').disabled }; })()`);
const box = () => run('document.getElementById("makoMessageInput").value');

async function ask(pane, id) {
  await press(`#makoStageField .mk-node[data-task="${pane}"]`);
  if (!await until(() => run(`!!document.querySelector('${BUTTON(id)}')`))) throw new Error(`no ${id} button for ${pane}`);
  const before = await box();
  await press(BUTTON(id));
  await until(async () => (await box()) !== before, 3000);
  return look(id);
}

async function scenario(out) {
  await run(`document.getElementById('makoTab-control').click(); true`);
  for (const state of ['attention', 'working', 'turn ended']) {
    const n = started.length;
    await run(`document.getElementById('newTermShell').click(); true`);
    if (!await until(() => started.length === n + 1)) throw new Error(`pane ${n + 1} did not open`);
    win.webContents.send('pty-data', { id: started[n], data: 'PRINTED BY THE AGENT\r\n' });
    await sleep(100);
    win.webContents.send('pane-status-view', { paneId: started[n], state });
  }
  await run(`document.getElementById('makoTab-brain').click(); true`);
  if (!await until(async () => { await run('brainRefresh(); true'); return run(`document.querySelectorAll('#makoStageField .mk-node[data-task]').length === 3`); })) throw new Error('the nodes did not show');
  const [waiting, working, finished] = started;

  await press(`#makoStageField .mk-node[data-task="${working}"]`);
  if (!await until(() => run(`!!document.querySelector('${BUTTON('askMako')}')`))) throw new Error('no card');
  out.off = await look('askMako');
  // The Composer pane starts while the card is open: the button turns on by itself.
  composerState = 'running';
  out.turnedOn = await until(async () => (await look('askMako')).disabled === false, 9000);
  out.askMako = await ask(working, 'askMako');
  out.askWhy = await ask(waiting, 'askWhy');
  if (SHOTS) { await sleep(300); fs.writeFileSync(path.join(SHOTS, 'ask-why.png'), (await win.webContents.capturePage()).toPNG()); }
  out.whatNext = await ask(finished, 'whatNext');
  out.sentBefore = sent.slice();
  const words = await box();
  await press('#makoMessageSend');
  await until(() => sent.length === 1);
  out.sentWords = sent.length === 1 && sent[0] === words;
  out.cleared = await until(async () => (await box()) === '', 3000);
  out.sent = sent.length;
  out.writes = writes.filter((w) => started.includes(w));
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-ask-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = /^(file|devtools|about):/.test(details.url);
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
    'composer-pane-status': () => ({ state: composerState }),
    'composer-send': (_e, text) => { sent.push(text); return { ok: true }; },
  };
  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
  ipcMain.on('pty-write', (_e, a) => { writes.push(a && typeof a === 'object' ? a.id : a); });
  for (const channel of ['pty-release', 'pty-kill', 'pty-resize']) ipcMain.on(channel, () => {});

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
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 90 * 1000);
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), STEP_TIMEOUT_MS, 'loadFile');
    if (!await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && !!document.getElementById('makoBrain') && typeof document.getElementById('newTermShell').onclick === 'function'`))) throw new Error('Mako did not start');
    win.focus(); win.webContents.focus();
    report.ask = {};
    await scenario(report.ask);
  } catch (e) { fatal = { scenario: 'ask', error: String((e && e.message) || e) }; progress(`FAILED ${fatal.error}`); }
  clearTimeout(watchdog);
  done();
});
