'use strict';
// Run: node app/shell-nav-app-integration.test.js
//
// S66's end-to-end gate (docs/DESIGN-BRIEF-1.1.md section 9, "S66"), measured in a REAL Electron
// renderer running the real index.html, preload.js, app.js and shell-nav.js
// (shell-nav-app-harness.js; only main is stubbed). It checks: the tabs switch by click and
// by keyboard; each tab sets its colour set on the app root; Ctrl K opens the palette and Esc closes
// it; the Settings page opens; "Use the old layout" applies at once and comes back after a restart;
// a shell that can't start refuses visibly and leaves the old layout usable; and no PTY starts and
// nothing is fetched from the network along the way.
//
// Not covered here: the emblem image upload (not built; Blue's question 10), push to talk with a
// real microphone, and Ctrl K / Ctrl Space against a focused live terminal (no PTY runs in this
// harness). BLUE-CHECKLIST.md step 81 was their PC check until Blue cut it on 2026-12-01 (D-095);
// issue #388 tracks covering them in the S72 smoke test.

const strictAssert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

function readHarnessReport(run) {
  const diagnostic = () => [
    `harness exit ${run.status} signal ${run.signal}`,
    run.error?.message,
    `stderr tail:\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}`,
  ].filter(Boolean).join('\n');

  const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
  if (line === undefined) {
    throw new Error(`The harness did not produce a JSON report\n${diagnostic()}`, { cause: run.error });
  }
  let report;
  try {
    report = JSON.parse(line);
  } catch (error) {
    throw new Error(`The harness produced an invalid JSON report\n${diagnostic()}`, { cause: error });
  }
  if (run.error || run.status !== 0 || run.signal) {
    const fatal = report.fatal ? `\nfatal: ${JSON.stringify(report.fatal)}` : '';
    throw new Error(`${diagnostic()}${fatal}`, { cause: run.error });
  }
  return report;
}

// A report can be flushed before the process fails during shutdown.
const successfulReport = '{"ok":true}\n';
strictAssert.throws(
  () => readHarnessReport({ stdout: successfulReport, stderr: 'shutdown failed', status: 7, signal: null }),
  /harness exit 7[\s\S]*shutdown failed/,
);
strictAssert.throws(
  () => readHarnessReport({ stdout: successfulReport, status: null, signal: 'SIGTERM' }),
  /signal SIGTERM/,
);
strictAssert.throws(
  () => readHarnessReport({ stdout: '{"ok":false,"fatal":{"scenario":"watchdog"}}', status: 1, signal: null }),
  /harness exit 1[\s\S]*fatal: {"scenario":"watchdog"}/,
);
for (const code of ['ENOENT', 'ETIMEDOUT']) {
  const error = new Error(`spawnSync electron ${code}`);
  strictAssert.throws(
    () => readHarnessReport({ stdout: successfulReport, status: null, signal: null, error }),
    new RegExp(code),
  );
}

const electronPath = require('electron');
assert(typeof electronPath === 'string' && electronPath.length > 0, 'the existing Electron dependency provides the executable');

const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'shell-nav-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electronPath, args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 300000 });

const report = readHarnessReport(run);
assert(report !== null, 'the harness produced a JSON report');
assert(report.ok === true, `every scenario ran (fatal: ${JSON.stringify(report.fatal)})`);
const S = report.scenarios || {};

process.stdout.write('\nfirst run: the three-tab layout, opening on the control room\n');
const f = S.firstRun || {};
eq(f.initial && f.initial.layout, 'tabs', 'the three-tab layout is the default');
eq(f.initialSelected, 'control', 'first run selects the control room');
eq(f.initial && f.initial.surface, '#0a0a0b', 'the control room\'s surface colour is on the app root');
assert(f.headerShown === true && f.controlShown === true && f.topbarShown === true, 'tab bar, today\'s layout and its top bar are visible on the control room');
assert(f.brainShown === false, 'the brain frame is hidden while on the control room');
eq(f.tabCount, 2, 'two tabs: the aquarium is hidden by default (#728, D-163)');
eq(f.tabIndexes, ['-1', '0'], 'only the selected tab is in the Tab order (roving tabindex)');
assert(/^No repo selected · Control room · /.test(f.stripeNoRepo || ''), 'with no repo, the scope stripe says so');

