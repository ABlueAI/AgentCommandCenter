'use strict';
// Run: node app/composer/merge-list.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): the READY TO MERGE list follows AGENTS.md's rules, one
// fixture per rule, and a failed or partial read is "merge list unavailable (<code>)", never a list.

const { mergeList, compute, HOLD_LABELS } = require('./merge-list.js');
const { ReadError, REPO, ERRORS } = require('../commander-read.js');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + (got === undefined ? '' : ' | got ' + JSON.stringify(got)) + '\n'); failed++; }
}

const AGENT = 'ABlueAgent', BLUE = 'ABlueAI', CODEX = 'chatgpt-codex-connector[bot]', DEPENDABOT = 'dependabot[bot]';
const MAIN = 'f'.repeat(40);
const sha = (n) => String(n).padStart(2, '0').repeat(20); // a digit-only head for PR n
const OLD = 'a'.repeat(40), OLDER = 'b'.repeat(40);
const at = (min) => new Date(Date.parse('2026-12-28T00:00:00Z') + min * 60000).toISOString();
const verdict = (head, open = 0) => `Review verdict: loop done on ${head}; open high or medium findings: ${open}`;
const said = (author, min, body, o) => ({ author, at: at(min), edited_at: null, editors: [], body, ...o });
const review = (head, min = 20, open = 0, o) => said(AGENT, min, `## Independent review (Opus): run 2 of 5\n\n${verdict(head, open)}\n`, o);
const second = (head, min = 50, open = 0, o) => said(AGENT, min, `## Independent review (Opus), second review 1 of 2 (D-182)\n\n${verdict(head, open)}\n`, o);
const security = (head, min = 30, open = 0, o) => said(AGENT, min, `## Final security check (D-156), run 1 of 2\n\n${verdict(head, open)}\n`, o);
// The notice's and the summary's words are Codex's real ones (#286 and #988), the summary cut to its state line.
const notice = (min, o) => said(CODEX, min, 'You have reached your Codex usage limits for code reviews. You can see your limits in the dashboard.', o);
const summary = (head, min, o = {}) => said(CODEX, min, `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({
  code_review: { commit_sha: head, has_any_findings: !!o.any, has_unresolved_findings: !!o.any, status: o.status || 'completed' },
  security_review: { commit_sha: null, has_any_findings: null, has_unresolved_findings: null, status: null } })} -->\n\nCodex Review Summary`, o.edited ? { edited_at: at(o.edited), editors: [CODEX] } : {});
const thumb = (min) => ({ author: CODEX, content: '+1', at: at(min) });
const body = (ready = 'yes: READY TO MERGE', sensitive = 'no') => `## TLDR\n\n**Summary:** x\n\n- **Ready to merge:** ${ready}\n- **Sensitive:** ${sensitive}\n`;

// A PR that meets every rule: pushed at minute 10, reviewed at 20, marked ready at 35, Codex's thumbs-up at 40.
function pr(number, o = {}) {
  const head = sha(number);
  return { number, base: 'main', author: AGENT, labels: [], body: body(), files: ['app/x.js'], head_sha: head, pushed_by: AGENT,
    heads: [{ sha: head, pushed_at: at(10), then: null }], marked_ready_at: at(35),
    ci: { sha: head, required: ['App tests'], runs: [{ name: 'App tests', status: 'completed', conclusion: 'success' }, { name: 'Extra', status: 'completed', conclusion: 'skipped' }], statuses: [] },
    comments: [review(head)], reviews: [], threads: [], reactions: [thumb(40)], ...o };
}
// Every test-merge clean, apart from the PRs in `main` and the pairs in `conflicts`.
function merges(prs, { main = [], conflicts = [] } = {}) {
  const pairs = [];
  prs.forEach((a, i) => prs.slice(i + 1).forEach((b) => pairs.push({ a: a.number, b: b.number, a_sha: a.head_sha, b_sha: b.head_sha,
    clean: !conflicts.some(([x, y]) => (x === a.number && y === b.number) || (x === b.number && y === a.number)) })));
  return { main_sha: MAIN, with_main: prs.map((p) => ({ number: p.number, head_sha: p.head_sha, clean: !main.includes(p.number) })), pairs };
}
const input = (prs, o = {}) => ({ read_at: at(100), main_sha: MAIN, prs, codex_last_word_at: null, merges: merges(prs, o), ...(o.over || {}) });
const run = (...prs) => compute(input(prs));

