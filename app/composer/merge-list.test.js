'use strict';
// Run: node app/composer/merge-list.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): the READY TO MERGE list follows AGENTS.md's rules, one
// fixture per rule, and a failed or partial read is "merge list unavailable (<code>)", never a list.

const { mergeList: listOf, compute, HOLD_LABELS } = require('./merge-list.js');
const { ReadError, REPO, ERRORS } = require('../commander-read.js');
const mergeList = (reader) => listOf({ repo: REPO, ...reader });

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
// Beside a thumbs-up Codex keeps its summary of the head it reviewed, as on every real PR; a test that gives its own comment by Codex gets only that.
function pr(number, o = {}) {
  const head = sha(number);
  const p = { number, state: 'open', draft: false, base: 'main', branch: 'claude/x', author: AGENT, labels: [], body: body(), files: [{ path: 'app/x.js', previous: null }], head_sha: head, pushed_by: AGENT,
    heads: [{ sha: head, pushed_at: at(10), then: null }], marked_ready_at: at(35),
    ci: { sha: head, required: ['App tests'], runs: [{ name: 'App tests', status: 'completed', conclusion: 'success' }, { name: 'Extra', status: 'completed', conclusion: 'skipped' }], statuses: [] },
    comments: [review(head)], reviews: [], threads: [], reactions: [thumb(40)], ...o };
  const up = p.reactions.find((r) => r.author === CODEX && r.content === '+1');
  if (!up || o.noSummary || p.comments.some((c) => c.author === CODEX)) return p;
  const reviewed = p.heads.find((h) => h.pushed_at <= up.at);
  return { ...p, comments: [...p.comments, summary(reviewed ? reviewed.sha : OLD, Math.round((Date.parse(up.at) - Date.parse(at(0))) / 60000))] };
}
// Every test-merge clean, apart from the PRs in `main` and the pairs in `conflicts`.
function merges(prs, { main = [], conflicts = [] } = {}) {
  const pairs = [];
  prs.forEach((a, i) => prs.slice(i + 1).forEach((b) => pairs.push({ a: a.number, b: b.number, a_sha: a.head_sha, b_sha: b.head_sha,
    clean: !conflicts.some(([x, y]) => (x === a.number && y === b.number) || (x === b.number && y === a.number)) })));
  return { main_sha: MAIN, with_main: prs.map((p) => ({ number: p.number, head_sha: p.head_sha, clean: !main.includes(p.number) })), pairs };
}
const input = (prs, o = {}) => ({ repo: REPO, read_at: at(100), main_sha: MAIN, prs, codex_last_word_at: null, blue_elsewhere: [], merges: merges(prs, o), ...(o.over || {}) });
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
isNot('last pushed by a stranger', pr(1, { pushed_by: 'someone' }), /agent account/);
isNot('it changes no files', pr(1, { files: [] }), /changes no files/);
isNot('opened by a stranger', pr(1, { author: 'someone' }), /agent account/);
assert(HOLD_LABELS.join() === 'needs-blue,hold,waits-for-merge,builds-ahead', 'the labels that hold a PR');
for (const l of HOLD_LABELS) isNot(`the label ${l}`, pr(1, { labels: [l] }), new RegExp(l));
isNot('a live runner lock', pr(1, { body: `${body()}\n<!-- runner-lock: expires=2026-12-28T05:00Z -->` }), /runner lock/);
isNot('a runner lock that cannot be read', pr(1, { body: `${body()}\n<!-- runner-lock: expires=2026-12-28T05:00:00.000Z -->` }), /runner lock could not be read/);
isReady('an expired runner lock holds nothing', pr(1, { body: `${body()}\n<!-- runner-lock: expires=2026-12-28T00:30Z -->` }));

