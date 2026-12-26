'use strict';
// S67: the commander's one GitHub read (docs/COMMANDER.md "Each tick").
//
// Run on H1 as `node app/commander-read.js` from the commander's clone. It reads GitHub's public
// REST API with no login and no token (Blue, 2026-11-25, PR #289: "No GitHub login or token on H1:
// it reads with git fetch and the public API only"), so it can't write anything, and it prints only
// numbers, booleans and session IDs. No PR title, body or comment text reaches the commander's
// chat, so text anyone can write on GitHub can't steer it.
//
// Output: one line of JSON, the shape `summarize` returns, plus `ok` and, on failure, `error`
// (a fixed code from ERRORS) and `status` (the HTTP status). Exit code 0 when ok, 1 when not.

const { isAgentLogin } = require('../.github/scripts/agent-logins.js');

const REPO = 'ABlueAI/AgentCommandCenter';
const API = 'https://api.github.com/repos/' + REPO;
const HOUR = 60 * 60 * 1000;
const MAX_EVENT_PAGES = 3; // GitHub keeps at most 300 public events.
const PAGE_SIZE = 100;
// Open PRs and claim issues: up to 1,000 of each. Past that the reader fails with `too-many`
// rather than count from a partial listing (Codex's P2 on #289: a lock or claim on a later page
// must not drop out silently). Each page is one of the public API's 60 requests an hour.
const MAX_LIST_PAGES = 10;
const ERRORS = Object.freeze(['rate-limited', 'http-error', 'bad-response', 'network-error', 'internal-error', 'too-many']);

const labelsOf = (pr) => (Array.isArray(pr.labels) ? pr.labels : []).map((l) => String((l && l.name) || ''));
const loginOf = (x) => (x && x.user && typeof x.user.login === 'string' ? x.user.login : '');
const time = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };
const SESSION_ID = /^(S\d{1,3}):/;

// Expiry times of the runner-lock markers in a PR body (docs/RUNNER.md "Claims, locks and markers").
function lockExpiries(body) {
  const out = [];
  const re = /<!--\s*runner-lock:\s*expires=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)/g;
  let m;
  while ((m = re.exec(typeof body === 'string' ? body : '')) !== null) {
    const t = time(m[1]);
    if (Number.isFinite(t)) out.push(t);
  }
  return out;
}

// pulls: GET /pulls?state=open; claimIssues: GET /issues?labels=agent-claimed&state=open;
// events: GET /events pages in order, newest first; eventsReachedHourBack: true only when the
// listing reached an event more than an hour old (AGENTS.md "Agent-account pacing": otherwise the
// count can't be made).
function summarize({ pulls, claimIssues, events, eventsReachedHourBack, now }) {
  const livePRs = [];
  const stalledRunnerPRs = [];
  const claimed = new Set();
  for (const pr of pulls) {
    const n = Number(pr.number);
    if (!Number.isInteger(n)) continue;
    const head = pr.head || {};
    const fromThisRepo = head.repo && head.repo.full_name === REPO;
    if (!fromThisRepo) continue; // fork PRs never count
    const author = loginOf(pr);
    const labels = labelsOf(pr);
    const ref = typeof head.ref === 'string' ? head.ref : '';
    const m = SESSION_ID.exec(typeof pr.title === 'string' ? pr.title : '');
    if (m && (isAgentLogin(author) || author.toLowerCase() === 'ablueai')) claimed.add(m[1]);
    if (labels.includes('runner-status')) continue; // status PRs never count as units
    const hasLiveLock = lockExpiries(pr.body).some((t) => t > now);
    const updated = time(pr.updated_at);
    // A builds-ahead draft waits on its base PR by design (AGENTS.md "How work flows" step 2,
    // "Build ahead", D-115), so it is held, not stalled.
    const held = labels.includes('needs-blue') || labels.includes('waits-for-merge')
      || labels.includes('builds-ahead');
    // Live units as docs/RUNNER.md counts them: open PRs holding a live runner-lock marker.
    if (hasLiveLock) { livePRs.push(n); continue; }
    if (pr.draft === true && ref.startsWith('claude/') && labels.includes('runner') && !held
      && isAgentLogin(author) && Number.isFinite(updated)) stalledRunnerPRs.push(n);
  }
  for (const issue of claimIssues) {
    if (issue.pull_request) continue;
    const m = SESSION_ID.exec(typeof issue.title === 'string' ? issue.title : '');
    if (m && isAgentLogin(loginOf(issue))) claimed.add(m[1]);
  }
  let pushes = 0, writes = 0;
  for (const e of events) {
    const t = time(e.created_at);
    if (!Number.isFinite(t) || now - t > HOUR) continue;
    if (!(e.actor && isAgentLogin(e.actor.login))) continue;
    writes++;
    if (e.type === 'PushEvent') pushes++;
  }
  return {
    liveUnits: livePRs.length,
    livePRs: livePRs.sort((a, b) => a - b),
    stalledRunnerPRs: stalledRunnerPRs.sort((a, b) => a - b),
    claimedSessions: [...claimed].sort(),
    pacingCountable: eventsReachedHourBack === true,
    pushesLastHour: pushes,
    writesLastHour: writes,
  };
}

