'use strict';
// Run: node app/vault-task-notes.test.js
// S81 absorb: which PRs have their vault note, against a real temporary vault written by S48's own
// note writer (scripts/lib/vault-memory-core.js), so a change to its names or front matter fails here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../scripts/lib/vault-memory-core');
const { createTaskNotes, MAX_ASK } = require('./vault-task-notes');

let passed = 0, failed = 0;
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; } else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed += 1; }
}
const REPO = 'ABlueAI/AgentCommandCenter';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-task-notes-'));
function write(key, title, project, text) {
  const file = path.join(root, ...core.notePath('2026-12-28', key, title, project).split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text === undefined ? `---\ntitle: "x"\nmako-task: "${key}"\n---\n\n# x\n` : text);
  return file;
}
try {
  const notes = createTaskNotes({ fs, openVault: () => ({ ok: true, root }) });
  eq(notes.read(REPO, [411]), { ok: true, noted: [] }, 'a vault with no Mako folder yet: no note, not a failure');
  write(`pr:${REPO}#411`, 'S48: Vault memory', 'AgentCommandCenter');
  write(`pr:${REPO}#12`, 'In a mapped project', 'Other');
  write(`pr:${REPO}#41`, 'names another PR inside', 'AgentCommandCenter', `---\nmako-task: "pr:${REPO}#42"\n---\n`);
  write('pr:someone/AgentCommandCenter#77', 'a namesake repository', 'AgentCommandCenter');
  write(`pr:${REPO}#90`, 'no front matter', 'AgentCommandCenter', 'plain text');
  const real = core.buildNoteData({ pr: `https://github.com/${REPO}/pull/500`, title: 'Written by S48', outcome: 'Done.', date: '2026-12-28', source: 'agent' });
  write(`pr:${REPO}#500`, 'Written by S48', 'AgentCommandCenter', real.text);
  eq(notes.read(REPO, [411, 12, 41, 42, 4, 77, 90, 500, 999]), { ok: true, noted: [12, 411, 500], problems: ['Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-28 AgentCommandCenter-90 no front matter.md: no mako-task line'] }, 'only a note whose own front matter names that PR of that repository counts, in any project folder; one with no task line is named');
  eq(notes.read(REPO, []), { ok: true, noted: [] }, 'nothing asked, nothing read');
  for (const [r, n, reason] of [['../x', [1], 'bad-repo'], [null, [1], 'bad-repo'], [REPO, '1', 'bad-numbers'], [REPO, [1.5], 'bad-numbers'], [REPO, [-1], 'bad-numbers'], [REPO, new Array(MAX_ASK + 1).fill(1), 'bad-numbers']]) {
    eq(notes.read(r, n), { ok: false, reason }, `refused: ${reason} (${JSON.stringify(r)}, ${JSON.stringify(n).slice(0, 12)})`);
  }
  eq(createTaskNotes({ fs, openVault: () => ({ ok: false, reason: 'vault-not-set' }) }).read(REPO, [1]), { ok: false, reason: 'vault-not-set' }, 'no vault: a refusal with its reason, never "no note"');
  // Limits: each is a refusal or a named note, never "no note".
  const limited = (over) => createTaskNotes(Object.assign({ fs, openVault: () => ({ ok: true, root }) }, over)).read(REPO, [411, 999]);
  eq(limited({ maxEntries: 1 }), { ok: false, reason: 'too-many-notes' }, 'more names than the limit: refused');
  let tick = 0;
  eq(limited({ clock: () => (tick += 5000) }), { ok: false, reason: 'time-limit' }, 'a walk that takes too long: refused');
  const big = write(`pr:${REPO}#91`, 'big', 'AgentCommandCenter', 'x'.repeat(512 * 1024 + 1));
  eq(notes.read(REPO, [91]), { ok: true, noted: [], problems: ['Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-28 AgentCommandCenter-91 big.md: larger than 524288 bytes'] }, 'a note too large to read is named');
  fs.rmSync(big);
  // Blue's own folders beside Mako/ are never named, links included.
  const own = path.join(root, 'Private'); fs.symlinkSync(root, own, 'junction');
  eq(notes.read(REPO, [411]), { ok: true, noted: [411] }, 'a link beside Mako/ is not mentioned');
  fs.unlinkSync(own);
  const broken = Object.assign({}, fs, { readdirSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
  eq(createTaskNotes({ fs: broken, openVault: () => ({ ok: true, root }) }).read(REPO, [411]), { ok: false, reason: 'notes-not-readable: EACCES' }, 'a folder that can\'t be read: a refusal too');
  // A linked folder is never followed (junction on Windows, which needs no admin right).
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-task-notes-out-'));
  try {
    fs.renameSync(path.join(root, 'Mako', 'Projects', 'Other'), path.join(outside, 'Other'));
    fs.symlinkSync(path.join(outside, 'Other'), path.join(root, 'Mako', 'Projects', 'Other'), 'junction');
    eq(notes.read(REPO, [12, 411]), { ok: true, noted: [411], problems: ['Mako/Projects/Other: a link, not followed'] }, 'a note behind a link is not read, and the link is named');
  } finally { fs.rmSync(path.join(root, 'Mako', 'Projects', 'Other'), { recursive: false, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  eq(/handleTrustedIpc\('brain-task-notes', \(repo, numbers\) => taskNotes\.read\(repo, numbers\)\);/.test(main), true, 'main answers it on a trusted channel');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
process.stdout.write(`\nvault-task-notes: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
