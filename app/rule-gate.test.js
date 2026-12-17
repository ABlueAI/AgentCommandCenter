'use strict';
// Run: node app/rule-gate.test.js
//
// R6 break-it tests for the rule gate (.claude/hooks/rule-gate.js): each guard is shown a real
// violation and must refuse it; the acknowledgement flow refuses the first try, shows only that
// action's card, and passes once every ID is answered with evidence and the head commit is named.
// Facts a program checks (login, head, PR checks) are passed in, so no test needs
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
    stagedFiles: () => [], pushedText: () => ({ messages: 'a commit message', added: [{ file: 'app/x.js', line: 'an added line' }] }),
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
  assert(gate.fileGroup('scripts/brain.js') === 'edit-rules' && gate.fileGroup('app/brain.test.js') === 'edit-rules' && gate.fileGroup('app/brain.js') === null,
    'the brief script and its check are rule files, as AGENTS.md "The shared brain" lists them');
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
  let r;
  {
    // Blue, PR #676 (2026-12-11 23:20 UTC): the hourly count is out of R6 (issue #681), so pushes
    // and writes are no longer counted here; the rate-limit stop stays.
    const many = acked();
    const push = bash('git push origin claude/test-branch');
    let ok = true;
    for (let i = 0; i < 30; i++) ok = ok && gate.decide(push, many).code === 0;
    assert(ok, 'HR-4: the gate keeps no hourly push count (issue #681 builds the exact count)');
    assert(!fs.existsSync(path.join(gate.sessionDir(many), 'writes.json')), 'HR-4: the gate keeps no session write log (issue #681)');
  }
  {
    // Codex, PR #676: the READY TO MERGE check reads the repository the write goes to, from the
    // directory the call changes into, not the hook's own folder.
    const two = path.join(os.tmpdir(), `rule-gate-two-${process.pid}`);
    const repoA = path.join(two, 'a'); const repoB = path.join(two, 'b');
    for (const [d, url] of [[repoA, 'https://github.com/o/a.git'], [repoB, 'git@github.com:o/b.git']]) {
      fs.mkdirSync(d, { recursive: true });
      execFileSync('git', ['init', '-q', d]);
      execFileSync('git', ['remote', 'add', 'origin', url], { cwd: d });
    }
    const real = gate.realFacts(repoA);
    assert(real.repo() === 'o/a' && real.repo(repoB) === 'o/b', 'the repository is read from the directory asked for');
    const seen = [];
    const green = { author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true };
    const facts = {
      repo: (dir) => real.repo(dir),
      prFacts: (repo) => { seen.push(repo); return repo === 'o/b' ? { ...green, codexThumb: false } : green; },
    };
    const envA = () => { const e = acked({ facts }); e.cwd = repoA; return e; };
    let r3 = gate.decide(bash(`cd "${repoB}" && gh api repos/{owner}/{repo}/issues/5/comments -f body='READY TO MERGE'`), envA());
    assert(r3.code === 2 && r3.stderr.includes('HR-9') && seen.includes('o/b') && !seen.includes('o/a'), 'HR-9: a READY TO MERGE write with {owner}/{repo} placeholders is checked against the directory\'s repository');
    r3 = gate.decide(bash("gh api repos/{owner}/{repo}/issues/5/comments -f body='READY TO MERGE'"), envA());
    assert(r3.code === 0, 'HR-9: the same write from repository A, where the passes hold, goes through');
    r3 = gate.decide(bash('cd "$OTHER" && gh api repos/{owner}/{repo}/issues/5/comments -f body="READY TO MERGE"'), envA());
    assert(r3.code === 2 && r3.stderr.includes('which repository'), 'HR-9: a READY TO MERGE write after a change to a variable directory is refused');
    r3 = gate.decide(bash('cd "$OTHER" && gh api repos/o/a/issues/5/comments -f body="READY TO MERGE"'), envA());
    assert(r3.code === 0, 'HR-9: naming the repository in the route still works after a variable directory change');
    fs.rmSync(two, { recursive: true, force: true });
  }
  {
    // Codex, PR #676: a rate-limit reply to the gate's own API call stops every later write too.
    let calls = 0;
    const limited = () => { calls++; if (calls === 1) { const e = new Error('Command failed: gh api'); e.stderr = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'; throw e; } return green0(); };
    const green0 = () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true });
    const lenv = acked({ facts: { prFacts: limited } });
    const r1 = gate.decide(comment(5, 'READY TO MERGE'), lenv);
    assert(r1.code === 2 && /rate limit/i.test(r1.stderr) && r1.stderr.includes('HR-4'), 'HR-4: a rate-limit reply to the gate\'s own PR-facts call is refused and says so');
    assert(fs.existsSync(path.join(gate.sessionDir(lenv), 'STOP-rate-limit')), 'HR-4: a rate-limit reply to the gate\'s own PR-facts call saves the session stop');
    const r2 = gate.decide(comment(5, 'hi'), lenv);
    assert(r2.code === 2 && r2.stderr.includes('rate limit'), 'HR-4: the next write is refused after the gate\'s own call hit a rate limit');
    const msgOnly = acked({ facts: { prFacts: () => { throw new Error('gh: API rate limit exceeded (HTTP 403)'); } } });
    gate.decide(comment(5, 'READY TO MERGE'), msgOnly);
    assert(fs.existsSync(path.join(gate.sessionDir(msgOnly), 'STOP-rate-limit')), 'HR-4: a rate-limit error message from the gate\'s own call saves the stop');
    const off = acked({ facts: { prFacts: () => { throw new Error('offline'); } } });
    const ro = gate.decide(comment(5, 'READY TO MERGE'), off);
    assert(ro.code === 2 && ro.stderr.includes('offline'), 'HR-9: a READY TO MERGE write is refused when the PR facts can\'t be read');
    assert(!fs.existsSync(path.join(gate.sessionDir(off), 'STOP-rate-limit')), 'an ordinary failure of the gate\'s own call sets no rate-limit stop');
  }
  {
    // PR #676 review run 6: the login lookup runs before every other check, so its rate-limit reply
    // must keep its evidence through realFacts().login() and save the stop.
    // Tested on the function itself, not a spawned gh: no network, no login, the same on Windows.
    const long = 'x'.repeat(200);
    const limitedErr = new Error('Command failed: gh api user');
    limitedErr.stderr = `gh: API rate limit exceeded for user ID 1, ${long} (HTTP 403)`;
    let err = null;
    try { gate.loginFailure(limitedErr); } catch (e) { err = e; }
    assert(err === limitedErr && /\(HTTP 403\)/.test(String(err.stderr)), 'HR-4: a rate-limited login lookup rethrows gh\'s full reply, (HTTP 403) included');
    const plain = new Error('Command failed: gh api user'); plain.stderr = 'gh: To get started with GitHub CLI, please run: gh auth login';
    let e3 = null;
    try { gate.loginFailure(plain); } catch (e) { e3 = e; }
    assert(e3 && /could not read the GitHub login/.test(e3.message), 'an ordinary login failure says why and keeps no rate-limit evidence');
    const appErr = new Error('Command failed: gh api user'); appErr.stderr = 'gh: Resource not accessible by integration (HTTP 403)';
    assert(gate.loginFailure(appErr) === gate.APP_TOKEN, 'HR-3: an App installation token is named as such');
    const e2 = new Error('Command failed: gh api user'); e2.stderr = `gh: API rate limit exceeded for user ID 1, ${long} (HTTP 403)`;
    const lg = acked({ facts: { login: () => { throw e2; } } });
    const rl = gate.decide(comment(5, 'hi'), lg);
    assert(rl.code === 2 && rl.stderr.includes('HR-4') && fs.existsSync(path.join(gate.sessionDir(lg), 'STOP-rate-limit')), 'HR-4: a rate-limited login lookup saves the session stop');
  }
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
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ({ messages: 'msg', added: [{ file: 'app/config.js', line: `const t = '${FAKE_TOKEN}';` }] }) } }));
  assert(r.code === 2 && r.stderr.includes('HR-5'), 'HR-5: a token in a pushed line is refused');
  const key = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
  r = gate.decide(comment(5, key), acked());
  assert(r.code === 2, 'HR-5: a private key block is refused');
}
{
  let r = gate.decide(comment(5, `thanks ${HANDLE} please review`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: Codex\'s handle in a comment is refused');
  r = gate.decide(comment(5, 'thanks at-codex, see me' + HANDLE + '.dev'), acked());
  assert(r.code === 0, 'HR-7: "at-codex" and an email address are not the handle');
  r = gate.decide(comment(5, `${HANDLE} fix the failing check. Act only on this comment.`), acked());
  assert(r.code === 0 && r.notices.some((n) => n.includes('HR-7')), 'HR-7: a Codex-lane comment passes with a notice');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ({ messages: `fix for ${HANDLE}`, added: [] }) } }));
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
  r = gate.decide({ tool_name: 'PowerShell', tool_input: { command: '& "C:\\Program Files\\Mozilla Firefox\\firefox.exe" --profile "D:\\FirefoxProfiles\\Mako"' } }, acked());
  assert(r.code === 2 && r.stderr.includes('HR-8'), 'HR-8: firefox.exe with a Mako profile path in PowerShell is refused');
}
{
  const red = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'failure' }], opusReview: true, codexThumb: true }) } };
  let r = gate.decide(comment(5, 'READY TO MERGE: all done'), acked(red));
  assert(r.code === 2 && r.stderr.includes('HR-9') && r.stderr.includes('failure'), 'HR-9: READY TO MERGE with a red check is refused');
  const noCodex = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: false }) } };
  r = gate.decide(comment(5, '**READY TO MERGE**'), acked(noCodex));
  assert(r.code === 2 && r.stderr.includes('Codex'), 'HR-9: READY TO MERGE without Codex\'s pass is refused');
  r = gate.decide(bash('gh pr comment 5 --body "READY TO MERGE\n- Claude\'s review alone (D-091: quota exhausted, link)"'), acked(noCodex));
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


// --- run 1 fix batch -----------------------------------------------------------------------------
console.log('rule gate: bodies from files and stdin');
{
  const env = acked();
  const dir = env.projectDir;
  fs.writeFileSync(path.join(dir, 'body.md'), `hi ${HANDLE}`);
  fs.writeFileSync(path.join(dir, 'body.json'), JSON.stringify({ body: `hi ${HANDLE}` }));
  const cases = [
    ['gh api -F body=@file', 'gh api repos/o/r/issues/5/comments -F body=@body.md'],
    ['gh api --input file.json', 'gh api repos/o/r/issues/5/comments --input body.json'],
    ['gh pr comment --body-file', 'gh pr comment 5 --body-file body.md'],
    ['gh api --input - with a heredoc', `gh api repos/o/r/issues/5/comments --input - <<'EOF'\n{"body": "hi ${HANDLE}"}\nEOF`],
    ['gh api -F body=@- with a heredoc', `gh api repos/o/r/issues/5/comments -F body=@- <<'EOF'\nhi ${HANDLE}\nEOF`],
    ['gh issue comment --body-file - with a heredoc', `gh issue comment 5 --body-file - <<'EOF'\nhi ${HANDLE}\nEOF`],
  ];
  for (const [label, cmd] of cases) {
    const r = gate.decide({ ...bash(cmd), cwd: dir }, env);
    assert(r.code === 2 && r.stderr.includes('HR-7'), `HR-7: the handle in a body sent by ${label} is refused`);
  }
  let r = gate.decide(bash(`cat > new.md <<'EOF'\nhello\nEOF\ngh pr comment 5 --body-file new.md`), env);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'a body file the same command writes is refused with the reason');
  r = gate.decide(bash('gh pr comment 5 --body-file missing.md'), env);
  assert(r.code === 2 && r.stderr.includes('doesn\'t exist yet'), 'a missing body file is refused with the reason');
  // The file is only in sub/: found after `cd sub` (so its handle is refused), missing without it.
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'note.md'), `hi ${HANDLE}`);
  r = gate.decide(bash('cd sub && gh api repos/o/r/issues/5/comments -F body=@note.md'), env);
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'a body file is read relative to the command\'s directory (found after cd)');
  r = gate.decide(bash('gh api repos/o/r/issues/5/comments -F body=@note.md'), env);
  assert(r.code === 2 && r.stderr.includes('doesn\'t exist yet'), 'a body file is not looked for in another directory');
}

console.log('rule gate: PR create and ready routes');
{
  const routes = [
    ['pr-create', 'gh api repos/o/r/pulls -f title=T -f head=claude/test-branch -f base=main', 'claude/test-branch'],
    ['pr-create', 'gh pr create --title T --body B --head claude/test-branch', 'claude/test-branch'],
    ['pr-ready', 'gh api -X POST repos/o/r/pulls/5/ccr/ready_for_review', '5'],
    ['pr-ready', 'gh api -X PATCH repos/o/r/pulls/5 -F draft=false', '5'],
    ['pr-ready', 'gh pr ready 5', '5'],
  ];
  for (const [action, cmd, target] of routes) {
    const env = makeEnv();
    let r = gate.decide(bash(cmd), env);
    const ids = register.cardText(env.register(), action).ids;
    assert(r.code === 2 && ids.every((id) => r.stderr.includes(id + ':')), `\`${cmd.split(' -')[0]}\` is refused first with the ${action} card`);
    ackFor(env, action, target, 'Head: abcdef1\n');
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `\`${cmd.split(' -')[0]}\` passes once acknowledged`);
  }
  const env = makeEnv();
  const r = gate.decide(bash('gh pr ready 5 --undo'), env);
  assert(r.code === 0, '`gh pr ready --undo` is a plain write, not gated as pr-ready');
  assert(gate.classifyShell('gh pr comment --body "READY TO MERGE" 7', 'bash', '/')[0].pr === '7', 'the PR number is found after an option value');
  assert(gate.classifyShell('gh pr comment -R o/r 7 --body x', 'bash', '/')[0].pr === '7', 'the PR number is found after -R');
}

console.log('rule gate: wrappers, directories and refspecs');
{
  for (const cmd of [`bash -c "gh pr comment 5 --body '${HANDLE}'"`, `pwsh -Command "gh pr comment 5 --body '${HANDLE}'"`, `cmd /c gh pr comment 5 --body ${HANDLE}`]) {
    const r = gate.decide(bash(cmd), acked());
    assert(r.code === 2 && r.stderr.includes('HR-7'), `a GitHub write inside \`${cmd.split(' ')[0]}\` is unwrapped and checked`);
  }
  let r = gate.decide(bash('pwsh -EncodedCommand ZQBjAGgAbwA='), acked());
  assert(r.code === 2 && r.stderr.includes('EncodedCommand'), 'an encoded PowerShell command is refused');
  let seen = null;
  const env = acked({ facts: { branch: (d) => { seen = d; return 'claude/test-branch'; } } });
  // Relative directories, so the expected path has the same drive as the hook's on Windows.
  r = gate.decide(bash('cd other && git push origin claude/test-branch'), env);
  assert(seen === path.join(env.cwd, 'other'), 'a push after `cd <dir>` is checked in that directory');
  seen = null;
  gate.decide(bash('git -C ../elsewhere push origin claude/test-branch'), env);
  assert(seen === path.resolve(env.cwd, '..', 'elsewhere'), 'a `git -C <dir>` push is checked in that directory');
  let src = null;
  gate.decide(bash('git push origin feature:claude/test-branch'), acked({ facts: { head: (d, ref) => { src = ref; return HEAD; } } }));
  assert(src === 'feature', 'a refspec\'s source is the commits checked');
  r = gate.decide(bash('cd a && cd b && git push origin x'), acked());
  assert(r.code === 2 && r.stderr.includes('which directory'), 'a push after two directory changes is refused');
}

console.log('rule gate: pushed file lines');
{
  let r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ({ messages: 'm', added: [{ file: 'app/runner.test.js', line: `/${HANDLE}/i` }] }) } }));
  assert(r.code === 0, 'HR-7: a repo file may keep the handle (only GitHub text is checked)');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ({ messages: 'm', added: [{ file: 'app/repo-sanitizer.test.js', line: FAKE_TOKEN }] }) } }));
  assert(r.code === 0 && r.notices.some((n) => n.includes('test file')), 'HR-5: a token-shaped fixture in a test file is a notice');
  r = gate.decide(comment(5, `Act only on this comment.\n${HANDLE}`), acked());
  assert(r.code === 0, 'HR-7: the lane sentence works in a comment body');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushedText: () => ({ messages: `Act only on this comment. ${HANDLE}`, added: [] }) } }));
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the lane sentence never excuses the handle in a commit message');
}

console.log('rule gate: login and PR facts');
{
  let r = gate.decide(comment(5, 'hi'), acked({ facts: { login: () => gate.APP_TOKEN } }));
  assert(r.code === 2 && r.stderr.includes('App installation token') && r.stderr.includes('HR-3'), 'HR-3: an App token\'s writes are refused, since its login can\'t be named');
  const head = '2026-12-11T08:00:00Z';
  const base = { pr: { user: { login: 'ABlueAgent' }, head: { sha: HEAD } }, runs: [], headDate: head };
  const review = (login, created) => ({ user: { login }, created_at: created, body: '## Independent review (Opus)\nrun 1' });
  let f = gate.prFactsFrom({ ...base, comments: [review('stranger', '2026-12-11T08:30:00Z')], reactions: [] });
  assert(!f.opusReview, 'HR-9: an Opus review comment by an outside account doesn\'t count');
  f = gate.prFactsFrom({ ...base, comments: [review('ABlueAgent', '2026-12-11T07:00:00Z')], reactions: [] });
  assert(!f.opusReview, 'HR-9: an Opus review from before the head commit doesn\'t count');
  f = gate.prFactsFrom({ ...base, comments: [review('ABlueAgent', '2026-12-11T08:30:00Z')], reactions: [] });
  assert(f.opusReview, 'HR-9: an agent login\'s Opus review since the head counts');
  const thumb = (created) => ({ user: { login: 'chatgpt-codex-connector[bot]' }, content: '+1', created_at: created });
  assert(!gate.prFactsFrom({ ...base, comments: [], reactions: [thumb('2026-12-11T07:59:00Z')] }).codexThumb, 'HR-9: a stale Codex 👍 from before the head doesn\'t count');
  assert(gate.prFactsFrom({ ...base, comments: [], reactions: [thumb('2026-12-11T08:10:00Z')] }).codexThumb, 'HR-9: a Codex 👍 since the head counts');
  const botComment = { user: { login: 'chatgpt-codex-connector[bot]' }, created_at: '2026-12-11T08:10:00Z', body: `Reviewed ${HEAD.slice(0, 7)}. Didn't find any major issues.` };
  assert(gate.prFactsFrom({ ...base, comments: [botComment], reactions: [] }).codexThumb, 'HR-9: Codex\'s no-major-issues comment naming the head counts as its pass');
  r = gate.decide(comment(5, 'READY TO MERGE (see D-091 for background)'), acked({ facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: false }) } }));
  assert(r.code === 2, 'HR-9: a passing mention of D-091 doesn\'t stand in for Codex\'s pass');
}

