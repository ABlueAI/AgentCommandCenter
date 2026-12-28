// S66 shared navigation: APPLICATION harness. Real Electron, real preload, real renderer.
//
// Loads `app/renderer/index.html` through the REAL `preload.js` and drives the REAL `app.js` and
// `shell-nav.js`, the way `dockview-app-harness.js` does: only main is replaced, with stubs for the
// IPC channels the renderer calls, and `save-settings` and `pty-start` are counted at the process
// boundary. Each scenario is a fresh document (the window is parked on about:blank between them).
//
// Output is one JSON document on stdout; `shell-nav-app-integration.test.js` reads it.

const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const INDEX_FILE = path.join(__dirname, 'renderer', 'index.html');
const PRELOAD_FILE = path.join(__dirname, 'preload.js');
const STEP_TIMEOUT_MS = 30000;

const ipc = { saves: [], ptyStart: 0, reserves: 0, ptyIds: [], writes: [], kills: [], dismissed: [], terminals: [] };
const control = { settings: {}, gate: null, release: () => {}, repos: [], saveFail: false, saveFailQuiet: false, worktrees: [], ptyOk: false, resumeRows: null, savePreference: null, usage: null, buildMode: null };
const remote = [];
const consoleErrors = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function progress(line) { process.stderr.write(`[shell-harness] ${line}\n`); }
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }
// Blue's own click: a real mouse event through Electron's input pipeline (isTrusted in the page),
// unlike el.click() from executeJavaScript, which Interrupt must refuse (#827 item 6). The same
// helper as brain-app-harness.js realClick.
async function realClick(selector) {
  const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  if (!at) throw new Error(`realClick: nothing matches ${selector}`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

// Page-side helpers, installed before boot continues past `await cc.getSettings()`.
const PRELUDE = `(() => {
  window.__t = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async waitFor(fn, ms) { const end = Date.now() + (ms || 10000); while (Date.now() < end) { try { if (fn()) return true; } catch {} await new Promise((r) => setTimeout(r, 25)); } return false; },
    shown(sel) { const n = document.querySelector(sel); if (!n) return null; const r = n.getBoundingClientRect(); return getComputedStyle(n).display !== 'none' && r.width > 0 && r.height > 0; },
    key(key, opts) { const t = document.activeElement || document.body; const e = new KeyboardEvent('keydown', Object.assign({ key, bubbles: true, cancelable: true }, opts || {})); t.dispatchEvent(e); return e.defaultPrevented; },
    root() { const r = document.documentElement; return { layout: r.getAttribute('data-mako-layout'), tab: r.getAttribute('data-mako-tab'), view: r.getAttribute('data-mako-view'), surface: r.style.getPropertyValue('--mk-surface').trim() }; },
    selectedTab() { const b = document.querySelector('[role=tab][aria-selected=true]'); return b ? b.getAttribute('data-mako-tab') : null; },
    log() { const n = document.getElementById('logView'); return n ? n.textContent : ''; },
  };
})();`;

async function open(name, settings, beforeBoot, repos, worktrees) {
  progress(`${name}: loading`);
  control.settings = settings;
  control.repos = repos || [];
  control.worktrees = worktrees ?? (control.repos.length ? [
    { path: control.repos[0], branch: 'main' },
    { path: 'D:\\Workspace\\AgentCommandCenter-search-bar', branch: 'agent/search-bar' },
  ] : []);
  control.gate = new Promise((r) => { control.release = r; });
  ipc.saves = []; ipc.ptyStart = 0; ipc.reserves = 0; ipc.ptyIds = []; ipc.writes = []; ipc.kills = []; ipc.dismissed = []; ipc.terminals = []; ipc.composerPause = [];
  await withTimeout(win.loadFile(INDEX_FILE), STEP_TIMEOUT_MS, `${name}: loadFile`);
  await run(PRELUDE);
  if (beforeBoot) await run(beforeBoot);
  control.release();
}
async function park() {
  try { await withTimeout(win.loadURL('about:blank'), 10000, 'park'); } catch { /* the scenario's own result stands */ }
}

async function scenarioFirstRun() {
  // #728: "uiShowAquarium": false (turned back off by hand) acts like no key, with no Logs line.
  await open('firstRun', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiShowAquarium: false });
  const booted = await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = { booted: true };
    out.initial = t.root();
    out.initialSelected = t.selectedTab();
    out.headerShown = t.shown('#makoShell');
    out.controlShown = t.shown('#makoPanel-control');
    out.topbarShown = t.shown('.topbar');
    out.brainShown = t.shown('#makoPanel-brain');
    out.tabCount = document.querySelectorAll('#makoShell [role=tab]').length;
    out.tablistLabel = document.querySelector('[role=tablist]').getAttribute('aria-label');
    out.tabIndexes = Array.from(document.querySelectorAll('[role=tab]')).map((b) => b.getAttribute('tabindex'));
    await t.waitFor(() => document.getElementById('makoScopeStripe').textContent.startsWith('No repo selected'));
    out.stripeNoRepo = document.getElementById('makoScopeStripe').textContent;

    // Click the brain tab.
    document.getElementById('makoTab-brain').click();
    out.afterClick = t.root();
    out.afterClickSelected = t.selectedTab();
    out.afterClickBrainShown = t.shown('#makoPanel-brain');
    out.afterClickControlShown = t.shown('#makoPanel-control');
    out.afterClickTopbarShown = t.shown('.topbar');

    // Keyboard: Right, End, Home from the focused tab.
    document.getElementById('makoTab-brain').focus();
    // Ctrl Space presses the Dictate control (here it refuses visibly: no pane, or no engine).
    out.micWired = await t.waitFor(() => typeof document.getElementById('sttMic').onclick === 'function');
    const logBefore = t.log().length;
    out.pttPrevented = t.key(' ', { ctrlKey: true, code: 'Space' });
    out.pttNotice = t.shown('#makoNotice') ? document.getElementById('makoNotice').textContent : null;
    document.activeElement.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    out.pttNoticeAfterRelease = t.shown('#makoNotice') ? document.getElementById('makoNotice').textContent : null;
    // Logs is written in an animation frame (S56 #236), so wait for the line rather than reading at once.
    out.pttLogged = await t.waitFor(() => ['[stt] dictation engine unavailable', '[stt] click into an agent pane first'].some((x) => t.log().slice(logBefore).includes(x)), 3000);
    document.getElementById('makoTab-brain').focus();
    out.rightPrevented = t.key('ArrowRight');
    out.afterRight = t.selectedTab();
    out.focusAfterRight = document.activeElement && document.activeElement.id;
    t.key('End');
    out.afterEnd = t.selectedTab();
    out.afterEndRoot = t.root();
    // #728: by default the aquarium tab is hidden: no tab, no frame and no tank in the page.
    out.aquariumGone = !document.getElementById('makoTab-aquarium') && !document.getElementById('makoPanel-aquarium') && !document.getElementById('makoAquarium');
    t.key('Home');
    out.afterHome = t.selectedTab();
    t.key('ArrowLeft');
    out.afterLeftWrap = t.selectedTab();
    // The two shipped fonts load from the app itself, and the tab layout uses Inter.
    try {
      const loaded = await Promise.all([document.fonts.load('14px "Mako Inter"'), document.fonts.load('14px "Mako Cascadia Code"')]);
      out.fontsLoaded = loaded.map((l) => l.length);
    } catch (e) { out.fontsLoaded = 'error'; }
    out.bodyFont = getComputedStyle(document.body).fontFamily;
    // The shared In-focus card renders with the tab's tokens: a permission card is always red.
    const card = window.ccInFocusCard.buildInFocusCard(document, { state: 'permission', title: 'Allow git push?' }, {});
    document.getElementById('makoPanel-control').appendChild(card);
    const toRgb = (hex) => 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';
    out.permissionBorder = getComputedStyle(card).borderTopColor === toRgb('#f2606b');
    out.permissionAllowDisabled = card.querySelector('[data-action=allowOnce]').disabled;
    card.remove();
    // #728: the hidden aquarium never starts, so it writes nothing to Logs.
    out.aquariumLog = t.log().split('\\n').filter((l) => l.startsWith('[aquarium]'));
    out.falseFlagLogged = t.log().includes('stored uiShowAquarium');
    // #728: Ctrl K offers only the two shown tabs.
    t.key('k', { ctrlKey: true });
    out.paletteTabCommands = Array.from(document.querySelectorAll('#makoPaletteList .mk-palette-label')).map((n) => n.textContent).filter((l) => l.startsWith('Go to '));
    t.key('Escape');
    await t.sleep(50);
    return out;
  })()`);
  // Focus rings: synthetic key events don't set :focus-visible, so a REAL key goes in from main.
  await run(`(() => { document.getElementById('makoTab-control').click(); document.getElementById('makoTab-control').focus(); return true; })()`);
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
  r.focusRing = await run(`(async () => {
    await window.__t.waitFor(() => document.activeElement && document.activeElement.id === 'makoTab-brain', 3000);
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    return { id: el.id, style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor };
  })()`);
  r.booted = booted;
  r.saves = ipc.saves.slice();
  r.ptyStart = ipc.ptyStart;
  await park();
  return r;
}

async function scenarioPalette() {
  // #728: this scenario shows the aquarium tab by hand ("uiShowAquarium": true), so the three-tab
  // keyboard, palette and sidebar paths stay covered for when 1.2 brings it back.
  await open('palette', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'tabs', uiTab: 'brain', uiShowAquarium: true }, null, ['D:\\Workspace\\AgentCommandCenter', 'D:\\Workspace\\<img src=x onerror=window.__pwned=1>']);
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = {};
    out.rememberedTab = t.selectedTab();
    const before = document.getElementById('makoTab-brain');
    before.focus();
    out.ctrlKPrevented = t.key('k', { ctrlKey: true });
    out.paletteShown = t.shown('#makoPalette');
    out.focusInInput = document.activeElement && document.activeElement.id;
    const input = document.getElementById('makoPaletteInput');
    out.inputRole = input.getAttribute('role');
    out.dialogModal = document.getElementById('makoPalette').getAttribute('aria-modal');
    out.allOptions = Array.from(document.querySelectorAll('#makoPaletteList [role=option]')).map((o) => o.textContent);
    out.activeDescendant = input.getAttribute('aria-activedescendant');
    // Esc closes and gives focus back.
    out.escPrevented = t.key('Escape');
    out.paletteShownAfterEsc = t.shown('#makoPalette');
    out.focusAfterEsc = document.activeElement && document.activeElement.id;
    // Ctrl Shift K is not ours.
    out.ctrlShiftKPrevented = t.key('K', { ctrlKey: true, shiftKey: true });
    out.paletteAfterCtrlShiftK = t.shown('#makoPalette');
    // Open, filter, move, run.
    t.key('k', { ctrlKey: true });
    input.value = 'aqua';
    input.dispatchEvent(new Event('input'));
    out.filtered = Array.from(document.querySelectorAll('#makoPaletteList [role=option]')).map((o) => o.querySelector('.mk-palette-label').textContent);
    t.key('Enter');
    out.afterEnterTab = t.selectedTab();
    out.afterEnterPalette = t.shown('#makoPalette');
    // No match shows a visible line, not an empty box.
    t.key('k', { ctrlKey: true });
    input.value = 'zzzz-nothing';
    input.dispatchEvent(new Event('input'));
    out.noMatchShown = t.shown('.mk-palette-empty');
    // Arrow keys move the active option.
    input.value = 'go to';
    input.dispatchEvent(new Event('input'));
    t.key('ArrowDown');
    out.activeAfterDown = input.getAttribute('aria-activedescendant');
    t.key('ArrowUp'); t.key('ArrowUp');
    out.activeAfterUpWrap = input.getAttribute('aria-activedescendant');
    out.tabTrapped = t.key('Tab');
    t.key('Escape');
    // A palette command reaches today's views: "Open Logs" lands on the control room's Logs tab.
    // boot() wires the old tab buttons after the shell starts, so wait for that first.
    out.tabsWired = await t.waitFor(() => typeof document.querySelector('.tab[data-tab=logs]').onclick === 'function');
    t.key('k', { ctrlKey: true });
    input.value = 'open logs';
    input.dispatchEvent(new Event('input'));
    t.key('Enter');
    out.afterLogsTab = t.selectedTab();
    out.logsPaneActive = document.querySelector('.tabpane[data-pane=logs]').classList.contains('active');
    // The scope stripe names the repo in use, and a palette repo command switches it.
    await t.waitFor(() => document.getElementById('makoScopeStripe').textContent.startsWith('AgentCommandCenter · '));
    out.stripeRepo = document.getElementById('makoScopeStripe').textContent;
    t.key('k', { ctrlKey: true });
    input.value = 'repo: <img';
    input.dispatchEvent(new Event('input'));
    out.repoOption = Array.from(document.querySelectorAll('#makoPaletteList .mk-palette-label')).map((n) => n.textContent);
    out.repoOptionNoMarkup = document.querySelectorAll('#makoPaletteList img').length === 0;
    t.key('Enter');
    out.stripeAfterRepo = document.getElementById('makoScopeStripe').textContent;
    out.stripeNoMarkup = document.querySelectorAll('#makoScopeStripe img').length === 0 && window.__pwned === undefined;
    // The emblem rail: one emblem per repo, the one in use current, a click switches repo.
    out.railShown = t.shown('#makoRail');
    const emblems = () => Array.from(document.querySelectorAll('#makoRail .mk-emblem'));
    out.emblemLetters = emblems().map((b) => b.textContent);
    out.emblemCurrent = emblems().map((b) => b.getAttribute('aria-current'));
    emblems()[0].click();
    await t.waitFor(() => document.getElementById('makoScopeStripe').textContent.startsWith('AgentCommandCenter · '));
    out.stripeAfterEmblem = document.getElementById('makoScopeStripe').textContent;
    out.emblemCurrentAfter = emblems().map((b) => b.getAttribute('aria-current'));
    out.railNoMarkup = document.querySelectorAll('#makoRail img').length === 0;
    // Agents are palette commands too.
    await t.waitFor(() => document.querySelectorAll('#agentGrid button').length > 0);
    t.key('k', { ctrlKey: true });
    input.value = 'agent:';
    input.dispatchEvent(new Event('input'));
    out.agentOptions = Array.from(document.querySelectorAll('#makoPaletteList .mk-palette-label')).map((n) => n.textContent);
    t.key('Enter');
    out.agentsViewActive = document.querySelector('.tabpane[data-pane=agents]').classList.contains('active');
    out.agentCardFocused = !!(document.activeElement && document.activeElement.closest('#agentGrid'));
    // The sidebar frame on the brain tab, with "Everything else".
    document.getElementById('makoTab-brain').click();
    out.sidebarInBrain = t.shown('#makoPanel-brain #makoSidebar');
    out.sidebarItems = Array.from(document.querySelectorAll('#makoSidebar [data-section=everything] .mk-side-item')).map((b) => b.textContent);
    document.getElementById('makoTab-aquarium').click();
    out.sidebarInAquarium = t.shown('#makoPanel-aquarium #makoSidebar');
    Array.from(document.querySelectorAll('#makoSidebar .mk-side-item')).find((b) => b.textContent === 'Logs').click();
    out.sidebarLogs = t.selectedTab() === 'control' && document.querySelector('.tabpane[data-pane=logs]').classList.contains('active');
    out.sidebarHiddenOnControl = !t.shown('#makoSidebar');
    // Today's settings on the Settings page; a palette command leaves Settings first.
    document.getElementById('makoSettingsOpen').click();
    out.themeOnSettings = !!document.getElementById('makoThemeSelect') && document.getElementById('makoThemeSelect').options.length === document.getElementById('themeSelect').options.length;
    out.folderOnSettings = t.shown('#makoChangeRoot');
    const themeSel = document.getElementById('makoThemeSelect');
    themeSel.value = 'nord'; themeSel.dispatchEvent(new Event('change'));
    out.themeApplied = document.documentElement.getAttribute('data-theme');
    shell.setLayout('old');
    shell.openSettings();
    t.key('k', { ctrlKey: true });
    input.value = 'open logs';
    input.dispatchEvent(new Event('input'));
    t.key('Enter');
    out.oldLayoutLogsLeavesSettings = t.root().view === 'tab' && t.shown('.tabpane[data-pane=logs]');
    out.railShownOld = t.shown('#makoRail');
    shell.setLayout('tabs');
    await t.sleep(50);
    return out;
  })()`);
  r.saves = ipc.saves.slice();
  r.ptyStart = ipc.ptyStart;
  await park();
  return r;
}

