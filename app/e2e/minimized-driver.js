'use strict';
// S74: the inside half of app/e2e/minimized.js. Electron loads it with `-r`, after isolated-profile.js and
// before main.js, so it works Mako from its own main process.
//
// Why not Playwright, as the other checks do: it turns Chromium's slowing-down of hidden windows off by
// switches, and holds the page "shown" for as long as it is attached (both seen here, Electron 42.11.16
// with playwright-core), so with it a minimized Mako is never really minimized. This file attaches
// nothing to the page. Clicks are real input events sent to the window; the page is only read.
//
// It prints one line per check, `MAKO-AWAY {json}`, and quits. minimized.js judges them.

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Notification } = require('electron');
const { QUESTION, BURST_LINES } = require('./stubs/away-stub.js');

// This copy sets pane status up, which writes Claude Code's settings: never in a real profile.
const root = path.dirname(process.env.MAKO_E2E_APPDATA);
for (const name of ['appData', 'userData', 'home']) {
  if (!path.resolve(app.getPath(name)).startsWith(root + path.sep)) throw new Error(`minimized-driver: ${name} is outside this run's own folder`);
}

const AWAY_MS = 10000;
const MINUTE_MS = 150000;
const STEP_MS = 20000;
const BEHIND_STEPS = 10; // two seconds of the stand-in's work
const GROWN_STEPS = 20; // four seconds of it, of the ten or more that pass
const KEPT_LINES = 1000; // the burst's last lines, well inside a pane's 5,000
const BACK_MS = 5000;
const planted = process.env.MAKO_E2E_AWAY_PLANTED === '1';
const windows = process.platform === 'win32';
const log = process.env.MAKO_E2E_CLAUDE_LOG;

const say = (o) => process.stdout.write(`MAKO-AWAY ${JSON.stringify(o)}\n`);
const check = (id, label, ok, detail) => { say({ id, label, ok: !!ok, detail: ok ? '' : String(detail).slice(0, 300) }); return !!ok; };
const note = (text) => say({ note: text });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = STEP_MS) {
  const end = Date.now() + ms;
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(100);
  return v;
}

// What Mako asked Windows to show Blue.
const alerts = [];
const show = Notification.prototype.show;
Notification.prototype.show = function shown() { alerts.push({ toast: this.title, at: Date.now() }); return show.call(this); };

// What main sent each pane: its newest text (more than KEPT_LINES of the burst), and the last step in it.
const sent = new Map();
function watch(win) {
  const wc = win.webContents;
  const send = wc.send;
  wc.send = (channel, ...args) => {
    if (channel === 'pty-data') {
      const { id, data } = args[0];
      const p = sent.get(id) || { text: '', tail: '', step: 0 };
      p.text = (p.text + data).slice(-300000);
      p.tail = p.text.slice(-4000 - data.length);
      for (const m of p.tail.matchAll(/step (\d+) of the made-up work/g)) p.step = Math.max(p.step, Number(m[1]));
      sent.set(id, p);
    }
    return send.call(wc, channel, ...args);
  };
  const overlay = win.setOverlayIcon;
  win.setOverlayIcon = (icon, text) => { alerts.push({ dot: icon ? text : null, at: Date.now() }); return overlay.call(win, icon, text); };
}

/** What the stand-in says of its own hook, so a missing alert isn't taken for Mako's fault. */
function hookReport() {
  try { return `the stand-in's own report of its hook: ${fs.readFileSync(`${log}.events.jsonl`, 'utf8').trim().split('\n').join(' ')}`; }
  catch (e) { return `the stand-in left no report of its hook (${e.code})`; }
}