function isReady(label, p) { const r = run(p); assert(r.ok && r.ready.length === 1 && !r.not_ready.length, label, r); }
// Off the list for exactly this one reason.
function isNot(label, p, why, over) {
  const r = compute(input([p], { over }));
  assert(r.ok && !r.ready.length && r.not_ready.length === 1 && r.not_ready[0].why.length === 1 && why.test(r.not_ready[0].why[0]), label, r);
}
const H = sha(1);
const withRun = (o) => ({ ci: { ...pr(1).ci, runs: [{ name: 'App tests', status: 'completed', conclusion: 'success', ...o }] } });

// ---------- the plain case ----------
{
  const r = run(pr(1));
  assert(r.ok && r.text === 'READY TO MERGE: #1\nMerge order: none; any order: #1', 'a PR that meets every rule is listed', r);
  assert(r.main_sha === MAIN && r.read_at === at(100), 'the list says which main it was read on, and when');
  const none = compute(input([]));
  assert(none.ok && none.text === 'Nothing is ready to merge.\nMerge order: none; any order: none', 'no open PR at all is said in words', none);
}

// ---------- step 5, one fixture per rule ----------
isNot('CI still running', pr(1, withRun({ status: 'in_progress', conclusion: null })), /CI is still running/);
isNot('CI failed', pr(1, withRun({ conclusion: 'failure' })), /CI failed/);
isNot('a cancelled check is not green', pr(1, withRun({ conclusion: 'cancelled' })), /CI failed/);
isNot('a required check that was skipped', pr(1, withRun({ conclusion: 'skipped' })), /required check has not passed/);
isNot('no check has run', pr(1, { ci: { ...pr(1).ci, runs: [] } }), /required check has not passed/);
isNot('a failed commit status', pr(1, { ci: { ...pr(1).ci, statuses: [{ state: 'failure' }] } }), /CI failed/);
isNot('a PR that does not target main', pr(1, { base: 'claude/other' }), /does not target main/);
isNot('opened as ABlueAI', pr(1, { author: BLUE }), /as ABlueAI/);
isNot('last pushed as ABlueAI, whatever the case', pr(1, { pushed_by: 'ablueai' }), /as ABlueAI/);
isNot('opened by a stranger', pr(1, { author: 'someone' }), /agent account/);
for (const l of HOLD_LABELS) isNot(`the label ${l}`, pr(1, { labels: [l] }), new RegExp(l));
isNot('a live runner lock', pr(1, { body: `${body()}\n<!-- runner-lock: expires=2026-12-28T05:00Z -->` }), /runner lock/);
isReady('an expired runner lock holds nothing', pr(1, { body: `${body()}\n<!-- runner-lock: expires=2026-12-28T00:30Z -->` }));

// ---------- the review loop ----------
isNot('no review', pr(1, { comments: [] }), /review loop: none is posted/);
isNot('a review with a finding open', pr(1, { comments: [review(H, 20, 2)] }), /2 high or medium/);
isNot('a newer review with a finding open', pr(1, { comments: [review(H, 20), review(H, 25, 1)] }), /1 high or medium/);
isNot('a review with no verdict line', pr(1, { comments: [said(AGENT, 20, '## Independent review (Opus)\n\nLooks good, no findings.')] }), /no single verdict line/);
isNot('a verdict line only quoted in a code block', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n\n\`\`\`\n${verdict(H)}\n\`\`\``)] }), /no single verdict line/);
isNot('a review of an earlier head', pr(1, { comments: [review(OLD)] }), /earlier head/);
isNot('a review by a stranger', pr(1, { comments: [{ ...review(H), author: 'someone' }] }), /none is posted/);
isNot('a review someone else edited', pr(1, { comments: [review(H, 20, 0, { edited_at: at(21), editors: ['someone'] })] }), /edited by someone else/);
isNot('a review whose edit history could not be read', pr(1, { comments: [review(H, 20, 0, { editors: null })] }), /edit history/);
isNot('an older review edited after the latest', pr(1, { comments: [review(H, 15, 0, { edited_at: at(30), editors: [AGENT] }), review(H, 20)] }), /edited after the latest/);
const merged = (then) => ({ heads: [{ sha: H, pushed_at: at(60), then: null }, { sha: OLD, pushed_at: at(10), then }] });
isReady('a review and a thumbs-up from before a merge of main still count', pr(1, { ...merged('conflict'), comments: [review(OLD)] }));

