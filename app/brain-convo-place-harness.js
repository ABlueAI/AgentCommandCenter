'use strict';
// Electron main for brain-convo-place.test.js: the brain tab's conversation column (the real
// brain-conversation.js and styles.css, no app, no network) in a real renderer, where scrolling,
// text selection and layout are the browser's own. It prints one JSON line of what it measured.

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, 'renderer', f), 'utf8');

// Runs in the page. Everything it returns was read from the page after the browser laid it out.
async function inPage() {
  const C = window.ccBrainConversation;
  const host = document.getElementById('host');
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))));
  const rec = (seq, from, text) => ({ v: 1, seq, at: new Date(Date.now() - 1000).toISOString(), kind: 'message', from, text: text || `Message ${seq}. ${'Some words that wrap over lines. '.repeat(6)}` });
  let log = [];
  const show = async (records, { bad = 0, now } = {}) => { log = records; C.showConversation(document, host, C.renderEntries(document, C.conversation(records, bad), now)); await frames(); };
  const add = (from) => show(log.concat([rec(log[log.length - 1].seq + 1, from)]));
  const gap = () => Math.round(host.scrollHeight - host.scrollTop - host.clientHeight);
  const el = (seq) => host.querySelector(`[data-seq="${seq}"]`);
  const topOf = (seq) => Math.round(el(seq).getBoundingClientRect().top - host.getBoundingClientRect().top);
  const more = () => { const b = host.querySelector('.mk-convo-more'); const r = b.getBoundingClientRect(); const o = host.getBoundingClientRect(); return { shown: r.height > 0, text: b.textContent, inView: r.top >= o.top && r.bottom <= o.bottom }; };
  const out = {};

  // The first draw happens while the tab is hidden, as at Mako's start on the control room.
  host.style.display = 'none';
  await show(Array.from({ length: 30 }, (_, i) => rec(i + 1, i % 2 ? 'composer' : 'blue')));
  host.style.display = '';
  await frames();
  out.first = { scrolls: host.scrollHeight > host.clientHeight * 2, gap: gap(), more: more() };
  await add('composer');
  out.follow = { gap: gap(), more: more() };

  // Blue scrolls up to message 10 and selects its words; three entries arrive.
  host.scrollTop += topOf(10) - 20;
  await frames();
  const words = el(10).querySelector('.mk-msg-text');
  getSelection().selectAllChildren(words);
  const selected = String(getSelection());
  const beforeTop = topOf(10);
  await add('composer'); await add('composer'); await add('composer');
  out.reading = { beforeTop, afterTop: topOf(10), selectionKept: selected.length > 20 && String(getSelection()) === selected, more: more() };

  // Older entries fall off the top (the log's tail moves): message 10 stays where it was.
  await show(log.slice(6).concat([rec(35, 'composer')]));
  out.trimmed = { gone: el(6) === null, afterTop: topOf(10), more: more(), order: [...host.querySelectorAll('[data-seq]')].map((n) => Number(n.dataset.seq)) };

  // The day changes: every time gets its day, and nothing else moves.
  const time10 = () => el(10).querySelector('time').textContent;
  const wasTime = time10();
  await show(log, { now: Date.now() + 86400000 });
  out.nextDay = { wasTime, time: time10(), afterTop: topOf(10), selectionKept: String(getSelection()) === selected, more: more() };

  // Records that can't be read are named on a line at the end, which is out of view here.
  out.unreadable = [];
  for (const bad of [1, 2]) { await show(log, { bad }); out.unreadable.push(more()); }

  // The tab is hidden and shown again: still at message 10.
  host.style.display = 'none'; await frames(); host.style.display = ''; await frames();
  out.hidden = { afterTop: topOf(10), more: more() };

  host.querySelector('.mk-convo-more').focus();
  host.querySelector('.mk-convo-more').click();
  await frames();
  out.clicked = { gap: gap(), more: more(), focusInside: document.activeElement === host };
  await add('composer');
  out.followAgain = { gap: gap(), more: more() };

  // He scrolls up and back down himself: the button goes, and new entries are followed again.
  host.scrollTop = 0; await frames();
  await add('composer');
  const up = more();
  host.scrollTop = host.scrollHeight; await frames();
  out.scrolledBack = { up, down: more() };

  // His own message goes to the end though he had scrolled up.
  host.scrollTop = 0; await frames();
  await add('blue');
  out.own = { gap: gap(), more: more() };

  // The column gets lower while it follows (a small window): still on the newest entry.
  host.style.maxHeight = '200px'; await frames();
  out.lower = { gap: gap() };

  // A refusal replaces the column; the next good read starts at the end again.
  host.scrollTop = 0; await frames();
  const p = document.createElement('p'); p.setAttribute('data-entry', 'refused'); p.textContent = 'refused';
  C.showConversation(document, host, p); await frames();
  out.refused = { text: host.textContent };
  await show(log);
  out.back = { gap: gap(), entries: host.querySelectorAll('[data-entry="message"]').length, more: more() };

  // Finished work: one line that opens on a click and stays as Blue left it when a third task joins.
  const done = (seq) => ({ v: 1, seq, at: new Date(Date.now() - 1000).toISOString(), kind: 'receipt', pane_id: `pane-${seq}`, receipt_state: 'ok', receipt: { v: 1, outcome: 'done', files_changed: ['a.js'], tests: [], open_questions: [], claims: [{ text: `Task ${seq} is finished and its page opens.`, certainty: 'verified' }] } });
  const line = () => host.querySelector('[data-entry="finished"]');
  const cards = () => [...line().querySelectorAll('[data-entry="receipt"]')];
  const seen = () => ({ lines: host.querySelectorAll('[data-entry="finished"]').length, text: line().querySelector('summary').textContent, cardsSeen: cards().filter((c) => c.checkVisibility()).length, timeSeen: line().lastElementChild.getBoundingClientRect().height > 0 });
  const n = log[log.length - 1].seq;
  await show(log.concat([done(n + 1)]));
  out.finishedOne = { lines: host.querySelectorAll('[data-entry="finished"]').length, cards: host.querySelectorAll('[data-entry="receipt"]').length };
  await show(log.concat([done(n + 2)]));
  out.finishedTwo = seen();
  const summary = line().querySelector('summary');
  summary.focus(); summary.click(); await frames();
  out.finishedOpen = seen();
  const first = line();
  getSelection().selectAllChildren(cards()[0].querySelector('.mk-claim'));
  const claim = String(getSelection());
  await show(log.concat([{ v: 1, seq: n + 3, at: new Date().toISOString(), kind: 'state', pane_id: 'pane-9', to: 'working' }, done(n + 4)]));
  out.finishedJoined = Object.assign(seen(), { sameLine: line() === first, selectionKept: claim.length > 20 && String(getSelection()) === claim, focusKept: document.activeElement === summary, last: line().nextElementSibling === null });
  const clock = () => cards().map((c) => c.lastElementChild.textContent);
  const wasClock = clock();
  await show(log, { now: Date.now() + 86400000 });
  out.finishedNextDay = { days: clock().every((c, i) => c !== wasClock[i] && c.endsWith(wasClock[i])), selectionKept: String(getSelection()) === claim, sameLine: line() === first };
  // The oldest finished task leaves the log's tail.
  await show(log.filter((r) => r.seq > n + 1));
  out.finishedTrimmed = Object.assign(seen(), { sameLine: line() === first });
  return out;
}

// Offscreen: a window that is only hidden draws about once a second, so each step would take seconds.
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: false } });
  let line;
  try {
    await win.loadURL(`data:text/html,${encodeURIComponent('<!doctype html><body><div class="mk-convo"><div class="mk-convo-history" id="host"></div></div></body>')}`);
    await win.webContents.insertCSS(read('styles.css'));
    await win.webContents.executeJavaScript(`${read('brain-conversation.js')};0`);
    line = { ok: true, result: await win.webContents.executeJavaScript(`(${inPage.toString()})()`) };
  } catch (e) { line = { ok: false, error: String((e && e.stack) || e) }; }
  process.stdout.write(`${JSON.stringify(line)}\n`, () => app.exit(line.ok ? 0 : 1));
});
