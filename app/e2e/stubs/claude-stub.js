'use strict';
// S74: a stand-in for the `claude` command in the cut-check scenarios (app/e2e/cut-checks.js), so a
// scenario can open Claude panes on a runner with no Claude sign-in and see exactly what Mako asked
// for. It appends one JSON line (its arguments and folder) to $MAKO_E2E_CLAUDE_LOG, prints a marker
// line into the pane, and stays running like an interactive session until the pane closes it.
// Each line typed into its pane is appended, as one JSON line, to $MAKO_E2E_CLAUDE_LOG.typed and
// echoed back into the pane, so a scenario can see that typing reached the agent (not in question
// mode below, which reads the pane's keys itself).
// It reads nothing else and talks to no network. Only the scenarios put it on PATH.
//
// Two more behaviours, for S18's card-answer check (app/e2e/brain-card-answer.js):
//   * `claude --version` prints a made-up Claude Code version line and exits, without logging, so
//     pane status's version probe (app/pane-status/pane-status-version.js) can pass in a scenario
//     that sets pane status up. No other scenario sets it up, so no other scenario probes.
//   * Question mode, only when the scenario wrote `<log>.menu.json` ({ question, options }): the stub
//     draws a numbered menu as Claude Code does ("❯ 1. ..."), then runs the Notification hook that
//     pane status installed in the profile's ~/.claude/settings.json, as Claude Code runs a hook when
//     it waits for an answer (Mako then reads the pane as "needs you"). Every key the pane receives
//     after that is appended to `<log>.keys.jsonl` as { key, at } and echoed into the pane. What
//     happened with the hook goes to `<log>.events.jsonl`, so the scenario can say why a card never
//     came. It reads only those files and the profile's Claude settings file, and starts the hook
//     through app/helper-programs.js, so it runs hooks only from its place in the repository.

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('2.1.330 (Claude Code)\n');
  process.exit(0);
}

const log = process.env.MAKO_E2E_CLAUDE_LOG;
if (!log) {
  process.stderr.write('mako-e2e claude stub: MAKO_E2E_CLAUDE_LOG is not set\n');
  process.exit(3);
}
fs.appendFileSync(log, JSON.stringify({ argv: args, cwd: process.cwd(), at: new Date().toISOString() }) + '\n');
process.stdout.write('mako-e2e claude stub ready\r\n');
// The opening message, when Mako sends one (a crew's Builder pane): the first argument that is
// neither a flag nor a flag's value. Printed so a picture of the pane shows what it was briefed with.
const opening = args.find((a, i) => !a.startsWith('-') && (i === 0 || !args[i - 1].startsWith('-')));
if (opening) process.stdout.write(`mako-e2e claude stub: opening message "${opening.slice(0, 200)}"\r\n`);

const event = (e) => fs.appendFileSync(`${log}.events.jsonl`, JSON.stringify(Object.assign({ at: new Date().toISOString() }, e)) + '\n');

// The hook entries for one event in a Claude settings file, in the exec form pane status writes
// ({ command, args }); an unreadable file or a missing event is reported, never guessed around.
function hooksFor(settingsFile, eventName) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch (e) { return { ok: false, reason: `settings unreadable: ${(e && e.code) || 'parse'}` }; }
  const groups = doc && doc.hooks && Array.isArray(doc.hooks[eventName]) ? doc.hooks[eventName] : null;
  if (!groups) return { ok: false, reason: `no ${eventName} hooks` };
  const list = [];
  for (const g of groups) for (const h of (g && Array.isArray(g.hooks) ? g.hooks : [])) {
    if (h && h.type === 'command' && typeof h.command === 'string') list.push(h);
  }
  return list.length ? { ok: true, hooks: list } : { ok: false, reason: `no ${eventName} command hooks` };
}

// Run one hook as Claude Code does: the event's payload on stdin, the pane's environment inherited.
// It goes through Mako's own process boundary (app/helper-programs.js: an absolute program, no
// shell), which app/helper-programs.test.js requires of every app file. That module is found beside
// this file, so question mode works only from app/e2e/stubs (brain-card-answer.js points claude.cmd
// here); a copy elsewhere reports that it can't run hooks instead.
function runHook(h, payload) {
  return new Promise((resolve) => {
    let helpers;
    try { helpers = require(path.join(__dirname, '..', '..', 'helper-programs.js')); } catch (e) { resolve({ ok: false, reason: `no helper-programs.js beside the stub: ${(e && e.code) || 'error'}` }); return; }
    if (!Array.isArray(h.args)) { resolve({ ok: false, reason: 'not an exec-form hook (command and args)' }); return; }
    let child;
    try {
      child = helpers.spawn(h.command, h.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    } catch (e) { resolve({ ok: false, reason: `spawn refused: ${(e && (e.code || e.message)) || 'error'}` }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } resolve({ ok: false, reason: 'hook timed out' }); }, 10000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, reason: `spawn failed: ${(e && e.code) || 'error'}` }); });
    // The exit code says only that the hook's program ended with 0: pane status's cmd.exe entry ends
    // in `exit /b 0` whatever its reporter did, so the scenario checks the card, not this code.
    child.on('exit', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code }); });
    child.stdin.on('error', () => { /* a hook may exit before reading; its exit code still counts */ });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function questionMode(menu) {
  const options = Array.isArray(menu.options) ? menu.options.map(String) : [];
  process.stdout.write(`\r\n${String(menu.question || '')}\r\n\r\n`);
  options.forEach((o, i) => process.stdout.write(`${i === 0 ? '❯' : ' '} ${i + 1}. ${o}\r\n`));
  // Keys first, so a key sent the moment the card shows is never missed.
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') process.stdin.setRawMode(true);
  else event({ step: 'keys', ok: false, reason: 'stdin is not a terminal' });
  process.stdin.on('data', (buf) => {
    const key = buf.toString('utf8');
    fs.appendFileSync(`${log}.keys.jsonl`, JSON.stringify({ key, at: new Date().toISOString() }) + '\n');
    process.stdout.write(`\r\nmako-e2e claude stub: got key ${JSON.stringify(key)}\r\n`);
  });
  process.stdin.resume();
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const found = hooksFor(path.join(home, '.claude', 'settings.json'), 'Notification');
  if (!found.ok) { event({ step: 'hook', ok: false, reason: found.reason }); return; }
  for (const h of found.hooks) {
    const r = await runHook(h, { hook_event_name: 'Notification', message: 'Claude needs your input' });
    event(Object.assign({ step: 'hook' }, r));
  }
}

