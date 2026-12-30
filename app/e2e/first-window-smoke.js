'use strict';
// Run: node app/e2e/first-window-smoke.js [--app <dir>] [--expect-fail] [--artifacts <dir>] [--brain-tab] [--apps-pane]
//
// S72: the e2e smoke test. Playwright's `_electron.launch` starts the real Mako (app/main.js,
// through the repository's own pinned Electron) and checks that its first window loads:
//   1. a first window opens;
//   2. it shows the trusted entry document (app/renderer/index.html), not some other page;
//   3. the preload bridge (`window.cc`) exists, so main and preload both ran;
//   4. the boot sequence in renderer/app.js reached its end: it sets document.title to the build
//      label ("Mako (dev) 1.0.0 · branch@commit") only after repos, the UI wiring and Quick Links
//      have loaded, so a title still reading plain "Mako" means boot stopped part way;
//   5. the repo picker (#repoSelect) is visible;
//   6. no uncaught error reached the page while it loaded;
//   7. the window can load ONNX Runtime's WebAssembly from the installed packages (#274): it imports
//      each folder's .mjs and fetches its .wasm, under the real content security policy and main.js's
//      real window settings. Dictate and read-aloud both depend on this, and it needs no model.
//
// It runs as the dev copy (`--dev-instance`, app/instance-profile.js) with a fresh temporary profile.
// The test-only fixture blocks renderer network requests and records external opens in memory.
// While it runs, Playwright opens two loopback-only debug ports on that dev copy
// (the Node inspector and Chromium's remote debugging, `--inspect=0 --remote-debugging-port=0`), so
// on a PC, run it only when no untrusted local process is running.
//
// Playwright marks its Electron support experimental. So every failure, Playwright's own included,
// fails the run visibly with the step that failed; nothing is retried or skipped. A hard timer
// kills Electron and fails the run if anything hangs. With --artifacts, a screenshot (when a window
// exists) and a JSON report are written to that folder on the machine that ran it. CI's e2e job
// uploads that folder as the e2e-artifacts artifact only when one of its steps failed; after a pass
// the log is the record.
//
// On Mako itself (not the broken fixtures) it also runs the numbered PC checks in runPcChecks: the
// window's security preferences, the Quick Links bundle, the window icon, and (S95) the build mode
// switch drawn in the top bar, disabled and reading "Build mode: not readable" with no repository.
//
// `--brain-tab` (S85, the brain tab's Playwright set-up for S81 and S82 to build on) also opens the
// Brain tab from the shared navigation (S66) after boot and checks that it is selected and its panel
// shows, with no uncaught error, then clicks back to the control room, which the dev copy remembers.
// S81 adds checks there, from an event log seeded in the temporary profile (two `message` records
// dated before this start, the last from Blue): the conversation column draws Blue's line, the
// shark's state word reads Idle (that message is from an earlier run, #1171), then Thinking once a
// message from Blue in this run is added to the log (docs/COMPOSER-V1.md S2), and Ctrl F puts the
// keyboard in the stage's find box.
//
// `--apps-pane` (S96) selects a seeded project and, after boot, drives the Connected apps screen and
// the apps pane with a stand-in Claude Code (app/e2e/apps-pane-smoke.js says what it checks).
//
// `--expect-fail` inverts the exit code (0 only when the smoke check FAILED). CI uses it on the
// broken fixture apps in app/e2e/fixtures/ on every run, so the job keeps proving it can fail.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');

// S81: the event log the --brain-tab run seeds (docs/COMPOSER-CONTRACTS.md, EventRecord).
const SEEDED_BLUE_TEXT = 'Smoke check: draw this line from Blue.';
const SEEDED_LOG = Object.freeze([
  { v: 1, seq: 1, at: '2026-12-09T00:00:00Z', kind: 'message', from: 'composer', text: 'Ready when you are.' },
  { v: 1, seq: 2, at: '2026-12-09T00:00:05Z', kind: 'message', from: 'blue', text: SEEDED_BLUE_TEXT },
]);
// #1171: adds a message from Blue dated now, as the app's own append would write it.
function addBlueMessageNow(file) {
  const last = fs.readFileSync(file, 'utf8').trim().split('\n').pop();
  fs.appendFileSync(file, `${JSON.stringify({ v: 1, seq: JSON.parse(last).seq + 1, at: new Date().toISOString(), kind: 'message', from: 'blue', text: 'Smoke check: a message in this run.' })}\n`);
}
// S18: the morning brief the --brain-tab run seeds in a temporary vault; its first line must show in
// the right panel, and the rest stays one click away.
const RIGHT_PANEL_WIDTHS = Object.freeze([1280, 1600, 1920]);
const SEEDED_BRIEF_FIRST = 'Smoke check: merge #741 first, it is marked ready.';
function seededBrief(date) {
  return ['---', 'mako-note: brief', `date: ${date}`, `ran_at: ${date} 07:30`, '---', `# Morning brief, ${date}`, '', SEEDED_BRIEF_FIRST,
    'Usage: not read (the smoke has no usage file).', '', '## Merged overnight', '- #745 "S81: T12 guard tests"', '- #741 "S19: pane status after a restart"',
    '', '## Waits on you', '- nothing'].join('\n') + '\n';
}
const localDay = (t) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const { pathToFileURL } = require('url');
const { CONFIG_FILENAME } = require('../quick-links-store');
const { isIsolated } = require('./smoke-profile');
const appsPaneSmoke = require('./apps-pane-smoke');