process.stdout.write('\ntabs switch by click and keyboard, and each sets its colours\n');
eq(f.afterClickSelected, 'brain', 'clicking Brain selects it');
eq(f.afterClick && f.afterClick.surface, '#0a1530', 'the brain tab\'s surface colour is applied');
assert(f.afterClickBrainShown === true && f.afterClickControlShown === false && f.afterClickTopbarShown === false, 'the brain frame shows; today\'s layout and its top bar hide');
assert(f.pttPrevented === true && f.pttLogged === true, 'Ctrl Space presses Dictate (consumed, and it refuses visibly here with no pane)');
assert(/^(Dictation needs a pane|Dictation is unavailable)/.test(f.pttNotice || ''), 'the refusal shows in the notice line on the tab Blue is on, not only in the hidden Logs');
eq(f.pttNoticeAfterRelease, f.pttNotice, 'letting go keeps the refusal (no false "microphone" notice)');
assert(f.rightPrevented === true, 'Right arrow is handled by the tablist');
eq(f.afterRight, 'control', 'Right moves to the control room');
eq(f.focusAfterRight, 'makoTab-control', 'focus follows the selected tab');
eq(f.afterEnd, 'control', 'End selects the last tab, the control room');
eq(f.afterEndRoot && f.afterEndRoot.surface, '#0a0a0b', 'the control room\'s surface colour is applied');
assert(f.aquariumGone === true, '#728: no aquarium tab, frame or tank is in the page by default');
eq(f.afterHome, 'brain', 'Home selects the first tab');
eq(f.afterLeftWrap, 'control', 'Left from the first tab wraps to the last');
assert((f.saves || []).some((s) => s.uiTab === 'brain'), 'the selected tab is saved with the settings');
eq(f.paletteTabCommands, ['Go to Brain', 'Go to Control room'], '#728: Ctrl K offers only the two shown tabs');
eq(f.aquariumLog, [], '#728: the hidden aquarium does not start, so nothing of it is in Logs');
eq(f.falseFlagLogged, false, '#728: a hand-set "uiShowAquarium": false hides the tab with no "not recognised" line');
eq(f.fontsLoaded, [1, 1], 'Inter and Cascadia Code load from the app (shipped, not fetched)');
assert(/^"?Mako Inter"?/.test(f.bodyFont || ''), 'the three-tab layout uses Inter');
assert(f.permissionBorder === true, 'the shared In-focus card renders a permission prompt as a red card');
assert(f.permissionAllowDisabled === true, 'an unwired card action is disabled in the real page');
eq(f.focusRing, { id: 'makoTab-brain', style: 'solid', width: '2px', color: 'rgb(169, 188, 255)' }, 'a real arrow key moves on (from the control room it wraps to the brain tab), which shows the 2 px focus ring in its tab\'s focus colour');
eq(f.ptyStart, 0, 'no PTY started');

