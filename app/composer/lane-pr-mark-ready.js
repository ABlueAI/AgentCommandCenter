'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3, "Marking a lane's PR ready"): the one step that takes a
// lane's PR out of draft. Nothing calls this yet. It decides nothing itself: it puts together the parts
// that read (lane-pr-facts.js), decide (lane-pr-ready.js) and allow a write (app-write-gate.js).
//
//   const mark = createMarkReady({ call, read, decide, gate, now? })
//     call(path, body)  one request to api.github.com with the agent token -> { status, headers, message,
//                       data }, whatever the status; throws when no answer came
//     read(input)       the reader's read() -> { facts, unread }
//     decide(facts)     decideReady
//     gate              the write gate: run(fn), one write at a time within the hour's budget; and
//                       limited(answer), which stops every write by the app when a read, too, was told of
//                       a rate limit (#1103's gate has that inside and must hand it out)
//   await mark({ repo, lane, held }) -> { state, text, checks?, unread? }
//     held() true when Blue asked in Mako for this PR to wait, else false; asked again just before the write
//     state  'ready'    GitHub says that it is no draft any more, by this call
//            'already'  it is no draft any more, by someone else's hand; nothing was written
//            'draft'    Mako did not mark it; `text` says which condition and why
//            'refused'  nothing was written, or GitHub said a clear no; `text` says why
//            'unknown'  GitHub gave no clear answer to the write: someone looks at the PR
//     `text` is for the lane's node. It holds this file's words and those of the parts above, never
//     GitHub's own or a comment's. `checks` and `unread` are the decision's and the reader's, for Logs.
//
// GitHub offers this through GraphQL only, and its call takes no commit: it marks whatever the PR is by
// then. So the PR is looked at before the read and once more inside the gate, just before the write: a
// commit, a comment, a label or a hold that came in between means no write. What does not show on the PR
// itself is not read again there: a check that was run again, a `main` that moved, another PR that became
// ready. So the facts may be a minute old at most. Between the last look and the write a change can still
// slip in; a new commit that did is told. Nothing is tried a second time.

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/((?!\.{1,2}$)[\w.-]{1,100})$/;
const MAX_AGE_MS = 60 * 1000;
// GraphQL's clear no's. Any other fault may have come after the PR was marked.
const REFUSALS = new Set(['FORBIDDEN', 'NOT_FOUND', 'UNPROCESSABLE', 'INSUFFICIENT_SCOPES', 'UNAUTHORIZED']);
const LIMIT_WORDS = /rate[ _-]?limit|abuse/i;

