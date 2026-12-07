'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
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
after(() => process.stdout.write(`launcher-path-errors: ${passed} passed, ${failed} failed\n`));
const { createHelperPrograms } = require('./helper-programs');
const { createLauncherAuthorizer } = require('./launcher-authz');
const { createRoleDefinitionResolver, REASON } = require('./role-definition-resolver');

test('the helper boundary refuses unknown helpers, invalid POSIX paths and invalid argv', () => {
  const childProcess = { spawn: () => assert.fail('Refused inputs must not start a child') };
  const helpers = createHelperPrograms({ platform: 'linux', childProcess });
  assert.deepEqual(helpers.resolve('toString'), { ok: false, reason: 'helper-unknown' });
  for (const file of ['/fixtures/./tool', '/fixtures/tools/../tool', '/fixtures/tools/', '/fixture\0/tool']) {
    assert.throws(() => helpers.spawn(file, []), { code: 'helper-path-invalid' });
  }
  for (const args of [[12], ['embedded\0null'], Array(1)]) {
    assert.throws(() => helpers.spawn('/fixtures/tool', args), { code: 'helper-args-invalid' });
  }
});

test('the helper boundary rejects ambiguous Windows names before any process call', () => {
  const childProcess = { spawnSync: () => assert.fail('Refused inputs must not start a child') };
  const helpers = createHelperPrograms({ platform: 'win32', env: {}, childProcess });
  for (const file of ['X:\\Fixture.\\tool.exe', 'X:\\Fixture \\tool.exe', 'X:\\Fixture\\tool?.exe']) {
    assert.throws(() => helpers.spawnSync(file, []), { code: 'helper-path-invalid' });
  }
});

test('the optional Deno lookup uses the configured WinGet link after the direct install is absent', () => {
  const checked = [];
  const link = 'X:\\Fixture Local\\Microsoft\\WinGet\\Links\\deno.exe';
  const helpers = createHelperPrograms({
    platform: 'win32',
    env: { userprofile: 'X:\\Fixture Home', localappdata: 'X:\\Fixture Local' },
    isExecutable(file) { checked.push(file); return file === link; },
  });
  assert.deepEqual(helpers.resolve('deno'), { ok: true, exe: link });
  assert.deepEqual(checked, ['X:\\Fixture Home\\.deno\\bin\\deno.exe', link]);
});

test('launcher authorization refuses an invalid canonical path before inspecting the directory', () => {
  const input = path.resolve('fixture');
  const authz = createLauncherAuthorizer({
    realpath: () => 'relative-canonical-path',
    isDirectory: () => assert.fail('An invalid canonical path must not be inspected'),
    listAuthorizedDirs: () => assert.fail('An invalid canonical path must not be enumerated'),
  });
  assert.deepEqual(authz.authorize(input), { ok: false, reason: 'not-absolute' });
});

test('launcher authorization skips malformed and unresolvable entries in the authorized list', () => {
  const input = path.resolve('fixture');
  const missing = path.resolve('missing-fixture');
  const checked = [];
  const authz = createLauncherAuthorizer({
    realpath(file) {
      checked.push(file);
      return file === missing ? '' : file;
    },
    isDirectory: () => true,
    listAuthorizedDirs: () => [null, 17, '', missing, input],
  });
  assert.deepEqual(authz.authorize(input), { ok: true, dir: input });
  assert.deepEqual(checked, [input, missing, input]);
});

const roleDoc = ['---', 'name: fixture', 'description: Fixture role', 'tools: Read', '---', 'Fixture body.'].join('\n');

function roleFixture(t, overrides) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-role-io-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const agents = path.join(homeDir, '.claude', 'agents');
  const file = path.join(agents, 'fixture.md');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(file, roleDoc);
  const fsx = { ...fs, ...overrides };
  const resolver = createRoleDefinitionResolver({
    fsx, homeDir, managedPaths: [], managedRegistryKeys: [],
    probeRegistryKey: () => assert.fail('The fixture supplies no registry keys'),
  });
  return { file, resolve: () => resolver.resolve({ role: 'fixture' }) };
}

test('a role read failure refuses and closes the inspected file', (t) => {
  const closed = [];
  let opened;
  const { resolve } = roleFixture(t, {
    readSync(fd) {
      opened = fd;
      throw Object.assign(new Error('fixture read failed'), { code: 'EIO' });
    },
    closeSync(fd) { closed.push(fd); fs.closeSync(fd); },
  });
  assert.deepEqual(resolve(), { ok: false, reason: REASON.CANDIDATE_UNREADABLE });
  assert.equal(typeof opened, 'number');
  assert.deepEqual(closed, [opened]);
});

test('a deployed role that grows during reading is refused at the byte cap', (t) => {
  let read = false;
  const { resolve } = roleFixture(t, {
    readSync(_fd, buffer, start, length) {
      assert.equal(read, false);
      assert.equal(start, 0);
      read = true;
      buffer.fill(0x61);
      return length;
    },
  });
  assert.deepEqual(resolve(), { ok: false, reason: REASON.ROLE_TOO_LARGE });
  assert.equal(read, true);
});

test('a role removed between directory enumeration and open is reported as undeployed', (t) => {
  const { resolve } = roleFixture(t, {
    openSync(file) {
      fs.unlinkSync(file);
      return fs.openSync(file, 'r');
    },
  });
  assert.deepEqual(resolve(), { ok: false, reason: REASON.ROLE_NOT_DEPLOYED });
});
