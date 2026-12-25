'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
// A skipped case never runs its body, so it counts as neither passed nor failed.
let passed = 0;
let failed = 0;
function test(name, options, run) {
  if (typeof options === 'function') { run = options; options = {}; }
  runTest(name, options, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`main-december-ipc: ${passed} passed, ${failed} failed\n`));
const vm = require('node:vm');

const main = readFileSync(require.resolve('./main'), 'utf8');

// Run the actual registrations with injected dependencies. Electron, native PTYs, and Git
// stay out of the fixture so errors can be injected at the exact IPC boundary.
function register(from, until, deps) {
  const first = main.indexOf(from);
  const last = until ? main.indexOf(until, first + from.length) : main.length;
  assert.ok(first >= 0 && last > first, 'main IPC section must exist');
  const channels = new Map();
  const add = (channel, callback) => channels.set(channel, callback);
  vm.runInNewContext(main.slice(first, last), {
    ipcMain: { handle: add, on: add }, Buffer, path, ...deps,
  }, { filename: 'main.js' });
  return channels;
}

// What `git config --list --name-only --show-scope -z` shows when git read the command-scope config.
const BASE_LISTING = 'command\0core.fsmonitor\0command\0core.hookspath\0command\0protocol.allow\0command\0diff.submodule\0';

function reviewDiff({ failAt, code, stdout = {}, writeError, env = {} } = {}) {
  const commands = [];
  const runs = [];
  const writes = [];
  const dir = path.resolve('fixture-review');
  const channels = register("ipcMain.handle('review-diff',", '// ---- IPC: one-click launchers', {
    launcherGate: { assess: () => ({ ok: true }) },
    launcherAuthorizer: { authorize: () => ({ ok: true, dir }) },
    isLaunchRequest: () => true,
    validBranchName: () => true,
    helperError: (error) => error.code,
    helperDetail: (error) => (error && error.stderrExcerpt ? ': ' + error.stderrExcerpt : ''),
    boundedDetail: (text) => String(text || '').split('\n')[0].slice(0, 200),
    refuseLaunch: (_label, error, detail) => ({ ok: false, error, detail }),
    gitHardening: require('./git-hardening'),
    spotlight: require('./spotlight'),
    process: { env },
    runHelper: async (name, args, options) => {
      assert.equal(name, 'git');
      const operation = args[0] === '-C' ? args[2] : args[0];
      commands.push(operation);
      runs.push({ operation, args, env: options.env });
      if (operation === failAt) throw Object.assign(new Error('fixture Git error'), { code });
      // An array gives one answer per run, in order (the config is listed before and after, #809).
      const answer = Array.isArray(stdout[operation]) ? stdout[operation].shift() : stdout[operation];
      if (answer instanceof Error) throw answer;
      return answer ?? (operation === 'config' ? BASE_LISTING : '');
    },
    fs: { writeFileSync(file, text, encoding) {
      writes.push({ file, text, encoding });
      if (writeError) throw writeError;
    } },
  });
  return { run: () => channels.get('review-diff')({}, { worktree: dir }), commands, runs, writes };
}

for (const [operation, expected, commands] of [
  ['check-ref-format', 'git-ref-check-failed', ['check-ref-format']],
  ['config', 'git-config-check-failed', ['check-ref-format', 'config']],
  ['ls-files', 'git-untracked-check-failed', ['check-ref-format', 'config', 'ls-files']],
  ['diff', 'git-diff-failed', ['check-ref-format', 'config', 'ls-files', 'diff']],
]) {
  test('review-diff refuses a Git failure in ' + operation, async () => {
    const rig = reviewDiff({ failAt: operation, code: 'EIO' });
    const result = await rig.run();
    assert.equal(result.ok, false);
    assert.equal(result.error, expected);
    assert.equal(result.detail, 'EIO');
    assert.deepEqual(rig.commands, commands);
    assert.deepEqual(rig.writes, []);
  });
}

test('review-diff ignores its own artifact and writes nothing for an empty diff', async () => {
  const rig = reviewDiff({ stdout: { 'ls-files': '.agent-review.diff\0', diff: '\n' } });
  const result = await rig.run();
  assert.equal(result.ok, true);
  assert.equal(result.empty, true);
  assert.equal(result.fileName, '.agent-review.diff');
  assert.deepEqual(rig.commands, ['check-ref-format', 'config', 'ls-files', 'diff', 'config']);
  assert.deepEqual(rig.writes, []);
});