process.stdout.write('\nCtrl K palette\n');
const p = S.palette || {};
eq(p.rememberedTab, 'brain', 'a remembered tab is restored after a restart');
assert(p.ctrlKPrevented === true && p.paletteShown === true, 'Ctrl K opens the palette and is consumed');
eq(p.focusInInput, 'makoPaletteInput', 'focus moves into the palette');
eq(p.inputRole, 'combobox', 'the palette input is a combobox');
eq(p.dialogModal, 'true', 'the palette is a modal dialog');
assert((p.allOptions || []).length >= 9, 'the palette lists the tabs, Settings, the layout switch and today\'s views');
eq(p.activeDescendant, 'makoPaletteOpt-0', 'the first option is active');
assert(p.escPrevented === true && p.paletteShownAfterEsc === false, 'Esc closes the palette and is consumed');
eq(p.focusAfterEsc, 'makoTab-brain', 'focus goes back where it was');
assert(p.ctrlShiftKPrevented === false && p.paletteAfterCtrlShiftK === false, 'Ctrl Shift K is left to the terminal');
eq(p.filtered, ['Go to Aquarium'], 'typing filters the list');
assert(p.afterEnterTab === 'aquarium' && p.afterEnterPalette === false, 'Enter runs the command and closes the palette');
assert(p.noMatchShown === true, 'no match shows a visible line');
eq(p.activeAfterDown, 'makoPaletteOpt-1', 'Down moves the active option');
eq(p.activeAfterUpWrap, 'makoPaletteOpt-2', 'Up wraps from the first option to the last');
assert(p.tabTrapped === true, 'Tab stays inside the palette dialog');
assert(p.tabsWired === true && p.afterLogsTab === 'control' && p.logsPaneActive === true, '"Open Logs" goes to the control room and opens its Logs view');
assert(/^AgentCommandCenter · Control room · /.test(p.stripeRepo || ''), 'the scope stripe names the repo in use and the tab');
eq(p.repoOption, ['Repo: <img src=x onerror=window.__pwned=1>'], 'repos are palette commands, their names shown as text');
assert(p.repoOptionNoMarkup === true, 'a repo name is never parsed as markup in the palette');
assert(/^<img src=x onerror=window.__pwned=1> · Control room · /.test(p.stripeAfterRepo || '') && p.stripeNoMarkup === true, 'a palette repo command switches the repo and the stripe, as text');
assert(p.railShown === true, 'the emblem rail shows in the three-tab layout');
eq(p.emblemLetters, ['A', 'I'], 'one emblem per repo, with its letter');
eq(p.emblemCurrent, ['false', 'true'], 'the repo in use is marked current');
assert(/^AgentCommandCenter · /.test(p.stripeAfterEmblem || '') && JSON.stringify(p.emblemCurrentAfter) === '["true","false"]', 'clicking an emblem switches the repo');
assert(p.railNoMarkup === true, 'a hostile repo name never becomes markup in the rail');
assert(p.railShownOld === false, 'the old layout has no rail');
eq(p.agentOptions, ['Agent: agent/search-bar'], 'agents of the repo in use are palette commands');
assert(p.agentsViewActive === true && p.agentCardFocused === true, 'an agent command opens the Agents view with its card focused');
assert(p.sidebarInBrain === true && p.sidebarInAquarium === true, 'the sidebar frame shows on the brain and aquarium tabs');
eq(p.sidebarItems, ['Library and Video Scout', 'Quick Links', 'Logs', 'Settings'], 'its "Everything else" section');
assert(p.sidebarLogs === true, 'a sidebar item goes to that view in the control room');
assert(p.sidebarHiddenOnControl === true, 'the control room keeps today\'s sidebar (the shell\'s is not shown there)');
assert(p.themeOnSettings === true && p.folderOnSettings === true, 'today\'s settings (theme, projects folder) are on the Settings page');
eq(p.themeApplied, 'nord', 'the theme picked on the Settings page applies');
assert(p.oldLayoutLogsLeavesSettings === true, 'in the old layout, a palette command leaves the Settings page first');
eq(p.ptyStart, 0, 'no PTY started');

