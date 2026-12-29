'use strict';
// Run: node app/composer/dispatch-policy.test.js
//
// S77: the dispatch server's pure checks (dispatch-policy.js). Model-free: the model rule (Haiku and
// Fable refused, unknown models refused, Opus 5.5 max asks), the tier gates (Tier 2 waits for
// "start", Tier 3 refused until S79's phrase check exists), the injection guard, the lane check, the
// 3-agent count, and the guards that must be tested, not just declared: a Tier 1 or 2 worker's write
// to .github/, .claude/ or a key file is denied, and a write outside the lane's declared files stops
// the lane.

const p = require('./dispatch-policy');
const { REFUSAL_CODES } = require('./contracts');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const code = (r) => (r ? r.code : null);
const lane = (o) => ({ lane_id: 'l1', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, files: [], ...o });

process.stdout.write('Model rule\n');
assert(code(p.modelRule(lane({ model: 'haiku-5.5' }))) === 'model_not_allowed', 'Haiku is refused');
assert(code(p.modelRule(lane({ model: 'fable-5.2' }))) === 'model_not_allowed', 'Fable is refused');
assert(code(p.modelRule(lane({ model: 'claude-haiku-4' }))) === 'model_not_allowed', 'a Haiku id with a prefix is refused');
assert(code(p.modelRule(lane({ provider: 'codex', model: 'gpt-fable' }))) === 'model_not_allowed', 'a Fable name under Codex is refused too');
assert(code(p.modelRule(lane({ model: 'qwen-3' }))) === 'model_not_allowed', 'a model the rule does not list is refused (allowlist)');
assert(code(p.modelRule(lane({ model: 'gpt-5' }))) === 'model_not_allowed', 'a Codex model on a Claude lane is refused');
assert(p.modelRule(lane({ model: 'opus-5.5', effort: 'high' })) === null, 'Opus 5.5 high passes');
assert(p.modelRule(lane({ model: 'opus-5.5', effort: 'xhigh' })) === null, 'Opus 5.5 xhigh passes');
assert(p.modelRule(lane({ model: 'sonnet-5.5', effort: 'medium' })) === null, 'Sonnet 5.5 passes');
assert(p.modelRule(lane({ provider: 'codex', model: 'gpt-5.5-codex' })) === null, 'a GPT model on a Codex lane passes');
assert(code(p.modelRule(lane({ effort: 'max' }))) === 'model_needs_ask', 'Opus 5.5 at max asks Blue first');
assert(code(p.modelRule(lane({ effort: 'max' }), { max: false })) === 'model_needs_ask', 'max with no approval still asks');
assert(p.modelRule(lane({ effort: 'max' }), { max: true }) === null, 'Opus 5.5 at max passes once Blue approved it');
assert(p.modelRule(lane({ model: 'sonnet-5.5', effort: 'max' })) === null, 'Sonnet at max does not ask (the rule names Opus 5.5 max)');

process.stdout.write('Tiers\n');
assert(p.tierGate(lane({ tier: 1 })) === null, 'Tier 1 starts by itself');
assert(code(p.tierGate(lane({ tier: 2 }))) === 'tier_needs_start', 'Tier 2 waits for "start"');
assert(code(p.tierGate(lane({ tier: 2 }), { approvals: { start: 'yes' } })) === 'tier_needs_start', 'only a real true approval counts');
assert(p.tierGate(lane({ tier: 2 }), { approvals: { start: true } }) === null, 'Tier 2 starts after "start"');
assert(code(p.tierGate(lane({ tier: 3 }), { approvals: { start: true } })) === 'phrase_check_unavailable', 'Tier 3 is refused until the phrase check exists, even with "start"');
assert(code(p.tierGate(lane({ tier: 3 }), { phraseGate: () => false })) === 'tier_needs_phrase', 'Tier 3 waits for the phrase');
assert(code(p.tierGate(lane({ tier: 3 }), { phraseGate: () => 'unavailable' })) === 'phrase_check_unavailable', 'a phrase check that cannot run refuses by name');
assert(code(p.tierGate(lane({ tier: 3 }), { phraseGate: () => { throw new Error('safeStorage'); } })) === 'phrase_check_unavailable', 'a phrase check that throws refuses, never passes');
assert(code(p.tierGate(lane({ tier: 3 }), { phraseGate: () => 1 })) === 'tier_needs_phrase', 'only true from the phrase check passes Tier 3');
assert(p.tierGate(lane({ tier: 3 }), { phraseGate: () => true }) === null, 'Tier 3 starts once the phrase check says true');

