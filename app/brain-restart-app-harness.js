// S80 (docs/COMPOSER-V1.md "V5"): the "this was running when Mako stopped" card in the running app.
// APPLICATION harness: real Electron, real preload, real renderer; main is replaced, but its side of
// the card is the real code: a first run writes the Composer's event log, and the second reads it back
// (composer/startup.js) and serves the card (composer/restart-card.js, recovery-actions.js). Only the
// dispatch core and the safe phrase's check are stand-ins. Every click is a real mouse press.
//
// MAKO_SHOTS=<folder> also saves pictures. Output is one JSON document on stdout, which
// brain-restart-app-integration.test.js reads.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { composerStartup } = require('./composer/startup');
const { createRestartCard } = require('./composer/restart-card');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

const STEP_TIMEOUT_MS = 30000;
const SHOTS = process.env.MAKO_SHOTS || '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-restart-app-'));
const FENCED = new Set(['web-scout']);
const remote = [];
const consoleErrors = [];
const restarted = [];
const phrases = [];
let on = true;
let refusedOnce = false;
let win = null;

const run = (source) => {
  let t;
  return Promise.race([win.webContents.executeJavaScript(source, true), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout: page step')), STEP_TIMEOUT_MS); })]).finally(() => clearTimeout(t));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await fn()) return true; await sleep(30); } return false; }
const progress = (line) => process.stderr.write(`[brain-restart] ${line}\n`);
async function shot(name) { if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG()); }
const startup = () => composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
const row = (lane) => `[data-restart="login-page ${lane}"]`;
const text = (sel) => run(`(document.querySelector(${JSON.stringify(sel)}) || { textContent: '' }).textContent`);

// The page can shift between measuring a button and the press landing, so a press that hit nothing is
// made again, as a person would.
async function clickUntil(selector, done, label) {
  for (let i = 0; i < 6; i++) {
    const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    if (at) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    if (await until(done, 1500)) return;
  }
  throw new Error(`${label}: the card says ${JSON.stringify(await text('#makoRestartCard'))}`);
}

async function scenario(out) {
  if (!await until(() => run(`!!document.querySelector('${row('build')}')`), 15000)) throw new Error('the card did not show');
  await run(`document.querySelector('[data-kind="restart-card"]').scrollIntoView({ block: 'center' }); true`);
  await sleep(200);
  await shot('restart-card');
  out.text = await text('#makoRestartCard');
  out.visible = await run(`(() => { const b = document.querySelector('[data-kind="restart-card"]').getBoundingClientRect(); return b.width > 100 && b.height > 100; })()`);
  await sleep(700); // a press right after the rows appear is refused
  await run(`document.querySelector('${row('build')} [data-action="restartWorker"]').click(); true`);
  await sleep(200);
  out.afterCodeClick = refusedOnce;
  await clickUntil(`${row('build')} [data-action="restartWorker"]`, () => refusedOnce, 'Restart, refused');
  await until(async () => /Not done/.test(await text(row('build'))));
  out.refused = await text(row('build'));
  await clickUntil(`${row('build')} [data-action="restartWorker"]`, () => restarted.length === 1, 'Restart');
  await until(async () => /back in a new pane/.test(await text(row('build'))));
  out.restarted = await text(row('build'));
  await clickUntil(`${row('tests')} [data-action="restartWorker"]`, () => restarted.length === 2, 'Restart (Tier 2)');
  // Tier 3: the phrase window opens, takes real typing, and only then is the worker restarted.
  await clickUntil(`${row('deploy')} [data-action="restartWorker"]`, () => run(`!!document.getElementById('makoSafePhraseAsk')`), 'Restart (Tier 3)');
  out.phraseAsked = await text('#makoSafePhraseAsk');
  out.beforePhrase = restarted.length;
  for (const c of 'blue coral') {
    const keyCode = c === ' ' ? 'Space' : c;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'char', keyCode: c });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(15);
  }
  await clickUntil('#makoSafePhraseAsk .mk-btn-primary', () => restarted.length === 3, 'the phrase');
  out.phrases = phrases.slice();
  // Drop asks once more, then writes its record.
  await sleep(700);
  await clickUntil(`${row('docs')} [data-action="dropWorker"]`, async () => /Yes, drop it/.test(await text(row('docs'))), 'Drop');
  out.beforeSure = startup().card.tasks.some((t) => t.lane_id === 'docs');
  await clickUntil(`${row('docs')} [data-action="dropWorker"]`, async () => /is dropped/.test(await text(row('docs'))), 'Yes, drop it');
  await shot('restart-card-done');
  out.onRecordAfterDrop = startup().card.tasks.some((t) => t.lane_id === 'docs');
  out.calls = restarted.map((c) => [c.row.lane_id, c.approval, c.auto]);
  out.xss = await run('window.__restartXss === 1');
  // Its last words stay 15 seconds, then the card goes by itself.
  out.gone = await until(() => run(`!document.querySelector('[data-kind="restart-card"]')`), 25000);
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('brain-restart-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = details.url.startsWith('file:') || details.url.startsWith('devtools:') || details.url.startsWith('about:');
    if (!local) remote.push(details.url.slice(0, 200));
    callback({ cancel: !local });
  });
  const out = {};
  let fatal = null;
  let reported = false;
  const done = () => {
    if (reported) return;
    reported = true;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp folder; the OS clears it */ }
    process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios: { card: out }, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
    app.exit(fatal === null ? 0 : 1);
  };
  const watchdog = setTimeout(() => { fatal = { scenario: 'watchdog', error: 'over budget' }; done(); }, 2 * 60 * 1000);
  try {
    // The run that stopped: four workers, one of them never got its pane.
    const before = startup();
    const lane = (id, tier) => ({ kind: 'intent', action: 'start', task_id: 'login-page', lane_id: id, provider: 'claude', model: 'opus-5.5', effort: 'high', tier, repo: 'shop', session_id: `00000000-0000-4000-8000-${id.padEnd(12, '0').replace(/[^0-9a-f]/g, '0')}`, files: [`${id}.js`] });
    const at = (id, pane, to) => ({ kind: 'state', task_id: 'login-page', lane_id: id, pane_id: pane, to });
    for (const r of [lane('build', 1), at('build', 'pty1', 'working'), lane('tests', 2), at('tests', 'pty2', 'needs_you'), lane('deploy', 3), at('deploy', 'pty3', 'working'), lane('docs', 1)]) {
      const a = before.log.append(r);
      if (!a.ok) throw new Error(`the first run's record was refused: ${a.reason}`);
    }
    const st = startup();
    const core = { isPaused: () => false, snapshot: () => ({ panes: [] }), betweenStarts: async (fn) => fn(), restartRecovered: async (x) => {
      // The first try is refused, with markup in its reason.
      if (!refusedOnce) { refusedOnce = true; throw new Error('no pane <img src=x onerror="window.__restartXss=1">'); }
      restarted.push(x);
      return { pane_id: `pty${20 + restarted.length}`, plan_id: 'restart-1' };
    } };
    const card = createRestartCard({ enabled: () => on, recovery: () => st, core: () => core, callerId: () => 'pty10', fencedRoles: FENCED, phraseCheck: () => true, report: progress });
    const handlers = {
      'get-settings': () => ({ theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain' }),
      'save-settings': (_e, partial) => ({ ...partial }),
      'list-repos': () => ({ repos: ['D:\\Workspace\\AgentCommandCenter'], selectedRepo: 'D:\\Workspace\\AgentCommandCenter' }),
      'list-worktrees': () => [],
      'repo-github-url': () => '',
      'get-gemini-key-status': () => ({ ok: true, hasKey: true, available: true }),
      'get-agent-token-status': () => ({ ok: true, hasToken: true }),
      'tlog-reset': () => ({ ok: true }),
      'library-list': () => ({ ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false }),
      'composer-log-read': () => ({ ok: true, unreadable: 0, truncated: false, records: [] }),
      'composer-restart-read': () => card.read(),
      'composer-restart-lane': (_e, a) => card.restart(a),
      'composer-restart-drop': (_e, a) => card.drop(a),
      'safe-phrase-approve': (_e, scope, phrase) => { phrases.push([scope, phrase]); return { ok: true }; },
    };
    for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, fn);
    for (const channel of ['pty-write', 'pty-release', 'pty-kill', 'pty-resize']) ipcMain.on(channel, () => {});
    win = new BrowserWindow({
      show: false, width: 1440, height: 900,
      webPreferences: { session: ses, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => { if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() }); });
    win.webContents.on('render-process-gone', (_e, d) => { fatal = { scenario: 'render-process-gone', error: String(d && d.reason) }; done(); });
    win.show();
    on = false; // the Composer's setting is off, as it is by default
    await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    out.mounted = await until(() => run(`!!document.getElementById('makoRestartCard')`), 15000);
    await sleep(1000);
    out.whileOff = await text('#makoRestartCard');
    on = true;
    win.focus(); win.webContents.focus();
    await scenario(out);
  } catch (e) { fatal = { scenario: 'card', error: String((e && e.message) || e) }; progress(`FAILED ${fatal.error}`); }
  clearTimeout(watchdog);
  done();
});