async function scenarioSettingsAndOldLayout() {
  // #728: a remembered aquarium tab, with the tab hidden, opens the control room and says why.
  await open('settings', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'aquarium', uiShowAquarium: 'true' });
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = {};
    out.parkedTab = t.selectedTab();
    out.parkedLogged = await t.waitFor(() => t.log().includes('the aquarium tab is hidden until 1.2; opening the control room'), 3000);
    out.parkedSetTab = shell.setTab('aquarium');
    out.parkedRefusalLogged = await t.waitFor(() => t.log().includes('refused tab "aquarium": it is hidden until 1.2'), 3000);
    out.badFlagLogged = await t.waitFor(() => t.log().includes('stored uiShowAquarium not recognised (only true shows the aquarium tab); the tab stays hidden'), 3000);
    document.getElementById('makoSettingsOpen').click();
    out.view = t.root().view;
    out.settingsShown = t.shown('#makoSettings');
    out.controlShownInSettings = t.shown('#makoPanel-control');
    out.focusInSettings = document.activeElement && document.activeElement.id;
    out.sections = Array.from(document.querySelectorAll('#makoSettings .mk-settings-section h3')).map((n) => n.textContent);
    out.shortcutRows = document.querySelectorAll('#makoShortcutTable tbody tr').length;
    // S81: the Shark section.
    const rateSel = document.getElementById('makoSharkFrameRate');
    out.sharkRates = rateSel ? Array.from(rateSel.options).map((o) => o.value) : null;
    out.sharkRate = rateSel && rateSel.value;
    const colourSel = document.getElementById('makoSharkColours');
    out.sharkColours = colourSel ? Array.from(colourSel.options).map((o) => [o.value, o.disabled]) : null;
    out.sharkColour = colourSel && colourSel.value;
    if (rateSel) { rateSel.value = '60'; rateSel.dispatchEvent(new Event('change')); }
    out.sharkRateAfter = shell.getState().sharkFrameRate;
    out.sharkStatus = document.getElementById('makoSharkStatus').textContent;
    out.sharkRefused = shell.setSharkFrameRate('90');
    out.sharkRateAfterRefusal = [shell.getState().sharkFrameRate, rateSel && rateSel.value];
    out.sharkRefusedStatus = document.getElementById('makoSharkStatus').textContent;
    // The inner glow: Dusk's until Blue changes it; the real range and colour inputs set it.
    const glowStrength = document.getElementById('makoSharkGlowStrength');
    const glowHot = document.getElementById('makoSharkGlowHot');
    out.glowBefore = shell.getState().sharkGlow;
    out.glowInputs = [glowHot && glowHot.value, document.getElementById('makoSharkGlowDeep') && document.getElementById('makoSharkGlowDeep').value, glowStrength && glowStrength.value];
    if (glowStrength) { glowStrength.value = '0'; glowStrength.dispatchEvent(new Event('input')); }
    out.glowDragText = document.getElementById('makoSharkGlowStrengthText').textContent;
    if (glowStrength) glowStrength.dispatchEvent(new Event('change'));
    if (glowHot) { glowHot.value = '#40A8FF'; glowHot.dispatchEvent(new Event('change')); }
    out.glowAfter = shell.getState().sharkGlow;
    out.glowStatus = document.getElementById('makoSharkGlowStatus').textContent;
    out.glowRefused = shell.setSharkGlow({ strength: 500 });
    out.glowAfterRefusal = [shell.getState().sharkGlow.strength, glowStrength && glowStrength.value];
    document.getElementById('makoSharkGlowReset').click();
    out.glowAfterReset = shell.getState().sharkGlow;
    // S81: the colour family: a real pick in the list sets the look, puts the glow controls to its
    // own glow, and saves both; Reset the glow then gives that look's glow.
    if (colourSel) { colourSel.value = 'orion'; colourSel.dispatchEvent(new Event('change')); }
    out.lookAfter = [shell.getState().sharkLook, shell.getState().sharkGlow, colourSel && colourSel.value];
    out.lookGlowInputs = [glowHot && glowHot.value, document.getElementById('makoSharkGlowDeep').value, glowStrength && glowStrength.value];
    out.lookStatus = document.getElementById('makoSharkLookStatus').textContent;
    if (glowStrength) { glowStrength.value = '40'; glowStrength.dispatchEvent(new Event('change')); }
    document.getElementById('makoSharkGlowReset').click();
    out.lookGlowAfterReset = shell.getState().sharkGlow;
    out.lookRefused = shell.setSharkLook('blend');
    out.lookAfterRefusal = [shell.getState().sharkLook, colourSel && colourSel.value];
    out.escPrevented = t.key('Escape');
    out.viewAfterEsc = t.root().view;
    out.focusAfterEsc = document.activeElement && document.activeElement.id;
    // Turn on the old layout from the Settings page.
    document.getElementById('makoSettingsOpen').click();
    const box = document.getElementById('makoOldLayout');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    out.layoutAfterSwitch = t.root().layout;
    out.statusText = document.getElementById('makoLayoutStatus').textContent;
    document.getElementById('makoSettingsClose').click();
    out.headerShownOld = t.shown('#makoShell');
    out.controlShownOld = t.shown('#makoPanel-control');
    out.topbarShownOld = t.shown('.topbar');
    out.tabAttrOld = t.root().tab;
    await t.sleep(50);
    return out;
  })()`);
  r.saves = ipc.saves.slice();
  await park();
  return r;
}

async function scenarioRestartOld() {
  // A restart with the old layout saved: it comes back old, and Ctrl K and Settings still work.
  await open('restartOld', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiLayout: 'old', uiTab: 'brain' });
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'old')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = {};
    out.root = t.root();
    out.headerShown = t.shown('#makoShell');
    out.controlShown = t.shown('#makoPanel-control');
    out.brainShown = t.shown('#makoPanel-brain');
    out.terminalsTabShown = t.shown('.tab[data-tab=terminals]');
    t.key('k', { ctrlKey: true });
    out.paletteShown = t.shown('#makoPalette');
    out.offersTabs = Array.from(document.querySelectorAll('#makoPaletteList [role=option] .mk-palette-label')).map((n) => n.textContent).includes('Use the tab layout');
    t.key('Escape');
    document.getElementById('makoSettingsTopbar').click();
    out.settingsFromTopbar = t.shown('#makoSettings');
    out.boxChecked = document.getElementById('makoOldLayout').checked;
    await t.sleep(50);
    return out;
  })()`);
  r.saves = ipc.saves.slice();
  await park();
  return r;
}