const APP_DIR_DEFAULT = path.resolve(__dirname, '..');
const LAUNCH_TIMEOUT_MS = 60000;   // Electron start to first window (cold Windows runners are slow)
const BOOT_TIMEOUT_MS = 60000;     // first window to the build-label title
const SETTLE_MS = 2000;            // watch for late uncaught errors after boot
const HARD_TIMEOUT_MS = 180000;    // the whole run, close included
const UI_TIMEOUT_MS = 10000;
const MAKO_ICON_SHA256 = 'baa99e545ce11bc5901ad882cda250739490b66004b5a32e876ba6a9ff11baa9';
const EXPECTED_BUNDLE = [
  ['Claude desktop', 'claude://claude.ai/new'],
  ['Codex app', 'codex://threads/new'],
  ['Mako PRs', 'https://github.com/ABlueAI/AgentCommandCenter/pulls'],
  ['Project board', 'https://github.com/users/ABlueAI/projects'],
  ['Obsidian vault', 'obsidian://open'],
  ['Hermes docs', 'https://hermes-agent.nousresearch.com/docs/'],
  ['Dodaios docs', 'https://github.com/Dodaios/Dodaios/tree/main/docs'],
];

// The folders app/renderer/speech-runtime-paths.js points the two speech engines at, relative to
// the entry document, and the file pair ONNX Runtime loads from each (its ORT_WASM_FILES; that file
// is an ES module, so it is repeated here, and app/e2e-smoke.test.js checks the two agree).
const SPEECH_RUNTIME_DIRS = ['../node_modules/@huggingface/transformers/dist/', '../node_modules/onnxruntime-web/dist/'];
const SPEECH_RUNTIME_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

