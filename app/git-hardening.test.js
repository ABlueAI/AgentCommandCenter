'use strict';
// Run: node app/git-hardening.test.js
// Issue #366: review-diff's git runs (and branch status's, app/branch-status.test.js) get a minimal
// environment and fixed settings. The last test
// sets commands in a real repository's config and attributes, shows plain git runs each of them,
// then runs the real review-diff handler. Hooks are pinned at the environment level only.

const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { promisify } = require('node:util');
const vm = require('node:vm');
const gitHardening = require('./git-hardening');
const { validBranchName } = require('./task-name');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`git-hardening: ${passed} passed, ${failed} failed\n`));

const exec = promisify(execFile);
// A listing as `git config --list --name-only --show-scope -z` prints it.
const scoped = (names, scope = 'local') => names.map((name) => `${scope}\0${name}\0`).join('');
const configOf = (env) => new Map(Array.from({ length: Number(env.GIT_CONFIG_COUNT) },
  (_, i) => [env['GIT_CONFIG_KEY_' + i], env['GIT_CONFIG_VALUE_' + i]]));


test('configAddedSince: a program setting the first listing lacked refuses the run (#809)', () => {
  const base = scoped(gitHardening.BASE_CONFIG.map(([n]) => n.toLowerCase()), 'command');
  const before = base + scoped(['filter.lfs.clean', 'user.name']);
  assert.equal(gitHardening.configAddedSince(before, before), null, 'the same listing: nothing added');
  assert.equal(gitHardening.configAddedSince(before, base + scoped(['filter.lfs.clean'])), null, 'a removed key refuses nothing');
  assert.equal(gitHardening.configAddedSince(before, before + scoped(['core.editor', 'alias.x'])), null, 'keys that name no program it empties');
  for (const added of ['filter.planted.smudge', 'filter.planted.process', 'diff.planted.command', 'diff.external',
    'protocol.file.allow', 'hook.planted.command']) {
    const reason = gitHardening.configAddedSince(before, before + scoped([added], 'worktree'));
    assert.match(reason, /changed during the run \(1 new program setting\)/, added);
    assert.doesNotMatch(reason, /planted/, 'the reason quotes no config text: ' + added);
  }
  assert.match(gitHardening.configAddedSince(before, before + scoped(['filter.a.clean', 'filter.b.clean'])), /\(2 new program settings\)/);
  assert.equal(gitHardening.configAddedSince(before, before + scoped(['core.fsmonitor'])), null,
    'core.fsmonitor is always set to false at command scope, so a later one adds nothing');
  assert.throws(() => gitHardening.configAddedSince(before, before.replace(/command/g, 'local')), /ignored its command-line config/,
    'a second listing without the base keys at command scope throws: a failed check, not a change');
  assert.throws(() => gitHardening.configAddedSince(before, 'command\0core.fsmonitor'), TypeError, 'a broken listing throws, never "nothing added"');
});

test('configAddedSince with real git: a filter written to the config after the first listing is found (#809)', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-809-'));
  try {
    execFileSync('git', ['init', '-q', repo]);
    const env = gitHardening.gitEnv(process.env);
    const list = async () => (await exec('git', ['-C', repo, ...gitHardening.CONFIG_LIST_ARGS], { env })).stdout;
    const before = await list();
    assert.equal(gitHardening.configAddedSince(before, await list()), null, 'nothing changed: nothing added');
    execFileSync('git', ['-C', repo, 'config', 'filter.planted.clean', 'node -e 0']);
    assert.match(gitHardening.configAddedSince(before, await list()), /changed during the run/);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('gitEnv keeps only what git needs and drops tokens, keys and GIT_* redirections', () => {
  const env = gitHardening.gitEnv({
    Path: 'C:\\bin', SystemRoot: 'C:\\Windows', USERPROFILE: 'D:\\profile-fixture', TEMP: 'C:\\tmp',
    ProgramData: 'C:\\ProgramData',
    GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', OPENAI_API_KEY: 'secret',
    GIT_DIR: 'C:\\elsewhere', GIT_WORK_TREE: 'C:\\elsewhere', GIT_CONFIG_PARAMETERS: "'core.pager'='x'",
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'run-me', GIT_EXTERNAL_DIFF: 'x',
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'ext',
  });
  assert.equal(env.Path, 'C:\\bin');
  assert.equal(env.SystemRoot, 'C:\\Windows');
  assert.equal(env.USERPROFILE, 'D:\\profile-fixture');
  assert.equal(env.TEMP, 'C:\\tmp');
  assert.equal(env.ProgramData, 'C:\\ProgramData', 'Git for Windows finds its ProgramData config');
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GIT_DIR', 'GIT_WORK_TREE',
    'GIT_CONFIG_PARAMETERS', 'GIT_EXTERNAL_DIFF', 'GIT_CONFIG_NOSYSTEM']) assert.equal(env[name], undefined, name + ' is dropped');
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'none', 'an inherited protocol list is replaced');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0');
  assert.equal(env.GIT_NO_LAZY_FETCH, '1');
  const config = configOf(env);
  assert.equal(config.get('core.fsmonitor'), 'false', 'the inherited fsmonitor value is replaced, not kept');
  assert.equal(config.get('core.hooksPath'), os.devNull);
  assert.equal(config.get('protocol.allow'), 'never');
  assert.equal(config.get('diff.submodule'), 'short');
  assert.equal(config.size, 4);
});

