'use strict';
// Run: node app/renderer/safe-phrase-view.test.js
//
// S79: the safe phrase in Mako's own window (safe-phrase-view.js): the typed-only rule, the status
// and result lines, and that the page loads and mounts it. Fixture values only.

const fs = require('fs');
const path = require('path');
const v = require('./safe-phrase-view');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

process.stdout.write('\ntyped only\n');
for (const t of ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteWordBackward']) {
  assert(v.typedOnlyAllows({ isTrusted: true, inputType: t }, 5), `typing or deleting (${t}) right after a key press is allowed`);
}
for (const t of ['insertFromPaste', 'insertFromDrop', 'insertReplacementText', 'insertFromYank', 'insertFromPasteAsQuotation', 'insertLink', 'historyUndo', 'insertFromDictation', '']) {
  assert(!v.typedOnlyAllows({ isTrusted: true, inputType: t }, 5), `"${t || 'no type'}" is refused (paste, drop, autofill, dictation, undo)`);
}
assert(!v.typedOnlyAllows({ isTrusted: false, inputType: 'insertText' }, 5), 'a synthetic event (a script, not the keyboard) is refused');
assert(!v.typedOnlyAllows({ isTrusted: true, inputType: 'insertText' }, 5000) && !v.typedOnlyAllows({ isTrusted: true, inputType: 'insertText' }, Infinity),
  'an insert with no key press just before it (a script\'s execCommand) is refused');
assert(v.typedOnlyAllows({ isTrusted: true, inputType: 'deleteContentBackward' }, Infinity), 'deleting needs no key-press window');
assert(!v.typedOnlyAllows(null) && !v.typedOnlyAllows({}), 'no event, no input');

process.stdout.write('\nstatus and result lines\n');
assert(v.statusText({ ok: true, state: 'not_set' }).text.includes('No safe phrase is set'), 'not set: says Tier 3 is refused until set');
assert(v.statusText({ ok: true, state: 'ok' }).tone === 'ok', 'set: ok');
assert(/Locked/.test(v.statusText({ ok: true, state: 'ok', lockedUntil: Date.UTC(2026, 11, 8, 12, 0) }).text), 'locked: says until when');
for (const st of ['unavailable', 'unreadable', 'missing', 'changed']) {
  const s = v.statusText({ ok: true, state: st, reason: `reason for ${st}` });
  assert(s.tone === 'bad' && s.text.includes(`reason for ${st}`) && /Windows Hello/.test(s.text), `${st}: refused, named, and points to Hello`);
}
assert(v.statusText({ ok: false, reason: 'untrusted IPC sender' }).tone === 'bad', 'a refused status is shown as a problem, never as set');
assert(v.resultText({ ok: true }, 'approve').text === 'Approved for this lane, once.', 'an approval says it covers this lane once');
assert(/2 tries left/.test(v.resultText({ ok: false, code: 'wrong_phrase', triesLeft: 2 }).text) && /1 try left/.test(v.resultText({ ok: false, code: 'wrong_phrase', triesLeft: 1 }).text), 'a wrong phrase says how many tries are left');
assert(/Not done: Windows Hello did not confirm/.test(v.resultText({ ok: false, code: 'hello_refused', reason: 'Windows Hello did not confirm it is you' }).text), 'a refusal is shown with its reason');
assert(v.resultText(undefined).ok === false, 'no answer is not a success');

process.stdout.write('\nthe page loads and mounts it\n');
{
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, 'safe-phrase-view.js'), 'utf8');
  assert(html.indexOf('<script src="safe-phrase-view.js"></script>') !== -1 && html.indexOf('safe-phrase-view.js') < html.indexOf('<script src="app.js"') , 'index.html loads the view before app.js');
  assert(/window\.ccSafePhraseView\.mountSettingsBox\(document, body, cc, appendLog\)/.test(app) && /fillSafePhraseSettings\(\);/.test(app), 'app.js mounts the Settings box');
  assert((src.match(/phraseField\(doc, '/g) || []).length === 3 && /type: 'password'/.test(src) && /autocomplete: 'off'/.test(src), 'every phrase field is a typed-only password field with no autofill');
  assert(!/appendLog\([^)]*\.value|log\([^)]*\.value|console\./.test(src), 'no field\'s value is ever logged');
  assert(/a\.clearPhrase\(\); b\.clearPhrase\(\);/.test(src) && /const p = input\.value; input\.clearPhrase\(\);/.test(src), 'the fields are cleared as soon as the phrase is read');
}

process.stdout.write(`\nsafe-phrase-view: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