process.stdout.write('\nSettings page and the old layout\n');
const s = S.settings || {};
eq(s.parkedTab, 'control', '#728: a remembered aquarium tab opens the control room while the tab is hidden');
assert(s.parkedLogged === true, 'and Logs says the aquarium tab is hidden until 1.2');
assert(s.parkedRefusalLogged === true, 'and a refused setTab says the tab is hidden, not unknown');
assert(s.badFlagLogged === true, 'a stored uiShowAquarium that is not true is reported, and the tab stays hidden');
eq(s.parkedSetTab, false, 'and the aquarium tab can\'t be selected');
assert(s.view === 'settings' && s.settingsShown === true && s.controlShownInSettings === false, 'the Settings page opens in place of the tab');
eq(s.focusInSettings, 'makoSettingsTitle', 'focus moves to the Settings title');
eq(s.sections, ['Layout', 'Today\'s settings', 'Shortcuts', 'Shark', 'Quiet hours', 'Repos and emblems', 'Voice', 'Keys', 'Safe phrase'], 'the Settings page has its sections');
eq(s.shortcutRows, 9, 'the Shortcuts section shows the one shortcut list (S19 added F8; S73 the rail favourite keys)');
eq(s.sharkRates, ['30', '60', '120', '144', 'max', 'auto'], 'S81: the Shark section offers the shark clock\'s frame rates');
eq(s.sharkRate, '30', 'nothing saved: 30 fps');
eq(s.sharkColours, [['dusk', false], ['duskneb', false], ['orion', false], ['carina', false], ['helix', false], ['veil', false], ['pillars', false], ['rosette', false]], 'the colour family\'s eight looks are all choices now, none disabled');
eq(s.sharkColour, 'dusk', 'nothing saved: Dusk is chosen');
eq(s.sharkRateAfter, '60', 'choosing 60 fps takes it');
assert(/brain tab next starts it/.test(s.sharkStatus || ''), 'with the shark not started yet, it says when the shark takes it, never silent');
assert((s.saves || []).some((x) => x.uiSharkFrameRate === '60'), 'the frame rate is saved with the settings');
eq(s.sharkRefused, false, 'a rate not on the list is refused');
eq(s.sharkRateAfterRefusal, ['60', '60'], 'and the rate and the select stay as they were');
assert(/^Not changed/.test(s.sharkRefusedStatus || ''), 'and it says so');
eq(s.glowBefore, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 }, 'nothing saved: Dusk\'s glow at 100%');
eq(s.glowInputs, ['#ffb04a', '#ff5a6a', '100'], 'the glow\'s colour and strength controls show it');
eq(s.glowDragText, '0% (hidden)', 'dragging the strength to 0 says the glow is hidden');
eq(s.glowAfter, { hot: '#40a8ff', deep: '#ff5a6a', strength: 0 }, 'the strength and the centre colour are taken from the real inputs');
eq((s.saves || []).filter((x) => x.uiSharkGlow).map((x) => x.uiSharkGlow).slice(0, 3), [
  { hot: '#ffb04a', deep: '#ff5a6a', strength: 0 }, { hot: '#40a8ff', deep: '#ff5a6a', strength: 0 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 },
], 'each finished change and the reset are saved; a drag step (input) and a refused glow are not');
eq((s.saves || []).filter((x) => x.uiSharkGlow).map((x) => x.uiSharkGlow).slice(3), [
  { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 }, { hot: '#ffd1e8', deep: '#ff3fa4', strength: 40 }, { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 },
], 'S81: then the look pick (with its glow), a strength change and the reset to Orion\'s glow; the refused look saves nothing');
assert(/brain tab next starts it/.test(s.glowStatus || ''), 'with the shark not started yet, it says when the shark takes the glow');
eq(s.glowRefused, false, 'a strength past 200% is refused');
eq(s.glowAfterRefusal, [0, '0'], 'and the strength and the range stay as they were');
eq(s.glowAfterReset, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 }, 'Reset the glow puts back Dusk\'s');
eq(s.lookAfter, ['orion', { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 }, 'orion'], 'S81: picking Orion in the real list sets the look and puts the glow to Orion\'s own');
eq(s.lookGlowInputs, ['#ffd1e8', '#ff3fa4', '100'], 'and the glow controls show Orion\'s glow');
assert(/brain tab next starts it/.test(s.lookStatus || ''), 'with the shark not started yet, it says when the shark takes the look');
assert((s.saves || []).some((x) => x.uiSharkLook === 'orion' && x.uiSharkGlow && x.uiSharkGlow.hot === '#ffd1e8' && x.uiSharkGlow.strength === 100), 'the look is saved with its own glow');
eq(s.lookGlowAfterReset, { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 }, 'Reset the glow then puts back Orion\'s glow, not Dusk\'s');
eq(s.lookRefused, false, 'a look not in the list is refused');
eq(s.lookAfterRefusal, ['orion', 'orion'], 'and the look and the list stay as they were');
assert(s.escPrevented === true && s.viewAfterEsc === 'tab', 'Esc closes the Settings page');
eq(s.focusAfterEsc, 'makoTab-control', 'focus goes back to the selected tab');
eq(s.layoutAfterSwitch, 'old', '"Use the old layout" switches at once');
assert(/Saving…$/.test(s.statusText || ''), 'the switch says "Saving…" until main answers');
assert(s.headerShownOld === false && s.controlShownOld === true && s.topbarShownOld === true, 'the old layout shows today\'s app with no tab bar');
eq(s.tabAttrOld, null, 'the old layout keeps its own themes (no tab colour set)');
assert((s.saves || []).some((x) => x.uiLayout === 'old'), 'the layout choice is saved with the settings');

