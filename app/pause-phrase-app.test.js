'use strict';
// Run: node app/pause-phrase-app.test.js
//
// S81 (docs/COMPOSER-V1.md V10): "pause all" and "resume all", typed or said into the brain tab's
// message box, do what the two buttons do and reach no pane and no Send handler. Measured in a REAL
// Electron window running the real index.html, preload.js and app.js: real keys and clicks, a real
// Ctrl Space hold, and every `pty-write` counted where main would receive it. Stand-ins: main, the
// speech engine (no microphone, no model), a pane's `working` status, and, for "the Composer on", an
// enabled Send with its own submit handler, which is what turns it on (brain-stage.js).
// This one file is both sides: node runs the checks, Electron runs `harness()`.

const path = require('path');

if (process.versions.electron) harness();
else checks();

function harness() {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  const writes = [];
  let composer = 'off'; // what a Composer pane's own Send (S80) reads and calls, once it is here
  const composerGot = [];
  const settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'control' };
  const finish = (report) => { process.stdout.write(JSON.stringify(report) + '\n'); app.exit(0); };
  setTimeout(() => finish({ ok: false, error: 'over budget' }), 60000);
  app.whenReady().then(async () => {
    const ses = session.fromPartition('pause-phrase', { cache: false });
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|about|blob|data):/.test(d.url) }));
    const answers = {
      'get-settings': () => settings, 'save-settings': (_e, p) => Object.assign(settings, p),
      'list-repos': () => ({ repos: ['D:\\Workspace\\Demo'], selectedRepo: 'D:\\Workspace\\Demo' }), 'list-worktrees': () => [],
      'repo-github-url': () => '', 'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }),
      'get-agent-token-status': () => ({ ok: true, hasToken: true }), 'tlog-reset': () => ({ ok: true }),
      'pty-reserve': () => ({ ok: true, id: 'pty1' }), 'pty-start': (_e, _o, id) => ({ ok: true, id }),
      'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
    };
    answers['composer-pause-set'] = () => ({ ok: true, handled: false }); // the pause it shares with Mako's (S80)
    answers['composer-pane-status'] = () => ({ state: composer });
    answers['composer-send'] = (_e, text) => { composerGot.push(text); return { ok: true }; };
    for (const [name, fn] of Object.entries(answers)) ipcMain.handle(name, fn);
    ipcMain.on('pty-write', (_e, p) => writes.push(p.data));
    const win = new BrowserWindow({ show: false, width: 1440, height: 900,
      webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    win.show();
    const run = (src) => win.webContents.executeJavaScript(src, true);
    const until = (cond, ms = 12000) => run(`new Promise((r) => { const end = Date.now() + ${ms}; (function f() { let ok = false; try { ok = !!(${cond}); } catch {} if (ok || Date.now() > end) r(ok); else setTimeout(f, 25); })(); })`);
    const click = async (sel) => {
      const at = await run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 });
    };
    // Real key presses into the box, which has the cursor, emptied first.
    const type = async (words) => {
      await run(`document.getElementById('makoMessageInput').value = ''; true`);
      await click('#makoMessageInput');
      await until(`document.activeElement && document.activeElement.id === 'makoMessageInput'`);
      for (const c of words) win.webContents.sendInputEvent({ type: 'char', keyCode: c });
      return until(`document.getElementById('makoMessageInput').value === ${JSON.stringify(words)}`);
    };
    const enter = () => { for (const t of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type: t, keyCode: 'Return' }); };
    const say = async (words) => {
      await run(`document.getElementById('makoMessageInput').value = ''; document.getElementById('makoMessageInput').focus(); window.__delivered = ''; window.__words = ${JSON.stringify(words)}; true`);
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space', modifiers: ['control'] });
      await until('window.ccSTT.isRecording()');
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space', modifiers: ['control'] });
      return until('window.__delivered === window.__words');
    };
    const look = async (paused) => {
      await until(`document.getElementById('makoPausedBanner').hidden === ${!paused}`, 3000);
      const s = await run(`(() => { const b = document.getElementById('makoPausedBanner'); return { paused: !b.hidden, banner: b.textContent, pressed: document.getElementById('makoPauseAll').getAttribute('aria-pressed') === 'true', held: pauseAll.isPaused(), box: document.getElementById('makoMessageInput').value, line: document.getElementById('makoPhraseNote').textContent, notice: document.getElementById('makoNotice').textContent }; })()`);
      return { ...s, writes: writes.splice(0), saved: typeof settings.uiPausedSince === 'string' };
    };
    try {
      const out = {};
      await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
      out.booted = await until(`document.getElementById('makoPhraseNote') && document.getElementById('sttMic').onclick && window.ccSTT`);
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
      await run(`pauseAll.noteView({ paneId: activeTermId, state: 'working' }); document.getElementById('makoTab-brain').click(); true`);
      await until(`document.getElementById('makoMessageInput').getBoundingClientRect().height > 0`);
      writes.length = 0;

      win.webContents.send('pty-data', { id: 'pty1', data: 'pause all\r\nPause all.\r\n' });
      await until(`terms.get('pty1').term.buffer.active.getLine(1).translateToString(true) === 'Pause all.'`, 4000);
      out.fromPane = { shown: await run(`terms.get('pty1').term.buffer.active.getLine(1).translateToString(true)`), ...await look(false) };

      for (const mode of ['off', 'on']) {
        const m = out[mode] = {};
        if (mode === 'on') {
          composer = 'running';
          await run(`document.activeElement.blur(); document.getElementById('makoMessageInput').focus(); new Promise((r) => setTimeout(() => r(true), 100))`);
          await run(`window.__sent = []; document.getElementById('makoMessageSend').disabled = false; document.getElementById('makoMessageBox').addEventListener('submit', () => window.__sent.push(document.getElementById('makoMessageInput').value)); true`);
        }
        const submit = () => (mode === 'on' ? click('#makoMessageSend') : enter());
        m.sendOff = await run(`document.getElementById('makoMessageSend').disabled`);
        await type('pause all');
        m.hint = await run(`document.getElementById('makoPhraseNote').textContent`);
        await submit(); m.typedPause = await look(true);
        await type('resume all'); await submit(); m.typedResume = await look(false);
        await say('Pause all.'); m.saidPause = await look(true);
        await say('Resume all.'); m.saidResume = await look(false);
        await type('pause all lanes'); await submit(); await new Promise((r) => setTimeout(r, 200)); m.longer = await look(false);
        await say('Pause all of them.'); await new Promise((r) => setTimeout(r, 200)); m.saidLonger = await look(false);
      }
      out.sent = await run('window.__sent');
      out.composerGot = composerGot;
      await run(`window.__shell = shell; shell = { ...shell, setPaused() { throw new Error('planted'); } }; true`);
      await type('pause all'); enter();
      await until(`/did not work/.test(document.getElementById('makoPhraseNote').textContent)`, 3000);
      out.fails = await look(false);
      await run(`shell = window.__shell; true`);
      await until(`/"pause all" failed/.test(document.getElementById('logView').textContent)`, 3000); // Logs are drawn a frame later
      out.log = await run(`document.getElementById('logView').textContent`);
      finish({ ok: true, out });
    } catch (e) { finish({ ok: false, error: String((e && e.stack) || e) }); }
  });
}

