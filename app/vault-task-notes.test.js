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
  eq(notes.read(REPO, [411, 12, 41, 42, 4, 77, 90, 500, 999]), { ok: true, noted: [12, 411, 500] }, 'only a note whose own front matter names that PR of that repository counts, in any project folder');
  eq(notes.read(REPO, []), { ok: true, noted: [] }, 'nothing asked, nothing read');
  for (const [r, n, reason] of [['../x', [1], 'bad-repo'], [null, [1], 'bad-repo'], [REPO, '1', 'bad-numbers'], [REPO, [1.5], 'bad-numbers'], [REPO, [-1], 'bad-numbers'], [REPO, new Array(MAX_ASK + 1).fill(1), 'bad-numbers']]) {
    eq(notes.read(r, n), { ok: false, reason }, `refused: ${reason} (${JSON.stringify(r)}, ${JSON.stringify(n).slice(0, 12)})`);
  }
  eq(createTaskNotes({ fs, openVault: () => ({ ok: false, reason: 'vault-not-set' }) }).read(REPO, [1]), { ok: false, reason: 'vault-not-set' }, 'no vault: a refusal with its reason, never "no note"');
  const broken = Object.assign({}, fs, { readdirSync: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
  eq(createTaskNotes({ fs: broken, openVault: () => ({ ok: true, root }) }).read(REPO, [411]), { ok: false, reason: 'notes-not-readable: EACCES' }, 'a folder that can\'t be read: a refusal too');
  // A linked folder is never followed (junction on Windows, which needs no admin right).
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-task-notes-out-'));
  try {
    fs.renameSync(path.join(root, 'Mako', 'Projects', 'Other'), path.join(outside, 'Other'));
    fs.symlinkSync(path.join(outside, 'Other'), path.join(root, 'Mako', 'Projects', 'Other'), 'junction');
    eq(notes.read(REPO, [12, 411]), { ok: true, noted: [411] }, 'a note behind a link is not read');
  } finally { fs.rmSync(path.join(root, 'Mako', 'Projects', 'Other'), { recursive: false, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  eq(/handleTrustedIpc\('brain-task-notes', \(repo, numbers\) => taskNotes\.read\(repo, numbers\)\);/.test(main), true, 'main answers it on a trusted channel');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
process.stdout.write(`\nvault-task-notes: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
