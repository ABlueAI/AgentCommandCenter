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
// Rows owned by workers D, E and F (Blue, 2026-12-23, on #674: "Six workers run now, not three. In
// docs/WORKER.md, D owns S03 S04 S05 S06 S13 S14 S31 S34 S40; E owns S18 S19 S20 S47 S62 S69 S74; F
// owns S76 S77 S78 S79 S81 S82 S85 S92 S97. A, B, C and any new worker never take those rows."). Their
// PRs (titled with the row's ID, or "Worker D: ..." for the owner's own plan-row PR) are left to the
// owner: never on this work list, so the dispatcher never starts another worker for them. Change
// this list and docs/WORKER.md together.
const OWNED_ROWS = {
  D: ['S03', 'S04', 'S05', 'S06', 'S13', 'S14', 'S31', 'S34', 'S40'],
  E: ['S18', 'S19', 'S20', 'S47', 'S62', 'S69', 'S74'],
  F: ['S76', 'S77', 'S78', 'S79', 'S81', 'S82', 'S85', 'S92', 'S97'],
};
const ownerOf = (pr) => {
  const title = pr.title || '';
  return Object.keys(OWNED_ROWS).find((w) => title.startsWith(`Worker ${w}:`) || OWNED_ROWS[w].some((id) => title.startsWith(`${id}:`))) || null;
};
const QUIET_MINUTES = 20; // step 0 e: skip a PR pushed to or commented on in the last 20 minutes
const DEAD_MAN_MINUTES = 60; // work waiting this long with no worker activity raises an alert
const FIRE_LIMIT_PER_HOUR = 30; // the /fire limit per routine (worker prompt)
const FIRE_BUDGET_PER_HOUR = 6; // ours: well under the limit
const FIRE_GAP_MINUTES = 10; // and never two fires within 10 minutes, whatever event runs the dispatcher
// GitHub requests (Blue, 2026-12-23, on #674: "Keep the dispatcher well under the repository's shared
// hourly GitHub request limit at today's pace."). GITHUB_TOKEN's REST limit is shared by every
// workflow in this repository (merge-audit and plan-sync too). A scan starts only if the shared use
// this hour plus the scan's estimate stays under a line that rises from a third of REQUEST_SHARE of
// the limit when the hour's window opens to all of it when the window closes, so the dispatcher never
// takes the repository past half its limit and can't spend the hour's share in its first minutes.
const REQUEST_SHARE = 0.5;
const PACE_HEAD_START_MINUTES = 20; // the line starts as if 20 of the hour's 60 minutes had passed: a third
const REQUESTS_PER_PR = 7; // pull, check runs, comments, reviews, review comments, reactions, and one more (a head commit with no CI yet, the pusher, or a second page)
const REQUESTS_FIXED = 6; // open PRs, PR titles, events, and (when writing) the Merge list issue, its comments and its update
const MERGE_LIST_TITLE = 'Merge list';
const MARKER = '<!-- mako-dispatch:merge-list -->';
const ALERT_MARKER = '<!-- mako-dispatch:dead-man -->';
const FIRE_LOG = /<!-- mako-dispatch:fires=([0-9TZ:,.-]*) -->/;

const t = (iso) => (iso ? Date.parse(iso) : NaN);
// The latest run of each check by name (what the API's default `filter=latest` gives), from every
// run on the head, so one request serves both.
function latestRuns(all) {
  const by = new Map();
  for (const c of all || []) {
    const key = `${(c.app && c.app.slug) || ''}/${c.name || ''}`;
    const old = by.get(key);
    // A queued re-run has no started_at yet, so it would sort before the run it replaces and an
    // older success would read as green (Codex finding on 129baac). GitHub gives each check run a
    // larger id than every earlier one, so the id decides when both runs have one; the start time
    // decides only for runs without ids.
    const ids = old && Number.isInteger(c.id) && Number.isInteger(old.id);
    const newer = !old || (ids ? c.id > old.id
      : (t(c.started_at || c.created_at) || 0) > (t(old.started_at || old.created_at) || 0));
    if (newer) by.set(key, c);
  }
  return [...by.values()];
}
const minutesAgo = (iso, now) => (now - t(iso)) / 60000;
const noMentions = (text) => String(text).replace(/@(?=[A-Za-z0-9])/g, 'at-');

// ---------- per-PR facts (pure) ----------

