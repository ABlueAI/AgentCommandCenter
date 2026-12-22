'use strict';
// Run: node app/connector-profiles.test.js
//
// S99: which connected apps a project may use. The first 21 cases are gsong/ccmcp's
// src/__tests__/selection-cache.test.ts at d95db761fc769f2a7efa97babd2a041a6bab465f (MIT), moved to
// node:test. Two were fixed: upstream's cache tests on Windows wrote to the real %LOCALAPPDATA%
// (getCacheDir ignores XDG_CACHE_HOME there), and its corrupted-file case wrote a name ("abc123")
// the loader never reads. Here every case uses its own temporary store, and the damaged file is
// written at the exact name the loader reads. Three getProjectDir cases changed with the module:
// only git's "not a git repository" answer falls back to the folder's own path; any other git
// failure, a failed worktree list included, now throws instead of quietly re-keying the project.
// The cases after them are Mako's own.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const profiles = require('./connector-profiles');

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
after(() => process.stdout.write(`connector-profiles: ${passed} passed, ${failed} failed\n`));

function tempDir(t, label) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `mako-test-apps-${label}-`)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A project folder and a separate store folder, both temporary.
function setup(t) {
  const root = tempDir(t, 'case');
  const project = path.join(root, 'project');
  const store = path.join(root, 'store');
  fs.mkdirSync(project);
  return { root, project, store };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
}

const FOLDER = '1AbCdEfGhIjKlMnOp';

// ---- Ported: getCacheDir (now: the store is the caller's folder) --------------------------------

test('ported getCacheDir: the store is the absolute folder the caller passes', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const files = fs.readdirSync(store);
  assert.equal(files.length, 1);
  assert.match(files[0], /^profile-[0-9a-f]{64}\.json$/);
  await assert.rejects(profiles.loadProfile({ storeDir: 'relative/store', projectPath: project }), /absolute folder/);
});

// ---- Ported: getProjectDir ---------------------------------------------------------------------

test('ported getProjectDir: returns a valid project directory', (t) => {
  const { project } = setup(t);
  const result = profiles.getProjectDir(project);
  assert.ok(result);
  assert.equal(typeof result, 'string');
});

test('ported getProjectDir: returns git root when git command succeeds', (t) => {
  const { project } = setup(t);
  const result = profiles.getProjectDir(project, () => '/path/to/repo\n');
  assert.equal(result, path.resolve('/path/to/repo'));
});

test('ported getProjectDir: trims whitespace from git root', (t) => {
  const { project } = setup(t);
  const result = profiles.getProjectDir(project, () => '  /path/to/repo  \n');
  assert.equal(result, path.resolve('/path/to/repo'));
});

function notARepository() {
  const error = new Error('Command failed: git rev-parse --show-toplevel');
  error.status = 128;
  error.stderr = 'fatal: not a git repository (or any of the parent directories): .git\n';
  return error;
}

test("ported (changed) getProjectDir: falls back to the project's real path when git says it is not a repository", (t) => {
  const { project } = setup(t);
  const result = profiles.getProjectDir(project, () => {
    throw notARepository();
  });
  assert.equal(result, fs.realpathSync.native(project));
});

test('ported (changed) getProjectDir: any other git failure throws instead of re-keying the project', (t) => {
  const { project } = setup(t);
  const failures = [
    new Error('git command failed'),
    Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }),
    Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('dubious'), { status: 128, stderr: 'fatal: detected dubious ownership in repository' }),
  ];
  for (const failure of failures) {
    assert.throws(
      () =>
        profiles.getProjectDir(project, () => {
          throw failure;
        }),
      profiles.GitError,
      failure.message,
    );
  }
});