// #834: Blue's own click on a top-bar button, a real mouse event through Electron's input pipeline
// (isTrusted in the page), unlike el.click() from executeJavaScript, which Pause all and Resume all
// refuse. The same method as brain-app-harness.js realClick.
async function trustedClick(selector) {
  const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.getClientRects().length === 0) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  if (!at) throw new Error(`trustedClick: nothing shown matches ${selector}`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

async function scenarioTopBar() {
  // The usage chip on every tab, the two switches (shown, and on once Mako has started), and the
  // banners on every tab and in the old layout, restored after a restart.
  await open('topBar', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'brain', uiShowAquarium: true, uiPausedSince: '2026-11-24T19:05:00.000Z', uiQuietSince: 'not-a-time' });
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = {};
    out.pausedRestored = t.shown('#makoPausedBanner');
    out.pausedText = document.getElementById('makoPausedBanner').textContent;
    out.quietBadStoredOff = !t.shown('#makoQuietBanner');
    out.quietBadLogged = await t.waitFor(() => t.log().includes('stored quiet-hours state not recognised'), 3000);
    out.usageOnTab = {};
    out.pausedOnTab = {};
    for (const tab of ['brain', 'control', 'aquarium']) {
      document.getElementById('makoTab-' + tab).click();
      out.usageOnTab[tab] = t.shown('#usagePanel') && document.getElementById('usagePanel').parentNode.id === 'makoStatusSlot';
      out.pausedOnTab[tab] = t.shown('#makoPausedBanner');
    }
    // S19 turns Pause all and Quiet hours on late in boot, after the shell starts: wait for both (or time out).
    await t.waitFor(() => document.getElementById('makoPauseAll').disabled === false && document.getElementById('makoQuiet').disabled === false, 5000);
    out.quietDisabled = document.getElementById('makoQuiet').disabled;
    out.pauseDisabled = document.getElementById('makoPauseAll').disabled;
    // Quiet hours on (as S18 and S19 will do), on every tab.
    shell.setQuiet(true);
    out.quietOnTab = {};
    for (const tab of ['brain', 'control', 'aquarium']) {
      document.getElementById('makoTab-' + tab).click();
      out.quietOnTab[tab] = t.shown('#makoQuietBanner');
    }
    out.quietText = document.getElementById('makoQuietBanner').textContent;
    out.rootQuiet = document.documentElement.getAttribute('data-mako-quiet');
    // A switch turned on by its row works by click.
    out.enableUnknown = shell.enableSwitch('everything');
    out.enableQuiet = shell.enableSwitch('quiet');
    document.getElementById('makoQuiet').click();
    out.quietAfterToggle = shell.getState().quietSince;
    document.getElementById('makoQuiet').click();
    out.quietPressed = document.getElementById('makoQuiet').getAttribute('aria-pressed');
    // In the old layout the banners still show and the usage chip goes back to the old top bar.
    shell.setLayout('old');
    out.pausedInOld = t.shown('#makoPausedBanner');
    out.quietInOld = t.shown('#makoQuietBanner');
    out.usageInOldTopbar = t.shown('#usagePanel') && document.getElementById('usagePanel').parentNode.classList.contains('topbar');
    out.usageBeforeTheme = document.getElementById('usagePanel').nextElementSibling && document.getElementById('usagePanel').nextElementSibling.className;
    // End now clears quiet hours. Resume all from page code (el.click()) is refused (#834).
    document.getElementById('makoQuietEnd').click();
    document.getElementById('makoResumeAll').click();
    out.quietAfterEnd = t.shown('#makoQuietBanner');
    out.pausedAfterSyntheticResume = t.shown('#makoPausedBanner');
    out.syntheticResumeLogged = await t.waitFor(() => t.log().includes('[shell] REFUSED: Resume all acts only on your own click (not-blue-click)'), 3000);
    await t.sleep(50);
    return out;
  })()`);
  // Blue's own click on Resume all clears the banner.
  await trustedClick('#makoResumeAll');
  r.pausedAfterResume = await run(`window.__t.waitFor(() => !window.__t.shown('#makoPausedBanner'), 3000).then((ok) => !ok)`);
  await run(`window.__t.sleep(50)`); // the save from that click reaches main before ipc.saves is read
  r.saves = ipc.saves.slice();
  // A quiet-hours click whose save fails puts the switch back and says so (main holds pop-ups by
  // the saved value, so the screen must not show a state main doesn't have).
  control.saveFailQuiet = true;
  r.quietSaveFail = await run(`(async () => {
    const t = window.__t;
    document.getElementById('makoQuiet').click();
    const back = await t.waitFor(() => document.getElementById('makoQuiet').getAttribute('aria-pressed') === 'false' && !t.shown('#makoQuietBanner'), 3000);
    return { back, quietSince: shell.getState().quietSince, notice: document.getElementById('makoNotice').textContent, noticeShown: t.shown('#makoNotice'),
      logged: t.log().includes('could not save settings (uiQuietSince): save-failed') };
  })()`);
  control.saveFailQuiet = false;
  await park();
  return r;
}

// S95: the build mode button stays on one line and inside the top bar at the sizes Mako opens
// (1280 and 1306 wide inside) and at 1600, with usage at 95% (its warning makes the usage chip
// wider), for full tilt and off with an end date. Before the short label, "Full tilt until
// 2026-12-30" wrapped onto four lines and ran out of the bar, top and bottom.
async function scenarioBuildModeWidth() {
  const nowS = Math.floor(Date.now() / 1000);
  control.usage = { ok: true, state: 'ok', capturedAt: Date.now(), fiveHour: { usedPercentage: 95, resetsAt: nowS + 7200 }, sevenDay: { usedPercentage: 95, resetsAt: nowS + 3 * 86400 } };
  // End days in this year (the short label, no year) and one in next year (the widest label, with
  // its year), from the real clock the switch reads, so the check holds in any year.
  const y = new Date().getFullYear();
  const modes = {
    full_tilt: { ok: true, mode: 'full_tilt', label: 'Full tilt', ends: `${y}-12-30`, line: `Full tilt until ${y}-12-30`, notice: null, lanes: 6 },
    off: { ok: true, mode: 'off', label: 'Off', ends: `${y}-12-26`, line: `Off until ${y}-12-26`, notice: null, lanes: 0 },
    full_tilt_next: { ok: true, mode: 'full_tilt', label: 'Full tilt', ends: `${y + 1}-12-30`, line: `Full tilt until ${y + 1}-12-30`, notice: null, lanes: 6 },
  };
  const wants = { full_tilt: 'Full tilt to Dec 30', off: 'Off to Dec 26', full_tilt_next: `Full tilt to Dec 30, ${y + 1}` };
  control.buildMode = modes.full_tilt;
  await open('buildModeWidth', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'control' }, null, ['D:\\Workspace\\AgentCommandCenter']);
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const out = { sizes: [] };
  for (const width of [1280, 1306, 1600]) {
    win.setContentSize(width, 900);
    for (const mode of ['full_tilt', 'off', 'full_tilt_next']) {
      control.buildMode = modes[mode];
      const m = await run(`(async () => {
        const t = window.__t;
        window.dispatchEvent(new Event('focus'));
        const want = ${JSON.stringify(wants[mode])};
        const btn = () => document.getElementById('makoBuildMode');
        const textOk = await t.waitFor(() => btn() && btn().textContent === want, 5000);
        const warnOk = await t.waitFor(() => document.getElementById('usagePanel').classList.contains('usage-warn'), 5000);
        await t.sleep(50);
        const b = btn();
        const bar = b.closest('#makoShell') || b.parentNode;
        const r = b.getBoundingClientRect();
        const br = bar.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(b).lineHeight) || 20;
        // One line: the text's own line boxes all share one top edge.
        const range = document.createRange(); range.selectNodeContents(b);
        const tops = new Set(Array.from(range.getClientRects()).map((x) => Math.round(x.top)));
        return {
          innerWidth: window.innerWidth, text: b.textContent, textOk, warnOk, lines: tops.size,
          inside: r.left >= br.left - 0.5 && r.right <= br.right + 0.5 && r.top >= br.top - 0.5 && r.bottom <= br.bottom + 0.5 && r.right <= window.innerWidth + 0.5,
          clipped: b.scrollWidth > b.clientWidth + 1, height: Math.round(r.height), lineHeight: lh,
        };
      })()`);
      out.sizes.push({ width, mode, ...m });
    }
  }
  // The dialog: the date box hides for steady and shows for full tilt (the hidden attribute must win
  // over .mk-check's display), and the line that says Mako main applies the mode by hand.
  out.dialog = await run(`(async () => {
    const t = window.__t;
    document.getElementById('makoBuildMode').click();
    const sel = document.getElementById('makoBuildModeSelect');
    const shownEnds = () => t.shown('label[for=makoBuildModeEnds]');
    sel.value = 'steady'; sel.dispatchEvent(new Event('change'));
    const steadyEnds = shownEnds();
    sel.value = 'full_tilt'; sel.dispatchEvent(new Event('change'));
    const fullEnds = shownEnds();
    const byHand = document.getElementById('makoBuildModeByHand');
    const out = { steadyEnds, fullEnds, byHand: byHand ? byHand.textContent : null, byHandShown: t.shown('#makoBuildModeByHand') };
    document.getElementById('makoBuildModeCancel').click();
    return out;
  })()`);
  control.usage = null; control.buildMode = null;
  win.setContentSize(1440, 900);
  await park();
  return out;
}

async function scenarioNeedsYou() {
  // S19: the "Needs you" strip. Main sends token-free pane-status views; the strip shows one chip
  // per waiting pane, oldest first, F8 is consumed and jumps, and a pane that can't be focused (none
  // runs in this harness) is logged, never silent.
  await open('needsYou', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'control' });
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  // Wait until boot has bound the Terminals tab, then open it.
  await run(`(async () => { const b = document.querySelector('.tab[data-tab="terminals"]'); await window.__t.waitFor(() => typeof b.onclick === 'function'); b.click(); })()`);
  const out = {};
  out.hiddenAtStart = await run(`window.__t.shown('#needsYouStrip') === false`);
  // The renderer may still be wiring its listeners: resend the first view until it lands (a repeat
  // changes nothing, which the unit test checks).
  let landed = false;
  for (let i = 0; i < 40 && !landed; i += 1) {
    win.webContents.send('pane-status-view', { paneId: 'pty1', state: 'attention', reason: null });
    landed = await run(`window.__t.waitFor(() => window.__t.log().includes('pty1 -> needs you'), 250)`);
  }
  out.firstLanded = landed;
  await run(`window.__t.sleep(30)`);
  win.webContents.send('pane-status-view', { paneId: 'pty2', state: 'attention', reason: null });
  win.webContents.send('pane-status-view', { paneId: 'pty3', state: 'working', reason: null });
  await run(`window.__t.waitFor(() => document.querySelectorAll('#needsYouStrip .mk-needs-chip').length === 2)`);
  // A waiting pane's status ages to unknown/stale after 2 minutes with no new hook event: still waiting.
  win.webContents.send('pane-status-view', { paneId: 'pty1', state: 'unknown', reason: 'stale' });
  await run(`window.__t.waitFor(() => window.__t.log().includes('pty1 -> unknown'), 3000)`);
  out.chipsAfterStale = await run(`document.querySelectorAll('#needsYouStrip .mk-needs-chip').length`);
  Object.assign(out, await run(`(async () => {
    const t = window.__t;
    const strip = document.getElementById('needsYouStrip');
    return {
      shown: t.shown('#needsYouStrip'),
      chips: Array.from(strip.querySelectorAll('.mk-needs-chip')).map((b) => b.getAttribute('data-pane-id')),
      title: strip.querySelector('.mk-needs-title').textContent,
      region: strip.getAttribute('role') + '|' + strip.getAttribute('aria-label'),
      f8Consumed: t.key('F8'),
      ctrlF8Consumed: t.key('F8', { ctrlKey: true }),
    };
  })()`));
  await run(`window.__t.sleep(30)`);
  out.f8Logged = await run(`window.__t.log().includes('[needs-you] could not focus pty1 (focus-failed)')`);
  if (process.env.MAKO_SCREENSHOT_DIR) {
    try {
      const img = await win.webContents.capturePage();
      require('fs').writeFileSync(path.join(process.env.MAKO_SCREENSHOT_DIR, 's19-needs-you.png'), img.toPNG());
      out.screenshot = true;
    } catch (e) { out.screenshot = String((e && e.message) || e).slice(0, 200); }
  }
  win.webContents.send('pane-status-view', { paneId: 'pty1', state: 'working', reason: null });
  await run(`window.__t.waitFor(() => document.querySelectorAll('#needsYouStrip .mk-needs-chip').length === 1)`);
  out.afterWorking = await run(`Array.from(document.querySelectorAll('#needsYouStrip .mk-needs-chip')).map((b) => b.getAttribute('data-pane-id'))`);
  win.webContents.send('pane-status-view', { paneId: 'pty2', state: 'exited', reason: null });
  await run(`window.__t.waitFor(() => document.getElementById('needsYouStrip').hidden === true)`);
  out.hiddenAtEnd = await run(`window.__t.shown('#needsYouStrip') === false`);
  // S19: the cheat sheet opens from its "?" button, lists S66's shortcut list, and Esc closes it.
  Object.assign(out, await run(`(async () => {
    const t = window.__t;
    const btn = document.getElementById('makoCheatSheetOpen');
    if (!btn) return { cheatButton: false };
    btn.focus();
    btn.click();
    await t.sleep(30);
    const dlg = document.getElementById('makoCheatSheet');
    const r = { cheatButton: true, cheatOpen: dlg.open, cheatRows: dlg.querySelectorAll('tbody tr').length, cheatHasF8: dlg.textContent.includes('F8'), cheatFocus: document.activeElement && document.activeElement.id };
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    dlg.close();
    await t.sleep(30);
    r.cheatClosed = !dlg.open;
    r.cheatFocusBack = document.activeElement === btn;
    return r;
  })()`));
  out.ptyStart = ipc.ptyStart;
  await park();
  return out;
}

async function scenarioPauseAll() {
  // S19: what Pause all does to panes, counted at the IPC boundary. Two panes start (main answers
  // ok); one is working, one needs Blue. Pause all sends one Esc to the working pane only, kills
  // nothing, and refuses a new pane; Resume all sends nothing.
  control.ptyOk = true;
  await open('pauseAll', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'control' });
  const out = {};
  try {
    await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
    await run(`(async () => { const b = document.querySelector('.tab[data-tab="terminals"]'); await window.__t.waitFor(() => typeof b.onclick === 'function'); b.click(); })()`);
    out.pauseEnabled = await run(`window.__t.waitFor(() => document.getElementById('makoPauseAll').disabled === false)`);
    await run(`(async () => { const b = document.getElementById('newTermShell'); await window.__t.waitFor(() => typeof b.onclick === 'function'); b.click(); await window.__t.sleep(200); b.click(); })()`);
    const end = Date.now() + 10000;
    while (ipc.ptyIds.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    out.started = ipc.ptyIds.length;
    out.headerTags = await run(`Array.from(terms.get(${JSON.stringify('pty1')}) ? terms.get('pty1').pane.querySelectorAll('.term-head .pane-tag') : []).map((n) => n.textContent)`);
    const [working, waiting] = ipc.ptyIds;
    // Resend until the renderer has the views (it may still be wiring listeners).
    for (let i = 0; i < 40; i += 1) {
      win.webContents.send('pane-status-view', { paneId: working, state: 'working', reason: null });
      win.webContents.send('pane-status-view', { paneId: waiting, state: 'attention', reason: null });
      if (await run(`window.__t.waitFor(() => window.__t.log().includes(${JSON.stringify(waiting + ' -> needs you')}), 250)`)) break;
    }
    // #834: Pause all from page code (el.click(), isTrusted false) sends nothing and stays off.
    ipc.writes = [];
    await run(`document.getElementById('makoPauseAll').click()`);
    await run(`window.__t.sleep(100)`);
    out.syntheticPauseWrites = ipc.writes.length;
    out.syntheticPauseBanner = await run(`window.__t.shown('#makoPausedBanner')`);
    out.syntheticPauseLogged = await run(`window.__t.log().includes('[shell] REFUSED: Pause all acts only on your own click (not-blue-click)')`);
    ipc.writes = [];
    await trustedClick('#makoPauseAll');
    await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner'), 3000)`);
    await run(`window.__t.sleep(100)`);
    out.escWrites = ipc.writes.filter((w) => w[1] === '\u001b');
    out.otherWrites = ipc.writes.filter((w) => w[1] !== '\u001b').length;
    out.working = working;
    out.kills = ipc.kills.slice();
    out.banner = await run(`window.__t.shown('#makoPausedBanner')`);
    out.logged = await run(`window.__t.log().includes('Esc requested for 1 working pane(s)') && window.__t.log().includes('nothing killed')`);
    // A pane waiting on Blue is named in Logs, not silently left alone (pause-all.js WAITING).
    out.waitingLogged = await run(`window.__t.log().includes(${JSON.stringify('(1 waiting on you: ' + waiting + ')')})`);
    const before = ipc.ptyStart;
    const reservesBefore = ipc.reserves;
    await run(`(async () => { document.getElementById('newTermShell').click(); await window.__t.sleep(200); })()`);
    out.startedWhilePaused = ipc.ptyStart - before;
    out.reservedWhilePaused = ipc.reserves - reservesBefore;
    out.refusalLogged = await run(`window.__t.log().includes('refused to start a shell: Pause all is on')`);
    ipc.writes = [];
    await trustedClick('#makoResumeAll');
    await run(`window.__t.waitFor(() => !window.__t.shown('#makoPausedBanner'), 3000)`);
    await run(`window.__t.sleep(100)`);
    out.writesOnResume = ipc.writes.length;
    out.bannerAfterResume = await run(`window.__t.shown('#makoPausedBanner')`);
    // #834: the keyboard still works. Enter on the focused Pause all, then on the banner's Resume all,
    // gives a real click: the pause turns on and off, and no not-blue-click refusal is logged.
    const refusalsBefore = await run(`window.__t.log().split('not-blue-click').length`);
    const pressEnter = async (id) => {
      win.focus();
      win.webContents.focus();
      await run(`document.getElementById(${JSON.stringify(id)}).focus()`);
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    };
    await pressEnter('makoPauseAll');
    out.keyboardPaused = await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner'), 3000)`);
    await pressEnter('makoResumeAll');
    out.keyboardResumed = await run(`window.__t.waitFor(() => !window.__t.shown('#makoPausedBanner'), 3000)`);
    out.keyboardRefusals = (await run(`window.__t.log().split('not-blue-click').length`)) - refusalsBefore;
    // Issue #1153: a pane that asked while it worked, then Blue's real keys in it. The question stays on
    // its screen first (no Esc), then is gone, as when the command he allowed runs (one Esc).
    const answerThenPause = async (screen) => {
      win.webContents.send('pane-status-view', { paneId: waiting, state: 'working', reason: null });
      win.webContents.send('pane-status-view', { paneId: waiting, state: 'attention', reason: null });
      win.webContents.send('pty-data', { id: waiting, data: `\u001b[2J\u001b[H${screen.join('\r\n')}` });
      await run(`window.__t.sleep(300)`);
      win.focus();
      win.webContents.focus();
      await run(`terms.get(${JSON.stringify(waiting)}).term.focus()`);
      ipc.writes = [];
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '1' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '1' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '1' });
      await run(`window.__t.sleep(200)`);
      const typed = ipc.writes.slice();
      ipc.writes = [];
      await trustedClick('#makoPauseAll');
      await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner'), 3000)`);
      await run(`window.__t.sleep(100)`);
      const escs = ipc.writes.slice();
      await trustedClick('#makoResumeAll');
      await run(`window.__t.waitFor(() => !window.__t.shown('#makoPausedBanner'), 3000)`);
      return { typed, escs };
    };
    const clicksBefore = ipc.composerPause.length;
    out.waiting = waiting;
    out.stillAsking = await answerThenPause(['Do you want to proceed?', '❯ 1. Yes', '  2. No']);
    out.ranOn = await answerThenPause(['● Bash(npm test)', '  ⎿  Running…']);
    win.webContents.send('pane-status-view', { paneId: waiting, state: 'idle', reason: null });
    ipc.composerPause.length = clicksBefore; // counted below for the clicks above only
    // S80 part 3: the clicks above were passed on; a pause the Composer makes shows the same banner, and
    // Blue's own click lifts it. A Composer that won't resume puts the banner back.
    out.composerClicks = ipc.composerPause.slice();
    ipc.composerPause = [];
    ipc.writes = [];
    win.webContents.send('composer-paused', { on: true, handled: true, paused: true, since: '2026-12-28T08:30:00Z', reason: null });
    out.composerBanner = await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner'), 3000)`);
    out.composerSince = await run(`shell.getState().pausedSince`);
    await run(`window.__t.sleep(100)`);
    out.composerWrites = ipc.writes.slice();
    control.composerPause = () => ({ ok: false, handled: true, paused: true, since: '2026-12-28T08:30:00Z', problem: 'harness' });
    await trustedClick('#makoResumeAll');
    out.composerStuck = await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner') && document.getElementById('makoNotice').textContent.includes('stays paused'), 3000)`);
    control.composerPause = null;
    await trustedClick('#makoResumeAll');
    out.composerResumed = await run(`window.__t.waitFor(() => !window.__t.shown('#makoPausedBanner'), 3000)`);
    await run(`window.__t.sleep(100)`);
    out.composerCalls = ipc.composerPause.slice();
    // S19: the stall watch paints the real pane header: five failed turns in a row read "stalled".
    for (let i = 0; i < 5; i += 1) {
      win.webContents.send('pane-status-view', { paneId: working, state: 'failed', reason: null });
      win.webContents.send('pane-status-view', { paneId: working, state: 'working', reason: null });
    }
    await run(`window.__t.waitFor(() => window.__t.log().split(${JSON.stringify(working + ' -> failed')}).length >= 6, 5000)`);
    // Read through the pane's own header (the element the app holds for it, as the badge does).
    out.stallTag = await run(`(() => { stallWatch.tick(); const h = terms.get(${JSON.stringify(working)}).pane.querySelector('.term-head'); return Array.from(h.querySelectorAll('.stall-tag')).map((n) => n.textContent + '|' + n.getAttribute('role')); })()`);
    // S19: the right panel. Selecting the working pane (a mousedown on it, as a click does) shows
    // its In-focus card; Interrupt sends exactly one Esc to that pane, counted at the boundary.
    await run(`terms.get(${JSON.stringify(working)}).pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    out.panel = await run(`(() => { const p = document.getElementById('controlFocus'); const c = p.querySelector('[data-state]'); return { state: c ? c.getAttribute('data-state') : null, shown: window.__t.shown('#controlFocus'), wide: window.innerWidth >= 1280, hasInterrupt: !!p.querySelector('[data-action="interrupt"]') }; })()`);
    // A click from page code (el.click(), isTrusted false) is refused; only a real click sends Esc.
    ipc.writes = [];
    await run(`(() => { const b = document.querySelector('#controlFocus [data-action="interrupt"]'); if (b) b.click(); })()`);
    await run(`window.__t.sleep(100)`);
    out.interruptSyntheticWrites = ipc.writes.slice();
    out.interruptSyntheticLogged = await run(`window.__t.log().includes('not-blue-click')`);
    ipc.writes = [];
    await realClick('#controlFocus [data-action="interrupt"]');
    await run(`window.__t.sleep(100)`);
    out.interruptWrites = ipc.writes.slice();
    out.interruptKills = ipc.kills.slice();
    if (process.env.MAKO_SCREENSHOT_DIR) {
      try {
        const img = await win.webContents.capturePage();
        require('fs').writeFileSync(path.join(process.env.MAKO_SCREENSHOT_DIR, 's19-control-room.png'), img.toPNG());
      } catch { /* a screenshot is for people, never a gate */ }
    }
  } finally {
    control.ptyOk = false;
  }
  await park();
  return out;
}

// S80 part 3: Mako opens while the Composer is paused, and while only Blue's saved button says paused.
async function scenarioComposerPausedOpen() {
  const out = {};
  const settings = { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'control' };
  try {
    control.composerState = { on: true, handled: false, paused: true, since: '2026-12-28T08:30:00Z', reason: 'HARNESS-WHY' };
    await open('composerPausedOpen', settings);
    out.banner = await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner') && document.getElementById('makoNotice').textContent.includes('HARNESS-WHY'), 5000)`);
    await run(`window.__t.sleep(100)`);
    out.calls = ipc.composerPause.slice();
    out.writes = ipc.writes.slice();
    control.composerState = { on: true, handled: true, paused: false, since: null, reason: null };
    await open('composerPausedOpen', { ...settings, uiPausedSince: '2026-12-28T07:00:00.000Z' });
    await run(`window.__t.waitFor(() => window.__t.shown('#makoPausedBanner'), 5000)`);
    const end = Date.now() + 5000;
    while (!ipc.composerPause.length && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    out.told = ipc.composerPause.slice();
  } finally {
    control.composerState = null;
  }
  await park();
  return out;
}