test('review-diff refuses when git did not read its command-scope config (git older than 2.31)', async () => {
  // The base names set in the repository's own config, as an older git would list them.
  const rig = reviewDiff({ stdout: { config: BASE_LISTING.replace(/command/g, 'local') + 'local\0filter.lfs.clean\0' } });
  const result = await rig.run();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'git-config-check-failed');
  assert.match(result.detail, /2[.]31/);
  assert.deepEqual(rig.commands, ['check-ref-format', 'config'], 'no listing or diff runs without the overrides');
  assert.deepEqual(rig.writes, []);
});

test('review-diff runs every git with a minimal environment and the worktree drivers emptied (#366)', async () => {
  const rig = reviewDiff({
    env: { Path: 'C:\\fixture\\bin', GH_TOKEN: 'fixture-secret', ANTHROPIC_API_KEY: 'fixture-key',
      GIT_DIR: 'C:\\elsewhere', GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='run-me'" },
    stdout: { config: BASE_LISTING + 'local\0filter.lfs.clean\0local\0diff.word.textconv\0global\0user.name\0', diff: 'diff --git a/f b/f\n' },
  });
  const result = await rig.run();
  assert.equal(result.ok, true);
  assert.deepEqual(rig.runs.map((r) => r.operation), ['check-ref-format', 'config', 'ls-files', 'diff', 'config']);
  for (const { operation, env } of rig.runs) {
    assert.ok(env, operation + ' gets an explicit environment');
    assert.equal(env.Path, 'C:\\fixture\\bin', operation + ' keeps the path git needs');
    for (const name of ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'GIT_DIR', 'GIT_CONFIG_PARAMETERS']) {
      assert.equal(env[name], undefined, operation + ' drops ' + name);
    }
    const config = new Map(Array.from({ length: Number(env.GIT_CONFIG_COUNT) },
      (_, i) => [env['GIT_CONFIG_KEY_' + i], env['GIT_CONFIG_VALUE_' + i]]));
    assert.equal(config.get('core.fsmonitor'), 'false', operation + ' turns off fsmonitor');
    assert.equal(config.get('protocol.allow'), 'never', operation + ' allows no transport');
    const emptied = operation === 'ls-files' || operation === 'diff';
    assert.equal(config.get('filter.lfs.clean'), emptied ? '' : undefined, operation + ': the listed filter');
    assert.equal(config.get('diff.word.textconv'), emptied ? '' : undefined, operation + ': the listed textconv');
    assert.equal(config.has('user.name'), false, operation + ' leaves other config alone');
  }
  const diffArgs = rig.runs.find((r) => r.operation === 'diff').args;
  for (const flag of ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short']) {
    assert.ok(diffArgs.indexOf(flag) > 2 && diffArgs.indexOf(flag) < diffArgs.indexOf('--end-of-options'),
      'diff passes ' + flag + ' before the end of options');
  }
});

test('review-diff refuses a diff when a program setting appeared in the config while it ran (#809)', async () => {
  const before = BASE_LISTING + 'local\0filter.lfs.clean\0';
  for (const added of ['local\0filter.planted.clean\0', 'worktree\0diff.planted.textconv\0', 'local\0diff.external\0']) {
    const rig = reviewDiff({ stdout: { config: [before, before + added], diff: 'diff --git a/f b/f\n' } });
    const result = await rig.run();
    assert.equal(result.ok, false, added);
    assert.equal(result.error, 'git-config-changed', added);
    assert.deepEqual(rig.commands, ['check-ref-format', 'config', 'ls-files', 'diff', 'config']);
    assert.deepEqual(rig.writes, [], 'no review file is written from that diff');
  }
  // A key that names no program, or one the first listing already had, changes nothing.
  const same = reviewDiff({ stdout: { config: [before, before + 'local\0user.name\0'], diff: 'diff --git a/f b/f\n' } });
  assert.equal((await same.run()).ok, true, 'a new user.name is not a program setting');
  // The second listing failing, or showing git ignored the command-scope config, refuses too.
  const ignored = reviewDiff({ stdout: { config: [before, before.replace(/command/g, 'local')], diff: 'diff --git a/f b/f\n' } });
  const r = await ignored.run();
  assert.equal(r.ok, false);
  assert.equal(r.error, 'git-config-check-failed', 'git ignoring the command-scope config is a failed check, not a change');
  assert.deepEqual(ignored.writes, []);
  const broken = reviewDiff({ stdout: { config: [before, 'command\0core.fsmonitor'], diff: 'diff --git a/f b/f\n' } });
  const b = await broken.run();
  assert.equal(b.ok, false);
  assert.equal(b.error, 'git-config-check-failed', 'a second listing that is not scope and name pairs');
  assert.deepEqual(broken.writes, []);
  // git itself failing on the second listing: refused with git's code and words, nothing written.
  const gitFail = Object.assign(new Error('Command failed'), { code: 128, stderrExcerpt: 'fatal: bad config line 3' });
  const failed = reviewDiff({ stdout: { config: [before, gitFail], diff: 'diff --git a/f b/f\n' } });
  const f = await failed.run();
  assert.equal(f.ok, false);
  assert.equal(f.error, 'git-config-check-failed');
  assert.match(f.detail, /fatal: bad config line 3/);
  assert.deepEqual(failed.writes, []);
});