function checks() {
  const { spawnSync } = require('child_process');
  let passed = 0, failed = 0;
  const assert = (cond, label, got) => {
    if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
    else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(got)})\n`); failed++; }
  };
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.platform === 'linux' ? ['--no-sandbox', __filename] : [__filename];
  const res = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 90000 });
  const line = String(res.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
  const report = line ? JSON.parse(line) : { ok: false, error: `no report; exit ${res.status}; ${String(res.stderr).slice(-1500)}` };
  assert(report.ok === true, 'the real page ran', report.error);
  if (report.ok) {
    const o = report.out;
    const ESC = '\u001b';
    const paused = (s) => s.paused && s.pressed && s.held && s.saved && /^Paused since \d{1,2}:\d{2}/.test(s.banner) && s.box === '' && s.writes.length === 1 && s.writes[0] === ESC;
    const running = (s) => !s.paused && !s.pressed && !s.held && !s.saved && s.writes.length === 0;
    assert(o.booted && o.paneOpen, 'an agent pane is open', o);
    assert(o.fromPane.shown === 'Pause all.' && running(o.fromPane), 'the phrase printed in a pane pauses nothing', o.fromPane);
    for (const mode of ['off', 'on']) {
      const m = o[mode];
      const w = `Composer ${mode}`;
      assert(m.sendOff === (mode === 'off') && m.hint === 'Press Enter to pause all.', `${w}: the box says what Enter will do`, m);
      assert(paused(m.typedPause), `${w}: typed "pause all" pauses as the button does: banner, button, saved, new panes held, and the working pane gets one Esc and no words`, m.typedPause);
      assert(running(m.typedResume) && m.typedResume.box === '', `${w}: typed "resume all" resumes and writes nothing to a pane`, m.typedResume);
      assert(paused(m.saidPause) && /^Paused\. Esc requested for 1 working pane/.test(m.saidPause.notice), `${w}: said "Pause all." pauses at once, and its notice stays on screen`, m.saidPause);
      assert(running(m.saidResume) && m.saidResume.box === '' && /^Resumed\./.test(m.saidResume.notice), `${w}: said "Resume all." resumes`, m.saidResume);
      assert(running(m.longer) && running(m.saidLonger) && m.saidLonger.box === 'Pause all of them. ', `${w}: a longer message, typed or said, pauses nothing`, [m.longer, m.saidLonger]);
    }
    assert(JSON.stringify(o.sent) === '["pause all lanes"]' && o.composerGot.every((t) => t === 'pause all lanes'), 'the Composer\'s Send got the longer message and neither phrase', [o.sent, o.composerGot]);
    assert(running(o.fails) && o.fails.box === 'pause all' && /^"pause all" did not work: /.test(o.fails.line) && o.fails.notice === o.fails.line && /"pause all" failed \(Error\)/.test(o.log) && !/planted/.test(o.log),
      'a pause that fails names the phrase beside the box, in the notice and in Logs, and the words stay', o.fails);
  }
  process.stdout.write(`\npause-phrase-app: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
