'use strict';
// Run: node app/crew-presets.test.js
// S47 piece 1: main's reader and checker for crew-presets.json (docs/CREW-PRESETS.md).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('./crew-presets');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const crewsOf = (crews) => JSON.stringify({ schemaVersion: 1, crews });
const one = (panes, extra) => crewsOf([{ id: 'crew-a', label: 'Crew A', panes, ...extra }]);
const reason = (text) => C.parseCrews(text).reason;

process.stdout.write('\nthe example file\n');
{
  const text = fs.readFileSync(path.join(__dirname, 'crew-presets.example.json'), 'utf8');
  const r = C.parseCrews(text);
  assert(r.ok && r.crews.length === 1 && r.crews[0].panes.length === 3, 'the shipped example is a valid crew file');
  eq(r.crews[0].panes, [
    { role: 'builder', cli: 'claude', hard: true, name: 'Lead builder' },
    { role: 'builder', cli: 'claude', hard: false, name: 'Tests', task: "Write the tests for the lead builder's change" },
    { role: 'plain', cli: 'codex', name: 'Second opinion' },
  ], 'each pane comes back in a fixed shape: builders are Claude, hard is a boolean');
}

process.stdout.write('\nthe file as a whole\n');
{
  eq(reason('{'), 'crews-invalid-json', 'broken JSON is refused');
  eq(reason(JSON.stringify({ schemaVersion: 2, crews: [] })), 'crews-invalid', 'another schema version is refused');
  eq(reason(JSON.stringify({ schemaVersion: 1 })), 'crews-invalid', 'a file with no crews list is refused');
  eq(reason(JSON.stringify({ schemaVersion: 1, crews: [], extra: 1 })), 'crews-invalid', 'an unknown top-level key is refused');
  eq(reason(JSON.stringify([])), 'crews-invalid', 'an array instead of an object is refused');
  const many = Array.from({ length: C.MAX_CREWS + 1 }, (_, i) => ({ id: `c${i}`, label: `C${i}`, panes: [{ role: 'builder' }] }));
  eq(reason(crewsOf(many)), 'crews-invalid', `more than ${C.MAX_CREWS} crews is refused`);
  assert(C.parseCrews(crewsOf(many.slice(0, C.MAX_CREWS))).ok, `exactly ${C.MAX_CREWS} crews is accepted`);
  eq(C.parseCrews(crewsOf([])), { ok: true, crews: [] }, 'an empty list is accepted as no crews');
}

process.stdout.write('\na crew\n');
{
  eq(reason(crewsOf([{ id: 'Crew', label: 'x', panes: [{ role: 'builder' }] }])), 'crew-id-invalid', 'an id with uppercase is refused');
  eq(reason(crewsOf([{ id: '-a', label: 'x', panes: [{ role: 'builder' }] }])), 'crew-id-invalid', 'an id starting with a dash is refused');
  eq(reason(crewsOf([{ id: 'a'.repeat(41), label: 'x', panes: [{ role: 'builder' }] }])), 'crew-id-invalid', 'an id over 40 characters is refused');
  eq(reason(crewsOf([{ id: 'a', label: 'x', panes: [{ role: 'builder' }] }, { id: 'a', label: 'y', panes: [{ role: 'builder' }] }])),
    'crew-id-duplicate', 'two crews with one id are refused');
  for (const label of ['', ' A', 'A ', 'a\nb', 'a\u202eb', 'x'.repeat(C.MAX_LABEL_LEN + 1), 7]) {
    eq(reason(one([{ role: 'builder' }], { label })), 'crew-label-invalid', `label ${JSON.stringify(label)} is refused`);
  }
  eq(reason(one([])), 'crew-panes-invalid', 'a crew with no panes is refused');
  eq(reason(one(Array.from({ length: C.MAX_PANES + 1 }, () => ({ role: 'builder' })))), 'crew-panes-invalid', `more than ${C.MAX_PANES} panes is refused`);
  assert(C.parseCrews(one(Array.from({ length: C.MAX_PANES }, () => ({ role: 'builder' })))).ok, `exactly ${C.MAX_PANES} panes is accepted`);
  eq(reason(one([{ role: 'builder' }], { colour: 'red' })), 'crew-invalid', 'an unknown crew key is refused');
  eq(reason(crewsOf(['crew'])), 'crew-invalid', 'a crew that is not an object is refused');
  // One bad crew refuses the whole file, so a typo is shown rather than half the list loading.
  eq(reason(crewsOf([{ id: 'good', label: 'Good', panes: [{ role: 'builder' }] }, { id: 'bad', label: 'Bad', panes: [{ role: 'reviewer' }] }])),
    'crew-pane-role-invalid', 'one bad crew refuses the whole file');
}