async function scenarioPausedResume() {
  // S19: a pause restored at startup meets the Resume offer. Resume and Start fresh start nothing,
  // dismiss nothing, and the row stays on offer for after Resume all.
  control.ptyOk = true;
  control.resumeRows = [{ sessionId: 'sess-1', role: 'builder', worktree: 'D:\\Workspace\\AgentCommandCenter-search-bar', startedAt: '2026-11-25T10:00:00.000Z', stoppedAt: '2026-11-25T18:00:00.000Z', stopReason: 'closed', worktreeMissing: false, mayBeExpired: false }];
  const out = {};
  try {
    await open('pausedResume', { theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'control', uiPausedSince: '2026-11-25T19:05:00.000Z' });
    await run(`window.__t.waitFor(() => document.querySelectorAll('.resume-row').length === 1 && document.getElementById('makoPauseAll').disabled === false)`);
    Object.assign(out, await run(`(async () => {
      const t = window.__t;
      const buttons = () => Array.from(document.querySelectorAll('.resume-row button'));
      const byText = (txt) => buttons().find((b) => b.textContent === txt);
      byText('Resume').click();
      await t.sleep(50);
      byText('Start fresh').click();
      await t.sleep(100);
      return {
        rowsLeft: document.querySelectorAll('.resume-row').length,
        refusedResume: t.log().includes('refused to start a resumed pane: Pause all is on'),
        refusedFresh: t.log().includes('refused to start a fresh pane: Pause all is on'),
        restoredLogged: t.log().includes('paused state restored at startup; nothing sent'),
      };
    })()`));
    out.ptyStart = ipc.ptyStart;
    out.reserves = ipc.reserves;
    out.dismissed = ipc.dismissed.slice();
  } finally {
    control.ptyOk = false;
    control.resumeRows = null;
  }
  await park();
  return out;
}