test('review-diff reports a write error instead of claiming the file was saved', async () => {
  const rig = reviewDiff({
    stdout: { diff: 'diff --git a/file b/file\n' },
    writeError: new Error('fixture write denied'),
  });
  const result = await rig.run();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'fixture write denied');
  assert.equal(rig.writes.length, 1);
  assert.equal(rig.writes[0].encoding, 'utf8');
});

test('review-diff reports the actual UTF-8 size of a saved report', async () => {
  const patch = 'diff --git a/file b/file\n+café\n';
  const rig = reviewDiff({ stdout: { diff: patch } });
  const result = await rig.run();
  assert.equal(result.ok, true);
  assert.equal(result.files, 1);
  // S94: the file holds the diff Spotlighting-marked (delimited only, it is code) under its tag.
  const text = rig.writes[0].text;
  assert.ok(text.endsWith(`[BEGIN-UNTRUSTED-${result.tag} source=code]\n${patch}\n[END-UNTRUSTED-${result.tag}]\n`), text);
  assert.match(result.tag, /^[0-9a-f]{16}$/);
  assert.deepEqual(result.notices, []);
  // The size as written in UTF-8 bytes (é is 2 bytes, 1 code unit): the literal pins the contract.
  assert.equal(patch.length, 31);
  assert.equal(result.bytes, Buffer.byteLength(text, 'utf8'));
  assert.ok(result.bytes > text.length, 'multi-byte characters count as their UTF-8 bytes, not as code units');
});

function terminals({ trusted = true, write, resize, kill } = {}) {
  const logs = [];
  const treeKills = [];
  const retired = [];
  const touches = [];
  const id = 'pty1';
  const pane = { pid: 1234, resize, kill };
  const channels = register("ipcMain.on('pty-write',", null, {
    ipcSenderRefusal: () => !trusted,
    refusePty: (channel, reason) => logs.push([channel, reason]),
    validPtySize: (cols, rows) => cols === 80 && rows === 24,
    MAX_PTY_WRITE_BYTES: 64 * 1024,
    admissionPtyBoundary: { writeDirect: write },
    // Records rather than throws: a throw here would be caught by pty-write's own try.
    touchPaneSession: (paneId) => touches.push(paneId),
    ptys: new Map([[id, pane]]),
    pendingPaneIds: new Set(),
    pendingPaneKills: new Set(),
    startedPaneIds: new Set([id]),
    processTree: { killTree: (pid, done) => treeKills.push({ pid, done }) },
    videoScoutRunIds: { remove() {} },
    paneStatus: { releasePane() {} },
    releaseAppsPane() {}, // S96: an apps pane's files go on close (not under test here)
    admissionEnabled: false,
    admissionIpc: null,
    stopPaneSession: (...args) => retired.push(args),
    sessionMemoryMod: { STOP_REASON: { CLOSED: 'closed' } },
  });
  return {
    logs, treeKills, retired, touches,
    write: (data) => channels.get('pty-write')({}, { id, data }),
    resize: () => channels.get('pty-resize')({}, { id, cols: 80, rows: 24 }),
    kill: () => channels.get('pty-kill')({}, id),
  };
}

