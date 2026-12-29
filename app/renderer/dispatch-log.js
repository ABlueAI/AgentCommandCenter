'use strict';
// S82: the control room's dispatch log (docs/COMPOSER-V1.md "V5": "The same list is the control
// room's dispatch log: who started what, when, with which model, and why").
//
// Built from S76's event log, the records `composer-log-read` returns (S81, app/composer/log-ipc.js).
// One row per `intent` record whose action is start or resume, newest first:
//   when    the record's time, shown in the PC's local time (localTime)
//   who     from the lane's tier: Tier 1 starts by itself (Mako); Tier 2 waited for Blue's "start";
//           Tier 3 for his safe phrase (A2)
//   what    the task and lane, the provider, the role and the repo
//   model   the model and effort
//   why     the brief's first line (the brief says what the lane is for), from the lane's first
//           send when its start carries none (a Claude start); "no brief recorded" if neither has one
//   now     the lane's latest pane state from later `state` records (its pane is the first pane a
//           state record ties to that lane after the start or resume, as S76's recovery fold
//           does), or "not started yet"
// A record that isn't an object of the expected shape is counted in `skipped`, never dropped
// silently; the caller shows the count. Every value is shown as text only (renderRows).
//
// Dual browser-<script> / CommonJS module; tested in plain node (dispatch-log.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccDispatchLog = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const MAX_ROWS = 200;
  const WHY_MAX = 160;
  const TIER_WHO = Object.freeze({ 1: 'Mako (Tier 1, by itself)', 2: 'Blue said "start" (Tier 2)', 3: 'Blue\'s safe phrase (Tier 3)' });
  const STATE_WORDS = Object.freeze({
    starting: 'starting', working: 'working', needs_you: 'needs you', turn_ended: 'turn ended', paused: 'paused',
    stalled: 'stalled', waiting_for_reset: 'waiting for the usage reset', gone: 'pane gone',
  });

  function text(v, max) {
    // eslint-disable-next-line no-control-regex
    const s = String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  // Worker C item 6 (3): a record's time in the PC's local time, "YYYY-MM-DD HH:MM", as Blue reads
  // the clock; a time that can't be read is shown as it came.
  function localTime(iso) {
    const d = new Date(typeof iso === 'string' ? iso : NaN);
    if (Number.isNaN(d.getTime())) return text(iso, 40);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function firstLine(brief) {
    if (typeof brief !== 'string') return '';
    const line = brief.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean);
    return line ? text(line, WHY_MAX) : '';
  }

  // records: the event log's records (oldest first). -> { rows, skipped }
  function buildDispatchLog(records) {
    const list = Array.isArray(records) ? records : [];
    const rows = [];
    const laneKey = (t, l) => `${t}|${l}`;
    const byLane = new Map(); // laneKey -> rows of that lane (a resume adds a row)
    const paneLane = new Map(); // pane_id -> laneKey
    const lanePane = new Map(); // laneKey -> pane_id of its latest start
    // laneKey -> the panes a resume named as the one it left (recovery.js foldTasks' `resumed_from`):
    // their late lane-qualified records never bind the lane again. Only a named pane is excluded:
    // pane ids restart at pty0 on every launch, so a pane the lane had in an earlier run may be
    // handed out again to the resume itself (adapters.js, the resume intent's pane_id).
    const leftBehind = new Map();
    const needsWhy = new Set(); // rows whose start or resume carried no brief, until a send gives one
    let skipped = 0;
    for (const r of list) {
      if (!r || typeof r !== 'object' || typeof r.kind !== 'string') { skipped += 1; continue; }
      if (r.kind === 'intent') {
        if (typeof r.task_id !== 'string' || typeof r.lane_id !== 'string' || typeof r.at !== 'string') { skipped += 1; continue; }
        const key = laneKey(r.task_id, r.lane_id);
        if (r.action !== 'start' && r.action !== 'resume') {
          // A send or interrupt names the lane's running pane.
          if (r.pane_id && !lanePane.has(key)) { paneLane.set(r.pane_id, key); lanePane.set(key, r.pane_id); }
          // Worker C item 6 (3): a Claude start carries no brief (adapters.js start); the lane's
          // words go in with its first send, so the row's why is that send's first line. Only the
          // lane's current pane counts, and only the first send that has words.
          const laneRows = byLane.get(key);
          const last = laneRows && laneRows[laneRows.length - 1];
          if (r.action === 'send' && last && needsWhy.has(last) && (!r.pane_id || lanePane.get(key) === r.pane_id)) {
            const w = firstLine(r.brief);
            if (w) { last.why = w; needsWhy.delete(last); }
          }
          continue;
        }
        // A start or resume runs in a new pane (S76): the pane a resume names is the old one, so
        // the lane waits for the first state record that ties a pane to it, and never takes back
        // the pane it left.
        // The lane's bound pane stops speaking for it (an id that comes back binds again through
        // its lane-qualified "starting" record, below).
        if (lanePane.has(key) && paneLane.get(lanePane.get(key)) === key) paneLane.delete(lanePane.get(key));
        if (r.action === 'resume' && typeof r.pane_id === 'string') {
          if (paneLane.get(r.pane_id) === key) paneLane.delete(r.pane_id);
          leftBehind.set(key, r.pane_id);
        } else {
          leftBehind.delete(key);
        }
        lanePane.delete(key);
        const row = {
          at: text(r.at, 40),
          action: r.action,
          who: TIER_WHO[r.tier] || `Tier ${text(r.tier, 4)}`,
          task: text(r.task_id, 64),
          lane: text(r.lane_id, 64),
          provider: text(r.provider, 20),
          role: text(r.role || '', 64),
          repo: text(r.repo || '', 100),
          model: text(r.model, 40),
          effort: text(r.effort, 10),
          tier: r.tier,
          why: firstLine(r.brief) || 'no brief recorded',
          now: 'not started yet',
        };
        rows.push(row);
        if (!firstLine(r.brief)) needsWhy.add(row);
        if (!byLane.has(key)) byLane.set(key, []);
        byLane.get(key).push(row);
      } else if (r.kind === 'state') {
        if (typeof r.pane_id !== 'string' || typeof r.to !== 'string') { skipped += 1; continue; }
        let key = paneLane.get(r.pane_id);
        if (typeof r.lane_id === 'string' && typeof r.task_id === 'string') {
          const k2 = laneKey(r.task_id, r.lane_id);
          // A new pane's first record is "starting" (adapters.js launchAndRecord); a pane never says
          // it again, so "starting" binds even an id the lane had before.
          if (!lanePane.has(k2) && (r.to === 'starting' || leftBehind.get(k2) !== r.pane_id)) { key = k2; paneLane.set(r.pane_id, key); lanePane.set(key, r.pane_id); }
        }
        if (!key) continue;
        // Only the lane's current pane moves its row (an old pane's late report is not the lane's).
        if (lanePane.has(key) && lanePane.get(key) !== r.pane_id) continue;
        const laneRows = byLane.get(key);
        if (laneRows && laneRows.length) laneRows[laneRows.length - 1].now = STATE_WORDS[r.to] || text(r.to, 30);
      }
    }
    rows.reverse();
    return { rows: rows.slice(0, MAX_ROWS), skipped, more: Math.max(0, rows.length - MAX_ROWS) };
  }

  function h(doc, tag, cls, txt) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (txt !== undefined) el.textContent = txt;
    return el;
  }

  // The control room's list. Text only: every value goes through textContent. `read` is the
  // composer-log-read result the log was built from ({ unreadable, truncated }), optional.
  function renderRows(doc, log, read) {
    const frag = doc.createDocumentFragment();
    if (!log.rows.length) frag.appendChild(h(doc, 'p', 'mk-meta mk-dispatch-empty', 'Nothing started yet.'));
    for (const r of log.rows) {
      const li = h(doc, 'li', 'mk-dispatch-row');
      li.setAttribute('data-lane', r.lane);
      li.appendChild(h(doc, 'span', 'mk-dispatch-when', localTime(r.at)));
      li.appendChild(h(doc, 'span', 'mk-dispatch-what', `${r.action === 'resume' ? 'Resumed' : 'Started'} ${r.task} / ${r.lane}${r.role ? ` (${r.role})` : ''}${r.repo ? ` in ${r.repo}` : ''}`));
      li.appendChild(h(doc, 'span', 'mk-dispatch-model', `${r.provider} ${r.model}, ${r.effort}`));
      li.appendChild(h(doc, 'span', 'mk-dispatch-who', r.who));
      li.appendChild(h(doc, 'span', 'mk-dispatch-why', `Why: ${r.why}`));
      li.appendChild(h(doc, 'span', 'mk-dispatch-now', `Now: ${r.now}`));
      frag.appendChild(li);
    }
    if (log.more) frag.appendChild(h(doc, 'p', 'mk-meta', `${log.more} older starts are in the event log.`));
    if (log.skipped) frag.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${log.skipped} log record${log.skipped === 1 ? '' : 's'} couldn't be read for this list.`));
    // From the event-log read itself (log-ipc.js): lines it couldn't parse, and a read that began
    // after the log's start. Either can hide a start, so each is said, never dropped.
    const unreadable = read && Number.isInteger(read.unreadable) && read.unreadable > 0 ? read.unreadable : 0;
    if (unreadable) frag.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${unreadable} event-log line${unreadable === 1 ? '' : 's'} couldn't be parsed; a start on ${unreadable === 1 ? 'it' : 'them'} is not listed.`, { 'data-dispatch': 'unreadable' }));
    if (read && read.truncated === true) frag.appendChild(h(doc, 'p', 'mk-meta', 'The event log is longer than one read: starts older than the read are not listed.', { 'data-dispatch': 'truncated' }));
    return frag;
  }

  return { MAX_ROWS, TIER_WHO, STATE_WORDS, buildDispatchLog, renderRows, firstLine, localTime };
});