async function refusalCase(name, beforeBoot, extraSettings) {
  await open(name, Object.assign({ theme: 'obsidian', projectsRoot: 'D:\\Workspace', uiTab: 'brain' }, extraSettings || {}), beforeBoot);
  await run(`window.__t.waitFor(() => window.__t.log().includes('[shell] REFUSED'))`);
  await run(`window.__t.waitFor(() => typeof document.getElementById('makoSettingsTopbar').onclick === 'function')`);
  await run(`window.__t.waitFor(() => typeof document.querySelector('.tab[data-tab=logs]').onclick === 'function')`);
  const r = await run(`(async () => {
    const t = window.__t;
    const out = {
      line: (t.log().match(/\\[shell\\] REFUSED[^\\n]*/) || [''])[0],
      headerShown: t.shown('#makoShell'),
      controlShown: t.shown('.layout'),
      topbarShown: t.shown('.topbar'),
      railShown: t.shown('#makoRail'),
      framesInPage: document.querySelectorAll('.mk-frame').length,
      rootAttrs: ['data-mako-layout', 'data-mako-tab', 'data-mako-view'].filter((a) => document.documentElement.hasAttribute(a)),
    };
    out.ctrlKPrevented = t.key('k', { ctrlKey: true });
    out.paletteInPage = !!document.getElementById('makoPalette');
    // The top bar's Settings button says why there is no Settings page, and opens Logs.
    document.getElementById('makoSettingsTopbar').click();
    out.settingsRefusalLogged = await t.waitFor(() => t.log().includes('Settings is unavailable'), 3000);
    out.logsOpened = document.querySelector('.tabpane[data-pane=logs]').classList.contains('active');
    return out;
  })()`);
  await park();
  return r;
}
async function scenarioRefusal() {
  // Three ways the shell can't start. Each refuses visibly and leaves the old layout untouched.
  return {
    mount: await refusalCase('refusalMount', `document.getElementById('makoViews').remove();`),
    tokens: await refusalCase('refusalTokens', `delete window.ccUiTokens;`),
    control: await refusalCase('refusalControl', `document.getElementById('makoPanel-control').removeAttribute('id');`),
    render: await refusalCase('refusalRender', `window.ccUiTokens = Object.assign({}, window.ccUiTokens, { applyTabTokens: () => { throw new TypeError('planted'); } }); true;`, { uiShowAquarium: true }),
    // #728: the same rollback with the aquarium hidden (no aquarium frame to take back).
    renderHidden: await refusalCase('refusalRenderHidden', `window.ccUiTokens = Object.assign({}, window.ccUiTokens, { applyTabTokens: () => { throw new TypeError('planted'); } }); true;`),
  };
}

