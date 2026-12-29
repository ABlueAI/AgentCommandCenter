'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): may the app mark a lane's PR ready? Nothing calls this
// yet: the app's GitHub reader and the call itself come later. This file decides only. It reads no
// network and writes nothing on GitHub.
//
//   mergeOrder(input)     AGENTS.md "Merge order": git's test-merges of one PR with main and each other
//                         ready PR, or, when they can't run, the files both PRs change
//   decideReady(facts)    every condition of AGENTS.md "How work flows" step 5 as one named check;
//                         { number, head_sha, ready, already, checks: [{ id, name, ok, why }], text }. `already` means it is
//                         no draft any more; `text` then still names what no longer holds
//
// A check that fails, or whose facts are missing or can't be read, means the PR stays a draft, and
// `text` says which check and why. Codex's pass and the final security check are not among them: marking
// ready is what starts Codex's review, and both gate READY TO MERGE (V14 item 4), not this step.
//
// The review loop is read from one fixed line (REVIEW_LINE), which the worker that ran the last review
// puts in its "Independent review (Opus)" comment, on a line of its own:
//
//   Review verdict: loop done on <40-digit head SHA>; open high or medium findings: 0
//
// It counts only from the newest such comment, by an agent login, edited by no one else. A finding the
// builder answered in the PR isn't open; that judgment is the worker's, given in the line.
//
// Text written by people (comments, bodies, labels) is matched here and never repeated in a reason.

const { isAgentLogin, sameLogin } = require('../../.github/scripts/agent-logins');
const { sliceWhole } = require('../slice-whole');