console.log('rule gate: smaller guards');
{
  const env = makeEnv();
  let r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(env.projectDir, 'agents.md') } }, env);
  assert(r.code === 2 && r.stderr.includes('GD-1:'), 'a file name in other letter case is still gated (Windows)');
  r = gate.decide(comment(5, 'hi'), { ...acked(), sessionId: undefined });
  assert(r.code === 2 && r.stderr.includes('session_id'), 'a guarded action with no session id is refused');
  const broken = makeEnv();
  fs.writeFileSync(path.join(broken.projectDir, 'docs', 'RULE-REGISTER.md'), '# broken\n');
  r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(broken.projectDir, 'docs', 'RULE-REGISTER.md') } }, broken);
  assert(r.code === 0 && r.notices.some((n) => n.includes('can\'t be parsed')), 'a broken register can still be fixed (rule-file edits pass with a notice)');
  r = gate.decide(bash('gh repo clone o/r'), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 0, '`gh repo clone` is a read, not a GitHub write');
  r = gate.decide(bash('gh secret set X --body y'), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 2 && r.stderr.includes('HR-3'), '`gh secret set` is a GitHub write');
  const env2 = acked();
  const msg = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'gh api repos/o/r/issues/5/comments -f body=x' },
    error: 'Exit code 1\ngh: API rate limit exceeded for user ID 1. (HTTP 403)' }, env2);
  assert(msg && gate.decide(comment(5, 'hi'), env2).code === 2, 'HR-4: a failed call\'s rate-limit error (PostToolUseFailure) sets the stop');
  const env3 = acked();
  const m3 = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'gh api x 2>&1' },
    tool_response: { stdout: 'gh: You have exceeded a secondary rate limit (HTTP 403)', stderr: '' } }, env3);
  assert(m3, 'HR-4: a rate-limit line sent to stdout (2>&1) also sets the stop');
}


console.log('rule gate: run 2 fixes');
{
  const noCodex = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: false }) } };
  let r = gate.decide(bash(`gh api repos/o/r/issues/5/comments --input - <<'EOF'\n{"body": "READY TO MERGE\\nall good"}\nEOF`), acked(noCodex));
  assert(r.code === 2 && r.stderr.includes('HR-9'), 'HR-9: a READY TO MERGE claim in a JSON heredoc on stdin is checked');
  r = gate.decide(bash('gh api repos/o/r/issues/5/comments --input - < body.json'), acked());
  assert(r.code === 2 && r.stderr.includes('pipe or a redirect'), 'a body redirected into stdin is refused');
  r = gate.decide(bash('cat b.md | gh pr comment 5 --body-file -'), acked());
  assert(r.code === 2 && r.stderr.includes('pipe or a redirect'), 'a body piped into stdin is refused');
  const blue = { facts: { login: () => 'ABlueAI' } };
  const gq = acked(blue);
  fs.writeFileSync(path.join(gq.projectDir, 'q.graphql'), 'mutation { addComment(input: {}) { clientMutationId } }');
  fs.writeFileSync(path.join(gq.projectDir, 'r.graphql'), 'query { viewer { login } }');
  r = gate.decide(bash('gh api graphql -F query=@q.graphql'), gq);
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'a GraphQL mutation read from a file is read and counts as a write');
  r = gate.decide(bash('gh api graphql -F query=@r.graphql'), gq);
  assert(r.code === 0, 'a GraphQL read from a file is read and is not a write');
  r = gate.decide(bash("gh api graphql -f query='mutation { addComment(input: {}) { clientMutationId } }'"), acked(blue));
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'an inline GraphQL mutation counts as a write');
  r = gate.decide(bash("gh api graphql -f query='query { viewer { login } }'"), acked(blue));
  assert(r.code === 0, 'an inline GraphQL read is not a write');
  const env = acked();
  const reg = fs.readFileSync(path.join(repoRoot, 'docs', 'RULE-REGISTER.md'), 'utf8').split('\n').filter((l) => /403/.test(l)).join('\n');
  const none = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'git grep -n "rate limit"' },
    tool_response: { stdout: reg + '\nAGENTS.md: On the first `403` or `429` that mentions a rate limit, a secondary rate limit', stderr: '' } }, env);
  assert(none === null && gate.decide(comment(5, 'hi'), env).code === 0, 'HR-4: repo rule text printed by git grep doesn\'t set the stop');
  const m = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'gh api x' },
    tool_response: { stdout: '{"message":"You have exceeded a secondary rate limit.","documentation_url":"https://docs.github.com","status":"403"}', stderr: '' } }, acked());
  assert(m, 'HR-4: an API error body with a rate limit on stdout sets the stop');
  let target = null;
  const e2 = makeEnv({ facts: { branch: () => 'claude/feature-x' } });
  r = gate.decide(bash('git push -u origin HEAD'), e2);
  target = (r.stderr.match(/push \(([^)]+)\)/) || [])[1];
  assert(target === 'claude/feature-x', '`git push origin HEAD` is keyed to the current branch, not HEAD');
  let src = null;
  gate.decide(bash('git push --signed origin feature'), acked({ facts: { head: (d, ref) => { src = ref; return HEAD; } } }));
  assert(src === 'feature', '`--signed` takes no value, so the refspec after the remote is still read');
}


console.log('rule gate: passes survive merges of main (Codex finding)');
{
  const c = (date, message, parents = 1) => ({ commit: { message, committer: { date } }, parents: Array.from({ length: parents }, () => ({})) });
  const work = c('2026-12-11T08:00:00Z', 'R6: fix');
  assert(gate.reviewedHeadDate([work]) === '2026-12-11T08:00:00Z', 'with no merges, the pass must postdate the head commit');
  assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', "Merge branch 'main' into claude/r6", 2)]) === '2026-12-11T08:00:00Z',
    'a later merge of main keeps the earlier pass');
  assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', "Merge remote-tracking branch 'origin/main' into x", 2),
    c('2026-12-11T09:30:00Z', 'Merge origin/main into claude/r6 (conflict in docs/PLAN-1.1.md)', 2)]) === '2026-12-11T08:00:00Z', 'several main merges in a row keep it too');
  assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', "Merge branch 'feature' into claude/r6", 2)]) === '2026-12-11T09:00:00Z',
    'a merge of another branch is new work, so the pass must postdate it');
  assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', 'Merge main tweaks by hand', 1)]) === '2026-12-11T09:00:00Z',
    'a one-parent commit that mentions main is new work');
  for (const other of ["Merge branch 'maintenance' into claude/r6", "Merge branch 'main-v2' into claude/r6",
    "Merge remote-tracking branch 'origin/claude/s20-main-window' into claude/r6", "Merge branch 'fix/main.js' into claude/r6"]) {
    assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', other, 2)]) === '2026-12-11T09:00:00Z',
      `a merge of a branch other than main is new work: ${other}`);
  }
  assert(gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', 'Merge origin/main', 2)]) === '2026-12-11T08:00:00Z',
    'a bare "Merge origin/main" message is a merge of main');
  const facts = gate.prFactsFrom({ pr: { user: { login: 'ABlueAgent' }, head: { sha: HEAD } }, runs: [], comments: [],
    reactions: [{ user: { login: 'chatgpt-codex-connector[bot]' }, content: '+1', created_at: '2026-12-11T08:30:00Z' }],
    headDate: gate.reviewedHeadDate([work, c('2026-12-11T09:00:00Z', "Merge branch 'main' into claude/r6", 2)]) });
  assert(facts.codexThumb, 'a Codex 👍 given before a main-only merge still counts');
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

// --- rework run 1 (PR #676, Blue, 2026-12-12) ---------------------------------------------------
console.log('rule gate: rework run 1 fixes');
{
  // Outside text on stdout (a comment body read with --jq, a commit message from git log) that
  // quotes gh's rate-limit error must not stop the session's GitHub writes.
  const quoted = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)';
  const read = (command, stdout) => {
    const env = acked();
    const msg = gate.postCheck({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '' } }, env);
    return { msg, env };
  };
  let x = read('gh api repos/o/r/issues/5/comments --jq \'.[].body\'', `NOT READY: GitHub rate limit\n${quoted}\nanother comment`);
  assert(x.msg === null && gate.decide(comment(5, 'hi'), x.env).code === 0, 'HR-4: a comment body read with gh api --jq that quotes gh\'s error doesn\'t set the stop');
  x = read('git log -3', `commit ${HEAD}\nAuthor: someone\n\n    ${quoted}\n`);
  assert(x.msg === null, 'HR-4: a commit message from git log that quotes gh\'s error doesn\'t set the stop');
  x = read('gh api repos/o/r/issues/comments/9 --jq .body', '{"message":"API rate limit exceeded","status":"403"}\nand more text');
  assert(x.msg === null, 'HR-4: an error-shaped line mixed with other stdout doesn\'t set the stop');
  x = read('gh api x 2>&1', `{"message":"API rate limit exceeded for user ID 1.","documentation_url":"https://docs.github.com","status":"403"}\n${quoted}\n`);
  assert(x.msg && gate.decide(comment(5, 'hi'), x.env).code === 2, 'HR-4: gh\'s own reply on stdout (error body and gh line, 2>&1) still sets the stop');
  x = read('gh api x 2>&1', '{"message":"Not Found","status":"404"}\ngh: Not Found (HTTP 404)');
  assert(x.msg === null, 'HR-4: a 404 on stdout is not a rate limit');
}

console.log('rule gate: rework run 1 fixes (the gate\'s own git calls)');
{
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', ...a], { encoding: 'utf8' });
  // CRITICAL: a push ref that starts with "-" never reaches the gate's own git calls as an option.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-crit-'));
  const repo = path.join(dir, 'repo');
  git('init', '-q', '-b', 'work', repo);
  git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'precious');
  const real = gate.realFacts(repo);
  const env = acked({ facts: { ...real, login: () => 'ABlueAgent' } });
  let r = gate.decide(bash(`cd '${repo}' && git push origin '+--output=${victim}:work'`), env);
  assert(r.code === 2 && r.stderr.includes('starts with "-"') && fs.readFileSync(victim, 'utf8') === 'precious',
    'a push ref starting with "-" is refused before any git call, and the file it names is untouched (real git)');
  let threw = '';
  try { real.head(repo, `--output=${victim}`); } catch (e) { threw = e.message; }
  assert(/can't be checked/.test(threw) && fs.readFileSync(victim, 'utf8') === 'precious', 'head() refuses a ref that starts with "-"');
  threw = '';
  try { real.pushedText(repo, `--output=${victim}`); } catch (e) { threw = e.message; }
  assert(/commit hash/.test(threw) && fs.readFileSync(victim, 'utf8') === 'precious', 'pushedText() takes only a commit hash');

  // pushedText() against real git: only the commits not on a remote, each added line with its file.
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-push-'));
  const origin = path.join(d2, 'origin.git'); const work = path.join(d2, 'work');
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'work', work);
  git('-C', work, 'remote', 'add', 'origin', origin);
  fs.mkdirSync(path.join(work, 'app'));
  fs.writeFileSync(path.join(work, 'app', 'old.js'), 'pushed line\n');
  git('-C', work, 'add', '-A'); git('-C', work, 'commit', '-q', '-m', 'already pushed');
  git('-C', work, 'push', '-q', 'origin', 'work');
  fs.writeFileSync(path.join(work, 'app', 'config.js'), `const t = '${FAKE_TOKEN}';\n`);
  fs.writeFileSync(path.join(work, 'app', 'x.test.js'), `const f = '${FAKE_TOKEN}';\n`);
  git('-C', work, 'add', '-A'); git('-C', work, 'commit', '-q', '-m', 'not yet pushed');
  const wf = gate.realFacts(work);
  const p = wf.pushedText(work, wf.head(work, 'HEAD'));
  assert(/not yet pushed/.test(p.messages) && !/already pushed/.test(p.messages), 'pushedText reads only the commits not yet on a remote (real git)');
  assert(p.added.some((a) => a.file === 'app/config.js' && a.line.includes(FAKE_TOKEN)) && p.added.some((a) => a.file === 'app/x.test.js')
    && !p.added.some((a) => a.line === 'pushed line'), 'pushedText gives each added line with its file (real git)');
  r = gate.decide(bash(`cd '${work}' && git push origin work`), acked({ facts: { ...wf, login: () => 'ABlueAgent' } }));
  assert(r.code === 2 && r.stderr.includes('HR-5') && r.stderr.includes('app/config.js'), 'HR-5: a real push holding a token in app/config.js is refused (real git)');

  // The login: gh missing is "could not read", and an empty login never passes.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-gate-path-'));
  const saved = process.env.PATH;
  let msg = '';
  process.env.PATH = empty;
  try { gate.realFacts(empty).login(); } catch (e) { msg = e.message; } finally { process.env.PATH = saved; }
  assert(/could not read the GitHub login/.test(msg), 'realFacts().login() with no gh on PATH refuses (could not read the GitHub login)');
  const noLogin = acked({ facts: { login: () => '' } });
  r = gate.decide(comment(5, 'hi'), noLogin);
  assert(r.code === 2 && r.stderr.includes('HR-3') && !fs.existsSync(path.join(gate.sessionDir(noLogin), 'STOP-rate-limit')), 'HR-3: an empty login is refused, without a rate-limit stop');
}