test('ported getProjectDir: returns main worktree path when in a worktree', (t) => {
  const { project } = setup(t);
  let callCount = 0;
  const result = profiles.getProjectDir(project, () => {
    callCount++;
    if (callCount === 1) return '/path/to/worktree\n';
    return `worktree /path/to/main/repo
HEAD abcd1234567890abcd1234567890abcd12345678
branch refs/heads/main

worktree /path/to/worktree
HEAD efgh5678901234efgh5678901234efgh56789012
branch refs/heads/feature
`;
  });
  assert.equal(result, path.resolve('/path/to/main/repo'));
  assert.equal(callCount, 2);
});

test('ported (changed) getProjectDir: a failed worktree list throws instead of using the current root', (t) => {
  const { project } = setup(t);
  let callCount = 0;
  assert.throws(
    () =>
      profiles.getProjectDir(project, () => {
        callCount++;
        if (callCount === 1) return '/path/to/repo\n';
        throw new Error('worktree list failed');
      }),
    /worktrees/,
  );
  assert.equal(callCount, 2);
});

test('ported getProjectDir: handles worktree list with no worktree line', (t) => {
  const { project } = setup(t);
  let callCount = 0;
  const result = profiles.getProjectDir(project, () => {
    callCount++;
    return callCount === 1 ? '/path/to/repo\n' : '';
  });
  assert.equal(result, path.resolve('/path/to/repo'));
});

test('ported getProjectDir: returns main worktree when called from main repo', (t) => {
  const { project } = setup(t);
  let callCount = 0;
  const result = profiles.getProjectDir(project, () => {
    callCount++;
    if (callCount === 1) return '/path/to/main/repo\n';
    return `worktree /path/to/main/repo
HEAD abcd1234567890abcd1234567890abcd12345678
branch refs/heads/main
`;
  });
  assert.equal(result, path.resolve('/path/to/main/repo'));
});

// ---- Ported: loadSelections and saveSelections --------------------------------------------------

test('ported: saves and loads selections correctly', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive', 'app-two', 'app-3'] });
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.deepEqual(loaded.apps, ['google-drive', 'app-two', 'app-3']);
  assert.equal(loaded.state, 'ok');
  assert.equal(loaded.notice, null);
});

test('ported: returns no apps, with a notice, when the file does not exist', async (t) => {
  const { project, store } = setup(t);
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.deepEqual(loaded.apps, []);
  assert.equal(loaded.state, 'none');
  assert.equal(loaded.notice, profiles.NOTICES.none);
});

test('ported (fixed): returns no apps when the file the loader reads is corrupted', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const filePath = profiles.profileFilePath(store, profiles.getProjectDir(project));
  assert.ok(fs.existsSync(filePath), 'the damaged file is written where the loader reads');
  await fsp.writeFile(filePath, 'corrupted json', 'utf8');
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.deepEqual(loaded.apps, []);
  assert.equal(loaded.state, 'damaged');
  assert.equal(loaded.notice, profiles.NOTICES.damaged);
});

test('ported: returns no apps when projectDir does not match', async (t) => {
  const { project, store, root } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const other = path.join(root, 'different');
  fs.mkdirSync(other);
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: other });
  assert.deepEqual(loaded.apps, []);
  // A file copied onto another project's name is refused too.
  fs.copyFileSync(
    profiles.profileFilePath(store, profiles.getProjectDir(project)),
    profiles.profileFilePath(store, profiles.getProjectDir(other)),
  );
  const copied = await profiles.loadProfile({ storeDir: store, projectPath: other });
  assert.equal(copied.state, 'other-project');
  assert.deepEqual(copied.apps, []);
});

test('ported: returns no apps when the store does not match', async (t) => {
  const { project, store, root } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const loaded = await profiles.loadProfile({ storeDir: path.join(root, 'other-store'), projectPath: project });
  assert.deepEqual(loaded.apps, []);
});

test('ported: creates the store if it does not exist', async (t) => {
  const { project, root } = setup(t);
  const store = path.join(root, 'deep', 'store');
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.deepEqual(loaded.apps, ['google-drive']);
});