const BLUE = 'ABlueAI';
const BASE = 'main';
const SHA = /^[0-9a-f]{40}$/;
const GREEN = new Set(['success', 'neutral', 'skipped']);
const HOLD_LABELS = Object.freeze(['needs-blue', 'hold', 'waits-for-merge', 'builds-ahead']);
// The loop's comments and D-182's second review: the newest one speaks, so a later review with something
// open is never hidden by an older "loop done". A newer final security check can only hold the PR.
const REVIEW_HEADING = /^[#*_>\s]*(?:Run \d+:\s*)?Independent review \(Opus\)/i;
const SECURITY_HEADING = /^[#*_>\s]*Final security check/i;
const REVIEW_LINE = /^Review verdict: loop done on ([0-9a-f]{40}); open high or medium findings: (\d{1,3})\s*$/gm;
const CODEX = 'chatgpt-codex-connector[bot]';
// What Codex posts that is no finding: its one summary comment, and its usage-limit notice.
const CODEX_NOTICE = /^(?:<!-- codex-pull-request-review-summary -->|You have reached your Codex usage limits\b)/;
const ASK = /^[#*_>\s]*@ABlueAI needs Blue:/i;
// Blue's comments are never interpreted: once he has said anything on the PR, a person reads it, unless
// his newest comment is nothing but one of these.
const RELEASE = /^(?:(?:ok|okay|yes)[,.!]?\s+)?(?:go ahead|mark it ready|release it)[.!]?$/i;

class Unread extends Error {}
const need = (ok, what) => { if (!ok) throw new Unread(`${what} could not be read`); };
const isStr = (v) => typeof v === 'string' && v !== '';
const isNum = (v) => Number.isInteger(v) && v > 0;
const list = (v, what) => { need(Array.isArray(v), what); return v; };
const time = (v, what) => { const t = Date.parse(v); need(isStr(v) && Number.isFinite(t), what); return t; };
// `editors`: the logins that edited a comment, or null when its edit history could not be read.
const untouched = (c) => Array.isArray(c.editors) && c.editors.every((e) => isStr(e) && sameLogin(e, c.author));
const yes = () => ({ ok: true, why: null });
const no = (why) => ({ ok: false, why });

/**
 * mergeOrder(input) -> { state, by, head, main, waits_for: [{ number, files }], skipped: [number], why }
 *   state  'clean'       it merges with main and with every other ready PR
 *          'needs_main'  it conflicts with main alone: main is merged into it first
 *          'waits'       it conflicts with the ready PRs in waits_for
 *          'unread'      neither way could be read; `why` says what
 *   by     'git' or 'files' (the fallback; `why` then says why git could not run)
 *
 * input:
 *   git(args)       runs git in a clone that holds main and every head; resolves { status, stdout, stderr }
 *   main, head      commit SHAs
 *   number          this PR
 *   ready           every other open, non-draft PR: [{ number, head_sha, author, labels, from_this_repo }]
 *   files(number)   resolves the paths a PR changes, for the fallback
 *   mergeable       GitHub's own answer for this PR against main (true or false), for the fallback
 */
async function mergeOrder(input) {
  const i = input || {};
  const base = { by: null, head: i.head, main: i.main, waits_for: [], skipped: [], why: null };
  const unread = (why) => ({ ...base, state: 'unread', why: sliceWhole(String(why), 200) });
  if (!SHA.test(i.main) || !SHA.test(i.head)) return unread('main or the PR\'s head is not a commit SHA');
  if (!isNum(i.number)) return unread('the PR has no number');
  if (!Array.isArray(i.ready)) return unread('the other ready PRs could not be listed');
  const others = [];
  for (const p of i.ready) {
    if (!p || !isNum(p.number) || !SHA.test(p.head_sha) || !isStr(p.author) || !Array.isArray(p.labels) || typeof p.from_this_repo !== 'boolean') {
      return unread('another ready PR could not be read');
    }
    // Fork PRs and PRs that wait themselves don't count, and Dependabot never makes a PR wait.
    if (p.number === i.number || !p.from_this_repo || p.labels.includes('waits-for-merge') || sameLogin(p.author, 'dependabot[bot]')) continue;
    others.push(p);
  }
  others.sort((a, b) => a.number - b.number);
  try { return await byGit(i, others, base); } catch (e) {
    // Only git not running is the fallback's case; any other error is a fault here, never an answer.
    if (!(e instanceof GitFailed)) return unread(`the test-merge met a fault (${(e && e.name) || 'error'})`);
    const gitWhy = `git's test-merge could not run (${e.message})`;
    try { return await byFiles(i, others, base, gitWhy); } catch (e2) { return unread(`${gitWhy}, and ${(e2 && e2.message) || 'the fallback failed'}`); }
  }
}

class GitFailed extends Error {}
// The first line of git's own error, short: it names a missing commit or an unknown option.
const gitSaid = (r) => (r && isStr(r.stderr) ? `: ${sliceWhole(r.stderr.trim().split(/\r?\n/)[0], 80)}` : '');

async function byGit(i, others, base) {
  const git = async (args) => { try { return await i.git(args); } catch (e) { throw new GitFailed((e && (e.code || e.message)) || 'error'); } };
  // Exit 0: merges, and the one line is a tree. Exit 1: conflicts, and the lines after it are files.
  const tryMerge = async (a, b) => {
    const r = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', a, b]);
    const lines = r && typeof r.stdout === 'string' ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
    if (!r || (r.status !== 0 && r.status !== 1) || !SHA.test(lines[0] || '')) throw new GitFailed(`merge-tree answered ${r ? r.status : 'nothing'}${gitSaid(r)}`);
    return { clean: r.status === 0, tree: lines[0], files: [...new Set(lines.slice(1))] };
  };
  if (!(await tryMerge(i.main, i.head)).clean) return { ...base, state: 'needs_main', by: 'git', why: 'it conflicts with main' };
  const waits = [];
  const skipped = [];
  for (const p of others) {
    const m = await tryMerge(i.main, p.head_sha);
    if (!m.clean) { skipped.push(p.number); continue; } // that PR needs main merged into it first
    const c = await git(['-c', 'user.name=merge-check', '-c', 'user.email=merge-check@invalid', 'commit-tree', m.tree, '-p', i.main, '-p', p.head_sha, '-m', 'test']);
    const commit = c && c.status === 0 && typeof c.stdout === 'string' ? c.stdout.trim() : '';
    if (!SHA.test(commit)) throw new GitFailed(`commit-tree gave no commit${gitSaid(c)}`);
    const both = await tryMerge(commit, i.head);
    if (!both.clean) waits.push({ number: p.number, files: both.files });
  }
  return { ...base, state: waits.length ? 'waits' : 'clean', by: 'git', waits_for: waits, skipped };
}

async function byFiles(i, others, base, gitWhy) {
  if (typeof i.mergeable !== 'boolean') throw new Error('GitHub gave no answer on whether it merges with main');
  if (!i.mergeable) return { ...base, state: 'needs_main', by: 'files', why: `it conflicts with main (${gitWhy})` };
  const read = async (n) => {
    const f = await i.files(n);
    if (!Array.isArray(f) || !f.length || !f.every(isStr)) throw new Error(`the files of #${n} could not be read`);
    return f;
  };
  const mine = new Set(await read(i.number));
  const waits = [];
  for (const p of others) {
    const shared = (await read(p.number)).filter((f) => mine.has(f));
    if (shared.length) waits.push({ number: p.number, files: shared });
  }
  return { ...base, state: waits.length ? 'waits' : 'clean', by: 'files', waits_for: waits, why: gitWhy };
}

/**
 * facts, each as the app's reader found it; a part that could not be read is left out or null:
 *   login          the login the app's token has
 *   lane           { pr_number, branch }: what the app recorded when the lane opened its PR
 *   pr             { number, state, draft, base, branch, from_this_repo, author, head_sha, pushed_by, labels, body }
 *                  pushed_by: who pushed the latest commit
 *   ci             { sha, required: [name], runs: [{ name, status, conclusion }], statuses: [{ context, state }] }
 *   comments       everything said on the PR, its issue comments, reviews (an approval or a "changes
 *                  requested" with no text too) and inline comments: [{ author, at, edited_at, body, editors }].
 *                  at: when it was posted; edited_at: its last edit, null when it was never edited
 *   same_content   SHAs of earlier heads after which only `main` was merged in, with no change beyond a
 *                  conflict (a review of one still counts, AGENTS.md "The review loop"); [] when none
 *   open_findings  how many of Codex's inline findings on the PR are neither fixed nor answered. `comments`
 *                  must hold Codex's own too: one newer than the latest review holds the PR
 *   app_hold       true when Blue asked in Mako, not on GitHub, for this PR to wait; else false
 *   merge_order    mergeOrder's answer, and main_sha: main's head when it was read
 */
const CHECKS = [
  ['account', 'the app\'s GitHub account', (f) => {
    need(isStr(f.login), 'the account');
    if (sameLogin(f.login, BLUE)) return no('the app is signed in as Blue; no PR work is done under his login');
    return isAgentLogin(f.login) ? yes() : no('the app is not signed in as an agent account');
  }],
  ['lane_pr', 'the lane\'s own PR', (f) => {
    need(f.lane && isNum(f.lane.pr_number) && isStr(f.lane.branch), 'the lane\'s recorded PR');
    const p = f.pr;
    need(p && isNum(p.number) && isStr(p.branch) && isStr(p.base) && isStr(p.state) && typeof p.from_this_repo === 'boolean', 'the PR');
    if (p.number !== f.lane.pr_number || p.branch !== f.lane.branch) return no('it is not the PR recorded for this lane');
    if (!p.from_this_repo) return no('it comes from a fork');
    if (p.base !== BASE) return no(`it does not target ${BASE}`);
    return p.state === 'open' ? yes() : no('it is not open');
  }],
  ['authors', 'who opened and pushed it', (f) => {
    need(f.pr && isStr(f.pr.author) && isStr(f.pr.pushed_by), 'who opened or last pushed it');
    if (sameLogin(f.pr.author, BLUE) || sameLogin(f.pr.pushed_by, BLUE)) return no('it was opened or last pushed as Blue, who could then not approve it');
    return isAgentLogin(f.pr.author) && isAgentLogin(f.pr.pushed_by) ? yes() : no('it was not opened and last pushed by an agent account');
  }],
  ['ci', 'CI on the latest head', (f) => {
    const c = f.ci;
    need(f.pr && SHA.test(f.pr.head_sha), 'the latest head');
    need(c && isStr(c.sha), 'CI');
    const runs = list(c.runs, 'CI\'s checks');
    const statuses = list(c.statuses, 'CI\'s statuses');
    need(list(c.required, 'the required checks').length > 0 && c.required.every(isStr), 'the required checks');
    need(runs.every((r) => r && isStr(r.name) && isStr(r.status)) && statuses.every((s) => s && isStr(s.state)), 'CI\'s checks');
    if (c.sha !== f.pr.head_sha) return no('CI was read for another head');
    if (runs.some((r) => r.status !== 'completed') || statuses.some((s) => s.state === 'pending')) return no('a check is still running');
    if (runs.some((r) => !GREEN.has(r.conclusion)) || statuses.some((s) => s.state !== 'success')) return no('a check failed');
    // A required check must have passed itself: one that was skipped proves nothing.
    const missing = c.required.filter((n) => !runs.some((r) => r.name === n && r.conclusion === 'success'));
    return missing.length ? no('a required check has not run') : yes();
  }],
  ['review', 'the review loop', (f) => {
    need(f.pr && SHA.test(f.pr.head_sha), 'the latest head');
    const by = (heading) => comments(f).filter((c) => isAgentLogin(c.author) && heading.test(afterComments(c.body)));
    const loop = by(REVIEW_HEADING);
    if (!loop.length) return no('no independent review is posted');
    const last = newest(loop);
    const bad = verdictProblem(f, last, 'the latest review');
    if (bad) return no(bad);
    // A security check never stands in for the loop, but a newer one with something open holds the PR.
    const posted = time(last.at, 'a comment\'s time');
    const security = by(SECURITY_HEADING);
    const newer = security.length ? newest(security) : null;
    const held = newer && lastTouched(newer) >= posted ? verdictProblem(f, newer, 'the final security check') : null;
    if (held) return no(held);
    return [...loop, ...security].some((c) => c !== last && c !== newer && c.edited_at !== null && lastTouched(c) >= posted)
      ? no('an earlier review comment was edited after the latest one was posted') : yes();
  }],
  ['findings', 'Codex\'s findings', (f) => {
    need(Number.isInteger(f.open_findings) && f.open_findings >= 0, 'how many are open');
    if (f.open_findings > 0) return no(`${f.open_findings} are open`);
    // The count drops when an agent replies or a thread is resolved, whatever was said. The latest review's
    // verdict line is what judges a finding, so one Codex posted since then has been judged by nobody.
    const loop = comments(f).filter((c) => isAgentLogin(c.author) && REVIEW_HEADING.test(afterComments(c.body)));
    if (!loop.length) return yes(); // the review check holds the PR
    const judged = time(newest(loop).at, 'a comment\'s time');
    return comments(f).some((c) => sameLogin(c.author, CODEX) && !CODEX_NOTICE.test(c.body) && lastTouched(c) >= judged)
      ? no('Codex posted after the latest review, so a new review must judge what it said') : yes();
  }],
  ['tldr', 'the TLDR', (f) => {
    need(f.pr && SHA.test(f.pr.head_sha) && typeof f.pr.body === 'string', 'the PR\'s text');
    if (!/^## TLDR\b/.test(afterComments(f.pr.body))) return no('it does not start with a TLDR');
    const line = /^.*\*\*Ready to merge:\*\*(.*)$/m.exec(f.pr.body);
    if (!line) return no('it has no "Ready to merge" line');
    const named = line[1].match(/\b[0-9a-f]{7,40}\b/g) || [];
    return named.some((s) => f.pr.head_sha.startsWith(s)) ? yes() : no('its "Ready to merge" line does not name the latest head, so it was not updated');
  }],
  ['merge_order', 'the merge-order check', (f) => {
    const m = f.merge_order;
    need(m && isStr(m.state), 'the merge-order check');
    if (m.state === 'unread') return no(`it could not be read: ${isStr(m.why) ? sliceWhole(m.why, 200) : 'no reason given'}`);
    need(f.pr && SHA.test(f.pr.head_sha) && SHA.test(m.main_sha), 'the latest heads');
    if (m.head !== f.pr.head_sha || m.main !== m.main_sha) return no('it was run on an earlier head or an earlier main');
    if (m.state === 'needs_main') return no('it conflicts with main, which must be merged in first');
    if (m.state === 'waits') return no(`it waits for ${list(m.waits_for, 'the PRs it waits for').map((w) => `#${Number(w.number)}`).join(', ')}`);
    if (m.state !== 'clean') return no('its answer is not known');
    return m.by === 'git' ? yes() : { ok: true, why: `checked by the files each PR changes; ${isStr(m.why) ? sliceWhole(m.why, 200) : 'git could not run'}` };
  }],
  ['labels', 'the labels', (f) => {
    need(f.pr, 'the PR');
    const labels = list(f.pr.labels, 'the labels');
    need(labels.every(isStr), 'the labels');
    const held = HOLD_LABELS.filter((l) => labels.some((x) => x.toLowerCase() === l));
    return held.length ? no(`it carries ${held.join(' and ')}`) : yes();
  }],
  ['blue', 'Blue\'s word', (f) => {
    need(typeof f.app_hold === 'boolean', 'what Blue asked for in Mako');
    if (f.app_hold) return no('Blue asked in Mako for it to wait');
    const all = comments(f);
    const blues = all.filter((c) => sameLogin(c.author, BLUE));
    if (blues.length) {
      const last = newest(blues);
      const posted = time(last.at, 'a comment\'s time');
      if (blues.some((c) => c !== last && lastTouched(c) >= posted) || lastTouched(last) !== posted || !untouched(last) || !RELEASE.test(last.body.trim())) {
        return no('Blue has commented, and his newest comment is not a plain "go ahead", so a person reads it first');
      }
    }
    const answered = blues.length ? time(newest(blues).at, 'a comment\'s time') : -Infinity;
    const open = all.some((c) => isAgentLogin(c.author) && ASK.test(afterComments(c.body)) && lastTouched(c) >= answered);
    return open ? no('a question to Blue is still open') : yes();
  }],
  ['draft', 'the draft state', (f) => {
    need(f.pr && typeof f.pr.draft === 'boolean', 'whether it is a draft');
    return yes();
  }],
];

// A text without the HTML comments and white space it opens with, read once from left to right.
function afterComments(text) {
  let rest = text.trimStart();
  while (rest.startsWith('<!--')) {
    const end = rest.indexOf('-->', 4);
    if (end === -1) return '';
    rest = rest.slice(end + 3).trimStart();
  }
  return rest;
}
function comments(f) {
  const all = list(f.comments, 'the comments');
  need(all.every((c) => c && isStr(c.author) && typeof c.body === 'string'), 'a comment');
  return all;
}
// When a comment last said something new: its last edit, or its posting.
function lastTouched(c) {
  need(c.edited_at === null || isStr(c.edited_at), 'whether a comment was edited');
  return c.edited_at === null ? time(c.at, 'a comment\'s time') : Math.max(time(c.at, 'a comment\'s time'), time(c.edited_at, 'a comment\'s time'));
}
// A text without its fenced code, where a line may be only quoted.
function unfenced(text) {
  let fenced = false;
  return text.split(/\r?\n/).filter((l) => {
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; return false; }
    return !fenced;
  }).join('\n');
}
// Why a review comment doesn't say that nothing is open on this head, or null when it does.
function verdictProblem(f, c, what) {
  if (!untouched(c)) return `the comment of ${what} was edited by someone else, or its edit history could not be read`;
  const lines = [...unfenced(c.body).matchAll(REVIEW_LINE)];
  if (lines.length !== 1) return `the comment of ${what} has no single verdict line, so the loop is not known to be done`;
  const [, sha, open] = lines[0];
  if (sha !== f.pr.head_sha && !list(f.same_content, 'what was pushed since the review').includes(sha)) return `${what} is for an earlier head`;
  return Number(open) === 0 ? null : `${Number(open)} high or medium finding(s) are open`;
}
// Newest by when it was posted; of two in the same second, the later in the list.
function newest(items) {
  const at = items.map((c) => time(c.at, 'a comment\'s time'));
  return items[at.lastIndexOf(Math.max(...at))];
}

function decideReady(facts) {
  const f = facts && typeof facts === 'object' ? facts : {};
  const checks = CHECKS.map(([id, name, run]) => {
    let r;
    try { r = run(f); } catch (e) { r = no(e instanceof Unread ? e.message : `it could not be checked (${(e && e.name) || 'error'})`); }
    return { id, name, ok: r.ok === true, why: r.why };
  });
  const bad = checks.filter((c) => !c.ok);
  const reasons = bad.map((c) => `${c.name}: ${c.why}`).join('; ');
  let already = false;
  try { already = f.pr.draft === false; } catch { /* the draft check says so */ }
  const text = already ? (bad.length ? `already marked ready, but ${reasons}` : 'already marked ready')
    : bad.length ? `stays a draft: ${reasons}` : 'may be marked ready';
  // Which PR and commit this is about. The caller reads every fact again and decides again just before
  // it acts.
  let about = { number: null, head_sha: null };
  try { about = { number: isNum(f.pr.number) ? f.pr.number : null, head_sha: SHA.test(f.pr.head_sha) ? f.pr.head_sha : null }; } catch { /* the checks say so */ }
  return { ...about, ready: !bad.length && !already, already, checks, text };
}

module.exports = { CHECK_IDS: Object.freeze(CHECKS.map((c) => c[0])), HOLD_LABELS, mergeOrder, decideReady };
