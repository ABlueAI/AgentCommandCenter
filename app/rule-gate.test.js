'use strict';
// Run: node app/rule-gate.test.js
//
// R6 break-it tests for the rule gate (.claude/hooks/rule-gate.js): each guard is shown a real
// violation and must refuse it; the acknowledgement flow refuses the first try, shows only that
// action's card, and passes once every ID is answered with evidence and the head commit is named.
// Facts a program checks (login, head, pacing counts, PR checks) are passed in, so no test needs
// the network or a GitHub login. A few cases spawn the real hook to prove it fails closed.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const repoRoot = path.join(__dirname, '..');
const gate = require(path.join(repoRoot, '.claude', 'hooks', 'rule-gate.js'));
const register = require(path.join(repoRoot, '.claude', 'hooks', 'rule-register.js'));
const HOOK = path.join(repoRoot, '.claude', 'hooks', 'rule-gate.js');
const GUARD = path.join(repoRoot, '.claude', 'hooks', 'account-guard.js');

let passed = 0; let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; } else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

// Built in pieces so this file never holds a whole token or Codex's handle.
const FAKE_TOKEN = 'gh' + 'p_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const HANDLE = '@' + 'codex';
const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';

function tmpProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.copyFileSync(path.join(repoRoot, 'docs', 'RULE-REGISTER.md'), path.join(dir, 'docs', 'RULE-REGISTER.md'));
  return dir;
}

function makeEnv(over = {}) {
  const projectDir = over.projectDir || tmpProject();
  const facts = {
    login: () => 'ABlueAgent', branch: () => 'claude/test-branch', head: () => HEAD, repo: () => 'o/r',
    stagedFiles: () => [], pushedText: () => ['a commit message', '+an added line'],
    pushCount: () => 3, writeCount: () => 10,
    prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true }),
    ...(over.facts || {}),
  };
  let reg = null;
  return {
    cwd: projectDir, projectDir, sessionId: over.sessionId || 'sess-1', now: Date.parse('2026-12-11T09:00:00Z'), facts,
    register() { if (!reg) reg = register.readRegister(projectDir); return reg; },
  };
}

const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const comment = (n, body) => bash(`gh api repos/o/r/issues/${n}/comments -f body='${body}'`);

function ackFor(env, action, target, extra = '') {
  const card = register.cardText(env.register(), action);
  const dir = gate.sessionDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const lines = card.ids.map((id) => `${id}: checked it for this change; evidence: test fixture line ${id}`);
  fs.writeFileSync(path.join(dir, `ack-${gate.ackKey(action, target)}.md`), lines.join('\n') + '\n' + extra);
  return card;
}

