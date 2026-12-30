'use strict';
// S81: the message box's Repo, Tier and Model lists. APPLICATION harness: real Electron, real
// preload, real renderer, and main's own composer-send.js; only the Composer pane, the safe phrase
// and the rest of main are stand-ins. Picks are made with real key presses and Send is clicked with
// a real mouse. One JSON report on stdout; `message-choices-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const { createComposerSend } = require('./composer/composer-send');

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const RAIL = ['AgentCommandCenter', 'site.v2'];
let paneState = 'off';
let writes = [];
let win = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (source) => Promise.race([win.webContents.executeJavaScript(source, true), sleep(20000).then(() => { throw new Error('timeout: page step'); })]);
async function until(fn, what) { const end = Date.now() + 10000; while (Date.now() < end) { if (await fn()) return; await sleep(20); } throw new Error(`never happened: ${what}`); }

const composer = createComposerSend({
  paneId: () => (paneState === 'running' ? 'pty1' : null),
  write: (_id, data) => { writes.push(data); return true; },
  sleep, repos: () => RAIL, log: () => {},
  getSafePhrase: () => ({ checkOutgoingText: async () => ({ ok: true, checked: true }) }),
  core: () => ({ noteBlueMessage: () => null }),
});

const boxes = () => run(`['makoMessageRepo', 'makoMessageTier', 'makoMessageModel'].map((id) => { const n = document.getElementById(id); return n && { value: n.value, off: n.disabled }; })`);
async function choose(id, want) {
  await run(`document.getElementById('${id}').focus(); true`);
  for (let i = 0; i < 5 && await run(`document.getElementById('${id}').value`) !== want; i++) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
    await sleep(100);
  }
  // Windows and Linux move a closed list with the arrow; close it if this one opened instead.
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await until(() => run(`document.getElementById('${id}').value === '${want}'`), `${id} on ${want}`);
}
async function clickSend(text) {
  writes = [];
  // The note is emptied first, so the last message's answer is never read as this one's.
  await run(`(() => { const t = document.getElementById('makoMessageInput'); t.value = ${JSON.stringify(text)}; document.getElementById('makoMessageNote').textContent = ''; document.getElementById('makoMessageSend').scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(100);
  const at = await run(`(() => { const r = document.getElementById('makoMessageSend').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
  await until(() => run(`/^(Sent|Not sent)/.test(document.getElementById('makoMessageNote').textContent) && !document.getElementById('makoMessageSend').disabled`), 'an answer to Send');
  return { writes, note: await run(`document.getElementById('makoMessageNote').textContent`), lists: await boxes() };
}

app.whenReady().then(async () => {
  const out = {};
  let fatal = null;
  const done = () => { process.stdout.write(`${JSON.stringify({ ok: fatal === null, fatal, scenarios: out })}\n`); app.exit(fatal ? 1 : 0); };
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 90000);
  const ses = session.fromPartition('message-choices-harness');
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|data|blob):/.test(d.url) }));
  const handlers = {
    'get-settings': () => ({ uiLayout: 'tabs' }), 'save-settings': (_e, p) => p,
    'list-repos': () => ({ repos: RAIL.map((n) => `D:\\Workspace\\${n}`), selectedRepo: 'D:\\Workspace\\AgentCommandCenter' }),
    'list-worktrees': () => [], 'repo-github-url': () => '', 'tlog-reset': () => ({ ok: true }),
    'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }), 'get-agent-token-status': () => ({ ok: true, hasToken: true }),
    'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
    'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records: [] }),
    'composer-pane-status': () => ({ state: paneState }),
    'composer-send': (_e, text, picks) => composer.send(text, picks),
  };
  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
  win = new BrowserWindow({ width: 1440, height: 900, webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  try {
    await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    await until(() => run(`!!document.getElementById('makoMessageRepo') && document.querySelectorAll('#repoSelect option').length === 2`), 'Mako started');
    await run(`document.getElementById('makoTab-brain').click(); true`);
    win.focus(); win.webContents.focus();
    out.off = await boxes();
    paneState = 'running';
    await run(`document.getElementById('makoMessageInput').focus(); true`); // the box's focus reads the state
    await until(async () => (await boxes()).every((b) => !b.off), 'the lists came on with Send');
    out.repos = await run(`Array.from(document.getElementById('makoMessageRepo').options).map((o) => o.value)`);
    await choose('makoMessageRepo', 'site.v2');
    await choose('makoMessageTier', '2');
    out.picked = await clickSend('Fix the menu');
    out.next = await clickSend('And the footer');
    await choose('makoMessageRepo', 'site.v2');
    RAIL.pop(); // the folder leaves the projects folder while the window still lists it
    out.gone = await clickSend('Once more');
  } catch (e) { fatal = { scenario: 'run', error: String((e && e.message) || e) }; }
  clearTimeout(watchdog);
  done();
});