function parseArgs(argv) {
  const out = { appDir: APP_DIR_DEFAULT, expectFail: false, artifactsDir: null, brainTab: false, appsPane: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--expect-fail') out.expectFail = true;
    else if (a === '--brain-tab') out.brainTab = true;
    else if (a === '--apps-pane') out.appsPane = true;
    else if (a === '--app' || a === '--artifacts') {
      const v = argv[i + 1];
      if (typeof v !== 'string' || v.startsWith('--')) throw new Error(`${a} needs a value`);
      if (a === '--app') out.appDir = path.resolve(v); else out.artifactsDir = path.resolve(v);
      i++;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

// The boot-complete title, as build-info.js formatBuildLabel writes it for the dev copy. app.js's
// fallback when build info fails ("Mako · build unknown") has no "(dev)", so it does not count, and
// neither would a "(dev)" variant of it.
const BOOTED_TITLE = /^Mako \(dev\)( \S+)? · (?!build unknown)\S/;
function titleShowsBoot(title) { return typeof title === 'string' && BOOTED_TITLE.test(title); }

function entryUrlFor(appDir) {
  return pathToFileURL(path.join(appDir, 'renderer', 'index.html')).toString();
}

// The verdict from what the run observed; pure, so app/e2e-smoke.test.js checks it directly.
function verdict(obs) {
  const failures = [];
  if (obs.launchError) failures.push(`launch: ${obs.launchError}`);
  else if (!obs.windowOpened) failures.push(`first window: ${obs.windowError || 'none opened'}`);
  else {
    if (obs.url !== obs.expectedUrl) failures.push(`entry document: saw ${obs.url}, expected ${obs.expectedUrl}`);
    if (obs.bridge !== true) failures.push('preload bridge: window.cc missing');
    if (!titleShowsBoot(obs.title)) failures.push(`boot: title "${obs.title}" is not the build label${obs.bootError ? ` (${obs.bootError})` : ''}`);
    if (obs.repoPicker !== true) failures.push('repo picker: #repoSelect not visible');
    if (obs.brainTabWanted) {
      if (obs.brainTabSelected !== true) failures.push(`brain tab: #makoTab-brain is not selected after a click${obs.brainTabError ? ` (${obs.brainTabError})` : ''}`);
      if (obs.brainPanel !== true) failures.push('brain tab: #makoPanel-brain is not visible');
      if (obs.backToControl !== true) failures.push('brain tab: the Control room tab was not selected again afterwards (the dev copy would reopen on Brain)');
      if (obs.s81Wanted && obs.convoDrawn !== true) failures.push(`brain tab (S81): the seeded event log's line from Blue was not drawn in the conversation (${obs.convoError || 'not found'})`);
      if (obs.s81Wanted && obs.sharkOldMessageIdle !== true) failures.push(`brain tab (#1171): the shark's state word is "${obs.sharkOldWord}", not Idle, after a message from an earlier run`);
      if (obs.s81Wanted && obs.sharkThinking !== true) failures.push(`brain tab (S81): the shark's state word is "${obs.sharkWord}", not Thinking, after a message from Blue`);
      if (obs.s81Wanted && obs.sharkSpeaking !== true) failures.push(`brain tab (S81): the shark did not say Speaking while Mako's voice played, then Thinking after it (${obs.sharkSpeakingError || 'not checked'})`);
      if (obs.s81Wanted && obs.ctrlFFind !== true) failures.push(`brain tab (S81): Ctrl F did not put the keyboard in the stage's find box (${obs.ctrlFError || 'focus elsewhere'})`);
      if (obs.s81Wanted && obs.rightBrief !== true) failures.push(`brain tab (S18): the seeded brief's first line is not in the right panel (${obs.rightBriefError || 'not found'})`);
      if (obs.s81Wanted && obs.rightBriefRest !== true) failures.push(`brain tab (S18): one click did not show the rest of the brief (${obs.rightBriefRestError || 'not found'})`);
      if (obs.s81Wanted && obs.rightMerges !== true) failures.push(`brain tab (S18): "Merged this week" was never read (${obs.rightMergesError || 'still "not read yet"'})`);
      if (obs.s81Wanted && obs.rightFits !== true) failures.push(`brain tab (S18): a line in the right panel is wider than the panel (${obs.rightFitsError || 'never checked'})`);
    }
    // `appsPaneJudged` is set once the run is over, so the gate before the checks isn't failed by
    // checks that haven't run yet.
    if (obs.appsPaneWanted && (obs.appsPaneJudged || Array.isArray(obs.appsPaneFailures))) {
      if (!Array.isArray(obs.appsPaneFailures)) failures.push('apps pane: the checks did not run');
      else failures.push(...obs.appsPaneFailures);
    }
    for (const e of obs.pageErrors || []) failures.push(`uncaught page error: ${e}`);
    if (obs.speechRuntime !== true) {
      failures.push(`speech runtime: ${typeof obs.speechRuntime === 'string' ? obs.speechRuntime : 'not checked'}`);
    }
  }
  // A step that threw says so itself, so a crash isn't reported only as the check it broke.
  for (const s of obs.stepErrors || []) failures.push(`${s.step} threw: ${s.error}`);
  // Issue #443: a rejection nothing awaited (Playwright's launch can raise one when the app exits at
  // once) is a failure of the run, reported, never a crash that skips the verdict.
  for (const e of obs.unhandled || []) failures.push(`unhandled rejection: ${e}`);
  if (obs.hardTimeout) failures.push(`hard timeout: the run passed ${HARD_TIMEOUT_MS} ms${obs.activeStep ? ` during ${obs.activeStep}` : ''}`);
  return { ok: failures.length === 0, failures };
}

function oneLine(e) {
  const s = (e && e.message) || String(e);
  return s.split(/\r?\n/)[0].slice(0, 300);
}

// Issue #443: rejections nothing awaited, recorded while the script runs (see main) so the verdict
// counts them. Without this, Node's default turns one into a crash before the verdict and before
// --expect-fail is read, and the negative control fails for the wrong reason.
const unhandledRejections = [];
function recordUnhandledRejection(e) {
  unhandledRejections.push(oneLine(e));
  // The full stack goes to the log at once, so a failure on a healthy app shows where it came from.
  process.stderr.write(`  ! unhandled rejection: ${(e && e.stack) || e}
`);
}

// Rejections recorded after the verdict (during the screenshot or the close, or ones Node reports only
// after run() returned) are added as failures, so none is lost. `seen` is how many the verdict had.
function withLateRejections(report, recorded, seen) {
  const late = recorded.slice(seen);
  if (late.length === 0) return report;
  return Object.assign({}, report, {
    ok: false,
    failures: report.failures.concat(late.map((e) => `unhandled rejection after the verdict: ${e}`)),
  });
}

// The process exit code: under --expect-fail a failing run is the expected result (0) and a pass is
// the failure (1); otherwise a pass is 0 and a failure 1.
function exitCodeFor(report, expectFail) {
  if (expectFail) return report.ok ? 1 : 0;
  return report.ok ? 0 : 1;
}

async function runPcChecks({ electronApp, page, appDir, step }) {
  const entryUrl = entryUrlFor(appDir);
  await step('Step 97 — window security preferences', async () => {
    const prefs = await electronApp.evaluate(({ BrowserWindow }, url) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL() === url);
      if (!win) throw new Error('main window missing');
      const { sandbox, webviewTag } = win.webContents.getLastWebPreferences();
      return { sandbox, webviewTag };
    }, entryUrl);
    if (prefs.sandbox !== true || prefs.webviewTag !== false) {
      throw new Error(`expected sandbox=true and webviewTag=false, saw sandbox=${prefs.sandbox} and webviewTag=${prefs.webviewTag}`);
    }
  });

  await step('Step 29 — Quick Links bundle', async () => {
    const timeout = UI_TIMEOUT_MS;
    await page.locator('#quickLinksManage').click({ timeout });
    await page.locator('#quickLinksAddBundle').click({ timeout });
    await page.locator('#quickLinksSave').click({ timeout });
    await page.locator('#quickLinksEditor').waitFor({ state: 'hidden', timeout });
    const list = page.locator('#quickLinksList');
    const count = await list.getByRole('button').count();
    if (count !== EXPECTED_BUNDLE.length) throw new Error(`expected seven saved links, found ${count}`);

    for (const [label] of EXPECTED_BUNDLE) {
      const link = list.getByRole('button', { name: label, exact: true });
      if (!await link.isVisible()) throw new Error(`saved link missing: ${label}`);
      await link.click({ timeout });
    }
    const opened = await electronApp.evaluate(async ({ app }, { count, timeout }) => {
      const { openedUrls } = app[Symbol.for('mako.first-window-smoke')];
      const deadline = Date.now() + timeout;
      while (openedUrls.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return openedUrls;
    }, { count, timeout });
    if (opened.length !== count) throw new Error(`expected ${count} stubbed opens, saw ${opened.length}`);
    for (const [index, [label, url]] of EXPECTED_BUNDLE.entries()) {
      if (opened[index] !== url) throw new Error(`wrong dispatch target for ${label}`);
    }
  });

  await step('Step 45 — window icon', async () => {
    const icon = await electronApp.evaluate(({ app, BrowserWindow }, url) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL() === url);
      if (!win) throw new Error('main window missing');
      return app[Symbol.for('mako.first-window-smoke')].icons.get(win.id);
    }, entryUrl);
    const expectedIcon = path.join(appDir, 'assets', 'mako.ico');
    if (icon !== expectedIcon) throw new Error('main window must use app/assets/mako.ico');
    const actualHash = createHash('sha256').update(fs.readFileSync(expectedIcon)).digest('hex');
    if (actualHash !== MAKO_ICON_SHA256) throw new Error('app/assets/mako.ico SHA-256 differs from the approved icon');
  });

  // S95: the build mode switch is drawn in the control room's top bar (#makoStatusSlot, next to
  // Pause all). The smoke profile selects no repository, so the switch must show that it can't read
  // a mode and stay disabled: never a mode it didn't read, and never full tilt.
  await step('Step S95 — build mode switch in the top bar', async () => {
    const timeout = UI_TIMEOUT_MS;
    const chip = page.locator('#makoStatusSlot #makoBuildMode');
    await chip.waitFor({ state: 'visible', timeout });
    const text = String(await chip.textContent({ timeout }) || '').trim();
    if (text !== 'Build mode: not readable') throw new Error(`with no repository selected the switch must read "Build mode: not readable", saw "${text.slice(0, 80)}"`);
    if (!await chip.isDisabled({ timeout })) throw new Error('with no repository selected the switch must be disabled');
    const dialogs = await page.locator('#makoBuildModeDialog').count();
    if (dialogs !== 1) throw new Error(`expected one build mode dialog, found ${dialogs}`);
  });
}