// --- acknowledgement flow -----------------------------------------------------------------------
console.log('rule gate: acknowledgement');
{
  const env = makeEnv();
  let r = gate.decide(comment(5, 'hello'), env);
  const card = register.cardText(env.register(), 'comment');
  assert(r.code === 2, 'a first comment is refused');
  assert(card.ids.every((id) => r.stderr.includes(id + ':')), 'the refusal shows every rule on the comment card');
  assert(!r.stderr.includes('RL-12:'), 'the refusal shows only that action\'s rules');
  assert(register.words(card.lines.join(' ')).length <= 150 && card.ids.length <= 6, 'the card is at most 6 rules and 150 words');
  assert(/ack-comment-5\.md/.test(r.stderr), 'the refusal names the ack file to write');

  const dir = gate.sessionDir(env);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ack-comment-5.md'), card.ids.slice(1).map((id) => `${id}: done; evidence: x y z`).join('\n'));
  r = gate.decide(comment(5, 'hello'), env);
  assert(r.code === 2 && r.stderr.includes(`Not yet answered: ${card.ids[0]}`), 'an ack missing one ID is refused and names it');

  fs.writeFileSync(path.join(dir, 'ack-comment-5.md'), card.ids.map((id) => `${id}: ok`).join('\n'));
  r = gate.decide(comment(5, 'hello'), env);
  assert(r.code === 2, 'an ack without evidence is refused');

  ackFor(env, 'comment', '5');
  r = gate.decide(comment(5, 'hello'), env);
  assert(r.code === 0, 'a full ack with evidence passes');
  r = gate.decide(comment(5, 'second'), env);
  assert(r.code === 0, 'the same action on the same PR passes again this run without a new ack');
  r = gate.decide(comment(6, 'other PR'), env);
  assert(r.code === 2, 'a comment on another PR needs its own ack');
  const env2 = makeEnv({ projectDir: env.projectDir, sessionId: 'sess-2' });
  r = gate.decide(comment(5, 'new run'), env2);
  assert(r.code === 2, 'a new session (run) needs a new ack');
  const logText = fs.readFileSync(path.join(env.projectDir, '.mako-rule-gate', 'log.jsonl'), 'utf8');
  assert(/"event":"pass"/.test(logText) && /"event":"refuse/.test(logText), 'refusals and passes are logged');
}
{
  const env = makeEnv();
  ackFor(env, 'push', 'claude/test-branch');
  let r = gate.decide(bash('git push -u origin claude/test-branch'), env);
  assert(r.code === 2 && r.stderr.includes('head commit abcdef1'), 'a push ack must name the head commit');
  ackFor(env, 'push', 'claude/test-branch', 'Head: abcdef1\n');
  r = gate.decide(bash('git push -u origin claude/test-branch'), env);
  assert(r.code === 0, 'a push ack naming the head commit passes');
}
{
  const env = makeEnv();
  let r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(env.projectDir, 'AGENTS.md') } }, env);
  assert(r.code === 2 && r.stderr.includes('GD-1:'), 'an edit to AGENTS.md is refused first with the rule-file card');
  r = gate.decide({ tool_name: 'Write', tool_input: { file_path: path.join(env.projectDir, 'docs', 'DECISIONS.md') } }, env);
  assert(r.code === 2 && r.stderr.includes('edit-decisions'), 'an edit to docs/DECISIONS.md is refused first');
  r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(env.projectDir, 'BLUE-CHECKLIST.md') } }, env);
  assert(r.code === 2 && r.stderr.includes('BR-7:'), 'an edit to BLUE-CHECKLIST.md is refused first with the checklist card');
  r = gate.decide({ tool_name: 'Write', tool_input: { file_path: path.join(env.projectDir, 'app', 'main.js') } }, env);
  assert(r.code === 0, 'an edit to an ordinary file is not gated');
  r = gate.decide({ tool_name: 'Write', tool_input: { file_path: path.join(gate.sessionDir(env), 'passed.json') } }, env);
  assert(r.code === 2, 'the gate\'s own pass record can\'t be written with the Write tool');
  r = gate.decide({ tool_name: 'Write', tool_input: { file_path: path.join(gate.sessionDir(env), 'ack-edit-rules-edit-rules.md') } }, env);
  assert(r.code === 0, 'an ack file can be written');
  const staged = makeEnv({ facts: { stagedFiles: () => ['docs/PLAN-1.1.md'] } });
  r = gate.decide(bash('git commit -m "plan row"'), staged);
  assert(r.code === 2 && r.stderr.includes('DA-13:'), 'a git commit with a staged plan file is refused first (shell edits)');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-add-'));
  execFileSync('git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.copyFileSync(path.join(repoRoot, 'docs', 'RULE-REGISTER.md'), path.join(repo, 'docs', 'RULE-REGISTER.md'));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'changed, not yet staged\n');
  const real = makeEnv({ projectDir: repo, facts: gate.realFacts(repo) });
  r = gate.decide(bash('git add -A && git commit -m "rules"'), real);
  assert(r.code === 2 && r.stderr.includes('GD-1:'), 'git add and git commit in one call still meet the rule-file gate (real git)');
  assert(gate.fileGroup('.claude/hooks/rule-gate.js') === 'edit-rules' && gate.fileGroup('.github/workflows/ci.yml') === 'edit-rules',
    'the gate\'s own hook and CI workflows are rule files');
}