process.stdout.write('Injection guard\n');
assert(p.injectionGuard(1, { tainted: true }) === null, 'Tier 1 work may still start after a receipt was read');
assert(code(p.injectionGuard(2, { tainted: true, taintSource: 'a receipt' })) === 'runtime_mode_escalation_denied', 'Tier 2 after a receipt is refused');
assert(code(p.injectionGuard(3, { tainted: true })) === 'runtime_mode_escalation_denied', 'Tier 3 after worker text is refused');
assert(code(p.injectionGuard(2, {})) === 'runtime_mode_escalation_denied', 'an unknown taint state counts as tainted (fail closed)');
assert(p.injectionGuard(2, { tainted: false }) === null, 'Tier 2 with Blue\'s input newest is not refused by the guard');
assert(p.injectionGuard(2, { tainted: true, approvedSinceTaint: true }) === null, 'Blue approving after the taint lets it go on');

process.stdout.write('Lane check\n');
{
  const a = lane({ lane_id: 'a', files: ['app/main.js', 'docs/x.md'] });
  const b = lane({ lane_id: 'b', files: ['App\\Main.js'] });
  const c = lane({ lane_id: 'c', files: ['app/other.js'] });
  const r = p.laneCheck([a, b, c]);
  assert(!r.ok && r.conflicts.length === 1 && r.conflicts[0].lanes.join() === 'a,b', 'two lanes writing one file conflict (case and slash insensitive)');
  assert(p.laneCheck([a, { ...b, after: ['a'] }, c]).ok, 'no conflict when one lane runs after the other');
  assert(p.laneCheck([a, c]).ok, 'lanes writing different files pass');
  const d = lane({ lane_id: 'd', files: ['app/main.js'], after: ['e'] });
  const e = lane({ lane_id: 'e', files: [], after: ['a'] });
  assert(p.laneCheck([a, d, e]).ok, 'waiting through another lane counts as running after');
  assert(code(p.planShape([a, { ...a }])) === 'invalid_arguments', 'a duplicate lane id is refused');
  assert(code(p.planShape([{ ...a, after: ['zz'] }])) === 'invalid_arguments', 'waiting for a lane that does not exist is refused');
  assert(code(p.planShape([{ ...a, after: ['a'] }])) === 'invalid_arguments', 'a lane waiting for itself is refused');
  assert(code(p.planShape([{ ...a, after: ['b'] }, { ...b, after: ['a'] }])) === 'invalid_arguments', 'a cycle is refused');
  assert(code(p.runtimeLaneConflict(c, [a], [])) === null, 'a lane may start beside a running lane with other files');
  assert(code(p.runtimeLaneConflict(b, [a], [])) === 'lane_conflict', 'a lane may not start while a running lane writes its files');
  assert(code(p.runtimeLaneConflict(c, [], ['a'])) === 'lane_conflict', 'a lane may not start before the lanes it waits for finish');
}

process.stdout.write('3-agent count\n');
assert(p.agentCap(0) === null && p.agentCap(2) === null, 'up to 2 running, a third may start');
assert(code(p.agentCap(3)) === 'agent_cap_reached', 'with 3 running, a fourth is refused');
assert(p.AGENT_CAP === 3, 'the cap is 3');

