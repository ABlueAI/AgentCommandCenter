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
const DIR_RE = dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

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
const STEP = { writeFileSync: 'write', fsyncSync: 'flush', closeSync: 'close', renameSync: 'rename', openSync: 'open' };
for (const step of ['writeFileSync', 'fsyncSync', 'closeSync', 'renameSync', 'openSync']) {
  const d = { ...deps, fs: failing(step) };
  const code = step === 'writeFileSync' ? 'ENOSPC' : 'EPERM';
  assert(throwsWith(() => S.writeSettingsFile(file, { ...GOOD, selectedRepo: 'gamma' }, true, d), new RegExp(`^Cannot save settings\\.json in ${DIR_RE} \\(${STEP[step]}: ${code}\\)\\. Check access`)),
    `a ${step} that fails refuses the save, naming the folder, the step and its code`);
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

process.stdout.write('\na rename a scanner holds for a moment is tried again\n');
{
  // Item 3i (1): a virus scanner or indexer holding settings.json for a moment fails the rename with
  // EPERM, EACCES or EBUSY; the save waits and tries again, as agent-records.js does (#945).
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    let calls = 0; const waits = [];
    const busyOnce = Object.assign(Object.create(fs), {
      renameSync: (a, b) => { calls += 1; if (calls <= 2) { const e = new Error('held'); e.code = code; throw e; } return fs.renameSync(a, b); },
    });
    const NEW = { ...GOOD, selectedRepo: `held-${code}` };
    S.writeSettingsFile(file, NEW, true, { ...deps, fs: busyOnce, sleepSync: (ms) => waits.push(ms) });
    assert(calls === 3 && JSON.stringify(waits) === '[20,50]', `a rename held twice (${code}) is tried a third time after 20 and 50 ms (${calls} tries, waits ${JSON.stringify(waits)})`);
    assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(NEW), `and the save lands (${code})`);
    assert(others().length === 0, `and leaves no temporary file (${code})`);
  }
  {
    let calls = 0; const waits = [];
    const busyAlways = Object.assign(Object.create(fs), {
      renameSync: () => { calls += 1; const e = new Error('held'); e.code = 'EBUSY'; throw e; },
    });
    const kept = fs.readFileSync(file);
    assert(throwsWith(() => S.writeSettingsFile(file, GOOD, true, { ...deps, fs: busyAlways, sleepSync: (ms) => waits.push(ms) }), new RegExp(`^Cannot save settings\\.json in ${DIR_RE} \\(rename: EBUSY\\)`)),
      'a rename still held after four tries refuses, with the last code');
    assert(calls === 4 && JSON.stringify(waits) === '[20,50,100]', `four tries, 170 ms of waits at most (${calls}, ${JSON.stringify(waits)})`);
    assert(fs.readFileSync(file).equals(kept) && others().length === 0, 'and settings.json is as before, with no temporary file left');
  }
  {
    let calls = 0; const waits = [];
    const full = Object.assign(Object.create(fs), {
      renameSync: () => { calls += 1; const e = new Error('full'); e.code = 'ENOSPC'; throw e; },
    });
    assert(throwsWith(() => S.writeSettingsFile(file, GOOD, true, { ...deps, fs: full, sleepSync: (ms) => waits.push(ms) }), /\(rename: ENOSPC\)/)
      && calls === 1 && waits.length === 0, 'any other code (a full disk) is not tried again');
  }
  const records = fs.readFileSync(path.join(__dirname, 'agent-records.js'), 'utf8');
  assert(records.includes(`RENAME_RETRY_CODES = Object.freeze(${JSON.stringify(S.RENAME_RETRY_CODES).replace(/"/g, "'").replace(/,/g, ', ')})`)
    && records.includes(`RENAME_WAITS_MS = Object.freeze(${JSON.stringify(S.RENAME_WAITS_MS).replace(/,/g, ', ')})`), 'the same codes and waits as agent-records.js');
}

