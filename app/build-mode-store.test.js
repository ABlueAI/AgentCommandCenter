'use strict';
// Run: node app/build-mode-store.test.js
//
// S95: the build mode store (build-mode-store.js). Each repository keeps its own mode; a missing
// file is steady; a damaged, foreign or oversized file shows steady with a notice and is never
// overwritten; a bad request is refused visibly; a mode set before Mako closed and ended while it
// was closed reads back as steady.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuildModeStore, BuildModeError, MAX_BYTES } = require('./build-mode-store');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return e instanceof BuildModeError && re.test(e.message); } };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-build-mode-'));
let n = 0;
const freshFile = () => path.join(root, `case-${++n}`, 'build-modes.json');

process.stdout.write('Per repository\n');
{
  let t = Date.parse('2026-12-11T02:00:00Z');
  const s = createBuildModeStore({ file: freshFile(), now: () => new Date(t) });
  assert(s.read('AgentCommandCenter') === undefined && s.effective('AgentCommandCenter').mode === 'steady' && !s.effective('AgentCommandCenter').notice, 'no file: steady, no notice');
  const eff = s.set('AgentCommandCenter', { mode: 'full_tilt', ends: '2026-12-16' });
  assert(eff.mode === 'full_tilt' && eff.ends === '2026-12-16', 'full tilt with an end date is saved and read back');
  s.set('OtherRepo', { mode: 'off', ends: '2026-12-12' });
  assert(s.effective('AgentCommandCenter').mode === 'full_tilt' && s.effective('OtherRepo').mode === 'off' && s.effective('ThirdRepo').mode === 'steady', 'each repository keeps its own mode');
  const doc = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  assert(doc.v === 1 && doc.repos.AgentCommandCenter.set_at === '2026-12-11T02:00:00.000Z', 'the file records when each mode was set');
  assert(fs.readdirSync(path.dirname(s.file)).length === 1, 'no temporary file is left behind');
  // Mako closed over the end date: a new store on the same file, days later.
  t = Date.parse('2026-12-20T09:00:00Z');
  const later = createBuildModeStore({ file: s.file, now: () => new Date(t) });
  const e2 = later.effective('AgentCommandCenter');
  assert(e2.mode === 'steady' && e2.expired && /ended on 2026-12-16/.test(e2.notice), 'an end that passed while Mako was closed reads back as steady with a notice');
  s.set('AgentCommandCenter', { mode: 'steady' });
  assert(s.read('AgentCommandCenter').mode === 'steady' && s.read('AgentCommandCenter').ends === null, 'steady is saved with no end date');
}

process.stdout.write('\nBad requests are refused visibly\n');
{
  const s = createBuildModeStore({ file: freshFile(), now: () => new Date('2026-12-11T02:00:00Z') });
  assert(throwsWith(() => s.set('AgentCommandCenter', { mode: 'full_tilt' }), /needs an end date/), 'full tilt without an end date');
  assert(throwsWith(() => s.set('AgentCommandCenter', { mode: 'off', ends: '2026-12-01' }), /already passed/), 'off with an end date in the past');
  assert(throwsWith(() => s.set('AgentCommandCenter', { mode: 'warp' }), /off, steady or full tilt/), 'an unknown mode');
  assert(throwsWith(() => s.set('../evil', { mode: 'steady' }), /not a repository name/) && throwsWith(() => s.read('a/b'), /not a repository name/), 'a name that is not a repository name');
  assert(!fs.existsSync(s.file), 'nothing was written for a refused request');
}