// Task mode (S100 (a), the first-task scenario), only when the scenario wrote `<log>.task.json`
// ({ startMs, trust, exitMs }): the stub draws Claude Code's input box after startMs, first asking
// the trust question if `trust` is set (Enter answers it), and takes a bracketed paste, Shift+Tab and
// Enter as Claude Code does. What Enter submits is appended to `<log>.submits.jsonl` as { text, at },
// and every key read while the question shows to `<log>.keys.jsonl`. With exitMs it ends then, before
// any box, and leaves the pane's shell.
function taskMode(cfg) {
  let box = null, asking = false, buf = '';
  const said = [];
  const modes = ['? for shortcuts', '⏵⏵ accept edits on (shift+tab to cycle)', '⏸ plan mode on (shift+tab to cycle)', '⏵⏵ auto mode on (shift+tab to cycle)', '⏸ manual mode on'];
  let mode = 0;
  const draw = () => {
    const rule = '─'.repeat(Math.max(30, (process.stdout.columns || 80) - 1));
    const lines = ['Claude Code v2.1.330 (stub)', ...said];
    if (asking) lines.push(rule, ' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', '   2. No, exit', ' Enter to confirm · Esc to cancel');
    else lines.push('', rule, `❯ ${box}`, rule, `  ${modes[mode]}`);
    process.stdout.write(`\x1b[2J\x1b[H${lines.join('\r\n')}`);
  };
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') process.stdin.setRawMode(true);
  else event({ step: 'keys', ok: false, reason: 'stdin is not a terminal' });
  process.stdin.on('data', (chunk) => {
    if (box === null && !asking) { event({ step: 'early-input', data: chunk.toString('utf8') }); return; }
    if (asking) {
      fs.appendFileSync(`${log}.keys.jsonl`, JSON.stringify({ key: chunk.toString('utf8') }) + '\n');
      if (chunk.includes('\r')) { asking = false; box = ''; draw(); }
      return;
    }
    buf += chunk.toString('utf8').replace(/\x1b\[20[01]~/g, '');
    while (buf) {
      if (buf.startsWith('\x1b[Z')) { mode = mode >= 4 ? 1 : mode + 1; buf = buf.slice(3); continue; }
      const c = buf[0]; buf = buf.slice(1);
      if (c === '\r') {
        fs.appendFileSync(`${log}.submits.jsonl`, JSON.stringify({ text: box, at: new Date().toISOString() }) + '\n');
        said.push(`❯ ${box}`, '● Got it'); box = '';
      } else if (c >= ' ') box += c;
    }
    draw();
  });
  process.stdin.resume();
  process.stdout.write('\x1b[?2004h');
  if (cfg.exitMs) setTimeout(() => { process.stdout.write('\x1b[?2004l\r\nstub: ended early\r\n'); process.exit(0); }, cfg.exitMs);
  else setTimeout(() => { if (cfg.trust) asking = true; else box = ''; draw(); }, cfg.startMs || 0);
}

let task = null;
try { task = JSON.parse(fs.readFileSync(`${log}.task.json`, 'utf8')); } catch (e) {
  if (!e || e.code !== 'ENOENT') event({ step: 'task', ok: false, reason: `task unreadable: ${(e && e.code) || 'parse'}` });
}
if (task) taskMode(task);

let menu = null;
try { menu = JSON.parse(fs.readFileSync(`${log}.menu.json`, 'utf8')); } catch (e) {
  if (!e || e.code !== 'ENOENT') event({ step: 'menu', ok: false, reason: `menu unreadable: ${(e && e.code) || 'parse'}` });
}
if (menu) questionMode(menu).catch((e) => event({ step: 'question', ok: false, reason: String((e && e.message) || e).slice(0, 200) }));
// Without a question menu, what is typed into the pane is logged; question mode reads the keys itself.
if (!menu) {
  // What is typed into the pane: one JSON line per line typed, kept apart from the start log so a
  // scenario counting starts never counts a typed line.
  let typed = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    typed += chunk;
    let i;
    while ((i = typed.search(/\r?\n|\r/)) >= 0) {
      const text = typed.slice(0, i);
      typed = typed.slice(typed[i] === '\r' && typed[i + 1] === '\n' ? i + 2 : i + 1);
      fs.appendFileSync(`${log}.typed`, JSON.stringify({ text, at: new Date().toISOString() }) + '\n');
      process.stdout.write(`mako-e2e claude stub got "${text.slice(0, 200)}"\r\n`);
    }
  });
}
// Stays running like an interactive session, also once its input closes.
setInterval(() => {}, 60000);