process.stdout.write('\nafter a restart with the old layout saved\n');
const r = S.restartOld || {};
eq(r.root && r.root.layout, 'old', 'the old layout comes back');
assert(r.headerShown === false && r.controlShown === true && r.brainShown === false && r.terminalsTabShown === true, 'today\'s app, unchanged, with no tab bar');
assert(r.paletteShown === true && r.offersTabs === true, 'Ctrl K still works and offers the three-tab layout');
assert(r.settingsFromTopbar === true && r.boxChecked === true, 'the top bar\'s Settings button opens the page, with the switch on');

process.stdout.write('\ntop bar: the build mode button at 1280, 1306 and 1600 wide, usage at 95%\n');
{
  const sizes = (S.buildModeWidth && S.buildModeWidth.sizes) || [];
  eq(sizes.map((x) => `${x.width}:${x.mode}`), ['1280:full_tilt', '1280:off', '1280:full_tilt_next', '1306:full_tilt', '1306:off', '1306:full_tilt_next', '1600:full_tilt', '1600:off', '1600:full_tilt_next'], 'each width is checked with full tilt, off, and full tilt ending next year (the label with its year)');
  for (const x of sizes) {
    const at = `${x.width} wide (inner ${x.innerWidth}), ${x.mode}`;
    assert(x.innerWidth === x.width, `${at}: the window is that wide inside`);
    assert(x.textOk === true && x.warnOk === true, `${at}: the button reads "${x.text}" and the usage chip shows its 90% warning`);
    assert(x.lines === 1 && x.clipped === false, `${at}: the label stays on one line, uncut (lines ${x.lines}, height ${x.height})`);
    assert(x.inside === true, `${at}: the button stays inside the top bar, top, bottom and right`);
  }
  const d = (S.buildModeWidth && S.buildModeWidth.dialog) || {};
  assert(d.steadyEnds === false && d.fullEnds === true, `the date box hides for steady and shows for full tilt (steady ${d.steadyEnds}, full tilt ${d.fullEnds})`);
  assert(d.byHandShown === true && d.byHand === 'Mako main applies this by hand for now; the cloud workers keep running until it does.', 'the dialog says Mako main applies the mode by hand for now');
}