process.stdout.write('Sensitive paths (guards tested, not just declared)\n');
for (const f of ['.github/workflows/ci.yml', '.claude/settings.json', '.CLAUDE/hooks/x.js', 'AGENTS.md', 'claude.md',
  '.env', 'app/.env.local', 'keys/server.pem', 'deploy/id_rsa', 'x/credentials.json', 'app/process-tree.js',
  'app/composer/dispatch-server.js', 'app/pane-status/pane-status-pipe.js', '.npmrc',
  // review run 1: instruction files at any depth, the app's own security code, dependency manifests
  'docs/AGENTS.md', 'app/CLAUDE.md', 'CLAUDE.local.md', 'sub/.mcp.json', 'pkg/.claude/settings.json', '.codex/config.toml',
  '.git/hooks/pre-commit', '.husky/pre-push', '.vscode/tasks.json', 'app/main.js', 'app/preload.js', 'app/pty-env.js',
  'app/launchers.js', 'app/composer/contracts.js', 'app/package.json', 'app/package-lock.json',
  'keys/a.ppk', 'x/.netrc', 'deploy/id_ecdsa', 'GITHUB~1/workflows/x.yml']) {
  assert(p.isSensitivePath(f), `${f} is sensitive`);
}
for (const f of ['app/main.css', 'docs/README.md', 'app/renderer/stage.js', 'environment.md', 'docs/agents-notes.md']) {
  assert(!p.isSensitivePath(f), `${f} is not sensitive`);
}
assert(code(p.sensitivePathTier(lane({ tier: 2, files: ['.github/workflows/ci.yml'] }))) === 'launcher_guard_denied', 'a Tier 2 lane declaring a CI file is refused at the plan');
assert(p.sensitivePathTier(lane({ tier: 3, files: ['.github/workflows/ci.yml'] })) === null, 'a Tier 3 lane may declare it');

process.stdout.write('Write check (a write outside the lane stops it)\n');
{
  const l = lane({ tier: 1, files: ['app/a.js', 'docs/b.md'] });
  assert(p.writeCheck(l, 'app/a.js') === null, 'a declared file may be written');
  assert(p.writeCheck(l, './App\\A.js') === null, 'the same file in another spelling may be written');
  assert(code(p.writeCheck(l, 'app/c.js')) === 'write_outside_lane', 'an undeclared file stops the lane');
  assert(code(p.writeCheck(l, '../other/app/a.js')) === 'write_outside_lane', 'a path climbing out stops the lane');
  assert(code(p.writeCheck(l, 'C:\\Users\\blue\\x')) === 'write_outside_lane', 'a drive path stops the lane');
  assert(code(p.writeCheck(l, '/etc/passwd')) === 'write_outside_lane', 'an absolute path stops the lane');
  const declaredSensitive = lane({ tier: 2, files: ['.claude/settings.json', '.github/x.yml', 'secrets/prod.key'] });
  for (const f of declaredSensitive.files) {
    assert(code(p.writeCheck(declaredSensitive, f)) === 'write_outside_lane', `a Tier 2 worker writing ${f} is denied even if declared`);
  }
  assert(code(p.writeCheck(lane({ tier: 1, files: ['.github/x.yml'] }), '.github/x.yml')) === 'write_outside_lane', 'a Tier 1 worker writing .github/ is denied');
  assert(p.writeCheck(lane({ tier: 3, files: ['.github/x.yml'] }), '.github/x.yml') === null, 'a Tier 3 lane may write its declared sensitive file');
}