test('ported: different projects have different files', async (t) => {
  const { root, store } = setup(t);
  const one = path.join(root, 'project1');
  const two = path.join(root, 'project2');
  fs.mkdirSync(one);
  fs.mkdirSync(two);
  await profiles.saveProfile({ storeDir: store, projectPath: one, apps: ['app-one'] });
  await profiles.saveProfile({ storeDir: store, projectPath: two, apps: ['app-two'] });
  assert.deepEqual((await profiles.loadProfile({ storeDir: store, projectPath: one })).apps, ['app-one']);
  assert.deepEqual((await profiles.loadProfile({ storeDir: store, projectPath: two })).apps, ['app-two']);
});

test('ported: deletes the file when saving no apps', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['app-one', 'app-two'] });
  assert.equal((await profiles.loadProfile({ storeDir: store, projectPath: project })).apps.length, 2);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: [] });
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.deepEqual(loaded.apps, []);
  assert.equal(loaded.state, 'none');
  assert.deepEqual(fs.readdirSync(store), []);
});

// ---- Ported: clearCache ------------------------------------------------------------------------

test('ported clearCache: removes all profile files', async (t) => {
  const { root, store } = setup(t);
  const one = path.join(root, 'p1');
  const two = path.join(root, 'p2');
  fs.mkdirSync(one);
  fs.mkdirSync(two);
  await profiles.saveProfile({ storeDir: store, projectPath: one, apps: ['app-one'] });
  await profiles.saveProfile({ storeDir: store, projectPath: two, apps: ['app-two'] });
  await profiles.clearProfiles({ storeDir: store });
  assert.deepEqual((await profiles.loadProfile({ storeDir: store, projectPath: one })).apps, []);
  assert.deepEqual((await profiles.loadProfile({ storeDir: store, projectPath: two })).apps, []);
});

test('ported clearCache: does not throw when the store does not exist', async (t) => {
  const { root } = setup(t);
  await profiles.clearProfiles({ storeDir: path.join(root, 'missing') });
});

test('ported clearCache: only removes profile files', async (t) => {
  const { project, store } = setup(t);
  fs.mkdirSync(store);
  const otherFile = path.join(store, 'other-file.json');
  fs.writeFileSync(otherFile, 'test');
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['app-one'] });
  await profiles.clearProfiles({ storeDir: store });
  assert.equal(fs.readFileSync(otherFile, 'utf8'), 'test');
});

// ---- Mako's own cases --------------------------------------------------------------------------

test('two worktrees of one repository share one choice', async (t) => {
  const { root, store } = setup(t);
  const main = path.join(root, 'repo');
  gitRepo(main);
  const worktree = path.join(root, 'wt-feature');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree);
  const sub = path.join(worktree, 'sub');
  fs.mkdirSync(sub);
  assert.equal(profiles.getProjectDir(worktree), fs.realpathSync.native(main));
  await profiles.saveProfile({ storeDir: store, projectPath: worktree, apps: ['google-drive'], driveFolderId: FOLDER });
  const fromMain = await profiles.loadProfile({ storeDir: store, projectPath: main });
  const fromSub = await profiles.loadProfile({ storeDir: store, projectPath: sub });
  assert.deepEqual(fromMain.apps, ['google-drive']);
  assert.equal(fromMain.driveFolderId, FOLDER);
  assert.deepEqual(fromSub.apps, ['google-drive']);
});

test('two repositories in folders with the same name keep separate choices', async (t) => {
  const { root, store } = setup(t);
  const one = path.join(root, 'a', 'mako');
  const two = path.join(root, 'b', 'mako');
  gitRepo(one);
  gitRepo(two);
  await profiles.saveProfile({ storeDir: store, projectPath: one, apps: ['google-drive'], driveFolderId: FOLDER });
  const other = await profiles.loadProfile({ storeDir: store, projectPath: two });
  assert.deepEqual(other.apps, []);
  assert.equal(other.state, 'none');
});

