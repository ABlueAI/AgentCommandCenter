'use strict';
// Run: node app/knows-keyboard.test.js   (Linux: under xvfb-run -a)
//
// S18 (docs/DESIGN-BRIEF-1.1.md 3.6, "every control is reachable by Tab"; "dialogs trap focus and Esc
// closes them", of which this panel, being no dialog, takes the Esc and not the trap): the
// brain tab's "What Mako knows" panel worked with the keyboard alone, in a REAL Electron window
// running the real index.html, preload.js and app.js, over the real knows modules and a small vault
// on disk, with real key events. Only main's other channels are stand-ins. This one file is both
// sides: node runs the checks, Electron runs `harness()`.

const path = require('path');

if (process.versions.electron) harness();
else checks();

function harness() {
  const fs = require('fs');
  const os = require('os');
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  const { createVaultKnows } = require('./composer/vault-knows');
  const { createTopics } = require('./composer/topics');
  const { createKnowsIpc } = require('./composer/knows-ipc');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-knows-keyboard-'));
  const vault = path.join(root, 'Vault');
  fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'Notes', 'Planted.md'), 'the axolotl almanac\n');
  const finish = (report) => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* temp folder; the OS clears it */ }
    process.stdout.write(JSON.stringify(report) + '\n');
    app.exit(0);
  };
  setTimeout(() => finish({ ok: false, error: 'over budget' }), 60000);
  app.whenReady().then(async () => {
    const ses = session.fromPartition('knows-keyboard', { cache: false });
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|blob|data):/.test(d.url) }));
    const knows = createVaultKnows({ fs, now: () => new Date(), getVaultDir: () => vault, getRepoDecisionsFile: () => path.join(__dirname, '..', 'docs', 'DECISIONS.md') });
    const ipc = createKnowsIpc({
      assessSender: () => ({ ok: true }), knows, topics: createTopics({ fs, now: () => new Date(), openVault: () => knows.openVault() }),
      openExternal: async () => {}, saveVaultDir: () => {}, chooseFolder: async () => null,
    });
    const answers = {
      'get-settings': () => ({ theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' }), 'save-settings': (_e, p) => ({ ...p }),
      'list-repos': () => ({ repos: ['D:\\Workspace\\Demo'], selectedRepo: 'D:\\Workspace\\Demo' }), 'list-worktrees': () => [],
      'repo-github-url': () => '', 'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }),
      'get-agent-token-status': () => ({ ok: true, hasToken: true }), 'tlog-reset': () => ({ ok: true }),
      'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
      'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records: [] }),
      'knows-read': (e, what) => ipc.handleRead(e, what), 'knows-search': (e, q) => ipc.handleSearch(e, q),
      'knows-open': (e, l) => ipc.handleOpen(e, l), 'knows-choose-vault': (e) => ipc.handleChooseVault(e), 'topics-phrase': (e, t) => ipc.handlePhrase(e, t),
    };
    for (const [name, fn] of Object.entries(answers)) ipcMain.handle(name, fn);
    const win = new BrowserWindow({ show: false, width: 1440, height: 900,
      webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    win.show();
    const run = (src) => win.webContents.executeJavaScript(src, true);
    const until = (cond) => run(`new Promise((r) => { const end = Date.now() + 10000; (function f() { let ok = false; try { ok = !!(${cond}); } catch {} if (ok || Date.now() > end) r(ok); else setTimeout(f, 20); })(); })`);
    // One key, and back once the page has had its release.
    const press = async (keyCode, modifiers) => {
      const n = await run('window.__ups');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      if (!await until(`window.__ups > ${n}`)) throw new Error(`the page never got ${keyCode}`);
    };
    const type = (words) => { for (const c of words) win.webContents.sendInputEvent({ type: 'char', keyCode: c }); };
    const at = () => run(`(() => { const e = document.activeElement; return e === document.body ? 'nothing' : e.id || e.getAttribute('aria-label') || e.textContent; })()`);
    const shown = () => run(`!document.getElementById('makoKnows').hidden`);
    const panelRead = () => until(`document.querySelectorAll('#makoKnows [data-section]').length >= 6`);
    const open = async () => {
      await run(`document.getElementById('makoKnows').replaceChildren(); document.getElementById('makoShark').focus(); true`);
      await press('Enter');
      if (!await panelRead()) throw new Error('the panel did not draw');
    };
    try {
      const out = {};
      await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
      await run(`window.__ups = 0; window.addEventListener('keyup', () => { window.__ups += 1; }, true); true`);
      out.booted = await until(`document.documentElement.getAttribute('data-mako-tab') === 'brain' && !document.getElementById('makoShark').disabled`);
      win.focus(); win.webContents.focus();
      await open();
      out.opened = [await shown(), await at()];
      await press('Tab');
      out.firstTab = await at();
      out.refreshed = await run(`(() => { const on = brainStageOnScreen(); brainRefresh(); return on; })()`);
      out.afterRefresh = await at();
      await press('Escape');
      out.closed = [await shown(), await at()];
      // Close, by Enter on its button.
      await open(); await press('Tab'); await press('Enter');
      out.closeButton = [await shown(), await at()];
      // Search by keys: Esc clears the words first, and closes the panel after that.
      await open();
      await run(`document.querySelector('#makoKnows .mk-knows-query').focus(); true`);
      type('axolotl');
      await until(`document.querySelector('#makoKnows .mk-knows-query').value === 'axolotl'`);
      await press('Enter');
      out.found = await until(`/Planted/.test(document.querySelector('#makoKnows .mk-knows-results-host').textContent)`);
      await press('Escape');
      out.searchFirst = [await shown(), await run(`document.querySelector('#makoKnows .mk-knows-query').value`)];
      await press('Escape');
      out.searchSecond = [await shown(), await at()];
      // A half-typed topic phrase is there again after the panel was closed; after a topic is made the panel is drawn again and keeps the keyboard.
      await open();
      await run(`document.querySelector('#makoKnows .mk-topic-input').focus(); true`);
      type('new topic: Harness topic');
      await until(`document.querySelector('#makoKnows .mk-topic-input').value.endsWith('Harness topic')`);
      await press('Escape');
      out.topicFirst = [await shown(), await at()];
      await run(`window.__old = document.querySelector('#makoKnows .mk-topic-input'); true`);
      await press('Enter');
      if (!await until(`document.querySelector('#makoKnows .mk-topic-input') !== window.__old`)) throw new Error('the panel was not drawn again');
      out.topicBack = [await shown(), await run(`document.querySelector('#makoKnows .mk-topic-input').value`)];
      await run(`document.querySelector('#makoKnows .mk-topic-input').focus(); true`);
      await press('Enter');
      out.topicMade = await until(`document.querySelector('#makoKnows .mk-topic-input').value === ''`) && await until(`/Harness topic/.test(document.querySelector('#makoKnows .mk-topic[data-topic]').textContent)`);
      out.afterRedraw = await at();
      await press('Escape');
      out.topicClosed = [await shown(), await at()];
      // Closed while the keyboard is elsewhere: it stays where Blue put it. Esc elsewhere closes nothing.
      await open();
      await run(`document.getElementById('makoMessageInput').focus(); true`);
      await press('Escape');
      out.elsewhere = [await shown(), await at()];
      await run('knowsToggle(false); true');
      out.elsewhereClosed = [await shown(), await at()];
      // Opened with the keyboard on nothing, as a click on the shark's body leaves it.
      await run(`document.activeElement.blur(); knowsToggle(true); true`);
      out.fromNothing = [await shown(), await at()];
      await press('Escape');
      out.fromNothingClosed = [await shown(), await at()];
      // The Library reader left maximized in the hidden control room doesn't take the key.
      await open();
      out.maximized = await run(`libMaximizer.toggle('lib-reader', document.getElementById('libReader'))`);
      await press('Escape');
      out.maximizedClosed = [await shown(), await at(), await run('libMaximizer.maximizedId')];
      finish({ ok: true, out });
    } catch (e) { finish({ ok: false, error: String((e && e.stack) || e) }); }
  }).catch((e) => finish({ ok: false, error: `set-up: ${String((e && e.stack) || e)}` }));
}

function checks() {
  const { spawnSync } = require('child_process');
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    process.stdout.write('knows-keyboard: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
    process.exit(0);
  }
  let passed = 0, failed = 0;
  const eq = (a, b, label) => {
    if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
    else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed++; }
  };
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.platform === 'linux' ? ['--no-sandbox', __filename] : [__filename];
  const res = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 90000 });
  const line = String(res.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
  const report = line ? JSON.parse(line) : { ok: false, error: `no report; exit ${res.status}; ${res.error ? res.error.message : ''}; ${String(res.stderr).slice(-1500)}` };
  eq(report.ok, true, `the real page ran (${report.error || 'ok'})`);
  if (report.ok) {
    const o = report.out;
    const CLOSE = 'Close "What Mako knows"';
    eq([o.booted, o.opened], [true, [true, 'makoKnows']], 'Enter on the Mako button opens the panel, and the panel has the keyboard');
    eq([o.firstTab, o.refreshed, o.afterRefresh], [CLOSE, true, CLOSE], 'the next Tab is its Close button, which keeps the keyboard through the tab\'s own refresh');
    eq(o.closed, [false, 'makoShark'], 'Esc closes the panel and the Mako button has the keyboard again');
    eq(o.closeButton, [false, 'makoShark'], 'so does Enter on Close');
    eq([o.found, o.searchFirst], [true, [true, '']], 'a search by keys finds the note; Esc in the search box clears the words and leaves the panel open');
    eq(o.searchSecond, [false, 'makoShark'], 'a second Esc closes it');
    eq([o.topicFirst, o.topicBack], [[false, 'makoShark'], [true, 'new topic: Harness topic']], 'Esc in a half-typed topic closes the panel, and the words are there when it opens again');
    eq([o.topicMade, o.afterRedraw], [true, 'makoKnows'], 'after Enter makes the topic, the panel is drawn again and still has the keyboard');
    eq(o.topicClosed, [false, 'makoShark'], 'and Esc still closes it');
    eq(o.elsewhere, [true, 'makoMessageInput'], 'Esc in the message box does not close the panel');
    eq([o.fromNothing, o.fromNothingClosed], [[true, 'makoKnows'], [false, 'makoShark']], 'opened with the keyboard on nothing, Esc gives it to the Mako button');
    eq([o.maximized, o.maximizedClosed], [true, [false, 'makoShark', 'lib-reader']], 'a reader left maximized on the hidden control room does not take the Esc');
    eq(o.elsewhereClosed, [false, 'makoMessageInput'], 'closing the panel from elsewhere does not move the keyboard');
  }
  process.stdout.write(`\nknows-keyboard: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