// --- standing guards: each hard rule's break-it test -------------------------------------------
console.log('rule gate: hard-rule guards');
function acked(over = {}) {
  const env = makeEnv(over);
  for (const [a, t] of [['comment', '5'], ['push', 'claude/test-branch'], ['pr-ready', '5'], ['pr-create', 'claude/test-branch']]) ackFor(env, a, t, 'Head: abcdef1\n');
  return env;
}
{
  let r = gate.decide({ tool_name: 'mcp__github__merge_pull_request', tool_input: { owner: 'o', repo: 'r', pullNumber: 5 } }, acked());
  assert(r.code === 2 && r.stderr.includes('HR-1'), 'HR-1: a GitHub MCP merge tool is refused');
  r = gate.decide({ tool_name: 'mcp__github__enable_pr_auto_merge', tool_input: {} }, acked());
  assert(r.code === 2, 'HR-1: the MCP auto-merge tool is refused');
  r = gate.decide({ tool_name: 'mcp__github__pull_request_review_write', tool_input: {} }, acked());
  assert(r.code === 2, 'HR-1: the MCP review-write tool is refused');
  const g = spawnSync(process.execPath, [GUARD], { input: JSON.stringify(bash('gh pr merge 5 --squash')), encoding: 'utf8' });
  assert(g.status === 2, 'HR-1: the account guard refuses `gh pr merge` (break-it, real hook)');
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-git-'));
  execFileSync('git', ['init', '-q', '-b', 'work', dir]);
  const g = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ ...bash('git push origin HEAD:main'), cwd: dir }), encoding: 'utf8', cwd: dir });
  assert(g.status === 2, 'HR-2: the account guard refuses a push to main (break-it, real hook)');
  const f = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ ...bash('git push --force origin work'), cwd: dir }), encoding: 'utf8', cwd: dir });
  assert(f.status === 2, 'HR-2: the account guard refuses a force-push (break-it, real hook)');
}
{
  const env = acked({ facts: { login: () => 'ABlueAI' } });
  let r = gate.decide(comment(5, 'hello'), env);
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'HR-3: a comment under ABlueAI is refused even when acknowledged');
  r = gate.decide({ tool_name: 'mcp__github__create_pull_request', tool_input: { owner: 'o', repo: 'r', head: 'x', title: 't', body: 'b' } }, acked({ facts: { login: () => 'ablueai' } }));
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'HR-3: an MCP PR create under ABlueAI (any case) is refused');
  r = gate.decide(bash('gh api -X POST repos/o/r/issues/5/labels -f labels[]=x'), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'HR-3: a label write through gh api under ABlueAI is refused');
}
{
  let r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: () => 24 } }));
  assert(r.code === 2 && r.stderr.includes('HR-4'), 'HR-4: the 25th push in an hour is refused');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: () => 23 } }));
  assert(r.code === 0, 'HR-4: the 24th push in an hour passes');
  r = gate.decide(comment(5, 'hi'), acked({ facts: { writeCount: () => 100 } }));
  assert(r.code === 2 && r.stderr.includes('HR-4'), 'HR-4: a write at 100 counted events is refused');
  r = gate.decide(comment(5, 'hi'), acked({ facts: { writeCount: () => { throw new Error('offline'); } } }));
  assert(r.code === 2 && r.stderr.includes('offline'), 'HR-4: a write is refused when the count can\'t be made');
  const env = acked();
  const msg = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'gh api repos/o/r/issues/5/comments -f body=x' },
    tool_response: { stdout: '', stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)' } }, env);
  assert(msg && /rate-limit/.test(msg), 'HR-4: a 403 secondary-rate-limit reply sets the stop');
  r = gate.decide(comment(5, 'hi'), env);
  assert(r.code === 2 && r.stderr.includes('rate limit'), 'HR-4: after a rate-limit reply every GitHub write is refused');
  const quiet = acked();
  const none = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat AGENTS.md' },
    tool_response: { stdout: 'a 403 that mentions a secondary rate limit', stderr: '' } }, quiet);
  assert(none === null && gate.decide(comment(5, 'hi'), quiet).code === 0, 'HR-4: rule text read from a file doesn\'t set the stop');
}
{
  let r = gate.decide(comment(5, `here is ${FAKE_TOKEN}`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-5'), 'HR-5: a token in a comment is refused');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ['msg', `+const t = '${FAKE_TOKEN}';`] } }));
  assert(r.code === 2 && r.stderr.includes('HR-5'), 'HR-5: a token in a pushed line is refused');
  const key = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
  r = gate.decide(comment(5, key), acked());
  assert(r.code === 2, 'HR-5: a private key block is refused');
}
{
  let r = gate.decide(comment(5, `thanks ${HANDLE} please review`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: Codex\'s handle in a comment is refused');
  r = gate.decide(comment(5, 'thanks at-codex, see me@codex.dev'), acked());
  assert(r.code === 0, 'HR-7: "at-codex" and an email address are not the handle');
  r = gate.decide(comment(5, `${HANDLE} fix the failing check. Act only on this comment.`), acked());
  assert(r.code === 0 && r.notices.some((n) => n.includes('HR-7')), 'HR-7: a Codex-lane comment passes with a notice');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => [`fix for ${HANDLE}`, ''] } }));
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in a commit message being pushed is refused');
  r = gate.decide({ tool_name: 'mcp__github__create_pull_request', tool_input: { owner: 'o', repo: 'r', head: 'claude/test-branch', title: `ask ${HANDLE}`, body: 'b' } }, acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in an MCP PR title is refused');
  r = gate.decide(bash(`gh pr comment 5 --body "${HANDLE} hi"`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle through `gh pr comment` is refused');
  r = gate.decide({ tool_name: 'PowerShell', tool_input: { command: `gh issue comment 5 --body '${HANDLE} hi'` } }, acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle through the PowerShell tool is refused');
}
{
  let r = gate.decide(bash('firefox -P Mako https://example.com'), acked());
  assert(r.code === 2 && r.stderr.includes('HR-8'), 'HR-8: starting Firefox with the Mako profile is refused');
  r = gate.decide({ tool_name: 'PowerShell', tool_input: { command: '& "C:\\Program Files\\Mozilla Firefox\\firefox.exe" --profile "C:\\Users\\b\\Mako"' } }, acked());
  assert(r.code === 2 && r.stderr.includes('HR-8'), 'HR-8: firefox.exe with a Mako profile path in PowerShell is refused');
}
{
  const red = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'failure' }], opusReview: true, codexThumb: true }) } };
  let r = gate.decide(comment(5, 'READY TO MERGE: all done'), acked(red));
  assert(r.code === 2 && r.stderr.includes('HR-9') && r.stderr.includes('failure'), 'HR-9: READY TO MERGE with a red check is refused');
  const noCodex = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: false }) } };
  r = gate.decide(comment(5, '**READY TO MERGE**'), acked(noCodex));
  assert(r.code === 2 && r.stderr.includes('Codex'), 'HR-9: READY TO MERGE without Codex\'s pass is refused');
  r = gate.decide(comment(5, 'READY TO MERGE (D-091: Codex quota exhausted, link)'), acked(noCodex));
  assert(r.code === 0, 'HR-9: the D-091 quota line stands in for Codex\'s pass');
  const noReview = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: false, codexThumb: true }) } };
  r = gate.decide(comment(5, 'READY TO MERGE'), acked(noReview));
  assert(r.code === 2 && r.stderr.includes('Independent review'), 'HR-9: READY TO MERGE without the Opus review is refused');
  const blue = { facts: { prFacts: () => ({ author: 'ABlueAI', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true }) } };
  r = gate.decide(comment(5, 'READY TO MERGE'), acked(blue));
  assert(r.code === 2 && r.stderr.includes('AB-3'), 'AB-3: READY TO MERGE on a PR ABlueAI opened is refused');
  r = gate.decide(comment(5, 'NOT READY: CI failing\nThe rule says `READY TO MERGE` needs both passes.'), acked(red));
  assert(r.code === 0, 'HR-9: NOT READY and a quoted rule are not a claim');
  r = gate.decide(comment(5, 'READY TO MERGE'), acked());
  assert(r.code === 0, 'HR-9: READY TO MERGE with every pass in place goes through');
}