async function scenarioSaveFails() {
  // main can't write the settings file: the layout line must not claim "Saved".
  control.saveFail = true;
  await open('saveFails', { theme: 'obsidian', projectsRoot: 'D:\\Workspace' });
  await run(`window.__t.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'tabs')`);
  const r = await run(`(async () => {
    const t = window.__t;
    document.getElementById('makoSettingsOpen').click();
    const box = document.getElementById('makoOldLayout');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    const status = document.getElementById('makoLayoutStatus');
    const first = status.textContent;
    await t.waitFor(() => !status.textContent.includes('Saving'));
    const logged = await t.waitFor(() => t.log().includes('could not save settings (uiLayout): save-failed'), 3000);
    return { first, final: status.textContent, logged };
  })()`);
  control.saveFail = false;
  await park();
  return r;
}

async function scenarioStartupSaveFails() {
  const repo = '/projects/startup';
  let refuse;
  const pendingSave = new Promise((resolve, reject) => { refuse = reject; });
  control.savePreference = (partial) => ('selectedRepo' in partial ? pendingSave : null);
  await open('startupSaveFails', { theme: 'obsidian' }, null, [repo]);
  const wiredWhileSaving = await run(
    'window.__t.waitFor(() => typeof document.getElementById("openTerminal").onclick === "function", 2000)');
  refuse(new Error('EPERM: harness write refused'));
  const r = await run(`(async () => {
    const t = window.__t;
    const banner = '#preferenceSaveErrors';
    const visible = await t.waitFor(() => t.shown(banner) && /selected repository/i.test(document.querySelector(banner).textContent), 2000);
    document.getElementById('openTerminal').click();
    document.getElementById('makoTab-brain').click();
    return { visible, persistsAcrossTabs: t.shown(banner) };
  })()`);
  r.wiredWhileSaving = wiredWhileSaving;
  r.terminals = ipc.terminals.slice();
  control.savePreference = null;
  await park();
  return r;
}