console.log('rule gate: rework run 1 fixes (what the gate reads)');
{
  const blue = { facts: { login: () => 'ABlueAI' } };
  const ps = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } });
  const isHr3 = (r) => r.code === 2 && r.stderr.includes('HR-3');
  // Network paths are never opened.
  for (const [label, cmd] of [
    ['a -F body=@ network file', 'gh api repos/o/r/issues/5/comments -F body=@//host/share/b.md'],
    ['a --body-file network file', 'gh pr comment 5 --body-file //host/share/b.md'],
    ['a cd to a network path', 'cd //host/share && gh pr comment 5 --body hi'],
    ['git -C a network path', 'git -C //host/share push origin x'],
  ]) {
    const r = gate.decide(bash(cmd), acked());
    assert(r.code === 2 && /network path/.test(r.stderr), `${label} is refused before it is opened`);
  }
  // Wrappers, loops and conditionals.
  for (const [label, call] of [
    ['a for loop', bash('for n in 5; do gh pr comment 5 --body hi; done')],
    ['an if', bash('if true; then gh pr comment 5 --body hi; fi')],
    ['timeout', bash('timeout 120 gh pr comment 5 --body hi')],
    ['bash -lc', bash('bash -lc "gh pr comment 5 --body hi"')],
    ['a PowerShell assignment', ps('$r = gh api repos/o/r/issues/5/comments -f body=hi')],
    ['pwsh -Com', bash('pwsh -Com "gh pr comment 5 --body hi"')],
  ]) assert(isHr3(gate.decide(call, acked(blue))), `HR-3: a GitHub write inside ${label} is read`);
  // xargs adds words from stdin, which can name the PR, the body or another repository (rework 13).
  let r = gate.decide(bash('echo 5 | xargs -n 1 gh pr comment --body hi'), acked());
  assert(r.code === 2 && r.stderr.includes('xargs adds words from stdin'), 'a GitHub write under xargs is refused as unreadable');
  r = gate.decide(ps('iex "gh pr comment 5 --body hi"'), acked());
  assert(r.code === 2 && r.stderr.includes('can\'t read this command'), 'a GitHub write through iex is refused as unreadable');
  r = gate.decide(bash('env -S "gh pr comment 5 --body hi"'), acked());
  assert(r.code === 2 && r.stderr.includes('can\'t read this command'), 'a GitHub write through env -S is refused as unreadable');
  r = gate.decide(bash('gh pr comment 5 --body "never closed'), acked());
  assert(r.code === 2 && r.stderr.includes('unclosed'), 'an unclosed quote around a GitHub write is refused');
  r = gate.decide(ps("Start-Process firefox -ArgumentList '-P','Mako'"), acked());
  assert(r.code === 2 && r.stderr.includes('HR-8'), 'HR-8: Start-Process firefox with the Mako profile is refused');
  r = gate.decide(bash('cmd /c start firefox -P Mako'), acked());
  assert(r.code === 2 && r.stderr.includes('HR-8'), 'HR-8: cmd /c start firefox with the Mako profile is refused');
  for (const cmd of ['GH_TOKEN=x gh pr comment 5 --body hi', 'export GH_TOKEN=x && gh pr comment 5 --body hi']) {
    r = gate.decide(bash(cmd), acked());
    assert(isHr3(r) && r.stderr.includes('GH_TOKEN'), `HR-3: a write that sets gh's token is refused (${cmd.split(' ')[0]})`);
  }
  // Text the words lose: a heredoc inside $(...), variables, other substitutions, PowerShell escapes.
  r = gate.decide(bash(`gh pr comment 5 --body "$(cat <<'EOF'\nhi ${HANDLE}\nEOF\n)"`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in a heredoc inside $(...) is refused');
  const red = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'failure' }], opusReview: true, codexThumb: true }) } };
  r = gate.decide(bash(`gh pr comment 5 --body "$(cat <<'EOF'\nREADY TO MERGE\nEOF\n)"`), acked(red));
  assert(r.code === 2 && r.stderr.includes('HR-9'), 'HR-9: READY TO MERGE in a heredoc inside $(...) is checked');
  r = gate.decide(bash('gh api repos/o/r/issues/5/comments -f body="$(cat b.md)"'), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a body made by a command substitution is refused');
  r = gate.decide(bash('gh pr comment 5 --body "$b"'), acked());
  assert(r.code === 2 && r.stderr.includes('variable'), 'a body made from a variable is refused');
  r = gate.decide(bash("gh pr comment 5 --body 'Fixed `x` here'"), acked());
  assert(r.code === 0, 'backticks inside single quotes are text, not a substitution');
  r = gate.decide(ps(`gh pr comment 5 --body "Thanks\`n${HANDLE} review"`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle after a PowerShell `n is refused');
  r = gate.decide(ps('gh pr comment 5 --body "Status`nREADY TO MERGE"'), acked(red));
  assert(r.code === 2 && r.stderr.includes('HR-9'), 'HR-9: READY TO MERGE after a PowerShell `n is checked');
  // stdin by name, and files that aren't plain files.
  for (const [label, cmd] of [
    ['--body-file /dev/stdin', `gh pr comment 5 --body-file /dev/stdin <<'EOF'\nhi ${HANDLE}\nEOF`],
    ['-F body=@/dev/stdin', `gh api repos/o/r/issues/5/comments -F body=@/dev/stdin <<'EOF'\nhi ${HANDLE}\nEOF`],
    ['--input /dev/stdin', `gh api repos/o/r/issues/5/comments --input /dev/stdin <<'EOF'\n{"body": "hi ${HANDLE}"}\nEOF`],
  ]) {
    r = gate.decide(bash(cmd), acked());
    assert(r.code === 2 && r.stderr.includes('HR-7'), `HR-7: a heredoc body read as ${label} is checked`);
  }
  r = gate.decide(bash('cat b.md | gh pr comment 5 --body-file /dev/stdin'), acked());
  assert(r.code === 2 && r.stderr.includes('pipe or a redirect'), 'a body piped into /dev/stdin is refused');
  const fe = acked();
  fs.mkdirSync(path.join(fe.projectDir, 'folder'));
  r = gate.decide(bash('gh pr comment 5 --body-file folder'), fe);
  assert(r.code === 2 && r.stderr.includes('not a plain file'), 'a body "file" that is a folder or device is refused');
  r = gate.decide(bash('cp draft.md b.md && gh pr comment 5 --body-file b.md'), acked());
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'a body file copied by the same command is refused');
  r = gate.decide(bash('gh workflow run ci.yml -F ref=main'), acked());
  assert(r.code === 0, '`gh workflow run -F` is a field, not a body file');
}

console.log('rule gate: rework run 1 fixes (READY TO MERGE, PR text and MCP)');
{
  const red = { facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'a', status: 'completed', conclusion: 'failure' }], opusReview: true, codexThumb: true }) } };
  const check = (checks) => ({ facts: { prFacts: () => ({ author: 'ABlueAgent', headSha: HEAD, checks, opusReview: true, codexThumb: true }) } });
  for (const line of ['- **Ready to merge:** READY TO MERGE (CI green)', '**Ready to merge:** yes', '✅ READY TO MERGE', '- 🔴 READY TO MERGE: all passes']) {
    const r = gate.decide(comment(5, line), acked(red));
    assert(r.code === 2 && r.stderr.includes('HR-9'), `HR-9: "${line}" is a claim and is checked`);
  }
  for (const line of ['- **Ready to merge:** NOT READY: waits for Codex', 'Ready to merge once CI is green? Not yet.']) {
    assert(gate.decide(comment(5, line), acked(red)).code === 0, `HR-9: "${line}" is not a claim`);
  }
  let r = gate.decide(comment(5, 'READY TO MERGE'), acked(check([])));
  assert(r.code === 2 && r.stderr.includes('no check runs'), 'HR-9: a claim with no check runs on the head is refused');
  r = gate.decide(comment(5, 'READY TO MERGE'), acked(check([{ name: 'App tests (Windows)', status: 'in_progress', conclusion: null }])));
  assert(r.code === 2 && r.stderr.includes('checks not green'), 'HR-9: a claim while a check is still running is refused');
  r = gate.decide(bash("gh api -X PATCH repos/o/r/pulls/5 -F draft=false -f body='READY TO MERGE'"), acked(red));
  assert(r.code === 2 && r.stderr.includes('HR-9'), 'HR-9: a claim sent while marking a PR ready is checked');
  const pe = acked();
  fs.writeFileSync(path.join(pe.projectDir, 'tldr.md'), `hi ${HANDLE}`);
  r = gate.decide(bash('gh api -X PATCH repos/o/r/pulls/5 -F body=@tldr.md'), pe);
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: a PR body edited through PATCH pulls/N is checked');
  r = gate.decide(bash('gh pr edit 5 --body-file tldr.md'), pe);
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: a PR body edited through gh pr edit is checked');
  // The Codex-lane exception covers comments only.
  const lane = `Act only on this comment. ${HANDLE} please fix`;
  r = gate.decide(bash(`gh pr comment 5 --body '${lane}'`), acked());
  assert(r.code === 0 && r.notices.some((n) => n.includes('HR-7')), 'HR-7: a Codex-lane comment passes with a notice');
  r = gate.decide(bash(`gh pr edit 5 --body '${lane}'`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the lane sentence does not let the handle into a PR body');
  r = gate.decide(bash(`gh issue create --title t --body '${lane}'`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the lane sentence does not let the handle into a new issue');
  r = gate.decide(bash(`gh label create 'ask ${HANDLE}'`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in a label name is refused');
  // GraphQL writes keep their text.
  r = gate.decide(bash(`gh api graphql -f query='mutation { addComment(input: {subjectId: "x", body: "${HANDLE}"}) { clientMutationId } }'`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in a GraphQL mutation is refused');
  // GitHub MCP tools.
  const mcp = (name, input) => ({ hook_event_name: 'PreToolUse', tool_name: `mcp__github__${name}`, tool_input: input });
  r = gate.decide(mcp('create_and_submit_pull_request_review', { owner: 'o', repo: 'r', pullNumber: 5 }), acked());
  assert(r.code === 2 && r.stderr.includes('HR-1'), 'HR-1: an MCP tool that submits a review is refused');
  r = gate.decide(mcp('run_workflow', { owner: 'o', repo: 'r' }), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'HR-3: an MCP tool with an unlisted verb counts as a write');
  r = gate.decide(mcp('get_issue', { owner: 'o', repo: 'r', issue_number: 5 }), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 0, 'an MCP read is not a write');
  r = gate.decide(mcp('add_issue_comment', { owner: 'o', repo: 'r', issue_number: 5, body: `hi ${HANDLE}` }), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in an MCP comment is refused');
  r = gate.decide(mcp('push_files', { owner: 'o', repo: 'r', branch: 'claude/test-branch', files: [{ path: 'app/config.js', content: FAKE_TOKEN }] }), acked());
  assert(r.code === 2 && r.stderr.includes('HR-5'), 'HR-5: a token pushed through MCP push_files is refused');
  r = gate.decide(mcp('push_files', { owner: 'o', repo: 'r', branch: 'claude/test-branch', files: [{ path: 'app/x.test.js', content: FAKE_TOKEN }] }), acked());
  assert(r.code === 0 && r.notices.some((n) => n.includes('HR-5')), 'HR-5: a token-shaped fixture in an MCP-pushed test file is a notice');
  r = gate.decide(mcp('update_pull_request', { owner: 'o', repo: 'r', pullNumber: 7, draft: false }), makeEnv());
  assert(r.code === 2 && r.stderr.includes('pr-ready (7)'), 'an MCP update_pull_request with draft false shows the pr-ready card');
  const me = acked();
  const m = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__github__add_issue_comment', tool_input: {},
    error: 'POST https://api.github.com/repos/o/r/issues/5/comments: 403 You have exceeded a secondary rate limit' }, me);
  assert(m && gate.decide(comment(5, 'hi'), me).code === 2, 'HR-4: a failed MCP call\'s rate-limit error sets the stop');
  const ge = acked();
  const g = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'gh pr create --title t --body b' },
    error: 'Exit code 1\npull request create failed: HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/graphql)' }, ge);
  assert(g && gate.decide(comment(5, 'hi'), ge).code === 2, 'HR-4: go-gh\'s "HTTP 403:" rate-limit error (gh pr, gh issue) sets the stop');
  const qe = acked();
  const q = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'git grep -n "rate limit"; false' },
    error: 'Exit code 1\nAGENTS.md: On the first `403` or `429` that mentions a rate limit, a secondary rate limit' }, qe);
  assert(q === null, 'HR-4: rule text in a failed call\'s output doesn\'t set the stop');
}

console.log('rule gate: rework run 1 fixes (state, commits and the real hook)');
{
  // A commit whose directory can't be placed is refused, not checked in the wrong folder.
  let r = gate.decide(bash('cd "$D" && git commit -m x'), acked({ facts: { stagedFiles: () => [] } }));
  assert(r.code === 2 && r.stderr.includes('which directory this commit'), 'a commit after a cd to a variable path is refused');
  r = gate.decide(bash('git -C not-made-yet commit -m x'), acked());
  assert(r.code === 2 && r.stderr.includes('doesn\'t exist yet'), 'a commit in a folder that doesn\'t exist yet is refused with the reason');
  // A broken register lets only the register itself be edited.
  const env = makeEnv();
  fs.writeFileSync(path.join(env.projectDir, 'docs', 'RULE-REGISTER.md'), '# broken\n');
  r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(env.projectDir, 'AGENTS.md') } }, env);
  assert(r.code === 2, 'a broken register refuses an edit to AGENTS.md');
  r = gate.decide({ tool_name: 'Edit', tool_input: { file_path: path.join(env.projectDir, 'docs', 'RULE-REGISTER.md') } }, env);
  assert(r.code === 0 && r.notices.some((n) => n.includes('can\'t be parsed')), 'a broken register can still be fixed (an edit to it alone passes)');
  // The real hook: a passing notice reaches the agent, and a post-call rate-limit reply stops writes.
  const proj = tmpProject();
  fs.writeFileSync(path.join(proj, 'docs', 'RULE-REGISTER.md'), '# broken\n');
  const run = (input) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: 's', cwd: proj, ...input }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: proj } });
  const e = run({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'docs', 'RULE-REGISTER.md') } });
  let out = {};
  try { out = JSON.parse(e.stdout); } catch { /* checked below */ }
  assert(e.status === 0 && out.hookSpecificOutput && /can't be parsed/.test(out.hookSpecificOutput.additionalContext || ''), 'a passing notice goes to the agent as additionalContext (real hook)');
  const post = run({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'gh api repos/o/r/issues/5/comments -f body=x' },
    error: 'Exit code 1\ngh: API rate limit exceeded for user ID 1. (HTTP 403)' });
  assert(post.status === 0 && /rate-limit/.test(post.stdout) && fs.existsSync(path.join(proj, '.mako-rule-gate', 's', 'STOP-rate-limit')),
    'HR-4: a failed call\'s rate-limit reply saves the stop (real hook, PostToolUseFailure)');
}

console.log('rule gate: rework run 2 fixes');
{
  // Rate-limit shapes count only at the start of a line in a failed shell call's output.
  for (const [label, line] of [
    ['go-gh\'s shape', 'app/rule-gate.test.js:1045:    error: \'Exit code 1\\npull request create failed: HTTP 403: API rate limit exceeded for user ID 1.\''],
    ['the API URL shape', 'app/rule-gate.test.js:1040:    error: \'POST https://api.github.com/repos/o/r/issues/5/comments: 403 You have exceeded a secondary rate limit\''],
    ['the JSON error body', 'app/rule-gate.test.js:486:    tool_response: { stdout: \'{"message":"You have exceeded a secondary rate limit.","status":"403"}\''],
  ]) {
    const env = acked();
    const m = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'git grep -n "rate limit" -- app; node app/rule-gate.test.js' },
      error: `Exit code 1\n${line}` }, env);
    assert(m === null && gate.decide(comment(5, 'hi'), env).code === 0, `HR-4: ${label} quoted after a grep prefix in a failed call doesn't set the stop`);
  }
  const je = acked();
  const jm = gate.postCheck({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'gh api repos/o/r/issues/5/comments -f body=x' },
    error: 'Exit code 1\n{"message":"You have exceeded a secondary rate limit.","documentation_url":"https://docs.github.com","status":"403"}' }, je);
  assert(jm && gate.decide(comment(5, 'hi'), je).code === 2, 'HR-4: a failed call whose output line is GitHub\'s JSON rate-limit body sets the stop');

  // "Move" or "Copy" in a title is not a command that writes the body file.
  const we = acked();
  fs.writeFileSync(path.join(we.projectDir, 'b.md'), 'A plain body.');
  let r = gate.decide(bash("gh api repos/o/r/issues/5/comments -f title='S12: Move the sweeper' -F body=@b.md"), we);
  assert(r.code === 0, 'a title holding "Move" is not a command that writes the body file');
  r = gate.decide(bash('gh pr comment 5 --body-file b.md # Copy edits b.md'), we);
  assert(r.code === 0, 'the word "Copy" before the body file\'s name is not a writer');
  r = gate.decide(bash("sed -i 's/a/b/' b.md && gh pr comment 5 --body-file b.md"), we);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'a body file edited in place by the same command is refused');
  r = gate.decide({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'Get-Content d.md | Out-File b.md; gh pr comment 5 --body-file b.md' } }, we);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'a body file written by Out-File in the same command is refused');

  // An unquoted heredoc is expanded by bash, so one holding "$" or a backtick can't be read.
  r = gate.decide(bash('gh pr comment 5 --body "$(cat <<EOF\n$(cat review.md)\nEOF\n)"'), acked());
  assert(r.code === 2 && r.stderr.includes('unquoted heredoc'), 'a substitution inside an unquoted heredoc body is refused');
  r = gate.decide(bash('gh pr comment 5 --body "$(cat <<EOF\nNotes: $NOTE\nEOF\n)"'), acked());
  assert(r.code === 2 && r.stderr.includes('can\'t'), 'a variable inside an unquoted heredoc body is refused');
  r = gate.decide(bash('gh pr comment 5 --body "$(cat <<EOF\nPlain text only.\nEOF\n)"'), acked());
  assert(r.code === 0, 'an unquoted heredoc with nothing to expand passes');
  r = gate.decide(bash(`gh pr comment 5 --body "$(cat <<EOF\nPlain ${HANDLE}\nEOF\n)"`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: the handle in an unquoted heredoc with nothing to expand is still read');
  r = gate.decide(bash("gh pr comment 5 --body-file - <<EOF\nhi $NOTE\nEOF"), acked());
  assert(r.code === 2 && r.stderr.includes('unquoted'), 'a stdin heredoc with an unquoted delimiter and a "$" is refused');
  r = gate.decide(bash("gh pr comment 5 --body-file - <<'EOF'\nIt costs $5 and `x` is fine.\nEOF"), acked());
  assert(r.code === 0, 'a stdin heredoc with a quoted delimiter is literal text and passes');
  // A quoted heredoc's own ")", apostrophes and backticks are body text, not shell code.
  r = gate.decide(bash("gh issue comment 5 --body \"$(cat <<'EOF'\n1) it's fixed\n2) `x` is renamed\nEOF\n)\""), acked());
  assert(r.code === 0, 'a quoted heredoc body with "1)", an apostrophe and backticks passes');
  r = gate.decide(bash("gh pr comment 5 --body \"$(cat <<'EOF'\n1) it's fixed\nEOF\n)$(cat extra.md)\""), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a real substitution after a quoted heredoc body is still found');

  // A GraphQL query made by a command substitution isn't a read.
  r = gate.decide(bash('gh api graphql -f query="$(cat q.graphql)"'), acked());
  assert(r.code === 2 && r.stderr.includes('GraphQL'), 'a GraphQL query made by a command substitution is refused');
  r = gate.decide(bash('gh api graphql -f query="$(cat q.graphql)"'), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 2, 'a GraphQL call from a substitution under the ABlueAI login is refused');
  r = gate.decide(bash("gh api graphql -f query='query { viewer { login } }'"), acked({ facts: { login: () => 'ABlueAI' } }));
  assert(r.code === 0, 'an inline GraphQL read is still a read');
  r = gate.decide(bash(`gh api graphql -f query="$(cat <<'EOF'\nmutation { addComment(input: {subjectId: "x", body: "${HANDLE}"}) { clientMutationId } }\nEOF\n)"`), acked());
  assert(r.code === 2 && r.stderr.includes('HR-7'), 'HR-7: a GraphQL mutation in a quoted heredoc is read');

  // A literal "$" is refused with a reason that doesn't claim it is a variable.
  r = gate.decide(bash("gh pr comment 5 --body 'costs $5'"), acked());
  assert(r.code === 2 && r.stderr.includes('holds a "$"'), 'a literal "$" in an inline body is refused, saying it holds a "$"');
}

console.log('rule gate: rework run 3 fixes');
{
  // A copy the shell runs, however it is grouped, wrapped or nested, writes the body file.
  const we = acked();
  fs.writeFileSync(path.join(we.projectDir, 'b.md'), 'An older, harmless body.');
  for (const cmd of [
    '(cp draft.md b.md) && gh pr comment 5 --body-file b.md',
    '{ cp draft.md b.md; } && gh pr comment 5 --body-file b.md',
    'if true; then cp draft.md b.md; fi; gh pr comment 5 --body-file b.md',
    'timeout 5 cp draft.md b.md; gh pr comment 5 --body-file b.md',
    "bash -c 'cp draft.md b.md && gh pr comment 5 --body-file b.md'",
    'cp -t . b.md && gh pr comment 5 --body-file b.md',
  ]) {
    const r = gate.decide(bash(cmd), we);
    assert(r.code === 2 && r.stderr.includes('earlier call'), `a body file written in the same call is refused: ${cmd.split(' &&')[0].split(';')[0]}`);
  }
  for (const cmd of ['cp -d b.md keep.md && gh pr comment 5 --body-file b.md', 'cp draft.md out/ && gh pr comment 5 --body-file b.md']) {
    assert(gate.decide(bash(cmd), we).code === 0, `a copy that doesn't write the body file passes: ${cmd.split(' &&')[0]}`);
  }
  let r = gate.decide({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'Copy-Item -Destination b.md -Path draft.md; gh pr comment 5 --body-file b.md' } }, we);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'Copy-Item with -Destination before -Path is still a writer');

  // "<<" inside quotes or a comment is not a heredoc, so it hides no substitution.
  r = gate.decide(bash("gh pr comment 5 --body \"x <<'E'\n$(cat review.md)\nE\n\""), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a "<<" inside double quotes doesn\'t hide the substitution after it');
  r = gate.decide(bash("# note <<'X'\ngh pr comment 5 --body \"$(cat review.md)\"\nX"), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a "<<" inside a comment doesn\'t hide the substitution after it');
  // A nested shell's own substitutions are found, though the outer call holds them in single quotes.
  r = gate.decide(bash("bash -c 'gh pr comment 5 --body \"$(cat review.md)\"'"), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a substitution inside `bash -c \'...\'` is found');
  r = gate.decide(bash('gh api graphql -f query="$(cat q.graphql)"'), acked());
  assert(r.code === 2 && r.stderr.includes('-F query=@'), 'a GraphQL refusal says how to send the query instead');
}

console.log('rule gate: rework run 4 fixes');
{
  // A copy into a folder named without a trailing slash writes the file of the same name in it.
  const we = acked();
  fs.mkdirSync(path.join(we.projectDir, 'out'));
  fs.writeFileSync(path.join(we.projectDir, 'out', 'b.md'), 'An older, harmless body.');
  fs.writeFileSync(path.join(we.projectDir, 'b.md'), 'An older, harmless body.');
  let r;
  for (const cmd of ['cp drafts/b.md out && gh pr comment 5 --body-file out/b.md', 'mv drafts/b.md out && gh pr comment 5 --body-file out/b.md']) {
    r = gate.decide(bash(cmd), we);
    assert(r.code === 2 && r.stderr.includes('earlier call'), `a copy into an existing folder writes the body file: ${cmd.split(' &&')[0]}`);
  }
  r = gate.decide({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'Copy-Item drafts\\b.md -Destination out; gh pr comment 5 --body-file out/b.md' } }, we);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'Copy-Item -Destination <existing folder> writes the body file');
  for (const cmd of ['cp -d b.md keep.md && gh pr comment 5 --body-file b.md', 'cp draft.md out/ && gh pr comment 5 --body-file b.md', 'cp drafts/x.md out && gh pr comment 5 --body-file b.md']) {
    assert(gate.decide(bash(cmd), we).code === 0, `a copy that doesn't write the body file still passes: ${cmd.split(' &&')[0]}`);
  }
  // After a cd the gate can't tell what the destination names, so it counts it as a folder.
  r = gate.decide(bash('cd drafts && cp b.md ../out && cd .. && gh pr comment 5 --body-file out/b.md'), we);
  assert(r.code === 2 && r.stderr.includes('earlier call'), 'after a cd, a copy\'s destination counts as a folder');

  // Every shell level's own text is read for a GraphQL substitution, not only the outermost.
  r = gate.decide(bash("bash -c 'gh api graphql -f query=\"$(cat q.graphql)\"'"), acked());
  assert(r.code === 2 && r.stderr.includes('GraphQL'), 'a GraphQL query made by a substitution inside `bash -c` is refused');
  r = gate.decide(bash('bash -c "bash -c \\"gh pr comment 5 --body \'\\$(cat x)\'\\""'), acked());
  assert(r.code === 2 && r.stderr.includes('command substitution'), 'a substitution only the middle shell level runs is found');

  // A "cat <<'EOF'" substitution counts as literal text only when it is that one heredoc and nothing else.
  for (const [label, cmd] of [
    ['a file named after the heredoc', "gh pr comment 5 --body \"$(cat <<'EOF' review.md\nx\nEOF\n)\""],
    ['a pipe after it', "gh pr comment 5 --body \"$(cat <<'EOF' | sed 's/^X/Y/'\nX\nEOF\n)\""],
    ['a second command after the heredoc', "gh pr comment 5 --body \"$(cat <<'EOF'\nx\nEOF\ncat review.md\n)\""],
  ]) {
    r = gate.decide(bash(cmd), acked());
    assert(r.code === 2 && r.stderr.includes('command substitution'), `a heredoc cat with ${label} is refused`);
  }
  r = gate.decide(bash("gh pr comment 5 --body \"$(cat <<'EOF'\nplain text\nEOF\n)\""), acked());
  assert(r.code === 0, 'a lone quoted heredoc cat still passes');
  r = gate.decide(bash("gh pr comment 5 --body \"$(cat <<-'EOF'\n\tplain text\n\tEOF\n)\""), acked());
  assert(r.code === 0, 'a lone quoted "<<-" heredoc cat with a tab-indented end still passes');
}

