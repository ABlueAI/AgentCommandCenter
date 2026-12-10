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
// the card has nothing to restart, so it never reaches the read limit that would refuse Restart
// recovery. While a task is still on the card the log is left alone, because recovery folds the
// current file only, and the error log says so (issue #618).

const path = require('path');
const { createEventLog, ROTATE_AT_BYTES } = require('./event-log');
const { recoveryCard } = require('./recovery');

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
  const rotateAt = Number.isInteger(o.rotateAtBytes) && o.rotateAtBytes > 0 ? o.rotateAtBytes : ROTATE_AT_BYTES;
  if (log && rb.state === 'ok' && rb.size >= rotateAt) {
    const mib = (rb.size / (1024 * 1024)).toFixed(1);
    if (card.tasks.length) {
      say(`[composer] the event log is ${mib} MiB and was not archived: ${card.tasks.length} task(s) are still on the recovery card (it will be archived at a start-up with none)`);
    } else {
      const done = log.archive();
      if (done.ok) {
        say(`[composer] the event log was ${mib} MiB and was moved to ${done.archivedTo}; a new log starts empty`);
        rb = log.readBack();
        card = recoveryCard(rb, live, ctx);
      } else {
        say(`[composer] the event log is ${mib} MiB and could not be archived: ${done.reason}`);
      }
    }
  }
  return { log, readBack: rb, card };
}

module.exports = { COMPOSER_DIR, composerStartup };