async function run(opts) {
  const started = Date.now();
  const expectedUrl = entryUrlFor(opts.appDir);
  const obs = { expectedUrl, pageErrors: [], stepErrors: [], brainTabWanted: opts.brainTab === true, appsPaneWanted: opts.appsPane === true };
  let appsPrepared = null;
  const stepError = (step, e) => obs.stepErrors.push({ step, error: oneLine(e) });
  const step = async (name, check) => {
    if (obs.hardTimeout) return;
    obs.activeStep = name;
    try { await check(); } catch (e) { stepError(name, e); }
    finally { obs.activeStep = null; }
  };
  let electronApp = null;
  let page = null;
  let hardTimer = null;
  let profile = null;
  let launchPending = false;

  const hard = new Promise((resolve) => {
    hardTimer = setTimeout(() => { obs.hardTimeout = true; resolve(); }, HARD_TIMEOUT_MS);
  });

  const body = (async () => {
    // Required here, not at the top, so a missing or broken Playwright fails as a visible step.
    let electron;
    try { ({ _electron: electron } = require('playwright-core')); }
    catch (e) { obs.launchError = `playwright-core did not load: ${oneLine(e)}`; return; }
    if (!electron || typeof electron.launch !== 'function') {
      obs.launchError = 'playwright-core has no _electron.launch (its experimental Electron API changed)';
      return;
    }
    let executablePath;
    try { executablePath = require(path.join(APP_DIR_DEFAULT, 'node_modules', 'electron')); }
    catch (e) { obs.launchError = `the pinned Electron did not load: ${oneLine(e)}`; return; }

    // The negative fixtures keep their original checks. Only the actual dev copy uses seeded links.
    const checkPcSteps = opts.appDir === APP_DIR_DEFAULT;
    let userData;
    try {
      profile = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'mako-first-window-'));
      userData = path.join(profile, 'command-center-dev');
      fs.mkdirSync(userData);
      if (checkPcSteps) {
        const projectsRoot = path.join(profile, 'projects');
        fs.mkdirSync(projectsRoot);
        // S96: the apps pane run selects a seeded project, which its screen is for.
        if (obs.appsPaneWanted) appsPrepared = appsPaneSmoke.prepareAppsPaneProfile(profile);
        const settings = { projectsRoot, selectedRepo: appsPrepared ? appsPrepared.repo : '' };
        if (obs.brainTabWanted) {
          // S18: a temporary vault with today's morning brief (Mako/Briefs/<date>.md, as S84 writes it).
          const vaultDir = path.join(profile, 'vault');
          const today = localDay(new Date());
          fs.mkdirSync(path.join(vaultDir, 'Mako', 'Briefs'), { recursive: true });
          fs.writeFileSync(path.join(vaultDir, 'Mako', 'Briefs', `${today}.md`), seededBrief(today));
          settings.vaultDir = vaultDir;
        }
        fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
        fs.writeFileSync(path.join(userData, CONFIG_FILENAME), JSON.stringify({ schemaVersion: 1, entries: [] }));
        if (obs.brainTabWanted) {
          // S81: the Composer's event log (S76), read back at start-up and drawn by the brain tab.
          fs.mkdirSync(path.join(userData, 'composer'));
          fs.writeFileSync(path.join(userData, 'composer', 'event-log.jsonl'), SEEDED_LOG.map((r) => JSON.stringify(r)).join('\n') + '\n');
        }
      }
    } catch (e) { stepError('preparing the temporary profile', e); return; }
    const env = { ...process.env, MAKO_FIRST_WINDOW_SMOKE_PROFILE: profile,
      HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, XDG_CONFIG_HOME: profile };
    // Strip Node-mode and user-supplied preloads from the child only.
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    try {
      launchPending = true;
      electronApp = await electron.launch({
        executablePath,
        args: ['-r', path.join(__dirname, 'first-window-fixture.js'), opts.appDir, '--dev-instance'],
        cwd: opts.appDir,
        env,
        timeout: LAUNCH_TIMEOUT_MS,
      });
    } catch (e) { obs.launchError = oneLine(e); return; }
    finally { launchPending = false; }

    try {
      page = await electronApp.firstWindow({ timeout: LAUNCH_TIMEOUT_MS });
      obs.windowOpened = true;
    } catch (e) { obs.windowError = oneLine(e); return; }
    page.on('pageerror', (err) => obs.pageErrors.push(oneLine(err)));

    try { await page.waitForLoadState('load', { timeout: BOOT_TIMEOUT_MS }); }
    catch (e) { stepError('waiting for the page load', e); }
    obs.url = page.url();
    try {
      await page.waitForFunction(
        (src) => new RegExp(src).test(document.title), BOOTED_TITLE.source, { timeout: BOOT_TIMEOUT_MS });
    } catch (e) { obs.bootError = obs.bootError || oneLine(e); }
    try { obs.title = await page.title(); } catch (e) { stepError('reading the title', e); }
    try { obs.bridge = await page.evaluate(() => typeof window.cc === 'object' && window.cc !== null); }
    catch (e) { stepError('checking window.cc', e); }
    try { obs.repoPicker = await page.locator('#repoSelect').isVisible(); }
    catch (e) { stepError('checking #repoSelect', e); }
    if (obs.brainTabWanted) {
      try { await page.locator('#makoTab-brain').click({ timeout: BOOT_TIMEOUT_MS }); }
      catch (e) { stepError('clicking the Brain tab', e); }
      try {
        await page.waitForFunction(() => {
          const tab = document.getElementById('makoTab-brain');
          return !!tab && tab.getAttribute('aria-selected') === 'true';
        }, null, { timeout: 10000 });
        obs.brainTabSelected = true;
      } catch (e) { obs.brainTabSelected = false; obs.brainTabError = oneLine(e); }
      try { obs.brainPanel = await page.locator('#makoPanel-brain').isVisible(); }
      catch (e) { stepError('checking #makoPanel-brain', e); }
      if (checkPcSteps) {
        obs.s81Wanted = true;
        // S81: the seeded log is drawn (the brain tab reads it every 5 s while it shows).
        try {
          await page.waitForFunction((text) => [...document.querySelectorAll('#makoConvoLog [data-entry="message"][data-from="blue"] .mk-msg-text')]
            .some((n) => n.textContent === text), SEEDED_BLUE_TEXT, { timeout: 15000 });
          obs.convoDrawn = true;
        } catch (e) { obs.convoDrawn = false; obs.convoError = oneLine(e); }
        // #1171: that line is from an earlier run (the read that drew it also set the state), so the
        // shark is not Thinking about it; a message from Blue in this run makes it Thinking.
        try {
          obs.sharkOldWord = await page.evaluate(() => { const n = document.getElementById('makoSharkState'); return n ? n.textContent : null; });
          obs.sharkOldMessageIdle = obs.convoDrawn === true && obs.sharkOldWord === 'Idle';
        } catch (e) { obs.sharkOldMessageIdle = false; obs.sharkOldWord = oneLine(e); }
        try { addBlueMessageNow(path.join(userData, 'composer', 'event-log.jsonl')); }
        catch (e) { stepError('adding a message from Blue to the event log', e); }
        try {
          await page.waitForFunction(() => { const n = document.getElementById('makoSharkState'); return !!n && n.textContent === 'Thinking'; }, null, { timeout: 15000 });
          obs.sharkThinking = true;
        } catch (e) {
          obs.sharkThinking = false;
          try { obs.sharkWord = await page.evaluate(() => { const n = document.getElementById('makoSharkState'); return n ? n.textContent : null; }); } catch { /* reported as not Thinking */ }
        }
        // S81: Speaking on Mako's voice status (the status tts.js's listener passes on; real speech
        // needs the voice model's first-run download, so the status is fed here), then back to
        // Thinking once the voice ends.
        try {
          const fed = await page.evaluate(() => { if (typeof sharkVoiceStatus !== 'function') return false; sharkVoiceStatus('speaking'); return true; });
          if (!fed) throw new Error('sharkVoiceStatus is not on the page');
          await page.waitForFunction(() => { const n = document.getElementById('makoSharkState'); return !!n && n.textContent === 'Speaking'; }, null, { timeout: 5000 });
          await page.evaluate(() => sharkVoiceStatus('idle'));
          await page.waitForFunction(() => { const n = document.getElementById('makoSharkState'); return !!n && n.textContent === 'Thinking'; }, null, { timeout: 5000 });
          obs.sharkSpeaking = true;
        } catch (e) { obs.sharkSpeaking = false; obs.sharkSpeakingError = oneLine(e); }
        try {
          await page.locator('#makoPanel-brain').click({ position: { x: 5, y: 5 } });
          await page.keyboard.press('Control+F');
          await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'makoStageFind', null, { timeout: 5000 });
          obs.ctrlFFind = true;
        } catch (e) { obs.ctrlFFind = false; obs.ctrlFError = oneLine(e); }
        // S18: the brief's own first line and this week's merges in the right panel (brain-right.js).
        // The first answer can wait for git (30 s limit) and GitHub (20 s limit), hence 60 s.
        try {
          await page.waitForFunction((text) => { const n = document.getElementById('makoRightBrief'); return !!n && n.textContent.includes(text); }, SEEDED_BRIEF_FIRST, { timeout: 60000 });
          obs.rightBrief = true;
        } catch (e) {
          obs.rightBrief = false;
          try { obs.rightBriefError = await page.evaluate(() => { const n = document.getElementById('makoRightBrief'); return n ? n.textContent.slice(0, 200) : 'no #makoRightBrief'; }); } catch { obs.rightBriefError = oneLine(e); }
        }
        try {
          await page.locator('#makoBriefMore').click({ timeout: 5000 });
          await page.waitForFunction(() => { const n = document.getElementById('makoBriefRest'); return !!n && n.textContent.includes('S19: pane status after a restart'); }, null, { timeout: 5000 });
          obs.rightBriefRest = true;
        } catch (e) { obs.rightBriefRest = false; obs.rightBriefRestError = oneLine(e); }
        try {
          // Any answer counts (a list, "nothing merged", or a source named as not read): the runner's
          // checkout may have no origin/main, and GitHub may be out of reach.
          await page.waitForFunction(() => { const n = document.getElementById('makoRightMerges'); return !!n && n.textContent.length > 0 && !n.textContent.includes('not read yet'); }, null, { timeout: 30000 });
          // A source that can't be read is fine here; the store itself failing in a fresh profile is not.
          const text = await page.evaluate(() => document.getElementById('makoRightMerges').textContent);
          if (/could not be listed/.test(text)) throw new Error(text.slice(0, 200));
          obs.rightMerges = true;
        } catch (e) { obs.rightMerges = false; obs.rightMergesError = oneLine(e); }
        // S18 (Mako main's look on aeea7b4): at 1280, 1600 and 1920 wide, no line in the right panel
        // is wider than the panel or cut off inside it (the state lines once were, in a grid).
        try {
          const bad = [];
          for (const width of RIGHT_PANEL_WIDTHS) {
            await page.setViewportSize({ width, height: 900 });
            const found = await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
              const panel = document.getElementById('makoBrainRight');
              if (!panel) { resolve({ width: window.innerWidth, error: 'no #makoBrainRight' }); return; }
              const edge = panel.getBoundingClientRect();
              const over = [];
              if (panel.scrollWidth > panel.clientWidth + 1) over.push(`the panel scrolls sideways (${panel.scrollWidth} > ${panel.clientWidth})`);
              for (const n of panel.querySelectorAll('*')) {
                const r = n.getBoundingClientRect();
                if (!r.width || !n.textContent.trim()) continue;
                const cut = n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible';
                if (r.right > edge.right + 1 || r.left < edge.left - 1 || cut) over.push(`${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''} "${n.textContent.trim().slice(0, 60)}" (${Math.round(r.left)} to ${Math.round(r.right)}, panel ${Math.round(edge.left)} to ${Math.round(edge.right)})`);
              }
              resolve({ width: window.innerWidth, over: over.slice(0, 3), lines: panel.querySelectorAll('#makoRightNowDaily li').length });
            }))));
            if (found.error) bad.push(`${width}: ${found.error}`);
            else if (found.width !== width) bad.push(`${width}: the page is ${found.width} wide, not ${width}`);
            else if (!found.lines) bad.push(`${width}: no brief and summary state line to measure`);
            else if (found.over.length) bad.push(`${width}: ${found.over.join('; ')}`);
          }
          obs.rightFits = bad.length === 0;
          if (bad.length) obs.rightFitsError = bad.join(' | ').slice(0, 600);
        } catch (e) { obs.rightFits = false; obs.rightFitsError = oneLine(e); }
        // The picture of the brain tab, its right panel open, for the PR (CI keeps e2e-artifacts once
        // its upload step is on main).
        if (opts.artifactsDir) {
          try {
            fs.mkdirSync(opts.artifactsDir, { recursive: true });
            await page.screenshot({ path: path.join(opts.artifactsDir, 'brain-right.png'), timeout: 10000 });
          } catch (e) { stepError('taking the brain tab\'s picture', e); }
        }
      }
      // Back to the control room: the dev copy remembers the tab, and the next run's #repoSelect
      // check needs the control room's top bar.
      try {
        await page.locator('#makoTab-control').click({ timeout: 10000 });
        await page.waitForFunction(() => {
          const tab = document.getElementById('makoTab-control');
          return !!tab && tab.getAttribute('aria-selected') === 'true';
        }, null, { timeout: 10000 });
        obs.backToControl = true;
      } catch (e) { obs.backToControl = false; stepError('clicking back to the Control room tab', e); }
    }
    try {
      obs.speechRuntime = await page.evaluate(async ([dirs, [mjs, wasm]]) => {
        const problems = [];
        for (const dir of dirs) {
          const base = new URL(dir, location.href);
          try {
            const mod = await import(new URL(mjs, base).href);
            if (typeof mod.default !== 'function') problems.push(`${dir}${mjs} has no default export`);
          } catch (e) { problems.push(`${dir}${mjs} did not import: ${(e && e.message) || e}`); }
          try {
            const res = await fetch(new URL(wasm, base));
            const head = new Uint8Array(await res.arrayBuffer(), 0, 4);
            if (!res.ok || head.join(',') !== '0,97,115,109') problems.push(`${dir}${wasm} is not WebAssembly (status ${res.status})`);
          } catch (e) { problems.push(`${dir}${wasm} did not load: ${(e && e.message) || e}`); }
        }
        return problems.length === 0 ? true : problems.join('; ').slice(0, 600);
      }, [SPEECH_RUNTIME_DIRS, SPEECH_RUNTIME_FILES]);
    } catch (e) { stepError('loading the local speech runtime', e); }
    if (checkPcSteps && verdict(obs).ok) {
      await step('checking the temporary profile', async () => {
        const observed = await electronApp.evaluate(({ app }) => ({
          marker: Boolean(app[Symbol.for('mako.first-window-smoke')]),
          home: app.getPath('home'), appData: app.getPath('appData'), userData: app.getPath('userData'),
        }));
        if (!isIsolated(observed, { profile, userData })) throw new Error('the dev copy is outside the smoke fixture');
      });
      if (verdict(obs).ok && !obs.appsPaneWanted) await runPcChecks({ electronApp, page, appDir: opts.appDir, step });
      if (obs.appsPaneWanted && appsPrepared) {
        await step('the apps pane checks', async () => {
          obs.appsPaneFailures = await appsPaneSmoke.runAppsPaneChecks({ electronApp, page, userData, prepared: appsPrepared, artifactsDir: opts.artifactsDir });
        });
      }
    }
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    if (checkPcSteps && !obs.hardTimeout) {
      await step('checking for renderer network requests', async () => {
        const count = await electronApp.evaluate(({ app }) => app[Symbol.for('mako.first-window-smoke')].blockedRequests);
        if (count !== 0) throw new Error(`blocked ${count} network request(s)`);
      });
    }
  })();

  await Promise.race([body, hard]);
  clearTimeout(hardTimer);
  obs.appsPaneJudged = true;
  obs.unhandled = unhandledRejections.slice();
  if (obs.hardTimeout && !electronApp) {
    process.stderr.write('  ! the hard timeout fired before Electron finished launching; a dev copy may still be running\n');
  }
  const result = verdict(obs);

  if (opts.artifactsDir) {
    try {
      fs.mkdirSync(opts.artifactsDir, { recursive: true });
      if (page) {
        const shot = opts.brainTab ? 'brain-tab.png' : opts.appsPane ? 'apps-pane-closed.png' : 'first-window.png';
        try { await page.screenshot({ path: path.join(opts.artifactsDir, shot), timeout: 10000 }); }
        catch (e) { result.screenshotError = oneLine(e); }
      }
    } catch (e) { result.artifactsError = oneLine(e); }
  }

  if (electronApp) {
    const proc = electronApp.process();
    let closeTimer;
    const closeError = await Promise.race([
      electronApp.close().then(() => null, oneLine),
      new Promise((resolve) => { closeTimer = setTimeout(() => resolve('closing Electron timed out'), 15000); }),
    ]);
    clearTimeout(closeTimer);
    if (closeError !== null) {
      result.ok = false;
      result.failures.push(`closing Electron: ${closeError}`);
      if (proc && proc.exitCode === null) {
        try { proc.kill(); } catch (e) { result.killError = oneLine(e); }
      }
    }
  }
  if (profile && !launchPending) {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (e) {
      result.ok = false;
      result.failures.push(`cleaning up the temporary profile: ${oneLine(e)}`);
    }
  }

  const report = {
    app: opts.appDir, expectFail: opts.expectFail, ok: result.ok, failures: result.failures,
    title: obs.title || null, url: obs.url || null, durationMs: Date.now() - started,
    screenshotError: result.screenshotError || null, artifactsError: result.artifactsError || null,
    killError: result.killError || null, unhandledSeen: obs.unhandled.length,
  };
  return report;
}

