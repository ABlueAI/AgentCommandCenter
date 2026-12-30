'use strict';

// S80 part 3 (docs/COMPOSER-CONTRACTS.md, brief-approval.js): the briefs that wait for Blue's "start",
// kept for his card on the brain tab (renderer/brain-brief-cards.js).
//
//   const w = createWaitingBriefs(deps)
//   w.note(event)   every event the dispatch core sends. It throws when a waiting brief can't be kept, so
//                   the core says it could not be shown
//   w.read()        { ok: true, briefs: [...] }, oldest first: every field the Composer wrote, and
//                   `attached`: the held words that go in with them, opened ({ id, what, source, text } or
//                   { id, what, unreadable: true }). A brief that no longer waits, or whose worker has
//                   ended or was stopped, is dropped here
//
// It decides nothing: the core checks each approval against the brief that waits then. All of it is the
// Composer's or a worker's text: data for the card, never written to Logs.
//
// deps:
//   waits({ plan_id, lane_id, brief_id })   the core's briefWaits
//   openHeld(caller_id, var_id)             the core's openHeld: { content, source }
//   paneOf(pane_id)                         { task_id, gone } of the lane's pane
//   log(line)

const { showHidden } = require('./brief-approval');

const copy = (v) => JSON.parse(JSON.stringify(v));

function createWaitingBriefs(deps) {
  const d = deps || {};
  for (const n of ['waits', 'openHeld', 'paneOf', 'log']) if (typeof d[n] !== 'function') throw new TypeError(`waiting-briefs needs ${n}`);
  const briefs = new Map(); // `${plan}\0${lane}` -> the brief_waiting event's fields, `approved` and `asked`
  let asked = 0; // counts each time a brief was made to wait, so the card knows an approval was asked for again
  const logged = new Set();
  const once = (line) => { if (!logged.has(line)) { logged.add(line); d.log(line); } };

  function note(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'brief_waiting') {
      const { caller_id, pane_id, plan_id, lane_id, tier, code, brief_id, text, stored, last_report } = copy(ev);
      if (!text || typeof text.brief !== 'string' || !Array.isArray(stored)) throw new TypeError('a waiting brief without its text');
      const key = `${plan_id}\u0000${lane_id}`;
      briefs.delete(key);
      briefs.set(key, { caller_id, pane_id, plan_id, lane_id, tier, code, brief_id, text, stored, last_report, approved: false, asked: ++asked });
    } else if (ev.type === 'approved' && ev.kind === 'brief') {
      const b = briefs.get(`${ev.plan_id}\u0000${ev.lanes[0]}`);
      if (b && b.brief_id === ev.brief_id) b.approved = true;
    } else if (ev.type === 'lane_stopped') {
      for (const [key, b] of briefs) if (b.pane_id === ev.pane_id) briefs.delete(key);
    }
  }

  function open(caller, id, what) {
    try {
      const { content, source } = d.openHeld(caller, id);
      return { id, what, source: String(source), text: showHidden(typeof content === 'string' ? content : JSON.stringify(content, null, 2)) };
    } catch (e) {
      once(`[composer] held words that go in with a waiting brief could not be opened (${id}: ${(e && (e.code || e.name)) || 'error'})`);
      return { id, what, unreadable: true };
    }
  }

  function read() {
    const out = [];
    for (const [key, b] of [...briefs]) {
      const pane = d.paneOf(b.pane_id);
      if (pane.gone || !d.waits(b)) { briefs.delete(key); continue; }
      const { stored, last_report, ...shown } = b;
      const attached = stored.map((id) => open(b.caller_id, id, 'stored'));
      if (last_report !== null) attached.push(open(b.caller_id, last_report, 'report'));
      out.push({ ...copy(shown), task_id: pane.task_id, attached });
    }
    return { ok: true, briefs: out };
  }

  return { note, read };
}

module.exports = { createWaitingBriefs };
