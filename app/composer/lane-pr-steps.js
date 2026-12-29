'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): the app's own steps on a lane's PR, in order, once the
// lane's turn has ended: find the PR, post the worker's comment on it, mark it ready. Nothing calls this
// yet: main.js will, once lanes have their own worktrees (PR #917). It asks GitHub nothing itself and
// holds no rule of its own about a PR: the parts it is given do, each in its own file.
//
//   const steps = createLanePrSteps(deps)
//   steps.onEvent(event)   every event the dispatch core sends: a lane stopped for writing outside its files
//   steps.onState(pane_id, state)   each change of a pane's state, as the lane watch gets it: a turn that began and
//                          stopped at a question between two ticks is then still seen
//   await steps.tick()     on the app's timer, every few seconds: a finished pane left alone for a minute no longer
//                          says that its turn ended. Each lane goes on by itself, so a slow one holds no other;
//                          only marking ready goes one PR at a time.
//                          Never rejects; a fault is told like any other reason
//   steps.view()           [{ task_id, lane_id, pane_id, number, state, text }]
//     state  'waiting'    not yet, and `text` says why; Mako looks again by itself
//            'paused'     Pause all is on
//            'stopped'    GitHub named a rate limit: nothing goes on before Blue lets the app write again
//            'ready'      the PR is no draft any more
//            'needs_you'  Mako does no more for this turn; the lane's next turn begins anew
//
// One turn, one round of steps. The comment comes first, because the line that says the review loop is done
// stands in it: when a worker's comment could not be posted, its PR is not marked ready. A comment that was
// posted, or may have been, is never sent again
// by itself. Marking ready is asked again every RETRY_MS, and every
// SLOW_RETRY_MS after the first hour, since CI, a wait for another PR or a hold of Blue's ends without a word.
// Looked at again right before each write, inside the write gate: Pause all, a hold, a stopped lane, and whether the worker has begun
// a new turn. A claim check that found a mismatch once stands for that turn until a check matches.
// Texts are fixed words and those of the parts below, never a worker's or GitHub's.
//
// deps:
//   lanes()             the worker lanes to follow: [{ task_id, lane_id, pane_id, repo, branch }]. `repo` is
//                       GitHub's 'owner/name', `branch` the one Mako made. A lane keeps its entry after its
//                       pane has closed, until Blue drops it. `pane_id` is of this run of Mako: pane ids begin
//                       anew at each start. A Codex review lane has no PR of its own: left out
//   status(pane_id)     the adapter's status: { state, since }
//   receipt(pane_id)    the guarded adapter's receipt answer, with LLM Guard's `warnings`. Its claim check may take minutes
//   laneHeld(pane_id)   the core's: why the lane is held for Blue, or null
//   isPaused()          the core's; a throw counts as paused
//   waits(lane)         true when Blue asked in Mako for this PR to wait, else false; anything else counts as a wait
//   find(lane)          lane-pr-record.js (PR #1184): { ok, pr: { repo, number, branch } } or { ok: false, reason }.
//                       Throws, with GitHub's `status`, only for a rate limit
//   commentsFor(pr, may)   lane-pr-comment.js (PR #1103) made for this one PR, so `lanePr: () => pr`. A lane id
//                       alone doesn't name a lane: two tasks may both have a lane "a". Made once per PR. The `send`
//                       it is given must ask `await may()` first; on false it calls nothing and answers { status: 409 }
//   mark(input)         lane-pr-mark-ready.js (PR #1139): { repo, lane: { pr_number, branch }, held }
//   gate                app-write-gate.js (PR #1103): stopped(), and limited(answer), which stops every write
//   tell(entry)         { type: 'lane_pr', ...one view() entry }, only when it changed. One that throws is
//                       told again at the next tick
//   log(line)           Logs: a caught error, with what was being done
//   now()               ms

const { sliceWhole } = require('../slice-whole');
const { RECEIPT_GRACE_MS } = require('./lane-watch');

const RETRY_MS = 5 * 60 * 1000;
const SLOW_RETRY_MS = 30 * 60 * 1000;
const FIRST_HOUR_MS = 60 * 60 * 1000;
const BUSY_MS = 5 * 60 * 1000; // a round that takes longer is said on the node