test('terminal IPC logs direct write and resize failures', () => {
  const rig = terminals({
    write() { throw new Error('fixture write failed'); },
    resize() { throw new Error('fixture resize failed'); },
  });
  rig.write('fixture');
  rig.resize();
  assert.deepEqual(rig.logs, [
    ['pty-write', 'terminal-write-failed'], ['pty-resize', 'terminal-resize-failed'],
  ]);
  assert.deepEqual(rig.touches, [], 'a failed write never touches session history');
});

test('terminal IPC reports a missing live pane on a write', () => {
  const rig = terminals({ write: () => ({ ok: false, reason: 'pty-missing' }) });
  rig.write('fixture');
  assert.deepEqual(rig.logs, [['pty-write', 'unknown-live-pane']]);
  assert.deepEqual(rig.touches, [], 'a refused write never touches session history');
});

test('untrusted terminal IPC reaches no process operation', () => {
  // Each tripwire only records its call. The handlers catch what write and resize throw, so a
  // throwing tripwire would turn a missing sender gate into a logged failure and still pass.
  const calls = [];
  const rig = terminals({
    trusted: false,
    write: () => { calls.push('write'); return { ok: true }; },
    resize: () => { calls.push('resize'); },
    kill: () => { calls.push('kill'); },
  });
  rig.write('fixture');
  rig.resize();
  rig.kill();
  assert.deepEqual(calls, []);
  assert.deepEqual(rig.touches, []);
  assert.deepEqual(rig.logs, []);
  assert.deepEqual(rig.treeKills, []);
  assert.deepEqual(rig.retired, []);
});

test('pane close retires the pane immediately and reports one direct kill failure', () => {
  let directKills = 0;
  const rig = terminals({ kill() { directKills++; throw new Error('fixture kill failed'); } });
  rig.kill();
  assert.deepEqual(rig.retired, [['pty1', 'closed']]);
  assert.equal(rig.treeKills.length, 1);
  assert.equal(rig.treeKills[0].pid, 1234);
  assert.equal(directKills, 0);
  rig.treeKills[0].done();
  rig.treeKills[0].done();
  assert.equal(directKills, 1);
  assert.deepEqual(rig.logs, [['pty-kill', 'terminal-kill-failed']]);
});

test('reservations refuse during navigation and when the pending limit is reached', () => {
  const pendingPaneIds = new Set();
  const channel = (navigating) => register("ipcMain.handle('pty-reserve',", "ipcMain.handle('pty-start',", {
    ipcSenderRefusal: () => false,
    refusePty: (_channel, error) => ({ ok: false, error }),
    ptyRendererUnavailable: navigating,
    pendingPaneIds,
    nextPaneId: 0,
    MAX_PENDING_PANES: 1,
  }).get('pty-reserve');
  assert.equal(channel(true)({}).error, 'renderer-navigating');
  assert.equal(pendingPaneIds.size, 0);
  const reserve = channel(false);
  assert.equal(reserve({}).id, 'pty1');
  assert.equal(reserve({}).error, 'pane-id-limit');
  assert.deepEqual([...pendingPaneIds], ['pty1']);
});

