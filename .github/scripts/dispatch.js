'use strict';
// R4, the dispatcher (version 1): decision logic for .github/workflows/dispatch.yml, kept here so it
// runs on fixtures (dispatch.test.js). It spends no Claude tokens: it applies docs/WORKER.md step 0's
// rules to GitHub's state and says what a worker would take, keeps one "Merge list" issue, raises a
// dead-man alert there, and (only where the workflow gives it a fire token) starts a worker run.
//
// docs/WORKER.md step 0 is the source of truth; when this file and it disagree, it wins and this
// file is fixed. Every reading of GitHub data that only approximates a step-0 rule says so below.
//
// Trust: PR titles, bodies and comments are data. This file only matches them against fixed
// patterns (an R-item title, the TLDR's "Ready to merge" line, a lock marker); it never runs them,
// and the only text it sends to a worker is an item ID it built itself (`R2` or `PR #672`).

const { lockExpiries } = require('../../app/commander-read.js');
const { isAgentLogin, sameLogin } = require('./agent-logins.js');

const AGENT = 'ABlueAgent';
const CODEX_BOT = 'chatgpt-codex-connector[bot]';
const BOT = 'github-actions[bot]';
const HUMAN = 'ABlueAI'; // Blue: he can't approve a PR whose latest commit he pushed (AGENTS.md "No PR work under ABlueAI's login")
const R_ITEMS = ['R1', 'R2', 'R3', 'R4', 'R5'];
// Parked by Blue (D-158; docs/WORKER.md step 0): no work on R6's PR (#676) or on R7 until he says so,
// whatever their labels or PR text say, so their agent PRs are never on a work list (Codex finding on
// 1de379a). Remove an ID here in the PR that records Blue releasing it.
const PARKED_ITEMS = ['R6', 'R7'];
const PARKED_PRS = [676];
const isParked = (pr) => PARKED_PRS.includes(pr.number) || PARKED_ITEMS.some((id) => (pr.title || '').startsWith(`${id}:`));
const QUIET_MINUTES = 20; // step 0 e: skip a PR pushed to or commented on in the last 20 minutes
const DEAD_MAN_MINUTES = 60; // work waiting this long with no worker activity raises an alert
const FIRE_LIMIT_PER_HOUR = 30; // the /fire limit per routine (worker prompt)
const FIRE_BUDGET_PER_HOUR = 6; // ours: well under the limit
const FIRE_GAP_MINUTES = 10; // and never two fires within 10 minutes, whatever event runs the dispatcher
const MERGE_LIST_TITLE = 'Merge list';
const MARKER = '<!-- mako-dispatch:merge-list -->';
const ALERT_MARKER = '<!-- mako-dispatch:dead-man -->';
const FIRE_LOG = /<!-- mako-dispatch:fires=([0-9TZ:,.-]*) -->/;

const t = (iso) => (iso ? Date.parse(iso) : NaN);
const minutesAgo = (iso, now) => (now - t(iso)) / 60000;
const noMentions = (text) => String(text).replace(/@(?=[A-Za-z0-9])/g, 'at-');

// ---------- per-PR facts (pure) ----------

