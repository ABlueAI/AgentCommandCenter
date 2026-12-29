'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): the one READY TO MERGE list, computed by the app from
// AGENTS.md's rules. Nothing calls this yet: the app's GitHub reader and the places that show the list
// come later. This file reads nothing by itself; its reader is passed in, and it writes nothing.
//
//   mergeList(reader)   lists the open PRs through commander-read.js (its paging, fork filter and error
//                       codes), asks `reader.details` for the rest, and computes
//   compute(input)      the rules alone, on what was read
//
// Both answer one of:
//   { ok: true, repo, read_at, main_sha, ready: [number], last_look_no: [number], not_ready: [{ number, why: [text] }],
//     order, lines, text }
//   { ok: false, code, text: 'merge list unavailable (<code>)', detail, resets_at? }   resets_at: when GitHub's
//                       limit ends, if it was one and GitHub said so
//
// `last_look_no` names the ready PRs that a worker's last look says NO to. AGENTS.md has no rule on last looks, so
// they stay ready; their line says it.
//
// The second form is given whenever anything needed could not be read, whichever PR it is about, and it
// carries no list: an empty or an older list is never shown in its place. `code` is one of
// commander-read.js's ERRORS; a missing, malformed or contradictory part is `bad-response`. `detail` says for
// Logs what it was and on which PR, in this file's own words.
//
// Every PR that is no draft and not from a fork is in `ready` or in `not_ready` with each reason, so
// none goes missing without a word. Text written by people is matched here and never repeated.
//
// A Claude review passes by one fixed line in its comment, on a line of its own (the form draft PR
// #1092 proposes for the app's "mark ready" step):
//
//   Review verdict: loop done on <40-digit head SHA>; open high or medium findings: 0
//
// On a Codex or Dependabot PR it also needs AGENTS.md's "Run by:" line with the session's link.

const { isAgentLogin, sameLogin } = require('../../.github/scripts/agent-logins');
const { isSensitivePath } = require('./dispatch-policy');
const { getAll, lockExpiries, ReadError, ERRORS } = require('../commander-read');