test('PTY spawn failure releases status enrollment, closes the failed launch, and consumes the reservation', () => {
  const id = 'pty1';
  const launch = { kind: 'shell', fenced: false, videoScout: false };
  const cwd = path.resolve('fixture-terminal');
  const ptys = new Map();
  const pendingPaneIds = new Set([id]);
  const startedPaneIds = new Set();
  const logs = [];
  const operations = [];
  const budget = {};
  const admissionLaunch = { ok: true, controlled: false };
  const env = {};
  const start = register("ipcMain.handle('pty-start',", '// TURN ADMISSION BUDGET — THE DIRECT-INPUT CHOKEPOINT.', {
    // #839: the pty-start dispatcher checks the sender with launcherGate before the start path.
    launcherGate: { assess: () => ({ ok: true }) },
    ptyStartAuthority: { assess: () => ({ ok: true, launch }) },
    isSafeOpeningPrompt: () => true,
    pendingPaneIds, startedPaneIds, ptys,
    refusePty: (_channel, error) => ({ ok: false, error }),
    LAUNCH_KIND: { SHELL: 'shell', CLI: 'cli', ROLE: 'role' },
    resolvePtyWorkingDirectory: () => ({ ok: true, dir: cwd }),
    sessionResume: { checkResume: () => ({ ok: true, sessionId: null }) },
    folderBeingRemoved: () => false,   // worker B item 9 (1): no Remove running here
    paneSessions: new Map(),
    sameResumeFolder: () => false,
    admissionPlan: {}, admissionBudget: budget, VALID_ROLES: new Set(),
    prepareAdmissionPaneLaunch: () => admissionLaunch,
    controlledWebFetchLaunch: () => ({}),
    buildAgentCommand: () => '',
    appsOffDefinition: (_launch, definition) => definition || { ok: true },
    // S80 part 2, step 4b: no lane here, so the receipt part hands the definition back unchanged.
    laneReceiptPart: (_lane, _launch, _id, definition) => ({ ok: true, definition, env: undefined }),
    paneStatus: {
      enrollPane(id) { operations.push(['enroll', id]); return { ok: true, env: {} }; },
      releasePane(id) { operations.push(['release', id]); },
    },
    isAgentPane: () => false,
    process: { env: {} }, geminiKey: null, agentGitToken: null,
    buildPtyEnv: () => env,
    tlog: (line) => logs.push(line),
    pty: { spawn(program, args, opts) {
      operations.push(['spawn', program, [...args], opts.cwd, opts.env]);
      throw new Error('fixture spawn failed');
    } },
    closeAfterFailedSpawn(...args) { operations.push(['close', ...args]); },
  }).get('pty-start');

  assert.equal(start({}, {}, id).error, 'spawn-failed');
  assert.equal(start({}, {}, id).error, 'unknown-reservation');
  assert.deepEqual(operations, [
    ['enroll', id],
    ['spawn', 'powershell.exe', ['-NoLogo', '-NoProfile'], cwd, env],
    ['release', id],
    ['close', budget, id, admissionLaunch],
  ]);
  assert.ok(logs.includes('pty-start: pty.spawn FAILED'));
  assert.equal(ptys.size, 0);
  assert.equal(startedPaneIds.size, 0);
});

test('worker B item 9 (1): a pane in a folder Remove is working on is refused visibly, before any claim or spawn', () => {
  const id = 'pty1';
  const launch = { kind: 'shell', fenced: false, videoScout: false };
  const cwd = path.resolve('fixture-terminal');
  const ptys = new Map();
  const pendingPaneIds = new Set([id]);
  const startedPaneIds = new Set();
  const operations = [];
  const refusals = [];
  const asked = [];
  const reason = 'Not started: Mako is removing the agent in this folder.';
  const start = register("ipcMain.handle('pty-start',", '// TURN ADMISSION BUDGET — THE DIRECT-INPUT CHOKEPOINT.', {
    launcherGate: { assess: () => ({ ok: true }) },
    ptyStartAuthority: { assess: () => ({ ok: true, launch }) },
    isSafeOpeningPrompt: () => true,
    refuseLaunch: (launcher, why, more) => { refusals.push([launcher, why, more]); return { ok: false, error: why }; },
    pendingPaneIds, startedPaneIds, ptys,
    refusePty: (_channel, error) => ({ ok: false, error }),
    LAUNCH_KIND: { SHELL: 'shell', CLI: 'cli', ROLE: 'role' },
    resolvePtyWorkingDirectory: () => ({ ok: true, dir: cwd }),
    sessionResume: { checkResume: () => ({ ok: true, sessionId: null }) },
    folderBeingRemoved: (p) => { asked.push(p); return true; },
    PANE_FOLDER_BEING_REMOVED: reason,
    paneSessions: new Map(),
    sameResumeFolder: () => false,
    admissionPlan: {}, admissionBudget: {}, VALID_ROLES: new Set(),
    prepareAdmissionPaneLaunch: () => { operations.push(['claim']); return { ok: true, controlled: false }; },
    controlledWebFetchLaunch: () => ({}),
    buildAgentCommand: () => { operations.push(['build']); return ''; },
    appsOffDefinition: (_launch, definition) => definition || { ok: true },
    laneReceiptPart: (_lane, _launch, _id, definition) => ({ ok: true, definition, env: undefined }),
    paneStatus: {
      enrollPane(paneId) { operations.push(['enroll', paneId]); return { ok: true, env: {} }; },
      releasePane(paneId) { operations.push(['release', paneId]); },
    },
    isAgentPane: () => false,
    process: { env: {} }, geminiKey: null, agentGitToken: null,
    buildPtyEnv: () => ({}),
    tlog: () => {},
    pty: { spawn() { operations.push(['spawn']); throw new Error('must not spawn'); } },
    closeAfterFailedSpawn(...args) { operations.push(['close', ...args]); },
  }).get('pty-start');

  assert.deepEqual(start({}, { cwd }, id), { ok: false, error: reason });
  assert.deepEqual(asked, [cwd], 'the resolved folder is the one asked about');
  assert.deepEqual(refusals, [['Pane launch', reason, undefined]], 'the refusal is written to Logs');
  assert.deepEqual(operations, [], 'nothing is claimed, built, enrolled or spawned');
  assert.equal(ptys.size, 0);
  assert.equal(startedPaneIds.size, 0);
});