// pr: GET /pulls/{n} plus what the API layer adds: checks (the latest check run of each job on the
// head), allChecks (every check run on the head, re-runs included), headDate (the
// head commit's committer date: GitHub gives no push time over REST, so this and the first check
// run's start stand in for it),
// comments (issue comments), reviews, reviewComments, reactions (on the PR), blockers ({ n: state }
// for the PRs a waits-for-merge line names), headPusher (the login that pushed the head, from
// GitHub's activity list; null when no push of the head was found or the read failed).
function facts(pr, now) {
  const labels = (pr.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  // The dispatcher's own jobs post check runs on PR heads too; they are not the PR's CI.
  const checks = (pr.checks || []).filter((c) => !/^dispatcher-/.test(c.name || ''));
  // When the head arrived: its commit date, or the first CI check run on it if that started later (a
  // head committed before the last reviews but pushed after them; Codex finding on 29946b5). This is
  // docs/RUNNER.md's "Reviewed head" fallback: after the first check run on the head started. It is
  // read from every run on the head (allChecks), not only the latest of each job: a CI re-run on the
  // same head starts new runs, and the latest alone would move the head's arrival past the reviews
  // and make both passes look stale (Codex finding on 1de379a).
  const arrival = (pr.allChecks || pr.checks || []).filter((c) => !/^dispatcher-/.test(c.name || ''));
  const firstCheck = Math.min(...[...arrival, ...checks].map((c) => t(c.started_at || c.created_at)).filter(Number.isFinite));
  const head = Number.isFinite(firstCheck) ? Math.max(t(pr.headDate) || 0, firstCheck) : t(pr.headDate);
  const headSha = (pr.head && pr.head.sha) || '';
  const done = checks.filter((c) => c.status === 'completed');
  const failedCheck = done.some((c) => ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(c.conclusion));
  const ciGreen = checks.length > 0 && done.length === checks.length && !failedCheck;
  const codexThumb = (pr.reactions || []).some((r) => r.user && r.user.login === CODEX_BOT && r.content === '+1' && t(r.created_at) > head);
  // "Codex left a review or an inline finding that nobody has answered", tracked per finding (Codex
  // finding on d3b54ef: an agent's handover comment elsewhere on the PR answers nothing):
  // - an inline finding (a Codex review comment that starts a thread) is answered by an agent reply
  //   in its own thread (`in_reply_to_id`) posted after it, or by a Codex 👍 given after it and after
  //   the head (Codex passed a head that holds the fix; run 6 finding: a fix with no reply);
  // - a Codex review with a body is answered through its inline findings when it has any (each one
  //   answered as above); with none, by a push after it (the head commit's date), an agent comment
  //   after it that links that review (`#pullrequestreview-<id>`), or a Codex 👍 given after it and
  //   after the head; a clean review (Codex reporting no major issues) asks nothing.
  const reviewComments = pr.reviewComments || [];
  const agentReplied = (c) => reviewComments.some((r) => r.in_reply_to_id === c.id && r.user && isAgentLogin(r.user.login) && t(r.created_at) > t(c.created_at));
  const codexInline = reviewComments.filter((c) => c.user && c.user.login === CODEX_BOT && !c.in_reply_to_id);
  const codexThumbs = (pr.reactions || []).filter((r) => r.user && r.user.login === CODEX_BOT && r.content === '+1' && t(r.created_at) > head).map((r) => t(r.created_at));
  const passedSince = (c) => codexThumbs.some((x) => x > t(c.created_at));
  const inlineOpen = codexInline.some((c) => !agentReplied(c) && !passedSince(c));
  // A clean review (Codex reporting no major issues) asks nothing, and a Codex 👍 after it and after
  // the head covers it like an inline finding (Codex finding on bc09724). Codex marks a review turn
  // with findings `codex-review-turn:<hash>:findings`; a review with no such marker is clean only
  // when it says it found no major issues.
  const cleanReview = (r) => {
    const turn = /codex-review-turn:[0-9a-f]+:([a-z_-]+)/i.exec(r.body || '');
    if (turn) return turn[1].toLowerCase() !== 'findings';
    return /\b(?:didn['’]t|did not) find any major issues\b|\bno major issues\b/i.test(r.body || '');
  };
  const bodyOpen = (pr.reviews || []).filter((r) => r.user && r.user.login === CODEX_BOT && (r.body || '').trim()).some((r) => {
    if (codexInline.some((c) => c.pull_request_review_id === r.id)) return false; // judged by its inline findings
    if (cleanReview(r)) return false;
    const at = t(r.submitted_at);
    if (head > at) return false;
    if (codexThumbs.some((x) => x > at)) return false;
    return !(pr.comments || []).some((c) => c.user && isAgentLogin(c.user.login) && t(c.created_at) > at && (c.body || '').includes(`#pullrequestreview-${r.id}`));
  });
  const codexUnanswered = inlineOpen || bodyOpen;
  const body = pr.body || '';
  const readyLine = (/^[-*]\s*\*\*Ready to merge:?\*\*:?\s*(.*)$/mi.exec(body) || [])[1] || '';
  // Only a line whose value starts with it: "no (... READY TO MERGE once #12 merges)" is not ready.
  const saysReady = /^(READY TO MERGE|yes)\b/.test(readyLine.trim());
  const reviewCapped = /review cap reached/i.test(readyLine);
  // A review naming another commit on its "Reviewed head:" line never covers this head, whenever
  // it was posted; one without the line counts only if posted after the head arrived (see above).
  const namedHead = (c) => (/^[\s*-]*Reviewed head:?\**\s*`?([0-9a-f]{7,40})/mi.exec(c.body || '') || [])[1];
  const reviews = (pr.comments || []).filter((c) => c.user && isAgentLogin(c.user.login) && /^#{1,3}\s*Independent review \(Opus\)/m.test(c.body || ''))
    .filter((c) => { const n = namedHead(c); return !n || (headSha && headSha.startsWith(n)); });
  const reviewedHead = reviews.some((c) => t(c.created_at) > head);
  // The loop is finished only when the newest review since the head leaves no high or medium finding
  // open: every "Verdict:" line counts 0 critical, 0 high and 0 medium (or says "no findings"), or
  // the comment states "No high or medium finding is open" (the builder answered the rest). A review
  // that found some and was never followed by a fix push or that line keeps the PR on the work list
  // (Codex finding on b9a0da0).
  const newestReview = reviews.filter((c) => t(c.created_at) > head).sort((x, y) => t(y.created_at) - t(x.created_at))[0];
  const reviewDone = Boolean(newestReview) && reviewLeavesNothingOpen(newestReview.body || '');
  const lastActivity = Math.max(0, ...[head, ...[...(pr.comments || []), ...(pr.reviewComments || [])].map((c) => t(c.created_at)),
    ...(pr.reviews || []).map((r) => t(r.submitted_at))].filter(Number.isFinite));
  const liveLock = lockExpiries(body).some((e) => e > now);
  const waitsOn = [...readyLine.matchAll(/waits for #(\d+)/gi)].map((m) => Number(m[1]));
  const blockersDone = waitsOn.length > 0 && waitsOn.every((n) => ['merged', 'closed'].includes((pr.blockers || {})[n]));
  return { labels, ciGreen, failedCheck, codexThumb, codexUnanswered, saysReady, reviewCapped, reviewedHead, reviewDone, lastActivity, liveLock, waitsOn, blockersDone };
}

// True when a review comment leaves no high or medium finding open (see reviewDone above).
function reviewLeavesNothingOpen(body) {
  if (/^\s*no (critical, )?high or medium findings? (is |are )?(still )?open\b/im.test(body)) return true;
  const verdicts = [...body.matchAll(/Verdict:\s*([^\n]*)/gi)].map((m) => m[1]);
  if (!verdicts.length) return false;
  return verdicts.every((v) => /^\s*no findings\b/i.test(v)
    || ['critical', 'high', 'medium'].every((sev) => { const m = new RegExp(`(\\d+)\\s+${sev}\\b`, 'i').exec(v); return m && Number(m[1]) === 0; }));
}

// docs/WORKER.md step 0 d: the builder steps a PR needs. Empty means none.
function builderSteps(pr, f) {
  const steps = [];
  if (f.failedCheck) steps.push('a check failed');
  if (f.codexUnanswered) steps.push('Codex left a review or finding nobody answered');
  if (!pr.draft && f.ciGreen && f.codexThumb && !f.saysReady) steps.push('CI green and Codex passed, but the TLDR is not READY TO MERGE');
  if (pr.mergeable === false || pr.mergeable_state === 'dirty') steps.push('conflicts with main');
  // "the review loop not finished": no "Independent review (Opus)" comment since the head commit, or
  // the newest one leaves a high or medium finding open (builder's reading; a builds-ahead draft
  // starts no review, AGENTS.md step 2, so it is left out).
  // A draft at the review cap ("NOT READY: review cap reached", AGENTS.md "One small last fix") gets
  // no more runs, so it is not work (run 5 finding).
  if (pr.draft && f.ciGreen && !f.reviewDone && !f.labels.includes('builds-ahead') && !f.reviewCapped) steps.push('draft, CI green, review loop not finished');
  if (f.labels.includes('waits-for-merge') && !f.waitsOn.length) steps.push('waits-for-merge, but the TLDR names no blocker ("waits for #N")');
  if (f.labels.includes('waits-for-merge') && f.blockersDone) steps.push(`its blocker ${f.waitsOn.map((n) => `#${n}`).join(', ')} merged or closed`);
  return steps;
}

const isAgentPr = (pr, repo) => pr.user && isAgentLogin(pr.user.login) && pr.head && pr.head.repo && pr.head.repo.full_name === repo;
const isSkippedKind = (pr) => /^Sweeper status /.test(pr.title || '') || (pr.user && /dependabot/i.test(pr.user.login));

// The work list: a (R-item PRs needing a step), b (R-items with no PR, open or merged), c (other
// agent PRs needing a step). allPrs: every PR, open and closed, for b; open: the open ones with facts.
function workList({ open, allPrs, repo, now }) {
  const out = { a: [], b: [], c: [], skipped: [] };
  for (const pr of open) {
    const f = facts(pr, now);
    // Every list takes only the agent account's PRs from this repository: a title is outside text,
    // so a fork or anyone else's PR titled "R2: ..." is never work, a claim or merge-ready.
    if (!isAgentPr(pr, repo) || isSkippedKind(pr) || isParked(pr) || f.labels.includes('needs-blue') || f.labels.includes('hold')) continue;
    const rItem = R_ITEMS.find((id) => (pr.title || '').startsWith(`${id}:`));
    const steps = builderSteps(pr, f);
    if (!steps.length) continue;
    if ((now - f.lastActivity) / 60000 < QUIET_MINUTES) { out.skipped.push({ n: pr.number, why: 'active in the last 20 minutes' }); continue; }
    if (f.liveLock) { out.skipped.push({ n: pr.number, why: 'under a runner lock' }); continue; }
    (rItem ? out.a : out.c).push({ id: `PR #${pr.number}`, n: pr.number, title: pr.title, steps, waitingSince: f.lastActivity });
  }
  for (const id of R_ITEMS) {
    if (!claimFor(id, allPrs, repo)) out.b.push({ id, steps: ['no PR yet'] });
  }
  out.a.sort((x, y) => x.title.localeCompare(y.title));
  out.c.sort((x, y) => x.n - y.n);
  return out;
}

// True once every R-item has a claim: an agent PR from this repository, open or merged, titled with its ID.
const claimFor = (id, prs, repo) => prs.some((p) => (p.title || '').startsWith(`${id}:`) && (p.state === 'open' || p.merged_at) && isAgentPr(p, repo));
const allClaimed = (prs, repo) => R_ITEMS.every((id) => claimFor(id, prs, repo));

const firstItem = (w) => w.a[0] || w.b[0] || w.c[0] || null;
const hasWork = (w) => Boolean(firstItem(w));

// The merge list: CI green on the head, Codex's 👍 after the head and no Codex finding left unanswered,
// the TLDR says READY TO MERGE, and
// the merge-order test-merge clean (conflicts: { n: [other PR numbers it conflicts with] }).
// conflicts null means the test-merge was not run (the read-only scan on PR events): then no PR is
// listed as ready, since an unchecked merge is never treated as clean (Codex finding on a4ef1d4).
function mergeList({ open, now, conflicts = null, repo }) {
  const ready = [];
  const leftOff = [];
  for (const pr of open) {
    if (pr.draft || !isAgentPr(pr, repo)) continue;
    const f = facts(pr, now);
    if (!f.saysReady || ['needs-blue', 'waits-for-merge', 'hold'].some((l) => f.labels.includes(l))) continue;
    const why = [];
    if (!f.ciGreen) why.push('CI not green on the head');
    if (!f.codexThumb) why.push('no Codex 👍 after the head (under D-091, Codex\'s exhausted quota, Blue reads the PR\'s own TLDR)');
    // A 👍 never outweighs a later Codex finding: an unanswered one keeps the PR off (Codex finding on 59ef54a).
    if (f.codexUnanswered) why.push('a Codex review or finding nobody answered');
    // The latest pusher, not only the author (Codex finding on 564bf25): Blue can't approve a PR
    // whose latest commit his own login pushed, so a head pushed as ABlueAI, or one whose pusher
    // can't be read, is never listed as ready.
    if (!pr.headPusher) why.push(`the latest pusher could not be verified${pr.headPusherError ? ` (${noMentions(pr.headPusherError)})` : ' (no push of the head in GitHub\'s activity list)'}`);
    else if (sameLogin(pr.headPusher, HUMAN)) why.push('its latest commit was pushed as ABlueAI (AGENTS.md "No PR work under ABlueAI\'s login")');
    if (!f.reviewedHead) why.push('no "Independent review (Opus)" comment since the head');
    else if (!f.reviewDone) why.push('the newest "Independent review (Opus)" comment leaves a high or medium finding open');
    const c = conflicts ? conflicts[pr.number] || [] : [];
    if (!conflicts) why.push('merge-order test-merge not run here (the read-only scan; the dispatch job on main runs it)');
    else if (c.length) why.push(`conflicts with ${c.map((x) => (x === 'main' ? 'main' : `#${x}`)).join(', ')}`);
    if (why.length) leftOff.push({ n: pr.number, title: pr.title, why }); else ready.push(pr);
  }
  ready.sort((a, b) => a.number - b.number);
  ready.leftOff = leftOff.sort((a, b) => a.n - b.n);
  return ready;
}

// ---------- dead-man alert and fire budget (pure) ----------

// lastWorkerActivity: the newest push or comment by the agent account in the repository (ISO).
// Work counts as waiting more than an hour when a PR item has had no activity for 60 minutes, or an
// R-item still has no PR (b: unclaimed backlog waits from the moment it is listed).
function deadMan({ work, lastWorkerActivity, lastAlertAt, now }) {
  if (!hasWork(work)) return null;
  const longWait = work.b.length > 0 || [...work.a, ...work.c].some((i) => Number.isFinite(i.waitingSince) && (now - i.waitingSince) / 60000 > DEAD_MAN_MINUTES);
  if (!longWait) return null;
  const idle = Number.isFinite(t(lastWorkerActivity)) ? minutesAgo(lastWorkerActivity, now) : Infinity;
  if (idle <= DEAD_MAN_MINUTES) return null;
  if (Number.isFinite(t(lastAlertAt)) && minutesAgo(lastAlertAt, now) <= DEAD_MAN_MINUTES) return null; // one alert an hour
  const items = [...work.a, ...work.b, ...work.c].map((i) => i.id).join(', ');
  const since = Number.isFinite(idle) ? `${Math.round(idle)} minutes` : 'longer than the events list reaches';
  return `${ALERT_MARKER}\nNOT READY: workers idle. Work is waiting (${items}) and the agent account has pushed or commented nothing for ${since}. Check that the worker routines are on (claude.ai routines page) and that a run isn't failing at its start.`;
}

function parseFires(body) {
  const m = FIRE_LOG.exec(body || '');
  return m && m[1] ? m[1].split(',').filter((x) => Number.isFinite(t(x))) : [];
}

// Whether to fire now: work exists, no worker was active in the last 15 minutes (a scheduled run is
// probably on it), and fewer than FIRE_BUDGET_PER_HOUR fires in the last hour.
function shouldFire({ work, lastWorkerActivity, fires, now }) {
  if (!hasWork(work)) return { fire: false, why: 'no work' };
  if (Number.isFinite(t(lastWorkerActivity)) && minutesAgo(lastWorkerActivity, now) < 15) return { fire: false, why: 'a worker was active in the last 15 minutes' };
  const lastHour = fires.filter((x) => minutesAgo(x, now) < 60);
  const newest = lastHour.map((x) => t(x)).sort((a, b) => b - a)[0];
  if (Number.isFinite(newest) && (now - newest) / 60000 < FIRE_GAP_MINUTES) return { fire: false, why: `last fire under ${FIRE_GAP_MINUTES} minutes ago` };
  if (lastHour.length >= FIRE_BUDGET_PER_HOUR) return { fire: false, why: `fire budget used (${lastHour.length} of ${FIRE_BUDGET_PER_HOUR} this hour)` };
  return { fire: true, item: firstItem(work).id, fires: [...lastHour, new Date(now).toISOString()] };
}

// ---------- rendering ----------

// Titles are outside text: no mentions, links, images or markup reach the pinned issue. A bare URL's
// "://" and a bare "www." are broken too, so GitHub doesn't autolink them (run 2 and run 3 findings).
const plain = (text) => noMentions(text).replace(/:\/\//g, ': / / ').replace(/\bwww\./gi, 'www .').replace(/[[\]()!<>`*_|#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

function renderMergeList({ ready, work, mergeOrderNote, now, fires, fireNote = '' }) {
  const lines = [MARKER, `Updated ${new Date(now).toISOString()} by the dispatcher (.github/workflows/dispatch.yml). It lists, never merges.`, ''];
  lines.push('## READY TO MERGE');
  lines.push('A narrower test than AGENTS.md\'s: CI green, a Codex 👍 after the head commit, an "Independent review (Opus)" comment since it that leaves no high or medium finding open, the head pushed by a login other than ABlueAI (read from GitHub\'s activity list), the TLDR\'s line starting READY TO MERGE, and a clean test-merge with `main` and every other open, non-draft PR. A PR whose TLDR says READY TO MERGE but misses one is under "Left off" with why; its own TLDR is the word (for example under D-091, when Codex\'s quota is exhausted).', '');
  if (!ready.length) lines.push('none');
  for (const pr of ready) lines.push(`- READY TO MERGE: #${pr.number} ${plain(pr.title)}`);
  for (const l of ready.leftOff || []) lines.push(`- Left off: #${l.n} ${plain(l.title)} (its TLDR says READY TO MERGE, but: ${l.why.join('; ')})`);
  if (fireNote) lines.push('', fireNote);
  lines.push('', `Merge order: ${mergeOrderNote || (ready.length ? `any order: ${ready.map((p) => `#${p.number}`).join(', ')}` : 'none')}`, '');
  lines.push('## Waiting for a worker');
  const all = [...work.a, ...work.b, ...work.c];
  if (!all.length) lines.push('none');
  for (const i of all) lines.push(`- ${i.id}${i.title ? ` ${plain(i.title)}` : ''}: ${i.steps.join('; ')}`);
  lines.push('', `<!-- mako-dispatch:fires=${(fires || []).join(',')} -->`);
  return lines.join('\n') + '\n';
}

function renderSummary({ work, ready, fireResult }) {
  const all = [...work.a, ...work.b, ...work.c];
  const rows = all.map((i) => `| ${i.id} | ${plain(i.title || '')} | ${i.steps.join('; ')} |`);
  return [
    '## Dispatcher',
    `Work a worker would take first: ${firstItem(work) ? firstItem(work).id : 'none (idle)'}`,
    '',
    '| Item | Title | Needs |', '|---|---|---|', ...(rows.length ? rows : ['| none | | |']),
    '',
    `Skipped: ${work.skipped.map((s) => `#${s.n} (${s.why})`).join(', ') || 'none'}`,
    `READY TO MERGE: ${ready.map((p) => `#${p.number}`).join(', ') || 'none'}`,
    `Left off: ${(ready.leftOff || []).map((l) => `#${l.n} (${l.why.join('; ')})`).join(', ') || 'none'}`,
    `Fire: ${fireResult}`,
  ].join('\n') + '\n';
}

// ---------- merge-order test-merge (AGENTS.md "Merge order", "The check") ----------

// git: (args) => stdout string, throwing with .status on a non-zero exit. Fetches main and each PR
// head (refs/pull/N/head, which works for this repository's branches without checking them out),
// then for each candidate: test-merge with main alone, and with main plus each other open non-draft
// PR. Returns { n: [conflicts] }, 'main' meaning a conflict with main alone. A PR that conflicts
// with anything is left off the merge list (stricter than AGENTS.md, which orders two ready PRs that
// conflict: the list only names what merges cleanly in any order).
function gitConflicts({ candidates, others, git }) {
  const nums = [...new Set([...candidates, ...others].map((p) => p.number))];
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/dispatch/main', ...nums.map((n) => `+refs/pull/${n}/head:refs/dispatch/pr/${n}`)]);
  const tree = (a, b) => {
    try { return { ok: true, tree: git(['merge-tree', '--write-tree', '--name-only', '--no-messages', a, b]).split('\n')[0].trim() }; } catch (e) {
      if (e.status === 1) return { ok: false };
      throw e;
    }
  };
  const out = {};
  for (const c of candidates) {
    const mine = `refs/dispatch/pr/${c.number}`;
    out[c.number] = [];
    if (!tree('refs/dispatch/main', mine).ok) { out[c.number].push('main'); continue; }
    for (const o of others) {
      if (o.number === c.number) continue;
      const withMain = tree('refs/dispatch/main', `refs/dispatch/pr/${o.number}`);
      if (!withMain.ok) continue; // it needs its own main merge first; it can't block this one
      const commit = git(['-c', 'user.name=merge-check', '-c', 'user.email=merge-check@invalid', 'commit-tree', withMain.tree,
        '-p', 'refs/dispatch/main', '-p', `refs/dispatch/pr/${o.number}`, '-m', 'test']).trim();
      if (!tree(commit, mine).ok) out[c.number].push(o.number);
    }
  }
  return out;
}

// ---------- the worker routine's /fire endpoint ----------

// POSTs only the item ID (`R2` or `PR #672`), which the run receives wrapped as untrusted data; the
// worker treats it as a hint and decides from GitHub itself (docs/WORKER.md). url must be the
// routine's /fire URL; anything else is refused before the token is sent.
const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]{8,64}\/fire$/;
function fireRequest({ url, token, item }) {
  if (!FIRE_URL.test(url || '')) throw new Error('FIRE_URL is not a routine /fire URL (https://api.anthropic.com/v1/claude_code/routines/trig_.../fire)');
  if (!/^(R[1-5]|PR #\d{1,6})$/.test(item)) throw new Error(`refusing to fire with item "${item}"`);
  if (!token) throw new Error('no FIRE_TOKEN');
  return {
    url,
    init: {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `Dispatcher item: ${item}` }),
    },
  };
}

async function fireWorker({ url, token, item, fetchImpl = fetch }) {
  const { init } = fireRequest({ url, token, item });
  const res = await fetchImpl(url, init);
  if (res.status === 429) throw new Error(`/fire rate limit reached (Retry-After: ${res.headers.get('retry-after') || 'not given'}); no retry`);
  if (!res.ok) throw new Error(`/fire returned ${res.status}; no retry (the endpoint has no idempotency key)`);
  return true;
}

// ---------- GitHub layer (github-script's octokit) ----------

function githubApi(github, { owner, repo }) {
  const r = github.rest;
  const all = (fn, params) => github.paginate(fn, { owner, repo, per_page: 100, ...params });
  const seen = [];
  return {
    openPulls: () => all(r.pulls.list, { state: 'open' }),
    // Newest first, paging only until every R-item has an agent PR (open or merged), so an
    // R-item's PR older than the newest 100 still counts as its claim (run 2 finding).
    allPullTitles: () => github.paginate(r.pulls.list, { owner, repo, state: 'all', sort: 'created', direction: 'desc', per_page: 100 }, (resp, done) => {
      const page = resp.data.map((p) => ({ title: p.title, state: p.state, merged_at: p.merged_at, number: p.number, user: p.user, head: p.head }));
      seen.push(...page);
      if (allClaimed(seen, `${owner}/${repo}`)) done();
      return page;
    }),
    pull: (n) => r.pulls.get({ owner, repo, pull_number: n }).then((x) => x.data),
    checks: (sha) => all(r.checks.listForRef, { ref: sha }).then((x) => (Array.isArray(x) ? x : x.check_runs || [])),
    // Every run on the head, re-runs included (the API's default filter returns only the latest).
    allChecks: (sha) => all(r.checks.listForRef, { ref: sha, filter: 'all' }).then((x) => (Array.isArray(x) ? x : x.check_runs || [])),
    commit: (sha) => r.repos.getCommit({ owner, repo, ref: sha }).then((x) => x.data),
    // Who pushed the head: the newest push to the branch whose `after` is the head (GitHub's
    // repository activity list, newest first; one page of 100 pushes to that branch). null when
    // none matches, so the PR stays off the merge list rather than being assumed fine.
    headPusher: async (ref, sha) => {
      const res = await github.request('GET /repos/{owner}/{repo}/activity', { owner, repo, ref: `refs/heads/${ref}`, per_page: 100 });
      const hit = (res.data || []).find((a) => a.after === sha && ['push', 'force_push', 'branch_creation'].includes(a.activity_type));
      return (hit && hit.actor && hit.actor.login) || null;
    },
    comments: (n) => all(r.issues.listComments, { issue_number: n }),
    reviews: (n) => all(r.pulls.listReviews, { pull_number: n }),
    reviewComments: (n) => all(r.pulls.listReviewComments, { pull_number: n }),
    reactions: (n) => all(r.reactions.listForIssue, { issue_number: n }),
    events: () => r.activity.listRepoEvents({ owner, repo, per_page: 100 }).then((x) => x.data),
    // Filtered in code, not by the API's creator filter: the oldest open "Merge list" issue the
    // workflow's bot opened that carries the marker. More than one is reported, never added to.
    findIssues: async () => (await all(r.issues.listForRepo, { state: 'open', sort: 'created', direction: 'asc' }))
      .filter((i) => !i.pull_request && i.title === MERGE_LIST_TITLE && i.user && i.user.login === BOT && (i.body || '').includes(MARKER)),
    // Labelled hold, so no lane or runner fire takes it as a task (AGENTS.md "Build lanes").
    createIssue: (body) => r.issues.create({ owner, repo, title: MERGE_LIST_TITLE, body, labels: ['hold'] }).then((x) => x.data),
    updateIssue: (n, body) => r.issues.update({ owner, repo, issue_number: n, body }),
    comment: (n, body) => r.issues.createComment({ owner, repo, issue_number: n, body }),
    pin: (nodeId) => github.graphql('mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { number } } }', { id: nodeId }),
  };
}

// Adds the facts each open PR needs (only for agent PRs and R-item PRs; others are never read).
async function enrich(api, pulls, repo) {
  const out = [];
  for (const p of pulls) {
    if (!isAgentPr(p, repo)) continue; // nobody else's PR is read: its text is outside text
    const labels = (p.labels || []).map((l) => l.name);
    if (isSkippedKind(p) || isParked(p) || labels.includes('needs-blue') || labels.includes('hold')) continue; // never work: save the calls
    // The PR is read first and its checks and commit are read for that PR's own head, so a push
    // between the list and this read never pairs a new head with the old head's CI and date
    // (Codex finding on 8bb6661).
    const full = await api.pull(p.number);
    const sha = full && full.head && full.head.sha;
    if (!sha) throw new Error(`reading #${p.number}: no head commit in the PR`);
    const [checks, allChecks, commit, comments, reviews, reviewComments, reactions] = await Promise.all([
      api.checks(sha), api.allChecks(sha), api.commit(sha), api.comments(p.number),
      api.reviews(p.number), api.reviewComments(p.number), api.reactions(p.number),
    ]);
    const pr = { ...full, checks, allChecks, headDate: commit.commit.committer.date, comments, reviews, reviewComments, reactions, blockers: {}, headPusher: null };
    // Only a PR out of draft can reach the merge list, so only it needs its pusher. A failed read
    // keeps the PR off the list and says why there (never treated as a clean pusher).
    if (!full.draft) {
      try { pr.headPusher = await api.headPusher(full.head.ref, sha); } catch (e) { pr.headPusherError = `reading its latest pusher failed: ${e.message}`; }
    }
    const f = facts(pr, Date.now());
    for (const n of f.waitsOn) {
      const b = await api.pull(n).catch((e) => { throw new Error(`reading blocker #${n} of #${p.number}: ${e.message}`); });
      pr.blockers[n] = b.merged_at ? 'merged' : b.state;
    }
    out.push(pr);
  }
  return out;
}

function lastAgentActivity(events) {
  const mine = (events || []).filter((e) => e.actor && isAgentLogin(e.actor.login) && ['PushEvent', 'IssueCommentEvent', 'PullRequestEvent', 'PullRequestReviewCommentEvent', 'PullRequestReviewEvent'].includes(e.type));
  return mine.length ? mine.map((e) => e.created_at).sort().pop() : null;
}

// fire: async (itemId) => void, or null when no token (the workflow logs that it skipped).
// writes: false on events that run a PR branch's copy of the workflow (read-only there).
async function run({ api, repo, now = Date.now(), conflictsFor = null, fire = null, writes = true, log = () => {}, warn = log }) {
  const pulls = await api.openPulls();
  const open = await enrich(api, pulls, repo);
  const allPrs = await api.allPullTitles();
  const work = workList({ open, allPrs, repo, now });
  const candidates = open.filter((p) => { const f = facts(p, now); return !p.draft && f.ciGreen && f.codexThumb && f.saysReady && f.reviewDone && p.headPusher && !sameLogin(p.headPusher, HUMAN); });
  const others = pulls.filter((p) => !p.draft && p.head && p.head.repo && p.head.repo.full_name === repo && !(p.user && /dependabot/i.test(p.user.login))
    && !(p.labels || []).some((l) => l.name === 'waits-for-merge'));
  // No conflictsFor (the read-only scan): conflicts stays null, so mergeList lists nothing as ready.
  const conflicts = !conflictsFor ? null : candidates.length ? await conflictsFor(candidates, others) : {};
  const ready = mergeList({ open, now, conflicts, repo });
  const events = await api.events();
  const lastWorker = lastAgentActivity(events);
  let fireResult = 'skipped: this event runs read-only';
  let fireError = null;
  let fires = [];
  if (writes) {
    const found = await api.findIssues();
    if (found.length > 1) warn(`${found.length} open "Merge list" issues (#${found.map((i) => i.number).join(', #')}); using #${found[0].number}; close the others`);
    let issue = found[0] || null;
    fires = issue ? parseFires(issue.body) : [];
    const decision = shouldFire({ work, lastWorkerActivity: lastWorker, fires, now });
    if (!decision.fire) fireResult = `not fired: ${decision.why}`;
    else if (!fire) fireResult = `skipped: no FIRE_TOKEN secret yet (would have fired ${decision.item})`;
    const save = async (body) => {
      if (!issue) {
        issue = await api.createIssue(body);
        try { await api.pin(issue.node_id); } catch (e) { warn(`could not pin the Merge list issue (#${issue.number}): ${e.message}; pin it by hand`); }
      } else if (issue.body !== body) {
        await api.updateIssue(issue.number, body);
        issue = { ...issue, body };
      }
    };
    if (decision.fire && fire) {
      // The attempt counts toward the budget whether or not it worked: a 5xx may still have started
      // a run, and the endpoint has no idempotency key. So the reservation is written to the issue's
      // fire log BEFORE the endpoint is called, and nothing fires if that write fails (Codex finding
      // on b9a0da0): a later run always sees this attempt. A failed fire still updates the issue and
      // the alert below, then fails the job at the end so it stays visible.
      fires = decision.fires;
      await save(renderMergeList({ ready, work, now, fires, fireNote: `A worker start for ${decision.item} is in progress.` }));
      try { await fire(decision.item); fireResult = `fired ${decision.item}`; } catch (e) { fireError = e; fireResult = `FIRE FAILED for ${decision.item}: ${e.message}`; }
    }
    const fireNote = fireError ? `NOT READY: the last worker start failed (${noMentions(fireError.message)}); see the Dispatcher run's log.` : '';
    await save(renderMergeList({ ready, work, now, fires, fireNote }));
    const comments = await api.comments(issue.number);
    const lastAlert = comments.filter((c) => c.user && c.user.login === BOT && (c.body || '').includes(ALERT_MARKER)).map((c) => c.created_at).sort().pop();
    const alert = deadMan({ work, lastWorkerActivity: lastWorker, lastAlertAt: lastAlert, now });
    if (alert) { await api.comment(issue.number, alert); log('dead-man alert posted'); }
  }
  log(fireResult);
  const summary = renderSummary({ work, ready, fireResult });
  if (fireError) { const e = new Error(fireResult); e.summary = summary; throw e; }
  return { work, ready, fireResult, summary };
}

module.exports = {
  facts, reviewLeavesNothingOpen, isParked, PARKED_ITEMS, builderSteps, workList, mergeList, deadMan, shouldFire, parseFires, renderMergeList, renderSummary,
  lastAgentActivity, githubApi, run, firstItem, allClaimed, plain, gitConflicts, fireRequest, fireWorker,
  AGENT, HUMAN, CODEX_BOT, MERGE_LIST_TITLE, MARKER, ALERT_MARKER, FIRE_LIMIT_PER_HOUR, FIRE_BUDGET_PER_HOUR, QUIET_MINUTES, DEAD_MAN_MINUTES, FIRE_GAP_MINUTES,
};