test('configOverrides covers every driver, protocol and hook key and nothing else', () => {
  const listing = scoped([
    'user.name', 'filter.lfs.clean', 'filter.lfs.smudge', 'filter.lfs.process', 'filter.lfs.required',
    'Filter.Mixed.Case.CLEAN', 'filter.a=b.c.clean', 'diff.word.textconv', 'diff.tool.command', 'diff.external',
    'diff.renames', 'diff.word.binary', 'core.fsmonitor', 'core.editor', 'filter.noSub', 'diff.external',
    'protocol.ext.allow', 'protocol.allow', 'protocol.version', 'hook.lint.command', 'hook.lint.event',
    'remote.origin.url\nhttps://example.invalid/repo.git',
  ]);
  assert.deepEqual(gitHardening.configOverrides(listing), [
    ['filter.lfs.clean', ''], ['filter.lfs.smudge', ''], ['filter.lfs.process', ''], ['filter.lfs.required', 'false'],
    ['Filter.Mixed.Case.CLEAN', ''], ['filter.a=b.c.clean', ''], ['diff.word.textconv', ''], ['diff.tool.command', ''],
    ['diff.external', ''], ['core.fsmonitor', 'false'], ['protocol.ext.allow', 'never'], ['hook.lint.enabled', 'false'],
  ]);
  assert.deepEqual(gitHardening.configOverrides(''), []);
  assert.throws(() => gitHardening.configOverrides(undefined), TypeError, 'a failed read is never "nothing to override"');
  assert.throws(() => gitHardening.configOverrides('local\0filter.x.clean\0local\0'), TypeError, 'an unpaired listing refuses');
  assert.throws(() => gitHardening.configOverrides('local\0filter.x.clean'), TypeError, 'a cut-off listing refuses');
});

test('commandScopeApplied is true only when the listing shows every base key at command scope', () => {
  const base = ['core.fsmonitor', 'core.hookspath', 'protocol.allow', 'diff.submodule'];
  assert.equal(gitHardening.commandScopeApplied(scoped(base, 'command')), true);
  assert.equal(gitHardening.commandScopeApplied(scoped(base.slice(1), 'command')), false);
  assert.equal(gitHardening.commandScopeApplied(scoped(base, 'local')), false, 'the same names from the repository config do not count');
  assert.equal(gitHardening.commandScopeApplied(''), false);
  assert.throws(() => gitHardening.commandScopeApplied(null), TypeError);
});

test('worktreeGitEnv puts the overrides after the base config, numbered from zero', () => {
  const env = gitHardening.worktreeGitEnv({ PATH: '/bin' }, 'local\0filter.x.clean\0');
  assert.equal(env.GIT_CONFIG_COUNT, '5');
  assert.equal(env.GIT_CONFIG_KEY_4, 'filter.x.clean');
  assert.equal(env.GIT_CONFIG_VALUE_4, '');
  assert.equal(env.PATH, '/bin');
});

