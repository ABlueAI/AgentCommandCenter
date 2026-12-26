'use strict';
// Run: node app/dispatch.test.js
//
// R4, the dispatcher: .github/scripts/dispatch.js applies docs/WORKER.md step 0 on fixtures, and
// .github/workflows/dispatch.yml keeps its trust boundary (no pull_request_target; the PR-event job
// is read-only with no secrets; only the main-only `worker-fire` environment holds the fire token).

const fs = require('fs');
const path = require('path');
const d = require('../.github/scripts/dispatch.js');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok  ${msg}`); } else { failed++; console.error(`  FAIL ${msg}`); }
}
function throws(fn, re, msg) {
  try { fn(); assert(false, `${msg} (did not throw)`); } catch (e) { assert(re.test(e.message), `${msg} (${e.message})`); }
}
async function rejects(p, re, msg) {
  try { await p; assert(false, `${msg} (did not reject)`); } catch (e) { assert(re.test(e.message), `${msg} (${e.message})`); }
}

const REPO = 'ABlueAI/AgentCommandCenter';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const green = [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }];
function pr(n, over = {}) {
  return {
    number: n, title: `Fix #${n}: thing`, draft: false, state: 'open', body: '- **Ready to merge:** no (draft)',
    user: { login: d.AGENT }, head: { sha: `sha${n}`, repo: { full_name: REPO } }, labels: [],
    mergeable: true, mergeable_state: 'blocked', checks: green, headDate: ago(120),
    comments: [], reviews: [], reviewComments: [], reactions: [], blockers: {}, headPusher: d.AGENT, ...over,
  };
}
const review = (min, verdict = 'Verdict: no findings') => ({ user: { login: d.AGENT }, created_at: ago(min), body: `## Independent review (Opus)\n\nRun 1\n\n### pr-reviewer: ${verdict}` });
const thumb = (min) => ({ user: { login: d.CODEX_BOT }, content: '+1', created_at: ago(min) });

// ---------- the head's arrival time and the reviewed head (Codex finding on 29946b5) ----------
{
  // Committed 120 minutes ago, but its first CI check started 30 minutes ago: it was pushed after
  // reviews and a 👍 given 60 minutes ago, which covered the previous head.
  const late = [{ status: 'completed', conclusion: 'success', started_at: ago(30) }, { status: 'completed', conclusion: 'success', started_at: ago(25) }];
  const f = d.facts(pr(1, { checks: late, comments: [review(60)], reactions: [thumb(60)] }), NOW);
  assert(!f.codexThumb, 'a 👍 given before the head\'s first check run started does not pass a head committed earlier');
  assert(!f.reviewDone && !f.reviewedHead, 'an Opus review posted before the head\'s first check run started does not cover it');
  const g = d.facts(pr(1, { checks: late, comments: [review(10)], reactions: [thumb(10)] }), NOW);
  assert(g.codexThumb && g.reviewDone, 'a 👍 and a review after the first check run started still count');
  const named = (min, sha) => ({ ...review(min), body: `## Independent review (Opus)\n\nReviewed head: ${sha}\n\nVerdict: no findings` });
  assert(!d.facts(pr(1, { comments: [named(10, 'abcdef1234')] }), NOW).reviewDone, 'a review naming another commit does not cover the head, even when posted after it');
  // A hex head, so the named path is really taken (review of cd9ebb2: 'sha1' never matched the parse).
  const HEX = '0123456789abcdef0123456789abcdef01234567';
  const hexPr = (over) => pr(1, { head: { sha: HEX, repo: { full_name: REPO } }, ...over });
  const bold = (c) => ({ ...c, body: c.body.replace('Reviewed head:', '- **Reviewed head:**').replace(/: (\S+)\n/, ': `$1`\n') });
  assert(d.facts(hexPr({ comments: [named(10, HEX.slice(0, 7))] }), NOW).reviewDone, 'a review naming the head by its first 7 characters covers it');
  assert(d.facts(hexPr({ comments: [named(10, HEX)] }), NOW).reviewDone, 'a review naming the full head covers it');
  assert(d.facts(hexPr({ comments: [bold(named(10, HEX))] }), NOW).reviewDone, 'the bold bullet form naming the head covers it');
  assert(!d.facts(hexPr({ comments: [bold(named(10, 'fedcba9876543210'))] }), NOW).reviewDone, 'the bold bullet form naming another commit does not cover the head, even when posted after it');
  // Codex finding on d19fd63: one comment with run 1 on an older head and a clean run 2 on this one.
  const OLD = 'fedcba9876543210fedcba9876543210fedcba98';
  const twoRuns = (h1, h2) => ({ ...review(10), body: `## Independent review (Opus)\n\n### pr-reviewer, run 1\n\nReviewed head: ${h1}\n\nVerdict: 1 finding (0 critical, 0 high, 1 medium)\n\n### Builder's response\n\n- MEDIUM: fixed in ${h2.slice(0, 7)}\n\n### pr-reviewer, run 2\n\nReviewed head: ${h2}\n\nVerdict: no findings` });
  const tr = twoRuns(OLD, HEX);
  assert(d.reviewLeavesNothingOpen(tr.body), 'the two-run comment\'s newest run leaves nothing open');
  assert(d.facts(hexPr({ comments: [tr] }), NOW).reviewDone, 'a comment whose newest run names the head covers it, though run 1 names an older commit');
  assert(!d.facts(hexPr({ comments: [twoRuns(HEX, OLD)] }), NOW).reviewDone, 'a comment whose newest run names another commit does not cover the head, though run 1 names it');
  const shared = { ...review(10), body: `## Independent review (Opus)\n\nReviewed head: ${HEX}\n\n### pr-reviewer, run 1\n\nVerdict: 1 finding (0 critical, 0 high, 1 medium)\n\n### pr-reviewer, run 2\n\nVerdict: no findings` };
  assert(d.facts(hexPr({ comments: [shared] }), NOW).reviewDone, 'a head named above the comment\'s first run heading covers every run in it');
  const runOneOnly = { ...review(10), body: `## Independent review (Opus)\n\n### pr-reviewer, run 1\n\nReviewed head: ${OLD}\n\nVerdict: 1 finding (0 critical, 0 high, 1 medium)\n\n### pr-reviewer, run 2\n\nVerdict: no findings` };
  assert(d.facts(hexPr({ comments: [runOneOnly] }), NOW).reviewDone, 'run 1\'s head is never read for run 2: with no head of its own, run 2 counts as posted after the head arrived');
  assert(d.facts(hexPr({ checks: late, comments: [bold(named(60, HEX))] }), NOW).reviewedHead === false, 'a review naming the head still has to postdate the head\'s arrival');
  // Codex finding on bb9c1cd: run 1 on an older head, posted before this head arrived (60 minutes ago;
  // the head's first check started 30 minutes ago), and a clean run 2 naming this head appended to the
  // same comment 10 minutes ago. GitHub keeps the comment's created_at and moves its updated_at.
  const appended = { ...twoRuns(OLD, HEX), created_at: ago(60), updated_at: ago(10) };
  const ap = d.facts(hexPr({ checks: late, comments: [appended] }), NOW);
  assert(ap.reviewedHead && ap.reviewDone, 'a clean run naming the head, appended to an older comment after the head arrived, covers it');
  assert(!d.facts(hexPr({ checks: late, comments: [{ ...appended, updated_at: ago(45) }] }), NOW).reviewDone, 'an appended run naming the head still has to be edited in after the head arrived');
  assert(!d.facts(hexPr({ checks: late, comments: [{ ...twoRuns(HEX, OLD), created_at: ago(60), updated_at: ago(10) }] }), NOW).reviewDone, 'an edit never makes a comment whose newest run names another commit cover the head');
  assert(!d.facts(hexPr({ checks: late, comments: [{ ...review(60), updated_at: ago(10) }] }), NOW).reviewDone, 'a review naming no head is still timed by when it was posted, whatever its later edits');
  // Review run 13 on 272d695: a newer comment naming the head leaves a MEDIUM open (posted 15 minutes
  // ago); an older clean comment naming the head (posted 20 minutes ago) is edited later (5 minutes ago).
  const openNewer = { ...named(15, HEX), body: `## Independent review (Opus)\n\nReviewed head: ${HEX}\n\nVerdict: 1 finding (0 critical, 0 high, 1 medium)` };
  const cleanOlderEdited = { ...named(20, HEX), updated_at: ago(5) };
  assert(!d.facts(hexPr({ checks: late, comments: [cleanOlderEdited, openNewer] }), NOW).reviewDone, 'an older clean comment edited after a newer one that leaves a MEDIUM open never hides that MEDIUM');
  assert(!d.facts(hexPr({ checks: late, comments: [openNewer, cleanOlderEdited] }), NOW).reviewDone, 'the same, whatever order the comments are listed in');
  assert(d.facts(hexPr({ checks: late, comments: [{ ...openNewer, created_at: ago(25) }, cleanOlderEdited] }), NOW).reviewDone, 'a clean comment posted after the one with the MEDIUM still closes the loop');
  // Review run 14 on 9554376: an open run naming the head appended (5 minutes ago) to a comment posted
  // before the head arrived, and a clean comment naming the head posted in between (15 minutes ago).
  const openAppended = { ...review(60), created_at: ago(60), updated_at: ago(5), body: `## Independent review (Opus)\n\n### pr-reviewer, run 1\n\nReviewed head: ${OLD}\n\nVerdict: no findings\n\n### pr-reviewer, run 3\n\nReviewed head: ${HEX}\n\nVerdict: 1 finding (0 critical, 0 high, 1 medium)` };
  assert(!d.facts(hexPr({ checks: late, comments: [openAppended, named(15, HEX)] }), NOW).reviewDone, 'a clean comment posted between never hides an open run appended later to an older comment');
  assert(!d.facts(hexPr({ checks: late, comments: [named(15, HEX), openAppended] }), NOW).reviewDone, 'the same, whatever order the comments are listed in');
  // Review run 15 on 37eefe3: three times. An open run naming the head appended 10 minutes ago to an
  // older comment, and a clean comment posted 30 minutes ago and edited 5 minutes ago: the newest by
  // posting and the newest by last edit are both the clean one, so a two-comment check missed it.
  const openAppended10 = { ...openAppended, updated_at: ago(10) };
  const cleanEdited = { ...named(30, HEX), updated_at: ago(5) };
  for (const order of [[openAppended10, cleanEdited], [cleanEdited, openAppended10]]) {
    assert(!d.facts(hexPr({ checks: late, comments: order }), NOW).reviewDone, 'an open run appended between a clean comment\'s posting and its later edit is never hidden');
  }
  // With the appended run clean, the same three times close the loop.
  const cleanAppended10 = { ...openAppended10, body: openAppended10.body.replace('1 finding (0 critical, 0 high, 1 medium)', 'no findings') };
  assert(d.facts(hexPr({ checks: late, comments: [cleanAppended10, cleanEdited] }), NOW).reviewDone, 'the same three times with every run clean close the loop');
  // An open comment edited only before the newest clean one was posted is left behind by it.
  assert(d.facts(hexPr({ checks: late, comments: [{ ...openAppended, updated_at: ago(20) }, named(15, HEX)] }), NOW).reviewDone, 'a clean comment posted after an open run was appended closes the loop');
  assert(!d.mergeList({ open: [pr(2, { checks: late, comments: [review(60)], reactions: [thumb(60)], body: '- **Ready to merge:** READY TO MERGE' })], now: NOW, conflicts: {}, repo: REPO }).some((x) => x.number === 2), 'a head pushed after the old passes is not on the Merge list');
  assert(d.mergeList({ open: [pr(3, { checks: late, comments: [review(10)], reactions: [thumb(10)], body: '- **Ready to merge:** READY TO MERGE' })], now: NOW, conflicts: {}, repo: REPO }).some((x) => x.number === 3), 'the same PR with its passes after the push is on the Merge list');
  // Codex finding on 1de379a: CI re-run on the same head after its reviews. The latest runs started
  // 5 minutes ago; the head's first runs started 30 minutes ago, before the passes at 20 minutes.
  const rerun = [{ status: 'completed', conclusion: 'success', started_at: ago(5) }, { status: 'completed', conclusion: 'success', started_at: ago(4) }];
  const history = [...late, ...rerun];
  const rr = d.facts(pr(4, { checks: rerun, allChecks: history, comments: [review(20)], reactions: [thumb(20)] }), NOW);
  assert(rr.codexThumb && rr.reviewDone && rr.ciGreen, 'a CI re-run on the same head keeps its Codex 👍 and Opus review (the head arrived at its first run, re-runs included)');
  assert(d.mergeList({ open: [pr(4, { checks: rerun, allChecks: history, comments: [review(20)], reactions: [thumb(20)], body: '- **Ready to merge:** READY TO MERGE' })], now: NOW, conflicts: {}, repo: REPO }).some((x) => x.number === 4), 'a PR whose CI was re-run on the same head stays on the Merge list');
  assert(!d.facts(pr(4, { checks: rerun, comments: [review(20)], reactions: [thumb(20)] }), NOW).codexThumb, 'without every run on the head, the latest runs alone would make the passes look stale (the case the fix covers)');
  assert(!d.facts(pr(4, { checks: [{ status: 'completed', conclusion: 'failure', started_at: ago(5) }], allChecks: [...late, { status: 'completed', conclusion: 'failure', started_at: ago(5) }] }), NOW).ciGreen, 'CI green is judged on the latest runs, not on older successful ones');
}

