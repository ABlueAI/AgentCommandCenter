'use strict';
// The brain tab's stage in real Electron with the real stylesheet: when does a red node pulse
// (docs/COMPOSER-V1.md V7)? The browser itself is asked which animations run (getAnimations).
// Output is one JSON line on stdout; red-node-pulse.test.js reads it. RED_PULSE_SHOTS=<folder>
// also saves two pictures there.

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-red-pulse-'));
app.setPath('userData', path.join(dir, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const shots = process.env.RED_PULSE_SHOTS;

// In the page: a stage on a clock the test moves, so nothing depends on how fast the machine is.
// Each animation is paused once read; its currentTime is how far into the pulse the node was drawn.
function setUp() {
  window.ccUiTokens.applyTabTokens(document.documentElement, 'brain');
  let t = Date.now();
  const stage = window.ccBrainStage.createBrainStage({
    doc: document, host: document.getElementById('host'), inFocus: window.ccInFocusCard,
    onKeys: () => ({ ok: true }), onOpenPane: () => {}, now: () => t,
  });
  const inputs = (states) => Object.entries(states).map(([id, status]) => ({ id, title: `Task ${id}`, repo: 'alpha', role: 'builder', status, statusSince: t, lastOutputAt: t }));
  window.__p = {
    after: (ms) => { t += ms; },
    show: (states) => stage.update(inputs(states)),
    showOffScreen: (states) => stage.update(inputs(states), { onScreen: false }),
    hidden: (states) => stage.noteActivity(inputs(states)),
    click: (sel) => document.querySelector(sel).click(),
    // Milliseconds into its pulse each node was drawn (null: no pulse).
    read: () => Object.fromEntries([...document.querySelectorAll('.mk-node')].map((n) => {
      const a = n.getAnimations().find((x) => x.animationName === 'mk-node-pulse');
      if (!a) return [n.getAttribute('data-task') || n.getAttribute('data-group'), null];
      a.pause();
      a.currentTime = 0;
      const timing = a.effect.getComputedTiming();
      return [n.getAttribute('data-task') || n.getAttribute('data-group'), Math.round(timing.progress * timing.duration)];
    })),
    timing: () => { const x = document.querySelector('.mk-node-pulse').getAnimations()[0].effect.getTiming(); return { duration: x.duration, iterations: x.iterations, says: window.ccBrainStage.PULSE_MS }; },
  };
  return true;
}

// Whatever this machine asks for (Windows CI asks for less motion), the page gets the value named here.
function motion(win, value) {
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  return dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
}

const A = 'working';
const RED = 'attention';
async function measure(page, win) {
  const out = {};
  const step = async (name, code) => { out[name] = await page(`(() => { const p = window.__p; ${code}; return p.read(); })()`); };
  await step('working', `p.show({ a: '${A}', b: '${A}' })`);
  await step('turnsRed', `p.after(5000); p.show({ a: '${RED}', b: '${A}' })`);
  out.timing = await page('window.__p.timing()');
  await step('redrawnMidway', `p.after(400); p.show({ a: '${RED}', b: '${A}' })`);
  await step('clickedMidway', `p.after(300); p.click('[data-task="b"]')`);
  await step('afterIt', `p.after(600); p.show({ a: '${RED}', b: '${A}' })`);
  await step('stillRedLater', `p.after(60000); p.show({ a: '${RED}', b: '${A}' })`);
  await step('answered', `p.after(5000); p.show({ a: '${A}', b: '${A}' })`);
  await step('asksAgain', `p.after(5000); p.show({ a: '${RED}', b: '${A}' })`);
  // Another tab is on screen: the panes are only noted, nothing is drawn.
  await step('redWhileAway', `p.after(5000); p.hidden({ a: '${RED}', b: '${RED}' }); p.after(60000); p.show({ a: '${RED}', b: '${RED}' })`);
  await step('newWaitWhileAway', `p.after(5000); p.hidden({ a: '${A}', b: '${RED}' }); p.hidden({ a: '${RED}', b: '${RED}' }); p.after(5000); p.show({ a: '${RED}', b: '${RED}' })`);
  // Off screen the stage is redrawn when a pane opens or closes: that must not use the pulse up.
  await step('redrawnWhileAway', `p.after(5000); p.hidden({ a: '${A}', b: '${A}' }); p.showOffScreen({ a: '${RED}', b: '${A}' })`);
  await step('backAfterThat', `p.after(60000); p.show({ a: '${RED}', b: '${A}' })`);
  // The status can't be read for a while in the middle of a wait.
  await step('statusLost', `p.after(300); p.show({ a: 'unknown', b: '${A}' })`);
  await step('statusBack', `p.after(5000); p.show({ a: '${RED}', b: '${A}' })`);
  // The view paused (its own Pause button): the stage stands still, and pulses after Resume.
  await step('pausedView', `p.after(5000); p.show({ a: '${A}', b: '${A}' }); p.click('#makoStagePause'); p.show({ a: '${RED}', b: '${A}' })`);
  await step('resumedView', `p.after(60000); p.click('#makoStagePause'); p.show({ a: '${RED}', b: '${A}' })`);
  await step('pausedMidway', `p.after(300); p.click('#makoStagePause')`);
  await page(`window.__p.click('#makoStagePause')`);
  // More than 8 tasks fold into one group per repo.
  const many = (red) => JSON.stringify(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`g${i}`, red.includes(i) ? RED : A])));
  await step('foldedWorking', `p.after(5000); p.show(${many([])})`);
  await step('foldedRed', `p.after(5000); p.show(${many([3])})`);
  await step('foldedSecondRed', `p.after(5000); p.show(${many([3, 4])})`);
  await step('fannedOut', `p.after(200); p.click('[data-group]')`);
  await motion(win, 'reduce');
  await step('reducedMotion', `p.show({ y: '${RED}' })`);
  out.reducedDot = await page(`getComputedStyle(document.querySelector('[data-task="y"] .mk-node-dot')).boxShadow !== 'none'`);
  return out;
}

async function pictures(page, win) {
  for (const [name, ms] of [['start', 150], ['after', 1300]]) {
    if (name === 'start') await page(`window.__p.show({ m: '${RED}', n: '${A}' })`);
    const pulsing = await page(`(() => { const p = window.__p; p.after(${ms}); p.show({ m: '${RED}', n: '${A}' }); p.read(); const a = document.getAnimations().find((x) => x.animationName === 'mk-node-pulse'); return !!a; })()`);
    if (pulsing !== (name === 'start')) throw new Error(`picture ${name}: pulsing is ${pulsing}`);
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(path.join(shots, `red-node-pulse-${name}.png`), (await win.webContents.capturePage()).toPNG());
  }
}

function finish(payload) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the profile is still open: a temporary folder stays behind */ }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  app.exit(payload.ok ? 0 : 1);
}

app.whenReady().then(async () => {
  setTimeout(() => finish({ ok: false, fatal: 'over budget' }), 45000);
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?):/.test(d.url) }));
  const win = new BrowserWindow({
    show: !!shots, width: 1160, height: 640,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  const page = (code) => win.webContents.executeJavaScript(code, true);
  try {
    await win.loadFile(path.join(__dirname, 'red-node-pulse-harness.html'));
    await motion(win, 'no-preference');
    await page(`(${setUp})()`);
    if (shots) { await pictures(page, win); finish({ ok: true, out: {} }); return; }
    finish({ ok: true, out: await measure(page, win) });
  } catch (e) { finish({ ok: false, fatal: String((e && e.message) || e).slice(0, 300) }); }
});