async function scenarioPreferenceSaves() {
  control.savePreference = (partial) => {
    if (partial.theme === 'nord') return Promise.reject(new Error('EPERM: harness theme write refused'));
    if (partial.ttsVoice === 'test-voice' || partial.ttsSpeed === 1.25) return { ok: false };
    return null;
  };
  await open('preferenceSaves', { theme: 'obsidian', ttsVoice: 'initial-voice', ttsSpeed: 1 }, `(() => {
    window.__speech = { voice: '', speed: 0 };
    window.ccTTS = {
      voices: [{ id: 'initial-voice', label: 'Initial' }, { id: 'test-voice', label: 'Test' }],
      getVoice: () => 'initial-voice',
      setVoice: (voice) => { window.__speech.voice = voice; },
      setSpeed: (speed) => { window.__speech.speed = Number(speed); },
      onStatus: () => {},
    };
  })()`);
  const r = await run(`(async () => {
    const t = window.__t;
    await t.waitFor(() => typeof document.getElementById('ttsVoice').onchange === 'function');
    const change = (id, value) => {
      const select = document.getElementById(id);
      select.value = value;
      select.dispatchEvent(new Event('change'));
    };
    document.getElementById('makoSettingsOpen').click();
    change('makoThemeSelect', 'nord');
    const banner = '#preferenceSaveErrors';
    const errorText = () => t.shown(banner) ? document.querySelector(banner).textContent : '';
    await t.waitFor(() => /theme/i.test(errorText()), 2000);
    const settingsError = errorText();
    document.getElementById('makoSettingsClose').click();
    change('ttsVoice', 'test-voice');
    change('ttsSpeed', '1.25');
    await t.waitFor(() => /voice/i.test(errorText()) && /speed/i.test(errorText()), 2000);
    const failures = errorText();
    const applied = { theme: document.documentElement.getAttribute('data-theme'), ...window.__speech };
    change('themeSelect', 'dracula');
    await t.waitFor(() => failures && !/theme/i.test(errorText()), 2000);
    const log = t.log();
    const logLines = log.split('\\n');
    const logged = logLines.some((l) => l.startsWith('[settings] could not save theme: ') && l.includes('EPERM: harness theme write refused')) &&
      log.includes('[settings] could not save ttsVoice: save refused') &&
      log.includes('[settings] could not save ttsSpeed: save refused');
    return { settingsError, failures, applied, afterThemeRetry: errorText(), logged,
      toolbarTheme: document.documentElement.getAttribute('data-theme') };
  })()`);
  r.saves = ipc.saves.slice();
  control.savePreference = null;
  await park();
  return r;
}

