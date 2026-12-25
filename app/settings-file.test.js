'use strict';
// Run: node app/settings-file.test.js
// settings.json is read and written whole (app/settings-file.js). A save that stops partway (a
// crash, a full disk, a failed rename) leaves the old file as it was, so start-up never meets a torn
// file a save of Mako's left; a torn file from anywhere else (empty, zero-filled, cut short) is still
// refused at start, with its folder named. main.js is read as text to check that both of its saves
// use the safe writer and that no in-place write of settings.json is left.

const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('./settings-file');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-settings-'));
const dir = path.join(root, 'Mako');
fs.mkdirSync(dir);
const file = path.join(dir, 'settings.json');
const validShape = (s) => !!s && typeof s === 'object' && !Array.isArray(s) && typeof s.projectsRoot === 'string' && !!s.projectsRoot;
const err = (m) => new Error(m);
const logs = [];
const deps = { fs, validShape, err, log: (l) => logs.push(l) };
const GOOD = { projectsRoot: 'C:\\Projects', selectedRepo: 'alpha' };
const others = () => fs.readdirSync(dir).filter((n) => n !== 'settings.json');

process.stdout.write('\nreading\n');
assert(S.readSettingsFile(file, deps) === null, 'no file is first run');
for (const [name, bytes] of [['empty', Buffer.alloc(0)], ['zero-filled', Buffer.alloc(512)], ['cut short', Buffer.from(JSON.stringify(GOOD, null, 2).slice(0, 20))]]) {
  fs.writeFileSync(file, bytes);
  assert(throwsWith(() => S.readSettingsFile(file, deps), new RegExp(`^Invalid settings\\.json in ${dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\. Recover the file`)),
    `a torn file (${name}) is refused at start, naming its folder`);
}
fs.writeFileSync(file, JSON.stringify({ selectedRepo: 'x' }));
assert(throwsWith(() => S.readSettingsFile(file, deps), /^Invalid settings\.json in /), 'a file of the wrong shape is refused');
fs.rmSync(file);

process.stdout.write('\nwriting\n');
S.writeSettingsFile(file, GOOD, false, deps);
assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(GOOD), 'a first save writes the whole file');
assert(others().length === 0, 'and leaves no temporary file');
const NEXT = { ...GOOD, selectedRepo: 'beta' };
S.writeSettingsFile(file, NEXT, true, deps);
assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(NEXT), 'a later save replaces it whole');
assert(others().length === 0, 'and leaves no temporary file');
assert(throwsWith(() => S.writeSettingsFile(file, GOOD, false, deps), /^Cannot save settings\.json in .*another save made the file/),
  'a first save refuses when settings.json appeared since the read');
assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(NEXT), 'and leaves that file as it was');
assert(others().length === 0, 'and removes its temporary file');

process.stdout.write('\na save that stops partway leaves the old file whole\n');
const before = fs.readFileSync(file);
// A stand-in fs that fails at one step, as a crash, a full disk or a locked file would.
const failing = (step) => Object.assign(Object.create(fs), {
  [step]: (...args) => {
    if (step === 'writeFileSync') fs.writeSync(args[0], '{"projectsRoot": "C:\\\\Pro');
    // A close that reports a failure after closing (as a failed flush on close does), so Windows
    // can still remove the temporary file.
    if (step === 'closeSync') fs.closeSync(args[0]);
    const e = new Error(`${step} failed`); e.code = step === 'writeFileSync' ? 'ENOSPC' : 'EPERM'; throw e;
  },
});
for (const step of ['writeFileSync', 'closeSync', 'renameSync', 'openSync']) {
  const d = { ...deps, fs: failing(step) };
  assert(throwsWith(() => S.writeSettingsFile(file, { ...GOOD, selectedRepo: 'gamma' }, true, d), new RegExp(`^Cannot save settings\\.json in .*Check access`)),
    `a ${step} that fails refuses the save, naming the folder`);
  assert(fs.readFileSync(file).equals(before), `after a failed ${step}, settings.json is byte for byte as before`);
  assert(S.readSettingsFile(file, deps) !== null, `and start-up still reads it after a failed ${step}`);
}
assert(others().length === 0, 'no failed save leaves a temporary file');
{
  const keepTemp = Object.assign(Object.create(fs), {
    renameSync: () => { const e = new Error('x'); e.code = 'EBUSY'; throw e; },
    rmSync: () => { const e = new Error('y'); e.code = 'EBUSY'; throw e; },
  });
  logs.length = 0;
  assert(throwsWith(() => S.writeSettingsFile(file, GOOD, true, { ...deps, fs: keepTemp }), /^Cannot save/), 'a rename that fails refuses');
  assert(logs.length === 1 && /could not remove the temporary file settings\.json\.[0-9a-f-]+\.tmp in /.test(logs[0]) && /EBUSY/.test(logs[0]), 'a temporary file that can\'t be removed is named, not dropped');
  for (const n of others()) fs.rmSync(path.join(dir, n));
}

process.stdout.write('\nmain.js uses the safe writer for both saves\n');
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
assert(/const settingsFile = require\('\.\/settings-file'\);/.test(main), 'main.js loads settings-file.js');
assert((main.match(/writeSettings\(file, settings, !!current\);/g) || []).length === 2, 'save-settings and the vault folder save both call writeSettings');
assert(/function writeSettings\(file, settings, existed\) \{\n  settingsFile\.writeSettingsFile\(/.test(main), 'writeSettings is the safe writer');
assert(/function readSettings\(file\) \{\n  return settingsFile\.readSettingsFile\(/.test(main), 'readSettings reads through it too');
assert(!/writeFileSync\(file, JSON\.stringify\(settings/.test(main), 'no in-place write of settings.json is left in main.js');
assert(!/'(Cannot save|Cannot read|Invalid) settings\.json\./.test(main), 'no settings message without its folder is left in main.js');

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nsettings-file: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
