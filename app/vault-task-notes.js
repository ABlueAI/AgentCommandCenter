'use strict';
// S81 (docs/COMPOSER-V1.md V8, "Absorb"): which pull requests already have their vault note, so the
// brain tab lets a finished task go only once what it did is written down. Main process only, read only.
//
// A task note (docs/VAULT-MEMORY.md) lies at Mako/Projects/<project>/Tasks/<YYYY-MM>/<date> <repo>-<n> <title>.md
// and names its task in its front matter: mako-task: "pr:<owner>/<repo>#<n>". The file's name only finds
// the candidates; the front matter line decides, so a note about another PR never counts.
// The page asks for the few numbers it shows (at most MAX_ASK). What can't be read is a refusal
// with its reason, never "no note"; a note or folder that is skipped (a link, a note too large or
// with no task line) is named in `problems`, by its place in the vault, never by its text.

const nodePath = require('path');
const { frontMatter } = require('./composer/vault-knows');
const { isKey } = require('../scripts/lib/vault-memory-core');

const PROJECTS_DIR = 'Mako/Projects';
const MAX_ASK = 50;
const MAX_ENTRIES = 20000; // folder entries looked at in one read
const MAX_FILE_BYTES = 512 * 1024;
const MAX_MS = 2000; // the walk is synchronous in the main process, so it never holds Mako longer
const MAX_PROBLEMS = 5; // named; the rest are counted
const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

function errCode(e) { return String((e && e.code) || (e && e.name) || 'error').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'error'; }

function createTaskNotes(deps) {
  const d = deps || {};
  if (!d.fs || typeof d.openVault !== 'function') throw new Error('vault-task-notes: fs and openVault are required.');
  const fs = d.fs;
  const maxEntries = d.maxEntries || MAX_ENTRIES;
  const clock = d.clock || Date.now;

  // A real folder's entries; a folder that isn't there is empty. A link or junction is never followed:
  // problem(name, why) hears of it (name '' is the folder itself).
  function entries(dir, problem) {
    let st;
    try { st = fs.lstatSync(dir); } catch (e) { if (e && e.code === 'ENOENT') return []; throw e; }
    if (st.isSymbolicLink() || !st.isDirectory()) { problem('', st.isSymbolicLink() ? 'a link, not followed' : 'not a folder'); return []; }
    const kept = [];
    for (const x of fs.readdirSync(dir, { withFileTypes: true })) {
      if (x.name.startsWith('.')) continue;
      if (x.isSymbolicLink()) problem(x.name, 'a link, not followed'); else kept.push(x);
    }
    return kept;
  }

  // -> { ok: true, noted: [numbers], problems?: [words] } | { ok: false, reason }
  function read(repo, numbers) {
    if (typeof repo !== 'string' || !REPO_RE.test(repo)) return { ok: false, reason: 'bad-repo' };
    if (!Array.isArray(numbers) || numbers.length > MAX_ASK || !numbers.every((n) => Number.isInteger(n) && n > 0 && n < 10000000)) return { ok: false, reason: 'bad-numbers' };
    if (!numbers.length) return { ok: true, noted: [] };
    let v;
    try { v = d.openVault(); } catch (e) { return { ok: false, reason: `vault-not-readable: ${errCode(e)}` }; }
    if (!v || v.ok !== true) return { ok: false, reason: String((v && v.reason) || 'vault-not-readable').slice(0, 60) };
    const name = repo.split('/')[1].toLowerCase();
    const wanted = new Map(numbers.map((n) => [`${name}-${n}`, n]));
    const noted = new Set();
    const problems = [];
    const at = (rel) => (name_, why) => problems.push(`${[rel, name_].filter(Boolean).join('/') || 'the vault folder'}: ${why}`);
    const answer = () => {
      const out = { ok: true, noted: Array.from(noted).sort((a, b) => a - b) };
      if (problems.length) out.problems = problems.length > MAX_PROBLEMS ? [...problems.slice(0, MAX_PROBLEMS), `and ${problems.length - MAX_PROBLEMS} more`] : problems;
      return out;
    };
    let looked = 0;
    const until = clock() + MAX_MS;
    const same = (a, b) => a.toLowerCase() === b.toLowerCase(); // as Windows reads folder names
    try {
      // Each folder from the vault down is checked by entries(): a link anywhere ends the walk there.
      let base = v.root, rel = '';
      for (const part of PROJECTS_DIR.split('/')) {
        // Only the folder looked for is ever named: what else lies beside Mako/ is Blue's own.
        const problem = at(rel);
        const dir = entries(base, (n, why) => { if (!n || same(n, part)) problem(n, why); }).find((x) => x.isDirectory() && same(x.name, part));
        if (!dir) return answer();
        base = nodePath.join(base, dir.name);
        rel = rel ? `${rel}/${dir.name}` : dir.name;
      }
      for (const project of entries(base, at(rel))) {
        if (!project.isDirectory()) continue;
        const tasks = nodePath.join(base, project.name, 'Tasks');
        const tasksRel = `${rel}/${project.name}/Tasks`;
        for (const month of entries(tasks, at(tasksRel))) {
          if (!month.isDirectory()) continue;
          if (noted.size === wanted.size) return answer();
          if (clock() > until) return { ok: false, reason: 'time-limit' };
          for (const f of entries(nodePath.join(tasks, month.name), at(`${tasksRel}/${month.name}`))) {
            looked += 1;
            if (looked > maxEntries) return { ok: false, reason: 'too-many-notes' };
            const m = f.isFile() ? /^\d{4}-\d{2}-\d{2} (\S+)(?: .*)?\.md$/i.exec(f.name) : null;
            const n = m ? wanted.get(m[1].replace(/\.md$/i, '').toLowerCase()) : undefined;
            if (n === undefined || noted.has(n)) continue;
            const file = nodePath.join(tasks, month.name, f.name);
            const st = fs.lstatSync(file);
            const skip = (why) => at(`${tasksRel}/${month.name}`)(f.name, why);
            if (!st.isFile()) { skip('not a file'); continue; }
            if (st.size > MAX_FILE_BYTES) { skip(`larger than ${MAX_FILE_BYTES} bytes`); continue; }
            const key = String(frontMatter(fs.readFileSync(file, 'utf8')).fields['mako-task'] || '');
            if (!isKey(key)) { skip('no mako-task line'); continue; }
            if (key.toLowerCase() === `pr:${repo}#${n}`.toLowerCase()) noted.add(n);
          }
        }
      }
    } catch (e) { return { ok: false, reason: `notes-not-readable: ${errCode(e)}` }; }
    return answer();
  }
  return { read };
}

module.exports = { createTaskNotes, MAX_ASK };