process.stdout.write('\ntop bar: usage chip, quiet hours and Pause all\n');
const b = S.topBar || {};
assert(b.pausedRestored === true && /^Paused since .+\.Resume all$/.test(b.pausedText || ''), 'a saved Pause all comes back after a restart, with Resume all');
assert(b.quietBadStoredOff === true && b.quietBadLogged === true, 'an unreadable saved quiet state is off and reported');
eq(b.usageOnTab, { brain: true, control: true, aquarium: true }, 'the usage chip shows in the shell\'s top bar on every tab');
eq(b.pausedOnTab, { brain: true, control: true, aquarium: true }, 'the paused banner shows on every tab');
assert(b.quietDisabled === false, 'the Quiet hours switch is turned on once Mako has started (worker D item 3b)');
assert(b.pauseDisabled === false, 'S19: the Pause all switch is on, now that it has its effect');
eq(b.quietOnTab, { brain: true, control: true, aquarium: true }, 'the quiet-hours banner shows on every tab');
assert(/^Quiet hours since .+\. Agents keep working\.End now$/.test(b.quietText || ''), 'the quiet banner has End now');
eq(b.rootQuiet, 'on', 'the one quiet state is on the app root for every alert and voice path to read');
assert(b.enableUnknown === false && b.enableQuiet === true, 'only known switches can be enabled');
assert(b.quietAfterToggle === null && b.quietPressed === 'true', 'an enabled switch toggles by click (on to off, then on again)');
assert(b.pausedInOld === true && b.quietInOld === true, 'both banners show in the old layout too');
assert(b.usageInOldTopbar === true && b.usageBeforeTheme === 'theme-picker', 'the usage chip goes back to its old place in the old top bar');
assert(b.pausedAfterSyntheticResume === true && b.syntheticResumeLogged === true, '#834: Resume all from page code (el.click()) is refused, logged, and the pause stays (got ' + JSON.stringify([b.pausedAfterSyntheticResume, b.syntheticResumeLogged]) + ')');
assert(b.quietAfterEnd === false && b.pausedAfterResume === false, 'End now and Blue\'s own click on Resume all clear the banners');
const qf = b.quietSaveFail || {};
assert(qf.back === true && qf.quietSince === null && qf.noticeShown === true && /^Quiet hours not turned on: the settings file could not be written/.test(qf.notice || '') && qf.logged === true,
  'a Quiet hours click whose save fails goes back to off, says so on screen and in Logs (got ' + JSON.stringify(qf) + ')');
assert((b.saves || []).some((x) => x.uiQuietSince === null) && (b.saves || []).some((x) => x.uiPausedSince === null), 'both states are saved with the settings');

process.stdout.write('\na shell that can\'t start refuses visibly and leaves the old layout untouched\n');
const X = S.refusal || {};
for (const [k, why] of [['mount', 'mount-missing'], ['tokens', 'tokens-missing'], ['control', 'control-panel-missing'], ['render', 'render-failed'], ['renderHidden', 'render-failed']]) {
  const x = X[k] || {};
  assert((x.line || '').includes(`(${why}`) && /the old layout stays$/.test(x.line || ''), `${k}: the Logs tab says "${why}" and that the old layout stays`);
  assert(x.headerShown === false && x.controlShown === true && x.topbarShown === true && x.railShown === false, `${k}: today's app with its top bar; no tab bar, no rail`);
  eq(x.framesInPage, 0, `${k}: no brain or aquarium frame was left in the page`);
  eq(x.rootAttrs, [], `${k}: no tab-layout marker on the root`);
  assert(x.ctrlKPrevented === false && x.paletteInPage === false, `${k}: Ctrl K is left alone and no palette exists`);
  assert(x.settingsRefusalLogged === true && x.logsOpened === true, `${k}: the Settings button says Settings is unavailable and opens Logs`);
}

process.stdout.write('\na layout switch that can\'t be saved says so\n');
const sf = S.saveFails || {};
assert(/Saving…$/.test(sf.first || ''), 'the line says "Saving…" until main answers');
assert(/Not saved \(save-failed\)/.test(sf.final || '') && !/Saved;/.test(sf.final || ''), 'a failed save says "Not saved", never "Saved"');
assert(sf.logged === true, 'and the Logs tab says which setting failed');