// pr: GET /pulls/{n} plus what the API layer adds: checks (the latest check run of each job on the
// head), allChecks (every check run on the head, re-runs included), headDate (the
// head commit's committer date: GitHub gives no push time over REST, so this and the first check
// run's start stand in for it; enrich() reads it only for a head with no check run yet),
// comments (issue comments), reviews, reviewComments, reactions (on the PR), blockers ({ n: state }
// for the PRs a waits-for-merge line names), headPusher (the login that pushed the head, from
// GitHub's activity list; null when no push of the head was found or the read failed).
function facts(pr, now) {
  const labels = (pr.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  // The dispatcher's own jobs post check runs on PR heads too; they are not the PR's CI.
  const checks = (pr.checks || latestRuns(pr.allChecks)).filter((c) => !/^dispatcher-/.test(c.name || ''));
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
  //   answered as above); with none, by a push after it (the head's arrival, see above), an agent comment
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
  // A comment holding several runs is judged by its newest run (rule 4 below), so the head is read
  // from that run's own part; when that part names none, from the lines above the comment's first
  // run heading (a header shared by all its runs), never from an earlier run's part (Codex finding
  // on d19fd63: run 1's head made the whole comment skip run 2, which named the current head).
  const namedHead = (c) => reviewedHeadOf(c.body);
  const reviews = (pr.comments || []).filter((c) => c.user && isAgentLogin(c.user.login) && /^#{1,3}\s*Independent review \(Opus\)/m.test(c.body || ''))
    .filter((c) => { const n = namedHead(c); return !n || (headSha && headSha.startsWith(n)); });
  // When the comment's newest run names this head, the time that counts is the comment's last edit:
  // a run appended to an older comment keeps its first `created_at`, but GitHub moves `updated_at`
  // (Codex finding on bb9c1cd). A run naming no head is still timed by when the comment was posted.
  const reviewTime = (c) => (namedHead(c) ? Math.max(t(c.created_at), t(c.updated_at || c.created_at)) : t(c.created_at));
  const reviewedHead = reviews.some((c) => reviewTime(c) > head);
  // The loop is finished only when the newest review since the head leaves no high or medium finding
  // open, read as reviewLeavesNothingOpen below says (a "none open" line, clean counts, or a builder's
  // response answering each counted one). A review that found some and was never followed by a fix
  // push or such an answer keeps the PR on the work list (Codex finding on b9a0da0).
  // `updated_at` doesn't say which part of a comment changed, so no one time order finds the newest
  // run: a clean comment edited later can hide a newer one's open finding (review run 13 on 272d695),
  // and an open run appended to an older comment can be hidden by a clean one posted in between (run
  // 14 on 9554376), and with three comments, checking only those two misses an open run appended in
  // between (run 15 on 37eefe3). The loop is done only when the newest by when it was posted, and every
  // comment edited after that one was posted (a run may have been appended to it), leave nothing open;
  // when any of them leaves something open the PR stays off the list.
  const afterHead = reviews.filter((c) => reviewTime(c) > head);
  const newestPosted = [...afterHead].sort((x, y) => (t(y.created_at) - t(x.created_at)) || (reviewTime(y) - reviewTime(x)))[0];
  const since = newestPosted ? afterHead.filter((c) => c === newestPosted || reviewTime(c) > t(newestPosted.created_at)) : [];
  const reviewDone = Boolean(newestPosted) && since.every((c) => reviewLeavesNothingOpen(c.body || ''));
  // Step 0 e: only an agent account's push or comment makes a PR "active"; a comment by ABlueAI is
  // Blue's go-ahead, not a reason to skip it, and a Codex review is not a worker on it (Mako main,
  // 2026-12-23). The head's arrival counts as an agent push: every PR here is an agent PR.
  const byAgent = (x) => x.user && isAgentLogin(x.user.login);
  const lastActivity = Math.max(0, ...[head, ...[...(pr.comments || []), ...(pr.reviewComments || [])].filter(byAgent).map((c) => t(c.created_at)),
    ...(pr.reviews || []).filter(byAgent).map((r) => t(r.submitted_at))].filter(Number.isFinite));
  const liveLock = lockExpiries(body).some((e) => e > now);
  const waitsOn = [...readyLine.matchAll(/waits for #(\d+)/gi)].map((m) => Number(m[1]));
  const blockersDone = waitsOn.length > 0 && waitsOn.every((n) => ['merged', 'closed'].includes((pr.blockers || {})[n]));
  return { labels, ciGreen, failedCheck, codexThumb, codexUnanswered, saysReady, reviewCapped, reviewedHead, reviewDone, lastActivity, liveLock, waitsOn, blockersDone };
}

// True when a review comment leaves no high or medium finding open (see reviewDone above). Read from
// the forms the agents' review comments really use (Blue, 2026-12-23, on #674: "The Merge list would
// have left off #699 and #748 on 2026-12-22, and both were ready."; their comments are fixtures in
// app/test-fixtures/dispatch-pr699.json and dispatch-pr748.json):
// 1. a line saying no high or medium is open ("No high or medium finding is open", "No high or
//    medium is open on head `753093e`"), read only in the newest run's part: after rule 4 has
//    picked that run, below the comment's last "run N" heading and below its last count (rule 2's
//    lines) (Codex finding on c110057a; review run 6 on a2d4e89);
// 2. otherwise its counts: every "Verdict:" line, and every heading that gives a count ("### pr-reviewer
//    run 4: no findings", "### security-reviewer (...): 2 findings (0 critical, 0 high, 2 medium)").
//    Nothing is open when each says "no findings" or counts 0 critical, 0 high and 0 medium, all
//    three stated (a line that leaves one out is not read as clean);
// 3. otherwise, the findings are answered when a "Builder's response" heading follows the last count
//    and no line of that response says a critical, high or medium one stays open or is still to be
//    fixed (AGENTS.md step 5: no high or medium finding open, "apart from ones the builder has
//    answered in the PR"), each counted finding (critical, high, medium) is closed by a response
//    line naming its severity with "fixed" or "answered" (as many as the largest count, or one line
//    that says how many: "×2", "both"), and no response line names a counted severity without a
//    closing word. #699's newest review is this form.
// A promise is not a fix: a line that names a critical, high or medium one with a future or planned
// fix ("will be fixed in a follow-up push", "to be answered", "fix pending", "fixed later", "deferred")
// keeps it open, whatever closing word it also holds (Codex finding on e16c5ddd). The promise words
// are tied to a fix or answer verb, so a closed answer that only mentions them ("fixed in abc1234 (CI
// pending)", "out of scope, filed for a follow-up PR") stays closed (review run 8).
const OPEN_WORDS = /\b(?:still|left|stays?|remains?|kept) open\b|\bnot (?:yet )?(?:fixed|answered)\b|\bunfixed\b|\b(?:will|shall|going to|plan(?:s|ned)? to) (?:(?:be|get) )?(?:fix(?:ed)?|answer(?:ed)?|address(?:ed)?|handled?|done)\b|\bto be (?:fixed|answered|addressed|handled|done)\b|\bto fix\b|\bfixing\b|\bnext (?:batch|push|run)\b|\b(?:fix(?:ed)?|answer(?:ed)?|address(?:ed)?|done) (?:in|by|with|for) (?:a |the )?(?:follow-?up|later|future|separate|another) (?:batch|push|commit|run|round|PR)\b|\b(?:fixed|answered|done) later\b|\b(?:fix|answer)(?:es)? (?:is |are )?(?:pending|planned|deferred)\b|\b(?:pending|planned) (?:fix|answer)\b|\bdeferred\b|\bopen:/i;
const CLOSE_WORDS = /\b(?:fixed|answered|not a (?:bug|finding)|out of scope)\b/i;
// 4. Each review run is read on its own (Mako main, 2026-12-23: #793 and #798 were left off): when a
//    comment holds more than one run ("### Run 2, pr-reviewer (delta)", "### pr-reviewer, run 2"),
//    the first heading naming its highest run number starts the newest review, and only it is read
//    (by rules 1 to 3), whether or not its own "Builder's response" is posted yet (Codex finding on
//    f892416: once run 2's response was appended, run 2 was no longer found and run 1's counts were
//    read instead).
const RUN_HEADING = /^\s*#{2,6}\s.*?\brun\s+(\d+)\b/i; // the first "run N": "run 5 (delta since run 4's input)" is run 5
const BUILDER_RESPONSE = /^\s*#{2,6}\s*Builder['’]s response\b/i;
const REVIEWED_HEAD = /^[\s*-]*Reviewed head:?\**\s*`?([0-9a-f]{7,40})/mi;
function reviewedHeadOf(body) {
  const text = String(body || '');
  const lines = text.split('\n');
  const later = newestRun(lines);
  if (!later) return (REVIEWED_HEAD.exec(text) || [])[1];
  const own = (REVIEWED_HEAD.exec(later.join('\n')) || [])[1];
  if (own) return own;
  const firstRun = lines.findIndex((l) => runHeadingOf(l) !== null);
  return (REVIEWED_HEAD.exec(lines.slice(0, Math.max(0, firstRun)).join('\n')) || [])[1];
}
function runHeadingOf(line) {
  if (/Independent review/i.test(line) || BUILDER_RESPONSE.test(line)) return null;
  const m = RUN_HEADING.exec(line); return m ? Number(m[1]) : null;
}
function newestRun(lines) {
  const runs = lines.map(runHeadingOf);
  const numbers = runs.filter((n) => n !== null);
  if (!numbers.length) return null;
  const top = Math.max(...numbers);
  const start = runs.indexOf(top);
  // One run only (or the highest run named first): the whole comment is that run.
  if (!runs.slice(0, start).some((n) => n !== null && n < top)) return null;
  return lines.slice(start);
}
// "Previous findings" lines (PR #674 runs 3 and 4, and its final security check): every one in a
// comment is read, apart from one in a section that a later section of the same comment overrides
// with a higher "run N" heading (run 3's line after run 2's). A line keeps the review open when it
// counts one above 0 still open and that finding is critical, high or medium: by a severity word on
// the line ("1 medium still open", "2 still open (both LOW)"), or else on a line of the same
// section that names a severity with "still open". Open ones that are all LOW (follow-ups) don't, and neither does a line that
// says they are open "as expected" (#793's run 2). A count above 0 with no severity anywhere in its
// section is unreadable, so it stays open.
const PREV_OPEN = /\b(\d+)\s+(?:(critical|high|medium|low)s?\s+)?(?:still\s+)?open\b/gi;
function previousStillOpen(lines) {
  const heads = [];
  lines.forEach((line, i) => { if (/^\s*#{2,6}\s/.test(line)) heads.push(i); });
  const sectionOf = (i) => {
    const from = Math.max(-1, ...heads.filter((h) => h <= i));
    const next = heads.find((h) => h > i);
    return { from: Math.max(0, from), to: next === undefined ? lines.length : next };
  };
  const runOf = (i) => { const m = i >= 0 ? RUN_HEADING.exec(lines[i]) : null; return m ? Number(m[1]) : null; };
  return lines.some((line, i) => {
    if (!/\bprevious\b/i.test(line) || /\bas expected\b/i.test(line)) return false;
    const counts = [...line.matchAll(PREV_OPEN)].filter((m) => Number(m[1]) > 0);
    if (!counts.length) return false;
    const sec = sectionOf(i);
    const own = runOf(heads.includes(sec.from) ? sec.from : -1);
    if (own !== null && heads.some((h) => h > sec.from && runOf(h) !== null && runOf(h) > own)) return false;
    // A count's severity: its own word ("1 medium still open"), or the words right after it, up
    // to the next ";" or "." ("2 still open (both LOW)", #699's real heading).
    const severityOf = (m) => {
      if (m[2]) return [m[2]];
      const after = line.slice(m.index + m[0].length).split(/[;.]/)[0];
      return [...after.matchAll(/\b(critical|high|medium|low)s?\b/gi)].map((x) => x[1]);
    };
    const sevs = counts.map(severityOf);
    if (sevs.some((list) => list.some((v) => /^(?:critical|high|medium)$/i.test(v)))) return true;
    if (sevs.every((list) => list.length)) return false;   // every open one named, and all LOW
    const body = lines.slice(sec.from, sec.to).filter((l, k) => sec.from + k !== i);
    const stillOpen = body.filter((l) => /\bstill open\b/i.test(l));
    if (stillOpen.some((l) => /\b(?:critical|high|medium)\b/i.test(l))) return true;
    return !stillOpen.some((l) => /\blow\b/i.test(l));
  });
}
function reviewLeavesNothingOpen(body) {
  const text = String(body || '');
  // A "Previous findings" line that keeps a finding open wins over a "none open" line elsewhere in
  // the comment, which may belong to an earlier run (PR #674's final security check).
  if (previousStillOpen(text.split('\n'))) return false;
  // The newest run is chosen before any "none open" line is read, so an earlier run's builder
  // response can't clear a later run's findings (Codex finding on c110057a).
  const later = newestRun(text.split('\n'));
  if (later) {
    // The later run's own count covers only new findings; earlier ones still open are on its
    // "Previous findings" line ("0 fixed, 1 still open"), read by previousStillOpen.
    return reviewLeavesNothingOpen(later.join('\n'));
  }
  const lines = text.split('\n');
  const counted = [];
  lines.forEach((line, i) => {
    if (/Verdict:/i.test(line) || (/^\s*#{2,6}\s/.test(line) && /\b(?:\d+|no) findings?\b/i.test(line))) counted.push({ i, line });
  });
  // A "none open" line counts only below the comment's last run heading and below its last count
  // (anywhere, when the comment has neither): one above them belongs to an earlier run, or to a
  // response that a later section ("### Extra delta run", "### Final security check 4") follows
  // (Codex finding on c110057a; review run 6 on a2d4e89).
  let lastRun = -1;
  lines.forEach((line, i) => { if (RUN_HEADING.test(line) && !/Independent review/i.test(line)) lastRun = i; });
  const from = Math.max(0, lastRun, counted.length ? counted[counted.length - 1].i + 1 : 0);
  if (/^[\s*_-]*no (?:critical, )?high or medium(?: findings?)? (?:is |are )?(?:still )?open\b/im.test(lines.slice(from).join('\n'))) return true;
  if (!counted.length) return false;
  const clean = (line) => {
    const v = /Verdict:/i.test(line) ? line.slice(line.search(/Verdict:/i) + 8) : line;
    if (/\bno findings\b/i.test(v) && !/\d+\s+(?:critical|high|medium)\b/i.test(v)) return true;
    const n = (sev) => { const m = new RegExp(`(\\d+)\\s+${sev}\\b`, 'i').exec(v); return m ? Number(m[1]) : null; };
    // "1 finding (0 medium, 1 low)": every finding counted is low, so none is critical, high or
    // medium (#793's run 2 heading), as long as nothing counts one of those above 0.
    const total = (/(\d+)\s+findings?\b/i.exec(v) || [])[1];
    if (total !== undefined && n('low') === Number(total) && ['critical', 'high', 'medium'].every((sev) => !n(sev))) return true;
    return ['critical', 'high', 'medium'].every((sev) => n(sev) === 0);
  };
  if (counted.every((c) => clean(c.line))) return true;
  const last = counted[counted.length - 1].i;
  const resp = lines.findIndex((line, i) => i > last && BUILDER_RESPONSE.test(line));
  if (resp < 0) return false;
  const answer = lines.slice(resp + 1);
  if (answer.some((line) => /\b(?:critical|high|medium)\b/i.test(line) && OPEN_WORDS.test(line))) return false;
  // Each counted severity must be named in the response with a word that closes it ("fixed",
  // "answered"); a response that never mentions a counted HIGH leaves it open (run on 71ef701).
  // Findings are counted, not severities (Codex finding on 129baac): a heading's "2 medium" needs two
  // closing MEDIUM lines, or one that says how many it closes ("MEDIUM ×2: fixed", "both mediums"),
  // and a response line that names a counted severity without a closing word ("MEDIUM 2: deferred")
  // leaves it open. The need is the largest single count, not the sum: reviewers in one comment
  // often report the same finding, and real responses answer it once.
  const need = { critical: 0, high: 0, medium: 0 };
  for (const c of counted.filter((x) => !clean(x.line))) {
    for (const sev of Object.keys(need)) { const m = new RegExp(`(\\d+)\\s+${sev}\\b`, 'i').exec(c.line); if (m) need[sev] = Math.max(need[sev], Number(m[1])); }
  }
  const named = Object.keys(need).filter((sev) => need[sev] > 0);
  if (!named.length) return false; // an unclean count with no number to answer: unreadable, so open
  const names = (line, sev) => new RegExp(`\\b${sev}s?\\b`, 'i').test(line);
  if (answer.some((line) => named.some((sev) => names(line, sev)) && !CLOSE_WORDS.test(line))) return false;
  const closes = (line, sev) => {
    if (!names(line, sev) || !CLOSE_WORDS.test(line)) return 0;
    const m = new RegExp(`\\b${sev}s?\\s*[x×]\\s*(\\d+)\\b|\\b(\\d+)\\s+${sev}s?\\b`, 'i').exec(line);
    if (m) return Number(m[1] || m[2]);
    if (new RegExp(`\\bboth\\s+${sev}s\\b`, 'i').test(line)) return 2;
    return 1;
  };
  return named.every((sev) => answer.reduce((sum, line) => sum + closes(line, sev), 0) >= need[sev]);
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
  const out = { a: [], b: [], c: [], skipped: [], owned: [] };
  for (const pr of open) {
    const f = facts(pr, now);
    // Every list takes only the agent account's PRs from this repository: a title is outside text,
    // so a fork or anyone else's PR titled "R2: ..." is never work, a claim or merge-ready.
    if (!isAgentPr(pr, repo) || isSkippedKind(pr) || isParked(pr) || f.labels.includes('needs-blue') || f.labels.includes('hold')) continue;
    const owner = ownerOf(pr);
    const rItem = R_ITEMS.find((id) => (pr.title || '').startsWith(`${id}:`));
    const steps = builderSteps(pr, f);
    if (!steps.length) continue;
    // Never fired for, but still counted by the dead-man alert, so stopped workers show up either way.
    if (owner) { out.skipped.push({ n: pr.number, why: `worker ${owner}'s row (only worker ${owner} takes it)` }); out.owned.push({ id: `PR #${pr.number}`, n: pr.number, waitingSince: f.lastActivity }); continue; }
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
    else if (c.includes('moved')) why.push('its head moved after its CI and reviews were read (the next scan reads the new head)');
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
// oldestEventAt: the oldest event the events list reached (ISO), so a null lastWorkerActivity is read
// as "no activity since the last alert" only when that alert is inside the list's reach.
function deadMan({ work, lastWorkerActivity, lastAlertAt, oldestEventAt = null, now }) {
  const owned = work.owned || [];
  if (!hasWork(work) && !owned.length) return null;
  const longWait = work.b.length > 0 || [...work.a, ...work.c, ...owned].some((i) => Number.isFinite(i.waitingSince) && (now - i.waitingSince) / 60000 > DEAD_MAN_MINUTES);
  if (!longWait) return null;
  const idle = Number.isFinite(t(lastWorkerActivity)) ? minutesAgo(lastWorkerActivity, now) : Infinity;
  if (idle <= DEAD_MAN_MINUTES) return null;
  // One alert per silence (Mako main, 2026-12-23: 20 alerts in 24 hours with two PRs open): once an
  // alert is posted, the next comes only after a worker was active again after it. When the events
  // list no longer reaches the last activity, there is no sign of activity since the alert either.
  // When the list doesn't reach back to that alert either, activity after it can't be ruled out, so
  // a new alert is posted (review run on 0fbed146); that alert is then inside the list's reach.
  if (Number.isFinite(t(lastAlertAt))) {
    if (Number.isFinite(t(lastWorkerActivity))) { if (!(t(lastWorkerActivity) > t(lastAlertAt))) return null; }
    else if (Number.isFinite(t(oldestEventAt)) && t(oldestEventAt) <= t(lastAlertAt)) return null;
  }
  const items = [...work.a, ...work.b, ...work.c, ...owned].map((i) => i.id).join(', ');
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

// ---------- GitHub request pace (pure) ----------

// The PRs a scan reads in full (enrich below): agent PRs that can be work or merge-ready.
const scanned = (pulls, repo) => pulls.filter((p) => isAgentPr(p, repo) && !isSkippedKind(p) && !isParked(p)
  && !(p.labels || []).some((l) => ['needs-blue', 'hold'].includes(typeof l === 'string' ? l : l.name)));
const estimateRequests = (pulls, repo, writes) => REQUESTS_FIXED - (writes ? 0 : 3) + REQUESTS_PER_PR * scanned(pulls, repo).length;

// rate: GET /rate_limit's `core` ({ limit, used, remaining, reset }, reset in epoch seconds).
// Returns { ok, line, why }: ok when used + estimate stays at or under the line for now.
function paceCheck({ rate, estimate, now }) {
  if (!rate || !Number.isFinite(rate.limit) || !Number.isFinite(rate.used) || !Number.isFinite(rate.reset)) {
    return { ok: false, line: null, why: 'the repository\'s GitHub request limit could not be read' };
  }
  const leftMin = Math.max(0, (rate.reset * 1000 - now) / 60000);
  const passedMin = Math.min(60, Math.max(0, 60 - leftMin) + PACE_HEAD_START_MINUTES);
  const line = Math.floor(rate.limit * REQUEST_SHARE * passedMin / 60);
  const ok = rate.used + estimate <= line;
  const why = ok ? '' : `the repository has used ${rate.used} of its ${rate.limit} GitHub requests this hour; this scan needs about ${estimate}, and the dispatcher's line is ${line} until ${Math.round(leftMin)} more minutes pass or the hour resets`;
  return { ok, line, why };
}

const requestLine = ({ requests, estimate, rate, pace }) => {
  const used = rate && Number.isFinite(rate.used) ? `${rate.used} of ${rate.limit} used before this run, resets ${new Date(rate.reset * 1000).toISOString().slice(11, 16)} UTC` : 'not read';
  return `GitHub requests: ${requests === null || requests === undefined ? 'not counted' : requests} this run (estimate ${estimate}); the repository's shared hourly limit: ${used}; the dispatcher's line now: ${pace && pace.line !== null ? pace.line : 'none'} (at most ${Math.round(REQUEST_SHARE * 100)}% of the limit, paced over the hour)`;
};

// ---------- rendering ----------

// Titles are outside text: no mentions, links, images or markup reach the pinned issue. A bare URL's
// "://" and a bare "www." are broken too, so GitHub doesn't autolink them (run 2 and run 3 findings).
const plain = (text) => noMentions(text).replace(/:\/\//g, ': / / ').replace(/\bwww\./gi, 'www .').replace(/[[\]()!<>`*_|#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

function renderMergeList({ ready, work, mergeOrderNote, now, fires, fireNote = '' }) {
  const lines = [MARKER, `Updated ${new Date(now).toISOString()} by the dispatcher (.github/workflows/dispatch.yml). It lists, never merges.`,
    'On a busy evening this list can be 40 to 60 minutes old: runs that would take the repository past its GitHub request line skip, and the next scheduled run tries again.', ''];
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
// PR. Returns { n: [conflicts] }, 'main' meaning a conflict with main alone, and 'moved' meaning the
// fetched head is not the head whose CI, reviews and pusher enrich() read (a push in between). A PR
// that conflicts with anything, or whose head moved, is left off the merge list (stricter than
// AGENTS.md, which orders two ready PRs that conflict: the list only names what merges cleanly in
// any order); the next scan reads the new head's facts (Codex finding on e1f5467).
function gitConflicts({ candidates, others, git }) {
  const nums = [...new Set([...candidates, ...others].map((p) => p.number))];
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/dispatch/main', ...nums.map((n) => `+refs/pull/${n}/head:refs/dispatch/pr/${n}`)]);
  const fetched = (n) => git(['rev-parse', '--verify', '--quiet', `refs/dispatch/pr/${n}^{commit}`]).trim();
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
    const want = c.head && c.head.sha;
    if (!want || fetched(c.number) !== want) { out[c.number].push('moved'); continue; }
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
  // Every REST request this run makes, pages included, counted at octokit's request hook.
  // null when the client has no request hook (a test fake); github-script's octokit always has one.
  let requests = null;
  // Wrapped, not an after-hook, so a failed request (a 404 or 5xx, which still uses the limit) counts.
  if (github.hook && typeof github.hook.wrap === 'function') { requests = 0; github.hook.wrap('request', (request, options) => { requests++; return request(options); }); }
  return {
    requests: () => requests,
    // The shared REST limit this hour (GET /rate_limit, which GitHub doesn't count against it).
    rateLimit: () => r.rateLimit.get().then((x) => x.data.resources.core),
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
    // Every run on the head, re-runs included (the API's default filter returns only the latest);
    // facts() takes the latest of each from it, so one request serves both.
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
    const [allChecks, comments, reviews, reviewComments, reactions] = await Promise.all([
      api.allChecks(sha), api.comments(p.number),
      api.reviews(p.number), api.reviewComments(p.number), api.reactions(p.number),
    ]);
    // The head's arrival is its first CI check run's start when it has one (facts above): a push
    // comes before its CI, so the commit date can only move the arrival with a committer date set
    // ahead of the push. The commit is read only for a head with no check run yet (one request
    // fewer per PR; Blue, 2026-12-23, the request count).
    const started = allChecks.some((c) => !/^dispatcher-/.test(c.name || '') && Number.isFinite(t(c.started_at || c.created_at)));
    const headDate = started ? null : (await api.commit(sha)).commit.committer.date;
    const pr = { ...full, checks: latestRuns(allChecks), allChecks, headDate, comments, reviews, reviewComments, reactions, blockers: {}, headPusher: null };
    // Only a PR out of draft whose TLDR says READY TO MERGE can reach the merge list, so only it needs
    // its pusher. A failed read keeps the PR off the list and says why there (never treated as a
    // clean pusher).
    if (!full.draft && facts({ ...full, comments: [] }, Date.now()).saysReady) {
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
// only: a PR number; the read-only scan on a PR event reads just that PR (so an event costs about
// REQUESTS_PER_PR requests, not a full scan's), lists its work, and lists nothing as merge-ready.
async function run({ api, repo, now = Date.now(), conflictsFor = null, fire = null, writes = true, only = null, log = () => {}, warn = log }) {
  if (typeof api.rateLimit !== 'function') throw new Error('the GitHub layer gives no rate limit read: the scan is refused rather than run unpaced');
  const rate = await api.rateLimit();
  const listed = await api.openPulls();
  const pulls = only ? listed.filter((p) => p.number === only) : listed;
  const estimate = estimateRequests(pulls, repo, writes);
  const pace = paceCheck({ rate, estimate, now });
  const counted = () => requestLine({ requests: api.requests ? api.requests() : null, estimate, rate, pace });
  if (!pace.ok) {
    // Nothing is read or written past the PR list: the next scheduled run tries again.
    const fireResult = `not fired: scan skipped (${pace.why})`;
    log(fireResult);
    const summary = `## Dispatcher\nScan skipped to stay under the repository's GitHub request limit: ${pace.why}.\n\n${counted()}\n`;
    return { work: null, ready: null, fireResult, summary, skipped: true };
  }
  const open = await enrich(api, pulls, repo);
  const allPrs = await api.allPullTitles();
  const work = workList({ open, allPrs, repo, now });
  const candidates = open.filter((p) => { const f = facts(p, now); return !p.draft && f.ciGreen && f.codexThumb && f.saysReady && f.reviewDone && p.headPusher && !sameLogin(p.headPusher, HUMAN); });
  const others = pulls.filter((p) => !p.draft && p.head && p.head.repo && p.head.repo.full_name === repo && !(p.user && /dependabot/i.test(p.user.login))
    && !(p.labels || []).some((l) => l.name === 'waits-for-merge'));
  // No conflictsFor (the read-only scan): conflicts stays null, so mergeList lists nothing as ready.
  const conflicts = !conflictsFor || only ? null : candidates.length ? await conflictsFor(candidates, others) : {};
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
    const oldestEventAt = (events || []).map((e) => e.created_at).filter((x) => Number.isFinite(t(x))).sort()[0] || null;
    const alert = deadMan({ work, lastWorkerActivity: lastWorker, lastAlertAt: lastAlert, oldestEventAt, now });
    if (alert) { await api.comment(issue.number, alert); log('dead-man alert posted'); }
  }
  log(fireResult);
  const summary = `${renderSummary({ work, ready, fireResult })}${counted()}\n`;
  log(counted());
  if (fireError) { const e = new Error(fireResult); e.summary = summary; throw e; }
  return { work, ready, fireResult, summary };
}

module.exports = {
  facts, reviewLeavesNothingOpen, isParked, PARKED_ITEMS, OWNED_ROWS, ownerOf, latestRuns, paceCheck, estimateRequests, requestLine, builderSteps, workList, mergeList, deadMan, shouldFire, parseFires, renderMergeList, renderSummary,
  lastAgentActivity, githubApi, run, firstItem, allClaimed, plain, gitConflicts, fireRequest, fireWorker,
  AGENT, HUMAN, CODEX_BOT, MERGE_LIST_TITLE, MARKER, ALERT_MARKER, FIRE_LIMIT_PER_HOUR, FIRE_BUDGET_PER_HOUR, QUIET_MINUTES, DEAD_MAN_MINUTES, FIRE_GAP_MINUTES,
  REQUEST_SHARE, REQUESTS_PER_PR, REQUESTS_FIXED,
};
