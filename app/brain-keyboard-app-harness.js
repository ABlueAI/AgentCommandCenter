// S18: the brain tab worked with the keyboard alone. APPLICATION harness: real Electron, real
// preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js` and
// `brain-stage.js` the way `brain-app-harness.js` does (only main is replaced), but with real key
// presses only: Tab, Shift+Tab, Enter, Space, the arrows, Ctrl+F and Esc through Electron's input
// pipeline. Every `pty-write` is recorded where main would receive it.
//
// Output is one JSON document on stdout; `brain-keyboard-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
const MAX_TABS = 120;
let paneSequence = 0;
const writes = []; // every key sent to an agent, never cleared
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
async function until(fn, ms) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await fn()) return true; await sleep(5); } return false; }
const send = (channel, payload) => win.webContents.send(channel, payload);
const progress = (line) => process.stderr.write(`[brain-keyboard] ${line}\n`);
// A card may refuse a press in its first half second (open PR #826), as Blue never answers that fast.
const settle = () => sleep(600);

// The page's side: what has the keyboard, and whether Blue can see that it has.
const PRELUDE = `(() => {
  const tab = () => document.getElementById('makoBrain');
  const visible = (n) => { const r = n.getBoundingClientRect(); const s = getComputedStyle(n); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = (n) => { if (!n || n === document.body) return 'nothing'; const o = n.closest('[data-task]'); const where = n.closest('#makoConvoCards') ? 'card' : n.closest('#makoBrainRight') ? 'right' : n.closest('#makoStageField') ? 'stage' : 'tab'; return [where, n.id || n.getAttribute('data-action') || (n.matches('.mk-node') ? 'node' : n.tagName.toLowerCase()), n.getAttribute('data-answer') || '', o ? o.getAttribute('data-task') : ''].join('|'); };
  // Counts each key's release, which the page gets after all that the press did.
  let ups = 0;
  window.addEventListener('keyup', () => { ups += 1; }, true);
  window.__k = {
    ups: () => ups,
    name: () => name(document.activeElement),
    inTab: () => !!document.activeElement && tab().contains(document.activeElement),
    // Everything on the tab that a mouse can press now.
    controls: () => Array.from(tab().querySelectorAll('button, select, input, textarea, a[href], summary, [role="button"], [tabindex]:not([tabindex="-1"])')).filter((n) => !n.disabled && visible(n)).map(name),
    // The control with the keyboard: its outline, and whether it is on screen.
    seen() {
      const n = document.activeElement; const s = getComputedStyle(n); const r = n.getBoundingClientRect();
      const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1) || s.outlineStyle === 'auto';
      // Covered means wholly covered: in a small window a node can lie over part of the Mako button.
      let uncovered = false;
      for (let i = 1; i < 10 && !uncovered; i++) for (let j = 1; j < 10 && !uncovered; j++) {
        const at = document.elementFromPoint(r.left + r.width * i / 10, r.top + r.height * j / 10);
        uncovered = !!at && (n === at || n.contains(at));
      }
      return { name: name(n), ring, onScreen: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, uncovered };
    },
  };
  return true;
})();`;

function key(keyCode, modifiers) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode === 'Enter' || keyCode === 'Space') win.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Enter' ? '\r' : ' ', modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}
const focused = () => run('window.__k.name()');
async function press(keyCode, modifiers) {
  const before = await run('window.__k.ups()');
  key(keyCode, modifiers);
  if (!await until(() => run(`window.__k.ups() > ${before}`), 5000)) throw new Error(`the page never got the key ${keyCode}`);
  return focused();
}
const beforeTab = () => run(`(() => { const t = document.getElementById('makoTab-brain'); t.focus(); return document.activeElement === t; })()`);