// A state that can't be read for this long is said on the node: soon when a PR waits for its next step. A worker
// in a long call looks the same for minutes (lane-watch.js, V4a), so without one much later.
const UNREAD_MS = 60 * 1000;
const UNREAD_WORK_MS = 30 * 60 * 1000;
const UNREAD = 'the lane\'s state can\'t be read; its PR stays as it is';
// No report because Mako itself lost track: not the worker's doing (receipt-store.js, lane-watch.js).
const MAKO_LOST = new Set(['no_turn', 'no_receipt_file', 'no_receipts_folder']);
// Answers of the comment step after which there is nothing left to post.
const POSTED = new Set(['posted', 'no_comment', 'already_sent']);
// Refusals that can pass by themselves. Any other is about the text, and the same text fails again.
const PASSING = new Set(['account_unread', 'budget_unread', 'budget_spent', 'not_saved', 'refused_by_github', 'writes_stopped', 'rate_limited', 'lane_pr_unread', 'no_lane_pr']);

function createLanePrSteps(deps) {
  const d = deps || {};
  for (const n of ['lanes', 'status', 'receipt', 'laneHeld', 'isPaused', 'waits', 'find', 'commentsFor', 'mark', 'tell', 'log', 'now']) {
    if (typeof d[n] !== 'function') throw new TypeError(`the steps on a lane's PR need ${n}`);
  }
  if (!d.gate || typeof d.gate.stopped !== 'function' || typeof d.gate.limited !== 'function') throw new TypeError('the steps on a lane\'s PR need the write gate');

  const kept = new Map(); // lane key -> what is known of the lane; see entryOf
  const stoppedPanes = new Set(); // stopped for writing outside their files
  const comments = new Map(); // 'repo#number' -> its comment step, which remembers what it sent

  // Logs get a fault's code or name and where it arose, never its message: that can quote anything.
  const wordOf = (e) => { const w = e && (e.code || e.name); return typeof w === 'string' && /^\w{1,40}$/.test(w) ? w : 'error'; };
  const placeOf = (e) => {
    const stack = String((e && e.stack) || ''), msg = String((e && e.message) || '');
    const i = stack.indexOf(msg);
    return i < 0 ? '' : (/^\s+at .+:\d+:\d+\)?$/m.exec(stack.slice(i + msg.length)) || [''])[0].trim();
  };
  const fault = (what, e) => { try { d.log(`[composer] lane-pr-steps: ${what} (${sliceWhole(`${wordOf(e)} ${placeOf(e)}`.trim(), 300)})`); } catch { /* the text on the node still says it */ } };
  const keyOf = (l) => JSON.stringify([l.repo, l.branch, l.task_id, l.lane_id]);
  const entryOf = (l) => ({ lane: l, turn: null, number: null, state: null, text: null, untold: false, busy: null, dropped: false, step: null, unreadSince: null, logged: null, missed: false, unsure: null, posting: false, left: false, under: null });
  const turnOf = (id) => ({ id, since: d.now(), next: 0, commented: null, mismatch: false, checked: false, shown: true, warned: false, over: false });
  const viewOf = (e) => ({ task_id: e.lane.task_id, lane_id: e.lane.lane_id, pane_id: e.lane.pane_id, number: e.number, state: e.state, text: e.text });

  function send(e) {
    try { d.tell({ type: 'lane_pr', ...viewOf(e) }); e.untold = false; } catch (err) { fault('a change could not be shown', err); }
  }
  function set(e, state, text) {
    if (e.dropped || (e.state === state && e.text === text)) return;
    e.state = state;
    e.text = text;
    e.under = null;
    e.untold = true;
    send(e);
  }
  // A text that holds only for now, over the one that says what the PR waits for.
  function cover(e, text, busy) {
    const under = { ...(e.under || { state: e.state, text: e.text }), busy };
    set(e, 'waiting', text);
    e.under = under;
  }
  function uncover(e) {
    if (e.under) set(e, e.under.state || 'waiting', e.under.text || 'the worker has not finished');
  }

  function onEvent(ev) {
    if (ev && ev.type === 'lane_stopped') stoppedPanes.add(ev.pane_id);
  }

  // A turn whose comment was not posted yet is said to be lost when the worker begins anew.
  function begun(e) {
    if (e.turn && e.turn.commented === null && !e.turn.over && !e.posting) e.missed = true; // one on its way is judged by its answer
    e.turn = null;
  }
  function onState(paneId, state) {
    for (const e of kept.values()) {
      if (e.lane.pane_id !== paneId) continue;
      if (state === 'working') begun(e);
      else if (state === 'turn_ended') observe(e).catch((err) => fault('a pane\'s state', err));
    }
  }

  // Null when Pause all is off, else what to say.
  function pauseText() {
    let p;
    try { p = d.isPaused(); } catch (err) { fault('Pause all', err); }
    return p === false ? null : p === true ? 'Pause all is on' : 'whether Pause all is on can\'t be read, so Mako waits';
  }

  // The turn the pane is in: sets e.turn, and answers 'unread', 'at_work' or 'idle'. A finished pane left alone
  // turns to `needs_you` by itself and a closed one to `gone`: neither is a new turn. A pane that closed before
  // its turn was seen to end counts as ended, so its report is still read. `stalled` is also what a pane whose signal is lost says, so it ends no turn; it bars every write.
  async function observe(e) {
    const id = e.lane.pane_id;
    let st;
    try { st = await d.status(id); e.logged = null; } catch (err) {
      if (e.logged !== wordOf(err)) fault(`the state of pane ${id}`, err); // once, not at each tick
      e.logged = wordOf(err);
    }
    if (e.left || e.lane.pane_id !== id) return 'unread'; // restarted in another pane: no turn begins in the old one
    if (!st || typeof st.state !== 'string' || st.state === 'unknown' || st.state === 'stalled') return 'unread';
    if (st.state === 'working') { begun(e); return 'at_work'; }
    const turn = st.state === 'turn_ended' ? `${id}|${st.since}` : st.state === 'gone' && !e.turn ? `${id}|gone` : null;
    if (turn !== null && (!e.turn || e.turn.id !== turn)) e.turn = turnOf(turn);
    return 'idle';
  }

  // Why nothing may be written for this turn now, or null: { state, text }. Nothing is awaited after the state.
  async function barred(e, t) {
    const n = await observe(e);
    const p = pauseText();
    if (p) return { state: 'paused', text: p };
    if (stoppedPanes.has(e.lane.pane_id)) return { state: 'needs_you', text: 'the lane was stopped for writing outside its files; its PR stays as it is', end: true };
    let held;
    try { held = d.laneHeld(e.lane.pane_id); } catch (err) { fault('whether a lane is held', err); return { state: 'waiting', text: 'whether the lane is held for you can\'t be read; its PR stays as it is' }; }
    if (held) return { state: 'waiting', text: 'the lane is held for you; its PR stays as it is' };
    if (n === 'at_work' || e.turn !== t) return { state: 'waiting', text: 'the worker has begun a new turn' };
    if (n === 'unread') return { state: 'waiting', text: UNREAD };
    return null;
  }

  const later = (t) => { t.next = d.now() + (d.now() - t.since < FIRST_HOUR_MS ? RETRY_MS : SLOW_RETRY_MS); };
  const noteOf = (e) => (e.missed ? '. An earlier report of this worker was not put on the PR: its next turn began first' : '')
    + (e.unsure && e.unsure !== e.turn ? '. Whether an earlier comment of this worker was posted is not known: look at the PR' : '');
  const told = (e, t, text) => text + (t.shown ? '' : '. What the comment left out could not be shown to you: it is in the worker\'s report')
    + (t.warned ? '. Mako has a warning about this report' : '') + noteOf(e);
  function wait(e, t, text) { later(t); if (e.turn === t) set(e, 'waiting', told(e, t, text)); }
  function end(e, t, state, text) { t.over = true; if (e.turn === t) set(e, state, told(e, t, text)); }
  function bar(e, t, b) {
    if (b.end) t.over = true;
    else if (b.state === 'waiting') later(t);
    set(e, b.state, b.text);
  }
  // The gate also stops when it can't read its own record; then its status is null.
  const stopText = () => (((d.gate.stopped() || {}).status === null) ? 'Mako could not read its own record of what it wrote on GitHub, so it writes nothing until you resume it'
    : 'GitHub named a rate limit; every write by Mako has stopped until you resume them');

  function commentsOf(pr) {
    const key = `${pr.repo.toLowerCase()}#${pr.number}`;
    if (!comments.has(key)) {
      const c = { may: null, doubt: false, known: new Set(), last: Promise.resolve() }; // doubt: whether some comment of this PR was posted is not known; known: those that were
      c.step = d.commentsFor(Object.freeze({ repo: pr.repo, number: pr.number }), async () => (c.may ? c.may() : false));
      comments.set(key, c);
    }
    return comments.get(key);
  }

  async function round(e, t) {
    e.step = 'reading the worker\'s report';
    // 1. The report. Read again each round: a claim can be checked later that could not be before.
    let r;
    try { r = await d.receipt(e.lane.pane_id); } catch (err) { fault(`the receipt of pane ${e.lane.pane_id}`, err); }
    if (!r || r.why === 'read_error') { wait(e, t, 'the worker\'s report can\'t be read now; its PR stays as it is'); return; }
    if (r.receipt_state === 'none') {
      end(e, t, 'needs_you', MAKO_LOST.has(r.why) ? 'Mako lost track of the worker\'s report, as after a restart; its PR stays as it is' : 'the worker left no report; its PR stays as it is');
      return;
    }
    if (r.receipt_state !== 'ok' || !r.receipt) { end(e, t, 'needs_you', 'the worker\'s report is unreadable; its PR stays as it is'); return; }
    t.warned = Array.isArray(r.warnings) && r.warnings.length > 0; // never repeated here
    const claims = r.claim_check && r.claim_check.state;
    if (claims === 'mismatch') t.mismatch = true;
    else if (claims === 'match') t.mismatch = false;
    t.checked = claims === 'match';
    if (t.mismatch) { wait(e, t, 'the worker\'s report does not match git or CI; its PR stays as it is'); return; }

    // 2. The PR.
    e.step = 'looking for the PR';
    let found;
    try { found = await d.find({ task_id: e.lane.task_id, lane_id: e.lane.lane_id, repo: e.lane.repo, branch: e.lane.branch }); } catch (err) {
      if (err && Number.isInteger(err.status)) { // as a 429: which answers name a limit was settled there
        await d.gate.limited({ status: 429, headers: err.headers, message: err.message });
        set(e, 'stopped', stopText());
        return;
      }
      throw err;
    }
    const failed = r.receipt.outcome !== 'done';
    if ((!found || found.ok !== true) && failed) { end(e, t, 'needs_you', 'the worker says its work failed, and Mako found no PR of it'); return; }
    if (!found || found.ok !== true) { wait(e, t, `no PR to work on: ${(found && found.reason) || 'it could not be read'}`); return; }
    if (e.turn !== t) return; // a new turn has its own round
    e.number = found.pr.number;

    // 3. The comment, once.
    const comment = String(JSON.stringify(r.receipt.pr_comment)); // a report that came late brings its own
    if (t.commented !== comment) {
      const b = await barred(e, t);
      if (b) { bar(e, t, b); return; }
      e.step = 'posting the worker\'s comment';
      const c = commentsOf(found.pr);
      let bar1 = null;
      const may = async () => { bar1 = await barred(e, t); return bar1 === null && c.may === may; }; // not after the answer
      const post = async () => {
        c.may = may;
        e.posting = true;
        try { return await c.step.post({ lane_id: e.lane.lane_id, receipt: r.receipt }); } catch (err) { fault('the comment', err); return null; } finally { c.may = null; e.posting = false; }
      };
      const answer = c.last.then(post); // one at a time: `may` is this post's own
      c.last = answer;
      const a = (await answer) || { code: 'outcome_unknown' };
      if (a.told === false && a.code !== 'no_comment') { t.shown = false; fault('what a comment left out could not be shown', null); }
      if (a.code === 'outcome_unknown' && !bar1) c.doubt = true;
      if (a.code === 'posted') c.known.add(comment); // two reports can make one comment, so "already sent" alone doesn't say which
      if (a.code !== 'outcome_unknown' && !POSTED.has(a.code) && e.turn !== t) e.missed = true;
      if (bar1 && a.code !== 'posted') { bar(e, t, bar1); return; }
      if (a.code === 'outcome_unknown' || (a.code === 'already_sent' && c.doubt && !c.known.has(comment))) {
        e.unsure = t; // said from the next turn on, until a comment is posted
        end(e, t, 'needs_you', 'whether the worker\'s comment was posted is not known: look at the PR; Mako does not mark it ready');
        return;
      }
      if (POSTED.has(a.code)) {
        t.commented = comment;
        if (a.code === 'posted') { e.missed = false; e.unsure = null; }
      }
      else if (d.gate.stopped()) { set(e, 'stopped', stopText()); return; }
      else {
        // GitHub's own words stand in the reason of its refusal, so that one is said in fixed words.
        const why = a.code === 'refused_by_github' ? 'GitHub refused it' : sliceWhole(String(a.reason), 300);
        const text = `the worker's comment was not posted, so its PR is not marked ready: ${why}`;
        if (PASSING.has(a.code)) wait(e, t, text); else end(e, t, 'needs_you', text);
        return;
      }
    }
    if (failed) { end(e, t, 'needs_you', 'the worker says its work failed; its PR stays as it is'); return; }

    e.step = 'waiting for another PR to be marked ready first';
    await inTurn(() => ready(e, t, found.pr));
  }

  // One PR at a time: two lanes' PRs that conflict would each still see the other as a draft.
  let marking = Promise.resolve();
  function inTurn(fn) {
    const p = marking.then(fn);
    marking = p.catch(() => {});
    return p;
  }

  // 4. Marked ready, or why not. held() is asked again inside the write gate, just before the write.
  async function ready(e, t, pr) {
    e.step = 'marking the PR ready';
    const b = await barred(e, t);
    if (b) { bar(e, t, b); return; }
    let stop = null;
    const held = async () => {
      let w;
      try { w = await d.waits({ ...e.lane }); } catch (err) { fault('what Blue asked for', err); }
      stop = await barred(e, t);
      return stop ? true : w === true || w === false ? w : null; // null: the parts say that it could not be read
    };
    const m = await d.mark({ repo: pr.repo, lane: { pr_number: pr.number, branch: pr.branch }, held });
    if (m.state === 'ready' || m.state === 'already' || m.state === 'unknown') t.over = true;
    // Told even when the worker has begun anew: it happened on GitHub.
    if (m.state === 'ready' || m.state === 'already') set(e, 'ready', told(e, t, t.checked ? m.text : `${m.text}; the worker's report could not be checked against git and CI`));
    else if (m.state === 'unknown') set(e, 'needs_you', told(e, t, m.text));
    else if (d.gate.stopped()) set(e, 'stopped', stopText());
    else if (stop) bar(e, t, stop); // its own reason, not "Blue asked for it to wait"
    else wait(e, t, m.text);
  }

  async function one(e) {
    if (e.untold) send(e);
    const n = await observe(e);
    if (n === 'unread') {
      if (e.unreadSince === null) e.unreadSince = d.now();
      const next = e.turn && !e.turn.over;
      if (d.now() - e.unreadSince >= (next ? UNREAD_MS : UNREAD_WORK_MS) && !(e.turn && e.turn.over)) cover(e, UNREAD, false);
      return;
    }
    e.unreadSince = null;
    uncover(e);
    if (n === 'at_work' && (e.state !== null || noteOf(e))) set(e, 'waiting', `the worker is at work${noteOf(e)}`);
    if (!e.turn) return;
    const t = e.turn;
    if (t.over || d.now() - t.since < RECEIPT_GRACE_MS) return; // the report can land after the state: not the last turn's
    const p = pauseText();
    if (p) { set(e, 'paused', p); return; }
    if (d.gate.stopped()) { set(e, 'stopped', stopText()); return; }
    if (d.now() < t.next && e.state === 'waiting') return;
    try { await round(e, t); } catch (err) { fault(`the PR of ${e.lane.lane_id}`, err); wait(e, t, `Mako met a fault while ${e.step}; it looks again later`); }
  }

  let badLanes = null; // logged once, not at each tick
  function tick() {
    let all;
    try {
      all = d.lanes();
      if (!Array.isArray(all)) throw new TypeError('no list');
    } catch (err) {
      if (badLanes !== 'list') fault('the lanes', err);
      badLanes = 'list';
      return Promise.resolve();
    }
    let bad = null;
    const seen = new Set();
    const runs = [];
    for (const l of all) {
      if (!l || ['task_id', 'lane_id', 'pane_id', 'repo', 'branch'].some((k) => typeof l[k] !== 'string')) {
        if (badLanes !== 'entry') fault('a lane without its names', null);
        badLanes = bad = 'entry';
        continue;
      }
      const key = keyOf(l);
      seen.add(key);
      if (!kept.has(key)) kept.set(key, entryOf(l));
      const e = kept.get(key);
      const moved = e.lane.pane_id !== l.pane_id; // a restarted lane has another pane
      if (moved) { begun(e); e.left = true; }
      if (e.busy !== null) {
        if (!moved) runs.push(observe(e).then(() => {})); // a new turn is seen during a long round too
        if (d.now() - e.busy >= BUSY_MS) cover(e, `Mako is still ${e.step}`, true);
        continue;
      }
      e.lane = l;
      e.left = false;
      e.busy = d.now();
      e.step = 'reading the lane\'s state';
      runs.push(one(e).catch((err) => fault(`lane ${l.lane_id}`, err)).then(() => { e.busy = null; if (e.under && e.under.busy) uncover(e); }));
    }
    badLanes = bad;
    for (const [key, e] of kept) if (!seen.has(key)) { e.turn = null; e.dropped = true; kept.delete(key); } // dropped: a round under way writes no more
    return Promise.all(runs).then(() => {});
  }

  return { onEvent, onState, tick, view: () => [...kept.values()].filter((e) => e.state !== null).map(viewOf) };
}

module.exports = { createLanePrSteps, RETRY_MS, SLOW_RETRY_MS, FIRST_HOUR_MS, BUSY_MS, UNREAD_MS, UNREAD_WORK_MS };