process.stdout.write('\na pane\n');
{
  for (const role of ['reviewer', 'codebase-scout', 'web-scout', 'source-scout', 'operator', 'video-scout', 'page-reader', 'Builder', undefined]) {
    eq(reason(one([{ role }])), 'crew-pane-role-invalid', `role ${JSON.stringify(role)} (not a worktree role) is refused`);
  }
  eq(reason(one([{ role: 'builder', cli: 'codex' }])), 'crew-pane-cli-invalid', 'a builder on another CLI is refused');
  eq(reason(one([{ role: 'builder', hard: 'yes' }])), 'crew-pane-hard-invalid', 'a non-boolean hard is refused');
  eq(reason(one([{ role: 'plain' }])), 'crew-pane-cli-invalid', 'a plain pane with no CLI is refused');
  eq(reason(one([{ role: 'plain', cli: 'bash' }])), 'crew-pane-cli-invalid', 'a plain pane on an unknown CLI is refused');
  eq(reason(one([{ role: 'plain', cli: 'gemini', hard: true }])), 'crew-pane-hard-invalid', 'a plain pane with hard is refused');
  for (const cli of C.PLAIN_CLIS) assert(C.parseCrews(one([{ role: 'plain', cli }])).ok, `a plain ${cli} pane is accepted`);
  eq(reason(one([{ role: 'builder', model: 'opus' }])), 'crew-pane-invalid', 'an unknown pane key (model) is refused');
  eq(reason('{"schemaVersion":1,"crews":[{"id":"a","label":"A","panes":[{"role":"builder","__proto__":{"hard":true}}]}]}'),
    'crew-pane-invalid', 'a pane with a "__proto__" key is refused, not merged');
  eq(reason(one([null])), 'crew-pane-invalid', 'a null pane is refused');
  for (const name of ['', ' x', 'a\u0007b', 'a\u2066b', 'x'.repeat(81), 3]) {
    eq(reason(one([{ role: 'builder', name }])), 'crew-pane-name-invalid', `name ${JSON.stringify(name)} is refused, as new-agent refuses it`);
  }
  for (const task of ['', 'line\nbreak', 'x'.repeat(201)]) {
    eq(reason(one([{ role: 'builder', task }])), 'crew-pane-task-invalid', `task ${JSON.stringify(task).slice(0, 30)} is refused, as new-agent refuses it`);
  }
  // Fix four, item 4: a Builder pane's task is its opening message (opening-prompt.js's rule, never
  // widened): one the rule refuses is marked with the first refused character; a Plain pane's task is
  // marked as one it opens without.
  {
    const marks = (task, role = 'builder') => { const x = C.parseCrews(one([role === 'plain' ? { role, cli: 'codex', task } : { role, task }])); return x.ok ? x.crews[0].panes[0] : x; };
    eq(marks('Check the $5 plan').openingRefused, '"$" (U+0024)', 'a "$" in a Builder task is named, with its code');
    eq(marks('Fix "quotes" now').openingRefused, '"\"" (U+0022)', 'a double quote is named');
    eq(marks('#731 harden gh').openingRefused, '"#" (U+0023) at the start', 'a first character that is not a letter or digit is named as at the start');
    eq(marks('Tests; then docs').openingRefused, '";" (U+003B)', 'a semicolon is named');
    eq(marks('Write the tests for the lead builder\'s change').openingRefused, undefined, 'a task the rule allows is not marked');
    eq(marks('Check the $5 plan', 'plain').opensWithoutTask, true, 'a Plain pane with a task opens without it');
    eq(marks('Check the $5 plan', 'plain').openingRefused, undefined, 'and is never marked refused (it sends no opening message)');
    const { isSafeOpeningPrompt } = require('./opening-prompt');
    for (const t of ['Check the $5 plan', 'Fix "quotes" now', 'a`b', 'Ünïcode task']) {
      assert(!isSafeOpeningPrompt(t) && typeof C.refusedOpeningChar(t) === 'string', `${JSON.stringify(t)}: refused by opening-prompt.js and named here (the same rule)`);
    }
    const example = C.parseCrews(fs.readFileSync(path.join(__dirname, 'crew-presets.example.json'), 'utf8'));
    assert(example.ok && example.crews[0].panes.every((p) => p.openingRefused === undefined), 'every task in the shipped example can be an opening message');
  }
  const r = C.parseCrews(one([{ role: 'builder', name: 'Ünïcode name', task: 'One line of task' }]));
  eq(r.ok && r.crews[0].panes[0], { role: 'builder', cli: 'claude', hard: false, name: 'Ünïcode name', task: 'One line of task' }, 'a valid name and task are kept as typed');
}