// The report file is written once, from main(), after withLateRejections, so it always holds the
// final verdict, late rejections included (issue #624). It records the app's verdict, not the exit
// code: under --expect-fail a passing app is "ok": true and exits 1. A failed write is kept as
// artifactsError and printed.
// When writeReport writes no report (the artifacts folder already failed, or the write did), a report
// left by an earlier run in the same folder is removed, so that run's old verdict isn't left standing
// (issue #637). A run killed or crashed before writeReport still leaves it (a follow-up). A missing file is fine, and so is a "folder" that is a file (ENOTDIR: nothing
// can be under it); any other failed removal joins artifactsError. Only that one file, never recursive.
function writeReport(opts, report) {
  if (!opts.artifactsDir) return report;
  const file = path.join(opts.artifactsDir, opts.brainTab ? 'brain-tab-report.json' : opts.appsPane ? 'apps-pane-report.json' : 'smoke-report.json');
  let error = report.artifactsError || null;
  if (!error) {
    try { fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n'); return report; }
    catch (e) { error = oneLine(e); }
  }
  try { fs.rmSync(file, { force: true }); }
  catch (e) { if (e.code !== 'ENOTDIR') error = `${error}; could not remove ${file}, so whatever is there is NOT this run's report: ${oneLine(e)}`; }
  return error === report.artifactsError ? report : Object.assign({}, report, { artifactsError: error });
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`first-window smoke: ${e.message}\n`); process.exit(2); }
  // One turn of the event loop lets Node report any rejection left from the run before it is judged.
  const ran = await run(opts);
  await new Promise((r) => setImmediate(r));
  const report = writeReport(opts, withLateRejections(ran, unhandledRejections, ran.unhandledSeen));
  const name = path.basename(opts.appDir) + (opts.brainTab ? ', brain tab' : '') + (opts.appsPane ? ', apps pane' : '');
  if (report.ok) process.stdout.write(`first-window smoke (${name}): PASS in ${report.durationMs} ms, title "${report.title}"\n`);
  else {
    process.stdout.write(`first-window smoke (${name}): FAIL in ${report.durationMs} ms\n`);
    for (const f of report.failures) process.stdout.write(`  - ${f}\n`);
  }
  for (const k of ['screenshotError', 'artifactsError', 'killError']) {
    if (report[k]) process.stderr.write(`  ! ${k}: ${report[k]}\n`);
  }
  if (opts.expectFail) {
    process.stdout.write(report.ok
      ? '  x negative control: this broken app PASSED, so the smoke check cannot catch a broken start\n'
      : '  ✓ negative control: the broken app failed, as it must\n');
  }
  process.exit(exitCodeFor(report, opts.expectFail));
}

if (require.main === module) {
  process.on('unhandledRejection', recordUnhandledRejection);
  main().catch((e) => { process.stderr.write(`first-window smoke crashed: ${(e && e.stack) || e}\n`); process.exit(1); });
}

module.exports = {
  parseArgs, verdict, titleShowsBoot, entryUrlFor, BOOTED_TITLE, HARD_TIMEOUT_MS, recordUnhandledRejection, unhandledRejections, withLateRejections, writeReport, exitCodeFor, runPcChecks,
  SPEECH_RUNTIME_DIRS, SPEECH_RUNTIME_FILES,
};