// ---------- parked items (D-158; Codex finding on 1de379a) ----------
{
  const steps = { checks: green, draft: true };
  const w = d.workList({ open: [pr(676, { ...steps, title: 'R6: Rule guards' }), pr(700, { ...steps, title: 'R7: Files that trim themselves' }), pr(677, { ...steps, title: 'Something else' }), pr(701, { ...steps, title: 'Fix #9: x' })], allPrs: [], repo: REPO, now: NOW });
  const ids = [...w.a, ...w.c].map((i) => i.n);
  assert(!ids.includes(676) && !ids.includes(700), `#676 and an R7 PR are never on a work list while D-158 stands, with no hold or needs-blue label (${JSON.stringify(ids)})`);
  assert(ids.includes(701), 'another agent PR needing the same step is still on the list');
  assert(d.isParked({ number: 676, title: 'anything' }) && !d.isParked({ number: 677, title: 'Something else' }), 'PR #676 is parked whatever its title');
  assert(d.shouldFire({ work: w, lastWorkerActivity: ago(90), fires: [], now: NOW }).item !== 'PR #676', 'the dispatcher never fires a worker for #676');
}

// ---------- step 0 d: builder steps ----------
{
  const steps = (p) => d.builderSteps(p, d.facts(p, NOW));
  assert(steps(pr(1, { checks: [{ status: 'completed', conclusion: 'failure' }] })).includes('a check failed'), 'a failed check needs a step');
  assert(steps(pr(1)).length === 0, 'a ready PR with nothing new needs no step');
  assert(steps(pr(1, { reviewComments: [{ user: { login: d.CODEX_BOT }, created_at: ago(30) }] })).some((s) => /Codex/.test(s)), 'an unanswered Codex inline finding needs a step');
  // Codex finding on d3b54ef: each finding is answered on its own, never by an agent comment elsewhere.
  const finding = (id, min, rid) => ({ id, pull_request_review_id: rid, user: { login: d.CODEX_BOT }, created_at: ago(min) });
  const reply = (to, min, login = d.AGENT) => ({ id: to * 10 + min, in_reply_to_id: to, user: { login }, created_at: ago(min) });
  assert(steps(pr(1, { reviewComments: [finding(5, 30)], comments: [{ user: { login: d.AGENT }, created_at: ago(10), body: 'Handed over: fix the Codex findings next run' }] })).some((s) => /Codex/.test(s)), 'a handover comment elsewhere on the PR answers no Codex finding');
  assert(steps(pr(1, { reviewComments: [finding(5, 30), reply(5, 10)] })).length === 0, 'an agent reply in the finding\'s own thread answers it');
  assert(steps(pr(1, { reviewComments: [finding(5, 30), finding(6, 30), reply(5, 10)] })).some((s) => /Codex/.test(s)), 'answering one finding leaves the other open');
  assert(steps(pr(1, { reviewComments: [finding(5, 30), reply(5, 10, 'someone-else')] })).some((s) => /Codex/.test(s)), 'a reply by anyone but an agent login answers nothing');
  assert(steps(pr(1, { reviewComments: [finding(5, 30), { ...reply(5, 40) }] })).some((s) => /Codex/.test(s)), 'a reply older than the finding answers nothing');
  assert(steps(pr(1, { reviewComments: [finding(5, 150)], headDate: ago(60) })).some((s) => /Codex/.test(s)), 'a later push alone, with no reply in the thread, does not answer a Codex finding (docs/WORKER.md step 1 asks for the reply)');
  assert(!d.facts(pr(1, { reviewComments: [finding(5, 150)], headDate: ago(60), reactions: [thumb(20)] }), NOW).codexUnanswered, 'a Codex 👍 after the finding and after the head answers it');
  assert(d.facts(pr(1, { reviewComments: [finding(5, 150)], headDate: ago(60), reactions: [thumb(100)] }), NOW).codexUnanswered, 'a Codex 👍 from before the head answers nothing');
  assert(d.facts(pr(1, { reviewComments: [finding(5, 10)], headDate: ago(60), reactions: [thumb(20)] }), NOW).codexUnanswered, 'a finding posted after the 👍 stays open');
  assert(steps(pr(1, { reviewComments: [finding(5, 30, 77), reply(5, 10)], reviews: [{ id: 77, user: { login: d.CODEX_BOT }, submitted_at: ago(30), body: 'Here are some suggestions' }] })).length === 0, 'a Codex review with inline findings is answered once each of them is');
  assert(steps(pr(1, { reviewComments: [finding(5, 30, 77)], reviews: [{ id: 77, user: { login: d.CODEX_BOT }, submitted_at: ago(30), body: 'Here are some suggestions' }] })).some((s) => /Codex/.test(s)), 'its inline finding still open keeps it open');
  // Codex finding on bc09724: a clean body-only review asks nothing, and a later 👍 covers a review.
  const codexReview = (id, min, body) => ({ id, user: { login: d.CODEX_BOT }, submitted_at: ago(min), body });
  const CLEAN = "Codex Review: Didn't find any major issues. Keep it up!";
  const FINDINGS = '### Codex Review\n\nHere are some automated review suggestions.\n\n<!-- codex-review-turn:2a08f7:findings -->';
  assert(!d.facts(pr(1, { reviews: [codexReview(77, 30, CLEAN)], reactions: [thumb(20)] }), NOW).codexUnanswered, 'a clean Codex review with a current 👍 is not an unanswered finding');
  assert(!d.facts(pr(1, { reviews: [codexReview(77, 30, CLEAN)] }), NOW).codexUnanswered, 'a clean Codex review asks nothing even with no 👍');
  assert(!d.facts(pr(1, { reviews: [codexReview(77, 30, FINDINGS)], reactions: [thumb(20)] }), NOW).codexUnanswered, 'a 👍 after a body-only review and after the head covers it');
  assert(d.facts(pr(1, { reviews: [codexReview(77, 30, FINDINGS)] }), NOW).codexUnanswered, 'a body-only findings review with no 👍, push or linked reply stays open');
  assert(d.facts(pr(1, { reviews: [codexReview(77, 30, FINDINGS)], reactions: [thumb(40)] }), NOW).codexUnanswered, 'a 👍 from before the findings review covers nothing');
  assert(d.facts(pr(1, { reviews: [codexReview(77, 30, `${FINDINGS}\nno major issues`)] }), NOW).codexUnanswered, 'the findings marker wins over clean-sounding words');
  assert(!d.facts(pr(1, { reviews: [codexReview(77, 30, 'Codex Review: Didn\u2019t find any major issues.')] }), NOW).codexUnanswered, 'a clean Codex review with a curly apostrophe asks nothing (review of c957635)');
  assert(d.mergeList({ open: [pr(4, { reviews: [codexReview(77, 30, CLEAN)], reactions: [thumb(20)], comments: [review(10)], body: '- **Ready to merge:** READY TO MERGE' })], now: NOW, conflicts: {}, repo: REPO }).some((x) => x.number === 4), 'a PR with a clean Codex review and a current 👍 is on the Merge list');
  assert(steps(pr(1, { reactions: [thumb(30)] })).some((s) => /not READY TO MERGE/.test(s)), 'CI green, Codex passed, TLDR not ready: needs a step');
  assert(steps(pr(1, { reactions: [thumb(30)], body: '- **Ready to merge:** READY TO MERGE' })).length === 0, 'the same PR whose TLDR says READY TO MERGE needs none');
  assert(steps(pr(1, { reactions: [thumb(200)] })).length === 0, 'a thumb from before the head does not count as Codex passing it');
  assert(steps(pr(1, { mergeable: false, mergeable_state: 'dirty' })).includes('conflicts with main'), 'a conflict with main needs a step');
  assert(steps(pr(1, { draft: true })).some((s) => /review loop/.test(s)), 'a green draft with no review since its head needs a step');
  assert(steps(pr(1, { draft: true, comments: [review(30)] })).length === 0, 'a green draft reviewed since its head needs none');
  // Codex finding on b9a0da0: a review that leaves a high or medium finding open does not finish the loop.
  const openFinding = review(30, 'Verdict: 3 findings (0 critical, 1 high, 1 medium, 1 low)');
  assert(steps(pr(1, { draft: true, comments: [openFinding] })).some((s) => /review loop/.test(s)), 'a green draft whose newest review leaves a high or medium open still needs a step');
  assert(steps(pr(1, { draft: true, comments: [review(30, 'Verdict: 1 finding (0 critical, 0 high, 0 medium, 1 low)')] })).length === 0, 'a review with only low findings finishes the loop');
  assert(steps(pr(1, { draft: true, comments: [{ ...openFinding, body: `${openFinding.body}\n\n### Builder's response\n\nNo high or medium finding is open.` }] })).length === 0, 'a review whose builder answered every high and medium ("No high or medium finding is open") finishes the loop');
  assert(steps(pr(1, { draft: true, comments: [review(40), openFinding] })).some((s) => /review loop/.test(s)), 'the newest review since the head decides, not an older clean one');
  assert(steps(pr(1, { draft: true, comments: [review(30, 'Verdict: 2 findings (0 critical, 0 high, 0 medium, 2 low)\n### security-reviewer: Verdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)')] })).some((s) => /review loop/.test(s)), 'every verdict line in the comment counts, the pre-ready reviewers included');
  assert(steps(pr(1, { draft: true, comments: [{ user: { login: d.AGENT }, created_at: ago(30), body: '## Independent review (Opus)\n\nRun 1' }] })).some((s) => /review loop/.test(s)), 'a review comment with no verdict line does not finish the loop');
  assert(steps(pr(1, { draft: true, comments: [openFinding], body: '- **Ready to merge:** NOT READY: review cap reached (one MEDIUM)' })).length === 0, 'a draft at the review cap is not work (no more runs are allowed)');
  assert(!d.reviewLeavesNothingOpen('Verdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\nIt stays a draft until no high or medium finding is open.'), 'the "No high or medium finding is open" line counts only at the start of a line');
  assert(d.reviewLeavesNothingOpen('Verdict: no findings'), 'a "no findings" verdict is clean');
  assert(d.reviewLeavesNothingOpen('Verdict: 2 findings (0 critical, 0 high, 0 medium, 2 low)') && !d.reviewLeavesNothingOpen('Verdict: 3 findings (0 critical, 0 high, 2 low)'), 'a verdict that does not state the medium count, and whose lows do not make up its total, is not read as clean');
  assert(d.reviewLeavesNothingOpen('Verdict: 2 findings (0 critical, 0 high, 2 low)') && d.reviewLeavesNothingOpen('### Run 2: 1 finding (0 medium, 1 low)'), 'a count whose lows make up its total is clean (#793\'s run 2 heading)');
  assert(!d.reviewLeavesNothingOpen('Verdict: 2 findings (1 high, 2 low)'), 'a count with a high above 0 is never clean, whatever its lows say');
  // PR #674 run 3: a comment holding a single run reads its own "Previous findings" line too.
  assert(!d.reviewLeavesNothingOpen('## Independent review (Opus): run 3 (delta)\n\nVerdict: no findings\nPrevious findings: 0 fixed, 1 still open'),
    'a single-run comment whose "Previous findings" line counts one still open is not clean');
  assert(!d.reviewLeavesNothingOpen('Verdict: 2 findings (0 critical, 0 high, 0 medium, 2 low)\nPrevious findings: 3 fixed, 2 open\n\n### Builder\'s response\n- LOWs: follow-ups.'),
    'nor one whose count is clean but whose earlier findings stay open, even with a builder\'s response (no severity given: unreadable)');
  // PR #674 run 4: an open LOW (a follow-up) doesn't keep a review open; an open MEDIUM does.
  assert(d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 3 fixed, 1 still open\n- [LOW] the wording: still open (a follow-up).'),
    'a previous LOW still open, named in its section, leaves the review clean');
  assert(d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 2 fixed, 1 low still open'), 'and so does "1 low still open" on the line itself');
  assert(!d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 3 fixed, 1 still open\n- [MEDIUM] the reader: still open (partly fixed).'),
    'a previous MEDIUM still open, named in its section, keeps it open');
  assert(!d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 2 fixed, 1 medium still open'), 'and so does "1 medium still open" on the line itself');
  assert(!d.reviewLeavesNothingOpen('## Independent review (Opus)\n\nPrevious findings: 2 fixed, 1 medium still open\n\nVerdict: no findings'),
    'a "Previous findings" line above the count is read too');
  assert(!d.reviewLeavesNothingOpen('### pr-reviewer, run 2: no findings\nNo high or medium finding is open.\n\n### pr-reviewer, run 3: no findings\nPrevious findings: 1 fixed, 1 medium still open'),
    'an earlier run\'s "none open" line does not clear a later run\'s open MEDIUM');
  // Codex finding on c110057a: the newest run is chosen before a "none open" line is read.
  const run1Clean = '## Independent review (Opus)\n\n### pr-reviewer, run 1: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n\n### Builder\'s response\n\nHIGH: fixed.\nNo high or medium finding is open.\n\n';
  assert(!d.reviewLeavesNothingOpen(`${run1Clean}### pr-reviewer, run 2: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n- MEDIUM: a new one.`),
    'run 1\'s response saying none is open does not clear run 2\'s unanswered MEDIUM (Codex\'s fixture)');
  assert(!d.reviewLeavesNothingOpen(`${run1Clean}### pr-reviewer, run 2: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n### Builder's response\n\nMEDIUM: will fix in the next push.`),
    'nor does it clear run 2\'s MEDIUM when run 2 has its own response that leaves it open');
  assert(d.reviewLeavesNothingOpen(`${run1Clean}### pr-reviewer, run 2: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n### Builder's response\n\nMEDIUM: fixed.\nNo high or medium finding is open.`),
    'run 2\'s own response saying none is open still counts');
  // Codex finding on f892416: the newest run is found whether or not its own builder's response is
  // posted yet. Codex's fixture: run 1 with one MEDIUM and its fix, then a clean run 2.
  const codexRuns = '## Independent review (Opus): runs 1 and 2\n\n### pr-reviewer, run 1\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n### Builder\'s response\n- MEDIUM: fixed in abc1234.\n\n### pr-reviewer, run 2 (delta)\nVerdict: no findings\nPrevious findings: 1 fixed, 0 still open\n';
  assert(d.reviewLeavesNothingOpen(codexRuns), 'a clean run 2 with no response of its own leaves nothing open');
  assert(d.reviewLeavesNothingOpen(`${codexRuns}\n### Builder's response\n- None needed.`), 'and still does once run 2\'s response is appended (Codex\'s fixture)');
  assert(!d.reviewLeavesNothingOpen(`${codexRuns.replace('Verdict: no findings', 'Verdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)')}\n### Builder's response\n- LOW: filed.`),
    'a run 2 MEDIUM that its own response never closes keeps it open, response appended or not');
  assert(!d.reviewLeavesNothingOpen('### pr-reviewer, run 1\nVerdict: no findings\n\n### Builder\'s response\n- none\n\n### pr-reviewer, run 2\nVerdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n\n### Builder\'s response (run 2)\n- HIGH: will be fixed in the next push.'),
    'a response heading that names its run is not read as the start of a run');
  // Review run 6 on a2d4e89: a later section with no run number ("### Extra delta run", a final
  // security check) is not cleared by the response above it.
  const extra = '### Run 2 (delta)\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n### Builder\'s response\nMEDIUM: fixed.\nNo high or medium finding is open.\n\n';
  assert(!d.reviewLeavesNothingOpen(`${extra}### Extra delta run ("One small last fix")\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)`),
    'a response\'s "none open" line does not clear a later extra delta run\'s MEDIUM (review run 6)');
  assert(!d.reviewLeavesNothingOpen(`${extra}### Final security check 4 (fresh, whole diff)\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)`),
    'nor a later final security check\'s MEDIUM (review run 6)');
  assert(!d.reviewLeavesNothingOpen(`${extra}### Final security check 4 (fresh, whole diff)\nVerdict: no findings`),
    'a clean final security check below a response, with no response of its own, is read as open (fails closed: left off the Merge list, never listed wrongly)');
  // A heading's run number is its first "run N" (review run 6 on a2d4e89): PR #674's own runs 4 and 5
  // comment of 2026-12-24 heads run 5 "### pr-reviewer, run 5 (delta since run 4's input)".
  const r674 = '## Independent review (Opus): runs 4 and 5\n\n### pr-reviewer, run 4 (delta)\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)\nPrevious findings: 3 fixed, 1 medium still open\n\n### Builder\'s response\n- MEDIUM: fixed.\n\n### pr-reviewer, run 5 (delta since run 4\'s input)\nVerdict: 1 finding (0 critical, 0 high, 0 medium, 1 low)\nPrevious findings: 1 fixed, 0 still open\n\n### Builder\'s response\n- LOW: filed.\n\nNo high or medium is open on c110057a.';
  assert(d.reviewLeavesNothingOpen(r674), 'run 5\'s heading naming "run 4\'s input" is still run 5, so run 4\'s "1 medium still open" is overridden (PR #674\'s real comment)');
  assert(d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 4 fixed, 0 still open') && d.reviewLeavesNothingOpen('Verdict: no findings\nPrevious findings: 2 fixed, 1 open as expected (the TLDR, fixed in the body)'),
    'a "Previous findings" line with none open, or open "as expected", stays clean');
  assert(d.reviewLeavesNothingOpen('### pr-reviewer, run 1: 1 finding (0 critical, 0 high, 0 medium, 1 low)\nPrevious findings: 1 still open\n\n### pr-reviewer, run 2: no findings\nPrevious findings: 1 fixed, 0 still open'),
    'only the last counted run\'s own "Previous findings" line is read, not an earlier run\'s');
  assert(steps(pr(1, { draft: true, labels: [{ name: 'builds-ahead' }] })).length === 0, 'a builds-ahead draft starts no review');
  assert(steps(pr(1, { draft: true, checks: [{ status: 'in_progress' }] })).length === 0, 'a draft with CI running waits');
  const waits = { labels: [{ name: 'waits-for-merge' }], draft: true, comments: [review(30)], body: '- **Ready to merge:** no (waits for #9; conflicts in a.js)' };
  assert(steps(pr(1, { ...waits, blockers: { 9: 'merged' } })).some((s) => /blocker #9 merged/.test(s)), 'a wait whose blocker merged needs a step');
  assert(steps(pr(1, { ...waits, blockers: { 9: 'open' } })).length === 0, 'a wait whose blocker is open needs none');
  assert(steps(pr(1, { ...waits, body: '- **Ready to merge:** no' })).some((s) => /names no blocker/.test(s)), 'a waits-for-merge label with no blocker named needs a step');
  assert(steps(pr(1, { reviews: [{ user: { login: d.CODEX_BOT }, submitted_at: ago(30), body: 'One finding' }] })).some((s) => /Codex/.test(s)), 'an unanswered Codex review with a body needs a step');
  assert(steps(pr(1, { reviews: [{ user: { login: d.CODEX_BOT }, submitted_at: ago(30), body: '' }] })).length === 0, 'a Codex review with no body is not a finding');
  const bodyOnly = { id: 88, user: { login: d.CODEX_BOT }, submitted_at: ago(30), body: 'One finding' };
  assert(steps(pr(1, { reviews: [bodyOnly], comments: [{ user: { login: d.AGENT }, created_at: ago(10), body: 'Handed over' }] })).some((s) => /Codex/.test(s)), 'an agent comment that does not link a body-only Codex review does not answer it');
  assert(steps(pr(1, { reviews: [bodyOnly], comments: [{ user: { login: d.AGENT }, created_at: ago(10), body: 'Answer to https://github.com/x/y/pull/1#pullrequestreview-88: wrong, because' }] })).length === 0, 'an agent comment linking the review answers it');
  assert(steps(pr(1, { reviews: [bodyOnly], headDate: ago(10) })).length === 0, 'a push after a body-only Codex review answers it');
  assert(steps(pr(1, { checks: [...green, { name: 'dispatcher-scan', status: 'completed', conclusion: 'failure' }] })).length === 0 &&
    d.facts(pr(1, { checks: [...green, { name: 'dispatcher-scan', status: 'in_progress' }] }), NOW).ciGreen, 'the dispatcher\'s own check runs are not the PR\'s CI');
  assert(d.facts(pr(1, { headDate: undefined }), NOW).lastActivity === 0, 'a missing head date does not break the run');
}

// ---------- step 0 a, b, c and e: the work list ----------
{
  const failing = { checks: [{ status: 'completed', conclusion: 'failure' }] };
  const open = [
    pr(10, { ...failing, title: 'R2: Context diet, stage 1' }),
    pr(11, failing),
    pr(12, { ...failing, labels: [{ name: 'needs-blue' }] }),
    pr(13, { ...failing, labels: [{ name: 'hold' }] }),
    pr(14, { ...failing, title: 'Sweeper status 2026-12-11: STATUS.md' }),
    pr(15, { ...failing, user: { login: 'dependabot[bot]' } }),
    pr(16, { ...failing, head: { sha: 'x', repo: { full_name: 'someone/fork' } } }),
    pr(17, { ...failing, comments: [{ user: { login: d.AGENT }, created_at: ago(5) }] }),
    pr(18, { ...failing, body: `<!-- runner-lock: expires=${new Date(NOW + 3600000).toISOString().slice(0, 16)}Z session=s -->` }),
    pr(19, { ...failing, body: `<!-- runner-lock: expires=${new Date(NOW - 3600000).toISOString().slice(0, 16)}Z session=s -->` }),
    pr(20, { ...failing, headDate: ago(10) }),
    pr(21, { ...failing, title: 'R2: from a fork', head: { sha: 'f', repo: { full_name: 'someone/fork' } } }),
    pr(22, { ...failing, title: 'R3: someone else', user: { login: 'someone' } }),
    pr(23, { ...failing, title: 'R1: on hold', labels: [{ name: 'hold' }] }),
    pr(24, { ...failing, reviews: [{ user: { login: d.AGENT }, submitted_at: ago(5), body: '' }] }),
    // Step 0 e counts only an agent account's activity (Mako main, 2026-12-23): Blue's comment is his
    // go-ahead, and a Codex review or someone else's comment is no worker on the PR.
    pr(25, { ...failing, comments: [{ user: { login: d.HUMAN }, created_at: ago(5), body: 'Go ahead: one more push.' }] }),
    pr(26, { ...failing, reviews: [{ user: { login: d.CODEX_BOT }, submitted_at: ago(5), body: '' }], comments: [{ user: { login: 'x' }, created_at: ago(5) }] }),
  ];
  const mine = { user: { login: d.AGENT }, head: { repo: { full_name: REPO } } };
  const allPrs = [{ ...mine, title: 'R1: decisions', state: 'open' }, { ...mine, title: 'R2: Context diet', state: 'open' }, { ...mine, title: 'R3: old', state: 'closed', merged_at: null },
    { ...mine, title: 'R4: merged', state: 'closed', merged_at: ago(9) }, { title: 'R5: a fork claims it', state: 'open', user: { login: 'someone' }, head: { repo: { full_name: 'someone/fork' } } }];
  const w = d.workList({ open, allPrs, repo: REPO, now: NOW });
  assert(w.a.map((i) => i.id).join() === 'PR #10', 'a: the agent\'s R-item PR that needs a step; a fork\'s, someone else\'s and a held one are never work');
  assert(w.b.map((i) => i.id).join() === 'R3,R5', 'b: R-items with no open or merged agent PR (a closed, unmerged one does not count, nor a fork\'s PR with the title)');
  assert(w.c.map((i) => i.n).join() === '11,19,25,26', 'c: agent PRs needing a step, without needs-blue, hold, the status PR, Dependabot, forks, recent agent activity or a live lock (a stale lock, Blue\'s comment and a Codex review do not count)');
  assert(w.skipped.map((s) => s.n).sort().join() === '17,18,20,24', 'skipped: an agent\'s comment, review or push in the last 20 minutes, and a live runner lock');
  assert(d.firstItem(w).id === 'PR #10', 'a worker takes a before b before c');
  const idle = d.workList({ open: [pr(30)], allPrs: ['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => ({ title: `${r}: x`, state: 'open', user: { login: d.AGENT }, head: { repo: { full_name: REPO } } })), repo: REPO, now: NOW });
  assert(!d.firstItem(idle), 'no work: idle');
}

// ---------- merge list, dead-man and fire budget ----------
{
  const R = '- **Ready to merge:** READY TO MERGE';
  const ok = { reactions: [thumb(30)], body: R, comments: [review(40)] };
  const ready = pr(40, ok);
  const open = [ready, pr(41, { ...ok, body: '- **Ready to merge:** no (draft)' }), pr(42, { ...ok, draft: true }), pr(43, ok),
    pr(44, { ...ok, reactions: [] }), pr(45, { ...ok, comments: [] }), pr(46, { ...ok, head: { sha: 'f', repo: { full_name: 'someone/fork' } } }),
    pr(47, { ...ok, user: { login: 'someone' } }), pr(48, { ...ok, labels: [{ name: 'needs-blue' }] }),
    pr(49, { ...ok, body: '- **Ready to merge:** no (draft; READY TO MERGE once #12 merges)' }), pr(50, { ...ok, body: '- **Ready to merge:** no (not ready to merge until Codex passes)' }),
    pr(51, { ...ok, body: '- **Ready to merge:** NOT READY: no Codex pass' }), pr(52, { ...ok, body: '- **Ready to merge:** yes' }),
    pr(53, { ...ok, reviewComments: [{ id: 5, user: { login: d.CODEX_BOT }, created_at: ago(10) }] })];
  const list = d.mergeList({ open, now: NOW, conflicts: { 43: [40] }, repo: REPO });
  assert(list.map((p) => p.number).join() === '40,52', 'the merge list: agent PR from this repo, CI green, Codex thumb after head, reviewed since head, TLDR line starts READY TO MERGE or yes, out of draft, no hold label, test-merge clean');
  assert(list.leftOff.find((l) => l.n === 53) && /Codex review or finding nobody answered/.test(list.leftOff.find((l) => l.n === 53).why.join()),
    'a Codex finding posted after its 👍 on the same head keeps the PR off the merge list (Codex finding on 59ef54a)');
  assert(list.leftOff.map((l) => l.n).filter((n) => n !== 53).join() === '43,44,45' && /conflicts with #40/.test(list.leftOff[0].why.join()) && /no Codex 👍/.test(list.leftOff[1].why.join()) && /Independent review/.test(list.leftOff[2].why.join()),
    'a PR whose TLDR says READY TO MERGE but is left off is named with the reason');
  // Codex finding on 564bf25: the latest pusher, not only the author, must not be ABlueAI, and an
  // unread pusher is never treated as clean.
  const pushers = d.mergeList({ open: [pr(70, ok), pr(71, { ...ok, headPusher: 'ablueai' }), pr(72, { ...ok, headPusher: null }), pr(73, { ...ok, headPusher: null, headPusherError: 'reading its latest pusher failed: 403' }), pr(74, { ...ok, headPusher: 'mako-agents[bot]' })], now: NOW, conflicts: {}, repo: REPO });
  assert(pushers.map((p) => p.number).join() === '70,74', 'only PRs whose head an agent pushed are on the merge list');
  assert(/pushed as ABlueAI/.test(pushers.leftOff.find((l) => l.n === 71).why.join()), 'a head pushed as ABlueAI (any case) is left off, saying so');
  assert(/latest pusher could not be verified \(no push of the head/.test(pushers.leftOff.find((l) => l.n === 72).why.join()), 'a head with no matching push is left off, saying the pusher is unverified');
  assert(/latest pusher could not be verified \(reading its latest pusher failed: 403\)/.test(pushers.leftOff.find((l) => l.n === 73).why.join()), 'a failed pusher read is left off with the error');
  const unchecked = d.mergeList({ open, now: NOW, repo: REPO });
  assert(unchecked.length === 0 && unchecked.leftOff.some((l) => l.n === 40 && /test-merge not run/.test(l.why.join())),
    'without a test-merge (the read-only scan) no PR is listed as ready; each is left off saying the merge was not checked');
  const text = d.renderMergeList({ ready: list, work: { a: [], b: [{ id: 'R5', steps: ['no PR yet'] }], c: [] }, now: NOW, fires: [] });
  assert(text.startsWith(d.MARKER) && text.includes('- READY TO MERGE: #40') && text.includes('- Left off: #43') && text.includes('- R5: no PR yet') && text.includes('Merge order: any order: #40'), 'the Merge list issue body');
  const hostile = d.renderMergeList({ ready: [pr(1, { title: 'thanks @someone ![x](https://e.vil/i.png) [link](https://e.vil) <b>' })], work: { a: [], b: [], c: [] }, now: NOW });
  assert(!hostile.includes('@someone') && !/\]\(|<b>/.test(hostile), 'the Merge list carries no mention, link, image or markup from a title');

  const work = { a: [], b: [{ id: 'R5', steps: [] }], c: [], skipped: [] };
  const fresh = { a: [{ id: 'PR #9', steps: [], waitingSince: NOW - 10 * 60000 }], b: [], c: [], skipped: [] };
  assert(d.deadMan({ work: fresh, lastWorkerActivity: ago(500), now: NOW }) === null, 'no alert for work that has waited under 60 minutes, however long the workers were idle');
  assert(d.deadMan({ work: { ...fresh, a: [{ ...fresh.a[0], waitingSince: NOW - 70 * 60000 }] }, lastWorkerActivity: ago(500), now: NOW }), 'an alert once a PR item waited over 60 minutes with idle workers');
  const none = { a: [], b: [], c: [], skipped: [] };
  assert(d.deadMan({ work: none, lastWorkerActivity: ago(500), now: NOW }) === null, 'no alert without work');
  assert(d.deadMan({ work, lastWorkerActivity: ago(30), now: NOW }) === null, 'no alert when a worker was active within 60 minutes');
  const alert = d.deadMan({ work, lastWorkerActivity: ago(90), now: NOW });
  assert(alert && alert.includes(d.ALERT_MARKER) && alert.includes('NOT READY: workers idle') && alert.includes('R5') && alert.includes('90 minutes'), 'an alert after 60 idle minutes names the waiting work');
  assert(d.deadMan({ work, lastWorkerActivity: ago(90), lastAlertAt: ago(20), now: NOW }) === null, 'no second alert in the same silence (20 minutes after the first)');
  assert(d.deadMan({ work, lastWorkerActivity: ago(300), lastAlertAt: ago(200), now: NOW }) === null, 'no second alert in the same silence, however long ago the first was (Mako main, 2026-12-23)');
  assert(d.deadMan({ work, lastWorkerActivity: null, lastAlertAt: ago(200), now: NOW }), 'with no activity seen and no sign of how far the events list reaches, a new alert is posted rather than silenced');
  assert(d.deadMan({ work, lastWorkerActivity: null, lastAlertAt: ago(200), oldestEventAt: ago(300), now: NOW }) === null, 'no second alert when the events list reaches back past the last alert and shows no activity');
  assert(d.deadMan({ work, lastWorkerActivity: null, lastAlertAt: ago(500), oldestEventAt: ago(300), now: NOW }), 'an alert older than the events list reaches no longer silences a new one (review run on 0fbed146)');
  assert(d.deadMan({ work, lastWorkerActivity: ago(90), lastAlertAt: ago(200), now: NOW }), 'a new silence after activity since the last alert raises a new alert');
  {
    // Mako main's test of b48c591a: 24 hours of 10-minute runs with work waiting and no worker
    // activity gave 20 alerts. Now: one.
    let lastAlertAt = null;
    let alerts = 0;
    const start = NOW;
    const quiet = new Date(start - 120 * 60000).toISOString();
    for (let m = 0; m <= 24 * 60; m += 10) {
      const now = start + m * 60000;
      const waiting = { ...work, a: [{ id: 'PR #9', steps: [], waitingSince: start - 120 * 60000 }] };
      if (d.deadMan({ work: waiting, lastWorkerActivity: quiet, lastAlertAt, now })) { alerts++; lastAlertAt = new Date(now).toISOString(); }
    }
    assert(alerts === 1, `24 hours of silence with two items waiting raise one alert (got ${alerts})`);
    let more = 0;
    for (let m = 0; m <= 6 * 60; m += 10) {
      const now = start + (24 * 60 + m) * 60000;
      const activity = new Date(start + 24 * 60 * 60000 + 30 * 60000).toISOString(); // a worker run 30 minutes in
      const seen = now >= Date.parse(activity) ? activity : quiet;
      if (d.deadMan({ work, lastWorkerActivity: seen, lastAlertAt, now })) { more++; lastAlertAt = new Date(now).toISOString(); }
    }
    assert(more === 1, `after a worker run, the next silence raises exactly one more alert (got ${more})`);
  }
  assert(d.deadMan({ work, lastWorkerActivity: null, now: NOW }).includes('longer than the events list reaches'), 'no worker activity at all still alerts');

  assert(d.shouldFire({ work: none, fires: [], now: NOW }).fire === false, 'no fire without work');
  assert(d.shouldFire({ work, lastWorkerActivity: ago(5), fires: [], now: NOW }).fire === false, 'no fire while a worker was active in the last 15 minutes');
  const f = d.shouldFire({ work, lastWorkerActivity: ago(40), fires: [ago(70)], now: NOW });
  assert(f.fire && f.item === 'R5' && f.fires.length === 1, 'fires the first item and keeps only the last hour\'s fires');
  assert(/under 10 minutes/.test(d.shouldFire({ work, lastWorkerActivity: ago(40), fires: [ago(4)], now: NOW }).why), 'never two fires within 10 minutes, whatever event runs it');
  const six = Array.from({ length: d.FIRE_BUDGET_PER_HOUR }, (_, k) => ago(12 + k));
  assert(/budget/.test(d.shouldFire({ work, lastWorkerActivity: ago(40), fires: six, now: NOW }).why), `at most ${d.FIRE_BUDGET_PER_HOUR} fires an hour, under the 30-an-hour /fire limit`);
  assert(d.FIRE_BUDGET_PER_HOUR < d.FIRE_LIMIT_PER_HOUR, 'the fire budget stays under the routine limit');
  assert(d.parseFires(d.renderMergeList({ ready: [], work: none, now: NOW, fires: [ago(1), ago(2)] })).length === 2, 'the fire log round-trips through the issue body');
}

// ---------- the /fire request ----------
(async () => {
  const url = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire';
  const req = d.fireRequest({ url, token: 'tok', item: 'PR #672' });
  assert(req.init.method === 'POST' && req.init.headers.Authorization === 'Bearer tok' && req.init.headers['anthropic-version'] && JSON.parse(req.init.body).text === 'Dispatcher item: PR #672',
    'the fire POSTs only the item ID with the bearer token and a version header');
  throws(() => d.fireRequest({ url: 'https://evil.example/fire', token: 'tok', item: 'R2' }), /not a routine \/fire URL/, 'the token is never sent to any other URL');
  throws(() => d.fireRequest({ url, token: 'tok', item: 'R2; rm -rf' }), /refusing to fire/, 'only an item ID the dispatcher built is sent');
  throws(() => d.fireRequest({ url, token: '', item: 'R2' }), /no FIRE_TOKEN/, 'no token, no fire');
  const res = (status) => async () => ({ status, ok: status < 300, headers: { get: () => '60' } });
  assert(await d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(200) }), 'a 200 fire succeeds');
  await rejects(d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(429) }), /rate limit.*no retry/, 'a 429 stops with no retry');
  await rejects(d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(500) }), /returned 500; no retry/, 'another failure stops with no retry');

  // ---------- the merge-order test-merge ----------
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'merge-tree') {
      const [a, b] = args.slice(-2);
      if (b === 'refs/dispatch/pr/51' && a === 'refs/dispatch/main') { const e = new Error('conflict'); e.status = 1; throw e; }
      if (a === 'C52' && b === 'refs/dispatch/pr/50') { const e = new Error('conflict'); e.status = 1; throw e; }
      return 'tree\n';
    }
    if (args.includes('commit-tree')) return args.includes('refs/dispatch/pr/52') ? 'C52\n' : 'C\n';
    if (args[0] === 'rev-parse') { const m = /refs\/dispatch\/pr\/(\d+)/.exec(args.join(' ')); return `sha${m[1]}\n`; }
    return '';
  };
  const c = d.gitConflicts({ candidates: [pr(50), pr(51)], others: [pr(50), pr(51), pr(52)], git });
  assert(JSON.stringify(c) === '{"50":[52],"51":["main"]}', 'test-merge: a conflict with main alone, and with main plus another PR');
  const moved = d.gitConflicts({ candidates: [pr(50, { head: { sha: 'reviewedA', repo: { full_name: REPO } } })], others: [], git });
  assert(JSON.stringify(moved) === '{"50":["moved"]}', 'a candidate whose fetched head is not the head its facts were read for is never test-merged as clean (Codex finding on e1f5467)');
  const movedList = d.mergeList({ open: [pr(50, { body: '- **Ready to merge:** READY TO MERGE' })], now: Date.now(), conflicts: moved, repo: REPO });
  assert(!movedList.some((p) => p.number === 50) && movedList.leftOff.some((l) => l.n === 50 && /head moved/.test(l.why.join())), 'a moved head keeps the PR off the Merge list and says why');
  assert(calls[0].startsWith('fetch --quiet --no-tags origin +refs/heads/main:refs/dispatch/main') && calls[0].includes('+refs/pull/52/head:refs/dispatch/pr/52'), 'fetches main and each PR head without checking them out');
  throws(() => d.gitConflicts({ candidates: [pr(50)], others: [], git: (a) => { if (a[0] === 'merge-tree') { const e = new Error('bad object'); e.status = 128; throw e; } return a[0] === 'rev-parse' ? 'sha50\n' : ''; } }), /bad object/, 'a git error that is not a conflict fails the run');

  // The same check with real Git (Codex finding on e1f5467): the candidate's facts were read for
  // commit A, then B was pushed to its PR ref before the fetch. B must not pass as clean.
  {
    const { execFileSync } = require('child_process');
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-moved-'));
    try {
      const run = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const work = path.join(tmp, 'work');
      const scan = path.join(tmp, 'scan');
      fs.mkdirSync(work); fs.mkdirSync(scan);
      run(work, ['init', '-q']);
      fs.writeFileSync(path.join(work, 'a.txt'), 'main\n'); run(work, ['add', '.']); run(work, ['commit', '-q', '-m', 'main']);
      run(work, ['checkout', '-q', '--detach']);
      fs.writeFileSync(path.join(work, 'b.txt'), 'A\n'); run(work, ['add', '.']); run(work, ['commit', '-q', '-m', 'A']);
      const shaA = run(work, ['rev-parse', 'HEAD']).trim();
      run(work, ['update-ref', 'refs/pull/50/head', shaA]);
      run(scan, ['init', '-q']); run(scan, ['remote', 'add', 'origin', work]);
      const realGit = (args) => run(scan, args);
      const clean = d.gitConflicts({ candidates: [pr(50, { head: { sha: shaA, repo: { full_name: REPO } } })], others: [], git: realGit });
      assert(JSON.stringify(clean) === '{"50":[]}', 'real Git: the head whose facts were read merges cleanly');
      fs.writeFileSync(path.join(work, 'b.txt'), 'B, never reviewed\n'); run(work, ['commit', '-q', '-am', 'B']);
      run(work, ['update-ref', 'refs/pull/50/head', run(work, ['rev-parse', 'HEAD']).trim()]);
      const after = d.gitConflicts({ candidates: [pr(50, { head: { sha: shaA, repo: { full_name: REPO } } })], others: [], git: realGit });
      assert(JSON.stringify(after) === '{"50":["moved"]}', 'real Git: a push between the facts read and the fetch keeps the PR off the list');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ---------- run(): read-only on PR events, writes on main events ----------
  const fake = (over = {}) => {
    const log = [];
    return {
      log,
      api: {
        rateLimit: async () => ({ limit: 1000, used: 0, remaining: 1000, reset: NOW / 1000 + 1800 }),
        openPulls: async () => [{ number: 60, title: 'R2: x', draft: true, user: { login: d.AGENT }, head: { sha: 's', repo: { full_name: REPO } } }],
        allPullTitles: async () => [{ title: 'R2: x', state: 'open' }],
        pull: async (n) => pr(n, { title: 'R2: x', draft: true }),
        checks: async () => green,
        allChecks: async () => green,
        commit: async () => ({ commit: { committer: { date: ago(120) } } }),
        headPusher: async () => d.AGENT,
        comments: async () => [], reviews: async () => [], reviewComments: async () => [], reactions: async () => [],
        events: async () => [{ type: 'PushEvent', actor: { login: d.AGENT }, created_at: ago(90) }],
        findIssues: async () => [],
        createIssue: async (body) => { log.push(['create', body]); return { number: 1, node_id: 'N', body }; },
        updateIssue: async (n, body) => log.push(['update', n, body]),
        comment: async (n, body) => log.push(['comment', n, body]),
        pin: async () => log.push(['pin']),
        ...over,
      },
    };
  };
  const ro = fake();
  const r1 = await d.run({ api: ro.api, repo: REPO, now: NOW, writes: false });
  assert(ro.log.length === 0 && /read-only/.test(r1.fireResult) && r1.work.a[0].id === 'PR #60', 'a PR event lists work and writes nothing');
  const rw = fake();
  const fired = [];
  const r2 = await d.run({ api: rw.api, repo: REPO, now: NOW, fire: async (i) => fired.push(i) });
  assert(rw.log[0][0] === 'create' && rw.log[1][0] === 'pin', 'a main event creates and pins the Merge list issue');
  const src = fs.readFileSync(path.join(__dirname, '..', '.github', 'scripts', 'dispatch.js'), 'utf8');
  assert(/issues\.create\(\{ owner, repo, title: MERGE_LIST_TITLE, body, labels: \['hold'\] \}\)/.test(src), 'the Merge list issue is labelled hold, so no lane takes it as a task');
  assert(d.facts(pr(1, { user: { login: 'mako-agents[bot]' }, comments: [{ user: { login: 'mako-agents[bot]' }, created_at: ago(30), body: '## Independent review (Opus)' }] }), NOW).reviewedHead, 'every agent login counts (agent-logins.js)');
  assert(rw.log.some((x) => x[0] === 'comment' && x[2].includes('NOT READY: workers idle')), 'and posts the dead-man alert when work waited 90 idle minutes');
  assert(fired.join() === 'PR #60' && r2.fireResult === 'fired PR #60', 'and fires the first item');
  const nofire = fake();
  const r3 = await d.run({ api: nofire.api, repo: REPO, now: NOW, fire: null });
  assert(/skipped: no FIRE_TOKEN secret yet \(would have fired PR #60\)/.test(r3.fireResult), 'without the token it logs that it skipped');
  const pinFails = fake({ pin: async () => { throw new Error('no GraphQL'); } });
  const warns = [];
  await d.run({ api: pinFails.api, repo: REPO, now: NOW, warn: (l) => warns.push(l) });
  assert(warns.some((l) => /could not pin the Merge list issue \(#1\)/.test(l)), 'a failed pin is a warning, not dropped');

  // Steady state: the issue exists, its fire log and the alert throttle are read back from it.
  const existing = (fires, comments = []) => fake({
    findIssues: async () => [{ number: 7, user: { login: 'github-actions[bot]' }, body: d.renderMergeList({ ready: [], work: { a: [], b: [], c: [] }, now: NOW, fires }) }],
    comments: async (n) => (n === 7 ? comments : []),
  });
  const full = existing(Array.from({ length: d.FIRE_BUDGET_PER_HOUR }, (_, k) => ago(12 + k)));
  const calledFull = [];
  const r4 = await d.run({ api: full.api, repo: REPO, now: NOW, fire: async (i) => calledFull.push(i) });
  assert(calledFull.length === 0 && /budget/.test(r4.fireResult) && full.log.some((x) => x[0] === 'update' && x[1] === 7) && !full.log.some((x) => x[0] === 'create'),
    'the fire budget is read back from the existing issue, which is updated, not recreated');
  const throttled = existing([], [{ user: { login: 'github-actions[bot]' }, created_at: ago(20), body: `${d.ALERT_MARKER}\nold alert` }]);
  await d.run({ api: throttled.api, repo: REPO, now: NOW, fire: async () => {} });
  assert(!throttled.log.some((x) => x[0] === 'comment'), 'an alert posted 20 minutes ago is not posted again');
  const two = fake({ findIssues: async () => [{ number: 3, body: '' }, { number: 8, body: '' }] });
  const w2 = [];
  await d.run({ api: two.api, repo: REPO, now: NOW, warn: (l) => w2.push(l) });
  assert(w2.some((l) => /2 open "Merge list" issues \(#3, #8\); using #3/.test(l)) && !two.log.some((x) => x[0] === 'create'), 'two Merge list issues: warns and uses the oldest, never adds a third');

  // A failed fire still updates the issue and the alert, counts toward the budget, then fails the run.
  const failing = fake();
  let thrown = null;
  try { await d.run({ api: failing.api, repo: REPO, now: NOW, fire: async () => { throw new Error('/fire returned 500; no retry'); } }); } catch (e) { thrown = e; }
  const writesOf = (l) => l.filter((x) => x[0] === 'create' || x[0] === 'update').map((x) => (x[0] === 'create' ? x[1] : x[2]));
  const body = writesOf(failing.log).pop() || '';
  assert(thrown && /FIRE FAILED for PR #60/.test(thrown.message) && thrown.summary && d.parseFires(body).length === 1 && body.includes('NOT READY: the last worker start failed') && failing.log.some((x) => x[0] === 'comment'),
    'a failed fire is recorded, shown in the issue, the alert still runs, and the run fails visibly');

  // Codex finding on b9a0da0: the reservation is written before /fire is called, and nothing fires if that write fails.
  const order = fake();
  await d.run({ api: order.api, repo: REPO, now: NOW, fire: async (i) => order.log.push(['fire', i]) });
  const fireAt = order.log.findIndex((x) => x[0] === 'fire');
  const firstWrite = order.log.findIndex((x) => x[0] === 'create');
  assert(fireAt > firstWrite && firstWrite >= 0 && d.parseFires(order.log[firstWrite][1]).length === 1, 'the fire log holds the attempt before the endpoint is called');
  const noReserve = existing([]);
  noReserve.api.updateIssue = async () => { throw new Error('issue update 502'); };
  const notCalled = [];
  await rejects(d.run({ api: noReserve.api, repo: REPO, now: NOW, fire: async (i) => notCalled.push(i) }), /issue update 502/, 'a failed reservation write fails the run');
  assert(notCalled.length === 0, 'and nothing is fired when the reservation could not be written');
  const noCreate = fake({ createIssue: async () => { throw new Error('issue create 502'); } });
  const notCalled2 = [];
  await rejects(d.run({ api: noCreate.api, repo: REPO, now: NOW, fire: async (i) => notCalled2.push(i) }), /issue create 502/, 'on first setup, a failed issue create fails the run');
  assert(notCalled2.length === 0, 'and nothing is fired before the Merge list issue exists');
  const afterFails = existing([]);
  let updates = 0;
  afterFails.api.updateIssue = async (n, b) => { updates++; if (updates === 2) throw new Error('second update 502'); afterFails.log.push(['update', n, b]); };
  await rejects(d.run({ api: afterFails.api, repo: REPO, now: NOW, fire: async () => {} }), /second update 502/, 'a failed write after the fire fails the run');
  assert(d.parseFires(writesOf(afterFails.log)[0]).length === 1, 'but the attempt was already saved, so the next run counts it');

  // Codex finding on 8bb6661: checks and the commit date are read for the head the full PR read names, not the list's.
  {
    const asked = [];
    const moved = fake({
      pull: async (n) => pr(n, { title: 'R2: x', draft: true, head: { sha: 'newsha', ref: 'b', repo: { full_name: REPO } } }),
      checks: async (sha) => { asked.push(['checks', sha]); return green; },
      allChecks: async (sha) => { asked.push(['allChecks', sha]); return green; },
      commit: async (sha) => { asked.push(['commit', sha]); return { commit: { committer: { date: ago(120) } } }; },
    });
    await d.run({ api: moved.api, repo: REPO, now: NOW, writes: false });
    // One check-run read serves both the latest runs and every run (Blue, 2026-12-23: the request count).
    assert(asked.length === 2 && asked.every((x) => x[1] === 'newsha') && !asked.some((x) => x[0] === 'checks'), `a push between the list and the PR read: every check run and the commit are read for the new head, in one check-run read (${JSON.stringify(asked)})`);
    const headless = fake({ pull: async (n) => ({ number: n, title: 'R2: x', draft: true, user: { login: d.AGENT } }) });
    await rejects(d.run({ api: headless.api, repo: REPO, now: NOW, writes: false }), /reading #60: no head commit in the PR/, 'a PR read with no head commit fails the run, never reads the old head');
  }

  // Codex finding on 564bf25: the pusher is read for the head the full PR read names, only out of
  // draft, and a failed read keeps the PR off the merge list instead of failing or passing it.
  {
    const R = '- **Ready to merge:** READY TO MERGE';
    const readyPr = (n, over = {}) => pr(n, { title: 'Fix #1: x', body: R, head: { sha: 'h1', ref: 'claude/x', repo: { full_name: REPO } }, comments: [review(40)], reactions: [thumb(30)], headPusher: undefined, ...over });
    const asked = [];
    const api = (pusher) => fake({
      openPulls: async () => [readyPr(80)],
      pull: async (n) => readyPr(n),
      comments: async () => [review(40)], reactions: async () => [thumb(30)],
      headPusher: async (ref, sha) => { asked.push([ref, sha]); return pusher(); },
    }).api;
    const merges = async () => ({ 80: [] });
    const good = await d.run({ api: api(() => d.AGENT), repo: REPO, now: NOW, conflictsFor: merges, writes: false });
    assert(asked.length === 1 && asked[0].join() === 'claude/x,h1' && good.ready.map((p) => p.number).join() === '80', `the pusher is read for the PR's own branch and head (${JSON.stringify(asked)}), and an agent pusher passes`);
    const blue = await d.run({ api: api(() => 'ABlueAI'), repo: REPO, now: NOW, conflictsFor: merges, writes: false });
    assert(blue.ready.length === 0 && /pushed as ABlueAI/.test(blue.ready.leftOff[0].why.join()), 'a head pushed as ABlueAI keeps the PR off the merge list in a full run');
    const broken = await d.run({ api: api(() => { throw new Error('activity 500'); }), repo: REPO, now: NOW, conflictsFor: merges, writes: false });
    assert(broken.ready.length === 0 && /reading its latest pusher failed: activity 500/.test(broken.ready.leftOff[0].why.join()), 'a failed pusher read keeps the PR off the list and says why');
    asked.length = 0;
    await d.run({ api: fake({ headPusher: async (r, s) => { asked.push([r, s]); return d.AGENT; } }).api, repo: REPO, now: NOW, writes: false });
    assert(asked.length === 0, 'a draft PR never costs a pusher read');
  }

  // Read-only runs never fire; blockers are looked up.
  const roFire = [];
  await d.run({ api: fake().api, repo: REPO, now: NOW, writes: false, fire: async (i) => roFire.push(i) });
  assert(roFire.length === 0, 'a read-only run never fires, even with a fire function');
  const blocked = fake({
    openPulls: async () => [{ number: 61, title: 'Fix #1: x', draft: true, user: { login: d.AGENT }, head: { sha: 's', repo: { full_name: REPO } }, labels: [{ name: 'waits-for-merge' }] }],
    pull: async (n) => (n === 9 ? { number: 9, state: 'closed', merged_at: ago(5) } : pr(n, { draft: true, labels: [{ name: 'waits-for-merge' }], body: '- **Ready to merge:** no (waits for #9; conflicts in a.js)' })),
    comments: async () => [review(30)],
  });
  const rb = await d.run({ api: blocked.api, repo: REPO, now: NOW, writes: false });
  assert(rb.work.c.some((i) => i.n === 61 && i.steps.some((x) => /blocker #9 merged/.test(x))), 'a blocker read as merged makes its wait a builder step');

  // ---------- the workflow ----------
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'dispatch.yml'), 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts are CRLF
  const job = (name) => { const i = yml.indexOf(`\n  ${name}:\n`); if (i < 0) return ''; const rest = yml.slice(i + 1); const next = rest.slice(1).search(/\n  [a-z]+:\n/); return next < 0 ? rest : rest.slice(0, next + 1); };
  const scan = job('scan');
  const dispatch = job('dispatch');
  assert(!/pull_request_target/.test(yml.replace(/^#.*$/gm, '')), 'no pull_request_target trigger');
  for (const ev of ['workflow_run:', 'pull_request:', 'pull_request_review:', 'issues:', 'push:', "cron: '*/10 * * * *'"]) assert(yml.includes(ev), `triggers on ${ev}`);
  assert(/workflows: \[CI\]/.test(yml) && /^name: CI\r?$/m.test(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')), 'workflow_run names the CI workflow');
  assert(/^permissions:\n  contents: read\n/m.test(yml), 'the default token is read-only');
  // Final security check (D-156) on d48d352: outside events must not start runs that use up the shared token limit.
  {
    const { AGENT_LOGINS } = require('../.github/scripts/agent-logins.js');
    const senders = `fromJSON('${JSON.stringify([...AGENT_LOGINS, 'ABlueAI', d.CODEX_BOT])}')`;
    const scanIf = (/\n    if: (.*)\n/.exec(job('scan')) || [])[1] || '';
    const dispatchIf = (/\n    if: >-\n((?:      .*\n)+)/.exec(job('dispatch')) || [])[1] || '';
    assert(scanIf.includes(`contains(${senders}, github.event.sender.login)`), 'the PR-event scan runs only for an agent login, ABlueAI or Codex\'s bot as sender (the list matches agent-logins.js)');
    assert(dispatchIf.includes(`(github.event_name != 'issues' || contains(${senders}, github.event.sender.login))`), 'an issue event starts the dispatch job only for those senders');
    assert(dispatchIf.includes("(github.event_name != 'workflow_run' || github.event.workflow_run.head_repository.full_name == github.repository)"), 'CI on a fork PR does not start the dispatch job');
    assert(/delete gitEnv\.FIRE_TOKEN/.test(job('dispatch')) && /env: gitEnv/.test(job('dispatch')), 'git child processes get no FIRE_TOKEN');
  }
  assert(!/^concurrency:/m.test(yml) && /concurrency:\n      group: dispatcher-dispatch/.test(dispatch), 'only the writing job has a concurrency group');
  assert(/name: dispatcher-scan/.test(scan) && /name: dispatcher-dispatch/.test(dispatch), 'the jobs carry the dispatcher- names facts() leaves out of CI');
  const prTypes = (/\n  pull_request:\n(?:\s*#.*\n)*\s*types: \[([^\]]*)\]/.exec(yml) || [])[1] || '';
  assert(prTypes && !/synchronize|labeled/.test(prTypes), `no synchronize or label PR events, for the API budget (${prTypes})`);
  assert(/if: \(github\.event_name == 'pull_request' \|\| github\.event_name == 'pull_request_review'\) && /.test(scan) && !/issues: write/.test(scan) && !/secrets\./.test(scan) && !/environment:/.test(scan) && /writes: false/.test(scan),
    'the PR-event job is read-only: no issues write, no secrets, no environment');
  assert(/if: >-\n      github\.event_name != 'pull_request' && github\.event_name != 'pull_request_review'\n/.test(dispatch) && /environment: worker-fire/.test(dispatch) && /issues: write/.test(dispatch),
    'only the main-event job writes, and it takes the fire token from the worker-fire environment');
  assert((yml.match(/secrets\./g) || []).length === 1 && dispatch.includes('secrets.FIRE_TOKEN'), 'FIRE_TOKEN is the only secret, used only in the main-event job');
  assert((yml.match(/^\s+persist-credentials: false$/gm) || []).length === 2 && (yml.match(/uses: actions\/checkout@/g) || []).length === 2, 'no checkout keeps credentials');

  const worker = fs.readFileSync(path.join(__dirname, '..', 'docs', 'WORKER.md'), 'utf8').replace(/\s+/g, ' ');
  assert(worker.includes('anyone else\'s PR with such a title, a fork\'s included, is never work and never a claim'), 'docs/WORKER.md step 0 takes only the agent\'s own R-item PRs');
  assert(worker.includes('Each checks GitHub for work first and exits before reading anything if there\'s none.') && worker.includes('print "WORKER <X>: idle exit" and end. Read nothing else.') && worker.includes('`.github/scripts/dispatch.js` applies these same rules in CI'),
    'docs/WORKER.md holds step 0 and names the dispatcher as its CI copy');

  // Run 2 findings: claims older than the newest 100 PRs, bare URLs, WORKER.md in step with the script.
  {
    const repo = 'ABlueAI/AgentCommandCenter';
    const agentPr = (n, title, extra = {}) => ({ number: n, title, state: 'closed', merged_at: '2026-12-12T00:00:00Z', user: { login: 'ABlueAgent' }, head: { repo: { full_name: repo } }, ...extra });
    const newer = Array.from({ length: 100 }, (_, i) => agentPr(800 + i, `S9${i}: other`, { merged_at: null, state: 'open' }));
    const older = ['R1', 'R2', 'R3', 'R4', 'R5'].map((id, i) => agentPr(671 + i, `${id}: item`));
    const pages = [newer, older, Array.from({ length: 100 }, (_, i) => agentPr(100 + i, `S${i}: old`))];
    let calls = 0;
    const fake = { rest: { pulls: { list: 'list' } }, paginate: async (fn, params, map) => {
      const out = []; let stop = false;
      for (const page of pages) { calls++; out.push(...map({ data: page }, () => { stop = true; })); if (stop) break; }
      return out;
    } };
    const prs = await d.githubApi(fake, { owner: 'ABlueAI', repo: 'AgentCommandCenter' }).allPullTitles();
    const w = d.workList({ open: [], allPrs: prs, repo, now: Date.now() });
    assert(w.b.length === 0, 'an R-item PR older than the newest 100 still counts as its claim');
    assert(calls === 2, 'paging stops once every R-item has a claim');
    assert(!d.allClaimed(newer, repo), 'without the older page the R-items are unclaimed');
    assert(!d.plain('see https://evil.example/x').includes('://'), 'a bare URL in a title is broken so GitHub does not autolink it');
    assert(!/www\./i.test(d.plain('see www.evil.example and WWW.other.example')), 'a bare www. address in a title is broken so GitHub does not autolink it');
    const worker = fs.readFileSync(path.join(__dirname, '..', 'docs', 'WORKER.md'), 'utf8').replace(/\s+/g, ' ');
    assert(worker.includes('authored by an agent login (`ABlueAgent` or another login in `.github/scripts/agent-logins.js`)'), 'docs/WORKER.md step 0 takes every agent login, as the script does');
    assert(worker.includes('it carries `waits-for-merge` and either its blocker has merged or closed, or its TLDR names no blocker ("waits for #N")'), 'docs/WORKER.md step 0 d has the waits-for-merge-with-no-blocker step the script has');
    // Blue on #674, 2026-12-22: the pause has ended (D-150), the schedule (D-157), #676 and R7 parked (D-158), the final security check (D-156).
    assert(/The 1\.1 build pause has ended\*\* \(D-150/.test(worker) && !/build is paused this weekend/.test(worker), 'docs/WORKER.md says the pause has ended (D-150) and no longer says it is paused');
    assert(/\*\*The schedule\*\* \(D-157/.test(worker) && worker.includes('every 4 hours'), 'docs/WORKER.md gives the workers\' schedule (D-157)');
    assert(/#676 \(R6, the rule guards\) is parked, and R7 waits with it\*\* \(D-158/.test(worker) && worker.includes('never R6 or R7 (D-158)'), 'docs/WORKER.md parks #676 and R7 (D-158)');
    assert(d.PARKED_ITEMS.join() === 'R6,R7', 'the dispatcher parks the same items docs/WORKER.md parks (D-158): change both together (review of the 1de379a fixes)');
    assert(/Sensitive PRs get the final security check\*\* \(D-156/.test(worker), 'docs/WORKER.md names the final security check (D-156)');
    // Blue, 2026-12-22, on #674: every worker starts new rows after open PRs, and an IN PROGRESS row with no open PR is ready for its unmet parts.
    assert(/every worker, A, B, C and any added later,\s+starts new work once open PRs need none from it/.test(worker) && !/only worker A starts/.test(worker), 'docs/WORKER.md: every worker starts new rows and issues, after open PRs');
    assert(worker.includes('a review with no inline findings by a later push, an agent comment linking it, or a Codex 👍 after it and after the head; a review in which Codex reports no major issues asks nothing'), 'docs/WORKER.md step 0 d answers a body-only Codex review as the script does (review of c957635)');
    assert(/An `IN PROGRESS` row with no open PR/.test(worker) && /marks the row `DONE` in a PR that names\s+the evidence/.test(worker), 'docs/WORKER.md: an IN PROGRESS row whose PR merged or closed is ready for its unmet Done-when parts');
    assert(/list open PRs again; if one whose title starts with that row's ID/.test(worker), 'docs/WORKER.md: the claim rule re-lists PRs before claiming a row');
  }

  // ---------- the Merge list reads real review comments (Blue, 2026-12-23, on #674: "The Merge list
  // would have left off #699 and #748 on 2026-12-22, and both were ready. Read their real review
  // comments correctly and add them as tests.") ----------
  {
    const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'test-fixtures', `dispatch-pr${n}.json`), 'utf8'));
    for (const n of [699, 748]) {
      const real = load(n);
      const at = Date.parse(real.merged_at) - 60000; // a minute before Blue merged it
      const f = d.facts(real, at);
      assert(f.ciGreen && f.codexThumb && f.saysReady && f.reviewedHead && f.reviewDone && !f.codexUnanswered, `#${n}'s real comments: CI green, Codex's 👍, READY TO MERGE, and its newest Opus review leaves nothing open (${JSON.stringify(f)})`);
      const ml = d.mergeList({ open: [real], now: at, conflicts: { [n]: [] }, repo: REPO });
      assert(ml.map((x) => x.number).join() === String(n) && ml.leftOff.length === 0, `#${n} is on the Merge list a minute before its merge (left off: ${JSON.stringify(ml.leftOff)})`);
    }
    const newest = (n) => { const c = load(n).comments.filter((x) => /^## Independent review \(Opus\)/m.test(x.body)); return c[c.length - 1].body; };
    const r699 = newest(699);
    const r748 = newest(748);
    assert(!/Verdict:/.test(r699) && /### Builder's response/.test(r699), '#699\'s newest review has no Verdict line: its counts are in headings and a builder\'s response answers them');
    assert(d.reviewLeavesNothingOpen(r699), '#699: medium findings answered in the "Builder\'s response" leave nothing open');
    assert(!d.reviewLeavesNothingOpen(r699.replace(/### Builder's response[\s\S]*/, '')), '#699 without its builder\'s response: the mediums stay open');
    assert(!d.reviewLeavesNothingOpen(r699.replace('fixed in b72eb4a (S96\'s row and its tests)', 'still open, fixing in the next push')), '#699 with one MEDIUM answered "still open": not clean');
    assert(d.reviewLeavesNothingOpen(r748), '#748: "No high or medium is open on head" (no word "finding") is read as clean');
    // PR #674 run 4: #748's paired form (a delta run, then a final security check) with its delta
    // run's "Previous findings" line counting one still open, and no "none open" line.
    const prevAt = r748.search(/Previous findings: 4 of 4 fixed/);
    assert(prevAt >= 0, '#748\'s newest review has a "Previous findings: 4 of 4 fixed" line');
    const paired = r748.replace(/Previous findings: 4 of 4 fixed[^\n]*/, 'Previous findings: 3 fixed, 1 medium still open').replace(/No high or medium is open[^\n]*/, '');
    assert(!d.reviewLeavesNothingOpen(paired), '#748 with its delta run counting a MEDIUM still open: not clean, though the security check\'s section below is');
    assert(d.reviewLeavesNothingOpen(r748.replace(/No high or medium is open[^\n]*/, '')), '#748 without that line: its heading counts ("no findings", "0 critical, 0 high, 0 medium") are clean');
    assert(!d.reviewLeavesNothingOpen(r748.replace('1 finding (0 critical, 0 high, 0 medium, 1 low)', '1 finding (0 critical, 1 high, 0 medium, 0 low)').replace(/No high or medium is open[^\n]*/, '')), '#748 with a heading counting a HIGH and no line saying none is open: not clean');
    assert(!d.reviewLeavesNothingOpen('## Independent review (Opus)\n\n### pr-reviewer: 2 findings (0 critical, 0 high, 2 medium)\n\n### Builder\'s response\n- MEDIUM 1: will fix in the next batch.'), 'a builder\'s response that leaves a MEDIUM to fix later does not close it');
    // Codex finding on e16c5ddd: a promise of a later fix is not a fix, even when it holds "fixed".
    const med = 'Verdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)\n\n### Builder\'s response\n';
    for (const promise of ['MEDIUM: will be fixed in a follow-up push.', 'MEDIUM: to be fixed later.', 'MEDIUM: going to be answered in the PR.', 'MEDIUM: planned to be fixed.', 'MEDIUM: fixed in the next push.', 'MEDIUM: deferred, will be addressed.', 'MEDIUM: fix pending.', 'MEDIUM: will be answered after CI.', 'MEDIUM: fixed later.', 'MEDIUM: will get fixed.', 'MEDIUM: answered; will be done in a follow-up.']) {
      assert(!d.reviewLeavesNothingOpen(med + promise), `a future-tense promise does not close a MEDIUM: "${promise}"`);
    }
    for (const done of ['MEDIUM: fixed in abc1234.', 'MEDIUM: answered (not a bug: the path is checked first).', 'MEDIUM: fixed; a test now covers it.', 'MEDIUM: fixed in abc1234 (CI pending).', 'MEDIUM: out of scope, filed as #900 for a follow-up PR.', 'MEDIUM: fixed: the reader strips \\r to handle CRLF.']) {
      assert(d.reviewLeavesNothingOpen(med + done), `a completed fix closes a MEDIUM: "${done}"`);
    }
    assert(d.reviewLeavesNothingOpen('Verdict: 2 findings (0 critical, 0 high, 1 medium, 1 low)\n\n### Builder\'s response\n- MEDIUM: fixed.\n- LOW: deferred to a follow-up PR.'), 'a LOW left for a later PR does not keep the review open');
    // Run on 71ef701 (pr-reviewer LOW, security-reviewer LOW): a response must name each counted severity.
    const hi = 'Verdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n\n### Builder\'s response\n';
    assert(!d.reviewLeavesNothingOpen(hi), 'an empty builder\'s response after "1 high" leaves it open');
    assert(!d.reviewLeavesNothingOpen(`${hi}- The low is a follow-up.`), 'a response that never names the counted HIGH leaves it open');
    assert(!d.reviewLeavesNothingOpen(`${hi}- HIGH: deferred.`), 'a HIGH named without "fixed" or "answered" stays open');
    assert(d.reviewLeavesNothingOpen(`${hi}- HIGH (the guard): fixed in abc1234.`), 'a HIGH named as fixed is answered');
    assert(!d.reviewLeavesNothingOpen('Verdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n> No high or medium finding is open.'), 'a quoted "none open" line from an earlier run does not clear this run\'s counts');
    // Codex finding on 129baac: findings are counted, not severities.
    const two = 'Verdict: 2 findings (0 critical, 0 high, 2 medium, 0 low)\n\n### Builder\'s response\n';
    assert(!d.reviewLeavesNothingOpen(`${two}- MEDIUM 1: fixed in abc1234.`), '"2 medium" with one MEDIUM answered leaves the other open');
    assert(!d.reviewLeavesNothingOpen(`${two}- MEDIUM 1: fixed in abc1234.\n- MEDIUM 2: deferred to a follow-up.`), 'a MEDIUM named without a closing word leaves it open, even beside a fixed one');
    assert(d.reviewLeavesNothingOpen(`${two}- MEDIUM 1: fixed in abc1234.\n- MEDIUM 2: answered (not a bug).`), 'two MEDIUM lines that close each one answer "2 medium"');
    assert(d.reviewLeavesNothingOpen(`${two}- MEDIUM ×2 (the two readers): fixed in abc1234.`) && d.reviewLeavesNothingOpen(`${two}- Both mediums: fixed in abc1234.`), 'one line saying how many it closes ("×2", "both") answers them');
    assert(d.reviewLeavesNothingOpen('### a: 1 finding (0 critical, 0 high, 1 medium)\n### b: 1 finding (0 critical, 0 high, 1 medium)\n### Builder\'s response\n- MEDIUM (the same one, from both): fixed.'), 'two reviewers counting one MEDIUM each need it closed once (the largest count, not the sum)');
    // Each review run on its own (Mako main, 2026-12-23): #793 and #798 were ready, and their newest
    // review comment holds run 1, the builder's response, then a clean run 2 below it.
    const runs = JSON.parse(fs.readFileSync(path.join(__dirname, 'test-fixtures', 'dispatch-review-runs.json'), 'utf8')).reviews;
    const r793 = runs.find((r) => r.pr === 793).body;
    const r798 = runs.find((r) => r.pr === 798).body;
    assert(d.reviewLeavesNothingOpen(r793), '#793: a clean run 2 below the builder\'s response leaves nothing open');
    assert(d.reviewLeavesNothingOpen(r798), '#798: a clean run 2 below the builder\'s response leaves nothing open');
    assert(!d.reviewLeavesNothingOpen(r798.replace('Verdict: 1 finding (0 critical, 0 high, 0 medium, 1 low). Previous findings', 'Verdict: 1 finding (0 critical, 0 high, 1 medium, 0 low). Previous findings')), '#798 with run 2 counting a MEDIUM: open');
    assert(!d.reviewLeavesNothingOpen(r793.replace('1 finding (0 medium, 1 low); previous', '1 finding (1 medium, 0 low); previous')), '#793 with run 2 counting a MEDIUM: open');
    const runOne = '### pr-reviewer, run 1\nVerdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n### Builder\'s response\n- HIGH: fixed in abc1234.\n';
    assert(!d.reviewLeavesNothingOpen(`### pr-reviewer, run 1\nVerdict: 1 finding (0 critical, 1 high, 0 medium, 0 low)\n### Builder\'s response\n- deferred.\n### security-reviewer, run 1\nVerdict: no findings`), 'a heading after the response that names the same run number is not a later run: the response still has to close the HIGH');
    assert(!d.reviewLeavesNothingOpen(`${runOne}### pr-reviewer, run 2\nVerdict: 1 finding (0 critical, 0 high, 1 medium, 0 low)`), 'a later run that counts a MEDIUM is open, whatever the earlier response says');
    assert(!d.reviewLeavesNothingOpen(`${runOne}### pr-reviewer, run 2\nVerdict: no findings\nPrevious findings: 0 fixed, 1 still open`), 'a later clean run whose "Previous findings" line counts one still open is open (review run on 0fbed146)');
    assert(d.reviewLeavesNothingOpen(`${runOne}### pr-reviewer, run 2\nVerdict: no findings\nPrevious findings: 1 fixed, 0 still open`), 'a later clean run with none still open is clean');
    // The old reader, for the record: both were left off.
    const old = (body) => { const v = [...body.matchAll(/Verdict:\s*([^\n]*)/gi)].map((m) => m[1]); return /^\s*no (critical, )?high or medium findings? (is |are )?(still )?open\b/im.test(body) || (v.length > 0 && v.every((x) => /^\s*no findings\b/i.test(x))); };
    assert(!old(r699) && !old(r748), 'the reader before this fix read both reviews as open (the miss Blue found)');
  }

  // ---------- GitHub requests (Blue, 2026-12-23, on #674: "Keep the dispatcher well under the
  // repository's shared hourly GitHub request limit at today's pace. One full run makes about 150
  // requests with 16 agent PRs open. Show the count in the job summary, with a test.") ----------
  {
    const agentPrs = Array.from({ length: 16 }, (_, k) => pr(800 + k));
    const est = d.estimateRequests(agentPrs, REPO, true);
    assert(est === d.REQUESTS_FIXED + 16 * d.REQUESTS_PER_PR && est < 150, `a full run with 16 agent PRs is estimated at ${est} requests (one check-run read per PR, the pusher only for READY TO MERGE PRs)`);
    assert(d.estimateRequests([...agentPrs, pr(900, { labels: [{ name: 'needs-blue' }] }), pr(901, { user: { login: 'someone' } })], REPO, true) === est, 'needs-blue and non-agent PRs are never read, so they cost nothing');
    const rate = (used, minutesLeft, limit = 1000) => ({ limit, used, remaining: limit - used, reset: (NOW + minutesLeft * 60000) / 1000 });
    const opening = d.paceCheck({ rate: rate(0, 60), estimate: est, now: NOW });
    assert(opening.ok && opening.line === Math.floor(1000 * d.REQUEST_SHARE / 3), `a scan fits when the hour's window opens (line ${opening.line}, a third of the dispatcher's half)`);
    const late = d.paceCheck({ rate: rate(400, 2), estimate: est, now: NOW });
    assert(!late.ok && /used 400 of its 1000/.test(late.why), 'no scan that would take the repository past half its limit');
    assert(!d.paceCheck({ rate: null, estimate: 1, now: NOW }).ok && !d.paceCheck({ rate: { limit: 1000 }, estimate: 1, now: NOW }).ok, 'an unreadable limit means no scan');
    // Today's pace, simulated for one hour: the 10-minute schedule plus a CI completion every 3
    // minutes (about 20 pushes an hour), 16 agent PRs, and other workflows using 150 requests.
    let used = 0; let mine = 0; let scans = 0; let peak = 0;
    for (let m = 0; m < 60; m++) {
      if (m % 4 === 0) used += 10; // merge-audit, plan-sync and the rest, spread over the hour
      const runs = (m % 10 === 0 ? 1 : 0) + (m % 3 === 0 ? 1 : 0);
      for (let k = 0; k < runs; k++) {
        const pace = d.paceCheck({ rate: { limit: 1000, used, reset: (NOW + (60 - m) * 60000) / 1000 }, estimate: est, now: NOW });
        if (pace.ok) { used += est; mine += est; scans++; peak = Math.max(peak, used); }
      }
    }
    assert(peak <= 1000 * d.REQUEST_SHARE && mine <= 1000 * d.REQUEST_SHARE && scans >= 3, `at today's pace no dispatcher scan takes the repository past half its limit (at most ${peak} of 1000 after a scan; ${mine} requests in ${scans} scans; ${used} used in the hour with the other workflows)`);
    // The count is the request hook's, pages included, and it is in the job summary.
    const wraps = [];
    const send = (ok) => { const req = async () => { if (!ok) throw new Error('HTTP 502'); return {}; }; return wraps.reduce((r, w) => (o) => w(r, o), req)({}); };
    const fakeGithub = { hook: { wrap: (name, fn) => { if (name === 'request') wraps.push(fn); } }, rest: { pulls: { list: 'list' } },
      paginate: async () => { await send(true); await send(true); return []; } };
    const counted = d.githubApi(fakeGithub, { owner: 'ABlueAI', repo: 'AgentCommandCenter' });
    await counted.openPulls();
    assert(counted.requests() === 2, 'githubApi counts every request at the request hook, each page included');
    await rejects(send(false), /HTTP 502/, 'a failed request still fails');
    assert(counted.requests() === 3, 'a failed request (it still uses the limit) is counted too (run on 71ef701)');
    assert(d.githubApi({ rest: {} }, { owner: 'o', repo: 'r' }).requests() === null, 'a client with no hook says the count is missing, never 0');
    const seen = fake({ requests: () => 42 });
    const r = await d.run({ api: seen.api, repo: REPO, now: NOW, writes: false });
    assert(/GitHub requests: 42 this run \(estimate \d+\); the repository's shared hourly limit: 0 of 1000 used before this run/.test(r.summary), `the job summary shows the run's request count and the shared limit (${r.summary.split('\n').pop() || r.summary.split('\n').slice(-2)[0]})`);
    const pulled = [];
    const busy = fake({ rateLimit: async () => rate(495, 30), pull: async (n) => { pulled.push(n); return pr(n); } });
    const skip = await d.run({ api: busy.api, repo: REPO, now: NOW });
    assert(skip.skipped && pulled.length === 0 && busy.log.length === 0 && /Scan skipped to stay under/.test(skip.summary) && /GitHub requests:/.test(skip.summary), 'over the line, the run reads no PR, writes nothing, and says why in the summary');
    await rejects(d.run({ api: { ...fake().api, rateLimit: undefined }, repo: REPO, now: NOW }), /no rate limit read/, 'a GitHub layer with no rate-limit read is refused, never run unpaced');
    await rejects(d.run({ api: fake({ rateLimit: async () => { throw new Error('rate_limit 500'); } }).api, repo: REPO, now: NOW }), /rate_limit 500/, 'a failed rate-limit read fails the run');
    const onePulled = [];
    const one = fake({ openPulls: async () => [pr(60, { title: 'R2: x', draft: true }), pr(61, { draft: true })], pull: async (n) => { onePulled.push(n); return pr(n, { title: n === 60 ? 'R2: x' : 'Fix #1: x', draft: true }); } });
    const scanOne = await d.run({ api: one.api, repo: REPO, now: NOW, writes: false, only: 61 });
    assert(onePulled.join() === '61' && scanOne.ready.length === 0, 'the read-only scan on a PR event reads only that PR and lists nothing as merge-ready');
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'dispatch.yml'), 'utf8');
    assert(/const only = context\.payload\.pull_request && context\.payload\.pull_request\.number;/.test(wf) && /writes: false, only: only \|\| null,/.test(wf), 'the scan job passes the event\'s PR number, so an event costs one PR\'s reads');
  }

  // ---------- CI green from every run on the head (latestRuns; run on 71ef701) ----------
  {
    const run = (name, conclusion, min, id) => ({ id, name, app: { slug: 'github-actions' }, status: 'completed', conclusion, started_at: ago(min) });
    const g = (all) => d.facts(pr(5, { checks: undefined, allChecks: all }), NOW).ciGreen;
    assert(!g([run('App tests', 'success', 30, 1), run('App tests', 'failure', 10, 2)]), 'a failed re-run after a success is not green');
    assert(g([run('App tests', 'failure', 30, 1), run('App tests', 'success', 10, 2)]), 'a successful re-run after a failure is green');
    assert(!g([run('App tests', 'success', 10, 1), run('E2E', 'failure', 10, 2)]), 'two checks, one failing, is not green');
    assert(!g([run('App tests', 'success', 10, 1), run('App tests', 'failure', 10, 2)]), 'same start time: the later run (higher id) decides');
    assert(d.latestRuns([run('A', 'success', 10, 1), { ...run('A', 'failure', 5, 2), app: { slug: 'other-app' } }]).length === 2, 'the same name from two apps is two checks');
    // Codex finding on 129baac: a queued re-run has no started_at yet, and must still replace the run before it.
    const queued = { id: 3, name: 'App tests', app: { slug: 'github-actions' }, status: 'queued', conclusion: null, started_at: null };
    assert(!g([run('App tests', 'success', 30, 1), queued]), 'a queued re-run with no start time after a success is not green');
    assert(d.latestRuns([run('App tests', 'success', 30, 1), queued])[0].status === 'queued', 'latestRuns keeps the queued re-run (higher id)');
    assert(d.latestRuns([{ name: 'A', started_at: ago(30), conclusion: 'failure' }, { name: 'A', started_at: ago(10), conclusion: 'success' }])[0].conclusion === 'success', 'runs without ids are still ordered by start time');
    const read = [];
    const viaRun = fake({ allChecks: async (sha) => { read.push(sha); return [run('App tests', 'success', 30, 1), run('App tests', 'failure', 10, 2)]; } });
    const r = await d.run({ api: viaRun.api, repo: REPO, now: NOW, writes: false });
    assert(read.length === 1 && r.work.a.some((i) => i.steps.includes('a check failed')), 'run(): the head\'s checks come from its every-run read, so a failed re-run is a failed check');
  }

  // ---------- rows owned by workers D, E and F (Blue, 2026-12-23, on #674) ----------
  {
    const st = { checks: green, draft: true };
    const w = d.workList({ open: [pr(725, { ...st, title: 'S18: Brain tab' }), pr(735, { ...st, title: 'Worker D: plan rows' }), pr(490, { ...st, title: 'S77: Dispatch server' }), pr(748, { ...st, title: 'S99: App choice' })], allPrs: [], repo: REPO, now: NOW });
    const ids = [...w.a, ...w.c].map((i) => i.n);
    assert(ids.join() === '748', `PRs of rows D, E and F own, and their own plan-row PRs, are left to them (${JSON.stringify(ids)}; skipped ${JSON.stringify(w.skipped)})`);
    assert(w.skipped.some((x) => x.n === 725 && /worker E's row/.test(x.why)) && w.skipped.some((x) => x.n === 735 && /worker D's row/.test(x.why)), 'the summary says whose row each is');
    const ownedOnly = d.workList({ open: [pr(725, { ...st, title: 'S18: Brain tab' })], allPrs: [{ title: 'R1: x', state: 'open', user: { login: d.AGENT }, head: { repo: { full_name: REPO } } }, ...['R2', 'R3', 'R4', 'R5'].map((id) => ({ title: `${id}: x`, merged_at: ago(999), user: { login: d.AGENT }, head: { repo: { full_name: REPO } } }))], repo: REPO, now: NOW });
    assert(!d.shouldFire({ work: ownedOnly, lastWorkerActivity: ago(200), fires: [], now: NOW }).fire, 'nothing is fired for an owned row alone');
    assert(/NOT READY: workers idle.*PR #725/.test(d.deadMan({ work: ownedOnly, lastWorkerActivity: ago(200), lastAlertAt: null, now: NOW }) || ''), 'an owned row waiting with every worker idle still raises the dead-man alert (run on 71ef701)');
    const worker = fs.readFileSync(path.join(__dirname, '..', 'docs', 'WORKER.md'), 'utf8').replace(/\s+/g, ' ');
    for (const [who, rows] of Object.entries(d.OWNED_ROWS)) {
      assert(worker.includes(`**Worker ${who} owns** ${rows.map((x) => `${x}`).join(', ')}`), `docs/WORKER.md lists worker ${who}'s rows as the script does`);
    }
    assert(worker.includes('A, B, C and any new worker never take those rows'), 'docs/WORKER.md: A, B, C and any new worker never take the owned rows');
    assert(worker.replace(/\s+/g, ' ').includes('or a "Builder\'s response" heading follows the last count and closes each counted critical, high or medium finding with "fixed" or "answered" (one line per finding, as many as the largest count') && !worker.includes('"Verdict:" line counting one, with no line'), 'docs/WORKER.md step 0 d reads reviews as the script does (run on 71ef701)');
    assert(worker.includes('At most 3 pushes in one run') && !worker.includes('At most 4 pushes in one run') && !worker.includes('At most 8 pushes') && worker.includes('none once the agent account has 20 pushes in the last hour'), 'docs/WORKER.md: at most 3 pushes a run, and none once the account has 20 pushes in the last hour');
    assert(worker.includes("A PR or row named in a worker's own stored queue is that worker's, whatever its title"), 'docs/WORKER.md: a PR in a worker\'s stored queue is that worker\'s (Mako main, 2026-12-23, #757)');
    assert(/an agent account pushed to or commented on in the last 20\s+minutes/.test(worker) && /A comment by `ABlueAI` is Blue's go-ahead, not a\s+reason to skip/.test(worker), 'docs/WORKER.md step 0 e: only agent activity skips a PR; Blue\'s comment is a go-ahead');
    assert(/in any comment form, no "Previous findings" line/.test(worker.replace(/\s+/g, ' ')) && /open LOW follow-ups don't count/.test(worker.replace(/\s+/g, ' '))
      && /a count above 0 with no severity given counts as open/.test(worker.replace(/\s+/g, ' ')),
      'docs/WORKER.md step 0 d reads "Previous findings" lines as the dispatcher does (PR #674 run 4)');
    assert(/a line saying none is open \("No high or medium finding is open", "No high or medium is open on head …"\) below the comment's last run heading and its last count/.test(worker.replace(/\s+/g, ' ')),
      'docs/WORKER.md step 0 d reads a "none open" line only below the last run heading and count (review run 6)');
    assert(/depth check as the TLDR's last part \(D-171/.test(worker) && !worker.includes('depth check at the top'), 'docs/WORKER.md: the depth check is the TLDR\'s last part (D-171)');
    assert(/stored prompt is this[\s\S]{0,200}"YOUR QUEUE" list exactly as it stands/.test(worker), 'docs/WORKER.md: the short stored prompt keeps each worker\'s YOUR QUEUE');
    const checklist = fs.readFileSync(path.join(__dirname, '..', 'BLUE-CHECKLIST.md'), 'utf8');
    const s116 = checklist.slice(checklist.indexOf('- [ ] **116.'), checklist.indexOf('\n## ', checklist.indexOf('- [ ] **116.')));
    assert(/^- \[ \] \*\*116\. ON HOLD until Mako main says so\./.test(s116), 'BLUE-CHECKLIST.md step 116 says ON HOLD on its first line');
    assert(/keep each worker's own "YOUR QUEUE"\s+list below it exactly as it is/.test(s116), 'step 116 part 4 keeps each worker\'s YOUR QUEUE');
  }

  process.stdout.write(`\ndispatch: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