test('a symlinked path to a project is the same project', async (t) => {
  const { root, project, store } = setup(t);
  const link = path.join(root, 'link');
  try {
    fs.symlinkSync(project, link, 'junction');
  } catch (error) {
    t.skip(`symlinks unavailable here (${error.code})`);
    return;
  }
  await profiles.saveProfile({ storeDir: store, projectPath: link, apps: ['google-drive'] });
  assert.deepEqual((await profiles.loadProfile({ storeDir: store, projectPath: project })).apps, ['google-drive']);
});

test('the store may never be inside the project', async (t) => {
  const { root, store } = setup(t);
  const repo = path.join(root, 'repo');
  gitRepo(repo);
  const sub = path.join(repo, 'src');
  fs.mkdirSync(sub);
  await assert.rejects(
    profiles.saveProfile({ storeDir: path.join(repo, '.mako'), projectPath: sub, apps: ['google-drive'] }),
    /inside the project/,
  );
  await assert.rejects(
    profiles.saveProfile({ storeDir: repo, projectPath: repo, apps: ['google-drive'] }),
    /inside the project/,
  );
  await profiles.saveProfile({ storeDir: store, projectPath: sub, apps: ['google-drive'] });
});

test('an unknown version means no apps, with its notice', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const filePath = profiles.profileFilePath(store, profiles.getProjectDir(project));
  const cache = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const version of [2, 0, '1', null]) {
    fs.writeFileSync(filePath, JSON.stringify({ ...cache, version }));
    const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
    assert.equal(loaded.state, 'unknown-version', String(version));
    assert.deepEqual(loaded.apps, []);
    assert.equal(loaded.notice, profiles.NOTICES['unknown-version']);
  }
});

test('a damaged file of any shape means no apps', async (t) => {
  const { project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const filePath = profiles.profileFilePath(store, profiles.getProjectDir(project));
  const good = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const bad = [
    '',
    'null',
    '[]',
    '"x"',
    JSON.stringify({ ...good, apps: 'google-drive' }),
    JSON.stringify({ ...good, apps: ['Google-Drive'] }),
    JSON.stringify({ ...good, apps: ['google-drive', 'google-drive'] }),
    JSON.stringify({ ...good, apps: ['__proto__'] }),
    JSON.stringify({ ...good, apps: ['gооgle-drive'] }), // Cyrillic o's
    JSON.stringify({ ...good, driveFolderId: '../../etc' }),
    JSON.stringify({ ...good, driveFolderId: 'short' }),
  ];
  for (const content of bad) {
    fs.writeFileSync(filePath, content);
    const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
    assert.deepEqual(loaded.apps, [], content);
    assert.equal(loaded.driveFolderId, null, content);
    assert.notEqual(loaded.state, 'ok', content);
    assert.ok(loaded.notice, content);
  }
  // A planted __proto__ with apps, on an otherwise valid file, is damaged, not read through.
  fs.writeFileSync(filePath, `{"version":1,"projectDir":${JSON.stringify(good.projectDir)},"__proto__":{"apps":["google-drive"]}}`);
  const planted = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.equal(planted.state, 'damaged');
  assert.deepEqual(planted.apps, []);
  fs.writeFileSync(filePath, 'x'.repeat(70 * 1024));
  assert.equal((await profiles.loadProfile({ storeDir: store, projectPath: project })).state, 'damaged');
  fs.rmSync(filePath);
  fs.mkdirSync(filePath);
  assert.equal((await profiles.loadProfile({ storeDir: store, projectPath: project })).state, 'damaged');
});

test('save refuses bad app ids and folder ids, and stores the folder id', async (t) => {
  const { project, store } = setup(t);
  const badApps = [
    'google-drive',
    ['Google-Drive'],
    ['__proto__'],
    ['constructor'.toUpperCase()],
    ['gооgle-drive'],
    ['../x'],
    ['a', 'a'],
    [1],
  ];
  for (const apps of badApps) {
    await assert.rejects(profiles.saveProfile({ storeDir: store, projectPath: project, apps }), /app ids/, String(apps));
  }
  for (const driveFolderId of ['', 'short', '../../../../etc/x', 'folder id with spaces', '1AbCdEfGhIjKlMnOр', 5]) {
    await assert.rejects(
      profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'], driveFolderId }),
      /folder id/,
      String(driveFolderId),
    );
  }
  assert.equal(fs.existsSync(store), false, 'nothing was written');
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'], driveFolderId: FOLDER });
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.equal(loaded.driveFolderId, FOLDER);
  assert.deepEqual(
    fs.readdirSync(store).filter((name) => name.endsWith('.tmp')),
    [],
    'no temporary file is left behind',
  );
});

test('the project path must be absolute', async (t) => {
  const { store } = setup(t);
  assert.throws(() => profiles.getProjectDir('relative/project'), /absolute path/);
  await assert.rejects(profiles.loadProfile({ storeDir: store, projectPath: 'relative' }), /absolute path/);
});

test('a profile file that is a symlink is not followed', async (t) => {
  const { root, project, store } = setup(t);
  await profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] });
  const filePath = profiles.profileFilePath(store, profiles.getProjectDir(project));
  const elsewhere = path.join(root, 'planted.json');
  fs.renameSync(filePath, elsewhere);
  try {
    fs.symlinkSync(elsewhere, filePath, 'file');
  } catch (error) {
    t.skip(`symlinks unavailable here (${error.code})`);
    return;
  }
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: project });
  assert.equal(loaded.state, 'damaged');
  assert.deepEqual(loaded.apps, []);
});