/** Tab from the Brain tab's own button until the wanted control has the keyboard, and stop there if it never does, so no key goes to another control. */
async function tabTo(want) {
  if (!await beforeTab()) throw new Error('the Brain tab button did not take the keyboard');
  for (let i = 1; i <= MAX_TABS; i++) if (await press('Tab') === want) return true;
  throw new Error(`Tab never reached ${want}`);
}
/** Every control Tab reaches on the brain tab, in order, with what Blue would see at each. */
async function walk() {
  if (!await beforeTab()) throw new Error('the Brain tab button did not take the keyboard');
  const out = [];
  let entered = false;
  for (let i = 0; i < MAX_TABS; i++) {
    await press('Tab');
    const inTab = await run('window.__k.inTab()');
    if (!inTab) { if (entered) return out; continue; }
    entered = true;
    out.push(await run('window.__k.seen()'));
  }
  throw new Error(`Tab ${entered ? 'never left' : 'never got into'} the brain tab in ${MAX_TABS} presses`);
}
// The app's own refresh, as its 5-second timer runs it. It must really have drawn the stage again:
// a refresh that was skipped or failed takes the keyboard from nothing and would prove nothing.
async function refresh() {
  const drawn = await run(`(() => { const old = Array.from(document.querySelectorAll('#makoStageField .mk-node')); brainRefresh(); return old.length > 0 && old.every((n) => !n.isConnected); })()`);
  if (!drawn) throw new Error('the refresh did not draw the stage again');
}

const PERMISSION = ['● Bash(npm test)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don\'t ask again for npm test commands in this project', '   3. No, and tell Claude what to do differently (esc)', ''].join('\r\n');
const QUESTION = ['Which store should the history use?', '❯ 1. Adapter', '  2. Port', ''].join('\r\n');

async function openPanes(n) {
  for (let i = 0; i < n; i++) {
    await run(`document.getElementById('makoTab-control').click(); document.getElementById('newTermShell').click(); true`);
    if (!await until(() => started.length === i + 1)) throw new Error(`pane ${i + 1} did not open`);
  }
  await run(`document.getElementById('makoTab-brain').click(); true`);
  return started.slice();
}

/** Press a key that sends something to an agent: what was sent since just before it. */
async function sent(keyCode) {
  await settle();
  const from = writes.length;
  await press(keyCode);
  await until(() => writes.length > from, 3000);
  await sleep(200);
  return writes.slice(from);
}

async function scenarioReach(_ids, out) {
  out.controls = await run('window.__k.controls()');
  out.walk = await walk();
  // Planted faults, seen by the same walk: a list Tab can't reach, a button that doesn't show
  // that it has the keyboard, and a list the mouse goes
  // through, as it does when something lies over it. (All are drawn once, so the 5-second redraw can't undo them.)
  await run(`(() => { document.getElementById('makoStageGroup').tabIndex = -1; const st = document.createElement('style'); st.id = 'planted'; st.textContent = '#makoStagePause:focus-visible { outline: none !important; } #makoStageLook { pointer-events: none; }'; document.head.appendChild(st); return true; })()`);
  out.planted = await walk();
  await run(`(() => { document.getElementById('makoStageGroup').removeAttribute('tabindex'); document.getElementById('planted').remove(); return true; })()`);
  // And back: Shift+Tab from the message box goes to the last card's Open pane.
  await run(`document.getElementById('makoMessageInput').focus(); true`);
  out.shiftTab = await press('Tab', ['shift']);
}