const BLUE = 'ABlueAI';
const CODEX = 'chatgpt-codex-connector[bot]';
const DEPENDABOT = 'dependabot[bot]';
const BASE = 'main';
// "<owner>/<name>", in letters that need no escaping in an address.
const isRepo = (v) => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(v) && !v.split('/').some((x) => x === '.' || x === '..');
const sameRepo = (a, b) => isRepo(a) && isRepo(b) && a.toLowerCase() === b.toLowerCase();
const SHA = /^[0-9a-f]{40}$/;
const GREEN = new Set(['success', 'neutral', 'skipped']);
const HOLD_LABELS = Object.freeze(['needs-blue', 'hold', 'waits-for-merge', 'builds-ahead']);
const VERDICT = /^Review verdict: loop done on ([0-9a-f]{40}); open high or medium findings: (\d{1,3})[ \t]*$/gm;
const REVIEW = /^[#*_>\s]*(?:Run \d+:\s*)?Independent review \(Opus\)/i;
const SECOND = /^[#*_>\s]*Independent review \(Opus\), second review \d+ of 2 \(D-182\)/i;
// A comment of its own only. In a review's comment one verdict line can't say which head the check read, so a
// check named in that heading doesn't count.
const SECURITY = /^[#*_>\s]*Final security check/i;
const LOOK = /^[#*_>\s]*Last look\b/i;
const LOOK_NO = /^[#*_>\s]*Last look \([^)\n]*\) on ([0-9a-f]{40}):[\s*_]*NO\b/i;
const ASK = /^[#*_>\s]*@ABlueAI needs Blue:/i;
const QUOTA = /^\s*You have reached your Codex usage limits for code reviews/i;
const NO_ISSUES = /\b(?:didn['\u2019]t|did not) find any major issues\b|\bfound no major issues\b/i;
const CODEX_STATE = /<!-- codex-review-state:v1 (\{[^\n]*\}) -->/;
const RUN_BY = /\bRun by:[^\n]*https:\/\/claude\.ai\/code\/session_\w+/i;
// Words that turn an answer in the TLDR into a condition.
const IF = '(?:once|when|after|if|unless|until|as soon as)\\b';

class Unread extends Error {}
const need = (ok, what) => { if (!ok) throw new Unread(what); };
const isStr = (v) => typeof v === 'string' && v !== '';
const isNum = (v) => Number.isInteger(v) && v > 0;
const list = (v, what) => { need(Array.isArray(v), what); return v; };
const time = (v, what) => { const t = isStr(v) ? Date.parse(v) : NaN; need(Number.isFinite(t), what); return t; };
const max = (all) => all.reduce((a, b) => Math.max(a, b), -Infinity);

const unavailable = (code, detail, resetAt) => {
  const c = ERRORS.includes(code) ? code : 'internal-error';
  return { ok: false, code: c, text: `merge list unavailable (${c})`, detail, ...(resetAt ? { resets_at: new Date(resetAt).toISOString() } : {}) };
};

// What a caught error says: a ReadError's status, this file's own words, or only an unexpected error's kind.
function failure(e) {
  if (e instanceof Unread) return unavailable('bad-response', e.message);
  if (e instanceof ReadError) return unavailable(e.code, `GitHub answered ${e.status || 'nothing'}${e.resetAt ? `; its limit resets at ${new Date(e.resetAt).toISOString()}` : ''}`, e.resetAt);
  return unavailable('internal-error', `a fault in the merge list (${(e && e.name) || 'error'})`);
}

/**
 * One PR, as the reader found it (every field is needed; a missing one fails the whole list):
 *                         Every login, `editors` included, in GitHub's REST form ("<app>[bot]" for an app)
 *   number, state, draft  read again with the rest: 'open' and false, or the list is out of date
 *   base, branch, author, labels: [name], body
 *   files                 all of them: [{ path, previous }], previous the old path of a moved file, else null
 *   head_sha, pushed_by   the latest commit, and the login that pushed it
 *   heads                 [{ sha, pushed_at, then }], newest first: the head, then each earlier head after
 *                         which only `main` was merged in. `then` says how the head after it was made:
 *                         'clean', 'conflict' (a conflict, in no sensitive file) or 'conflict_sensitive';
 *                         null for the first
 *   marked_ready_at       when it was last marked ready; null when it was opened ready
 *   ci                    { sha, required: [name] (main's own, whatever the PR targets),
 *                           runs: [{ name, status, conclusion }], statuses: [{ state }] }
 *   comments              issue comments: [{ author, at, edited_at, editors, body }]; edited_at null when never
 *                         edited; editors: the logins that edited it, null when that could not be read
 *   reviews               [{ author, at, body, state }], state as GitHub gives it ('APPROVED', 'CHANGES_REQUESTED',
 *                         'COMMENTED', 'DISMISSED')
 *   threads               inline comment threads: [{ author, at, resolved, replies: [{ author, at }] }]
 *   reactions             on the PR itself: [{ author, content, at }]
 *
 * input:
 *   repo                  "<owner>/<name>": the plan wants one list per repository
 *   read_at, main_sha
 *   prs                   every open, non-draft PR from this repository
 *   codex_last_word_at    when Codex last posted a review, findings, a pass or a thumbs-up on any PR in
 *                         this repository, its usage-limit notices left out; null when it never has
 *   blue_elsewhere        what Blue wrote on any other PR or issue of this repository, closed ones included, since
 *                         the oldest change among these PRs arrived: [{ on, at, edited_at, body }], on its number
 *   merges                { main_sha, with_main: [{ number, head_sha, clean }],
 *                           pairs: [{ a, b, a_sha, b_sha, clean }] }: AGENTS.md "Merge order"'s test-merges,
 *                         with a pair for every two PRs that are clean with main and not `waits-for-merge`
 */
function compute(input) {
  try {
    const i = input || {};
    const now = time(i.read_at, 'when it was read');
    need(isRepo(i.repo), 'which repository');
    need(SHA.test(i.main_sha), 'main');
    const prs = list(i.prs, 'the PRs').map(checked).sort((a, b) => a.number - b.number);
    need(new Set(prs.map((p) => p.number)).size === prs.length, 'a PR is listed twice');
    need(i.codex_last_word_at !== undefined, 'when Codex last spoke');
    for (const c of list(i.blue_elsewhere, 'what Blue wrote on other PRs')) { need(c && isNum(c.on) && typeof c.body === 'string' && (c.edited_at === null || isStr(c.edited_at)), 'a comment of Blue\'s on another PR'); touched(c); }
    const m = readMerges(i.merges, i.main_sha, prs);
    const codexSpoke = max([i.codex_last_word_at === null ? -Infinity : time(i.codex_last_word_at, 'when Codex last spoke'),
      ...prs.map(codexLastWord)]);

    const open = new Set(prs.map((p) => p.number));
    const passing = [];
    const notReady = [];
    for (const p of prs) {
      const why = reasons(p, { now, codexSpoke, open, elsewhere: i.blue_elsewhere, repo: i.repo });
      if (!m.withMain.get(p.number)) why.push('it conflicts with main, which must be merged in first');
      if (why.length) notReady.push({ number: p.number, why });
      else passing.push(p);
    }
    // AGENTS.md "Merge order" checks a PR against every other open, non-draft one, ready or not, but for one
    // that conflicts with main by itself or carries `waits-for-merge`.
    const counted = prs.filter((p) => m.withMain.get(p.number) && !p.labels.some((l) => l.toLowerCase() === 'waits-for-merge'));
    const order = mergeOrder(counted, new Set(passing.map((p) => p.number)), m);
    // Of two that conflict only the first is ready; the other waits, and keeps its place in the order line.
    const ready = passing.filter((p) => !order.waits.has(p.number));
    for (const [number, before] of order.waits) notReady.push({ number, why: [`it waits for ${before.map((x) => `#${x}`).join(' and ')}, which it conflicts with`] });
    notReady.sort((a, b) => a.number - b.number);
    const needsMain = prs.filter((p) => !m.withMain.get(p.number)).map((p) => `#${p.number} needs a \`main\` merge`);
    const lookNo = ready.filter(lastLookNo).map((p) => p.number);
    const lines = [...ready.map((p) => `READY TO MERGE: #${p.number}${lookNo.includes(p.number) ? ' (a last look says NO)' : ''}`),
      ...notReady.map((p) => `NOT READY: #${p.number}: ${p.why.join('; ')}`)];
    const orderLine = [`Merge order: ${order.text}`, ...order.notes, ...needsMain].join('; ');
    return { ok: true, repo: i.repo, read_at: i.read_at, main_sha: i.main_sha, ready: ready.map((p) => p.number), last_look_no: lookNo, not_ready: notReady,
      order: { chains: order.chains, any: order.any, line: orderLine }, lines,
      text: [ready.length ? null : 'Nothing is ready to merge.', ...lines, orderLine].filter(Boolean).join('\n') };
  } catch (e) {
    return failure(e);
  }
}

/**
 * mergeList({ repo, fetch, details }) -> the list of that repository
 *   fetch            a fetch the caller made (it adds the agent token); used for the list of open PRs only
 *   details(pulls)   gets GitHub's own rows of the open, non-draft PRs from this repository, and resolves the
 *                    `input` compute() takes; it throws commander-read.js's ReadError when a read fails
 */
async function mergeList(reader) {
  try {
    const { repo } = reader;
    need(isRepo(repo), 'which repository');
    const open = await getAll(reader.fetch, `https://api.github.com/repos/${repo}/pulls?state=open`);
    need(open.every((p) => p && isNum(p.number) && typeof p.draft === 'boolean' && p.head && SHA.test(p.head.sha)
      && (p.head.repo === null || (p.head.repo && isStr(p.head.repo.full_name)))
      // A renamed repository would otherwise make every PR look like a fork's, and the list look empty.
      && p.base && p.base.repo && sameRepo(p.base.repo.full_name, repo)), 'the list of PRs');
    // A fork whose repository was deleted has no head.repo, and is no PR from this repository.
    const mine = open.filter((p) => !p.draft && p.head.repo && sameRepo(p.head.repo.full_name, repo));
    const input = await reader.details(mine);
    need(input && sameRepo(input.repo, repo), 'the PRs of another repository were read');
    // What was read must be about exactly these PRs, on the heads the list named.
    const got = new Map(list(input && input.prs, 'the PRs').map((p) => [p && p.number, p && p.head_sha]));
    need(got.size === mine.length && mine.every((p) => got.get(p.number) === p.head.sha), 'the PRs changed while they were read');
    return compute(input);
  } catch (e) {
    return failure(e);
  }
}

// ---------- what was read has the right shape, or the whole list is unavailable ----------

function checked(p) {
  try { return checkShape(p); } catch (e) {
    if (e instanceof Unread && p && isNum(p.number)) throw new Unread(`#${p.number}: ${e.message}`);
    throw e;
  }
}
function checkShape(p) {
  need(p && p.state === 'open' && p.draft === false, 'it is no open, finished PR any more');
  need(isNum(p.number) && SHA.test(p.head_sha) && isStr(p.base) && isStr(p.branch) && isStr(p.author) && isStr(p.pushed_by) && typeof p.body === 'string', 'a PR');
  need(list(p.labels, 'labels').every(isStr) && list(p.files, 'files').every((f) => f && isStr(f.path) && (f.previous === null || isStr(f.previous))), 'a PR\'s labels or files');
  const heads = list(p.heads, 'heads');
  need(heads.length > 0 && heads[0].sha === p.head_sha && heads[0].then === null, 'the latest head');
  heads.forEach((h, n) => {
    need(h && SHA.test(h.sha) && (n === 0 || ['clean', 'conflict', 'conflict_sensitive'].includes(h.then)), 'an earlier head');
    time(h.pushed_at, 'a push\'s time');
  });
  need(p.marked_ready_at !== undefined, 'when it was marked ready');
  if (p.marked_ready_at !== null) time(p.marked_ready_at, 'when it was marked ready');
  const c = p.ci;
  need(c && SHA.test(c.sha) && c.sha === p.head_sha, 'CI on the latest head');
  need(list(c.required, 'required checks').length > 0 && c.required.every(isStr), 'the required checks');
  need(list(c.runs, 'checks').every((r) => r && isStr(r.name) && isStr(r.status)) && list(c.statuses, 'statuses').every((s) => s && isStr(s.state)), 'CI\'s checks');
  for (const x of list(p.comments, 'comments')) {
    need(x && isStr(x.author) && typeof x.body === 'string' && (x.edited_at === null || isStr(x.edited_at)), 'a comment');
    touched(x);
    // null: its edit history could not be read. A known edit by nobody, or an editor of no edit, is no answer.
    need(x.editors === null || (Array.isArray(x.editors) && x.editors.every(isStr) && (x.editors.length > 0) === (x.edited_at !== null)), 'a comment\'s edit history');
  }
  for (const r of list(p.reviews, 'reviews')) { need(r && isStr(r.author) && typeof r.body === 'string' && isStr(r.state), 'a review'); time(r.at, 'a review\'s time'); }
  for (const t of list(p.threads, 'inline comments')) {
    need(t && isStr(t.author) && typeof t.resolved === 'boolean', 'an inline comment');
    time(t.at, 'an inline comment\'s time');
    for (const r of list(t.replies, 'replies')) { need(r && isStr(r.author), 'a reply'); time(r.at, 'a reply\'s time'); }
  }
  for (const r of list(p.reactions, 'reactions')) { need(r && isStr(r.author) && isStr(r.content), 'a reaction'); time(r.at, 'a reaction\'s time'); }
  return p;
}

function readMerges(m, main, prs) {
  need(m && m.main_sha === main, 'the test-merges are for another main');
  const heads = new Map(prs.map((p) => [p.number, p.head_sha]));
  const withMain = new Map();
  for (const r of list(m.with_main, 'the test-merges with main')) {
    need(r && typeof r.clean === 'boolean' && heads.get(r.number) === r.head_sha, 'a test-merge with main');
    need(!withMain.has(r.number), 'a test-merge with main is given twice');
    withMain.set(r.number, r.clean);
  }
  need(prs.every((p) => withMain.has(p.number)), 'a test-merge with main is missing');
  const pairs = new Map();
  for (const r of list(m.pairs, 'the test-merges between PRs')) {
    need(r && typeof r.clean === 'boolean' && r.a !== r.b && heads.get(r.a) === r.a_sha && heads.get(r.b) === r.b_sha, 'a test-merge between two PRs');
    need(!pairs.has(pairKey(r.a, r.b)), 'a test-merge between two PRs is given twice');
    pairs.set(pairKey(r.a, r.b), r.clean);
  }
  return { withMain, pairs };
}
const pairKey = (a, b) => `${Math.min(a, b)}-${Math.max(a, b)}`;

// ---------- the rules ----------

function reasons(p, ctx) {
  const why = [];
  const no = (text) => { if (text) why.push(text); };
  const dependabot = sameLogin(p.author, DEPENDABOT);
  if (p.base !== BASE) no(`it does not target ${BASE}`);
  // "No PR work under ABlueAI's login": he could not approve it.
  if (sameLogin(p.author, BLUE) || sameLogin(p.pushed_by, BLUE)) no('opened or pushed as ABlueAI');
  else if (!dependabot && !(isAgentLogin(p.author) && isAgentLogin(p.pushed_by))) no('not opened and last pushed by an agent account');
  else if (dependabot && !sameLogin(p.pushed_by, DEPENDABOT)) no('not last pushed by Dependabot');
  if (!p.files.length) no('it changes no files');
  no(ciProblem(p));
  const held = HOLD_LABELS.filter((l) => p.labels.some((x) => x.toLowerCase() === l));
  if (held.length) no(`it carries the label ${held.join(' and ')}`);
  const locks = lockExpiries(p.body);
  if (locks.some((t) => t > ctx.now)) no('a builder is working on it (runner lock)');
  else if ((p.body.match(/<!--\s*runner-lock:/g) || []).length > locks.length) no('its runner lock could not be read');
  no(verdictProblem(p, newestBy(p, REVIEW, SECOND), 'conflict_sensitive', 'the review loop'));
  no(codexProblem(p, ctx));
  if (openFindings(p)) no(`${openFindings(p)} of Codex's findings not answered`);
  const sensitive = dependabot || isSensitive(p);
  if (sensitive === null) no('its TLDR does not say whether it touches a sensitive area');
  else no(sensitive ? verdictProblem(p, newestBy(p, SECURITY), 'conflict', 'the final security check') : openIn(p, SECURITY, 'the final security check'));
  // A Dependabot PR has no builder and no TLDR; its reviews and Codex's pass decide.
  if (!dependabot) no(tldrProblem(p, ctx.open));
  no(blueProblem(p, ctx));
  return why;
}

function ciProblem(p) {
  const c = p.ci;
  if (c.runs.some((r) => r.status !== 'completed') || c.statuses.some((s) => s.state === 'pending')) return 'CI is still running';
  if (c.runs.some((r) => !GREEN.has(r.conclusion)) || c.statuses.some((s) => s.state !== 'success')) return 'CI failed';
  // A required check must have passed itself: one that was skipped proves nothing.
  return c.required.every((n) => c.runs.some((r) => r.name === n && r.conclusion === 'success')) ? null : 'a required check has not passed';
}

// How far back a review of an earlier head still counts: through merges of `main` no worse than `worst`.
const MERGE_RANK = { clean: 0, conflict: 1, conflict_sensitive: 2 };
function coveredHeads(p, worst) {
  const out = [p.heads[0]];
  for (const h of p.heads.slice(1)) {
    if (MERGE_RANK[h.then] > MERGE_RANK[worst]) break;
    out.push(h);
  }
  return out;
}
// When the change itself arrived: the push of the oldest head after which only `main` was merged in.
const changeArrived = (p) => time(coveredHeads(p, 'conflict_sensitive').at(-1).pushed_at, 'a push\'s time');

function touched(c) {
  const at = time(c.at, 'a comment\'s time');
  return c.edited_at === null ? at : Math.max(at, time(c.edited_at, 'a comment\'s time'));
}
// True only when nobody but its author edited it. An edit history that could not be read doesn't count.
const untouched = (c) => Array.isArray(c.editors) && c.editors.every((e) => isStr(e) && sameLogin(e, c.author));
// A text without the HTML comments and white space it opens with.
function opening(text) {
  let rest = text.trimStart();
  while (rest.startsWith('<!--')) {
    const end = rest.indexOf('-->', 4);
    if (end === -1) return '';
    rest = rest.slice(end + 3).trimStart();
  }
  return rest;
}
// A text without its HTML comments and code fences, where a line is only quoted. A fence closes on the same
// character, at least as many of them, with nothing after.
function unfenced(text) {
  // Each comment is cut out where it closes; one that never closes hides nothing.
  let open = '';
  let rest = text;
  for (let at = rest.indexOf('<!--'); at !== -1; at = rest.indexOf('<!--')) {
    const end = rest.indexOf('-->', at + 4);
    if (end === -1) break;
    open += rest.slice(0, at);
    rest = rest.slice(end + 3);
  }
  let fence = null;
  return (open + rest).split(/\r?\n/).filter((l) => {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
      return false;
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) { fence = m[1]; return false; }
    return true;
  }).join('\n');
}
// The newest comment by an agent login with this heading, by when it was posted; of two in the same
// second, the later in the list. `edited`: an older one was edited after it, so which is newer isn't known.
function newestBy(p, heading, except) {
  const all = p.comments.filter((c) => isAgentLogin(c.author) && heading.test(opening(c.body)) && !(except && except.test(opening(c.body))));
  if (!all.length) return null;
  const at = all.map((c) => time(c.at, 'a comment\'s time'));
  const last = all[at.lastIndexOf(max(at))];
  return { last, edited: all.some((c) => c !== last && c.edited_at !== null && touched(c) >= time(last.at, 'a comment\'s time')) };
}
const verdicts = (c) => [...unfenced(c.body).matchAll(VERDICT)];
// Codex may be able to comment as the agent account, and a Dependabot PR has no builder (AGENTS.md step 3).
const needsRunBy = (p) => /^codex\//i.test(p.branch) || sameLogin(p.author, DEPENDABOT);
// A review nobody had to run still holds the PR while its newest report on this change has something open.
function openIn(p, heading, what) {
  const found = newestBy(p, heading);
  const open = found ? verdicts(found.last).find(([, sha, n]) => Number(n) > 0 && coveredHeads(p, 'conflict_sensitive').some((h) => h.sha === sha)) : null;
  return open ? `${what}: ${Number(open[2])} high or medium finding(s) open` : null;
}
function verdictProblem(p, found, worst, what) {
  if (!found) return `${what}: none is posted`;
  if (!untouched(found.last)) return `${what}: its comment was edited by someone else, or its edit history could not be read`;
  if (found.edited) return `${what}: an earlier comment was edited after the latest one was posted`;
  if (needsRunBy(p) && !RUN_BY.test(found.last.body)) return `${what}: its comment has no "Run by:" line with the session's link`;
  const lines = verdicts(found.last);
  if (lines.length !== 1) return `${what}: its comment has no single verdict line`;
  const [, sha, open] = lines[0];
  if (!coveredHeads(p, worst).some((h) => h.sha === sha)) return `${what}: it is for an earlier head`;
  return Number(open) === 0 ? null : `${what}: ${Number(open)} high or medium finding(s) open`;
}

// What one comment of Codex's says: 'quota', 'pass' (with the head it names), 'progress' (its summary of a
// review that is running or has failed, as it does when the quota is out) or 'other'. Its summary is one
// comment it keeps editing, so the state line is read, not its words.
function codexSays(c) {
  if (QUOTA.test(opening(c.body))) return { kind: 'quota' };
  const state = CODEX_STATE.exec(c.body);
  if (state) {
    let all = {};
    try { all = JSON.parse(state[1]) || {}; } catch { /* unreadable: not a pass */ }
    // Its security half counts too, once it was run (null: it was not).
    const [code, sec] = [all.code_review || {}, all.security_review || {}];
    if ([code, sec].some((r) => isStr(r.status) && r.status !== 'completed')) return { kind: 'progress' };
    if (code.status === 'completed' && code.has_any_findings === false && code.has_unresolved_findings === false && SHA.test(code.commit_sha)
      && !sec.has_any_findings && !sec.has_unresolved_findings) return { kind: 'pass', names: (sha) => sha === code.commit_sha };
    return { kind: 'other' };
  }
  const named = c.body.match(/\b[0-9a-f]{7,40}\b/g) || [];
  return NO_ISSUES.test(c.body) ? { kind: 'pass', names: (sha) => named.some((n) => sha.startsWith(n)) } : { kind: 'other' };
}
const isCodex = (x) => sameLogin(x.author, CODEX);
const thumbs = (p) => p.reactions.filter((r) => isCodex(r) && r.content === '+1').map((r) => time(r.at, 'a reaction\'s time'));

// When Codex last gave a review, findings, a pass or a thumbs-up on this PR.
function codexLastWord(p) {
  return max([...thumbs(p), ...p.comments.filter((c) => isCodex(c) && !['quota', 'progress'].includes(codexSays(c).kind)).map(touched),
    ...p.reviews.filter(isCodex).map((r) => time(r.at, 'a review\'s time')), ...p.threads.filter(isCodex).map((t) => time(t.at, 'an inline comment\'s time'))]);
}

// Hard rule 9: Codex's pass, or, while its quota is exhausted (D-091), Claude's second review (D-182).
function codexProblem(p, ctx) {
  const comments = p.comments.filter(isCodex).map((c) => ({ c, says: codexSays(c), at: touched(c) }));
  // A thumbs-up counts from the change on (later merges of `main` keep it), and only while Codex's newest
  // comment is a pass on that change: a thumbs-up names no head, so by itself it can be a late one for an
  // earlier head. A comment must name the latest head.
  const last = comments.filter((x) => x.says.kind !== 'quota');
  const newest = last.filter((x) => x.at === max(last.map((y) => y.at)));
  const named = newest.length > 0 && newest.every((x) => x.says.kind === 'pass' && untouched(x.c)
    && coveredHeads(p, 'conflict_sensitive').some((h) => x.says.names(h.sha)));
  const passes = [...(named ? thumbs(p).filter((t) => t > changeArrived(p)) : []),
    ...comments.filter((x) => x.says.kind === 'pass' && x.says.names(p.head_sha) && untouched(x.c)).map((x) => x.at)];
  const pass = max(passes);
  // Anything Codex said after its pass that isn't a pass (findings, a review under way) takes it back.
  const against = max([...comments.filter((x) => ['other', 'progress'].includes(x.says.kind)).map((x) => x.at),
    ...p.reviews.filter((r) => isCodex(r) && !NO_ISSUES.test(r.body)).map((r) => time(r.at, 'a review\'s time')),
    ...p.threads.filter(isCodex).map((t) => time(t.at, 'an inline comment\'s time'))]);
  if (pass > -Infinity && pass > against) return openIn(p, SECOND, 'the second review');

  // Exhausted for this PR: the bot answered its latest trigger with the notice, and has said nothing
  // anywhere in the repository since.
  const trigger = Math.max(changeArrived(p), p.marked_ready_at === null ? -Infinity : time(p.marked_ready_at, 'when it was marked ready'));
  const notices = comments.filter((x) => x.says.kind === 'quota' && untouched(x.c)).map((x) => x.at);
  const notice = max(notices);
  if (!(notice > trigger) || ctx.codexSpoke >= notice) return 'no Codex pass on the latest head';
  return verdictProblem(p, newestBy(p, SECOND), 'clean', 'Codex\'s quota is out, so a second review is needed (D-182)');
}

// An inline finding is answered when an agent replied after it, or its thread was resolved.
const openFindings = (p) => p.threads.filter((t) => isCodex(t) && !t.resolved
  && !t.replies.some((r) => isAgentLogin(r.author) && Date.parse(r.at) >= Date.parse(t.at))).length;

// Its value on the TLDR's own line, without bold and code marks; null when there is no such line.
function tldrLine(p, name) {
  const m = new RegExp(`^[-*]\\s*\\*\\*${name}[^*\\n]*\\*\\*:?(.*)$`, 'mi').exec(p.body);
  return m ? m[1].replace(/[*`]/g, '').trim() : null;
}
// true, false, or null when nothing says. Any one sign is enough for true: the label, a path on the
// Composer's own list of sensitive ones, or the TLDR.
function isSensitive(p) {
  if (p.labels.some((l) => l.toLowerCase() === 'sensitive') || p.files.some((f) => isSensitivePath(f.path) || (f.previous !== null && isSensitivePath(f.previous)))) return true;
  const said = tldrLine(p, 'Sensitive');
  if (!said) return null;
  // "no" or "none", alone or with its reason after a mark: "no new listeners, but ..." and the template's own
  // "no / yes" are not a no.
  return !/^(?:no|none)\s*(?:[.,;:(]|$)/i.test(said) || /\b(?:but|except|apart from|however|although|yes)\b/i.test(said);
}
// The PRs its own line says go in first: a wait no test-merge shows, such as another PR's change to a shared
// test. Said in words it counts until the line is changed; an order ("#2, then #1") while that PR is `open`.
function saidWaits(p, said, open) {
  const me = `(?:this(?: one| PR)?|it|#${p.number})`;
  const found = new Set();
  for (const clause of said.split(/[.;](?:\s+|$)/)) {
    for (const m of clause.matchAll(/\b(?:waits?|waiting)\s+(?:only\s+)?(?:for|on)\b[^#]{0,60}#(\d+)\b/gi)) {
      const before = clause.slice(0, m.index);
      const subject = /#(\d+)\s*$/.exec(before);
      if (/(?:\bno longer|\bnot|n['\u2019]t|\bnever)\s*$/i.test(before) || (subject && Number(subject[1]) !== p.number)) continue;
      found.add(Number(m[1]));
    }
    for (const re of [`(?:not|n['\u2019]t|never)\\s+merge\\s+(?:${me}\\s+)?before\\s+#(\\d+)`, `\\bmerge\\s+(?:${me}\\s+)?(?:only\\s+)?after\\s+#(\\d+)`, '\\bmerge\\s+#(\\d+)\\s+first\\b']) {
      for (const m of clause.matchAll(new RegExp(re, 'gi'))) found.add(Number(m[1]));
    }
  }
  for (const [chain] of said.matchAll(/#\d+(?:\s*,?\s*then\s+#\d+)+/gi)) {
    const numbers = chain.match(/\d+/g).map(Number);
    for (const n of numbers.slice(0, Math.max(0, numbers.indexOf(p.number)))) if (open.has(n)) found.add(n);
  }
  found.delete(p.number);
  return [...found].sort((a, b) => a - b);
}
function tldrProblem(p, open) {
  if (!/^##\s*(?:Pictures|TLDR)\b/.test(opening(p.body)) || !/^## TLDR\b/m.test(p.body)) return 'it has no TLDR at its top';
  const said = tldrLine(p, 'Ready to merge');
  if (said === null) return 'its TLDR has no "Ready to merge" line';
  // The words themselves, with no condition: not "yes / no", and not "READY TO MERGE once #12 merges".
  const says = new RegExp(`^(?:yes\\b(?:(?!\\b${IF})[^/])*?)?\\bREADY TO MERGE\\b(?![\\s(,;:.\u2013\u2014-]*(?:(?:but|only)\\s+)*${IF})`, 'i');
  if (!says.test(said) || /\bNOT READY\b/i.test(said)) return 'its TLDR does not say READY TO MERGE';
  const waits = saidWaits(p, said, open);
  return waits.length ? `its own "Ready to merge" line says it waits for ${waits.map((n) => `#${n}`).join(' and ')}` : null;
}

// Whether a text names this PR of this repository: "#12", its long form, its address, or "PR 12".
function names(text, n, repo) {
  const long = repo.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(`(?:(?<![\\w/#-])(?:${long})?#|github\\.com/${long}/(?:pull|issues)/|\\bPRs?\\s+)${n}(?!\\w)`, 'i').test(text);
}

// A worker's last look at this change that says NO. Another worker's YES doesn't undo it: the two disagree, and
// Blue should know. A new change does, and so does its own author's correction.
function lastLookNo(p) {
  const heads = coveredHeads(p, 'conflict_sensitive').map((h) => h.sha);
  return p.comments.some((c) => { const m = isAgentLogin(c.author) && LOOK_NO.exec(opening(c.body)); return m && heads.includes(m[1].toLowerCase()); });
}

function blueProblem(p, { elsewhere, repo }) {
  const blues = p.comments.filter((c) => sameLogin(c.author, BLUE));
  // "Only a comment by ABlueAI that no one else has edited counts as his answer."
  const answered = max(blues.filter(untouched).map((c) => time(c.at, 'a comment\'s time')));
  const asked = p.comments.some((c) => isAgentLogin(c.author) && ASK.test(opening(c.body)) && time(c.at, 'a comment\'s time') >= answered);
  if (asked) return 'a question to Blue is open';
  // GitHub keeps his "changes requested" until he approves, or it is dismissed.
  const states = p.reviews.filter((r) => sameLogin(r.author, BLUE) && r.state !== 'COMMENTED');
  const at = states.map((r) => Date.parse(r.at));
  if (states.length && states[at.lastIndexOf(max(at))].state === 'CHANGES_REQUESTED') return 'Blue requested changes';
  // His words are never interpreted. Anything he wrote after the change may ask for something, so a person or
  // an agent reads it first. A push of a change shows someone did; so does an agent's reply: in the thread he
  // wrote in, or, to a comment or a review of his, a comment that is no review report and no last look. A
  // lasting hold is the label's.
  const since = changeArrived(p);
  const unanswered = (his, theirs) => max(his) > Math.max(since, max(theirs));
  const said = [...blues.map(touched), ...p.reviews.filter((r) => sameLogin(r.author, BLUE) && r.body.trim()).map((r) => Date.parse(r.at))];
  const comments = p.comments.filter((c) => isAgentLogin(c.author) && ![REVIEW, SECURITY, LOOK].some((x) => x.test(opening(c.body)))).map((c) => Date.parse(c.at));
  const inThread = (t, who) => [t, ...t.replies].filter((x) => who(x.author)).map((x) => Date.parse(x.at));
  if (unanswered(said, comments) || p.threads.some((t) => unanswered(inThread(t, (a) => sameLogin(a, BLUE)), inThread(t, isAgentLogin)))) return 'Blue wrote on it after its latest change, and no agent has answered him';
  // The same for "Hold #12" written on another PR: an agent answers it on this one.
  const other = elsewhere.find((c) => c.on !== p.number && names(c.body, p.number, repo) && unanswered([touched(c)], comments));
  return other ? `Blue named it in a comment on #${other.on} after its latest change, and no agent has answered him on it` : null;
}

// ---------- AGENTS.md "Merge order": the line ----------

// Among the `counted` PRs, a pair that conflicts is ordered: the lower number first, and a Dependabot PR
// after any other. One that conflicts with a PR that comes first waits; one that only conflicts with a
// waiting PR doesn't. Every other PR is "any order". `passing` holds the numbers that meet every other rule:
// only those are in `waits` (its number -> what it waits for), the notes and "any order", and a group of
// conflicting PRs is named only when one of them is in it.
function mergeOrder(counted, passing, m) {
  const bots = new Set(counted.filter((p) => sameLogin(p.author, DEPENDABOT)).map((p) => p.number));
  const byNumber = counted.map((p) => p.number).sort((a, b) => bots.has(a) - bots.has(b) || a - b);
  const against = new Map(byNumber.map((n) => [n, new Set()]));
  byNumber.forEach((b, n) => {
    for (const a of byNumber.slice(0, n)) {
      const clean = m.pairs.get(pairKey(a, b));
      need(typeof clean === 'boolean', `the test-merge of #${a} and #${b} is missing`);
      if (!clean) { against.get(a).add(b); against.get(b).add(a); }
    }
  });
  const first = new Set();
  // A Dependabot PR never makes another wait, so it is ready only when it conflicts with no builder's PR at all,
  // one that waits itself included.
  for (const n of byNumber) if (![...against.get(n)].some((x) => first.has(x) || (bots.has(n) && !bots.has(x)))) first.add(n);
  // Every PR that waits comes after all that don't, so no ready one is told to wait for it.
  const sorted = [...byNumber.filter((n) => first.has(n)), ...byNumber.filter((n) => !first.has(n))];
  const waits = new Map();
  const notes = [];
  sorted.forEach((b, n) => {
    const before = sorted.slice(0, n).filter((a) => against.get(b).has(a));
    if (!before.length || !passing.has(b)) return;
    const ready = before.filter((a) => first.has(a));
    waits.set(b, ready.length ? ready : before);
    notes.push(`#${b} needs a conflict fix after ${before.map((x) => `#${x}`).join(' and ')}`);
  });
  const chains = [];
  const seen = new Set();
  for (const p of sorted) {
    if (seen.has(p) || !against.get(p).size) continue;
    const group = new Set([p]);
    for (const x of group) for (const y of against.get(x)) group.add(y); // a Set's loop reaches what is added to it
    for (const x of group) seen.add(x);
    if ([...group].some((x) => passing.has(x))) chains.push(sorted.filter((q) => group.has(q)));
  }
  const any = sorted.filter((p) => !seen.has(p) && passing.has(p));
  const chainText = chains.map((c) => c.map((x) => `#${x}`).join(', then ')).join('; ') || 'none';
  return { chains, any, notes, waits, text: `${chainText}; any order: ${any.map((x) => `#${x}`).join(', ') || 'none'}` };
}

module.exports = { mergeList, compute, unavailable, codexSays, isRepo, sameRepo, HOLD_LABELS };
