'use strict';
// S09: the "Resume or Start fresh" offer shown at the top of the Terminals tab when Mako starts after
// closing (or stopping unexpectedly) with Claude panes open.
//
// Main decides what may be offered (app/session-resume.js) and checks every Resume again in pty-start,
// so this view only shows main's rows and reports Blue's choice. Row values (role, folder path) are
// placed with textContent only, never innerHTML: folder names come from git worktrees and may contain
// markup characters (AUDIT-REPORT.md finding #1, the same rule as agent-dom.js).
//
// Dual browser-<script> / CommonJS module (like authority-choice.js), tested in plain node against a
// small DOM stub (session-resume-view.test.js).

(function (global) {
  function folderName(p) {
    return typeof p === 'string' && p ? p.split(/[\\/]/).filter(Boolean).pop() || p : 'unknown folder';
  }

  // A stored ISO time as Blue's own clock shows it ("2026-10-27 06:05"), never UTC. `timeZone` is
  // only for the tests (a fixed zone); the app leaves it out, so the PC's own zone is used. A value
  // that isn't a time reads "unknown time".
  function localTime(iso, timeZone) {
    const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) return 'unknown time';
    const opts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    if (timeZone) opts.timeZone = timeZone;
    const parts = {};
    for (const p of new Intl.DateTimeFormat('en-CA', opts).formatToParts(new Date(ms))) parts[p.type] = p.value;
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  }

  // The words for one row. `roleLabel` maps a role to its display name (app.js's ROLES).
  function describeRow(row, roleLabel, timeZone) {
    const who = row.role ? roleLabel(row.role) : 'Claude';
    const when = localTime(row.stoppedAt, timeZone);
    const how = row.stopReason === 'unknown' ? 'Mako stopped unexpectedly' : 'Mako closed';
    const warnings = [];
    if (row.worktreeMissing) warnings.push('Its folder can\'t be found, so it can\'t be resumed now. Dismiss it only if the folder is gone for good.');
    else if (row.mayBeExpired) warnings.push('Claude Code may have deleted this conversation (cleanupPeriodDays, 30 days by default).');
    return { label: `${who} · ${folderName(row.worktree)}`, detail: `${how} ${when}`, title: row.worktree || '', warnings };
  }

  // The first screen's button (Blue, 2026-12-23: "there is nothing to resume", because the offer was
  // only on the Terminals screen). It counts the rows that can still be resumed: a row whose folder
  // is gone can only be dismissed, so it isn't counted. Zero means no button.
  function resumableCount(rows) {
    return Array.isArray(rows) ? rows.filter((r) => r && !r.worktreeMissing).length : 0;
  }
  function countLabel(n) {
    return n === 1 ? '1 pane to resume' : `${n} panes to resume`;
  }

  // host: the empty #resumeHost element. onResume and onFresh can resolve false to keep the offer.
  function create(deps) {
    const d = deps || {};
    const doc = d.document;
    const host = d.host;
    const roleLabel = typeof d.roleLabel === 'function' ? d.roleLabel : (r) => r;
    const onResume = d.onResume, onFresh = d.onFresh, onDismiss = d.onDismiss;
    const onLaunchError = d.onLaunchError;
    // Called with the resumable count after every change to the offer, so the first screen's button
    // always matches the rows still offered.
    const onCount = typeof d.onCount === 'function' ? d.onCount : null;
    let rows = [];
    const pending = new Set();
    const failed = new Set();

    function node(tag, className, text) {
      const n = doc.createElement(tag);
      if (className) n.className = className;
      if (text !== undefined) n.textContent = text;
      return n;
    }
    function button(text, className, title, handler) {
      const b = node('button', className, text);
      b.type = 'button';
      if (title) b.title = title;
      b.onclick = handler;
      return b;
    }
    function drop(row) {
      failed.delete(row);
      rows = rows.filter((r) => r !== row);
      draw();
    }

    async function choose(row, launch) {
      if (pending.has(row)) return;
      pending.add(row);
      failed.delete(row);
      draw();
      let started;
      try {
        started = await launch(row);
      } catch (err) {
        started = false;
        if (typeof onLaunchError === 'function') onLaunchError(err);
      } finally {
        pending.delete(row);
      }
      if (started === false) {
        failed.add(row);
        draw();
      } else {
        drop(row);
      }
    }

    function draw() {
      if (onCount) onCount(resumableCount(rows));
      host.textContent = '';
      if (rows.length === 0) { host.className = 'resume-host hidden'; return; }
      host.className = 'resume-host';
      const box = node('div', 'resume-offer');
      const head = node('div', 'resume-head');
      const n = rows.length;
      head.appendChild(node('span', null, `${n === 1 ? 'One Claude pane was' : n + ' Claude panes were'} open when Mako last closed. Resume each conversation, or start fresh.`));
      const dismissAll = button('Not now', 'mini ghost', 'Don\'t offer these again', () => {
        if (pending.size) return;
        const all = rows; rows = []; draw();
        failed.clear();
        for (const r of all) onDismiss(r);
      });
      dismissAll.disabled = pending.size > 0;
      head.appendChild(dismissAll);
      box.appendChild(head);
      for (const row of rows) {
        const t = describeRow(row, roleLabel);
        const line = node('div', 'resume-row');
        const label = node('span', 'resume-label', t.label);
        label.title = t.title;
        line.appendChild(label);
        line.appendChild(node('span', 'muted small', t.detail));
        for (const w of t.warnings) line.appendChild(node('span', 'resume-warn small', w));
        if (row.worktreeMissing) {
          line.appendChild(button('Dismiss', 'mini ghost', 'Don\'t offer this again', () => { drop(row); onDismiss(row); }));
        } else {
          const resume = button('Resume', 'mini accent', 'Open this pane again with claude --resume', () => choose(row, onResume));
          const fresh = button('Start fresh', 'mini ghost', 'Open the same pane with a new conversation', () => choose(row, onFresh));
          resume.disabled = fresh.disabled = pending.has(row);
          line.appendChild(resume);
          line.appendChild(fresh);
          if (failed.has(row)) {
            const error = node('span', 'resume-warn small', 'Could not start this pane. Check Logs for details, then try again.');
            error.setAttribute('role', 'alert');
            line.appendChild(error);
          }
        }
        box.appendChild(line);
      }
      host.appendChild(box);
    }

    function render(next) { rows = Array.isArray(next) ? next.slice() : []; draw(); }
    // Main's rows read again (S74: the projects drive came back): each row still on offer learns whether
    // its folder is there now. Nothing is added, so a row Blue has dealt with never returns.
    function recheck(next) {
      const now = new Map((Array.isArray(next) ? next : []).map((r) => [r.sessionId, r]));
      let changed = false;
      for (const row of rows) {
        const seen = now.get(row.sessionId);
        if (!seen || seen.worktreeMissing === row.worktreeMissing) continue;
        row.worktreeMissing = seen.worktreeMissing;
        changed = true;
      }
      if (changed) draw();
    }
    return { render, recheck, rows: () => rows.slice() };
  }

  // Worker F item 4b: a Claude pane started while main is still checking Claude status at start-up
  // (the version probe, up to 15 s) is refused a status and never reports. Main says so with the
  // setup state `in-flight`/`starting` (app/pane-status/pane-status-controller.js, start()); the
  // Resume offer's launch waits here until that settles, at most WAIT_LIMIT_MS, then goes on and
  // says "reopen this pane" in Logs. Only that start-up check is waited on: a setup or removal Blue
  // started himself (`in-flight` with another detail), status off, or any settled state goes on at once.
  // Longer than the version probe's own 15 s limit (PROBE_TIMEOUT_MS), so a slow probe still settles.
  const WAIT_LIMIT_MS = 20000;
  const TIMED_OUT_LOG = `[resume] Claude status was still starting after ${WAIT_LIMIT_MS / 1000} s, so this pane opens without a status. Reopen this pane to see its status.\n`;
  const WAITING_LOG = `[resume] waiting for Claude status's start-up check (at most ${WAIT_LIMIT_MS / 1000} s) before opening this pane\n`;

  function isStarting(setup) {
    return !setup || (setup.state === 'in-flight' && setup.detail === 'starting');
  }

  function createStatusWait(deps) {
    const d = deps || {};
    const setT = d.setTimeout || setTimeout;
    const clearT = d.clearTimeout || clearTimeout;
    let latest = null; // null until the first setup state is known: that counts as still starting
    let gaveUp = false; // a wait ran out once: later launches don't wait the full limit again
    const waiters = [];

    function note(setup) {
      if (!setup || typeof setup.state !== 'string') return;
      latest = { state: setup.state, detail: typeof setup.detail === 'string' ? setup.detail : null };
      if (isStarting(latest)) return;
      while (waiters.length) waiters.shift()({ settled: true, state: latest.state });
    }

    function whenSettled(limitMs) {
      if (!isStarting(latest)) return Promise.resolve({ settled: true, state: latest.state });
      if (gaveUp) return Promise.resolve({ settled: false, state: latest ? latest.state : null });
      const limit = typeof limitMs === 'number' && limitMs >= 0 ? limitMs : WAIT_LIMIT_MS;
      return new Promise((resolve) => {
        let timer = null;
        const finish = (r) => { if (timer !== null) clearT(timer); timer = null; resolve(r); };
        waiters.push(finish);
        timer = setT(() => {
          timer = null;
          gaveUp = true;
          const i = waiters.indexOf(finish);
          if (i !== -1) waiters.splice(i, 1);
          resolve({ settled: false, state: latest ? latest.state : null });
        }, limit);
      });
    }

    return { note, whenSettled, current: () => latest, waiting: () => isStarting(latest) && !gaveUp };
  }

  const api = { create, describeRow, folderName, localTime, resumableCount, countLabel, createStatusWait, isStarting, WAIT_LIMIT_MS, TIMED_OUT_LOG, WAITING_LOG };
  global.ccSessionResumeView = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
