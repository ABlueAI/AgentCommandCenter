'use strict';
// S18: the brain tab's "Ready to merge" list in "Right now" (docs/DESIGN-BRIEF-1.1.md 4.1, item 7:
// "Ready to merge with PR links"). Main process only; main.js adds it to the trusted
// `brain-right-read` answer as `ready`, and brain-stage.js draws it with textContent.
//
// What counts as ready is what the evening summary already counts (composer/daily-notes.js
// classify): an open PR into this repository by an agent login, marked ready (not a draft), with no
// needs-blue, hold, waits-for-merge or builds-ahead label. Only PR state and labels are read, never
// a PR's body, so no text anyone writes on a PR decides what Mako lists as ready; the panel says
// that each PR's TLDR holds the READY TO MERGE line Blue checks.
//
// GitHub's public REST API with no token (commander-read.js getAll), at most once every
// EVERY_MS: one request a page of 100 open PRs, so 12 an hour with 117 open (2026-12-25). The same 60-an-hour
// unauthenticated limit (docs/COMMANDER.md) is shared with brain-right.js's merges (at most 3 every
// 30 minutes), agent-prs-fallback.js (2 a repository every 15 minutes), agent-remove-fresh.js (at most 20 an
// hour, one a Remove that needs it) and the daily notes. A failed read keeps the last good list, says it
// is old and names the reason; it is never shown as "nothing ready".
//
// Dependencies are passed in (fetch, clock, log), so brain-ready.test.js runs on fixture data.

const commander = require('./commander-read');
const { classify, safeTitle } = require('./composer/daily-notes');

const MINUTE = 60 * 1000;
const EVERY_MS = 10 * MINUTE;
const MAX_LISTED = 50; // more than this are counted, not listed
const FETCH_TIMEOUT_MS = 20 * 1000;

const fromThisRepo = (pr) => !!(pr && pr.head && pr.head.repo && pr.head.repo.full_name === commander.REPO);
function errCode(e) { return String((e && e.code) || (e && e.name) || 'error').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'error'; }
const intoMain = (pr) => !!(pr && pr.base && pr.base.ref === 'main');

function withTimeout(fetchImpl) {
  return (url, opts) => {
    const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
    return fetchImpl(url, timeout ? { ...(opts || {}), signal: timeout } : opts);
  };
}

// Open PRs (GitHub's list) -> { total, items: [{ number, title }] }, lowest number first, as the
// evening summary and the merge-order line list them.
function readyList(open) {
  const ready = classify(open.filter((pr) => fromThisRepo(pr) && intoMain(pr))).ready;
  return {
    total: ready.length,
    items: ready.slice(0, MAX_LISTED).map((pr) => ({ number: Number(pr.number), title: safeTitle(pr.title) })),
  };
}

function createBrainReady(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};
  const fetchImpl = typeof d.fetch === 'function' ? withTimeout(d.fetch) : null;
  // The last good list and when it was read; the last try and its failure, if it failed.
  let good = null;
  let goodAt = null;
  let lastTry = -Infinity;
  let reason = null;
  let busy = null;

  async function fetchOnce() {
    if (!fetchImpl) return { ok: false, reason: 'no-fetch' };
    try {
      const open = await commander.getAll(fetchImpl, `${commander.API}/pulls?state=open&base=main`);
      return { ok: true, list: readyList(open) };
    } catch (e) {
      // A fault here (a PR of an odd shape, a bug) is named by its kind, never blamed on GitHub alone.
      return { ok: false, reason: e instanceof commander.ReadError ? e.code : `internal-error (${errCode(e)})` };
    }
  }

  function answer() {
    const out = { ok: reason === null && good !== null, at: goodAt, total: good ? good.total : 0, items: good ? good.items.slice() : [] };
    if (reason !== null) out.reason = reason;
    else if (good === null) out.reason = 'not-read-yet';
    return out;
  }

  // -> { ok, at, total, items, reason? }. One read at a time: a second call while one runs gets
  // the same answer.
  function read() {
    if (busy) return busy;
    busy = (async () => {
      const t = now();
      if (t - lastTry >= EVERY_MS) {
        lastTry = t;
        const r = await fetchOnce();
        if (r.ok) { good = r.list; goodAt = new Date(t).toISOString(); reason = null; }
        else {
          if (reason !== r.reason) log(`[brain] REFUSED: the PRs ready to merge could not be read from GitHub (${r.reason})`);
          reason = r.reason;
        }
      }
      return answer();
    })().finally(() => { busy = null; });
    return busy;
  }

  // -> the answer as it stands now, at once, and starts a read in the background when one is due.
  // main.js's brain-right-read uses this, so a slow or failed GitHub read (up to the fetch's 20 s a
  // page) never holds back the brief and the merges: the list shows at the panel's next refresh.
  function peek() {
    Promise.resolve().then(read).catch((e) => log(`[brain] REFUSED: the PRs ready to merge could not be read (internal-error: ${errCode(e)})`));
    return answer();
  }

  return { read, peek };
}

module.exports = { createBrainReady, readyList, EVERY_MS, MAX_LISTED };