// ---------- hard rule 9: Codex's pass ----------
isNot('no Codex pass', pr(1, { reactions: [] }), /no Codex pass/);
isNot('a thumbs-up from before the change', pr(1, { reactions: [thumb(5)] }), /no Codex pass/);
isNot('a thumbs-up by another account', pr(1, { reactions: [{ ...thumb(40), author: AGENT }] }), /no Codex pass/);
isNot('another reaction of Codex\'s', pr(1, { reactions: [{ ...thumb(40), content: 'eyes' }] }), /no Codex pass/);
const onlyComment = (c, o) => pr(1, { reactions: [], comments: [review(H), c], ...o });
isReady('Codex\'s summary, clean on the latest head', onlyComment(summary(H, 5, { edited: 40 })));
isNot('Codex\'s summary, clean on an earlier head', onlyComment(summary(OLD, 40)), /no Codex pass/);
isNot('Codex\'s summary with findings', onlyComment(summary(H, 40, { any: true })), /no Codex pass/);
isNot('Codex\'s summary of a review still running', onlyComment(summary(H, 40, { status: 'in_progress' })), /no Codex pass/);
isReady('Codex\'s comment naming the latest head', onlyComment(said(CODEX, 40, `Codex Review: Didn't find any major issues.\n\n**Reviewed commit:** \`${H.slice(0, 10)}\``)));
isNot('Codex\'s comment naming no head', onlyComment(said(CODEX, 40, 'Codex Review: Didn\'t find any major issues.')), /no Codex pass/);
isNot('the same words by an agent', onlyComment(said(AGENT, 40, `Didn't find any major issues on ${H}`)), /no Codex pass/);
isNot('Codex\'s pass edited by someone else', onlyComment({ ...summary(H, 40), edited_at: at(41), editors: [CODEX, 'someone'] }), /no Codex pass/);
isNot('Codex reviewed again after its pass', pr(1, { reviews: [{ author: CODEX, at: at(45), body: 'Here are some suggestions.' }] }), /no Codex pass/);
isNot('Codex started another review after its pass', pr(1, { comments: [review(H), summary(H, 30, { edited: 45, status: 'in_progress' })] }), /no Codex pass/);
const finding = (o) => ({ threads: [{ author: CODEX, at: at(30), resolved: false, replies: [], ...o }] });
isNot('a Codex finding nobody answered', pr(1, finding()), /1 of Codex's findings not answered/);
isNot('a Codex finding only a stranger answered', pr(1, finding({ replies: [{ author: 'someone', at: at(31) }] })), /not answered/);
isReady('a Codex finding an agent answered', pr(1, finding({ replies: [{ author: AGENT, at: at(31) }] })));
isReady('a Codex finding that was resolved', pr(1, finding({ resolved: true })));

// ---------- Codex's quota exhausted (D-091) needs the second review (D-182) ----------
const out = (extra, o) => pr(1, { reactions: [], comments: [review(H), notice(40), ...extra], ...o });
isReady('quota out, second review passed', out([second(H)]));
isReady('quota out, with Codex\'s own "failed" summary beside its notice', out([summary(H, 40, { any: true, status: 'failed' }), second(H)]));
isNot('quota out, no second review', out([]), /second review is needed \(D-182\): none is posted/);
isNot('quota out, second review with a finding', out([second(H, 50, 1)]), /D-182\): 1 high or medium/);
isNot('quota out, second review of an earlier head', out([second(OLD)]), /D-182\): it is for an earlier head/);
isNot('a second review does not stand in for Codex while its quota is fine', pr(1, { reactions: [], comments: [review(H), second(H)] }), /no Codex pass/);
isNot('a notice from before it was last marked ready', out([second(H)], { marked_ready_at: at(45) }), /no Codex pass/);
isNot('a notice from before the change', out([second(H)], { comments: [review(H), notice(5), second(H)], marked_ready_at: null }), /no Codex pass/);
isNot('a notice someone edited', pr(1, { reactions: [], comments: [review(H), notice(40, { edited_at: at(41), editors: ['someone'] }), second(H)] }), /no Codex pass/);
isNot('the quota is back: Codex spoke elsewhere in the repository since', out([second(H)]), /no Codex pass/, { codex_last_word_at: at(41) });
{
  const r = run(out([second(H)]), pr(2, { reactions: [thumb(41)] }));
  assert(r.ok && r.ready.join() === '2' && /no Codex pass/.test(r.not_ready[0].why[0]), 'the quota is back: Codex passed another PR in the list since', r);
}
isReady('quota out, second review kept through a clean merge of main', out([second(OLD)], merged('clean')));
isNot('quota out, second review not kept through a conflict', out([second(OLD)], merged('conflict')), /D-182\): it is for an earlier head/);