// ---------- the review loop ----------
isNot('no review', pr(1, { comments: [] }), /review loop: none is posted/);
isNot('a review with a finding open', pr(1, { comments: [review(H, 20, 2)] }), /2 high or medium/);
isNot('a newer review with a finding open', pr(1, { comments: [review(H, 20), review(H, 25, 1)] }), /1 high or medium/);
isNot('a review with no verdict line', pr(1, { comments: [said(AGENT, 20, '## Independent review (Opus)\n\nLooks good, no findings.')] }), /no single verdict line/);
isNot('a verdict line only quoted in a code block', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n\n\`\`\`\n${verdict(H)}\n\`\`\``)] }), /no single verdict line/);
isNot('two verdict lines', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n${verdict(H)}\n${verdict(H, 2)}`)] }), /no single verdict line/);
isNot('a verdict line in a fence that holds a shorter fence', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n\`\`\`\`\n\`\`\`\n${verdict(H)}\n\`\`\`\n\`\`\`\``)] }), /no single verdict line/);
isNot('a verdict line in an HTML comment', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n<!--\n${verdict(H)}\n-->`)] }), /no single verdict line/);
isReady('a verdict line after an unclosed HTML comment', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\nA quoted \`<!--\` here.\n${verdict(H)}`)] }));
isReady('a verdict line after a fence on one line', pr(1, { comments: [said(AGENT, 20, `## Independent review (Opus)\n\`\`\`x\`\`\`\n${verdict(H)}`)] }));
const byline = '\nRun by: Mako worker E (https://claude.ai/code/session_01Abc)';
isNot('a Codex PR\'s review without its "Run by:" line', pr(1, { branch: 'codex/x' }), /no "Run by:" line/);
isReady('a Codex PR\'s review with it', pr(1, { branch: 'codex/x', comments: [said(AGENT, 20, `${review(H).body}${byline}`)] }));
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
const half = (security_review) => { const c = summary(H, 40); return { ...c, body: c.body.replace(/"security_review":\{[^}]*\}/, `"security_review":${JSON.stringify(security_review)}`) }; };
isNot('Codex\'s summary, clean but for its security review', onlyComment(half({ status: 'completed', has_any_findings: true, has_unresolved_findings: true })), /no Codex pass/);
isNot('Codex\'s summary with its security review still running', onlyComment(half({ status: 'in_progress', has_any_findings: null, has_unresolved_findings: null })), /no Codex pass/);
isNot('Codex\'s summary with no status', onlyComment({ ...summary(H, 40), body: summary(H, 40).body.replace('"completed"', 'null') }), /no Codex pass/);
isNot('a second review with a finding still open once Codex passed', pr(1, { comments: [review(H), second(H, 50, 1)], reactions: [thumb(60)] }), /second review: 1 high/);
isReady('Codex\'s comment naming the latest head', onlyComment(said(CODEX, 40, `Codex Review: Didn't find any major issues.\n\n**Reviewed commit:** \`${H.slice(0, 10)}\``)));
isNot('Codex\'s comment naming no head', onlyComment(said(CODEX, 40, 'Codex Review: Didn\'t find any major issues.')), /no Codex pass/);
isNot('the same words by an agent', onlyComment(said(AGENT, 40, `Didn't find any major issues on ${H}`)), /no Codex pass/);
isNot('Codex\'s pass edited by someone else', onlyComment({ ...summary(H, 40), edited_at: at(41), editors: [CODEX, 'someone'] }), /no Codex pass/);
isNot('Codex reviewed again after its pass', pr(1, { reviews: [{ author: CODEX, at: at(45), body: 'Here are some suggestions.', state: 'COMMENTED' }] }), /no Codex pass/);
isNot('Codex started another review after its pass', pr(1, { comments: [review(H), summary(H, 30, { edited: 45, status: 'in_progress' })] }), /no Codex pass/);
// A thumbs-up names no head. Codex's own comment says which one it reviewed.
const late = (c, o) => pr(1, { heads: [{ sha: H, pushed_at: at(38), then: null }], comments: [review(H), ...c], ...o });
isNot('a thumbs-up for an earlier head that came after the change was pushed', late([summary(OLD, 5, { edited: 39 })]), /no Codex pass/);
isNot('the same, with the review of the new head already running', late([summary(H, 5, { edited: 39, status: 'in_progress' })]), /no Codex pass/);
isNot('the same, after findings on the new head', late([summary(H, 5, { edited: 39, any: true })]), /no Codex pass/);
isNot('a thumbs-up with no comment that says what Codex reviewed', late([], { noSummary: true }), /no Codex pass/);
isNot('a thumbs-up beside a comment someone else edited', late([{ ...summary(H, 39), edited_at: at(39), editors: ['someone'] }]), /no Codex pass/);
isNot('a thumbs-up when Codex\'s newest word is about an earlier head', pr(1, { ...merged('clean'), comments: [review(OLD), summary(OLD, 30), summary(OLDER, 39)] }), /no Codex pass/);
isNot('a thumbs-up when two comments of the same second differ', pr(1, { ...merged('clean'), comments: [review(OLD), summary(OLD, 39), summary(OLDER, 39)] }), /no Codex pass/);
isReady('a thumbs-up beside Codex\'s summary of the head before a merge of main', pr(1, { ...merged('clean'), comments: [review(OLD), summary(OLD, 5, { edited: 39 })] }));
isNot('a thumbs-up older than the change, beside a summary that names it', pr(1, { ...merged('clean'), comments: [review(OLD), summary(OLD, 30)], reactions: [thumb(5)] }), /no Codex pass/);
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
for (const h of [': delta f4e545e3..62ced0b8, and final security check 4', ', run 2 of 5 (delta: fixes for Codex and final security check 2)']) {
  isNot(`a check named only in a review's heading: "${h}"`, pr(1, { labels: ['sensitive'], comments: [said(AGENT, 20, `## Independent review (Opus)${h}\n\n${verdict(H)}\n`)] }), /final security check: none/);
}
isNot('sensitive by its label, no check', sens([]), /final security check: none/);
isNot('sensitive by its TLDR, no check', pr(1, { body: body(undefined, 'yes (process control)') }), /final security check: none/);
for (const f of ['.github/workflows/ci.yml', '.claude/settings.json', 'AGENTS.md', 'CLAUDE.md', 'app/process-tree.js', 'app/pty-env.js']) {
  isNot(`sensitive by its file ${f}, whatever its TLDR says`, pr(1, { files: [{ path: f, previous: null }] }), /final security check: none/);
}
isNot('sensitive by a file moved out of .claude/', pr(1, { files: [{ path: 'docs/x.js', previous: '.claude/hooks/x.js' }] }), /final security check: none/);
isNot('a TLDR that says "no" and then something else', pr(1, { body: body(undefined, 'No new listeners, but changes process killing') }), /final security check: none/);
isNot('a "no" that a comma takes back', pr(1, { body: body(undefined, 'no, but it changes process killing') }), /final security check: none/);
isReady('a "no" with its reason', pr(1, { body: body(undefined, 'no (renderer display only)') }));
isNot('a check nobody asked for, with a finding open', pr(1, { comments: [review(H), security(H, 30, 1)] }), /final security check: 1 high/);
{
  const heads = (then) => [{ sha: H, pushed_at: at(60), then: null }, { sha: OLD, pushed_at: at(30), then }, { sha: OLDER, pushed_at: at(10), then: 'clean' }];
  isNot('a check from before a sensitive conflict stays old, whatever merged before it', pr(1, { labels: ['sensitive'], heads: heads('conflict_sensitive'), comments: [review(H, 61), security(OLDER)] }), /final security check: it is for an earlier head/);
  isNot('and so does a second review from before a conflict', out([second(OLDER)], { heads: heads('conflict') }), /D-182\): it is for an earlier head/);
}
isNot('its TLDR does not say', pr(1, { body: '## TLDR\n\n- **Ready to merge:** READY TO MERGE\n' }), /does not say whether it touches/);
isNot('a check with a finding open', sens([security(H, 30, 1)]), /final security check: 1 high/);
isReady('a check kept through a conflict in no sensitive file', sens([security(OLD)], merged('conflict')));
isNot('a check not kept through a conflict in a sensitive file', sens([security(OLD)], merged('conflict_sensitive')), /final security check: it is for an earlier head/);