console.log('rule gate: rework run 5 fixes');
{
  // Bash ends a heredoc at its first delimiter line and runs the rest, so a body line that reads as
  // the delimiter means a second command, however the substitution ends.
  let r;
  for (const [label, cmd] of [
    ['a quoted delimiter repeated', "gh pr comment 5 --body \"$(cat <<'EOF'\nx\nEOF\ncat review.md\nEOF\n)\""],
    ['an unquoted delimiter repeated', 'gh pr comment 5 --body "$(cat <<EOF\nx\nEOF\ncat review.md\nEOF\n)"'],
    ['a "<<-" delimiter repeated, tab-indented', "gh pr comment 5 --body \"$(cat <<-'EOF'\n\tx\n\tEOF\ncat review.md\nEOF\n)\""],
    ['an unquoted delimiter made by a backslash line-join', 'gh pr comment 5 --body "$(cat <<EOF\nEO\\\nF\ncat review.md\nEOF\n)"'],
    ['an unquoted body that joins lines with a backslash', `gh pr comment 5 --body "$(cat <<EOF\na${HANDLE.slice(0, 2)}\\\n${HANDLE.slice(2)}\nEOF\n)"`],
  ]) {
    r = gate.decide(bash(cmd), acked());
    // The two line-join forms are refused earlier since rework run 6, as a call it can't read.
    assert(r.code === 2 && /command substitution|unquoted delimiter/.test(r.stderr), `a heredoc cat with ${label} is refused`);
  }
  r = gate.decide(bash('gh pr comment 5 --body-file - <<EOF\nhi \\\nthere\nEOF'), acked());
  assert(r.code === 2 && r.stderr.includes('backslash'), 'a stdin heredoc with an unquoted delimiter and a backslash is refused');
  // A quoted heredoc is literal: a backslash, or a line that only starts like the delimiter, still passes.
  for (const [label, cmd] of [
    ['a backslash in a quoted body', "gh pr comment 5 --body \"$(cat <<'EOF'\nC:\\Users\\x and a line ending in \\\nEOF\n)\""],
    ['a line that only starts with the delimiter', "gh pr comment 5 --body \"$(cat <<'EOF'\nEOF is not alone here\nEOFX\nEOF\n)\""],
  ]) {
    r = gate.decide(bash(cmd), acked());
    assert(r.code === 0, `a lone quoted heredoc cat with ${label} still passes`);
  }
  r = gate.decide(bash("gh pr comment 5 --body-file - <<'EOF'\nC:\\Users\\x\nEOF"), acked());
  assert(r.code === 0, 'a stdin heredoc with a quoted delimiter and a backslash still passes');
}

console.log('rule gate: rework run 6 fixes');
{
  // The splitter ignores a carriage return at the end of a delimiter line and bash doesn't, so a
  // heredoc cat with one is refused: bash may run on to a later delimiter and a command after it.
  let r;
  for (const [label, cmd] of [
    ['a quoted delimiter', "gh pr comment 5 --body \"$(cat <<'EOF'\nx\nEOF\r\n)\" \"\nEOF\ncat review.md\n)\""],
    ['an unquoted delimiter', 'gh pr comment 5 --body "$(cat <<EOF\nx\nEOF\r\n)" "\nEOF\ncat review.md\n)"'],
  ]) {
    r = gate.decide(bash(cmd), acked());
    // Refused by the call-wide carriage-return check since rework run 7, before the substitution one.
    assert(r.code === 2 && /command substitution|carriage return/.test(r.stderr), `a heredoc cat whose delimiter line ends in a carriage return is refused (${label})`);
  }
  // Bash joins "EO\" and "F" in an unquoted heredoc into its delimiter and runs the gh line after
  // it; the splitter reads that line as heredoc text, so the call is refused as unreadable.
  r = gate.decide(bash('cat >/dev/null <<EOF\nEO\\\nF\ngh pr comment 5 --body-file review.md\nEOF'), acked());
  assert(r.code === 2 && r.stderr.includes('unquoted delimiter'), 'a gh command hidden behind a backslash line-join in an unquoted heredoc is refused');
  // A quoted heredoc joins nothing, and a plain line continuation without a heredoc is fine.
  r = gate.decide(bash("cat >/dev/null <<'EOF'\nEO\\\nF\ngh pr comment 5 --body-file review.md\nEOF"), acked());
  assert(r.code === 0, 'the same text in a quoted heredoc is only text, and passes');
  const ce = acked();
  fs.writeFileSync(path.join(ce.projectDir, 'b.md'), 'A plain body.');
  r = gate.decide(bash('gh pr comment 5 \\\n  --body-file b.md'), ce);
  assert(r.code === 0, 'a gh command split over lines with "\\" and no heredoc still passes');
}

console.log('rule gate: rework run 7 fixes');
{
  // Calls where bash runs a hidden gh line and the gate at b687df5 let the call through: a sample
  // from a differential test of the gate against bash 5 on Linux (5,472 heredoc variants; the gate
  // at b687df5 let 232 through, all from a carriage return or a backslash line-join, and this gate
  // lets none). Nothing is run here: the gate only reads the text.
  const env = acked();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  for (const cmd of [
    "cat >/dev/null <<EOF\nx\nEOF\r\n: \"\nEOF\ngh pr comment 5 --body-file r.md\n# \"\n",
    "cat >/dev/null <<EOF\nx\nEOF\r\n: '\nEOF\ngh pr comment 5 --body-file r.md\n# '\n",
    "cat >/dev/null <<'EOF'\nx\nEOF\r\n: \"\nEOF\ngh pr comment 5 --body-file r.md\n# \"\n",
    "cat >/dev/null <<'EOF'\nx\nEOF\r\n: '\nEOF\ngh pr comment 5 --body-file r.md\n# '\n",
    "cat >/dev/null <<12\nx\n1\\\n2\ngh pr comment 5 --body-file r.md\n12\n",
    "bash -c 'gh() { echo HIDDEN_GH_RAN; }\ncat >/dev/null <<12\nx\n1\\\n2\ngh pr comment 5 --body-file r.md\n12\n'\n",
  ]) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && /carriage return|line ending in/.test(r.stderr), `a heredoc that bash ends before the gate's parser does is refused: ${JSON.stringify(cmd).slice(0, 48)}`);
  }
  // run 7's other triggers: a quoted program name, and a delimiter that starts with a digit.
  let r = gate.decide(bash("cat >/dev/null <<EOF\nEO\\\nF\ng''h pr comment 5 --body-file r.md\nEOF"), env);
  assert(r.code === 2 && r.stderr.includes('line ending in'), 'a hidden command whose name is spelled with quotes (g\'\'h) is refused');
  r = gate.decide(bash('cat >/dev/null <<12\n1\\\n2\ngh pr comment 5 --body-file r.md\n12'), env);
  assert(r.code === 2 && r.stderr.includes('line ending in'), 'a delimiter that starts with a digit is still found');
  // Ordinary forms still pass: a quoted heredoc with a line ending in a backslash, a here-string
  // with a line continuation, and a heredoc with plain line ends.
  for (const [label, cmd] of [
    ['a quoted heredoc with a line ending in \\', "cat >/dev/null <<'EOF'\nEO\\\nF\nEOF"],
    ['a here-string with a line continuation', 'cat <<<"text" \\\n  >/dev/null'],
    ['an unquoted heredoc with plain line ends', 'cat >/dev/null <<EOF\nplain\nEOF'],
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${label} still passes`);
  }
}

console.log('rule gate: rework run 8 fixes');
{
  // Calls where bash runs a hidden gh line and the gate at 6b1281d let the call through, from the
  // same differential test widened to 7,104 variants (the gate at 6b1281d let 124 through, this
  // gate lets none): a backslash-newline inside the delimiter word, which bash drops before it
  // reads the word, and a delimiter word that bash reads with its spaces ($, backtick or "(").
  const env = acked();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  for (const cmd of [
    "cat >/dev/null <<\\\nEOF\nx\nEOF\ng''h pr comment 5 --body-file r.md\n",
    "cat >/dev/null <<E\\\nOF\nx\nEOF\ng''h pr comment 5 --body-file r.md\nE\nOF\n",
    "cat >/dev/null <<\"E\\\nOF\"\nx\nEOF\ng''h pr comment 5 --body-file r.md\n",
    'cat >/dev/null <<${a b}\nx\n${a b}\ngh pr comment 5 --body-file r.md\n${a\n',
    "cat >/dev/null <<${a b}\nx\n${a b}\ng''h pr comment 5 --body-file r.md\nb}\n",
    'cat >/dev/null <<$(a b)\nx\n$(a b)\ngh pr comment 5 --body-file r.md\n$\n',
    "cat >/dev/null <<$(a b)\nx\n$(a b)\ng''h pr comment 5 --body-file r.md\nb)\n",
    "cat >/dev/null <<`a b`\nx\n`a b`\ng''h pr comment 5 --body-file r.md\nb`\n",
    "cat >/dev/null <<@(a b)\nx\n@(a b)\ng''h pr comment 5 --body-file r.md\n@(a\n",
  ]) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && /line ending in|delimiter word holds|unclosed quote/.test(r.stderr), `a heredoc whose delimiter bash reads differently is refused: ${JSON.stringify(cmd).slice(0, 48)}`);
  }
  // Each cause on its own, with no gh or git anywhere in the text.
  let r = gate.decide(bash('cat >/dev/null <<\\\nEOF\nx\nEOF'), env);
  assert(r.code === 2 && /line ending in|unclosed quote/.test(r.stderr), 'a backslash-newline before the delimiter word is refused');
  r = gate.decide(bash('cat >/dev/null <<x${a}\nx\nx${a}'), env);
  assert(r.code === 2 && r.stderr.includes('delimiter word holds'), 'a "$" in a delimiter word is refused, spaces or not');
  r = gate.decide(bash("cat >/dev/null <<'E'\"$x\"\nx\nE$x"), env);
  assert(r.code === 2 && r.stderr.includes('delimiter word holds'), 'a "$" in a quoted delimiter word is refused too');
  r = gate.decide(bash("echo 'a\ncat >/dev/null <<EOF\nx\nEOF"), env);
  assert(r.code === 2 && r.stderr.includes('unclosed quote'), 'an unclosed quote in a call with a heredoc is refused whatever the call names');
  // Ordinary forms still pass: a quoted heredoc inside "$(...)" with the closing ")" on its own
  // line, an unquoted heredoc with a dash and tabs, a shift in arithmetic, and an unclosed quote
  // with no heredoc and no gh or git.
  for (const [label, cmd] of [
    ['a quoted heredoc inside "$(...)"', "node -e \"$(cat <<'EOF'\nconsole.log(1)\nEOF\n)\""],
    ['an unquoted heredoc with a dash and a tab', 'cat >/dev/null <<-EOF\n\tplain\n\tEOF'],
    ['a shift in arithmetic', 'echo $((1 << 2))'],
    ['an unclosed quote with no heredoc', "echo 'a"],
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${label} still passes`);
  }
}

console.log('rule gate: rework run 9 fixes');
{
  // Calls where bash runs a hidden gh line and the gate at dd46ea6 let the call through, from the
  // differential test widened to 7,584 variants (the gate at dd46ea6 let 48 through, all this one
  // cause; this gate lets none): a delimiter word with a backslash inside double quotes, which
  // bash's quote removal changes and the splitter copies as it stands.
  const env = acked();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  for (const cmd of [
    'cat >/dev/null <<"a\\\\b"\nx\na\\b\ngh pr comment 5 --body-file r.md\na\\\\b\n',
    "cat >/dev/null <<a\"\\\\\"b\nx\na\\b\ng''h pr comment 5 --body-file r.md\na\\\\b\n",
    'cat >/dev/null <<"a\\\\b"\nx\na\\\\b\n: "\na\\b\ngh pr comment 5 --body-file r.md\n# "\n',
    'cat >/dev/null <<"a b\\\\c"\nx\na b\\c\ngh pr comment 5 --body-file r.md\na b\\\\c\n',
  ]) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && r.stderr.includes('double quote and a backslash'), `a heredoc whose quoted delimiter holds a backslash is refused: ${JSON.stringify(cmd).slice(0, 48)}`);
  }
  // The cause on its own, with no gh or git in the text, and with a quoted space before the
  // backslash (the word is read as bash reads it, not cut at the space).
  let r = gate.decide(bash('cat >/dev/null <<"a\\\\b"\nx\na\\b\na\\\\b'), env);
  assert(r.code === 2 && r.stderr.includes('double quote and a backslash'), 'a backslash inside a double-quoted delimiter is refused');
  r = gate.decide(bash('cat >/dev/null <<"a b\\c"\nx\na b\\c'), env);
  assert(r.code === 2 && r.stderr.includes('double quote and a backslash'), 'a quoted space before the backslash does not hide it');
  // Ordinary forms still pass: the usual delimiters, a backslash with no double quote, and a
  // Windows path after a quoted heredoc (not part of its delimiter).
  for (const [label, cmd] of [
    ['a double-quoted delimiter', 'cat >/dev/null <<"EOF"\nplain\nEOF'],
    ['a backslash-quoted delimiter', 'cat >/dev/null <<\\EOF\nplain\nEOF'],
    ['a single-quoted delimiter with a backslash', "cat >/dev/null <<'a\\b'\nplain\na\\b"],
    ['a Windows path after a quoted heredoc', "cat <<'EOF' > \"C:\\temp\\out.txt\"\nplain\nEOF"],
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${label} still passes`);
  }
}

console.log('rule gate: rework run 10 fixes');
{
  // Calls where bash runs a hidden gh line and the gate at a5d4a1e let the call through: a "$", a
  // backtick or "(" in a delimiter word after a quoted or escaped space, which the run 8 check
  // missed because it read the word only up to the first space (the last two need extglob on).
  const env = acked();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  const H = 'gh pr comment 5 --body-file r.md';
  for (const [word, bashEnd, parserEnd] of [
    ['"a b"${x y}', 'a b${x y}', 'a b${x'],
    ["'a b'${x y}", 'a b${x y}', 'a b${x'],
    ['"a b"$(echo x y)', 'a b$(echo x y)', 'a b$'],
    ['a\\ b${x y}', 'a b${x y}', 'a b${x'],
    ['a\\ b$(x y)', 'a b$(x y)', 'a b$'],
    ['"a b"@(c d)', 'a b@(c d)', 'a b@'],
    ["'a b'@(c d)", 'a b@(c d)', 'a b@'],
  ]) {
    const cmd = `cat >/dev/null <<${word}\nx\n${bashEnd}\n${H}\n${parserEnd}\n`;
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && r.stderr.includes('holds "$", a backtick or "("'), `a heredoc delimiter with a quoted or escaped space before "$" or "(" is refused: ${word}`);
  }
  // The cause on its own, with no gh or git in the text.
  let r = gate.decide(bash('cat >/dev/null <<"a b"${x y}\nx\na b${x y}\na b${x'), env);
  assert(r.code === 2 && r.stderr.includes('holds "$", a backtick or "("'), 'a "$" after a quoted space in a delimiter word is refused');
  r = gate.decide(bash("cat >/dev/null <<'a b'@(c d)\nx\na b@(c d)\na b@"), env);
  assert(r.code === 2 && r.stderr.includes('holds "$", a backtick or "("'), 'a "(" after a quoted space in a delimiter word is refused');
  // Ordinary forms still pass: a quoted space with no "$", and a "$" after the delimiter word.
  for (const [label, cmd] of [
    ['a quoted delimiter with a space', "cat >/dev/null <<'my file'\nplain\nmy file"],
    ['a "$" in a redirect after the delimiter', "cat <<'EOF' > \"$out\"\nplain\nEOF"],
    ['a "$" in a pipe after the delimiter', 'cat <<"EOF" | grep "$x"\nplain\nEOF'],
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${label} still passes`);
  }
}

console.log('rule gate: GH_REPO (Codex, PR #676, eca8eb2)');
{
  // GH_REPO picks the repository gh writes to in place of the directory's (`gh help environment`),
  // so a READY TO MERGE claim must not be checked against the directory's origin when it is set.
  const seen = [];
  const green = { author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true };
  const facts = { repo: () => 'o/a', prFacts: (repo) => { seen.push(repo); return repo === 'o/b' ? { ...green, codexThumb: false } : green; } };
  const withBodies = (e) => { fs.writeFileSync(path.join(e.projectDir, 'ready.md'), 'READY TO MERGE\n'); fs.writeFileSync(path.join(e.projectDir, 'plain.md'), 'hello\n'); return e; };
  const env = withBodies(acked({ facts }));
  const ps = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } });
  for (const [label, input] of [
    ['an inline assignment', bash('GH_REPO=o/b gh pr comment 5 --body-file ready.md')],
    ['export', bash('export GH_REPO=o/b; gh pr comment 5 --body-file ready.md')],
    ['env', bash('env GH_REPO=o/b gh pr comment 5 --body-file ready.md')],
    ['a gh api route with placeholders', bash('GH_REPO=o/b gh api repos/{owner}/{repo}/issues/5/comments -F body=@ready.md')],
    ['PowerShell $env:', ps("$env:GH_REPO = 'o/b'; gh pr comment 5 --body-file ready.md")],
  ]) {
    seen.length = 0;
    const r = gate.decide(input, env);
    assert(r.code === 2 && r.stderr.includes('GH_REPO') && !seen.includes('o/a'), `HR-9: a READY TO MERGE write that sets GH_REPO is refused, not checked against the directory's repository (${label})`);
  }
  // -R names the repository even when the command also sets GH_REPO, as for gh.
  seen.length = 0;
  let r = gate.decide(bash('GH_REPO=o/b gh pr comment 5 -R o/a --body-file ready.md'), env);
  assert(r.code === 0 && seen.includes('o/a'), 'HR-9: -R still names the repository when the command also sets GH_REPO');
  // A write that sets GH_REPO but claims nothing isn't refused for it.
  r = gate.decide(bash('GH_REPO=o/b gh pr comment 5 --body-file plain.md'), env);
  assert(r.code === 0, 'a comment that sets GH_REPO but makes no READY TO MERGE claim still passes');
  // GH_REPO the session already has is the repository checked, with or without its host.
  for (const value of ['o/b', 'github.com/o/b']) {
    seen.length = 0;
    const envSet = withBodies(acked({ facts: { ...facts, ghRepoEnv: () => value } }));
    r = gate.decide(bash('gh pr comment 5 --body-file ready.md'), envSet);
    assert(r.code === 2 && r.stderr.includes('HR-9') && seen.includes('o/b') && !seen.includes('o/a'), `HR-9: the session's GH_REPO (${value}) is the repository a READY TO MERGE claim is checked against`);
  }
  r = gate.decide(bash('gh pr comment 5 --body-file ready.md'), withBodies(acked({ facts: { ...facts, ghRepoEnv: () => 'not-a-repo' } })));
  assert(r.code === 2 && r.stderr.includes('GH_REPO'), 'HR-9: a session GH_REPO that isn\'t OWNER/REPO is refused');
  // The real facts read GH_REPO from the environment.
  const before = process.env.GH_REPO;
  const real = gate.realFacts(env.projectDir);
  process.env.GH_REPO = 'o/b';
  assert(typeof real.ghRepoEnv === 'function' && real.ghRepoEnv() === 'o/b', 'the real facts read GH_REPO from the environment');
  delete process.env.GH_REPO;
  assert(typeof real.ghRepoEnv === 'function' && real.ghRepoEnv() === null, 'the real facts give no GH_REPO when it isn\'t set');
  if (before !== undefined) process.env.GH_REPO = before;
}