process.stdout.write('Worker deny rules\n');
{
  const rules = p.workerDenyRules(1);
  for (const r of ['Edit(**/.github/**)', 'Write(**/.claude/**)', 'Edit(**/.env)', 'Write(**/*.pem)', 'Edit(**/AGENTS.md)', 'Edit(app/process-tree.js)', 'Write(app/composer/**)']) {
    assert(rules.includes(r), `Tier 1 settings deny ${r}`);
  }
  assert(JSON.stringify(p.workerDenyRules(2)) === JSON.stringify(rules), 'Tier 2 gets the same deny rules');
  const { PHRASE_DENY_RULES } = require('./safe-phrase');
  assert(JSON.stringify(p.workerDenyRules(3)) === JSON.stringify(PHRASE_DENY_RULES), 'Tier 3 (phrase-approved) gets only the safe-phrase rules from this list');
  assert(PHRASE_DENY_RULES.every((r) => rules.includes(r)), '[T14] S79: every worker\'s settings deny reading or editing the safe-phrase hash file');
  // One list: every entry the write check refuses has a deny rule, so the two can't drift apart.
  const edits = new Set(rules.filter((r) => r.startsWith('Edit(')).map((r) => r.slice(5, -1)));
  assert(p.SENSITIVE_DIRS.every((d) => edits.has(`**/${d}/**`)), 'every sensitive folder has a deny rule');
  assert(p.SENSITIVE_PREFIXES.every((d) => edits.has(`${d}**`)), 'every sensitive root folder has a deny rule');
  assert(p.SENSITIVE_FILES.every((f) => edits.has(f)), 'every sensitive file has a deny rule');
  assert(p.SENSITIVE_NAMES.every(([, g]) => g.length > 0 && g.every((x) => edits.has(x))), 'every sensitive file-name pattern has its deny globs');
  const samples = ['a.ppk', 'a.kdbx', 'a.jks', 'a.keystore', 'id_dsa', 'id_ecdsa', 'tokens.json', '.pypirc', '.netrc', 'CLAUDE.local.md', '.mcp.json'];
  assert(samples.every((x) => p.isSensitivePath(`deep/${x}`)), 'the names the run-1 review found missing are sensitive');
  // the other direction: no deny glob covers a file the check lets a Tier 1 lane declare
  assert(!p.isSensitivePath('app/tokenizer.js') && !edits.has('**/token*') && !edits.has('**/secret*'), 'the deny globs are no broader than the check (app/tokenizer.js is neither)');
}

