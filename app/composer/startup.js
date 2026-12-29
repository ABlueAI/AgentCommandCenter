'use strict';

// S76: what the app does with the Composer's event log at start-up (docs/COMPOSER-V1.md "V5").
// It opens <userData>/composer/event-log.jsonl, reads it back, checks it against the live panes
// (none right after Mako starts: its PTYs die with it) and keeps the "this was running when Mako
// stopped" card's data for the brain tab (S81 draws it; S82 lists the same log as the dispatch log).
//
// Only the Mako that holds the profile lease (session-memory.js acquireProfileLease) writes the log,
// so two Makos on one profile never interleave records. Without the lease the log is not opened for
// writing and the card says why. Every problem goes to the app's error log through `report`, and
// nothing here stops Mako from starting.
//
// A log that has grown to ROTATE_AT_BYTES is moved aside (event-log.<time>.jsonl, never deleted) when
// the card shows nothing (no task to restart and no torn or corrupt record) and Pause all is off, so it
// never reaches the read limit that would refuse Restart recovery. While the card shows anything, or a
// pause is recorded, the log is left alone, because the card and the pause are built from the current
// file only, and the error log says so (issue #618).
//
// S80: a lane that waited for another one when Mako stopped has no start on record, so the card can't show
// it. It is named once, in the brain tab's conversation and the error log (waiting-lanes.js).

const path = require('path');
const { createEventLog, ROTATE_AT_BYTES, PROBLEM } = require('./event-log');
const { recoveryCard } = require('./recovery');
const { waitingAtStop, tellLost } = require('./waiting-lanes');

const COMPOSER_DIR = 'composer';

function composerStartup(options) {
  const o = options || {};
  const report = typeof o.report === 'function' ? o.report : () => {};
  const say = (line) => { try { report(line); } catch { /* the error log itself failed; the card still names the problem */ } };
  const ctx = { fencedRoles: o.fencedRoles, phraseCheck: false };
  if (!o.leaseOk) {
    const reason = `the event log is not opened: this Mako does not hold the profile lease (${o.leaseReason || 'unknown reason'})`;
    say(`[composer] ${reason}`);
    const rb = { state: 'unreadable', reason, records: [], problems: [{ kind: 'unreadable', reason }] };
    return { log: null, readBack: rb, card: recoveryCard(rb, new Map(), ctx) };
  }
  let log;
  let rb;
  try {
    log = createEventLog({
      dir: path.join(o.userDataDir, COMPOSER_DIR),
      fs: o.fs,
      onProblem: (p) => say(`[composer] event log ${p.kind}${p.line ? ` at line ${p.line}` : ''}: ${p.reason}`),
    });
    rb = log.readBack();
  } catch (e) {
    const reason = `the event log could not be set up (${e && e.message ? e.message : String(e)})`;
    say(`[composer] ${reason}`);
    rb = { state: 'unreadable', reason, records: [], problems: [{ kind: 'unreadable', reason }] };
    log = null;
  }
  const live = o.livePanes instanceof Map ? o.livePanes : new Map();
  let card = recoveryCard(rb, live, ctx);
  if (card.tasks.length) say(`[composer] ${card.tasks.length} task(s) were running when Mako stopped`);
  // Read before the log may be archived below, written after it, so the brain tab shows them either way.
  const lost = rb.state === 'ok' ? waitingAtStop(rb.records, card) : [];
  const rotateAt = Number.isInteger(o.rotateAtBytes) && o.rotateAtBytes > 0 ? o.rotateAtBytes : ROTATE_AT_BYTES;
  if (log && rb.state === 'ok' && rb.size >= rotateAt) {
    const mib = (rb.size / (1024 * 1024)).toFixed(1);
    if (card.show || card.paused) {
      // The card shows for a task to restart and for a torn or corrupt record alike. Either way the
      // current file is what the card is built from, and a read-back of a new file would clear it.
      const why = [card.tasks.length ? `${card.tasks.length} task(s) are still on the recovery card` : null,
        card.log.problems.length ? `${card.log.problems.length} log problem(s) are named on it` : null,
        card.paused ? 'Pause all is on and is recorded in this log' : null].filter(Boolean).join(' and ');
      const reason = `the event log is ${mib} MiB and was not archived: ${why}; it is archived at a start-up where the card shows nothing, and is refused at 64 MiB`;
      say(`[composer] event log ${PROBLEM.NEAR_LIMIT}: ${reason}`);
      // Name it on the card too: a task that stays on the card across start-ups keeps the log growing,
      // and an error-log line alone would not be seen.
      rb = { ...rb, problems: [...rb.problems, { kind: PROBLEM.NEAR_LIMIT, reason }] };
      card = recoveryCard(rb, live, ctx);
    } else {
      const done = log.archive();
      if (done.ok) {
        say(`[composer] the event log was ${mib} MiB and was moved to ${done.archivedTo}; a new log starts empty`);
        rb = log.readBack();
        card = recoveryCard(rb, live, ctx);
      } else {
        say(`[composer] the event log is ${mib} MiB and could not be archived: ${done.reason}`);
        // Name it on the card too, so the warning does not live only in the error log.
        rb = { ...rb, problems: [...rb.problems, { kind: 'archive_failed', reason: done.reason }] };
        card = recoveryCard(rb, live, ctx);
      }
    }
  }
  if (log && lost.length) tellLost(lost, { append: (e) => log.append(e), say });
  return { log, readBack: rb, card };
}

module.exports = { COMPOSER_DIR, composerStartup };