async function scenarioWork(ids, out) {
  const [perm, ask, busy] = ids;
  // A working agent: open its card, peek, and go back, with refreshes in between.
  const node = `stage|node||${busy}`;
  out.nodeAt = await tabTo(node);
  await refresh(); await refresh();
  out.afterRefresh = await focused();
  await press('Enter');
  out.opened = await run(`brainStage.state().focusId`);
  out.afterEnter = await focused();
  out.peekAt = await tabTo('right|peek||');
  await press('Space');
  out.peeked = await run(`!!document.getElementById('makoPeek')`);
  out.afterPeek = await focused();
  await refresh();
  out.afterPeekRefresh = await focused();
  // The same walk with the agent's card and its Peek box open.
  out.controls = await run('window.__k.controls()');
  out.walk = await walk();
  out.interruptAt = await tabTo('right|interrupt||');
  out.interrupted = await sent('Enter');
  out.backAt = await tabTo('right|backToRightNow||');
  await press('Enter');
  out.closed = await run(`brainStage.state().focusId === null`);
  out.tabAfterBack = await press('Tab');
  // Find: Ctrl+F, type, Enter goes to the agent's node; Esc in the box clears it.
  await press('F', ['control']);
  out.findFocused = await focused();
  for (const c of 'history') win.webContents.sendInputEvent({ type: 'char', keyCode: c });
  if (!await until(() => run(`document.getElementById('makoStageFind').value === 'history'`), 5000)) throw new Error('the find box did not take the typing');
  out.found = await press('Enter');
  await press('F', ['control']);
  await press('Escape');
  out.findCleared = await run(`document.getElementById('makoStageFind').value`);
  // A question, answered from its card.
  out.answerAt = await tabTo(`card|answer|opt-2|${ask}`);
  out.answered = await sent('Enter');
  send('pane-status-view', { paneId: ask, state: 'working' });
  if (!await until(() => run(`!document.querySelector('#makoConvoCards [data-task="${ask}"]')`))) throw new Error('the answered card did not go away');
  out.tabAfterAnswer = await press('Tab');
  // A permission: Deny sends Esc.
  out.denyAt = await tabTo(`card|deny||${perm}`);
  out.denied = await sent('Space');
  // Grouping, by the arrow keys.
  out.groupAt = await tabTo('tab|makoStageGroup||');
  const mode = () => run('brainStage.state().mode');
  out.modeBefore = await mode();
  await press('Down');
  out.modeAfter = await mode();
  // All that any agent got in the whole run, before a terminal has the keyboard.
  out.allSent = writes.slice();
  // Open pane brings the pane forward and its terminal takes the keyboard.
  await tabTo(node);
  await press('Enter');
  out.openAt = await tabTo('right|openPane||');
  await press('Enter');
  out.paneFront = await until(() => run(`document.documentElement.getAttribute('data-mako-tab') === 'control' && document.activeElement === terms.get(${JSON.stringify(busy)}).term.textarea`), 5000);
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-keyboard-app-harness', { cache: false });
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

  const scenarios = {};
  let fatal = null;
  let reported = false;
  let refused = null;
  const done = () => {
    if (reported) return;
    reported = true;
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, consoleErrors: consoleErrors.slice(0, 50), refused }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 2 * 60 * 1000);
  let at = 'start';
  try {
    await withTimeout(win.loadFile(path.join(__dirname, 'renderer', 'index.html')), STEP_TIMEOUT_MS, 'loadFile');
    await run(PRELUDE);
    if (!await until(() => run(`document.documentElement.getAttribute('data-mako-layout') === 'tabs' && !!document.getElementById('makoBrain') && typeof document.getElementById('newTermShell').onclick === 'function'`))) throw new Error('Mako did not start');
    win.focus(); win.webContents.focus();
    const ids = await openPanes(3);
    for (const [id, data, state] of [[ids[0], PERMISSION, 'attention'], [ids[1], QUESTION, 'attention'], [ids[2], 'Building the stage\r\n', 'working']]) {
      send('pty-data', { id, data });
      await sleep(150);
      send('pane-status-view', { paneId: id, state });
    }
    if (!await until(async () => { await run('brainRefresh(); true'); return run(`document.querySelectorAll('#makoConvoCards [data-action="answer"]').length === 2 && !!document.querySelector('#makoConvoCards [data-action="deny"]')`); })) throw new Error('the cards did not show');
    scenarios.ids = ids;
    for (const [name, fn] of [['reach', scenarioReach], ['work', scenarioWork]]) { at = name; scenarios[name] = {}; await fn(ids, scenarios[name]); progress(`${name}: done`); }
  } catch (e) { fatal = { scenario: at, error: String((e && e.message) || e) }; progress(`${at}: FAILED ${fatal.error}`); }
  // A redraw that failed says so only in Mako's own Logs. (What main would have been
  // asked for, such as the brief, can't be read here, and Logs rightly say that too: read-failed.)
  try { refused = await run(`(document.getElementById('logView').textContent.match(/\\[brain\\] REFUSED[^\\n]*/g) || []).filter((l) => !/\\(read-failed/.test(l)).slice(0, 10)`); } catch (e) { fatal = fatal || { scenario: 'logs', error: String((e && e.message) || e) }; }
  clearTimeout(watchdog);
  done();
});