process.stdout.write('\nreading the file\n');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-presets-'));
  try {
    const presets = C.createCrewPresets({ settingsDir: dir });
    eq(presets.list(), { ok: true, crews: [] }, 'no file means no crews, not an error');
    fs.writeFileSync(presets.file, one([{ role: 'builder' }]));
    const r = presets.list();
    assert(r.ok && r.crews.length === 1 && r.crews[0].id === 'crew-a', 'a valid file is read');
    fs.writeFileSync(presets.file, one([{ role: 'plain', cli: 'codex' }]));
    assert(presets.list().crews[0].panes[0].cli === 'codex', 'an edit shows on the next read (no cache)');
    fs.writeFileSync(presets.file, Buffer.from([0x7b, 0xff, 0x7d]));
    eq(presets.list().reason, 'crews-invalid-utf8', 'bytes that are not UTF-8 are refused');
    fs.writeFileSync(presets.file, ' '.repeat(C.MAX_FILE_BYTES + 1));
    eq(presets.list().reason, 'crews-file-too-large', 'a file over 64 KiB is refused before it is read');
    fs.rmSync(presets.file);
    fs.mkdirSync(presets.file);
    eq(presets.list().reason, 'crews-file-not-regular', 'a folder in the file\'s place is refused');
    fs.rmSync(presets.file, { recursive: true });
    let linked = false;
    try { fs.symlinkSync(path.join(dir, 'elsewhere.json'), presets.file); linked = true; } catch { /* no symlink rights (Windows) */ }
    if (linked) {
      fs.writeFileSync(path.join(dir, 'elsewhere.json'), one([{ role: 'builder' }]));
      eq(presets.list().reason, 'crews-file-not-regular', 'a link in the file\'s place is refused, not followed');
    } else {
      // Windows without Developer Mode can't make a file link, but a junction needs no rights.
      fs.mkdirSync(path.join(dir, 'elsewhere-dir'));
      fs.symlinkSync(path.join(dir, 'elsewhere-dir'), presets.file, 'junction');
      eq(presets.list().reason, 'crews-file-not-regular', 'a junction in the file\'s place is refused');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    // A read error other than "missing" keeps its bare error code, never its message or path.
    const realLstat = fs.lstatSync;
    try {
      fs.lstatSync = () => { const e = new Error('EACCES: permission denied, lstat C:\\secret'); e.code = 'EACCES'; throw e; };
      eq(C.loadCrews('/x/crew-presets.json'), { ok: false, reason: 'crews-file-unreadable', code: 'EACCES' }, 'an unreadable file keeps its error code');
      fs.lstatSync = () => { const e = new Error('odd'); e.code = 'weird code'; throw e; };
      eq(C.loadCrews('/x/crew-presets.json'), { ok: false, reason: 'crews-file-unreadable' }, 'a code of another shape is dropped');
    } finally { fs.lstatSync = realLstat; }
  }
  let threw = 0;
  try { C.createCrewPresets({ settingsDir: 'relative' }); } catch { threw += 1; }
  try { C.createCrewPresets({}); } catch { threw += 1; }
  eq(threw, 2, 'a relative or missing settings folder is refused');
  const reasons = new Set(Object.values(C.REASON));
  assert(reasons.size === Object.keys(C.REASON).length && [...reasons].every((r) => /^crews?-[a-z0-9-]+$/.test(r)),
    'every refusal is a fixed reason constant, never text from the file');
}

process.stdout.write('\nwiring\n');
{
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(/handleTrustedIpc\('crew-presets-list', \(\) => \{\n  if \(!crewPresets\) crewPresets = createCrewPresets\(\{ settingsDir: app\.getPath\('userData'\) \}\);\n  return crewPresets\.list\(\);\n\}\);/.test(main),
    'main registers crew-presets-list through the trusted-sender helper, reading from userData');
  assert(!/crew-launch|crew-start/.test(main), 'main has no crew-launch channel: panes start through new-agent and pty-start');
  const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  assert(preload.includes("crewPresetsList: () => ipcRenderer.invoke('crew-presets-list'),"), 'preload exposes only the list, invoke-only, with no argument');
}

process.stdout.write(`\ncrew-presets: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