process.stdout.write('\nS19: the "Needs you" strip and the F8 jump key\n');
const ny = S.needsYou || {};
assert(ny.hiddenAtStart === true, 'hidden while nothing waits');
assert(ny.firstLanded === true, 'the first pane-status view reached the renderer');
assert(ny.shown === true, 'shown once a pane needs you');
eq(ny.chipsAfterStale, 2, 'a waiting pane whose status only aged out (stale) keeps its chip');
eq(ny.chips, ['pty1', 'pty2'], 'one chip per waiting pane, oldest first; a working pane gets none');
eq(ny.title, 'Needs you (2)', 'the title counts them');
eq(ny.region, 'region|Needs you', 'the strip is a labelled region');
assert(ny.f8Consumed === true, 'F8 is consumed, so the terminal never sees it');
assert(ny.ctrlF8Consumed === false, 'Ctrl F8 is left alone');
assert(ny.f8Logged === true, 'a pane that cannot be focused is logged, never silent');
eq(ny.afterWorking, ['pty2'], 'a pane working again leaves the strip');
assert(ny.hiddenAtEnd === true, 'an exited pane leaves it too, and the strip hides');
eq(ny.ptyStart, 0, 'no PTY started');
assert(ny.cheatButton === true, 'S19: the cheat sheet\'s "?" button is in the control room');
assert(ny.cheatOpen === true, 'it opens the cheat sheet');
eq(ny.cheatRows, 9, 'which lists S66\'s one shortcut list');
assert(ny.cheatHasF8 === true, 'including F8');
eq(ny.cheatFocus, 'makoCheatSheetClose', 'focus moves into the sheet');
assert(ny.cheatClosed === true && ny.cheatFocusBack === true, 'closing it gives focus back to the "?" button');

process.stdout.write('\nS19: what Pause all does to the panes (counted at the IPC boundary)\n');
const pa = S.pauseAll || {};
assert(pa.pauseEnabled === true, 'the Pause all button is enabled');
eq(pa.started, 2, 'two panes started');
eq(pa.headerTags, [], 'S19: a plain shell pane carries no branch or authority tag; S96: and no apps tag (Mako turns nothing off in a shell)');
eq(pa.escWrites, [[pa.working, '\u001b']], 'Pause all sends exactly one Esc, to the working pane only');
eq(pa.otherWrites, 0, 'and writes nothing else');
eq(pa.kills, [], 'nothing is killed');
eq([pa.syntheticPauseWrites, pa.syntheticPauseBanner, pa.syntheticPauseLogged], [0, false, true], '#834: Pause all from page code (el.click()) sends no Esc, does not pause, and logs its refusal');
assert(pa.banner === true, 'the "Paused since" banner shows');
assert(pa.logged === true, 'Logs says what was sent and that nothing was killed');
assert(pa.waitingLogged === true, 'and names the pane it left alone because it waits on Blue');
eq(pa.startedWhilePaused, 0, 'no new pane starts while paused');
eq(pa.reservedWhilePaused, 0, 'and no pane id is reserved: the refusal comes before the reservation');
assert(pa.refusalLogged === true, 'and the refusal is in Logs');
eq(pa.writesOnResume, 0, 'Resume all sends nothing');
assert(pa.bannerAfterResume === false, 'and the banner goes');
eq([pa.keyboardPaused, pa.keyboardResumed, pa.keyboardRefusals], [true, true, 0], '#834: Enter on the focused Pause all, then on Resume all, still pauses and resumes, with no refusal');
const typedOne = [[pa.waiting, '1']];
eq([pa.stillAsking && pa.stillAsking.typed, pa.stillAsking && pa.stillAsking.escs], [typedOne, [[pa.working, '\u001b']]], 'issue #1153: a pane whose question is still on its screen gets no Esc, whatever Blue typed');
eq([pa.ranOn && pa.ranOn.typed, pa.ranOn && pa.ranOn.escs], [typedOne, [[pa.working, '\u001b'], [pa.waiting, '\u001b']]], 'issue #1153: once Blue has answered and the question is gone, the pane runs on, so it gets one Esc too');
eq(pa.composerClicks, [true, false, true, false], 'S80 part 3: each Pause all and Resume all click is passed on to the Composer once');
eq([pa.composerBanner, pa.composerSince], [true, '2026-12-28T08:30:00Z'], 'a pause the Composer makes shows the banner, with the Composer\'s own time');
eq(pa.composerWrites, [[pa.working, '\u001b']], 'and sends one Esc to Blue\'s working pane');
assert(pa.composerStuck === true, 'a Composer that will not resume puts the banner back and says so');
eq([pa.composerResumed, pa.composerCalls], [true, [false, false]], 'and Resume all lifts it, with no pause told back');
eq([pa.panel && pa.panel.state, pa.panel && pa.panel.hasInterrupt], ['working', true], 'S19: selecting a working pane puts its In-focus card in the right panel');
assert(pa.panel && pa.panel.shown === pa.panel.wide, `the panel shows on a window at least 1280 px wide, and is hidden on a narrower one (wide: ${pa.panel && pa.panel.wide}, shown: ${pa.panel && pa.panel.shown})`);
eq(pa.interruptSyntheticWrites, [], 'a click from page code (isTrusted false) sends no Esc (#827 item 6)');
assert(pa.interruptSyntheticLogged === true, 'and its refusal (not-blue-click) is in Logs');
eq(pa.interruptWrites, [[pa.working, '\u001b']], 'Blue\'s own click on Interrupt sends exactly one Esc, to that pane');
eq(pa.interruptKills, [], 'and kills nothing');
eq(pa.stallTag, ['stalled · 5 failed tries|status'], 'S19: five failed turns put "stalled" in that pane\'s real header');

