'use strict';
// Run: node app/message-box-dictation.test.js
//
// S81 (docs/COMPOSER-V1.md V2, "Talk (hold Ctrl Space) or type in the box"): with the cursor in the
// brain tab's message box, dictated words land in the box, not in the agent pane that was used last
// (which the brain tab hides). Measured in a REAL Electron window running the real index.html,
// preload.js and app.js: real clicks, real Ctrl Space key events, and every `pty-write` counted
// where main would receive it. Only main and the speech engine (no microphone, no model) are
// stand-ins. This one file is both sides: node runs the checks, Electron runs `harness()`.

const path = require('path');

if (process.versions.electron) harness();
else checks();

function harness() {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  const writes = [];
  const settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'control' };
  const finish = (report) => { process.stdout.write(JSON.stringify(report) + '\n'); app.exit(0); };
  setTimeout(() => finish({ ok: false, error: 'over budget' }), 60000);
  app.whenReady().then(async () => {
    const ses = session.fromPartition('message-box-dictation', { cache: false });
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|blob|data):/.test(d.url) }));
    const answers = {
      'get-settings': () => settings, 'save-settings': (_e, p) => Object.assign(settings, p),
      'list-repos': () => ({ repos: ['D:\\Workspace\\Demo'], selectedRepo: 'D:\\Workspace\\Demo' }), 'list-worktrees': () => [],
      'repo-github-url': () => '', 'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }),
      'get-agent-token-status': () => ({ ok: true, hasToken: true }), 'tlog-reset': () => ({ ok: true }),
      'pty-reserve': () => ({ ok: true, id: 'pty1' }), 'pty-start': (_e, _o, id) => ({ ok: true, id }),
      'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
    };
    for (const [name, fn] of Object.entries(answers)) ipcMain.handle(name, fn);
    ipcMain.on('pty-write', (_e, p) => writes.push(p));
    const win = new BrowserWindow({ show: false, width: 1440, height: 900,
      webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    win.show();
    const run = (src) => win.webContents.executeJavaScript(src, true);
    const until = (cond) => run(`new Promise((r) => { const end = Date.now() + 12000; (function f() { let ok = false; try { ok = !!(${cond}); } catch {} if (ok || Date.now() > end) r(ok); else setTimeout(f, 25); })(); })`);
    const click = async (sel) => {
      const at = await run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
    };
    // Hold Ctrl Space, say `words`, let go: real key events; the stand-in engine "hears" the words.
    const say = async (words) => {
      await run(`window.__words = ${JSON.stringify(words)}; true`);
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space', modifiers: ['control'] });
      const recorded = await until('window.ccSTT.isRecording()');
      const notice = await run(`document.getElementById('makoNotice').textContent`);
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space', modifiers: ['control'] });
      const done = await until('window.__delivered === window.__words');
      return { recorded, done, notice };
    };
    try {
      const out = {};
      await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
      out.booted = await until(`document.getElementById('makoMessageInput') && document.getElementById('sttMic').onclick && window.ccSTT`);
      await run(`(() => {
        let status = () => {}, result = () => {}, rec = false;
        Object.assign(window.ccSTT, {
          onStatus: (cb) => { status = cb; }, onResult: (cb) => { result = cb; },
          isStarting: () => false, isBusy: () => false, isRecording: () => rec, hasRetry: () => false,
          toggle: () => {
            rec = !rec;
            if (rec) { status({ state: 'recording' }); return Promise.resolve(); }
            status({ state: 'transcribing' });
            return new Promise((r) => setTimeout(r, 50)).then(() => { result(window.__words); status({ state: 'idle' }); window.__delivered = window.__words; });
          },
        });
        delete document.getElementById('sttMic').dataset.sttWired;
        setupSTTControls();
        return true;
      })()`);
      await run(`document.getElementById('newTermShell').click(); true`);
      out.paneOpen = await until('terms.size === 1 && activeTermId');
      await run(`document.getElementById('makoTab-brain').click(); true`);
      out.boxShown = await until(`document.getElementById('makoMessageInput').getBoundingClientRect().height > 0`);
      await click('#makoMessageInput');
      out.boxFocused = await until(`document.activeElement && document.activeElement.id === 'makoMessageInput'`);
      writes.length = 0;
      out.first = await say('start the next row');
      out.second = await say('and tell me when it is done');
      out.box = await run(`document.getElementById('makoMessageInput').value`);
      out.writesForBox = writes.slice();
      // The cursor somewhere else on the brain tab: the last used agent pane, as before.
      await run(`document.activeElement.blur(); true`);
      out.third = await say('hello agent');
      out.boxAfter = await run(`document.getElementById('makoMessageInput').value`);
      out.writesForPane = writes.map((w) => w.data).join('');
      out.log = await run(`document.getElementById('logView').textContent`);
      finish({ ok: true, out });
    } catch (e) { finish({ ok: false, error: String((e && e.stack) || e) }); }
  });
}

function checks() {
  const { spawnSync } = require('child_process');
  let passed = 0, failed = 0;
  const assert = (cond, label) => {
    if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
    else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
  };
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.platform === 'linux' ? ['--no-sandbox', __filename] : [__filename];
  const res = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 90000 });
  const line = String(res.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
  const report = line ? JSON.parse(line) : { ok: false, error: `no report; exit ${res.status}; ${String(res.stderr).slice(-1500)}` };
  assert(report.ok === true, `the real page ran (${report.error || 'ok'})`);
  if (report.ok) {
    const o = report.out;
    assert(o.booted && o.paneOpen && o.boxShown && o.boxFocused, 'an agent pane is open, and a real click put the cursor in the message box');
    assert(o.first.recorded && o.first.done && o.second.done, 'holding Ctrl Space records and letting go delivers, twice');
    assert(/^Recording for the message box\./.test(o.first.notice), `the notice names the message box (got ${JSON.stringify(o.first.notice)})`);
    assert(o.box === 'start the next row and tell me when it is done ', `both sentences are in the box, one after the other (got ${JSON.stringify(o.box)})`);
    assert(o.writesForBox.length === 0, `the agent pane got nothing (got ${JSON.stringify(o.writesForBox)})`);
    assert(/^Recording for pane pty1\./.test(o.third.notice) && o.writesForPane === 'hello agent ', `with the cursor elsewhere, the words go to the agent pane, as before (got ${JSON.stringify([o.third.notice, o.writesForPane])})`);
    assert(o.boxAfter === o.box, 'and the box keeps what it had');
    assert(/delivered to the message box \(18 chars\)/.test(o.log) && !/start the next row|and tell me|hello agent/.test(o.log), 'Logs name the box and the length, never the words');
  }
  process.stdout.write(`\nmessage-box-dictation: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