// ---------- the final security check on a sensitive PR ----------
const sens = (extra, o) => pr(1, { labels: ['sensitive'], comments: [review(H), ...extra], ...o });
isReady('sensitive, with its final security check', sens([security(H)]));
isNot('sensitive by its label, no check', sens([]), /final security check: none/);
isNot('sensitive by its TLDR, no check', pr(1, { body: body(undefined, 'yes (process control)') }), /final security check: none/);
isNot('sensitive by a file, whatever its TLDR says', pr(1, { files: ['.github/workflows/ci.yml'] }), /final security check: none/);
isNot('its TLDR does not say', pr(1, { body: '## TLDR\n\n- **Ready to merge:** yes\n' }), /does not say whether it touches/);
isNot('a check with a finding open', sens([security(H, 30, 1)]), /final security check: 1 high/);
isReady('a check kept through a conflict in no sensitive file', sens([security(OLD)], merged('conflict')));
isNot('a check not kept through a conflict in a sensitive file', sens([security(OLD)], merged('conflict_sensitive')), /final security check: it is for an earlier head/);

// ---------- the TLDR ----------
isNot('the TLDR says no', pr(1, { body: body('no (waits for CI)') }), /does not say READY TO MERGE/);
isNot('the TLDR says NOT READY', pr(1, { body: body('`NOT READY: no Codex pass`') }), /does not say READY TO MERGE/);
isNot('the TLDR says yes and NOT READY', pr(1, { body: body('yes, but NOT READY: no Codex pass') }), /does not say READY TO MERGE/);
isNot('no "Ready to merge" line', pr(1, { body: '## TLDR\n\n- **Sensitive:** no\n' }), /no "Ready to merge" line/);
isReady('READY TO MERGE in code marks', pr(1, { body: body('`READY TO MERGE` on 0101010') }));

// ---------- Blue ----------
const ask = said(AGENT, 25, '@ABlueAI needs Blue: may I?');
isNot('an open question to Blue', pr(1, { comments: [review(H), ask] }), /question to Blue is open/);
isReady('a question Blue answered, with a review after his answer', pr(1, { comments: [ask, said(BLUE, 26, 'yes'), review(H, 30)] }));
isNot('an answer someone else edited does not count', pr(1, { comments: [ask, said(BLUE, 26, 'yes', { edited_at: at(27), editors: ['someone'] }), review(H, 30)] }), /question to Blue is open/);
isNot('Blue wrote after the latest review', pr(1, { comments: [review(H), said(BLUE, 45, 'Hold this PR until this is fixed')] }), /Blue wrote on it/);

// ---------- Dependabot ----------
const bot = (o) => pr(1, { author: DEPENDABOT, pushed_by: DEPENDABOT, body: 'Bumps x.', files: ['app/package.json'], comments: [review(H), security(H)], ...o });
isReady('a Dependabot PR needs no TLDR, but its reviews and Codex\'s pass', bot());
isNot('a Dependabot PR always needs the security check', bot({ comments: [review(H)] }), /final security check: none/);

// ---------- merge order ----------
{
  const all = [pr(4), pr(2), pr(3), pr(1)];
  const line = (o, prs = all) => compute(input(prs, o)).order.line;
  assert(line() === 'Merge order: none; any order: #1, #2, #3, #4', 'no conflict: any order', line());
  assert(line({ conflicts: [[4, 2]] }) === 'Merge order: #2, then #4; any order: #1, #3; #4 needs a conflict fix after #2', 'a pair that conflicts: the lower number first, with the note', line({ conflicts: [[4, 2]] }));
  assert(line({ conflicts: [[1, 2], [3, 4]] }).startsWith('Merge order: #1, then #2; #3, then #4; any order: none'), 'two pairs', line({ conflicts: [[1, 2], [3, 4]] }));
  assert(line({ conflicts: [[1, 4], [4, 3]] }).startsWith('Merge order: #1, then #3, then #4; any order: #2'), 'three that hang together', line({ conflicts: [[1, 4], [4, 3]] }));
  const r = compute(input(all, { main: [3] }));
  assert(r.ready.join() === '1,2,4' && /conflicts with main/.test(r.not_ready[0].why[0]) && r.order.line.endsWith('#3 needs a `main` merge'), 'a conflict with main is off the list, with the note', r);
  const d = line({ conflicts: [[1, 2]] }, [bot(), pr(2)]);
  assert(d === 'Merge order: #2, then #1; any order: none; #1 needs a conflict fix after #2', 'a Dependabot PR goes after the PR it conflicts with', d);
  const off = compute(input([pr(1), pr(2, { labels: ['hold'] })], { conflicts: [[1, 2]] }));
  assert(off.ready.join() === '1' && off.order.line === 'Merge order: none; any order: #1', 'a PR that is not ready orders nothing', off);
}