async function drive(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const click = async (selector, index = 0) => {
    const at = await until(() => js(`(() => { const e = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!e) return null;
      e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
      const top = document.elementFromPoint(x, y); return r.width && top && (e === top || e.contains(top)) ? { x, y } : null; })()`));
    if (!at) throw new Error(`nothing to click at ${selector}`);
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...at });
  };
  // The last step each pane holds, read from the terminal itself.
  const held = () => js(`Object.fromEntries([...terms].map(([id, t]) => { const b = t.term.buffer.active; let n = 0;
    for (let i = b.length - 1; i >= Math.max(0, b.length - 80) && !n; i -= 1) { const m = /step (\\d+) of/.exec(b.getLine(i).translateToString(true)); if (m) n = Number(m[1]); }
    return [id, n]; }))`);
  // How many steps the panes are behind what main has sent them, the worst one.
  const behind = async () => { const h = await held(); return Math.max(...[...sent].map(([id, p]) => p.step - (h[id] || 0))); };

  if (!await until(() => js('/^Mako( \\S+)? · (?!build unknown)\\S/.test(document.title)'), 60000)) throw new Error('Mako did not start');
  if (windows) {
    await click('.tab[data-tab="terminals"]');
    await click('#paneStatusHost .pane-status-setup-action');
    if (!await until(() => js('!!document.querySelector("#paneStatusHost .ps-setup-on")'), 30000)) throw new Error('pane status could not be set up');
  }
  for (let i = 0; i < 2; i += 1) {
    await click('.tab[data-tab="agents"]');
    if (!await until(() => js('document.querySelectorAll("#agentGrid [data-act=claude]").length === 2'))) throw new Error('the two agents are not listed');
    await click('#agentGrid [data-act=claude]', i);
    if (!await until(() => sent.size === i + 1 && [...sent.values()].every((p) => p.step > 3))) throw new Error(`agent ${i + 1} did not start printing`);
  }
  await click('#makoTab-brain');
  if (planted) {
    // The kind of fault this is for: a pane's output handed on with the next frame, and a hidden page draws none.
    await js(`for (const t of terms.values()) { const write = t.term.write.bind(t.term); const late = [];
      const frame = () => { for (const args of late.splice(0)) write(...args); requestAnimationFrame(frame); }; frame(); t.term.write = (...args) => { late.push(args); }; } 1`);
  }
  await js('window.awayTicks = 0; setInterval(() => { window.awayTicks += 1; }, 100); 1');
  await sleep(1000);
  const awake = await js('window.awayTicks');
  check('awake', '0: and its timers run at their normal pace', awake >= 5, `${awake} runs in a second`);
  check('before', '0: while Mako is on screen, both panes keep up with their agents', await behind() <= BEHIND_STEPS, await behind());

  // ---- 1. minimized, and really slowed ----
  const steps = new Map([...sent].map(([id, p]) => [id, p.step]));
  if (windows) win.minimize(); else win.hide(); // the machine this was written on has no window manager
  if (!check('hidden', '1: a minimized Mako\'s page is really hidden', await until(() => js('document.hidden'), 5000), 'document.hidden stayed false')) return;
  const ticks = await js('window.awayTicks');
  await sleep(AWAY_MS);
  const ran = await js('window.awayTicks') - ticks;
  if (!check('slowed', '1: and its timers are slowed, as Chromium does to a hidden page (a 100 ms timer runs about once a second)', ran >= 1 && ran <= 15, `${ran} runs in ${AWAY_MS / 1000} seconds`)) return;
  if (!planted) {
    // After about a minute it slows them again, to one run a minute (measured in Mako: 60 s). Hours away are this.
    let runs = ran;
    const end = Date.now() + MINUTE_MS;
    while (runs > 1 && Date.now() < end) { const from = await js('window.awayTicks'); await sleep(AWAY_MS); runs = await js('window.awayTicks') - from; }
    if (!check('minute', '1: and later to about one a minute, as when Blue is away for hours', runs <= 1, `still ${runs} runs in ${AWAY_MS / 1000} seconds`)) return;
  }

  // ---- 2. the agents go on, and their output goes into the panes ----
  const late = await behind();
  const grew = [...sent].map(([id, p]) => p.step - steps.get(id));
  check('flowing', '2: Mako goes on sending every pane its agent\'s output', grew.every((n) => n >= GROWN_STEPS), `steps since it was minimized: ${grew.join(', ')}`);
  check('behind', '2: the panes still hold what their agents print', late <= BEHIND_STEPS, `${late} steps behind`);
  if (planted) return;

  // ---- 3. one agent asks ----
  if (windows) {
    const asked = Date.now();
    fs.writeFileSync(`${log}.ask`, '');
    const got = (pred) => until(() => alerts.find((a) => a.at >= asked && pred(a)), 10000);
    const dot = await got((a) => a.dot === '1 pane needs you');
    const toast = await got((a) => a.toast === 'Mako — Claude needs attention');
    check('dot', '3: an agent that asks puts the red dot on the taskbar within 10 seconds', dot, JSON.stringify(alerts));
    check('toast', '3: and a Windows notification', toast, JSON.stringify(alerts));
    if (!dot || !toast) note(hookReport());
    if (dot && toast) note(`the dot came after ${dot.at - asked} ms, the notification after ${toast.at - asked} ms`);
    check('still', '3: Mako stayed minimized: nothing pulled Blue back', win.isMinimized() && await js('document.hidden'), 'the window came back by itself');
  }

  // ---- 4. a lot of output at once, then Blue comes back ----
  fs.writeFileSync(`${log}.burst`, '');
  // Main has sent the whole burst once a step follows it: the stand-in prints none while it lasts.
  if (!await until(() => [...sent.values()].some((p) => /made-up build line \d+ x+[^]*step \d+ of the made-up work/.test(p.tail)))) throw new Error('the burst did not end');
  note(`after a burst of output, still minimized: ${await behind()} steps behind`);
  const back = Date.now();
  if (windows) win.restore(); else win.show();
  const caught = await until(async () => await behind() <= 1, BACK_MS);
  check('back', `4: when Blue comes back, every pane is up to date within ${BACK_MS / 1000} seconds, a big burst included`, caught, `${await behind()} steps behind`);
  note(`up to date ${Date.now() - back} ms after coming back`);
  // The burst's end, as main sent it, is all in its pane.
  const numbers = (text) => new Set([...text.matchAll(/made-up build line (\d+)/g)].map((m) => Number(m[1])).filter((n) => n >= BURST_LINES - KEPT_LINES));
  const wanted = numbers([...sent.values()].map((p) => p.text).join('\n'));
  const there = numbers(await js(`[...terms.values()].map((t) => { const b = t.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i += 1) s += b.getLine(i).translateToString(true) + '\\n'; return s; }).join('')`));
  const lost = [...wanted].filter((n) => !there.has(n));
  check('kept', '4: and the end of the burst is all there', wanted.has(BURST_LINES - 1) && !lost.length, `${wanted.size} of its last ${KEPT_LINES} lines were sent, ${lost.length} are missing, first ${lost[0]}`);
  const lines = await js('[...terms.values()].map((t) => t.term.buffer.active.length)');
  check('bounded', '4: and no pane holds more than its 5,000 lines and a screen', lines.every((n) => n < 5200), lines.join());
  if (windows) {
    const card = await until(() => js(`(document.querySelector('#makoPanel-brain .mk-card[data-kind="question"] .mk-question') || {}).textContent || ''`), BACK_MS);
    if (!check('card', '4: the brain tab shows the question that waits', card === QUESTION, card || 'no card')) note(hookReport());
  }
}

app.on('browser-window-created', (_event, win) => {
  if (BrowserWindow.getAllWindows().length > 1) return;
  watch(win);
  win.webContents.once('did-finish-load', () => {
    drive(win).catch((e) => check('driver', 'the check itself ran to its end', false, (e && e.message) || e)).then(async () => {
      if (process.env.MAKO_E2E_AWAY_PICTURE) {
        try { fs.writeFileSync(process.env.MAKO_E2E_AWAY_PICTURE, (await Promise.race([win.webContents.capturePage(), sleep(5000).then(() => { throw new Error('not drawn within 5 seconds'); })])).toPNG()); } catch (e) { note(`no picture: ${e.message}`); }
      }
      say({ done: true });
      app.quit();
    });
  });
});