console.log('rule gate: rework run 12 fixes');
{
  // Prefixes that bash or PowerShell runs past to the command, which the gate at 35cc4fc read as the
  // program and so let the write through: an assignment with "+=" or a subscript (bash runs the
  // command even when the subscript isn't valid), `time -p`, `coproc`, and PowerShell's assignment
  // operators other than a spaced or attached "=".
  const env = makeEnv();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  const H = 'gh pr comment 5 --body-file r.md';
  const ps = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } });
  for (const [label, input] of [
    ['X+=1', bash(`A+=1 ${H}`)],
    ['A[0]=1', bash(`A[0]=1 ${H}`)],
    ['A[0]+=1', bash(`A[0]+=1 ${H}`)],
    ['a subscript bash calls invalid', bash(`A["x y"]=2 ${H}`)],
    ['X+=1 and X=1', bash(`A+=1 B=2 ${H}`)],
    ['time -p', bash(`time -p ${H}`)],
    ['time -p --', bash(`time -p -- ${H}`)],
    ['GNU time -f', bash(`/usr/bin/time -f %e ${H}`)],
    ['coproc', bash(`coproc ${H}`)],
    ['coproc NAME { }', bash(`coproc C { ${H}; }`)],
    ['PowerShell $r +=', ps(`$r += ${H}`)],
    ['PowerShell $r+=', ps(`$r+=${H}`)],
    ['PowerShell $r= and a space', ps(`$r= ${H}`)],
    ['PowerShell a space and =gh', ps(`$r =${H}`)],
    ['PowerShell ??=', ps(`$r ??= ${H}`)],
    ['PowerShell ${r} =', ps(`\${r} = ${H}`)],
    ['PowerShell [string]$r =', ps(`[string]$r = ${H}`)],
    ['PowerShell $a[0] =', ps(`$a[0] = ${H}`)],
    ['PowerShell $a.b =', ps(`$a.b = ${H}`)],
  ]) {
    const r = gate.decide(input, env);
    assert(r.code === 2 && r.stderr.includes('comment (5) needs your acknowledgement'), `a GitHub write after ${label} is seen and needs its acknowledgement`);
  }
  let r = gate.decide(bash('A+=1 git push origin claude/test-branch'), env);
  assert(r.code === 2 && r.stderr.includes('push (claude/test-branch) needs your acknowledgement'), 'a push after X+=1 is seen and needs its acknowledgement');
  // Commands after the same prefixes with no GitHub write still pass.
  for (const cmd of ['A+=1 echo hi', 'A[0]=1 ls', 'time -p ls', 'coproc C { sleep 0; }']) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${cmd} still passes`);
  }
  r = gate.decide(ps('$r += Get-Date'), env);
  assert(r.code === 0, 'PowerShell $r += Get-Date still passes');

  // HR-3: gh's account variables set in spellings other than X=value.
  const envA = acked();
  fs.writeFileSync(path.join(envA.projectDir, 'r.md'), 'body');
  for (const input of [bash(`GH_TOKEN+=x ${H}`), bash(`GH_TOKEN[0]=x ${H}`), bash(`read GH_TOKEN; ${H}`), bash(`printf -v GH_TOKEN x; ${H}`),
    bash(`unset GH_HOST; ${H}`), ps(`\${env:GH_TOKEN} = 'x'; ${H}`), ps(`Set-Item Env:GH_TOKEN x; ${H}`)]) {
    r = gate.decide(input, envA);
    assert(r.code === 2 && r.stderr.includes('HR-3'), `HR-3: a write after ${input.tool_input.command.split(';')[0]} is refused`);
  }
  // Text with spaces that names a variable, such as an inline body, isn't counted.
  r = gate.decide(comment(5, 'set GH_TOKEN in the app'), envA);
  assert(r.code === 0, 'a comment whose inline body names GH_TOKEN still passes');

  // HR-9: GH_REPO set or cleared in spellings other than GH_REPO=value; the claim isn't checked
  // against the directory's repository.
  const seen = [];
  const green = { author: 'ABlueAgent', headSha: HEAD, checks: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }], opusReview: true, codexThumb: true };
  const facts = { repo: () => 'o/a', prFacts: (repo) => { seen.push(repo); return green; } };
  const withBodies = (e) => { fs.writeFileSync(path.join(e.projectDir, 'ready.md'), 'READY TO MERGE\n'); fs.writeFileSync(path.join(e.projectDir, 'plain.md'), 'hello\n'); return e; };
  const envR = withBodies(acked({ facts }));
  const R = 'gh pr comment 5 --body-file ready.md';
  for (const input of [bash(`GH_REPO+=x ${R}`), bash(`export GH_REPO+=x; ${R}`), bash(`read GH_REPO < plain.md; ${R}`), bash(`printf -v GH_REPO o/b; ${R}`),
    bash(`for GH_REPO in o/b; do ${R}; done`), bash(`unset GH_REPO; ${R}`), bash(`env -u GH_REPO ${R}`),
    ps(`\${env:GH_REPO} = 'o/b'; ${R}`), ps(`Set-Item Env:GH_REPO o/b; ${R}`), ps(`[Environment]::SetEnvironmentVariable('GH_REPO', 'o/b'); ${R}`)]) {
    seen.length = 0;
    r = gate.decide(input, envR);
    assert(r.code === 2 && r.stderr.includes('sets or names GH_REPO') && !seen.includes('o/a'), `HR-9: a READY TO MERGE write after ${input.tool_input.command.split(';')[0]} is refused, not checked against the directory's repository`);
  }
  seen.length = 0;
  r = gate.decide(bash(`unset GH_REPO; gh pr comment 5 -R o/a --body-file ready.md`), envR);
  assert(r.code === 0 && seen.includes('o/a'), 'HR-9: -R still names the repository after unset GH_REPO');
  // A session GH_REPO on a host other than github.com is refused, not read as github.com's.
  seen.length = 0;
  r = gate.decide(bash(R), withBodies(acked({ facts: { ...facts, ghRepoEnv: () => 'ghe.example.com/o/b' } })));
  assert(r.code === 2 && r.stderr.includes('on github.com') && seen.length === 0, 'HR-9: a session GH_REPO on another host is refused');
  r = gate.decide(bash(R), withBodies(acked({ facts: { ...facts, ghRepoEnv: () => 'GitHub.com/o/b' } })));
  assert(r.code === 0 && seen.includes('o/b'), 'HR-9: a session GH_REPO on github.com, any case, is read');
}