process.stdout.write('Worker command rules (S80 part 2c (g))\n');
{
  const fs = require('node:fs');
  const path = require('node:path');
  const repoDeny = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '.claude', 'settings.json'), 'utf8')).permissions.deny;
  assert(Array.isArray(repoDeny) && repoDeny.length >= 30, 'the repository\'s own deny list is read (35 rules today), so the next check compares something');
  for (const tier of [1, 2, 3]) {
    const r = p.workerCommandRules({ tier, files: ['app/x.js'], branch: 'claude/lane-1' });
    assert(repoDeny.every((x) => r.deny.includes(x)), `Tier ${tier}: every rule of the repository's own deny list is on the worker's deny list`);
    for (const x of ['Bash(gh pr merge:*)', 'PowerShell(gh pr merge:*)', 'Bash(git push origin main:*)', 'Bash(git push origin master:*)',
      'Bash(git push --force-with-lease:*)', 'Bash(git push --mirror:*)', 'PowerShell(git push -f:*)', 'Bash(git add -f:*)', 'Bash(git add --force:*)', 'PowerShell(git add --force:*)']) {
      assert(r.deny.includes(x), `Tier ${tier}: a worker never runs ${x}`);
    }
  }
  const build = p.workerCommandRules({ tier: 1, files: ['app/x.js'], branch: 'claude/lane-1' });
  for (const x of ['Bash(git commit:*)', 'Bash(gh pr create --draft:*)',
    'Bash(git push origin claude/lane-1)', 'Bash(git push -u origin claude/lane-1)', 'PowerShell(git push origin claude/lane-1)']) {
    assert(build.allow.includes(x), `a Tier 1 build lane runs ${x} without asking`);
  }
  assert(build.allow.length === 8, 'a Tier 1 build lane gets exactly the fixed list (4 commands, in both shells)');
  // Final security check 2: a forced add has more spellings than its leading flag (`git add . -f`,
  // `git add -A --force`), and a prefix rule `git add:*` would allow them all. So staging asks.
  const allows = (cmd) => build.allow.some((rule) => {
    const m = /^(?:Bash|PowerShell)\((.*)\)$/.exec(rule);
    if (!m) return false;
    return m[1].endsWith(':*') ? cmd.startsWith(m[1].slice(0, -2)) : cmd === m[1];
  });
  assert(allows('git commit -m x') && allows('git push origin claude/lane-1'), 'the matcher used below sees the list\'s own commands');
  for (const cmd of ['git add . -f', 'git add -A --force', 'git add -f x', 'git add .', 'git add app/x.js']) {
    assert(!allows(cmd), `staging asks, so no forced add slips through the list (${cmd})`);
  }
  assert(!build.allow.some((x) => /npm|node /.test(x)), 'running the tests still asks: a test file the lane wrote is code the lane wrote');
  assert(!build.allow.some((x) => /gh pr (create(?! --draft)|ready|merge)|gh api|git push origin main|git checkout|git reset|rm /.test(x)), 'nothing past the fixed list is allowed (no ready, merge, gh api, checkout, reset or rm)');
  assert(!build.allow.some((x) => build.deny.includes(x)), 'no command is both allowed and denied');
  assert(p.workerCommandRules({ tier: 1, files: [], branch: 'claude/lane-1' }).allow.length === 0, 'a read-only Tier 1 lane (no files) asks for every command');
  assert(p.workerCommandRules({ tier: 2, files: ['app/x.js'], branch: 'claude/lane-1' }).allow.length === 0, 'a Tier 2 lane asks for every command');
  assert(p.workerCommandRules({ tier: 3, files: ['app/x.js'], branch: 'claude/lane-1' }).allow.length === 0, 'a Tier 3 lane asks for every command');
  const noBranch = p.workerCommandRules({ tier: 1, files: ['app/x.js'] });
  assert(noBranch.allow.length === 4 && !noBranch.allow.some((x) => x.includes('git push')), 'a build lane whose branch is not known gets no push rule, so its push asks');
  const nullBranch = p.workerCommandRules({ tier: 1, files: ['app/x.js'], branch: null });
  assert(nullBranch.allow.length === 4 && !nullBranch.allow.some((x) => x.includes('git push')), 'a branch of null is "not known": no push rule');
  for (const b of ['claude/s80-2c.g', 'codex/x_y', 'claude/main-fix', 'claude/s80-mainline']) {
    const r = p.workerCommandRules({ tier: 1, files: ['app/x.js'], branch: b });
    assert(r.allow.includes(`Bash(git push origin ${b})`), `an ordinary lane branch gets its push rule (${b})`);
  }
  for (const b of ['main', 'MAIN', 'master', 'HEAD', 'claude/x y', 'a:main', 'claude/*', '+main', '-f', 'a..b', 'x/', 'x.lock', '', 'a"b', 'a\nb', 7,
    'a//b', 'x.', 'refs/heads/main', 'heads/main', 'refs/heads/master', 'Refs/Heads/Main', 'heads/x', 'refs/tags/v1', 'claude/main', 'origin/master', 'x/HEAD']) {
    let threw = false;
    try { p.workerCommandRules({ tier: 1, files: ['app/x.js'], branch: b }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `a branch the push rule can't name safely is refused (${JSON.stringify(b)})`);
  }
  for (const t of [0, 4, '1', undefined]) {
    let threw = false;
    try { p.workerCommandRules({ tier: t, files: [] }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `a lane without a valid tier gets no rules (${JSON.stringify(t)})`);
  }
}

process.stdout.write('Every refusal uses a contract code\n');
{
  const all = [p.modelRule(lane({ model: 'haiku-5.5' })), p.tierGate(lane({ tier: 2 })), p.injectionGuard(2, {}), p.agentCap(5),
    p.writeCheck(lane(), 'x'), p.sensitivePathTier(lane({ files: ['.env'] })), p.runtimeLaneConflict(lane(), [], ['z'])];
  assert(all.every((r) => r && r.code in REFUSAL_CODES && typeof r.reason === 'string'), 'each check refuses with a code from REFUSAL_CODES and a reason');
}

process.stdout.write(`\ncomposer-dispatch-policy: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
