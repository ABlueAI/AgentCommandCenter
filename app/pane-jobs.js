'use strict';
// Issue #1244: a pane's programs whose starter has already ended (a dev server started with "&").
//
// process-tree.js ends a pane's programs with `taskkill /T`, which finds a program only through a
// starter that still runs. So Windows is asked to remember instead: each pane's shell goes into a
// Windows Job Object, and everything started under it stays in that job. When the pane's shell has
// ended (the pane's ✕, Mako's Exit, or the shell itself), what is still in the job is ended too.
//
// Not ended, only named in Logs (pane-jobs.cs says how it tells): a program with windows of its own and
// all it started (`code .` from a pane must not close VS Code), and any program it can't look at.
//
// The job calls need Windows' own API, which Node doesn't have. They are made by one Windows PowerShell
// process per Mako, started with the first pane (docs/decisions/OSS-pane-jobs.md: no new package). It is
// told a pane's shell by its process ID, never anything from a pane's text. Node ends it with Mako.
// If it can't start or stops, Logs says so once and panes close as they did before.
//
// createPaneJobs({ platform, spawn, exe, log, csFile }) -> { track(pty), endAll(timeoutMs) }
//   spawn, exe   helper-programs.js spawn, and Windows PowerShell's path

const path = require('path');

const CS_FILE = path.join(__dirname, 'pane-jobs.cs');
const MAX_LINE = 4096;
const MAX_STARTS = 3; // a helper that keeps stopping isn't started for ever
const QUIT_MS = 5000;

const isPid = (n) => Number.isSafeInteger(n) && n > 0;
const clean = (v) => String(v).replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 300);

// -InputFormat None: otherwise PowerShell itself reads the input that the commands come through.
function helperArgs(csFile) {
  const script = `$ErrorActionPreference = 'Stop'; Add-Type -LiteralPath '${csFile.replace(/['\u2018-\u201b]/g, '$&$&')}'; [MakoPaneJobs]::Run()`;
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function createPaneJobs(deps) {
  const { platform, spawn, exe, log, csFile = CS_FILE } = deps || {};
  if (typeof platform !== 'string' || typeof spawn !== 'function' || typeof exe !== 'function' || typeof log !== 'function') {
    throw new Error('pane-jobs: platform, spawn, exe and log are required.');
  }
  let helper = null;
  let starts = 0;
  let nextId = 0;
  const panes = new Map();   // id -> { state: 'asked' | 'tracked' | 'ending' }, for the helper that runs now
  const waiting = new Set(); // endAll's callers

  const settle = () => { if (![...panes.values()].some((p) => p.state === 'ending')) for (const done of [...waiting]) done(true); };

  // The helper's jobs are gone with it: nothing it held can be ended any more.
  function lost(child, why) {
    if (helper !== child) return;
    helper = null;
    panes.clear();
    log(`[pane-jobs] the helper stopped (${clean(why)}): a program an open pane's agent let go of may live on after the pane closes`, 'error');
    try { child.kill(); } catch { /* it has ended already */ }
    settle();
  }

  function answer(line) {
    const [word, idText, a, b] = line.split('\t');
    const id = Number(idText);
    if (word === 'ready') return;
    const pane = panes.get(id);
    if (word === 'tracked' && pane) { if (pane.state === 'asked') pane.state = 'tracked'; return; }
    if (word === 'ended' && pane) {
      panes.delete(id);
      if (a) log(`[pane-jobs] ended with their pane, though their starter had ended before: ${clean(a)}`);
      if (b) log(`[pane-jobs] left running after their pane, as programs with windows of their own or started by one: ${clean(b)}`);
    } else if (word === 'refused' && pane) {
      panes.delete(id);
      log(`[pane-jobs] a pane's programs can't be followed (${clean(a)}); one its agent lets go of may live on`, 'error');
    } else if (word === 'refused' && isPid(id) && id <= nextId) return; // the `end` of a pane refused above
    else log(`[pane-jobs] unexpected answer from the helper: ${clean(line)}`, 'error');
    settle();
  }

  function start() {
    if (helper) return true;
    if (starts >= MAX_STARTS) return false;
    starts += 1;
    let child;
    try {
      child = spawn(exe(), helperArgs(csFile), { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      log(`[pane-jobs] the helper could not start (${clean((e && e.code) || 'error')}): a program an agent lets go of may live on after its pane closes`, 'error');
      return false;
    }
    helper = child;
    let text = '';
    let errors = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      text += d;
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
        const line = text.slice(0, at).replace(/\r$/, '');
        text = text.slice(at + 1);
        if (helper === child && line) answer(line);
      }
      if (text.length > MAX_LINE) lost(child, 'an answer too long to read');
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errors = (errors + d).slice(0, 2000); });
    child.stdin.on('error', (e) => lost(child, (e && e.code) || 'its input closed'));
    child.on('error', (e) => lost(child, (e && e.code) || 'error'));
    child.on('close', (code) => lost(child, `exit ${code}${errors ? `: ${errors.replace(/\s+/g, ' ')}` : ''}`));
    return true;
  }

  const send = (line) => helper.stdin.write(`${line}\n`);

  function end(id) {
    const pane = panes.get(id);
    if (!pane || pane.state === 'ending') return;
    pane.state = 'ending';
    send(`end ${id}`);
  }

  // Follows one pane from its first output (node-pty has no process ID before that) to its shell's end.
  function track(pty) {
    if (platform !== 'win32') return;
    if (!start()) return;
    const mine = helper;
    const id = ++nextId;
    let seen = false;
    let over = false;
    pty.onData(() => {
      if (seen) return;
      seen = true;
      if (over || helper !== mine) return;
      if (!isPid(pty.pid)) { log('[pane-jobs] a pane has no process ID, so its programs can\'t be followed', 'error'); return; }
      panes.set(id, { state: 'asked' });
      send(`track ${id} ${pty.pid}`);
    });
    pty.onExit(() => { over = true; if (helper === mine) end(id); });
  }

  /**
   * At Mako's end, after the panes' shells were ended: ends what is left of every pane. Null when there
   * is nothing to wait for; else a promise that never rejects and settles within timeoutMs.
   */
  function endAll(timeoutMs = QUIT_MS) {
    if (!helper || !panes.size) return null;
    for (const id of [...panes.keys()]) end(id);
    if (!panes.size) return null;
    return new Promise((resolve) => {
      const done = (inTime) => {
        clearTimeout(timer);
        waiting.delete(done);
        if (!inTime) log('[pane-jobs] quit did not wait longer for the last panes\' programs; some may live on', 'error');
        resolve();
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      waiting.add(done);
    });
  }

  return { track, endAll };
}

module.exports = { createPaneJobs, helperArgs, CS_FILE, QUIT_MS };