process.stdout.write('\nA repository folder with a space in its name\n');
{
  const s = createBuildModeStore({ file: freshFile(), now: () => new Date('2026-12-11T02:00:00Z') });
  s.set('My Project', { mode: 'full_tilt', ends: '2026-12-16' });
  const r = s.read('My Project');
  assert(r && r.mode === 'full_tilt' && r.ends === '2026-12-16', 'a name with a space inside is saved and read back');
  assert(JSON.stringify(s.names()) === '["My Project"]', 'and names() lists it as written');
  assert(s.read('MyProject') === undefined, 'the same name without the space is another repository');
  for (const bad of [' My Project', 'My Project ', ' ', 'My/Project', 'My\\Project', 'C:Project', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\tb', 'a\nb', '..', '.']) {
    assert(throwsWith(() => s.set(bad, { mode: 'steady' }), /not a repository name/), `refused: ${JSON.stringify(bad)}`);
  }
  assert(throwsWith(() => s.read('x'.repeat(101)), /not a repository name/) && s.read('x'.repeat(100)) === undefined, 'still at most 100 characters');
}

process.stdout.write('\nThe other names Windows lets a project folder have\n');
{
  const s = createBuildModeStore({ file: freshFile(), now: () => new Date('2026-12-11T02:00:00Z') });
  const names = ['Café', 'My App (old)', 'R&D, nr. #1', '日本語', 'a+b=c;d!', '100% done', '[draft]', '🦈 shark'];
  for (const name of names) {
    s.set(name, { mode: 'off', ends: '2026-12-16' });
    assert(s.effective(name).mode === 'off' && s.effective(name).ends === '2026-12-16', `saved and read back: ${name}`);
  }
  assert(JSON.stringify(s.names()) === JSON.stringify([...names].sort()), 'and names() lists each as written');
  for (const bad of ['a\u0000b', 'a\u001bb', 'a\u202eb', 'a\u200bb', 'a\u2028b', 'a\ud800b', '\u00a0a', 'a\u00a0', 'é'.repeat(101), '__proto__', "Tom's App", 'Tom\u2019s App', 'a\u2018b', 'a\u201ab', 'a\u201bb', 'a\u3164b', 'a\u2800b', 'a\ufe0fb']) {
    assert(throwsWith(() => s.set(bad, { mode: 'steady' }), /not a repository name/), `refused: ${JSON.stringify(bad).slice(0, 30)}`);
  }
}

process.stdout.write('\nA damaged file shows steady and is never overwritten\n');
{
  const cases = [
    ['not JSON', '{ nope', /not valid JSON/],
    ['another shape', JSON.stringify({ v: 2, repos: {} }), /not a build-mode file/],
    ['an array', '[]', /not a build-mode file/],
    ['too big', JSON.stringify({ v: 1, repos: {}, pad: 'x'.repeat(MAX_BYTES) }), /larger than/],
  ];
  for (const [name, text, re] of cases) {
    const file = freshFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const s = createBuildModeStore({ file, now: () => new Date('2026-12-11T02:00:00Z') });
    const e = s.effective('AgentCommandCenter');
    assert(e.mode === 'steady' && re.test(e.notice), `${name}: steady, with a notice that says why`);
    assert(throwsWith(() => s.set('AgentCommandCenter', { mode: 'full_tilt', ends: '2026-12-16' }), /can't be changed/) && fs.readFileSync(file, 'utf8') === text, `${name}: a new mode is refused and the file is left as it was`);
  }
  const file = freshFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, repos: { AgentCommandCenter: 'full_tilt', Other: { mode: 'hyper', ends: '2026-12-16' }, Third: { mode: 'full_tilt' } } }));
  const s = createBuildModeStore({ file, now: () => new Date('2026-12-11T02:00:00Z') });
  assert(s.effective('AgentCommandCenter').mode === 'steady' && /not an object/.test(s.effective('AgentCommandCenter').notice), 'a record that is not an object: steady with a notice');
  assert(s.effective('Other').mode === 'steady' && /"hyper"/.test(s.effective('Other').notice), 'an unknown stored mode: steady with a notice');
  assert(s.effective('Third').mode === 'steady' && /without a valid end date/.test(s.effective('Third').notice), 'full tilt stored without an end date: steady, never full tilt');
  const dir = freshFile();
  fs.mkdirSync(dir, { recursive: true }); // a folder where the file should be
  const sd = createBuildModeStore({ file: dir, now: () => new Date('2026-12-11T02:00:00Z') });
  assert(sd.effective('AgentCommandCenter').mode === 'steady' && /not a plain file/.test(sd.effective('AgentCommandCenter').notice), 'a folder in the file\'s place: steady with a notice');
}

process.stdout.write('\nSet-up\n');
{
  let threw = null;
  try { createBuildModeStore({ file: 'build-modes.json' }); } catch (e) { threw = e; }
  assert(threw instanceof TypeError, 'a relative file path is refused');
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nbuild-mode-store: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