test('#341: a command-builder refusal hands back the admission claim and refuses visibly, with no spawn', () => {
  for (const [thrown, reason, detail] of [
    [new Error('invalid-opening-prompt'), 'invalid-opening-prompt', undefined],
    [new TypeError('boom'), 'command-build-failed', 'TypeError: boom'],
  ]) {
    const id = 'pty1';
    const launch = { kind: 'role', role: 'reviewer', fenced: false, videoScout: false };
    const cwd = path.resolve('fixture-terminal');
    const ptys = new Map();
    const pendingPaneIds = new Set([id]);
    const startedPaneIds = new Set();
    const operations = [];
    const refusals = [];
    const budget = {};
    const admissionLaunch = { ok: true, controlled: true };
    const start = register("ipcMain.handle('pty-start',", '// TURN ADMISSION BUDGET — THE DIRECT-INPUT CHOKEPOINT.', {
      launcherGate: { assess: () => ({ ok: true }) },
      ptyStartAuthority: {
        assess: () => ({ ok: true, launch }),
        authorizeRole: () => ({ ok: true }),
      },
      isSafeOpeningPrompt: () => true,
      INVALID_OPENING_PROMPT: 'invalid-opening-prompt',
      refuseLaunch: (launcher, why, more) => { refusals.push([launcher, why, more]); return { ok: false, error: why }; },
      boundedDetail: (text) => `bounded(${text})`,
      pendingPaneIds, startedPaneIds, ptys,
      refusePty: (_channel, error) => ({ ok: false, error }),
      LAUNCH_KIND: { SHELL: 'shell', CLI: 'cli', ROLE: 'role' },
      resolvePtyWorkingDirectory: () => ({ ok: true, dir: cwd }),
      sessionResume: { checkResume: () => ({ ok: true, sessionId: null }) },
      folderBeingRemoved: () => false,   // worker B item 9 (1): no Remove running here
      paneSessions: new Map(),
      sameResumeFolder: () => false,
      admissionPlan: {}, admissionBudget: budget, VALID_ROLES: new Set(['reviewer']),
      prepareAdmissionPaneLaunch: () => admissionLaunch,
      controlledWebFetchLaunch: () => ({}),
      crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
      buildAgentCommand: () => { throw thrown; },
      appsOffDefinition: (_launch, definition) => definition || { ok: true },
      // S80 part 2, step 4b: no lane here, so the receipt part hands the definition back unchanged.
      laneReceiptPart: (_lane, _launch, _id, definition) => ({ ok: true, definition, env: undefined }),
      paneStatus: {
        enrollPane(paneId) { operations.push(['enroll', paneId]); return { ok: true, env: {} }; },
        releasePane(paneId) { operations.push(['release', paneId]); },
      },
      isAgentPane: () => false,
      process: { env: {} }, geminiKey: null, agentGitToken: null,
      buildPtyEnv: () => ({}),
      tlog: () => {},
      pty: { spawn() { operations.push(['spawn']); throw new Error('must not spawn'); } },
      closeAfterFailedSpawn(...args) { operations.push(['close', ...args]); },
    }).get('pty-start');

    const result = start({}, { cwd, role: 'reviewer', initialPrompt: 'Review it' }, id);
    assert.deepEqual(result, { ok: false, error: reason }, `${thrown.message}: refused as ${reason}`);
    assert.deepEqual(operations, [['close', budget, id, admissionLaunch]], `${thrown.message}: the claim goes back; nothing is enrolled or spawned`);
    assert.deepEqual(refusals, [['Pane launch', reason, detail === undefined ? undefined : `bounded(${detail})`]],
      `${thrown.message}: the refusal is visible, and a builder bug keeps its name and message as a bounded detail`);
    assert.equal(ptys.size, 0);
    assert.equal(startedPaneIds.size, 0);
  }
});
