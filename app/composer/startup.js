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

const path = require('path');
const { createEventLog } = require('./event-log');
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
  const card = recoveryCard(rb, o.livePanes instanceof Map ? o.livePanes : new Map(), ctx);
  if (card.tasks.length) say(`[composer] ${card.tasks.length} task(s) were running when Mako stopped`);
  return { log, readBack: rb, card };
}

module.exports = { COMPOSER_DIR, composerStartup };