process.stdout.write('\nthe steps, in order, with the flush\n');
{
  // A stand-in that calls the real fs and records each step: the flush before the close, and the
  // close before the rename (or link), are what keep a crash from tearing settings.json.
  const recorded = [];
  const recording = Object.assign(Object.create(fs), {
    openSync: (f, flag, ...r) => { recorded.push(['open', path.basename(f).endsWith('.tmp'), flag]); return fs.openSync(f, flag, ...r); },
    writeFileSync: (target, text, o) => { recorded.push(['write', typeof target === 'number']); return fs.writeFileSync(target, text, o); },
    fsyncSync: (fd) => { recorded.push(['fsync']); return fs.fsyncSync(fd); },
    closeSync: (fd) => { recorded.push(['close']); return fs.closeSync(fd); },
    renameSync: (a, b) => { recorded.push(['rename', a.endsWith('.tmp'), b === file]); return fs.renameSync(a, b); },
    linkSync: (a, b) => { recorded.push(['link', a.endsWith('.tmp'), b === file]); return fs.linkSync(a, b); },
  });
  S.writeSettingsFile(file, GOOD, true, { ...deps, fs: recording });
  assert(JSON.stringify(recorded) === JSON.stringify([['open', true, 'wx'], ['write', true], ['fsync'], ['close'], ['rename', true, true]]),
    `a save opens a new temporary file, writes it, syncs it to disk, closes it, then renames it over settings.json (${JSON.stringify(recorded)})`);
  fs.rmSync(file);
  recorded.length = 0;
  S.writeSettingsFile(file, GOOD, false, { ...deps, fs: recording });
  assert(JSON.stringify(recorded) === JSON.stringify([['open', true, 'wx'], ['write', true], ['fsync'], ['close'], ['link', true, true]]),
    `a first save does the same, then links it into place (${JSON.stringify(recorded)})`);
  assert(others().length === 0, 'and removes the temporary name');
}

process.stdout.write('\na first save that fails\n');
{
  fs.rmSync(file);
  for (const step of ['openSync', 'writeFileSync', 'closeSync']) {
    assert(throwsWith(() => S.writeSettingsFile(file, GOOD, false, { ...deps, fs: failing(step) }), new RegExp(`^Cannot save settings\\.json in ${DIR_RE} \\(${STEP[step]}: `)),
      `a first save whose ${step} fails is refused`);
    assert(!fs.existsSync(file) && others().length === 0, `and leaves no settings.json and no temporary file (${step})`);
  }
  // A drive with no hard links: the first file is created directly, and Logs says so.
  logs.length = 0;
  const noLinks = Object.assign(Object.create(fs), { linkSync: () => { const e = new Error('no links'); e.code = 'EPERM'; throw e; } });
  S.writeSettingsFile(file, GOOD, false, { ...deps, fs: noLinks });
  assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(GOOD) && others().length === 0, 'a refused link still makes the first settings.json, whole, with no temporary file left');
  assert(logs.length === 1 && new RegExp(`^settings: the drive of ${DIR_RE} refused a link \\(link: EPERM\\); the first settings\\.json is written directly$`).test(logs[0]), `and Logs says so (${logs[0]})`);
  // ...but never over a file that appeared meanwhile.
  assert(throwsWith(() => S.writeSettingsFile(file, NEXT, false, { ...deps, fs: noLinks }), /another save made the file/), 'a refused link never writes over a settings.json that appeared');
  assert(JSON.stringify(S.readSettingsFile(file, deps)) === JSON.stringify(GOOD), 'that file is left as it was');
  // ...and a direct first write that fails partway leaves no half-written settings.json behind.
  fs.rmSync(file);
  const noLinksTorn = Object.assign(Object.create(fs), {
    linkSync: noLinks.linkSync,
  });
  let tornDirect = 0;
  const realOpen = fs.openSync;
  noLinksTorn.openSync = (p, flags) => { if (p === file) tornDirect += 1; return realOpen(p, flags); };
  // Only the direct write (the second open, of settings.json itself) is cut short; the temporary
  // file's write goes through whole, so the link is what refuses first.
  noLinksTorn.writeFileSync = (target, data, options) => {
    if (typeof target === 'number' && tornDirect > 0) { fs.writeFileSync(target, String(data).slice(0, 10)); const e = new Error('full'); e.code = 'ENOSPC'; throw e; }
    return fs.writeFileSync(target, data, options);
  };
  logs.length = 0;
  assert(throwsWith(() => S.writeSettingsFile(file, GOOD, false, { ...deps, fs: noLinksTorn }), new RegExp(`^Cannot save settings\\.json in ${DIR_RE} \\(create: ENOSPC\\)`)),
    'a direct first write that fails partway is refused with the create step');
  assert(tornDirect === 1 && !fs.existsSync(file) && others().length === 0, 'and leaves no settings.json and no temporary file');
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