function loadReviewDiff(dependencies) {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = main.indexOf("ipcMain.handle('review-diff', async");
  assert.notEqual(start, -1, 'review-diff is registered in main');
  const end = main.indexOf('\n});', start);
  let handler;
  // Buffer is a global in Electron's main process; review-diff uses it to report the saved size (#477).
  // spotlight is main's require('./spotlight'): the diff is saved Spotlighting-marked (S94).
  vm.runInNewContext(main.slice(start, end + 4), {
    fs, path, Buffer, spotlight: require('./spotlight'), ipcMain: { handle: (name, fn) => { handler = fn; } }, ...dependencies,
  });
  return handler;
}

test('review-diff runs none of the commands a worktree config names; plain git runs each of them', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hardening-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const subSource = path.join(root, 'sub-source');
  const markers = path.join(root, 'markers');
  fs.mkdirSync(markers);
  // Git runs these through its own sh; forward slashes keep the path one word there.
  const mark = (name) => `echo ran > '${path.join(markers, name).split(path.sep).join('/')}'`;
  const gitIn = (dir) => (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' }).toString();
  const commit = (dir, message) => gitIn(dir)('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message);
  const git = gitIn(repo);
  execFileSync('git', ['init', '-q', '-b', 'main', subSource]);
  fs.writeFileSync(path.join(subSource, 'c.txt'), 'three\n');
  gitIn(subSource)('add', '.');
  commit(subSource, 'Sub fixture');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'two\n');
  fs.writeFileSync(path.join(repo, '.gitattributes'), 'a.txt filter=evil diff=evil\nb.txt filter=a=b.c\n');
  git('add', '.');
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', subSource, 'sub');
  commit(repo, 'Fixture');
  // Set after the commit, in the repository's config, an included file and the submodule's own config.
  git('config', 'filter.evil.clean', `${mark('clean')}; cat`);
  git('config', 'filter.evil.smudge', `${mark('smudge')}; cat`);
  git('config', 'filter.evil.required', 'true');
  const included = path.join(root, 'included.gitconfig');
  execFileSync('git', ['config', '--file', included, 'filter.a=b.c.clean', `${mark('clean-included')}; cat`]);
  git('config', 'include.path', included);
  git('config', 'diff.evil.textconv', `${mark('textconv')}; cat`);
  git('config', 'diff.external', `${mark('external')}; true`);
  git('config', 'core.fsmonitor', `${mark('fsmonitor')}; false`);
  git('config', 'diff.submodule', 'diff');
  const sub = path.join(repo, 'sub');
  fs.writeFileSync(path.join(sub, 'c.txt'), 'three changed\n');
  gitIn(sub)('add', '.');
  commit(sub, 'Sub change');
  gitIn(sub)('config', 'diff.external', `${mark('submodule-external')}; true`);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one changed\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'two changed\n');
  const planted = () => fs.readdirSync(markers).sort();

  // The fixture is armed: plain git runs every one of them.
  git('diff', 'main', '--');
  git('diff', '--no-ext-diff', 'main', '--');
  const armed = planted();
  assert.deepEqual(armed, ['clean', 'clean-included', 'external', 'fsmonitor', 'smudge', 'submodule-external', 'textconv'],
    'plain git runs each planted command');
  for (const name of armed) fs.rmSync(path.join(markers, name));

  const refusals = [];
  const reviewDiff = loadReviewDiff({
    gitHardening,
    process: { env: { ...process.env, GH_TOKEN: 'fixture-secret' } },
    launcherGate: { assess: () => ({ ok: true }) },
    isLaunchRequest: (req, fields) => Object.keys(req).every((key) => fields.includes(key)),
    validBranchName,
    launcherAuthorizer: { authorize: () => ({ ok: true, dir: repo }) },
    runHelper: async (name, args, options) => (await exec(name, args, options)).stdout,
    refuseLaunch: (launcher, reason, detail) => { refusals.push([launcher, reason, detail]); return { ok: false, error: reason }; },
    helperError: (error) => String(error.code),
    helperDetail: (error) => ': ' + String(error.stderr || '').trim(),
  });
  const result = await reviewDiff({}, { worktree: repo });
  assert.deepEqual(refusals, []);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.files, 3);
  const saved = fs.readFileSync(path.join(repo, '.agent-review.diff'), 'utf8');
  assert.match(saved, /^\+one changed$/m, 'the diff shows the raw change, with no driver applied');
  assert.match(saved, /^\+two changed$/m);
  assert.match(saved, /^\+Subproject commit [0-9a-f]{40}$/m, 'the submodule shows as a short commit change');
  assert.deepEqual(planted(), [], 'no planted command ran');
});