// ---------- a partial read is never a list ----------
const noList = (r, code) => r.ok === false && r.code === code && r.text === `merge list unavailable (${code})` && Object.keys(r).sort().join() === 'code,ok,text';
{
  // Each field of one PR left out in turn, beside a PR that is fine.
  for (const k of Object.keys(pr(1))) {
    const p = pr(1); delete p[k];
    const i = input([pr(1), pr(2)]); i.prs[0] = p;
    const r = compute(i);
    assert(noList(r, 'bad-response'), `without ${k}: unavailable`, r);
  }
  for (const k of ['read_at', 'main_sha', 'prs', 'codex_last_word_at', 'merges']) {
    const i = input([pr(1)]); delete i[k];
    assert(noList(compute(i), 'bad-response'), `without ${k} of the read itself: unavailable`, compute(i));
  }
  const bad = (label, change) => { const i = input([pr(1), pr(2)]); change(i); const r = compute(i); assert(noList(r, 'bad-response'), label, r); };
  bad('a test-merge between two ready PRs missing', (i) => { i.merges.pairs = []; });
  bad('a test-merge with main missing', (i) => { i.merges.with_main.pop(); });
  bad('test-merges for another main', (i) => { i.merges.main_sha = OLD; });
  bad('a test-merge of another head', (i) => { i.merges.pairs[0].b_sha = OLDER; });
  bad('CI of another head', (i) => { i.prs[0].ci.sha = OLD; });
  bad('a comment whose time cannot be read', (i) => { i.prs[0].comments[0].at = 'soon'; });
  bad('a PR given twice', (i) => { i.prs[1] = pr(1); });
  assert(noList(compute(null), 'bad-response'), 'nothing read at all', compute(null));
}

// ---------- the reader ----------
const row = (p, o) => ({ number: p.number, draft: false, head: { sha: p.head_sha, repo: { full_name: REPO } }, ...o });
const answers = (pages) => { const urls = []; const f = async (url) => { urls.push(url); const page = Number(/[?&]page=(\d+)/.exec(url)[1]); return { ok: true, status: 200, json: async () => pages[page - 1] || [] }; }; f.urls = urls; return f; };
(async () => {
  {
    const prs = [pr(1), pr(2)];
    const strangers = Array.from({ length: 99 }, (_, n) => row(pr(50), { number: 100 + n, draft: true }));
    const fork = row(pr(3), { head: { sha: sha(3), repo: { full_name: 'someone/fork' } } });
    const gone = row(pr(4), { head: { sha: sha(4), repo: null } });
    const fetch = answers([[...strangers, row(prs[0])], [fork, gone, row(prs[1])]]);
    let asked = null;
    const r = await mergeList({ fetch, details: async (rows) => { asked = rows.map((x) => x.number); return input(prs); } });
    assert(r.ok && r.ready.join() === '1,2' && fetch.urls.length === 2, 'every page of open PRs is read', r);
    assert(asked.join() === '1,2', 'drafts and forks are left out before anything else is read', asked);
  }
  const list1 = () => answers([[row(pr(1))]]);
  for (const code of ERRORS) {
    const r = await mergeList({ fetch: list1(), details: async () => { throw new ReadError(code, 0); } });
    assert(noList(r, code), `a failed read: ${code}`, r);
  }
  const limited = await mergeList({ fetch: async () => ({ ok: false, status: 429, headers: { get: () => null } }), details: async () => input([]) });
  assert(noList(limited, 'rate-limited'), 'a rate limit on the list of PRs', limited);
  const thrown = await mergeList({ fetch: list1(), details: async () => { throw new Error('secret words'); } });
  assert(noList(thrown, 'internal-error'), 'any other fault, with none of its words', thrown);
  const missing = await mergeList({ fetch: list1(), details: async () => input([]) });
  assert(noList(missing, 'bad-response'), 'a PR on the list that was not read', missing);
  const moved = await mergeList({ fetch: answers([[row(pr(1), { head: { sha: OLD, repo: { full_name: REPO } } })]]), details: async () => input([pr(1)]) });
  assert(noList(moved, 'bad-response'), 'a PR pushed to while it was read', moved);
  const empty = await mergeList({ fetch: list1(), details: async () => undefined });
  assert(noList(empty, 'bad-response'), 'a reader that gives nothing', empty);

  // Text written by people never reaches the list.
  const loud = run(pr(1, { body: body('LEAK'), labels: ['hold', 'LEAK'], comments: [said(AGENT, 20, '## Independent review (Opus) LEAK')] }));
  assert(loud.ok && !JSON.stringify(loud).includes('LEAK'), 'no outside words in the list', loud);

  process.stdout.write(`\nmerge-list: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})();