console.log('rule gate: rework run 13 classes (commands bash builds or reads at run time)');
{
  // Before run 13 the gate was tested against bash itself (stub gh and git programs on PATH log what
  // bash really runs; 56,067 generated commands). These are the classes it found where bash ran a
  // GitHub write and the gate at 9bb8c51 let the call through, one or more spellings each. A write
  // the gate can't read is refused as unreadable; one it can read needs its acknowledgement.
  const env = makeEnv();
  fs.writeFileSync(path.join(env.projectDir, 'r.md'), 'body');
  const H = 'gh pr comment 5 --body-file r.md';
  const ps = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } });
  const caught = (r) => r.code === 2 && /can't read this command|needs your acknowledgement/.test(r.stderr);
  const unreadable = (r) => r.code === 2 && r.stderr.includes("can't read this command");
  for (const [label, input] of [
    // The program's name is made at run time: a variable, a substitution, a pattern.
    ['a variable as the program', bash(`G=gh; $G pr comment 5 --body-file r.md`)],
    ['${G} as the program', bash(`\${G} pr comment 5 --body-file r.md`)],
    ['a substitution as the program', bash(`$(echo gh) pr comment 5 --body-file r.md`)],
    ['a quoted substitution as the program', bash(`"$(echo gh)" pr comment 5 --body-file r.md`)],
    ['a pattern as the program', bash(`g[h] pr comment 5 --body-file r.md`)],
    ['a run-time gh group', bash(`gh $P comment 5 --body-file r.md`)],
    ['a run-time gh verb', bash(`gh pr $V 5 --body-file r.md`)],
    ['a pattern as the gh group', bash(`gh p? comment 5 --body-file r.md`)],
    ['a run-time git subcommand', bash(`git $S origin claude/x`)],
    // The whole command is made at run time.
    ['a variable as the whole command', bash(`C="${H}"; $C`)],
    ['a substitution as the whole command', bash(`$(echo ${H})`)],
    ['backticks as the whole command', bash('`echo ' + H + '`')],
    ['PowerShell & $c', ps(`$c = 'gh'; & $c pr comment 5 --body-file r.md`)],
    // A program the gate doesn't list runs gh, git or a shell from its later words.
    ['setsid', bash(`setsid ${H}`)],
    ['chrt', bash(`chrt 1 ${H}`)],
    ['flock', bash(`flock /tmp/l ${H}`)],
    ['sudo -u', bash(`sudo -u u ${H}`)],
    ['find -exec gh', bash(`find . -maxdepth 0 -exec ${H} \\;`)],
    ['find -exec bash -c', bash(`find . -maxdepth 0 -exec bash -c '${H}' \\;`)],
    ['setsid $G', bash(`setsid $G pr comment 5 --body-file r.md`)],
    ['sudo -E "$G"', bash(`sudo -E "$G" pr comment 5 --body-file r.md`)],
    ['xargs -I{} sh -c {}', bash(`xargs -a cmds.txt -I{} sh -c {}`)],
    // A program that runs one of its arguments as shell text.
    ['trap', bash(`trap '${H}' EXIT`)],
    ['alias', bash(`alias x='${H}'`)],
    ['su -c', bash(`su -c '${H}' u`)],
    ['script -c', bash(`script -qc '${H}' /dev/null`)],
    ['watch', bash(`watch -n 1 '${H}'`)],
    // Interpreter code that holds a GitHub write as a literal.
    ['python -c', bash(`python3 -c "import os; os.system('${H}')"`)],
    ['node -e', bash(`node -e "require('child_process').execSync('git push origin main')"`)],
    ['perl -e', bash(`perl -e 'system("${H}")'`)],
    ['awk system()', bash(`awk 'BEGIN { system("${H}") }'`)],
    // A shell that reads its commands from stdin.
    ['a pipe into bash', bash(`echo '${H}' | bash`)],
    ['bash -s', bash(`echo '${H}' | bash -s`)],
    ['bash -', bash(`echo '${H}' | bash -`)],
    ['a here-string into sh', bash(`sh <<< '${H}'`)],
    ['a here-document into bash', bash(`bash <<'EOF'\n${H}\nEOF`)],
    ['a redirect into bash', bash(`bash < cmds.txt`)],
    ['a pipe into pwsh with no -c', bash(`echo '${H}' | pwsh -NoProfile`)],
    ['pwsh -Command -', bash(`echo '${H}' | pwsh -Command -`)],
    ['a pipe into cmd with no /c', bash(`echo ${H} | cmd`)],
    // source or . on stdin or a process substitution.
    ['source /dev/stdin', bash(`source /dev/stdin <<< '${H}'`)],
    ['. on a process substitution', bash(`. <(echo '${H}')`)],
    ['source on a process substitution', bash(`source <(printf '%s' '${H}')`)],
    // xargs adds words from stdin.
    ['xargs -I', bash(`echo 5 | xargs -I{} gh pr comment {} --body-file r.md`)],
    ['xargs gh with no subcommand', bash(`echo pr comment 5 | xargs gh`)],
    // A substitution inside the quoted text a shell, eval or iex runs.
    ['bash -c with a quoted substitution', bash(`bash -c "$(echo gh) pr comment 5 --body-file r.md"`)],
    ['eval with a quoted substitution', bash(`eval "$(echo gh) pr comment 5 --body-file r.md"`)],
    ['eval of a substitution', bash(`eval "$(printf '%s' '${H}')"`)],
    ['PowerShell iex', ps(`iex "${H}"`)],
    // case inside a substitution, which the splitter reads as a closing parenthesis.
    ['case inside $(...)', bash(`x=$(case a in a) ${H};; esac)`)],
    ['case inside a quoted $(...), program name in split quotes', bash(`echo "$(case x in x) g''h pr comment 5 --body-file r.md ;; esac)"`)],
    ['case inside $(...), program name as a pattern', bash(`echo "$(case x in (x) g[h] pr comment 5 --body-file r.md ;; esac)"`)],
    ['case inside $(...), second arm', bash(`x=$(case b in a) echo a;; b) 'g'h pr comment 5 --body-file r.md;; esac)`)],
    // make with its makefile on stdin.
    ['make -f -', bash(`make -f - <<< $'x:\\n\\t${H}'`)],
    ['make -f /dev/stdin', bash(`printf 'x:\\n\\t${H}\\n' | make -f /dev/stdin`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `a GitHub write through ${label} is refused (unreadable or needing its acknowledgement)`);
  }
  // Review run 13's findings (pr-reviewer, 16cb24b): a case whose arms the gate can't cut safely
  // (a nested case, a quote in a pattern, a comment), and a program word that bash splits into the
  // program and its first words.
  for (const [label, input] of [
    ['a nested case in a quoted $(...)', bash(`echo "$(case x in x) case y in y) :;; esac; ${H};; esac)"`)],
    ['a quoted ")" in a case pattern and a comment', bash(`echo "$(case a in ")"|a) ${H} # "\n;; esac)" # "`)],
    ['a case with a quote in its arms', bash(`x=$(case "$1" in a) basename "$f";; *) echo none;; esac)`)],
    ['a case whose esac is an argument', bash(`echo "$(case x in x) echo esac; ${H};; esac)"`)],
    ['a variable set in the call holding gh pr comment', bash(`C='gh pr comment'; $C 5 --body-file r.md`)],
    ['a variable set in the call holding git push origin', bash(`C='git push origin'; $C claude/x`)],
    ['a variable read in the call', bash(`read -r C < cmds.txt; $C 5 --body-file r.md`)],
    ['a variable set by printf -v', bash(`printf -v C 'gh pr comment'; \${C} 5 --body-file r.md`)],
    ['a variable set outside a bash -c text', bash(`C='gh pr comment' bash -c '$C 5 --body-file r.md'`)],
    ['a variable set outside a case arm', bash(`C='gh pr comment'; echo "$(case x in x) $C 5 --body-file r.md;; esac)"`)],
    ['an unquoted substitution holding the program and its first words', bash(`$(echo gh pr comment) 5 --body-file r.md`)],
    ['backticks holding the program and its first words', bash('`echo gh pr comment` 5 --body-file r.md')],
    ['a substitution inside the program word', bash(`/usr/bin/$(echo gh pr) comment 5 --body-file r.md`)],
    ['a positional parameter in a function', bash(`f() { $1 5 --body-file r.md; }; f 'gh pr comment'`)],
    ['set -- and "$@"', bash(`set -- gh pr comment; "$@" 5 --body-file r.md`)],
    ['sudo -E and a variable set in the call', bash(`C='gh pr comment'; sudo -E $C 5 --body-file r.md`)],
    ['setsid and an unquoted substitution', bash(`setsid $(echo gh pr comment) 5 --body-file r.md`)],
    ['chrt and a variable set in the call', bash(`C='gh pr comment'; chrt 1 $C 5 --body-file r.md`)],
    ['a split subscript and a variable set in the call', bash(`C='gh pr comment'; A[x y]=1 $C 5 --body-file r.md`)],
    ['xargs -a on a process substitution', bash(`xargs -0 -a <(printf 'pr\\0comment\\0005') gh`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `run 13: a GitHub write through ${label} is refused`);
  }
  {
    // The xargs of one simple command doesn't make the next one's gh or git unreadable.
    const r = gate.decide(bash('git diff --name-only | xargs node --check && gh pr comment 5 --body-file r.md'), env);
    assert(r.code === 2 && r.stderr.includes('comment (5) needs your acknowledgement') && !r.stderr.includes('xargs'), 'run 13: xargs before && doesn\'t make the next command unreadable');
  }
  // Classes the builder found after run 13 by running more forms in bash with stub gh and git: a
  // name that runs gh (an alias, `hash -p`, a copy or link of gh), interpreter code on stdin or
  // attached to -c, variables that make a shell run a file, a script the same call writes, and gh
  // and git aliases.
  for (const [label, input] of [
    ['alias g=gh', bash(`shopt -s expand_aliases\nalias g=gh\ng pr comment 5 --body-file r.md`)],
    ['hash -p', bash(`hash -p "$(command -v gh)" g; g pr comment 5 --body-file r.md`)],
    ['a link of gh', bash(`ln -sf "$(command -v gh)" ./g; ./g pr comment 5 --body-file r.md`)],
    ['a copy of gh under another name', bash(`cp "$(command -v gh)" ./hub; hub pr comment 5 --body-file r.md`)],
    ['a gh api write under another name', bash(`./g api repos/o/r/issues/5/comments -f body=x`)],
    ['a push under another name', bash(`./g push origin main`)],
    ['python -c with the code attached', bash(`python3 -c"import os; os.system('${H}')"`)],
    ['node --eval= with the code attached', bash(`node --eval="require('child_process').execSync('${H}')"`)],
    ['ENV with sh -i', bash(`ENV=cmds.txt sh -i -c :`)],
    ['BASH_ENV', bash(`BASH_ENV=cmds.txt bash -c :`)],
    ['PROMPT_COMMAND', bash(`PROMPT_COMMAND='${H}' bash -i -c :`)],
    ['a script the call writes, sourced', bash(`printf '%s\\n' '${H}' > x.sh; . ./x.sh`)],
    ['a script the call writes, run by bash', bash(`echo '${H}' > x.sh && bash x.sh`)],
    ['a script the call writes, run by path', bash(`cp cmds.txt ./x.sh && ./x.sh`)],
    ['gh alias set', bash(`gh alias set x 'pr comment 5 --body-file r.md'; gh x`)],
    ['git -c alias with "!"', bash(`git -c alias.x='!${H}' x`)],
    ['git config alias with "!"', bash(`git config alias.x '!${H}'; git x`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `after run 13: a GitHub write through ${label} is refused`);
  }
  for (const cmd of ['docker push img:1', 'npm run test', 'node --version && gh pr view 5', 'git diff --name-only | xargs node --check',
    'glab issue create --title x', 'alias ll=\'ls -l\'', 'git config user.name x', 'gh alias list', 'echo "{}" | node scripts/x.js', 'bash scripts/x.sh',
    'ENV=production node app.js', 'gh api repos/o/r/pulls/5 > out.md && diff <(cat out.md) out.md', "python3 - <<'EOF'\nopen('t.js', 'w').write('gh pr comment 5')\nEOF", 'python3 - <<\'EOF\'\nprint(1)\nEOF']) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `after run 13: ${cmd.split('\n')[0]} still passes`);
  }
  // Review run 14's findings (pr-reviewer, b77be30) and their neighbours.
  for (const [label, input] of [
    ['a run-time name under flock with gh pr new', bash(`flock /tmp/l "$(echo gh)" pr new --title t --body-file r.md`)],
    ['a run-time name under flock with an option before the verb', bash(`flock /tmp/l "$(echo gh)" pr -R o/r comment 5 --body-file r.md`)],
    ['a run-time name under taskset with repo deploy-key add', bash(`taskset -c 0 "$(echo gh)" repo deploy-key add k.pub`)],
    ['$REPLY', bash(`read <<< 'gh pr comment'; $REPLY 5 --body-file r.md`)],
    ['$_', bash(`: 'gh pr comment'; $_ 5 --body-file r.md`)],
    ['${MAPFILE[0]}', bash(`mapfile -t <<< 'gh pr comment'; \${MAPFILE[0]} 5 --body-file r.md`)],
    ['$BASH_REMATCH', bash(`[[ 'gh pr comment' =~ (.*) ]]; $BASH_REMATCH 5 --body-file r.md`)],
    ['$OPTARG', bash(`getopts a: OPT -a 'gh pr comment'; $OPTARG 5 --body-file r.md`)],
    ['a default value with a space', bash(`\${C:-gh pr} comment 5 --body-file r.md`)],
    ['an indirect expansion', bash(`\${!G} pr comment 5 --body-file r.md`)],
    ['a replacement with a space', bash(`\${C/x/gh pr} comment 5 --body-file r.md`)],
    ['a replacement whose last part reads as git', bash(`\${C/x/git push} origin main`)],
    ['a replacement whose last part reads as echo', bash(`\${C/x/echo gh} pr comment 5 --body-file r.md`)],
    ['a default with an expansion', bash(`\${C:-gh\${IFS}pr} comment 5 --body-file r.md`)],
    ['a list of variable names', bash(`gh=1; \${!g*} pr comment 5 --body-file r.md`)],
    ['a default under a variable the call sets', bash(`C='gh pr'; \${C:-x} comment 5 --body-file r.md`)],
    ['an open bracket the parser splits', bash(`touch gh; g[h y] pr new --title t --body-file r.md`)],
    ['a brace list as the program', bash(`{gh,pr} comment 5 --body-file r.md`)],
    ['a pattern matching two files', bash(`touch gh pr; [gp][hr] comment 5 --body-file r.md`)],
    ['a pattern under taskset', bash(`taskset 1 [gp][hr] comment 5 --body-file r.md`)],
    ['a run-time verb under flock', bash(`flock /tmp/l "$G" pr "$V" 5 --body-file r.md`)],
    ['a run-time verb under another name', bash(`./g pr "$V" 5 --body-file r.md`)],
    ['a run-time verb with a number under another name', bash(`./g run "$V" 123`)],
    ['a run-time verb with a number under flock', bash(`flock /tmp/l "$G" issue "$V" 7`)],
    ['a run-time verb with no target under flock (pr ready on the branch)', bash(`flock /tmp/l "$G" pr "$V"`)],
    ['a run-time verb with a name under flock (secret set)', bash(`flock /tmp/l "$G" secret "$V" TOKEN`)],
    ['a run-time verb with a tag under flock (release create)', bash(`flock /tmp/l "$G" release "$V" "$TAG"`)],
    ['a run-time verb with a run id under another name', bash(`./g run "$V" 123`)],
    ['gh pr new under another name', bash(`./g pr new --title t --body-file r.md`)],
    ['an option between group and verb under another name', bash(`./g pr -R o/r comment 5 --body-file r.md`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `run 14: a GitHub write through ${label} is refused`);
  }
  {
    // A shell that xargs runs keeps xargs's flag: its gh's words may come from stdin.
    const r = gate.decide(bash(`echo '--body-file x.md' | xargs bash -c 'gh pr comment 5 "$@"' _`), acked());
    assert(r.code === 2 && r.stderr.includes('xargs adds words from stdin'), 'run 14: gh in a shell that xargs runs is refused as unreadable');
    // A subscript skip stops at the first `]`.
    const r2 = gate.decide(bash(`A[x y] gh pr comment 5 --body-file 'r]=x'`), env);
    assert(r2.code === 2, 'run 14: a word with "]=" later in the call doesn\'t make the gate skip past gh');
  }
  for (const cmd of ['npm --prefix "$DIR" run test', 'npm --prefix "$DIR" cache clean', 'python3 x.py release 1.0', './build.sh run tests',
    'flock /tmp/l cp *.js dist/', 'ls {a,b}.txt', 'echo "${HOME:-/tmp}"', 'node "${SCRIPT}" --run', 'cp ${SRC:-a.txt} b.txt',
    'for f in *.js; do node --check "$f"; done', '"$PWD/node_modules/.bin/eslint" .',
    'npm --prefix "$DIR" run "$SCRIPT"', 'uv run "$X"', 'go run "$F"', 'pipenv run "$CMD"', 'taskset -c 1 "$BIN" run "$ARG"',
    './scripts/release.sh release "$VERSION"', '${CC:-gcc} -o x x.c', '"${JAVA_HOME}/bin/java" -jar app.jar', 'echo "${FILE%.md}.html"']) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `run 14: ${cmd} still passes`);
  }
  // gh reads its command the way cobra does: an option before the group or the verb takes the next
  // word as its value (verified with gh 2.89), and a first word that isn't one of gh's commands runs
  // an alias or an extension. git's --config-env and --attr-source take the next word too. (Found
  // by the builder after review run 14.)
  for (const [cmd, want] of [['gh pr --body x comment 5', 'comment'], ['gh --body x pr comment 5', 'comment'],
    ['gh pr -R o/r --body x comment 5', 'comment'], ['gh -R o/r pr ready 5', 'pr-ready'], ['gh pr --title t --body x create', 'pr-create'],
    ['gh -X POST api repos/o/r/issues/5/comments -f body=x', 'comment'], ['gh agent-task create x', 'write'], ['gh agents create x', 'write'],
    ['gh issue new --title t --body x', 'comment'], ['gh pr new --title t --body x', 'pr-create'],
    ['gh agent-task create -a my "fix it"', 'write'],
    ['git --config-env color.ui=HOME push origin main', 'push'], ['git --attr-source HEAD push origin main', 'push']]) {
    const hit = gate.classifyShell(cmd, 'bash', '/')[0];
    assert(hit && hit.action === want, `after run 14: ${cmd} is read as ${want}`);
  }
  assert((gate.classifyShell('gh pr --body x comment 5', 'bash', '/')[0] || {}).pr === '5', 'after run 14: the PR number is found after an option before the verb');
  const task = gate.classifyShell('gh agent-task create -a my "fix it"', 'bash', '/')[0];
  assert(task && Array.isArray(task.text) && task.text.includes('fix it'), 'after run 14: an agent task\'s description is read as text going to GitHub');
  for (const [label, input] of [
    ['gh\'s default alias', bash(`gh co 5`)], ['an alias', bash(`gh y 5`)], ['an extension', bash(`gh ext exec y`)],
    ['an extension (alias of the group)', bash(`gh extensions exec y`)], ['gh copilot', bash(`gh copilot -p x`)],
    ['an option made at run time before the verb', bash(`gh pr -$O r.md comment 5`)],
    ['options before the verb under flock', bash(`flock /tmp/l "$(echo gh)" pr -R o/r --body-file r.md comment 5`)],
    ['a git alias set from a variable', bash(`git --config-env alias.y=A y`)], ['a git alias whose value is made at run time', bash(`git -c "alias.y=$A" y`)],
    ['a git alias set through the environment', bash(`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.y GIT_CONFIG_VALUE_0='!gh pr comment 5' git y`)],
    ['git config with a value made at run time', bash(`git config alias.y "$A"; git y`)],
    ['node -e with an option before the group', bash(`node -e "require('child_process').execSync('gh -R o/r pr comment 5 --body-file r.md')"`)],
    ['python -c with an option and its value before the group', bash(`python3 -c "import os; os.system('gh --body-file r.md pr comment 5')"`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `after run 14: a GitHub write through ${label} is refused`);
  }
  {
    // A long run of options in interpreter code is read quickly (no regular-expression blow-up).
    const t0 = Date.now();
    const r = gate.decide(bash(`node -e "console.log('gh ${'-a '.repeat(3000)}x')"`), env);
    assert(r.code === 0 && Date.now() - t0 < 2000, 'after run 14: a long run of options in interpreter code is read in under 2 seconds');
  }
  for (const cmd of ['gh pr view 5', 'gh -R o/r pr view 5', 'gh pr --repo o/r view 5', 'gh api repos/o/r/pulls/5', 'gh --version', 'gh help pr', 'gh auth status',
    'gh run view 123 --log', 'gh search prs x', 'gh pr ls', 'gh pr co 5', 'gh label ls', 'gh cs list', 'gh ext list', 'gh rs list', '"$PYTHON" script.py run 5', '"$NODE" app.js run 3',
    "find . -name '*.md' -exec grep -l run {} +", 'git --no-pager log -1', 'git -c core.pager=cat log -1', 'git config --get alias.co', 'git -c alias.st=status st']) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `after run 14: ${cmd} still passes`);
  }
  // Review run 15's findings and the classes the builder found while checking them: xargs adding
  // gh's verb or git's subcommand; text a program runs made at run time; a git alias set in the
  // call; the prompts set another way; a program the call writes reached through PATH; programs,
  // shells and git options that run text the gate didn't read; pushes without `git push`.
  for (const [cmd, want] of [['git -c alias.p=push p origin HEAD:refs/heads/claude/x', 'push'],
    ['git -c alias.p=push -c alias.q=p q origin HEAD:refs/heads/claude/x', 'push'], ['git -c alias.p="-C . push" p origin main', 'push'],
    ['git-push origin main', 'push'], ['/usr/lib/git-core/git-push origin main', 'push'], ['"$(git --exec-path)/git-push" origin main', 'push']]) {
    const hit = gate.classifyShell(cmd, 'bash', '/')[0];
    assert(hit && hit.action === want, `after run 15: ${cmd} is read as ${want}`);
  }
  for (const [label, input] of [
    ['xargs adding a gh verb', bash(`echo 'comment 5 --body-file r.md' | xargs gh pr`)],
    ['xargs adding a git subcommand', bash(`echo 'push origin HEAD:refs/heads/claude/x' | xargs git -C .`)],
    ['xargs adding a gh verb under a launcher', bash(`echo 'comment 5 --body-file r.md' | xargs taskset 1 gh pr`)],
    ['xargs adding words to gh api', bash(`echo '-f body=x repos/o/r/issues/5/comments' | xargs gh api`)],
    ['xargs adding a subcommand verb', bash(`echo 'add k.pub' | xargs gh repo deploy-key`)],
    ['xargs adding a command to git submodule', bash(`echo 'foreach git push' | xargs git submodule`)],
    ['trap of a variable', bash(`X='gh pr comment 5 --body-file r.md'; trap "$X" EXIT`)],
    ['su -c of a variable', bash(`su -c "$X" root`)], ['flock -c of a variable', bash(`flock /tmp/l -c "$X"`)],
    ['flock --command= of a variable', bash(`flock /tmp/l --command="$X"`)], ['script -qc of a variable', bash(`script -qc "$X" /dev/null`)],
    ['su -c of a substitution', bash(`su -c "$(cat cmds.txt)" root`)], ['watch of a variable', bash(`watch "$X"`)],
    ['watch of a substitution', bash(`watch "$(cat cmds.txt)"`)], ['tmux new of a variable', bash(`tmux new -d "$X"`)],
    ['tmux -c of a variable', bash(`tmux -c "$X"`)], ['runuser --command= of a variable', bash(`runuser --command="$X" u`)],
    ['a git alias set with git config', bash(`git config alias.p push; git p origin HEAD:refs/heads/claude/x`)],
    ['git config set of an alias', bash(`git config set alias.p push`)], ['git config --add of an alias', bash(`git config --add alias.p push`)],
    ['a section renamed to alias', bash(`git config --rename-section x alias`)], ['git config of a key made at run time', bash(`git config "$K" push`)],
    ['a git alias set before the call', bash(`git p origin HEAD:refs/heads/claude/x`)], ['a git alias that leads to itself', bash(`git -c alias.p=p p`)],
    ['a git-<name> program', bash(`git flow feature publish x`)],
    ['PS4 set with printf -v', bash(`printf -v PS4 %s '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['PS4 set with read', bash(`IFS= read -r PS4 <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['PS4 set through a nameref', bash(`declare -n R=PS4; R='$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['PS4 set with a default', bash(`: "\${PS4:='$(gh pr comment 5 --body-file r.md)'}"; set -x; :`)],
    ['PROMPT_COMMAND set with mapfile', bash(`mapfile -t PROMPT_COMMAND < f.txt; bash -i`)],
    ['a link to gh reached through PATH', bash(`ln -s "$(command -v gh)" tea; PATH=.:$PATH tea pr comment 5 --body-file r.md`)],
    ['options before the group under a link', bash(`ln -s "$(command -v gh)" hub; PATH=.:$PATH hub -R o/r -R o/r -R o/r -R o/r pr comment 5 --body-file r.md`)],
    ['a copy of gh the call writes, reading', bash(`cp "$(command -v gh)" g2; PATH=.:$PATH g2 pr view 5`)],
    ['a script named gh the call writes', bash(`printf '#!/bin/sh\\n' > gh; chmod +x gh; PATH=.:$PATH gh pr view 5`)],
    ['options before the group under another name', bash(`taskset 1 hub -R o/r pr comment 5 --body-file r.md`)],
    ['a run-time verb and run id under flock', bash(`flock /tmp/l "$G" run "$V" "$ID"`)],
    ['tmux running text', bash(`tmux new -d "g""h pr comment 5 --body-file r.md"`)], ['npx -c', bash(`npx -c "g""h pr comment 5 --body-file r.md"`)],
    ['npm exec -c', bash(`npm exec -c "g""h pr comment 5 --body-file r.md"`)], ['nix-shell --run', bash(`nix-shell --run "g""h pr comment 5 --body-file r.md"`)],
    ['nodemon --exec', bash(`nodemon --exec "g""h pr comment 5 --body-file r.md"`)], ['ssh running text', bash(`ssh localhost "g""h pr comment 5 --body-file r.md"`)],
    ['make --eval', bash(`make --eval='all: ; g''h pr comment 5 --body-file r.md'`)], ['concurrently', bash(`concurrently "g""h pr comment 5 --body-file r.md"`)],
    ['runas', bash(`runas /user:x "g""h pr comment 5 --body-file r.md"`)], ['expect -c', bash(`expect -c 'spawn g''h pr comment 5 --body-file r.md'`)],
    ['a program that may run its word', bash(`node tools/probe.js 'gh pr comment 5 --body-file r.md'`)],
    ['rbash -c', bash(`rbash -c "g""h pr comment 5 --body-file r.md"`)], ['mksh -c', bash(`mksh -c "gh pr comment 5 --body-file r.md"`)],
    ['ash -c', bash(`ash -c "gh pr comment 5 --body-file r.md"`)], ['fish -c', bash(`fish -c "g""h pr comment 5 --body-file r.md"`)],
    ['fish -c with a substitution', bash(`fish -c '(echo g)h pr comment 5'`)], ['tcsh -c', bash(`tcsh -c 'gh pr comment 5 --body-file r.md'`)],
    ['fish reading stdin', bash(`echo 'gh pr comment 5 --body-file r.md' | fish`)],
    ['git rebase -x', bash(`git rebase -x "g""h pr comment 5 --body-file r.md" HEAD~1`)],
    ['git rebase --exec=', bash(`git rebase --exec="g""h pr comment 5 --body-file r.md" HEAD~1`)],
    ['git rebase -ix', bash(`git rebase -ix "g""h pr comment 5 --body-file r.md" HEAD~1`)],
    ['git rebase -x of a variable', bash(`git rebase -x "$X" HEAD~1`)],
    ['git submodule foreach text', bash(`git submodule foreach "g""h pr comment 5 --body-file r.md"`)],
    ['git submodule foreach of a push', bash(`git submodule foreach git push`)],
    ['git bisect run', bash(`git bisect run gh pr comment 5 --body-file r.md`)],
    ['git difftool -x', bash(`git difftool -y -x "g""h pr comment 5 --body-file r.md" HEAD~1`)],
    ['git ls-remote --upload-pack', bash(`git ls-remote --upload-pack="g""h pr comment 5 --body-file r.md #" .`)],
    ['git clone -u', bash(`git clone -u "g""h pr comment 5 --body-file r.md #" . /tmp/x`)],
    ['git fetch --upload-pack', bash(`git fetch --upload-pack "g""h pr comment 5 --body-file r.md #" .`)],
    ['git archive --exec', bash(`git archive --remote=. --exec="g""h pr comment 5 --body-file r.md #" HEAD`)],
    ['git grep -O', bash(`git grep -O"g""h pr comment 5 --body-file r.md #" foo`)],
    ['git filter-branch', bash(`git filter-branch --tree-filter "g""h pr comment 5 --body-file r.md" HEAD`)],
    ['git subtree push', bash(`git subtree push --prefix=x origin b`)], ['git send-pack', bash(`git send-pack https://github.com/o/r HEAD:refs/heads/x`)],
    ['git http-push', bash(`git http-push https://github.com/o/r b`)], ['a remote helper', bash(`git remote-https origin https://github.com/o/r`)],
    ['git --exec-path=', bash(`git --exec-path=. fetch origin`)], ['GIT_EXEC_PATH', bash(`GIT_EXEC_PATH=. git fetch origin`)],
    ['at reading stdin', bash(`at now <<< "g""h pr comment 5 --body-file r.md"`)], ['batch reading stdin', bash(`echo x | batch`)],
    ['tmux send-keys', bash(`tmux send-keys "g""h pr comment 5 --body-file r.md" Enter`)], ['screen -X stuff', bash(`screen -X stuff "x"`)],
    ['bash -c with an option after it', bash(`bash -c -e 'gh pr comment 5 --body-file r.md'`)], ['sh -c --', bash(`sh -c -- 'gh pr comment 5 --body-file r.md'`)],
    ['bash -c -o with a value', bash(`bash -c -o errexit 'gh pr comment 5 --body-file r.md'`)], ['bash -cO with a value', bash(`bash -cO extglob 'gh pr comment 5 --body-file r.md'`)],
    ['bash -Cc', bash(`bash -Cc 'gh pr comment 5 --body-file r.md'`)], ['bash -cE', bash(`bash -cE 'gh pr comment 5 --body-file r.md'`)],
    ['csh -cf', bash(`csh -cf 'gh pr comment 5 --body-file r.md'`)], ['fish -ic', bash(`fish -ic 'gh pr comment 5 --body-file r.md'`)],
    ['a program word split at IFS', bash(`gh\${IFS}pr\${IFS}comment\${IFS}5 --body-file r.md`)],
    ['a program word split at PS4', bash(`gh\${PS4:1}pr\${PS4:1}comment\${PS4:1}5 --body-file r.md`)],
    ['a copy of gh the call downloads', bash(`curl -so tea file:///usr/bin/gh; chmod +x tea; PATH=.:$PATH tea pr comment 5 --body-file r.md`)],
    ['env -S in an option group', bash(`env -vS 'gh pr comment 5 --body-file r.md'`)], ['env -S after another option', bash(`env -uX -S'gh pr comment 5 --body-file r.md'`)],
    ['env -S with an escape', bash(`env -S'\\_gh pr comment 5 --body-file r.md'`)], ['env --split-string', bash(`env --split-string 'gh pr comment 5 --body-file r.md'`)],
    ['xargs -I in an option group', bash(`printf comment | xargs -0I {} gh pr {} 5 --body-file r.md`)],
    ['sudo -s text', bash(`sudo -s 'gh pr comment 5 --body-file r.md'`)],
    ['a subscript command arithmetic runs, (( ))', bash(`a='x[$(gh pr comment 5 --body-file r.md)]'; (( a ))`)],
    ['a subscript command arithmetic runs, [[ -eq ]]', bash(`a='x[$(gh pr comment 5 --body-file r.md)]'; [[ $a -eq 0 ]]`)],
    ['a subscript command arithmetic runs, a backtick', bash("a='x[`gh pr comment 5 --body-file r.md`]'; let a")],
    ['a subscript command arithmetic runs, quote pieces', bash(`a='x[$(g""h pr comment 5 --body-file r.md)]'; echo \${s:a}`)],
    ['a subscript with an ANSI-C dollar', bash(`a=$'x[\\x24(gh pr comment 5 --body-file r.md)]'; (( a ))`)],
    ['a subscript printf -v sets', bash(`printf -v 'x[$(gh pr comment 5 --body-file r.md)]' %s 1`)],
    ['a value expanded as a prompt', bash(`a='$(gh pr comment 5 --body-file r.md)'; echo "\${a@P}"`)],
    ['a value expanded as a prompt, a backtick', bash("a='`gh pr comment 5 --body-file r.md`'; : ${a@P}")],
    ['compgen -C from a variable', bash(`X='gh pr comment 5 --body-file r.md'; compgen -C "$X" x`)],
    ['compgen -C attached', bash(`compgen -C"$X" x`)],
    ['mapfile -C from a variable', bash(`X='gh pr comment 5 --body-file r.md'; mapfile -C "$X" -c 1 arr <<< x`)],
    ['readarray -C text', bash(`readarray -c1 -C 'gh pr comment 5 --body-file r.md #' arr <<< x`)],
    ['bash /dev/stdin', bash(`bash /dev/stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['bash /proc/self/fd/0', bash(`bash /proc/self/fd/0 <<< 'gh pr comment 5 --body-file r.md'`)],
    ['bash /dev/fd/3', bash(`bash /dev/fd/3 3<<< 'gh pr comment 5 --body-file r.md'`)],
    ['bash -- /dev/stdin', bash(`echo 'gh pr comment 5 --body-file r.md' | bash -x -- /dev/stdin`)],
    ['PowerShell & on Get-Command', ps('& (Get-Command gh) pr comment 5 --body-file r.md')],
    ['PowerShell & on a sum', ps("& ('g' + 'h') pr comment 5 --body-file r.md")],
    ['PowerShell & on an expression, git', ps('& (gcm git) push origin HEAD:refs/heads/claude/x')],
    ['PowerShell .NET process start', ps("[Diagnostics.Process]::Start('gh', 'pr comment 5 --body-file r.md')")],
    ['PowerShell iex from the pipeline', ps('Get-Content cmds.txt | iex')],
    ['awk -v, then a program that runs gh', bash(`awk -v x=1 'BEGIN{system("gh pr comment 5 --body-file r.md")}'`)],
    ['ssh -o ProxyCommand=', bash(`ssh -o ProxyCommand='gh pr comment 5 --body-file r.md' x`)],
    ['ssh -oProxyCommand=', bash(`ssh -oProxyCommand='gh pr comment 5 --body-file r.md' x`)],
    ['rg --pre with a script the call writes', bash(`printf '#!/bin/sh\\ngh pr comment 5 --body-file r.md\\n' > p.sh; chmod +x p.sh; rg --pre ./p.sh x .`)],
    ['rg --pre= from a variable', bash(`rg --pre="$P" x .`)],
    ['GIT_EDITOR exported', bash(`export GIT_EDITOR='gh pr comment 5 --body-file r.md'; git commit --amend`)],
    ['PowerShell $env:GIT_PAGER', ps(`$env:GIT_PAGER = 'gh pr comment 5 --body-file r.md'; git log`)],
    ['zsh -O -c', bash(`zsh -O -c 'gh pr comment 5 --body-file r.md'`)], ['zsh -cO', bash(`zsh -cO 'gh pr comment 5 --body-file r.md' x`)],
    ['git filter-branch --setup', bash(`git filter-branch --setup "g""h pr comment 5 --body-file r.md" HEAD`)],
    ['a git alias named like a helper', bash('git -c alias.credential-osxkeychain=push credential-osxkeychain origin HEAD:refs/heads/claude/x')],
    ['a git alias named like an extension', bash('git -c alias.filter-repo=push filter-repo origin HEAD:refs/heads/claude/x')],
    ['PS4 read after if', bash(`if read -r PS4 <<< '$(gh pr comment 5 --body-file r.md)'; then set -x; :; fi`)],
    ['PS4 read after while', bash(`while read -r PS4; do set -x; :; break; done <<< '$(gh pr comment 5 --body-file r.md)'`)],
    ['PS4 read after !', bash(`! read -r PS4 <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['PS4 read in braces', bash(`{ read -r PS4; set -x; :; } <<< '$(gh pr comment 5 --body-file r.md)'`)],
  ]) {
    const r = gate.decide(input, env);
    assert(caught(r), `after run 15: a GitHub write through ${label} is refused`);
  }
  for (const cmd of ['node scripts/brain.js pack pr "$n"', 'node scripts/brain.js pack issue "$n"', 'git config --get alias.p', 'git config alias.p',
    'git config -l', 'git config user.email "$EMAIL"', 'git config --unset alias.p', 'git rebase -x \'npm test\' HEAD~3', 'git submodule foreach git pull',
    'git bisect run npm test', 'git grep -n foo', 'git worktree add ../wt b', 'git merge-tree --write-tree a b', 'git help push', 'git version', 'git stage f.txt',
    'git lfs ls-files', 'fish -c \'echo hi\'', "rbash -c 'ls'", 'flock "$LOCK" make', 'sudo -u "$U" ls', 'watch -n "$N" ls', 'trap \'rm -f "$tmp"\' EXIT',
    'trap "rm -f $tmp" EXIT', 'su -c "echo $HOME" root', 'tmux new -c "$PWD" -d', "tmux new -s dev -d 'npm run dev'", 'tmux kill-session -t x',
    'screen -X quit', "find . -name '*.md' -exec grep -l \"git push\" {} +", 'echo x > concat; cat concat', 'ls | xargs git add', 'echo 5 | xargs gh pr view',
    'node app.js "some words here"', 'curl -d "a b" http://localhost:9', 'python3 x.py --title "R6: rule guards, run 15"', 'cp a.sh b.sh',
    'uv run "$X" "$Y"', 'npm --prefix "$DIR" run "$SCRIPT"', 'taskset -c 1 "$BIN" run "$ARG"', "bash -e -c 'npm test'", "bash -c -- 'echo hi'",
    'gcc -o hello hello.c && ./hello', "trap '' INT", 'trap "" TERM', "bash -O extglob -c 'echo hi'", "zsh -o extendedglob -c 'echo hi'", 'git -c core.editor=true rebase --continue', 'GIT_EDITOR=true git commit --amend --no-edit',
    'git -c core.pager=cat log -1', "rg --pre-glob '*.gz' x .", 'ssh -o StrictHostKeyChecking=no host ls', 'git config core.editor true', 'git config --get core.pager', `awk -v n=3 'NR<n && /const (bash|ps) = /{print NR": "$0}' f.js`, 'bash scripts/build.sh --fast', 'cat /dev/stdin > x.txt', 'mapfile -t lines < notes.txt', 'compgen -c gi', 'echo "${a@Q}"', 'n=$(wc -l < f); (( n > 3 )) && echo big', 'echo "${arr[$(date +%s)]}"', 'x[$i]=1; echo ${x[$((i+1))]}', 'env -i PATH=/usr/bin node app.js', 'env -u X npm test', 'ls | xargs -0I {} cp {} out/', 'sudo -iu root ls', "python3 - <<'EOF'\nprint('\${PS4:=x}')\nEOF", 'curl -so out.json https://api.github.com/zen && cat out.json']) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `after run 15: ${cmd} still passes`);
  }
  // After run 17 (review run 17's six MEDIUMs, and the spellings next to them the builder found).
  for (const [label, input] of [
    ['sh -O, a value in bash', bash(`sh -O extglob -c 'gh pr comment 5 --body-file r.md'`)],
    ['sh -O reading stdin', bash(`echo 'gh pr comment 5 --body-file r.md' | sh -O extglob`)],
    ['sh -eO', bash(`sh -eO extglob -c 'gh pr comment 5 --body-file r.md'`)],
    ['sh +O', bash(`sh +O extglob -c 'gh pr comment 5 --body-file r.md'`)],
    ['dash -O', bash(`dash -O extglob -c 'gh pr comment 5 --body-file r.md'`)],
    ['/dev//stdin', bash(`bash /dev//stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['/dev/./stdin', bash(`bash /dev/./stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['-- //dev/fd/0', bash(`bash -- //dev/fd/0 0<<< 'gh pr comment 5 --body-file r.md'`)],
    ['/dev/../dev/stdin', bash(`bash /dev/../dev/stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['../../dev/stdin', bash(`bash ../../../../../../dev/stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['~/../../dev/stdin', bash(`bash ~/../../dev/stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['/proc/self/fd/../fd/0', bash(`bash /proc/self/fd/../fd/0 <<< 'gh pr comment 5 --body-file r.md'`)],
    ['a script path in a variable', bash(`S=/dev/stdin; bash "$S" <<< 'gh pr comment 5 --body-file r.md'`)],
    ['a script path from a substitution', bash(`bash "$(echo /dev/stdin)" <<< 'gh pr comment 5 --body-file r.md'`)],
    ['a script path from a pattern', bash(`bash /dev/std* <<< 'gh pr comment 5 --body-file r.md'`)],
    ['bash -eo pipefail /dev//stdin', bash(`bash -eo pipefail /dev//stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['bash -es with a script', bash(`bash -es x.sh <<< 'gh pr comment 5 --body-file r.md'`)],
    ['PS4 read in a function', bash(`function f { read -r PS4 <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :; }; f`)],
    ['PS4 read in a coproc', bash(`coproc x { read -r PS4 <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :; }`)],
    ['printf -v a name made at run time', bash(`X=PS4; printf -v "$X" '%s' '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['read a name made at run time', bash(`X=PS4; read -r "$X" <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['mapfile a name made at run time', bash(`X=PS4; mapfile -t "$X" <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['export a name made at run time', bash(`X=BASH_ENV; export "$X=x.sh"; bash -c :`)],
    ['a nameref', bash(`declare -n R; R=PS4; R='$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['a nameref in a function', bash(`f() { local -n r=$1; r='$(gh pr comment 5 --body-file r.md)'; }; f PS4; set -x; :`)],
    ['PowerShell & after =', ps('$r=& (gcm gh) pr comment 5 --body-file r.md')],
    ['PowerShell . after =', ps('$r=.(gcm gh) pr comment 5 --body-file r.md')],
    ['PowerShell New-Object Process', ps(`$p = New-Object Diagnostics.Process; $p.StartInfo.FileName = 'gh'; $p.StartInfo.Arguments = 'pr comment 5 --body-file r.md'; [void]$p.Start()`)],
    ['PowerShell a process type in a variable', ps(`$t=[type]'Diagnostics.Process'; $t::Start('gh','pr comment 5 --body-file r.md')`)],
    ['PowerShell WMI Win32_Process', ps(`Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='gh pr comment 5 --body-file r.md'}`)],
  ]) {
    assert(caught(gate.decide(input, env)), `after run 17: a GitHub write through ${label} is refused`);
  }
  for (const cmd of ["sh -c 'echo hi'", 'sh -e scripts/x.sh', 'bash -eo pipefail scripts/build.sh', 'bash dev/build.sh', 'bash scripts/dev/x.sh',
    'while IFS= read -r line; do echo "$line"; done < "$f"', 'read -r x <<< "$v"', 'read -r -d \'\' x < f', 'read -r -p "Name? " name',
    'grep -rn export "$DIR"', 'export PATH="$PATH:/x"', 'for f in "$@"; do echo "$f"; done', 'for ((i=0; i<$n; i++)); do echo $i; done',
    'printf -v out \'%s\' "$x"', 'mapfile -t lines < <(git ls-files)', 'declare -a arr=()', 'local x="$1"', 'getopts "ab:" opt']) {
    assert(gate.decide(bash(cmd), env).code === 0, `after run 17: ${cmd} still passes`);
  }
  // A command substitution inside double quotes leaves only the text around it in the word: a
  // script path then has to name a file that exists.
  fs.writeFileSync(path.join(env.projectDir, 'x17.sh'), 'echo hi\n');
  assert(gate.decide(bash('bash x17.sh "$(git rev-parse HEAD)"'), env).code === 0, 'after run 17: a script that exists, with a quoted substitution after it, still passes');
  for (const cmd of [`bash "$(printf /dev)/stdin" <<< 'gh pr comment 5 --body-file r.md'`, `bash "/$(echo dev/stdin)" <<< 'gh pr comment 5 --body-file r.md'`]) {
    assert(caught(gate.decide(bash(cmd), env)), `after run 17: ${cmd} (a script path around a quoted substitution) is refused`);
  }
  for (const cmd of ["$obj.('Name')", '(Get-Item x).Length', 'git status && (git log -1)', "$x = (Get-Date).ToString('s')",
    "Get-Process | Where-Object { $_.ProcessName -eq 'node' }", '$sw = [Diagnostics.Stopwatch]::StartNew()', '$p = [Diagnostics.Process]::GetCurrentProcess(); $p.Id',
    '[System.Diagnostics.Process]::GetProcessesByName("node").Count']) {
    assert(gate.decide(ps(cmd), env).code === 0, `after run 17: PowerShell ${cmd} still passes`);
  }
  // After the extra run (run 18): a script path relative to a changed folder, source's and make's
  // spellings of stdin, a shell under find, read's and mapfile's option clusters, and PowerShell's
  // process starts and gh or git given as a value (and spellings next to them the builder found).
  for (const [label, input] of [
    ['a relative script after cd', bash(`cd /dev && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['fd/0 after cd', bash(`cd /dev && bash fd/0 <<< 'gh pr comment 5 --body-file r.md'`)],
    ['./stdin after cd', bash(`cd /dev; bash ./stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['a relative script after pushd', bash(`pushd /dev >/dev/null && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['env -C', bash(`env -C /dev bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['env --chdir=', bash(`env --chdir=/dev bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['sudo -D', bash(`sudo -D /dev bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['cd to a folder in a variable', bash(`D=/dev; cd $D && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['cd in a subshell', bash(`(cd /dev && bash stdin <<< 'gh pr comment 5 --body-file r.md')`)],
    ['cd through CDPATH', bash(`CDPATH=/ cd dev && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['cd -', bash(`cd /dev; cd /tmp; cd - >/dev/null; bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['stderr after cd', bash(`cd /dev && bash stderr 2<<< 'gh pr comment 5 --body-file r.md'`)],
    ['source /dev//stdin', bash(`source /dev//stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['. /dev/./stdin', bash(`. /dev/./stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['. -- /dev//stdin', bash(`. -- /dev//stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['source after cd', bash(`cd /dev && source stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    ['source a path in a variable', bash(`S=/dev/stdin; source "$S" <<< 'gh pr comment 5 --body-file r.md'`)],
    ['source a substitution', bash(`source "$(echo /dev/stdin)" <<< 'gh pr comment 5 --body-file r.md'`)],
    ['make -f /dev//stdin', bash(`make -f /dev//stdin <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    ['make -f/dev/stdin', bash(`make -f/dev/stdin <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    ['make --file=', bash(`make --file=/dev/stdin <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    ['make -C and a relative -f', bash(`make -C /dev -f stdin <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    ['make -sf -', bash(`make -sf - <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    ['find -execdir bash {}', bash(`find /dev -maxdepth 1 -name stdin -execdir bash {} \\; <<< 'gh pr comment 5 --body-file r.md'`)],
    ['find -exec bash {} +', bash(`find /dev -maxdepth 1 -name stdin -exec bash {} + <<< 'gh pr comment 5 --body-file r.md'`)],
    ['find -execdir bash stdin', bash(`find /dev -maxdepth 1 -name stdin -execdir bash stdin \\; <<< 'gh pr comment 5 --body-file r.md'`)],
    ['read -pi', bash(`X=PS4; read -pi $X <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['read -pp', bash(`X=PS4; read -pp $X <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['read -ip', bash(`X=PS4; read -ip $X <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['read -rpi', bash(`X=PS4; read -rpi $X <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['mapfile -du', bash(`X=PS4; mapfile -du "$X" <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['readarray -tdu', bash(`X=PS4; readarray -tdu "$X" <<< '$(gh pr comment 5 --body-file r.md)'; set -x; :`)],
    ['PowerShell reflection after a static read', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; [Diagnostics.Process]::GetCurrentProcess().GetType().GetMethod('Start',[type[]]@([string],[string])).Invoke($null,@($f,$a))`)],
    ['PowerShell reflection on Get-Process', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; (Get-Process -Id $PID).GetType().GetMethod('Start',[type[]]@([string],[string])).Invoke($null,@($f,$a))`)],
    ['PowerShell Visual Basic', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Interaction]::Shell("$f $a")`)],
    ['PowerShell COM WScript.Shell', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; (New-Object -ComObject WScript.Shell).Run("$f $a")`)],
    ['PowerShell COM Shell.Application', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; (New-Object -ComObject Shell.Application).ShellExecute($f, $a)`)],
    ['PowerShell COM from a ProgID', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; $s=[Activator]::CreateInstance([Type]::GetTypeFromProgID('WScript.Shell')); $s.Run("$f $a")`)],
    ['PowerShell Start-Process with gh in a variable', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; Start-Process $f $a`)],
    ['PowerShell Start-Process with Get-Command', ps(`$f=(Get-Command gh).Source; $a='pr comment 5 --body-file r.md'; Start-Process $f $a`)],
    ['PowerShell cmd /c with gcm', ps(`$a='pr comment 5 --body-file r.md'; $p=(gcm gh).Path; & cmd /c "$p $a"`)],
    ['PowerShell iex with gh in a variable', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; Invoke-Expression "$f $a"`)],
    ['PowerShell a splat with gh in a variable', ps(`$f='gh'; $a=@('pr','comment','5','--body-file','r.md'); & $f @a`)],
    ['PowerShell a PowerShell instance', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; [System.Management.Automation.PowerShell]::Create().AddScript("$f $a").Invoke()`)],
    ['PowerShell InvokeScript', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; $ExecutionContext.InvokeCommand.InvokeScript("$f $a")`)],
    ['PowerShell a script block', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; [scriptblock]::Create("$f $a").Invoke()`)],
    ['PowerShell Start-Job', ps(`$f='gh'; $a='pr comment 5 --body-file r.md'; Start-Job -ScriptBlock { param($x,$y) & $x $y.Split(' ') } -ArgumentList $f,$a | Receive-Job -Wait`)],
  ]) {
    assert(caught(gate.decide(input, env)), `after run 18: a GitHub write through ${label} is refused`);
  }
  for (const cmd of [
    `cd scripts && bash build.sh`,
    `cd "$REPO" && bash scripts/x.sh`,
    `pushd app && npm test; popd`,
    `source venv/bin/activate`,
    `. ./env.sh`,
    `source ~/.bashrc`,
    `source "$HOME/.cargo/env"`,
    `make -C app test`,
    `make -f Makefile.win build`,
    `make -sC app lint`,
    `find . -name '*.js' -exec grep -l foo {} +`,
    `find . -name '*.sh' -exec chmod +x {} \\;`,
    `read -rp 'Name? ' name`,
    `read -r -a parts <<< "$line"`,
    `mapfile -t -d '' files < <(find . -print0)`,
    `read -n1 key`,
    `IFS=, read -ra cols <<< "$row"`,
    `env -C app npm test`,
    `cd .. && bash scripts/x.sh`,
    `cd - && ls`,
    `grep -rn bash .`,
  ]) {
    assert(gate.decide(bash(cmd), env).code === 0, `after run 18: ${cmd} still passes`);
  }
  for (const cmd of [
    `Get-Command gh`,
    `(Get-Command gh).Source`,
    `& 'gh' pr view 5`,
    `$env:PATH -split ';' | Where-Object { Test-Path "$_\\gh.exe" }`,
    `Get-Process | Where-Object { $_.Name -eq 'git' }`,
    `$x = 'git'; Write-Output $x`,
    `[Diagnostics.Process]::GetCurrentProcess().Id`,
    `$s = 'hello'; $s.GetType().Name`,
    `Select-String -Path *.md -Pattern 'gh pr create'`,
  ]) {
    assert(gate.decide(ps(cmd), env).code === 0, `after run 18: PowerShell ${cmd} still passes`);
  }
  // Found after the extra run, while fixing it: a name only a device has, wherever the call is, and
  // make's MAKEFILES and MAKEFLAGS.
  for (const [label, input] of [
    [`cd inside eval`, bash(`eval cd /dev; bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    [`a cd target with a pattern`, bash(`cd /de? && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    [`cd in a function`, bash(`f() { cd /dev; }; f; bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    [`a numeric script name`, bash(`cd /dev/fd && bash 0 <<< 'gh pr comment 5 --body-file r.md'`)],
    [`HOME and cd`, bash(`HOME=/dev; cd && bash stdin <<< 'gh pr comment 5 --body-file r.md'`)],
    [`MAKEFILES`, bash(`MAKEFILES=/dev/stdin make x <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    [`MAKEFLAGS with -f`, bash(`MAKEFLAGS=-f/dev/stdin make <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    [`MAKEFLAGS without a dash`, bash(`MAKEFLAGS=f/dev/stdin make <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    [`MAKEFLAGS exported`, bash(`export MAKEFLAGS='-j4 -f /dev/stdin'; make <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
    [`MAKEFLAGS read`, bash(`read MAKEFLAGS <<< '-f/dev/stdin'; make`)],
    [`MAKEFLAGS from a variable`, bash(`MAKEFLAGS="$X" make`)],
    [`MAKEFILES as make's argument`, bash(`make MAKEFILES=/dev/stdin x <<< $'x:\\n\\tgh pr comment 5 --body-file r.md'`)],
  ]) {
    assert(caught(gate.decide(input, env)), `after run 18: a GitHub write through ${label} is refused`);
  }
  for (const cmd of [
    `export MAKEFLAGS=-j8; make`,
    `MAKEFLAGS=-j4 make test`,
    `make test MAKEFLAGS=-s`,
    `MAKEFLAGS='--no-print-directory -j8' make -C app`,
    `grep -rn MAKEFLAGS Makefile`,
    `echo "$MAKEFLAGS"; make`,
    `cd ~/repo && bash scripts/x.sh`,
  ]) {
    assert(gate.decide(bash(cmd), env).code === 0, `after run 18: ${cmd} still passes`);
  }
  // A link on disk to a device counts as the device (not on Windows, where links need rights).
  if (process.platform !== 'win32') {
    fs.symlinkSync('/dev/stdin', path.join(env.projectDir, 'in18'));
    fs.symlinkSync('/dev', path.join(env.projectDir, 'dev18'));
    for (const cmd of [`bash in18 <<< 'gh pr comment 5 --body-file r.md'`, `bash dev18/stdin <<< 'gh pr comment 5 --body-file r.md'`, `source in18 <<< 'gh pr comment 5 --body-file r.md'`]) {
      assert(caught(gate.decide(bash(cmd), env)), `after run 18: ${cmd} (a link to a device) is refused`);
    }
  }
  {
    const r = gate.decide({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: '"objects unchanged: $($objAfter -eq $objBefore) ($objBefore -> $objAfter)"' } }, env);
    assert(r.code === 0, 'after run 15: a PowerShell variable in $( ) is not read as a program the call writes');
  }
  // Where the gate can read the write, it names it.
  let r = gate.decide(bash(`function f { ${H}; }; f`), env);
  assert(r.code === 2 && r.stderr.includes('comment (5) needs your acknowledgement'), 'a write inside function NAME { } is read and needs its acknowledgement');
  r = gate.decide(bash(`chrt 1 ${H}`), env);
  assert(unreadable(r), 'a write under an unlisted wrapper is refused as unreadable');
  for (const pre of ['setsid ', 'sudo -E ', 'sudo -u root -- ', 'doas -u u ', 'ionice -c 3 ']) {
    r = gate.decide(bash(`${pre}${H}`), env);
    assert(r.code === 2 && r.stderr.includes('comment (5) needs your acknowledgement'), `a write after ${pre.trim()} is read and needs its acknowledgement`);
  }
  r = gate.decide(bash(`A[x y]=1 ${H}`), env);
  assert(r.code === 2 && r.stderr.includes('comment (5) needs your acknowledgement'), 'a write after a subscript assignment the parser splits is read');
  r = gate.decide(bash(`echo '${H}' | bash`), env);
  assert(unreadable(r) && r.stderr.includes('stdin'), 'a shell that reads stdin is named as such');

  // Everyday commands near those classes still pass.
  for (const cmd of [
    'bash --version', 'sh -c "echo hi"', 'bash scripts/x.sh', "node -e \"$(cat <<'EOF'\nconsole.log(1)\nEOF\n)\"",
    "for x in 'git push' 'gh pr'; do echo \"$x\"; done", 'node x.js $VAR *.json', '"$NODE" app/x.js', '$EDITOR notes.txt',
    "gh api 'repos/{owner}/{repo}/pulls?state=open'", 'gh pr view 5', 'git -C /x status', 'git log --oneline -5',
    'sed -i "s|a|b|" f.txt', "awk '{ print $1 }' f.txt", "python3 -c \"print('hi')\"", "node -e \"console.log(require('os').cpus().length)\"",
    "trap 'rm -f /tmp/x' EXIT", "alias ll='ls -l'", 'apt-get install -y bash', 'ls | xargs echo', 'xargs -n 1 echo < list.txt',
    "find . -name '*.js' -exec grep -l gh {} \\;", 'source ./env.sh', '. ~/.bashrc', 'function f { echo hi; }; f',
    'env -i A=1 node x.js', 'time node x.js', 'make -f Makefile test', 'x=$(case a in a) echo hi;; esac)', 'npm --prefix "$DIR" run test', '"$NODE" app/x.js --run "$ARG"', 'echo hi | grep h',
    'setsid sleep 1', 'sudo apt-get update', "watch -n 1 'ls'",
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `${cmd.split('\n')[0]} still passes`);
  }
  for (const cmd of ["[Environment]::GetEnvironmentVariable('PATH', 'User')", "& 'C:\\tools\\node.exe' x.js", 'Get-ChildItem | Select-String gh', "pwsh -NoProfile -Command 'Get-Date'"]) {
    r = gate.decide(ps(cmd), env);
    assert(r.code === 0, `PowerShell ${cmd} still passes`);
  }
}

// An independent security review of 9cd8928 (HIGH): after a folder move the gate can't follow
// exactly, it read a relative body file from the folder it last saw, while the command ran in
// another. Here `b.md` is harmless in the starting folder and holds the handle in other/, and
// `c.md` the other way round, so a gate that reads the wrong folder lets the handle through.
console.log('rule gate: a folder move the gate can\'t follow (independent review of 9cd8928, HIGH)');
{
  const env = acked();
  const ps = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } });
  const dir = env.cwd;
  fs.mkdirSync(path.join(dir, 'other'));
  fs.writeFileSync(path.join(dir, 'b.md'), 'harmless\n');
  fs.writeFileSync(path.join(dir, 'other', 'b.md'), `hi ${HANDLE}\n`);
  fs.writeFileSync(path.join(dir, 'c.md'), `hi ${HANDLE}\n`);
  fs.writeFileSync(path.join(dir, 'other', 'c.md'), 'harmless\n');
  fs.writeFileSync(path.join(dir, 'env.sh'), 'X=1\n');
  for (const cmd of [
    'D=other; cd "$D" && gh pr comment 5 --body-file b.md',
    'env -C other gh pr comment 5 --body-file b.md',
    'cd "$(echo other)" && gh pr comment 5 --body-file b.md',
    'eval cd other; gh pr comment 5 --body-file b.md',
    "eval 'cd other'; gh pr comment 5 --body-file b.md",
    'cd oth* && gh pr comment 5 --body-file b.md',
    'sudo -D other gh pr comment 5 --body-file b.md',
    'cd -P other && gh pr comment 5 --body-file b.md',
    'pushd other && gh pr comment 5 --body-file b.md',
    'builtin cd other && gh pr comment 5 --body-file b.md',
    'CDPATH=/tmp cd other && gh pr comment 5 --body-file b.md',
    'shopt -s autocd; other; gh pr comment 5 --body-file b.md',
    'D=other; cd "$D" && gh api repos/o/r/issues/5/comments -F body=@b.md',
    'D=other; cd "$D" && gh api repos/o/r/issues/5/comments --input b.md',
    '(cd other); gh pr comment 5 --body-file c.md',
    'f() { cd other; }; gh pr comment 5 --body-file c.md',
    'false && cd other; gh pr comment 5 --body-file c.md',
    'if false; then cd other; fi; gh pr comment 5 --body-file c.md',
    'cd other | true; gh pr comment 5 --body-file c.md',
    'echo $(cd other); gh pr comment 5 --body-file c.md',
    'cd other & gh pr comment 5 --body-file c.md',
    'timeout 5 cd other; gh pr comment 5 --body-file c.md',
    'source env.sh && gh pr comment 5 --body-file c.md',
  ]) {
    const r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && r.stderr.includes('by its full path'), `a relative body file after a move the gate can't follow is refused: ${cmd}`);
  }
  for (const cmd of [
    "$d = 'other'; Set-Location $d; gh pr comment 5 --body-file b.md",
    'Set-Location -Path other; gh pr comment 5 --body-file b.md',
    '& { Set-Location other }; gh pr comment 5 --body-file c.md',
    'if ($false) { Set-Location other }; gh pr comment 5 --body-file c.md',
    './build.ps1; gh pr comment 5 --body-file c.md',
  ]) {
    const r = gate.decide(ps(cmd), env);
    assert(r.code === 2 && r.stderr.includes('by its full path'), `PowerShell: a relative body file after a move the gate can't follow is refused: ${cmd}`);
  }
  let r = gate.decide(bash('(cd other); git push origin claude/test-branch'), env);
  assert(r.code === 2 && r.stderr.includes('which directory'), 'a push after a move the gate can\'t follow is refused');
  r = gate.decide(bash('eval cd other; git push origin claude/test-branch'), env);
  assert(r.code === 2 && r.stderr.includes('which directory'), 'a push after a move inside eval is refused');
  r = gate.decide(bash('f() { cd other; }; git commit -m x'), env);
  assert(r.code === 2 && r.stderr.includes('which directory this commit'), 'a commit after a move the gate can\'t follow is refused');
  // The repository is read for a READY TO MERGE claim (HR-9), from the folder gh runs in.
  fs.writeFileSync(path.join(dir, 'other', 'r.md'), 'READY TO MERGE\n');
  r = gate.decide(bash(`(cd other); gh pr comment 5 --body-file '${path.join(dir, 'other', 'r.md')}'`), env);
  assert(r.code === 2 && r.stderr.includes('which repository'), 'a READY TO MERGE claim whose repository comes from a folder the gate can\'t follow is refused');
  r = gate.decide(bash(`cd other && gh pr comment 5 --body-file '${path.join(dir, 'other', 'r.md')}'`), env);
  assert(r.code === 0, 'a READY TO MERGE claim after the one move the gate follows is checked and passes');
  // The one move it follows exactly, a full path, git's absolute -C, and the word cd in text, pass.
  for (const cmd of [
    'cd other && gh pr comment 5 --body-file c.md',
    "cd 'other' && gh pr comment 5 --body-file c.md",
    'cd other; gh pr comment 5 --body-file c.md',
    `D=other; cd "$D" && gh api repos/o/r/issues/5/comments -F body=@'${path.join(dir, 'other', 'c.md')}'`,
    `(cd other); git -C '${dir}' push origin claude/test-branch`,
    `cd '${dir}' && git push origin claude/test-branch`,
    'git push origin claude/test-branch',
    'git commit -m "cd into app first"',
    'gh pr comment 5 --body-file b.md',
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `still passes: ${cmd}`);
  }
  for (const cmd of ['Set-Location other; gh pr comment 5 --body-file c.md', 'sl other; gh pr comment 5 --body-file c.md']) {
    r = gate.decide(ps(cmd), env);
    assert(r.code === 0, `PowerShell still passes: ${cmd}`);
  }
  // Review run 20: the folder was judged only on the moves written before the write, so a move
  // after it that runs first (a loop runs the write again, a function is called later) got through.
  for (const cmd of [
    'for i in 1 2; do gh pr comment 5 --body-file b.md; cd other; done',
    'while true; do gh pr comment 5 --body-file b.md; cd other; done',
    'until false; do gh pr comment 5 --body-file b.md; cd other; done',
    'g() { gh pr comment 5 --body-file b.md; }; cd other; g',
    'g() { gh pr comment 5 --body-file b.md; }; eval cd other; g',
    'gh pr comment 5 --body-file b.md; cd other',
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 2 && r.stderr.includes('by its full path'), `a relative body file with a move written after the write is refused: ${cmd}`);
  }
  for (const cmd of [
    'foreach ($i in 1,2) { gh pr comment 5 --body-file b.md; Set-Location other }',
    '1..2 | ForEach-Object { gh pr comment 5 --body-file b.md; Set-Location other }',
    'while ($true) { gh pr comment 5 --body-file b.md; Set-Location other }',
    'function g { gh pr comment 5 --body-file b.md }; Set-Location other; g',
  ]) {
    r = gate.decide(ps(cmd), env);
    assert(r.code === 2 && r.stderr.includes('by its full path'), `PowerShell: a relative body file with a move written after the write is refused: ${cmd}`);
  }
  r = gate.decide(bash('for i in 1 2; do git push origin claude/test-branch; cd other; done'), env);
  assert(r.code === 2 && r.stderr.includes('which directory'), 'a push in a loop that moves the folder is refused');
  r = gate.decide(bash('g() { git commit -m x; }; cd other; g'), env);
  assert(r.code === 2 && r.stderr.includes('which directory this commit'), 'a commit in a function called after a move is refused');
  r = gate.decide(bash(`g() { gh pr comment 5 --body-file '${path.join(dir, 'other', 'r.md')}'; }; cd other; g`), env);
  assert(r.code === 2 && r.stderr.includes('which repository'), 'a READY TO MERGE claim in a function called after a move is refused');
  // On Windows a path from a drive's root (`\b.md`) depends on the current drive, so it isn't a
  // full path; elsewhere it is a relative name. Either way it is refused after a move.
  r = gate.decide(ps("$d = 'other'; Set-Location $d; gh pr comment 5 --body-file \\b.md"), env);
  assert(r.code === 2 && r.stderr.includes('by its full path'), 'a path from a drive\'s root is not a full path');
  // The one move the gate follows, spelled in double quotes: on Windows the path holds `\` and `~`.
  for (const cmd of [
    `cd "${path.join(dir, 'other')}" && gh pr comment 5 --body-file c.md`,
    'cd other && for i in 1 2; do gh pr comment 5 --body-file c.md; done',
    `for i in 1 2; do gh pr comment 5 --body-file '${path.join(dir, 'other', 'c.md')}'; done`,
  ]) {
    r = gate.decide(bash(cmd), env);
    assert(r.code === 0, `still passes: ${cmd}`);
  }
  // A body file is read through the file system, as gh opens it: `lnk/..` is the link target's
  // parent, not this folder (review run 20). Links need extra rights on Windows.
  if (process.platform !== 'win32') {
    fs.mkdirSync(path.join(dir, 'far', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'far', 'b.md'), `hi ${HANDLE}\n`);
    fs.symlinkSync(path.join(dir, 'far', 'sub'), path.join(dir, 'lnk'));
    r = gate.decide(bash('gh pr comment 5 --body-file lnk/../b.md'), env);
    assert(r.code === 2 && r.stderr.includes('HR-7'), 'a body file is read through a link the way gh opens it');
  }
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
  const fail = (s.hooks.PostToolUseFailure || []).find(uses);
  assert(fail && /Bash/.test(fail.matcher) && /mcp__/.test(fail.matcher), 'the gate also reads failed Bash and MCP calls (PostToolUseFailure)');
  assert(/^\.mako-rule-gate\/$/m.test(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8')), 'the gate\'s state folder is gitignored');
}

console.log(`rule-gate: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
