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
//   { ok: true, read_at, main_sha, ready: [number], not_ready: [{ number, why: [text] }], order, lines, text }
//   { ok: false, code, text: 'merge list unavailable (<code>)' }
//
// The second form is given whenever anything needed could not be read, whichever PR it is about, and it
// carries no list: an empty or an older list is never shown in its place. `code` is one of
// commander-read.js's ERRORS; a missing, malformed or contradictory part is `bad-response`.
//
// Every PR that is no draft and not from a fork is in `ready` or in `not_ready` with each reason, so
// none goes missing without a word. Text written by people is matched here and never repeated.
//
// A Claude review passes by one fixed line in its comment, on a line of its own (the form draft PR
// #1092 proposes for the app's "mark ready" step):
//
//   Review verdict: loop done on <40-digit head SHA>; open high or medium findings: 0

const { isAgentLogin, sameLogin } = require('../../.github/scripts/agent-logins');
const { getAll, lockExpiries, ReadError, ERRORS, REPO, API } = require('../commander-read');

const BLUE = 'ABlueAI';
const CODEX = 'chatgpt-codex-connector[bot]';
const DEPENDABOT = 'dependabot[bot]';
const BASE = 'main';
const SHA = /^[0-9a-f]{40}$/;
const GREEN = new Set(['success', 'neutral', 'skipped']);
const HOLD_LABELS = Object.freeze(['needs-blue', 'hold', 'waits-for-merge', 'builds-ahead']);
const VERDICT = /^Review verdict: loop done on ([0-9a-f]{40}); open high or medium findings: (\d{1,3})[ \t]*$/gm;
const REVIEW = /^[#*_>\s]*(?:Run \d+:\s*)?Independent review \(Opus\)/i;
const SECOND = /^[#*_>\s]*Independent review \(Opus\), second review \d+ of 2 \(D-182\)/i;
const SECURITY = /^[#*_>\s]*Final security check/i;
const ASK = /^[#*_>\s]*@ABlueAI needs Blue:/i;
const QUOTA = /^\s*You have reached your Codex usage limits for code reviews/i;
const NO_ISSUES = /\b(?:didn['\u2019]t|did not) find any major issues\b|\bfound no major issues\b/i;
const CODEX_STATE = /<!-- codex-review-state:v1 (\{[^\n]*\}) -->/;
// AGENTS.md "Sensitive areas", the ones a path shows; the rest is the label's and the TLDR's to say.
const SENSITIVE_PATH = /^(?:\.github\/|\.claude\/|AGENTS\.md$|CLAUDE\.md$)/;

class Unread extends Error {}
const need = (ok, what) => { if (!ok) throw new Unread(what); };
const isStr = (v) => typeof v === 'string' && v !== '';
const isNum = (v) => Number.isInteger(v) && v > 0;
const list = (v, what) => { need(Array.isArray(v), what); return v; };
const time = (v, what) => { const t = isStr(v) ? Date.parse(v) : NaN; need(Number.isFinite(t), what); return t; };
const max = (all) => all.reduce((a, b) => Math.max(a, b), -Infinity);

const unavailable = (code) => {
  const c = ERRORS.includes(code) ? code : 'internal-error';
  return { ok: false, code: c, text: `merge list unavailable (${c})` };
};

/**
 * One PR, as the reader found it (every field is needed; a missing one fails the whole list):
 *   number, base, author, labels: [name], body, files: [path]
 *   head_sha, pushed_by   the latest commit, and the login that pushed it
 *   heads                 [{ sha, pushed_at, then }], newest first: the head, then each earlier head after
 *                         which only `main` was merged in. `then` says how the head after it was made:
 *                         'clean', 'conflict' (a conflict, in no sensitive file) or 'conflict_sensitive';
 *                         null for the first
 *   marked_ready_at       when it was last marked ready; null when it was opened ready
 *   ci                    { sha, required: [name], runs: [{ name, status, conclusion }], statuses: [{ state }] }
 *   comments              issue comments: [{ author, at, edited_at, editors, body }]; edited_at null when never
 *                         edited; editors: the logins that edited it, null when that could not be read
 *   reviews               [{ author, at, body }]
 *   threads               inline comment threads: [{ author, at, resolved, replies: [{ author, at }] }]
 *   reactions             on the PR itself: [{ author, content, at }]
 *
 * input:
 *   read_at, main_sha
 *   prs                   every open, non-draft PR from this repository
 *   codex_last_word_at    when Codex last posted a review, findings, a pass or a thumbs-up on any PR in
 *                         this repository, its usage-limit notices left out; null when it never has
 *   merges                { main_sha, with_main: [{ number, head_sha, clean }],
 *                           pairs: [{ a, b, a_sha, b_sha, clean }] }: AGENTS.md "Merge order"'s test-merges
 */
function compute(input) {
  try {
    const i = input || {};
    const now = time(i.read_at, 'when it was read');
    need(SHA.test(i.main_sha), 'main');
    const prs = list(i.prs, 'the PRs').map(checkShape).sort((a, b) => a.number - b.number);
    need(new Set(prs.map((p) => p.number)).size === prs.length, 'a PR is listed twice');
    need(i.codex_last_word_at !== undefined, 'when Codex last spoke');
    const m = readMerges(i.merges, i.main_sha, prs);
    const codexSpoke = max([i.codex_last_word_at === null ? -Infinity : time(i.codex_last_word_at, 'when Codex last spoke'),
      ...prs.map(codexLastWord)]);

    const ready = [];
    const notReady = [];
    for (const p of prs) {
      const why = reasons(p, { now, codexSpoke });
      if (!m.withMain.get(p.number)) why.push('it conflicts with main, which must be merged in first');
      if (why.length) notReady.push({ number: p.number, why });
      else ready.push(p);
    }
    const order = mergeOrder(ready, m);
    const needsMain = prs.filter((p) => !m.withMain.get(p.number)).map((p) => `#${p.number} needs a \`main\` merge`);
    const lines = [...ready.map((p) => `READY TO MERGE: #${p.number}`),
      ...notReady.map((p) => `NOT READY: #${p.number}: ${p.why.join('; ')}`)];
    const orderLine = [`Merge order: ${order.text}`, ...order.notes, ...needsMain].join('; ');
    return { ok: true, read_at: i.read_at, main_sha: i.main_sha, ready: ready.map((p) => p.number), not_ready: notReady,
      order: { chains: order.chains, any: order.any, line: orderLine }, lines,
      text: [ready.length ? null : 'Nothing is ready to merge.', ...lines, orderLine].filter(Boolean).join('\n') };
  } catch (e) {
    return unavailable(e instanceof Unread ? 'bad-response' : 'internal-error');
  }
}

/**
 * mergeList({ fetch, details }) -> the list
 *   fetch            a fetch the caller made (it adds the agent token); used for the list of open PRs only
 *   details(pulls)   gets GitHub's own rows of the open, non-draft PRs from this repository, and resolves the
 *                    `input` compute() takes; it throws commander-read.js's ReadError when a read fails
 */
async function mergeList(reader) {
  try {
    const open = await getAll(reader.fetch, `${API}/pulls?state=open`);
    need(open.every((p) => p && isNum(p.number) && typeof p.draft === 'boolean' && p.head && SHA.test(p.head.sha)), 'the list of PRs');
    // A fork whose repository was deleted has no head.repo, and is no PR from this repository.
    const mine = open.filter((p) => !p.draft && p.head.repo && p.head.repo.full_name === REPO);
    const input = await reader.details(mine);
    // What was read must be about exactly these PRs, on the heads the list named.
    const got = new Map(list(input && input.prs, 'the PRs').map((p) => [p && p.number, p && p.head_sha]));
    need(got.size === mine.length && mine.every((p) => got.get(p.number) === p.head.sha), 'the PRs changed while they were read');
    return compute(input);
  } catch (e) {
    if (e instanceof ReadError) return unavailable(e.code);
    return unavailable(e instanceof Unread ? 'bad-response' : 'internal-error');
  }
}

// ---------- what was read has the right shape, or the whole list is unavailable ----------

function checkShape(p) {
  need(p && isNum(p.number) && SHA.test(p.head_sha) && isStr(p.base) && isStr(p.author) && isStr(p.pushed_by) && typeof p.body === 'string', 'a PR');
  need(list(p.labels, 'labels').every(isStr) && list(p.files, 'files').length > 0 && p.files.every(isStr), 'a PR\'s labels or files');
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
  }
  for (const r of list(p.reviews, 'reviews')) { need(r && isStr(r.author) && typeof r.body === 'string', 'a review'); time(r.at, 'a review\'s time'); }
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
    withMain.set(r.number, r.clean);
  }
  need(prs.every((p) => withMain.has(p.number)), 'a test-merge with main is missing');
  const pairs = new Map();
  for (const r of list(m.pairs, 'the test-merges between PRs')) {
    need(r && typeof r.clean === 'boolean' && r.a !== r.b && heads.get(r.a) === r.a_sha && heads.get(r.b) === r.b_sha, 'a test-merge between two PRs');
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
  else if (dependabot && !sameLogin(p.pushed_by, DEPENDABOT) && !isAgentLogin(p.pushed_by)) no('not last pushed by Dependabot or an agent account');
  no(ciProblem(p));
  const held = HOLD_LABELS.filter((l) => p.labels.some((x) => x.toLowerCase() === l));
  if (held.length) no(`it carries the label ${held.join(' and ')}`);
  if (lockExpiries(p.body).some((t) => t > ctx.now)) no('a builder is working on it (runner lock)');
  no(verdictProblem(p, newestBy(p, REVIEW, SECOND), 'conflict_sensitive', 'the review loop'));
  no(codexProblem(p, ctx));
  if (openFindings(p)) no(`${openFindings(p)} of Codex's findings not answered`);
  const sensitive = dependabot || isSensitive(p);
  if (sensitive === null) no('its TLDR does not say whether it touches a sensitive area');
  else if (sensitive) no(verdictProblem(p, newestBy(p, SECURITY), 'conflict', 'the final security check'));
  // A Dependabot PR has no builder and no TLDR; its reviews and Codex's pass decide.
  if (!dependabot) no(tldrProblem(p));
  no(blueProblem(p));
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
// Lines inside a code fence or a quote are only quoted.
function unfenced(text) {
  let fenced = false;
  return text.split(/\r?\n/).filter((l) => {
    if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; return false; }
    return !fenced;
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
function verdictProblem(p, found, worst, what) {
  if (!found) return `${what}: none is posted`;
  if (!untouched(found.last)) return `${what}: its comment was edited by someone else, or its edit history could not be read`;
  if (found.edited) return `${what}: an earlier comment was edited after the latest one was posted`;
  const lines = [...unfenced(found.last.body).matchAll(VERDICT)];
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
    let r = null;
    try { r = JSON.parse(state[1]).code_review; } catch { /* unreadable: not a pass */ }
    if (r && isStr(r.status) && r.status !== 'completed') return { kind: 'progress' };
    if (r && r.has_any_findings === false && r.has_unresolved_findings === false && SHA.test(r.commit_sha)) return { kind: 'pass', names: (sha) => sha === r.commit_sha };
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
  // A thumbs-up counts from the change on (later merges of `main` keep it); a comment must name the latest head.
  const passes = [...thumbs(p).filter((t) => t > changeArrived(p)),
    ...comments.filter((x) => x.says.kind === 'pass' && x.says.names(p.head_sha) && untouched(x.c)).map((x) => x.at)];
  const pass = max(passes);
  // Anything Codex said after its pass that isn't a pass (findings, a review under way) takes it back.
  const against = max([...comments.filter((x) => ['other', 'progress'].includes(x.says.kind)).map((x) => x.at),
    ...p.reviews.filter((r) => isCodex(r) && !NO_ISSUES.test(r.body)).map((r) => time(r.at, 'a review\'s time')),
    ...p.threads.filter(isCodex).map((t) => time(t.at, 'an inline comment\'s time'))]);
  if (pass > -Infinity && pass > against) return null;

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
// true, false, or null when nothing says. Any one sign is enough for true.
function isSensitive(p) {
  if (p.labels.some((l) => l.toLowerCase() === 'sensitive') || p.files.some((f) => SENSITIVE_PATH.test(f))) return true;
  const said = tldrLine(p, 'Sensitive');
  if (!said) return null;
  return !/^(?:no|none)\b/i.test(said);
}
function tldrProblem(p) {
  if (!/^##\s*(?:Pictures|TLDR)\b/.test(opening(p.body)) || !/^## TLDR\b/m.test(p.body)) return 'it has no TLDR at its top';
  const said = tldrLine(p, 'Ready to merge');
  if (said === null) return 'its TLDR has no "Ready to merge" line';
  return /^(?:yes\b|READY TO MERGE\b)/i.test(said) && !/\bNOT READY\b/i.test(said) ? null : 'its TLDR does not say READY TO MERGE';
}

function blueProblem(p) {
  const blues = p.comments.filter((c) => sameLogin(c.author, BLUE));
  // "Only a comment by ABlueAI that no one else has edited counts as his answer."
  const answered = max(blues.filter(untouched).map((c) => time(c.at, 'a comment\'s time')));
  const asked = p.comments.some((c) => isAgentLogin(c.author) && ASK.test(opening(c.body)) && time(c.at, 'a comment\'s time') >= answered);
  if (asked) return 'a question to Blue is open';
  // His words are never interpreted. One he wrote after the change and after its newest review may ask
  // for something, so a person reads it first; a push or a review after it shows someone did.
  const last = max(blues.map(touched));
  const reviews = p.comments.filter((c) => isAgentLogin(c.author) && (REVIEW.test(opening(c.body)) || SECURITY.test(opening(c.body)))).map((c) => time(c.at, 'a comment\'s time'));
  return last > Math.max(changeArrived(p), max(reviews)) ? 'Blue wrote on it after its latest change and review' : null;
}

// ---------- AGENTS.md "Merge order": the line ----------

// Among the ready PRs, a pair that conflicts is ordered: the lower number first, and a Dependabot PR
// after any other. Every other PR is "any order".
function mergeOrder(ready, m) {
  const rank = (p) => (sameLogin(p.author, DEPENDABOT) ? 1 : 0);
  const sorted = [...ready].sort((a, b) => rank(a) - rank(b) || a.number - b.number);
  const against = new Map(sorted.map((p) => [p.number, []]));
  const notes = [];
  sorted.forEach((b, n) => {
    const before = [];
    for (const a of sorted.slice(0, n)) {
      const clean = m.pairs.get(pairKey(a.number, b.number));
      need(typeof clean === 'boolean', 'a test-merge between two ready PRs is missing');
      if (clean) continue;
      before.push(a.number);
      against.get(a.number).push(b.number);
      against.get(b.number).push(a.number);
    }
    if (before.length) notes.push(`#${b.number} needs a conflict fix after ${before.map((x) => `#${x}`).join(' and ')}`);
  });
  const chains = [];
  const seen = new Set();
  for (const p of sorted) {
    if (seen.has(p.number) || !against.get(p.number).length) continue;
    const group = new Set([p.number]);
    for (const x of group) for (const y of against.get(x)) group.add(y); // a Set's loop reaches what is added to it
    for (const x of group) seen.add(x);
    chains.push(sorted.filter((q) => group.has(q.number)).map((q) => q.number));
  }
  const any = sorted.filter((p) => !seen.has(p.number)).map((p) => p.number);
  const chainText = chains.map((c) => c.map((x) => `#${x}`).join(', then ')).join('; ') || 'none';
  return { chains, any, notes, text: `${chainText}; any order: ${any.map((x) => `#${x}`).join(', ') || 'none'}` };
}

module.exports = { mergeList, compute, HOLD_LABELS };
