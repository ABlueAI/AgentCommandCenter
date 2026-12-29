'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3, "Who and how much"): the app's own GitHub calls: whose
// token it is, how much the agent account wrote in the last hour, and one comment on a PR. Nothing
// calls this yet: the write gate and the comment's text are in their own files, and main.js wires them.
//
//   const github = createAppGithub({ token, repos, fetchImpl, callMs? })
//     token()    the agent token, from Mako's key setup in the main process; read again for each call
//     repos()    every repository ('owner/name') the agent account writes to
//     fetchImpl  the global fetch
//   github.login()          -> the login GitHub gives that token
//   github.countWrites()    -> { count, pushes, complete, short }: the agent accounts' writes GitHub lists
//                              for the last hour, by GitHub's own clock. `complete` is false when a
//                              listing didn't reach a whole hour back (`short` names each): then
//                              nothing may be written (AGENTS.md "Agent-account pacing"). The count is a
//                              floor even when complete: GitHub lists writes late and leaves out some
//                              labels and reactions. So the caller adds its own writes and stops at 100
//                              of the 120, as the write gate does
//   github.send({ repo, number, body })  posts one comment -> GitHub's answer, whatever its status:
//                              { status, headers, message, url }. `repo` is GitHub's 'owner/name',
//                              not the name Mako's rail shows, and must be one of repos(), so that
//                              no comment goes where nothing is counted
//
// The two reads throw when GitHub refuses, with `status`, `headers` and `message` on the error, so that
// the gate sees a rate limit in a read as well. A call with no answer throws with a `code`, and
// `detail` says what kind of fault it was; after `no_token`, `bad_repos` or `bad_target` nothing had left
// Mako. A count that failed says `where`. Nothing is tried a second time. The token goes to
// api.github.com only, a redirect is never followed, and no error holds the token or fetch's own
// words, which can quote a header.
//
// The count needs two listings. The events listing has the comments and PR changes, but its pushes
// can come a day late, among today's events (measured 2026-12-28, 13:08 UTC, on this repository:
// its 300 events held no push of that day, which had 86, and 21 of the two days before). So pushes are
// counted from the repository's activity listing. The other events come out of order too, by up to 27
// minutes that day, so one old event proves nothing: the count ends only after a page that closes a run
// of OLD_RUN of them, or when the whole listing was read and holds anything old. GitHub documents none of
// this. OLD_RUN is measured: that day's events, replayed from 200 starting points at 1 to 4 times the
// day's pace, gave no short count called complete with 5, 10 or 20 in a row; one alone gave 6.

const { isAgentLogin } = require('../../.github/scripts/agent-logins');
const { isAgentToken } = require('../agent-git-env');

const API = 'https://api.github.com';
const HOUR_MS = 60 * 60 * 1000;
const CALL_MS = 25 * 1000;
// The kinds of fault that are safe to name: fetch's own words are not.
const NET_FAULT = /^(?:E[A-Z_]{3,30}|UND_ERR_[A-Z_]{3,30}|CERT_[A-Z_]{3,30}|[A-Z_]{3,30}_CERT[A-Z_]{0,30})$/;
const PAGE_SIZE = 100;
const MAX_EVENT_PAGES = 3; // GitHub lists at most 300 events, and refuses a fourth page
const OLD_RUN = 10; // this many old events in a row, pushes and the like not counted: an hour back is reached
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/;

const REASONS = Object.freeze({
  no_token: 'Mako has no agent token it can use; save it again in Mako',
  bad_repos: 'the repositories the agent account writes to are not known',
  bad_target: 'the comment has no repository Mako counts writes for, or no usable PR number or text',
  no_answer: 'GitHub gave no answer',
  bad_answer: 'GitHub\'s answer could not be read',
});
const fail = (code, detail) => Object.assign(new Error(detail ? `${REASONS[code]} (${detail})` : REASONS[code]), { code, ...(detail ? { detail } : {}) });
function faultOf(e) {
  if (e && e.name === 'TimeoutError') return 'timeout';
  const code = e && ((e.cause && e.cause.code) || e.code);
  return typeof code === 'string' && NET_FAULT.test(code) ? code : 'unexpected';
}