const co = S.composerPausedOpen || {};
eq([co.banner, co.calls, co.writes], [true, [], []], 'S80 part 3: Mako opened with the Composer paused shows the banner and why, sends no Esc and tells nothing back');
eq(co.told, [true], 'and a saved pause the Composer does not know is passed on to it');

process.stdout.write('\nS19: a restored pause and the Resume offer\n');
const pr = S.pausedResume || {};
assert(pr.restoredLogged === true, 'a pause restored at startup sends nothing, and says so');
assert(pr.refusedResume === true && pr.refusedFresh === true, 'Resume and Start fresh are refused while paused, visibly');
eq(pr.ptyStart, 0, 'no pane starts');
eq(pr.reserves, 0, 'and no pane id is reserved');
eq(pr.dismissed, [], 'and the session is not dismissed');
eq(pr.rowsLeft, 1, 'so it stays on offer for after Resume all');

process.stdout.write('\na selected repository write failure leaves launch controls usable\n');
const startup = S.startupSaveFails || {};
assert(startup.wiredWhileSaving === true, 'launch controls are wired while the startup write is pending');
assert(startup.visible === true && startup.persistsAcrossTabs === true, 'the selected repository write failure stays visible across tabs');
eq(startup.terminals, ['/projects/startup'], 'Open Terminal still invokes main with the selected repository');

process.stdout.write('\nfailed theme and speech preference writes are visible\n');
const preferences = S.preferenceSaves || {};
assert(/theme/i.test(preferences.settingsError || ''), 'the theme write failure is visible from Settings');
assert(['theme', 'voice', 'speed'].every((word) => (preferences.failures || '').toLowerCase().includes(word)),
  'each failed preference is named and stays visible alongside the others');
assert(preferences.logged === true, 'the Logs tab names each failed preference and why it failed');
eq(preferences.applied, { theme: 'nord', voice: 'test-voice', speed: 1.25 }, 'the preferences still take effect for this session');
assert(preferences.toolbarTheme === 'dracula' && (preferences.saves || []).some((p) => p.theme === 'dracula'),
  'the toolbar theme change also persists through main');
assert(!/theme/i.test(preferences.afterThemeRetry || '') && /voice/i.test(preferences.afterThemeRetry || '') &&
  /speed/i.test(preferences.afterThemeRetry || ''), 'a successful save clears only its own failure');

process.stdout.write('\nagent surfaces show linked worktrees regardless of branch\n');
const checkout = S.primaryCheckout || {};
for (const [surface, rows] of [['list', checkout.list], ['grid', checkout.grid]]) {
  eq(rows, ['/projects/selected-agent', '/projects/selected-detached'],
    surface + ' excludes the primary checkout on master and includes the main and detached linked worktrees');
}

process.stdout.write('\nnothing reached the network, and no renderer errors\n');
eq(report.remote, [], 'no remote request');
eq(report.consoleErrors, [], 'no console errors');

process.stdout.write(`\nshell-nav-app-integration: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