// ---------- the TLDR ----------
isNot('the TLDR says no', pr(1, { body: body('no (waits for CI)') }), /does not say READY TO MERGE/);
isNot('the TLDR says NOT READY', pr(1, { body: body('`NOT READY: no Codex pass`') }), /does not say READY TO MERGE/);
isNot('the TLDR says yes and NOT READY', pr(1, { body: body('yes, but NOT READY: no Codex pass') }), /does not say READY TO MERGE/);
isNot('the template\'s own "yes / no"', pr(1, { body: body('yes / no (why)') }), /does not say READY TO MERGE/);
for (const c of ['yes: READY TO MERGE once #12 merges', 'READY TO MERGE (once #12 merges)', 'READY TO MERGE, but only after #12 merges', 'READY TO MERGE \u2014 once #12 merges', 'yes, once #12 merges: READY TO MERGE']) isNot(`a condition: ${c}`, pr(1, { body: body(c) }), /does not say READY TO MERGE/);
// Its own line can name a PR that must go in first: a wait no test-merge shows (#1090 needed #1168's test line).
const READY = 'yes: `READY TO MERGE` on 0101010';
for (const c of [`${READY}. It waits for #12.`, `${READY}; waits for the test line in #12`, `${READY}. Do not merge before #12.`, `${READY}. Don't merge this before #12 is in.`, `${READY}. Merge it after #12.`, `${READY}. Merge #1 only after #12.`, `${READY}. Merge #12 first.`, `${READY}. It no longer waits for #8. It waits for #12.`, `${READY}. This one waits on #12.`]) isNot(`its own line waits: ${c.slice(READY.length)}`, pr(1, { body: body(c) }), /its own "Ready to merge" line says it waits for #12$/);
for (const c of [`${READY}. It no longer waits for #12.`, `${READY}. Draft #12 waits for this one.`, `${READY}. #12 waits for #1.`, `${READY}. Merge it before #12.`, `${READY}. It doesn't wait for #12.`, `${READY}. #12 merged 2026-12-29. Merge order: any order.`, `${READY}. #12 waits for #13. Merge order: #12, then #13; any order: #1.`]) isReady(`its own line does not wait: ${c.slice(READY.length)}`, pr(1, { body: body(c) }));
{ // "Merge order: #2, then #1" counts while #2 is an open, finished PR, and no longer
  const line = `${READY}. Merge order: #2, then #1; any order: #3.`;
  let r = compute(input([pr(1, { body: body(line) }), pr(2)]));
  assert(r.ok && r.ready.join() === '2' && /says it waits for #2$/.test(r.not_ready[0].why.join()), 'its own merge order puts an open PR first', r);
  r = compute(input([pr(1, { body: body(line) }), pr(3)]));
  assert(r.ok && r.ready.join() === '1,3', 'and one that is no longer open holds nothing', r);
  r = compute(input([pr(1, { body: body(`${READY}. Merge order: #1, then #2.`) }), pr(2)]));
  assert(r.ok && r.ready.join() === '1,2', 'nor does one that comes after it', r);
  r = compute(input([pr(1, { body: body(`${READY}. Merge order: #2, then #3, then #1.`) }), pr(2)]));
  assert(r.ok && r.ready.join() === '2' && /#2$/.test(r.not_ready[0].why.join()), 'every PR before it in the chain counts', r);
}
isNot('text before the TLDR', pr(1, { body: `Intro\n\n${body()}` }), /no TLDR at its top/);
isReady('a marker before the TLDR', pr(1, { body: `<!-- marker -->\n${body()}` }));
isNot('no "Ready to merge" line', pr(1, { body: '## TLDR\n\n- **Sensitive:** no\n' }), /no "Ready to merge" line/);
isReady('READY TO MERGE in code marks', pr(1, { body: body('`READY TO MERGE` on 0101010') }));

// ---------- Blue ----------
const ask = said(AGENT, 25, '@ABlueAI needs Blue: may I?');
isNot('an open question to Blue', pr(1, { comments: [review(H), ask] }), /question to Blue is open/);
const reply = (min) => said(AGENT, min, 'Done as you asked.');
isReady('a question Blue answered, and an agent acted on it', pr(1, { comments: [ask, said(BLUE, 26, 'yes'), review(H, 30), reply(31)] }));
isNot('an answer someone else edited does not count', pr(1, { comments: [ask, said(BLUE, 26, 'yes', { edited_at: at(27), editors: ['someone'] }), review(H, 30), reply(31)] }), /question to Blue is open/);
isNot('a second question after his answer to the first', pr(1, { comments: [said(AGENT, 12, ask.body), said(BLUE, 13, 'yes'), review(H), ask] }), /question to Blue is open/);
const hold = /Blue wrote on it/;
isNot('Blue\'s comment after the change', pr(1, { comments: [review(H), said(BLUE, 45, 'Hold this PR until this is fixed')] }), hold);
isNot('a review posted after his comment answers nothing', pr(1, { comments: [said(BLUE, 15, 'Hold this'), review(H, 20)] }), hold);
isNot('Blue\'s inline comment', pr(1, { threads: [{ author: BLUE, at: at(45), resolved: false, replies: [] }] }), hold);
isNot('Blue\'s reply in a thread', pr(1, finding({ replies: [{ author: AGENT, at: at(31) }, { author: BLUE, at: at(45) }] })), hold);
isNot('an agent\'s reply in another thread answers nothing', pr(1, { comments: [review(H), said(BLUE, 45, 'Hold this')], ...finding({ replies: [{ author: AGENT, at: at(46) }] }) }), hold);
isReady('an agent\'s reply in the thread he wrote in', pr(1, { threads: [{ author: BLUE, at: at(45), resolved: false, replies: [{ author: AGENT, at: at(46) }] }] }));
const blueReview = (state, body, min = 45) => ({ author: BLUE, at: at(min), body, state });
isNot('Blue\'s review comment', pr(1, { reviews: [blueReview('COMMENTED', 'hold this')] }), hold);
isNot('Blue requested changes, with no words', pr(1, { reviews: [blueReview('CHANGES_REQUESTED', '')], comments: [review(H), reply(50)] }), /Blue requested changes/);
isNot('his words in a review that was dismissed', pr(1, { reviews: [blueReview('DISMISSED', 'hold this')] }), hold);
isReady('Blue approved after he requested changes', pr(1, { reviews: [blueReview('CHANGES_REQUESTED', ''), blueReview('APPROVED', '', 50)] }));
isNot('Blue approved with words nobody has read', pr(1, { reviews: [blueReview('APPROVED', 'ok but wait for #9', 50)] }), /no agent has answered him/);
isReady('Blue approved with words an agent answered', pr(1, { reviews: [blueReview('APPROVED', 'ok but wait for #9', 50)], comments: [review(H), said(AGENT, 55, '#9 is merged.')] }));

// What he wrote on another PR or issue and names this one in, as "Hold #1109" on #770.
const elsewhere = (min, words, o) => ({ over: { blue_elsewhere: [{ on: 770, at: at(min), edited_at: null, body: words, ...o }] } });
const named = /^Blue named it in a comment on #770 after its latest change, and no agent has answered him on it$/;
const isHeld = (label, words, o) => isNot(label, pr(1), named, elsewhere(45, words, o).over);
const isFree = (label, p, over) => { const r = compute(input([p], { over })); assert(r.ok && r.ready.join() === '1', label, r); };
for (const w of ['Hold #1', 'hold #12, #1 and #3', `Hold https://github.com/ABlueAI/AgentCommandCenter/pull/1`, `Hold ABlueAI/AgentCommandCenter#1.`, '**#1**: not yet']) isHeld(`Blue's words elsewhere: ${w}`, w);
for (const w of ['Hold #12', 'Hold #10 and #21', 'Do it 1 more time', 'https://github.com/ABlueAI/Other/pull/1', 'https://github.com/ABlueAI/AgentCommandCenter/pull/12', 'Other/thing#1']) isFree(`not about #1: ${w}`, pr(1), elsewhere(45, w).over);
isFree('his words elsewhere from before the change', pr(1), elsewhere(5, 'Hold #1').over);
isHeld('the same, edited after the change', 'Hold #1', { at: at(5), edited_at: at(45) });
isFree('his words elsewhere, answered on the PR', pr(1, { comments: [review(H), reply(46)] }), elsewhere(45, 'Hold #1').over);
isNot('a review report answers nothing he wrote elsewhere either', pr(1, { comments: [review(H, 46)] }), named, elsewhere(45, 'Hold #1').over);

// ---------- the last look ----------
const look = (min, says, head = H, o) => said(AGENT, min, `Last look (worker B) on ${head}: ${says}\n\n- x`, o);
isNot('a last look answers nothing Blue wrote', pr(1, { comments: [review(H), said(BLUE, 45, 'Hold this'), look(46, 'YES')] }), hold);
const looks = (...c) => run(pr(1, { comments: [review(H), ...c] }));
const says = (label, r, text) => assert(r.ok && r.ready.join() === '1' && r.lines.join() === `READY TO MERGE: #1${text}`, label, r);
const NO = ' (a last look says NO)';
says('a last look that says NO is said beside the PR', looks(look(46, 'NO')), NO);
says('with a heading mark, bold, and words after it', looks(look(46, '**NO** (fix built by worker E)'), said(AGENT, 47, 'x')), NO);
says('a heading of two marks', looks({ ...look(46, 'NO'), body: `## ${look(46, 'NO').body}` }), NO);
says('another worker\'s YES does not hide it', looks(look(46, 'NO'), look(47, 'YES')), NO);
says('a YES says nothing', looks(look(46, 'YES')), '');
says('a NO on an earlier change is over', looks(look(5, 'NO', OLD)), '');
says('a NO by a stranger', looks({ ...look(46, 'NO'), author: 'someone' }), '');
says('a word that only starts with NO', looks(look(46, 'NOTHING found')), '');
says('a NO corrected to YES by its own author', looks(look(46, 'YES', H, { edited_at: at(50), editors: [AGENT] })), '');
{
  const r = run(pr(1, { ...merged('clean'), comments: [review(OLD), look(46, 'NO', OLD)] }));
  says('a NO still stands after a merge of main', r, NO);
  const off = run(pr(1, { labels: ['hold'], comments: [review(H), look(46, 'NO')] }));
  assert(off.ok && off.not_ready[0].why.length === 1 && off.lines[0] === 'NOT READY: #1: it carries the label hold', 'a PR off the list for another reason keeps its own line', off);
  assert(run(pr(1, { comments: [review(H), look(46, 'NO')] })).last_look_no.join() === '1' && run(pr(1)).last_look_no.length === 0, 'and by number, for the places that show the list');
}

// ---------- Dependabot ----------
const bot = (o) => pr(1, { author: DEPENDABOT, pushed_by: DEPENDABOT, body: 'Bumps x.', files: [{ path: 'app/package.json', previous: null }], comments: [review(H), security(H)].map((c) => ({ ...c, body: c.body + byline })), ...o });
isReady('a Dependabot PR needs no TLDR, but its reviews and Codex\'s pass', bot());
isNot('a Dependabot PR always needs the security check', bot({ comments: bot().comments.slice(0, 1) }), /final security check: none/);

isNot('a Dependabot PR an agent pushed to', bot({ pushed_by: AGENT }), /not last pushed by Dependabot/);
isNot('a Dependabot PR\'s review without its "Run by:" line', bot({ comments: [review(H), bot().comments[1]] }), /review loop: .*no "Run by:" line/);

const bot3 = () => { const p = pr(3); return { ...p, author: DEPENDABOT, pushed_by: DEPENDABOT, body: 'Bumps x.', comments: [...[review(p.head_sha), security(p.head_sha)].map((c) => ({ ...c, body: c.body + byline })), summary(p.head_sha, 40)] }; };

// ---------- merge order ----------
{
  const all = [pr(4), pr(2), pr(3), pr(1)];
  const line = (o, prs = all) => compute(input(prs, o)).order.line;
  assert(line() === 'Merge order: none; any order: #1, #2, #3, #4', 'no conflict: any order', line());
  assert(line({ conflicts: [[4, 2]] }) === 'Merge order: #2, then #4; any order: #1, #3; #4 needs a conflict fix after #2', 'a pair that conflicts: the lower number first, with the note', line({ conflicts: [[4, 2]] }));
  assert(line({ conflicts: [[1, 2], [3, 4]] }).startsWith('Merge order: #1, then #2; #3, then #4; any order: none'), 'two pairs', line({ conflicts: [[1, 2], [3, 4]] }));
  assert(line({ conflicts: [[1, 4], [4, 3]] }).startsWith('Merge order: #1, then #3, then #4; any order: #2; #4 needs a conflict fix after #1 and #3'), 'three that hang together', line({ conflicts: [[1, 4], [4, 3]] }));
  const r = compute(input(all, { main: [3] }));
  assert(r.ready.join() === '1,2,4' && /conflicts with main/.test(r.not_ready[0].why[0]) && r.order.line.endsWith('#3 needs a `main` merge'), 'a conflict with main is off the list, with the note', r);
  const d = line({ conflicts: [[1, 2]] }, [bot(), pr(2)]);
  assert(d === 'Merge order: #2, then #1; any order: none; #1 needs a conflict fix after #2', 'a Dependabot PR goes after the PR it conflicts with', d);
  const two = compute(input(all, { conflicts: [[2, 4]] }));
  assert(two.ready.join() === '1,2,3' && two.not_ready[0].number === 4 && two.not_ready[0].why[0] === 'it waits for #2, which it conflicts with', 'the later of a pair waits, and is not called ready', two);
  const three = compute(input(all, { conflicts: [[1, 2], [2, 3]] }));
  assert(three.order.line === 'Merge order: #1, then #3, then #2; any order: #4; #2 needs a conflict fix after #1 and #3' && /^it waits for #1 and #3,/.test(three.not_ready[0].why[0]), 'and it goes before that one in the order', three);
  assert(three.ready.join() === '1,3,4' && three.not_ready.map((x) => x.number).join() === '2', 'one that only conflicts with a waiting PR does not wait', three);
  const bots = compute(input([pr(1), pr(2), bot3()], { conflicts: [[1, 2], [2, 3]] }));
  assert(bots.ready.join() === '1' && bots.order.line.startsWith('Merge order: #1, then #2, then #3; any order: none') && bots.not_ready[0].why[0] === 'it waits for #1, which it conflicts with'
    && bots.not_ready[1].why[0] === 'it waits for #2, which it conflicts with', 'a Dependabot PR makes no other wait, and goes after one that waits itself', bots);
  // AGENTS.md "Merge order" checks against every other open, non-draft PR, not only those that pass the rest.
  const off = compute(input([pr(1), pr(2, { labels: ['hold'] })], { conflicts: [[1, 2]] }));
  assert(off.ready.join() === '1' && off.order.line === 'Merge order: #1, then #2; any order: none', 'a later PR that is not ready makes no other wait', off);
  const noPass = compute(input([pr(1, { reactions: [] }), pr(2)], { conflicts: [[1, 2]] }));
  assert(!noPass.ready.length && noPass.not_ready.map((x) => x.number).join() === '1,2' && noPass.not_ready[0].why.length === 1 && /Codex/.test(noPass.not_ready[0].why[0])
    && noPass.not_ready[1].why.join() === 'it waits for #1, which it conflicts with' && noPass.order.line === 'Merge order: #1, then #2; any order: none; #2 needs a conflict fix after #1', 'an earlier PR that only lacks Codex\'s pass still makes a conflicting one wait', noPass);
  const aside = compute(input([pr(1, { labels: ['waits-for-merge'] }), pr(2)], { conflicts: [[1, 2]] }));
  assert(aside.ready.join() === '2' && aside.order.line === 'Merge order: none; any order: #2', 'one labelled waits-for-merge makes no other wait', aside);
  const stale = compute(input([pr(1, { reactions: [] }), pr(2)], { main: [1], conflicts: [[1, 2]] }));
  assert(stale.ready.join() === '2' && stale.order.line === 'Merge order: none; any order: #2; #1 needs a `main` merge', 'nor does one that conflicts with main by itself', stale);
  const both = compute(input([pr(1, { reactions: [] }), pr(2, { reactions: [] }), pr(3)], { conflicts: [[1, 2]] }));
  assert(both.ready.join() === '3' && both.not_ready.every((x) => x.why.length === 1) && both.order.line === 'Merge order: none; any order: #3', 'two that are both not ready are not in the order line', both);
}

// ---------- a partial read is never a list ----------
const noList = (r, code) => r.ok === false && r.code === code && r.text === `merge list unavailable (${code})` && Object.keys(r).sort().join() === 'code,detail,ok,text' && typeof r.detail === 'string';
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
  bad('a PR put back to draft while it was read', (i) => { i.prs[0].draft = true; });
  bad('a PR closed while it was read', (i) => { i.prs[0].state = 'closed'; });
  bad('a known edit by nobody', (i) => { i.prs[0].comments[0].edited_at = at(30); });
  bad('a comment with no edit history given', (i) => { delete i.prs[0].comments[0].editors; });
  bad('a comment that does not say whether it was edited', (i) => { delete i.prs[0].comments[0].edited_at; });
  bad('no required checks known', (i) => { i.prs[0].ci.required = []; });
  bad('no runs given', (i) => { delete i.prs[0].ci.runs; });
  bad('a file with no word on its old path', (i) => { delete i.prs[0].files[0].previous; });
  bad('a thread that does not say whether it is resolved', (i) => { i.prs[0].threads = [{ author: CODEX, at: at(30), replies: [] }]; });
  bad('a thread with no replies given', (i) => { i.prs[0].threads = [{ author: CODEX, at: at(30), resolved: false }]; });
  bad('no repository', (i) => { delete i.repo; });
  bad('Blue\'s words elsewhere not read', (i) => { delete i.blue_elsewhere; });
  bad('one of them without its place', (i) => { i.blue_elsewhere = [{ at: at(45), edited_at: null, body: 'x' }]; });
  bad('one of them without its time', (i) => { i.blue_elsewhere = [{ on: 770, at: null, edited_at: null, body: 'x' }]; });
  bad('a review with no state', (i) => { i.prs[0].reviews = [{ author: BLUE, at: at(30), body: '' }]; });
  bad('two answers for one pair', (i) => { i.merges.pairs.push({ ...i.merges.pairs[0], clean: false }); });
  bad('two answers for one PR with main', (i) => { i.merges.with_main.push({ ...i.merges.with_main[0], clean: false }); });
  const named = input([pr(1), pr(2)]); named.prs[1].ci.sha = OLD;
  assert(compute(named).detail === '#2: CI on the latest head', 'what it was, and on which PR, for Logs', compute(named));
  assert(noList(compute(null), 'bad-response'), 'nothing read at all', compute(null));
}

// ---------- the reader ----------
const row = (p, o) => ({ number: p.number, draft: false, head: { sha: p.head_sha, repo: { full_name: REPO } }, base: { repo: { full_name: REPO } }, ...o });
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
  for (const [label, o] of [['no draft state', { draft: undefined }], ['no head', { head: null }], ['a head with no word on its repository', { head: { sha: H } }], ['a renamed repository', { base: { repo: { full_name: 'ABlueAI/Other' } } }]]) {
    const r = await mergeList({ fetch: answers([[row(pr(1), o)]]), details: async () => input([]) });
    assert(noList(r, 'bad-response'), `a row with ${label}`, r);
  }
  const more = await mergeList({ fetch: list1(), details: async () => input([pr(1), pr(2)]) });
  assert(noList(more, 'bad-response'), 'a PR nobody asked for', more);
  assert(limited.detail === 'GitHub answered 429' && !JSON.stringify(thrown).includes('secret'), 'the detail for Logs', [limited, thrown]);
  // One list per repository on the rail.
  for (const repo of [undefined, '', 'x', 'a/b/c', 'a/..', 'ABlueAI/x?y', 'https://github.com/a/b']) assert(noList(await listOf({ repo, fetch: () => { throw new Error('asked'); }, details: async () => input([]) }), 'bad-response'), `a repository with no plain name (${repo}) is not asked about`);
  {
    const Other = 'Some.One/My.Repo', asked = [];
    const there = (p) => row(p, { head: { sha: p.head_sha, repo: { full_name: Other } }, base: { repo: { full_name: Other } } });
    const of = (repo, over) => listOf({ repo, fetch: (url, ...a) => { asked.push(url); return answers([[there(pr(1))]])(url, ...a); }, details: async () => ({ ...input([pr(1)]), repo: Other, ...over }) });
    const r = await of(Other);
    assert(r.ok && r.repo === Other && r.ready.join() === '1' && asked[0].startsWith('https://api.github.com/repos/Some.One/My.Repo/pulls?'), 'another repository has its own list, with its name', [r, asked]);
    assert((await of('some.one/my.repo')).ok, 'GitHub\'s own capitals in its name are fine');
    assert(noList(await of(Other, { repo: REPO }), 'bad-response'), 'what was read about another repository gives no list');
    const says = (words) => compute({ ...input([pr(1)]), repo: Other, blue_elsewhere: [{ on: 9, at: at(45), edited_at: null, body: words }] }).ready.length === 0;
    assert(says('see github.com/Some.One/My.Repo/pull/1') && says('#1') && !says(`https://github.com/${REPO}/pull/1`) && !says('github.com/SomexOne/My.Repo/pull/1'), 'a long name in his words means that repository only');
  }
  const empty = await mergeList({ fetch: list1(), details: async () => undefined });
  assert(noList(empty, 'bad-response'), 'a reader that gives nothing', empty);

  // Text written by people never reaches the list.
  const loud = run(pr(1, { body: body('LEAK'), labels: ['hold', 'LEAK'], comments: [said(AGENT, 20, '## Independent review (Opus) LEAK')] }));
  assert(loud.ok && !JSON.stringify(loud).includes('LEAK'), 'no outside words in the list', loud);

  process.stdout.write(`\nmerge-list: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})();