function createAppGithub(deps) {
  const d = deps || {};
  for (const n of ['token', 'repos', 'fetchImpl']) if (typeof d[n] !== 'function') throw new TypeError(`the app's GitHub calls need ${n}`);
  const callMs = d.callMs === undefined ? CALL_MS : d.callMs;
  if (!Number.isInteger(callMs) || callMs < 1) throw new TypeError('the app\'s GitHub calls need callMs in whole milliseconds');

  // One call. Resolves { status, headers, message, data }; `data` is undefined when it isn't JSON.
  async function call(path, body) {
    let token;
    try { token = await d.token(); } catch { throw fail('no_token'); }
    if (!isAgentToken(token)) throw fail('no_token');
    const request = {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'mako-app',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(callMs),
    };
    let status, headers, text;
    try {
      const res = await d.fetchImpl(API + path, request);
      ({ status, headers } = res);
      // The status is GitHub's answer already: a body that breaks off takes nothing from it.
      try { text = await res.text(); } catch { text = ''; }
    } catch (e) { throw fail('no_answer', faultOf(e)); }
    let data;
    try { data = JSON.parse(text); } catch { /* said by `undefined` */ }
    return { status, headers, message: data && typeof data.message === 'string' ? data.message : '', data };
  }

  async function read(path) {
    const r = await call(path);
    if (r.status !== 200) throw Object.assign(new Error(r.message || `HTTP ${r.status}`), { status: r.status, headers: r.headers });
    if (r.data === undefined) throw fail('bad_answer');
    return r;
  }

  const timeOf = (x) => {
    const t = typeof x === 'string' ? Date.parse(x) : NaN;
    if (!Number.isFinite(t)) throw fail('bad_answer');
    return t;
  };
  const byAgent = (e) => {
    if (!e.actor || typeof e.actor.login !== 'string') throw fail('bad_answer');
    return isAgentLogin(e.actor.login);
  };
  // One page of a listing. `since`: an hour before GitHub's own clock, so a wrong clock on this PC
  // moves nothing. `more`: GitHub says another page follows.
  async function list(path) {
    const r = await read(path);
    if (!Array.isArray(r.data)) throw fail('bad_answer');
    return { page: r.data, since: timeOf(r.headers.get('date')) - HOUR_MS, more: /\brel="?next\b/.test(r.headers.get('link') || '') };
  }

  // Pushes, new and deleted branches: the last day, newest first. One page: a full one that is all
  // from the last hour is far past the budget, or not the agents' own.
  async function pushesIn(repo) {
    const { page, since, more } = await list(`/repos/${repo}/activity?time_period=day&per_page=${PAGE_SIZE}`);
    let count = 0, reached = page.length < PAGE_SIZE && !more;
    for (const a of page) {
      if (timeOf(a && a.timestamp) < since) reached = true;
      else if (byAgent(a)) count += 1;
    }
    return { count, reached };
  }

  // What a git push makes, which this listing can have late. The activity listing has all but tags.
  const isGit = (e) => e.type === 'PushEvent' || e.type === 'CreateEvent' || e.type === 'DeleteEvent';
  const inActivity = (e) => e.type === 'PushEvent' || (isGit(e) && !!e.payload && e.payload.ref_type === 'branch');

  async function eventsIn(repo) {
    const seen = new Set(); // an event moves to the next page when a new one comes in between
    let count = 0, anyOld = false, oldRun = 0; // oldRun: how many of the last events read are old, in a row
    for (let n = 1; n <= MAX_EVENT_PAGES; n++) {
      const { page, since, more } = await list(`/repos/${repo}/events?per_page=${PAGE_SIZE}&page=${n}`);
      for (const e of page) {
        const old = timeOf(e && e.created_at) < since;
        if (typeof e.id !== 'string' || typeof e.type !== 'string') throw fail('bad_answer');
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        if (old) anyOld = true;
        if (!isGit(e)) oldRun = old ? oldRun + 1 : 0;
        if (old || inActivity(e) || !byAgent(e)) continue;
        count += 1;
      }
      if (oldRun >= OLD_RUN) return { count, reached: true };
      // The whole listing was read: anything old in it, a push too, shows that it goes back an hour. Not
      // on the last page GitHub gives: its cap may have ended that one.
      if (page.length < PAGE_SIZE && !more) return { count, reached: anyOld && n < MAX_EVENT_PAGES };
    }
    return { count, reached: false };
  }

  async function knownRepos() {
    let repos;
    try { repos = await d.repos(); } catch { throw fail('bad_repos'); }
    if (!Array.isArray(repos) || repos.length === 0 || !repos.every((r) => typeof r === 'string' && REPO.test(r))) throw fail('bad_repos');
    return new Set(repos.map((r) => r.toLowerCase()));
  }

  return {
    async login() {
      const { data: user } = await read('/user');
      if (!user || typeof user.login !== 'string' || user.login === '') throw fail('bad_answer');
      return user.login;
    },

    async countWrites() {
      let count = 0, pushes = 0;
      const short = [];
      // One after another: the first refusal ends it, and none is lost behind another.
      for (const repo of await knownRepos()) {
        for (const [listing, read1] of [['activity', pushesIn], ['events', eventsIn]]) {
          let r;
          try { r = await read1(repo); } catch (e) { throw Object.assign(e, { where: `${repo} ${listing}` }); }
          count += r.count;
          if (listing === 'activity') pushes += r.count;
          if (!r.reached) short.push(`${repo} ${listing}`);
        }
      }
      return { count, pushes, complete: short.length === 0, short };
    },

    async send({ repo, number, body } = {}) {
      if (typeof repo !== 'string' || !REPO.test(repo) || !Number.isSafeInteger(number) || number < 1
        || typeof body !== 'string' || body.trim() === '') throw fail('bad_target');
      if (!(await knownRepos()).has(repo.toLowerCase())) throw fail('bad_target');
      const r = await call(`/repos/${repo}/issues/${number}/comments`, { body });
      const url = r.status === 201 && r.data && typeof r.data.html_url === 'string' ? r.data.html_url : null;
      return { status: r.status, headers: r.headers, message: r.message, url };
    },
  };
}

module.exports = { createAppGithub, REASONS, API, CALL_MS };
