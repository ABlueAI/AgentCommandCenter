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
    stagedFiles: () => [], pushedText: () => ({ messages: 'a commit message', added: [{ file: 'app/x.js', line: 'an added line' }] }),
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
  let r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: () => 24 } }));
  assert(r.code === 2 && r.stderr.includes('HR-4'), 'HR-4: the 25th push in an hour is refused');
  r = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: () => 23 } }));
  assert(r.code === 0, 'HR-4: the 24th push in an hour passes');
  r = gate.decide(comment(5, 'hi'), acked({ facts: { writeCount: () => 100 } }));
  assert(r.code === 2 && r.stderr.includes('HR-4'), 'HR-4: a write at 100 counted events is refused');
  {
    // Codex, PR #676: a feed stuck at 99 must not let 121 label writes through.
    const env = acked({ facts: { writeCount: () => 99 } });
    const label = bash('gh api -X POST repos/o/r/issues/5/labels -f labels[]=x');
    const first = gate.decide(label, env);
    const second = gate.decide(label, env);
    assert(first.code === 0 && second.code === 2 && second.stderr.includes('HR-4'), 'HR-4: this session\'s own writes the events list doesn\'t show are added to the count');
    const penv = acked({ facts: { pushCount: () => 23 } });
    const push = bash('git push origin claude/test-branch');
    assert(gate.decide(push, penv).code === 0 && gate.decide(push, penv).code === 2, 'HR-4: this session\'s own pushes are added to the push count');
    const later = { ...env, now: env.now + 3601 * 1000 };
    assert(gate.decide(label, later).code === 0, 'HR-4: a session write older than an hour no longer counts');
  }
  {
    // Codex, PR #676: a push is a write too, so the total budget stops it under the push cap.
    const r2 = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: () => 0, writeCount: () => 100 } }));
    assert(r2.code === 2 && r2.stderr.includes('HR-4') && r2.stderr.includes('counted GitHub events'), 'HR-4: a push at 100 counted writes is refused even with no pushes');
  }
  {
    // Codex, PR #676: pacing counts the repository the push or write goes to, read from the
    // directory the call changes into, not the hook's own folder.
    const two = path.join(os.tmpdir(), `rule-gate-two-${process.pid}`);
    const repoA = path.join(two, 'a'); const repoB = path.join(two, 'b');
    for (const [d, url] of [[repoA, 'https://github.com/o/a.git'], [repoB, 'git@github.com:o/b.git']]) {
      fs.mkdirSync(d, { recursive: true });
      execFileSync('git', ['init', '-q', d]);
      execFileSync('git', ['remote', 'add', 'origin', url], { cwd: d });
    }
    const real = gate.realFacts(repoA);
    assert(real.repo() === 'o/a' && real.repo(repoB) === 'o/b', 'HR-4: the repository is read from the directory asked for');
    const seen = [];
    const facts = {
      repo: (dir) => real.repo(dir),
      pushCount: (login, repo) => { seen.push(repo); return repo === 'o/b' ? 24 : 0; },
      writeCount: (login, repo) => (repo === 'o/b' ? 100 : 0),
    };
    const envA = () => { const e = acked({ facts }); e.cwd = repoA; return e; };
    let r3 = gate.decide(bash(`cd "${repoB}" && git push origin claude/test-branch`), envA());
    assert(r3.code === 2 && r3.stderr.includes('HR-4') && r3.stderr.includes('o/b'), 'HR-4: a push from repository B is counted against B, not the hook\'s repository A');
    assert(seen.includes('o/b') && !seen.includes('o/a'), 'HR-4: the push count is read for B only');
    r3 = gate.decide(bash('git push origin claude/test-branch'), envA());
    assert(r3.code === 0, 'HR-4: a push from quiet repository A is not stopped by busy B');
    r3 = gate.decide(bash(`cd "${repoB}" && gh issue comment 5 --body hi`), envA());
    assert(r3.code === 2 && r3.stderr.includes('HR-4') && r3.stderr.includes('o/b'), 'HR-4: a gh write after changing into B is counted against B');
    r3 = gate.decide(bash(`cd "${repoB}" && gh api repos/{owner}/{repo}/issues/5/comments -f body=hi`), envA());
    assert(r3.code === 2 && r3.stderr.includes('HR-4') && r3.stderr.includes('o/b'), 'HR-4: a gh api write with {owner}/{repo} placeholders is counted against the directory\'s repository');
    r3 = gate.decide(bash('gh api repos/{owner}/{repo}/issues/5/comments -f body=hi'), envA());
    assert(r3.code === 0, 'HR-4: the same placeholder write from quiet repository A passes');
    r3 = gate.decide(bash('cd "$OTHER" && gh issue comment 5 --body hi'), envA());
    assert(r3.code === 2 && r3.stderr.includes('which repository'), 'HR-4: a gh write after a change to a variable directory is refused');
    r3 = gate.decide(bash('cd "$OTHER" && gh issue comment 5 -R o/a --body hi'), envA());
    assert(r3.code === 0, 'HR-4: naming the repository with -R still works after a variable directory change');
    fs.rmSync(two, { recursive: true, force: true });
  }
  {
    // Codex, PR #676: a refused call keeps no write reservation, and a call's own earlier writes count.
    const env = acked({ facts: { writeCount: () => 99 } });
    const two = bash('gh api -X POST repos/o/r/issues/5/labels -f labels[]=x && gh api -X POST repos/o/r/issues/5/labels -f labels[]=y');
    const r2 = gate.decide(two, env);
    assert(r2.code === 2 && r2.stderr.includes('HR-4'), 'HR-4: a call whose second write passes the budget is refused');
    const saved = path.join(gate.sessionDir(env), 'writes.json');
    const kept = fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')) : [];
    assert(kept.length === 0, 'HR-4: the refused call leaves no write in writes.json');
    assert(gate.decide(bash('gh api -X POST repos/o/r/issues/5/labels -f labels[]=x'), env).code === 0, 'HR-4: a single write after the refused call still passes');
  }
  r = gate.decide(comment(5, 'hi'), acked({ facts: { writeCount: () => { throw new Error('offline'); } } }));
  assert(r.code === 2 && r.stderr.includes('offline'), 'HR-4: a write is refused when the count can\'t be made');
  {
    // Codex, PR #676: a rate-limit reply to the gate's own API call stops every later write too.
    let calls = 0;
    const limited = () => { calls++; if (calls === 1) { const e = new Error('Command failed: gh api'); e.stderr = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'; throw e; } return 0; };
    const lenv = acked({ facts: { writeCount: limited } });
    const r1 = gate.decide(comment(5, 'hi'), lenv);
    assert(r1.code === 2 && /rate limit/i.test(r1.stderr) && r1.stderr.includes('HR-4'), 'HR-4: a rate-limit reply to the gate\'s own count is refused and says so');
    assert(fs.existsSync(path.join(gate.sessionDir(lenv), 'STOP-rate-limit')), 'HR-4: a rate-limit reply to the gate\'s own count saves the session stop');
    const r2 = gate.decide(comment(5, 'hi'), lenv);
    assert(r2.code === 2 && r2.stderr.includes('rate limit'), 'HR-4: the next write is refused after the gate\'s own call hit a rate limit');
    const msgOnly = acked({ facts: { pushCount: () => { throw new Error('gh: API rate limit exceeded (HTTP 403)'); } } });
    gate.decide(bash('git push origin claude/test-branch'), msgOnly);
    assert(fs.existsSync(path.join(gate.sessionDir(msgOnly), 'STOP-rate-limit')), 'HR-4: a rate-limit error message from the gate\'s own call saves the stop');
    const off = acked({ facts: { writeCount: () => { throw new Error('offline'); } } });
    gate.decide(comment(5, 'hi'), off);
    assert(!fs.existsSync(path.join(gate.sessionDir(off), 'STOP-rate-limit')), 'an ordinary failure of the gate\'s own call sets no rate-limit stop');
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
  r = gate.decide(bash('gh api repos/o/r/issues/5/comments -F body=@body.md'), acked({ projectDir: dir, sessionId: 'x' }));
  assert(r.code === 2, 'a body file is read relative to the command\'s directory');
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
  gate.decide(bash('git push origin feature:claude/test-branch'), acked({ facts: { pushedText: (d, ref) => { src = ref; return { messages: '', added: [] }; } } }));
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

console.log('rule gate: login, counts and PR facts');
{
  let r = gate.decide(comment(5, 'hi'), acked({ facts: { login: () => gate.APP_TOKEN } }));
  assert(r.code === 2 && r.stderr.includes('App installation token'), 'HR-4: an App token\'s writes are refused, since its count can\'t be named');
  const now = Date.parse('2026-12-11T09:00:00Z');
  const at = (min) => new Date(now - min * 60000).toISOString();
  const act = [{ actor: { login: 'ABlueAgent' }, timestamp: at(5) }, { actor: { login: 'ablueagent' }, timestamp: at(59) },
    { actor: { login: 'ABlueAgent' }, timestamp: at(61) }, { actor: { login: 'someone' }, timestamp: at(1) }];
  assert(gate.countPushes(act, 'ABlueAgent', now) === 2, 'pushes are counted for the login (any case) within the hour only');
  {
    // Codex, PR #676: a full activity page that stays inside the hour may leave pushes out.
    const recent = Array.from({ length: 100 }, (_, i) => ({ actor: { login: i % 2 ? 'x' : 'ABlueAgent' }, timestamp: at(i % 50) }));
    let unknown = false;
    try { gate.countPushes(recent, 'ABlueAgent', now); } catch (e) { unknown = /push count is unknown/.test(e.message); }
    assert(unknown, 'HR-4: a full activity page with nothing an hour old makes the push count unknown (refused)');
    const reached = [...recent.slice(0, 99), { actor: { login: 'x' }, timestamp: at(70) }];
    assert(gate.countPushes(reached, 'ABlueAgent', now) === 50, 'a full activity page that reaches an hour back is a complete count');
    const r2 = gate.decide(bash('git push origin claude/test-branch'), acked({ facts: { pushCount: (l, repo, t) => gate.countPushes(recent, l, t) } }));
    assert(r2.code === 2 && /push count is unknown/.test(r2.stderr), 'HR-4: a push is refused when the activity list can\'t reach an hour back');
  }
  const ev = (min, login = 'ABlueAgent') => ({ actor: { login }, created_at: at(min) });
  const full = Array.from({ length: 100 }, (_, i) => ev(i % 50));
  assert(gate.countWrites((p) => (p === 1 ? full : [ev(30), ev(70)]), 'ABlueAgent', now) === 101, 'writes are counted across pages until the list ends past an hour back');
  {
    // The events list is in delivery order: a late push with an old created_at can sit above newer
    // events, so an old event must not end the count (found live on PR #676: the count read 0).
    const late = [ev(10), ev(300), ev(20), ev(30, 'x'), ...Array.from({ length: 96 }, () => ev(40))];
    const oldPage = Array.from({ length: 100 }, () => ev(90));
    assert(gate.countWrites((p) => (p === 1 ? late : oldPage), 'ABlueAgent', now) === 98, 'an old event delivered late doesn\'t end the count; it ends at a page with nothing from the last hour');
    const mixed = [ev(10), ...Array.from({ length: 99 }, (_, i) => ev(i % 2 ? 5 : 120))];
    assert(gate.countWrites((p) => (p === 1 ? mixed : oldPage), 'ABlueAgent', now) === 50, 'a full page with old and recent events goes on to the next page');
  }
  assert(gate.countWrites(() => [ev(10), ev(10, 'x'), ev(61)], 'ABlueAgent', now) === 1, 'a short page that reaches an hour back ends the count');
  {
    // Codex, PR #676: a list that runs out inside the hour is an unknown count, not a known one.
    const unknown = (fetch) => { try { gate.countWrites(fetch, 'ABlueAgent', now); return false; } catch (e) { return /ran out/.test(e.message); } };
    assert(unknown(() => [ev(10), ev(10, 'x')]), 'a short page that never reaches an hour back makes the count unknown (refused)');
    assert(unknown(() => []), 'an empty events list makes the count unknown (refused)');
    assert(unknown((p) => (p === 1 ? full : [])), 'a full page followed by an empty one makes the count unknown (refused)');
    const r2 = gate.decide(comment(5, 'hi'), acked({ facts: { writeCount: (l, repo, t) => gate.countWrites(() => [ev(10)], l, t) } }));
    assert(r2.code === 2 && /ran out/.test(r2.stderr), 'HR-4: a write is refused when the events list ends inside the hour');
  }
  let threw = false;
  try { gate.countWrites(() => full, 'ABlueAgent', now); } catch { threw = true; }
  assert(threw, 'three full pages inside the hour make the count unknown (refused)');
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
  r = gate.decide(bash('gh api graphql -F query=@q.graphql'), acked(blue));
  assert(r.code === 2 && r.stderr.includes('HR-3'), 'a GraphQL query read from a file counts as a write');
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
  gate.decide(bash('git push --signed origin feature'), acked({ facts: { pushedText: (d, ref) => { src = ref; return { messages: '', added: [] }; } } }));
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