async function scenarioPrimaryCheckout() {
  await open('primaryCheckout', { theme: 'obsidian' }, null, ['/projects/selected'], [
    { path: '/projects/selected', branch: 'master' },
    { path: '/projects/selected-agent', branch: 'main' },
    { path: '/projects/selected-detached', branch: '(detached)' },
  ]);
  const r = await run(`(async () => {
    await window.__t.waitFor(() => typeof document.getElementById('openTerminal').onclick === 'function');
    return {
      list: Array.from(document.querySelectorAll('#agentList .agent-row .name'), (node) => node.title),
      grid: Array.from(document.querySelectorAll('#agentGrid .card .meta'), (node) => node.textContent),
    };
  })()`);
  await park();
  return r;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('shell-nav-app-harness', { cache: false });
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (!details.url.startsWith('file:') && !details.url.startsWith('devtools:') && !details.url.startsWith('about:')) {
      remote.push(details.url.slice(0, 200));
      callback({ cancel: true });
      return;
    }
    callback({ cancel: false });
  });

  ipcMain.handle('get-settings', async () => { await control.gate; return Object.assign({}, control.settings); });
  ipcMain.handle('save-settings', (_e, partial) => {
    ipc.saves.push(partial);
    if (control.saveFail && partial && 'uiLayout' in partial) throw new Error('EPERM: harness write refused');
    if (control.saveFailQuiet && partial && 'uiQuietSince' in partial) throw new Error('EPERM: harness write refused');
    return control.savePreference?.(partial) ?? { ...control.settings, ...partial };
  });
  ipcMain.handle('list-repos', () => ({ repos: control.repos.slice(), selectedRepo: control.repos[0] || '' }));
  ipcMain.handle('list-worktrees', () => control.worktrees.slice());
  ipcMain.handle('repo-github-url', () => '');
  ipcMain.handle('open-terminal', (_e, repo) => { ipc.terminals.push(repo); return { ok: true }; });
  ipcMain.handle('get-gemini-key-status', () => ({ ok: true, hasKey: true, available: true }));
  ipcMain.handle('get-agent-token-status', () => ({ ok: true, hasToken: true }));
  ipcMain.handle('tlog-reset', () => ({ ok: true }));
  // Main's pane-id reservation (#401). Each reservation gets its own id (pty1, pty2, ...) so S19's
  // two-pane scenarios can tell the panes apart; the count lets a scenario prove that a refused
  // launch reserved nothing.
  ipcMain.handle('pty-reserve', () => { ipc.reserves += 1; return { ok: true, id: `pty${ipc.reserves}` }; });
  ipcMain.on('pty-release', () => {});
  // S80 part 3: Pause all is passed on to the Composer; off, as by default, unless a scenario says so.
  ipcMain.handle('composer-pause-state', () => control.composerState || ({ on: false, handled: false, paused: false, since: null, reason: null }));
  ipcMain.handle('composer-pause-set', (_e, on) => { ipc.composerPause.push(on); return control.composerPause ? control.composerPause(on) : { ok: true, handled: false, paused: on, since: null }; });
  ipcMain.handle('pty-start', (_e, _o, id) => { ipc.ptyStart += 1; ipc.ptyIds.push(id); return control.ptyOk ? { ok: true, id } : { ok: false, error: 'harness' }; });
  ipcMain.on('pty-kill', (_e, id) => { ipc.kills.push(id); });
  // S19: a Resume offer only for the scenario that sets one; otherwise the invoke is unhandled, as before.
  ipcMain.handle('session-resume-offer', () => (control.resumeRows ? { ok: true, rows: control.resumeRows.slice(), retentionDays: 14 } : Promise.reject(new Error('harness: no offer'))));
  ipcMain.handle('session-resume-dismiss', (_e, id) => { ipc.dismissed.push(id); return { ok: true }; });
  ipcMain.on('pty-write', (_e, m) => { ipc.writes.push([m && m.id, m && m.data]); });
  ipcMain.on('pty-resize', () => {});
  let libraryGeneration;
  ipcMain.handle('library-list', (_e, generation) => {
    libraryGeneration = generation;
    return { ok: true, entries: [], total: 0, invalidCount: 0, invalid: [], capExceeded: false };
  });
  ipcMain.on('library-accept-list', (e, generation) => {
    e.returnValue = { ok: typeof generation === 'string' && generation === libraryGeneration };
  });
  // Usage and the build mode answer only in the scenario that sets them; otherwise unhandled, as before.
  ipcMain.handle('usage-read', () => (control.usage ? control.usage : Promise.reject(new Error('harness: no usage'))));
  ipcMain.handle('build-mode-get', () => (control.buildMode ? control.buildMode : Promise.reject(new Error('harness: no build mode'))));
  ipcMain.handle('clipboard-read', () => ({ ok: true, text: '' }));
  ipcMain.handle('clipboard-write', () => ({ ok: true }));
  ipcMain.handle('open-external', () => ({ ok: true }));

  win = new BrowserWindow({
    show: false, width: 1440, height: 900,
    webPreferences: { session: ses, preload: PRELOAD_FILE, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });

  const scenarios = {};
  let fatal = null;
  const watchdog = setTimeout(() => {
    process.stdout.write(JSON.stringify({ ok: false, fatal: { scenario: 'watchdog', error: 'over budget' }, scenarios }) + '\n');
    app.exit(1);
  }, 4 * 60 * 1000);
  for (const [name, fn] of [
    ['firstRun', scenarioFirstRun], ['palette', scenarioPalette], ['settings', scenarioSettingsAndOldLayout],
    ['restartOld', scenarioRestartOld], ['topBar', scenarioTopBar], ['buildModeWidth', scenarioBuildModeWidth], ['needsYou', scenarioNeedsYou], ['pauseAll', scenarioPauseAll], ['composerPausedOpen', scenarioComposerPausedOpen],
    ['pausedResume', scenarioPausedResume], ['refusal', scenarioRefusal], ['saveFails', scenarioSaveFails],
    ['startupSaveFails', scenarioStartupSaveFails], ['preferenceSaves', scenarioPreferenceSaves], ['primaryCheckout', scenarioPrimaryCheckout],
  ]) {
    try { scenarios[name] = await fn(); progress(`${name}: done`); }
    catch (e) { fatal = { scenario: name, error: String((e && e.message) || e) }; progress(`${name}: FAILED ${fatal.error}`); break; }
  }
  clearTimeout(watchdog);
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, scenarios, remote, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
