'use strict';
// Run: node app/damaged-files.test.js
// Which saved files count as damaged, and how one is set aside (damaged-files.js).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDamagedFiles, FILES } = require('./damaged-files.js');

let passed = 0, failed = 0;
function test(name, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-damaged-'));
  try { run(dir); passed++; process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stderr.write(`  ✗ FAIL: ${name}: ${e.message}\n`); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const NOW = () => new Date(2026, 11, 30, 9, 5, 7);
function make(dir, damaged, fsImpl, other = 'fine') {
  const look = {};
  for (const id of Object.keys(FILES)) look[id] = () => (damaged.includes(id) ? 'damaged' : other);
  return createDamagedFiles({ userDataDir: dir, fs: fsImpl || fs, look, now: NOW });
}

test('only the damaged files are listed, by name and folder', (dir) => {
  assert.deepEqual(make(dir, ['sessions']).list(), [{ id: 'sessions', name: 'session-memory.json' }]);
  assert.deepEqual(make(dir, []).list(), []);
});
test('a damaged file is renamed, not deleted, and a taken name is never written over', (dir) => {
  const file = path.join(dir, 'settings.json');
  const files = make(dir, ['settings']);
  fs.writeFileSync(file, 'first');
  assert.deepEqual(files.setAside('settings'), { ok: true, keptAs: 'settings.json.damaged-2026-12-30-090507', folder: dir });
  fs.writeFileSync(file, 'second');
  assert.deepEqual(files.setAside('settings'), { ok: true, keptAs: 'settings.json.damaged-2026-12-30-090507-2', folder: dir });
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json.damaged-2026-12-30-090507'), 'utf8'), 'first');
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json.damaged-2026-12-30-090507-2'), 'utf8'), 'second');
});
test('a file that reads well again by the time of the click is left alone', (dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
  assert.match(make(dir, []).setAside('settings').reason, /reads well again/);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});
test('a file that can\'t be read at the click is not called fine, and is left alone', (dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), 'x');
  const files = make(dir, [], fs, 'unread');
  assert.deepEqual(files.list(), []);
  assert.match(files.setAside('settings').reason, /can't be read right now/);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});
test('an unknown id, a path or a built-in property name is refused', (dir) => {
  for (const id of ['secure', '../settings.json', 'constructor', '', null, undefined, {}, ['settings']]) {
    assert.deepEqual(make(dir, Object.keys(FILES)).setAside(id), { ok: false, reason: 'unknown file' });
  }
});
test('a folder under the name is refused', (dir) => {
  fs.mkdirSync(path.join(dir, 'settings.json'));
  assert.deepEqual(make(dir, ['settings']).setAside('settings'), { ok: false, reason: 'it is not a plain file' });
});
test('a rename Windows refuses is said with its code, and the file stays', (dir) => {
  fs.writeFileSync(path.join(dir, 'settings.json'), 'x');
  const held = { ...fs, renameSync() { throw Object.assign(new Error('held'), { code: 'EBUSY' }); } };
  assert.deepEqual(make(dir, ['settings'], held).setAside('settings'), { ok: false, reason: 'it could not be renamed (EBUSY)' });
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});
test('main calls a file damaged only for refused content, never for a failed read', () => {
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const body = src.slice(src.indexOf('function damagedFiles() {'), src.indexOf("handleTrustedIpc('damaged-files'"));
  assert.match(body, /error\.message === settingsFile\.MESSAGES\.invalid\(file\) \? 'damaged' : 'unread'/);
  assert.match(body, /verdict\(sessionMemoryResult\(\(\) => sessionMemory\(\)\.list\(\)\), sessionMemoryMod, \['INVALID', 'TOO_LARGE'\]\)/);
  assert.match(body, /verdict\(agentRecords\(\)\.list\(\), agentRecordsMod, \['INVALID', 'INVALID_UTF8', 'TOO_LARGE'\]\)/);
  // A misspelt name would make a file never count as damaged.
  for (const n of ['INVALID', 'TOO_LARGE']) assert.equal(typeof require('./session-memory.js').REASON[n], 'string');
  for (const n of ['INVALID', 'INVALID_UTF8', 'TOO_LARGE']) assert.equal(typeof require('./agent-records.js').REASON[n], 'string');
});

process.stdout.write(`\ndamaged-files: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