const LOOK = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { id number state isDraft headRefOid updatedAt } } }`;
const MARK = `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) {
  pullRequest { id isDraft headRefOid } } }`;

const UNKNOWN = 'it is not known whether the PR was marked ready';
const ALREADY = 'already marked ready, by someone else, while Mako looked at it';
const isStr = (v) => typeof v === 'string' && v !== '';
const header = (h, name) => (h ? (typeof h.get === 'function' ? h.get(name) : h[name]) : null);

// A GraphQL answer in the shape the gate takes. GraphQL says "rate limit" with a 200, in words that
// aren't certain; it becomes the 429 the gate knows. `fault` is a short name for any other error.
function answerOf(r) {
  const d = r && r.data && typeof r.data === 'object' ? r.data : {};
  const errors = Array.isArray(d.errors) ? d.errors.filter(Boolean) : [];
  const failed = errors.length > 0 || !d.data;
  const words = [r && r.message, ...errors.flatMap((e) => [e.type, e.code, e.extensions && e.extensions.code, e.message])];
  const limit = r && r.status === 200 && failed && (header(r.headers, 'x-ratelimit-remaining') === '0' || !!header(r.headers, 'retry-after')
    || words.some((w) => isStr(w) && LIMIT_WORDS.test(w)));
  const type = errors.map((e) => e.type).find((t) => /^[A-Z_]{1,40}$/.test(t));
  return { status: limit ? 429 : r && r.status, headers: r && r.headers, message: r && r.message,
    fault: failed ? type || 'no usable answer' : null, data: d.data || null };
}
// What went wrong, by a short name only: an error's own words can hold anything.
const kindOf = (e) => (e && Number.isInteger(e.status) ? `HTTP ${e.status}` : (e && [e.code, e.name].find((w) => typeof w === 'string' && /^\w{2,40}$/.test(w))) || 'error');
const isLimit = (x) => !!x && (x.status === 429 || (x.status === 403 && (header(x.headers, 'x-ratelimit-remaining') === '0' || !!header(x.headers, 'retry-after')
  || LIMIT_WORDS.test(String(x.message || '')))));

// The same open PR, a draft before and none now.
const markedMeanwhile = (was, is) => was.id === is.id && is.state === 'OPEN' && was.isDraft && !is.isDraft;

function createMarkReady(deps) {
  const d = deps || {};
  for (const n of ['call', 'read', 'decide']) if (typeof d[n] !== 'function') throw new TypeError(`marking a PR ready needs ${n}`);
  if (!d.gate || typeof d.gate.run !== 'function' || typeof d.gate.limited !== 'function') throw new TypeError('marking a PR ready needs the write gate');

  const now = typeof d.now === 'function' ? d.now : Date.now;

  // The PR as it is now, or { problem }, with `limit` when GitHub named a rate limit.
  async function look(vars) {
    let a;
    try { a = answerOf(await d.call('/graphql', { query: LOOK, variables: vars })); } catch (e) { return isLimit(e) ? { limit: e } : { problem: `GitHub gave no answer about the PR (${kindOf(e)})` }; }
    if (isLimit(a)) return { limit: a };
    const p = a.status === 200 && !a.fault && a.data && a.data.repository && a.data.repository.pullRequest;
    if (!p) return { problem: `GitHub didn't show the PR (${a.status === 200 ? a.fault || 'no usable answer' : `HTTP ${a.status}`})` };
    if (!isStr(p.id) || p.number !== vars.number || !SHA.test(p.headRefOid) || typeof p.isDraft !== 'boolean' || !isStr(p.updatedAt)) return { problem: 'GitHub\'s answer about the PR could not be read' };
    return { pr: p };
  }
  async function stopped(limit) {
    // As a 429: which words name a limit is settled here, not a second time there.
    const r = await d.gate.limited({ status: 429, headers: limit.headers, message: limit.message });
    return { state: 'refused', text: `not marked ready: GitHub named a rate limit; ${r ? 'every write by Mako has stopped' : 'whether Mako\'s other writes have stopped is not known'}` };
  }

  return async function markReady({ repo, lane, held } = {}) {
    const [, owner, name] = (isStr(repo) && REPO.exec(repo)) || [];
    if (!owner || !lane || !Number.isSafeInteger(lane.pr_number) || lane.pr_number < 1 || typeof held !== 'function') throw new TypeError('marking a PR ready needs a repository, the lane\'s PR number and held()');
    const vars = { owner, name, number: lane.pr_number };

    const before = await look(vars);
    if (before.limit) return stopped(before.limit);
    if (before.problem) return { state: 'draft', text: `not marked ready: ${before.problem}` };

    let got;
    const readAt = now(); // from its start: the first thing read is the oldest
    try { got = await d.read({ repo, lane, app_hold: await held() }); } catch (e) {
      if (isLimit(e)) return stopped(e);
      if (!e || e.code !== 'moved') return { state: 'draft', text: `not marked ready: the PR could not be read (${kindOf(e)})` };
      // What moved may be that someone marked it ready: then it must not be called a draft.
      const after = await look(vars);
      if (after.limit) return stopped(after.limit);
      if (after.problem) return { state: 'draft', text: `not marked ready: the PR changed while Mako read it, and then ${after.problem}` };
      if (markedMeanwhile(before.pr, after.pr)) return { state: 'already', text: ALREADY };
      return { state: 'draft', text: 'not marked ready: the PR changed while Mako read it' };
    }
    const { facts, unread } = got;
    const says = d.decide(facts);
    const more = { checks: says.checks, unread };
    if (says.already === true) return { state: 'already', text: says.text, ...more };
    if (says.ready !== true) return { state: 'draft', text: says.text, ...more };
    if (says.number !== lane.pr_number || says.head_sha !== before.pr.headRefOid) return { state: 'draft', text: 'not marked ready: the decision was about another commit', ...more };

    // Inside the gate: the last look, then the write. `why` is set when nothing was written.
    let why = null;
    let sent = false;
    let already = false;
    let over = false; // the gate gave up waiting: a look that answers after that must not write any more
    const r = await d.gate.run(async () => {
      const last = await look(vars);
      if (last.limit) return { status: 429, headers: last.limit.headers, message: last.limit.message };
      if (last.pr && markedMeanwhile(before.pr, last.pr)) { already = true; return { status: 200 }; }
      let hold;
      try { hold = await held(); } catch { /* not a plain false */ }
      why = last.problem || (['id', 'state', 'isDraft', 'headRefOid', 'updatedAt'].some((k) => last.pr[k] !== before.pr[k]) ? 'the PR changed since Mako read it' : null)
        || (hold === true ? 'Blue asked in Mako for it to wait' : hold !== false ? 'what Blue asked for in Mako could not be read' : null)
        || (now() - readAt > MAX_AGE_MS ? 'what Mako read is more than a minute old' : null);
      if (why || over) return { status: 200 };
      sent = true;
      return answerOf(await d.call('/graphql', { query: MARK, variables: { id: last.pr.id } }));
    });
    over = true;
    if (already) return { state: 'already', text: ALREADY, ...more };
    if (why) return { state: 'draft', text: `not marked ready: ${why}`, ...more };
    if (!r || r.ok !== true) {
      const code = r && r.code;
      const status = r && r.answer && Number.isInteger(r.answer.status) ? ` (HTTP ${r.answer.status})` : '';
      if (sent && (!r || code === 'outcome_unknown')) return { state: 'unknown', text: `${UNKNOWN}: GitHub gave no clear answer${status}`, ...more };
      // The gate's reason for a refusal of GitHub's quotes it; its other reasons are its own words.
      const reason = !r ? 'the write gate gave no answer' : code === 'outcome_unknown' ? 'GitHub didn\'t answer the last look in time; nothing was written'
        : code === 'refused_by_github' ? `GitHub refused it${status}` : r.reason;
      return { state: 'refused', text: `not marked ready: ${reason}`, ...more };
    }
    const a = r.answer || {};
    const payload = a.data && a.data.markPullRequestReadyForReview;
    if (REFUSALS.has(a.fault) && !payload) return { state: 'refused', text: `not marked ready: GitHub refused it (${a.fault})`, ...more };
    if (a.fault) return { state: 'unknown', text: `${UNKNOWN}: GitHub answered with a fault (${a.fault})`, ...more };
    const done = payload && payload.pullRequest;
    if (!done || done.id !== before.pr.id || done.isDraft !== false) return { state: 'unknown', text: `${UNKNOWN}: GitHub's answer doesn't say so`, ...more };
    // Someone pushed in the moment between the look and the write: the PR is ready with a commit nobody checked.
    if (done.headRefOid !== before.pr.headRefOid) return { state: 'unknown', text: 'the PR was marked ready, but a new commit came in at the same moment: look at it, or put it back to draft', ...more };
    return { state: 'ready', text: 'marked ready', ...more };
  };
}

module.exports = { createMarkReady, LOOK, MARK };