test('git missing while loading gives no apps and says why; saving throws', async (t) => {
  const { root, store } = setup(t);
  const repo = path.join(root, 'repo');
  gitRepo(repo);
  // What app/helper-programs.js throws when git is in none of its fixed install folders.
  const missing = () => {
    throw Object.assign(new Error('git-not-found'), { code: 'git-not-found' });
  };
  const loaded = await profiles.loadProfile({ storeDir: store, projectPath: repo, executor: missing });
  assert.equal(loaded.state, 'unreadable');
  assert.deepEqual(loaded.apps, []);
  assert.match(loaded.notice, /git-not-found/);
  await assert.rejects(profiles.saveProfile({ storeDir: store, projectPath: repo, apps: [], executor: missing }), profiles.GitError);
});

test('git starts through the shared process boundary, by its resolved path, with -C', () => {
  const source = fs.readFileSync(path.join(__dirname, 'connector-profiles.js'), 'utf8');
  assert.doesNotMatch(source, /child_process/);
  assert.match(source, /helperPrograms\.execFileSync\(helperPrograms\.path\(command\), \['-C', dir, \.\.\.args\]/);
  assert.doesNotMatch(source, /\bcwd\b\s*[:,]/);
  assert.match(source, /env: \{ \.\.\.process\.env, LC_ALL: 'C', LANGUAGE: 'C' \}/, 'git runs in the C locale');
});

test('a failed save leaves no temporary file behind', async (t) => {
  const { project, store } = setup(t);
  fs.mkdirSync(store);
  // A folder where the profile file goes makes the rename fail.
  const filePath = profiles.profileFilePath(store, profiles.getProjectDir(project));
  fs.mkdirSync(filePath);
  fs.writeFileSync(path.join(filePath, 'keep'), 'x');
  await assert.rejects(profiles.saveProfile({ storeDir: store, projectPath: project, apps: ['google-drive'] }));
  assert.deepEqual(fs.readdirSync(store).filter((name) => name.endsWith('.tmp')), []);
});

test('a store folder whose name starts with two dots inside the repository is still inside it', async (t) => {
  const { root } = setup(t);
  const repo = path.join(root, 'repo');
  gitRepo(repo);
  await assert.rejects(
    profiles.saveProfile({ storeDir: path.join(repo, '..mako'), projectPath: repo, apps: ['google-drive'] }),
    /inside the project/,
  );
});