class ReadError extends Error {
  // resetAt: for rate-limited, the time (ms) GitHub says its limit resets, from x-ratelimit-reset or
  // Retry-After; 0 when GitHub gave none.
  constructor(code, status, resetAt) { super(code); this.code = code; this.status = status; this.resetAt = Number.isFinite(resetAt) && resetAt > 0 ? resetAt : 0; }
}

// The reset time a rate-limited answer gives: Retry-After (seconds from now) first, then
// x-ratelimit-reset (seconds since 1970). -> ms, or 0 when neither is a plain number.
function rateLimitReset(res, now) {
  const get = (k) => (res && res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
  const after = String(get('retry-after') || '').trim();
  if (/^\d{1,6}$/.test(after)) return now + Number(after) * 1000;
  const reset = String(get('x-ratelimit-reset') || '').trim();
  if (/^\d{9,11}$/.test(reset)) return Number(reset) * 1000;
  return 0;
}

async function getJson(fetchImpl, url) {
  if (typeof fetchImpl !== 'function') throw new ReadError('internal-error', 0); // Node older than 18
  let res;
  try {
    // No Authorization header, ever: the public API only (Blue, 2026-11-25).
    res = await fetchImpl(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'mako-commander' } });
  } catch {
    throw new ReadError('network-error', 0);
  }
  if (res.status === 429 || (res.status === 403 && res.headers && res.headers.get && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new ReadError('rate-limited', res.status, rateLimitReset(res, Date.now()));
  }
  if (res.status === 403) {
    const text = await res.text().catch(() => '');
    if (/rate limit|abuse/i.test(text)) throw new ReadError('rate-limited', 403, rateLimitReset(res, Date.now()));
    throw new ReadError('http-error', 403);
  }
  if (!res.ok) throw new ReadError('http-error', res.status);
  let data;
  try { data = await res.json(); } catch { throw new ReadError('bad-response', res.status); }
  if (!Array.isArray(data)) throw new ReadError('bad-response', res.status);
  return data;
}

// Every page of a listing, until a page shorter than PAGE_SIZE. A listing still full after
// MAX_LIST_PAGES pages throws `too-many`: it is never counted from part of the list.
async function getAll(fetchImpl, url) {
  const all = [];
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const batch = await getJson(fetchImpl, url + '&per_page=' + PAGE_SIZE + '&page=' + page);
    all.push(...batch);
    if (batch.length < PAGE_SIZE) return all;
  }
  throw new ReadError('too-many', 0);
}

async function read(fetchImpl, now) {
  const pulls = await getAll(fetchImpl, API + '/pulls?state=open');
  const claimIssues = await getAll(fetchImpl, API + '/issues?state=open&labels=agent-claimed');
  const events = [];
  let reached = false;
  for (let page = 1; page <= MAX_EVENT_PAGES && !reached; page++) {
    const batch = await getJson(fetchImpl, API + '/events?per_page=100&page=' + page);
    events.push(...batch);
    if (batch.some((e) => now - time(e.created_at) > HOUR)) reached = true;
    if (batch.length < 100) break;
  }
  return { ok: true, ...summarize({ pulls, claimIssues, events, eventsReachedHourBack: reached, now }) };
}

async function main() {
  let out;
  try {
    out = await read(globalThis.fetch, Date.now());
  } catch (e) {
    const code = e instanceof ReadError && ERRORS.includes(e.code) ? e.code : 'internal-error';
    out = { ok: false, error: code, status: e instanceof ReadError ? e.status : 0 };
  }
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exitCode = out.ok ? 0 : 1;
}

if (require.main === module) main();

// getJson, getAll and API are shared with S84's daily notes (composer/daily-notes.js), which read the
// same public API with no token.
module.exports = { summarize, lockExpiries, read, getJson, getAll, ReadError, ERRORS, REPO, API, MAX_LIST_PAGES, rateLimitReset };