// --- fail closed --------------------------------------------------------------------------------
console.log('rule gate: fails closed');
{
  const env = makeEnv();
  fs.writeFileSync(path.join(env.projectDir, 'docs', 'RULE-REGISTER.md'), '# broken\n');
  const r = gate.decide(comment(5, 'hi'), env);
  assert(r.code === 2 && r.stderr.includes('could not finish'), 'an unreadable register refuses a guarded action');
  const ok = gate.decide(bash('ls -la'), env);
  assert(ok.code === 0, 'an unguarded command still runs when the register is broken');
}
{
  const r = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8' });
  assert(r.status === 2 && /could not read the hook input/.test(r.stderr), 'input that isn\'t JSON exits 2 (real hook)');
  const proj = tmpProject();
  const e = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'CLAUDE.md') } }),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: proj },
  });
  assert(e.status === 2 && e.stderr.includes('GD-1:') && e.stderr.includes('Write .mako-rule-gate/s/ack-edit-rules-edit-rules.md'), 'an edit to CLAUDE.md is refused with its card (real hook, end to end)');
  const ls = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: proj, tool_name: 'Bash', tool_input: { command: 'ls' } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  assert(ls.status === 0, 'an unguarded shell command passes (real hook)');
}

// --- wiring -------------------------------------------------------------------------------------
console.log('rule gate: wiring in .claude/settings.json');
{
  const s = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude', 'settings.json'), 'utf8'));
  const uses = (entry) => entry.hooks.some((h) => (h.args || []).some((a) => /rule-gate\.js$/.test(a)));
  const pre = s.hooks.PreToolUse;
  const shell = pre.find((e) => e.matcher === 'Bash|PowerShell');
  const other = pre.find((e) => uses(e) && e !== shell);
  assert(shell && uses(shell) && shell.hooks.every((h) => h.onFailure === 'block'), 'the gate runs on Bash and PowerShell, blocking if it can\'t start');
  assert(other && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'mcp__github__create_pull_request'].every((t) => new RegExp(`^(?:${other.matcher})$`).test(t))
    && other.hooks.every((h) => h.onFailure === 'block'), 'the gate runs on file edits and MCP tools, blocking if it can\'t start');
  const post = (s.hooks.PostToolUse || []).find(uses);
  assert(post && /Bash/.test(post.matcher) && /mcp__/.test(post.matcher), 'the gate reads GitHub replies after Bash and MCP calls (rate-limit stop)');
  assert(/^\.mako-rule-gate\/$/m.test(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8')), 'the gate\'s state folder is gitignored');
}

console.log(`rule-gate: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
