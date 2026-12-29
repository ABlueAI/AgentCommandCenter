#!/usr/bin/env node
'use strict';
// S48 vault memory (docs/VAULT-MEMORY.md). Blue's private Obsidian vault is a Git clone of his
// private vault repository; this script writes one note per finished task into it, tidies it each
// night (a Windows scheduled task on H1), and searches it by keyword. It never writes into this
// public repository, and refuses a vault inside it or one whose remote is it.
//
//   node scripts/vault-memory.js note --title "..." (--pr <url> | --task <id>) [--outcome "..."]
//        [--decision "..."]... [--next "..."]... [--supersedes <key>]... [--source <https url>]...
//        [--agent claude] [--branch <name>] [--status finished|merged|abandoned] [--json <file>]
//        [--project <name>] [--no-sync]   (the project defaults to the PR's repository name)
//   node scripts/vault-memory.js tidy        the nightly tidy (scheduled task "Mako vault tidy")
//   node scripts/vault-memory.js check       did last night's tidy run and pass? (morning task)
//   node scripts/vault-memory.js recall <words...> --project <name> [--limit 10] [--no-log]
//                                             searches Mako/Shared and that project's folder only
//   node scripts/vault-memory.js sync        commit, pull and push Mako/ and the vault's own files
//                                             (the PC Blue edits on; scheduled task "Mako vault sync");
//                                             only text notes under Mako/ (never pictures, videos,
//                                             Mako/Briefs, Mako/Summaries or Mako/Topics.md) and the vault's own files;
//                                             Blue's private notes outside Mako/ are never committed
//   node scripts/vault-memory.js scan        list files under Mako/ (and the vault's own files) that
//                                             look like they hold a credential
//   Every command also takes --vault <folder> (else the set-up's config file) and --config <file>.
//
// Exit codes: 0 done · 1 failed (and Blue is told: a toast on Windows, and the next nightly report)
//             2 wrong use · 3 vault memory isn't set up on this PC (BLUE-CHECKLIST.md step 56)
//             4 (check only) couldn't check: the report isn't on this PC and the vault repository
//               couldn't be fetched for about 2 minutes (a PC that woke before its network was up);
//               the task toasts "couldn't check", not "missing or failed".

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('./lib/vault-memory-core');

// A replace ref (refs/replace/*, "git replace") makes git show one object in place of another, so
// the credential scan would read a clean stand-in while the push sends the real file (issue #895).
// Every git this script starts, the guards and the scan included, reads the objects themselves.
process.env.GIT_NO_REPLACE_OBJECTS = '1';

const REPO_ROOT = path.resolve(__dirname, '..');
const LOCK_NAME = 'mako-vault-memory.lock';
const STATUS_NAME = 'mako-vault-memory-status.json';
const LOCK_STALE_MS = 30 * 60 * 1000;
const LOCK_RETRIES = 15;
const LOCK_RETRY_MS = 2000;
const HARVEST_FIRST_DAYS = 2;
const HARVEST_MAX_PAGES = 5;
const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules']);

class UsageError extends Error {}
class NotSetUp extends Error {}

function defaultConfigPath(env = process.env, platform = process.platform) {
  if (env.MAKO_VAULT_MEMORY_CONFIG) return env.MAKO_VAULT_MEMORY_CONFIG;
  if (platform === 'win32') {
    if (!env.APPDATA) throw new NotSetUp('APPDATA is not set, so the vault memory config can\'t be found.');
    return path.join(env.APPDATA, 'command-center', 'vault-memory.json');
  }
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'command-center', 'vault-memory.json');
}

function loadConfig(opts, env) {
  const file = opts.config || defaultConfigPath(env);
  let config = {};
  if (fs.existsSync(file)) {
    try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '')); }
    catch (e) { throw new Error(`The vault memory config can't be read (${file}): ${e.message}`); }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`The vault memory config is not a JSON object (${file}).`);
  }
  const vault = opts.vault || config.vault;
  if (!vault) throw new NotSetUp('Vault memory is not set up on this PC (BLUE-CHECKLIST.md step 56). No note was written.');
  const harvestRepos = config.harvestRepos === undefined ? [] : config.harvestRepos;
  if (!Array.isArray(harvestRepos) || !harvestRepos.every((r) => typeof r === 'string' && REPO_RE.test(r))) {
    throw new Error(`"harvestRepos" in ${file} must be a list of "owner/name" repositories.`);
  }
  // Optional: the project folder a repository's notes go in, when it isn't the repository's name.
  const projects = config.projects === undefined ? {} : config.projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)
    || !Object.entries(projects).every(([r, p]) => REPO_RE.test(r) && core.isProject(p))) {
    throw new Error(`"projects" in ${file} must map "owner/name" repositories to project folder names.`);
  }
  return { vault: path.resolve(String(vault)), harvestRepos, projects };
}

function samePathOrInside(child, parent, platform = process.platform) {
  const norm = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const sep = platform === 'win32' ? '\\' : '/';
  const c = norm(child);
  const p = norm(parent.replace(/[\\/]+$/, ''));
  return c === p || c.startsWith(p + sep);
}

// The most of git's output one call reads. The listings the pull and push guards read grow with
// the number of commits and files waiting, and Node's own limit (1 MB) gave a bare "spawnSync git
// ENOBUFS" on a large range (issue #894). Past this limit the call still fails, with a reason that
// says so; the guard that asked then refuses, as before.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function git(vault, args, { timeout = 120000, allowFail = true, maxBuffer = GIT_MAX_BUFFER } = {}) {
  const r = spawnSync('git', ['-C', vault, ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  });
  const tooMuch = r.error && r.error.code === 'ENOBUFS'
    ? `git ${args[0]} printed more than the ${Math.round(maxBuffer / (1024 * 1024))} MB vault memory reads (too many commits or files waiting to check at once), so it was not read (ENOBUFS)`
    : null;
  const out = { status: r.error ? -1 : r.status, stdout: r.stdout || '', stderr: tooMuch || r.stderr || (r.error ? r.error.message : '') };
  if (!allowFail && out.status !== 0) throw new Error(`git ${args[0]} failed: ${firstLine(out.stderr || out.stdout)}`);
  return out;
}

function firstLine(text) {
  return core.cleanLine(String(text).split(/\r?\n/).find((l) => l.trim()) || '(no output)', 300);
}

// The operating system's own real path. On Windows this also expands 8.3 short names (such as
// the "RUNNER~1" folder in the CI runner's temp path), which git never prints, so the two
// compare as equal.
function realPath(p) {
  return fs.realpathSync.native(p);
}

// The vault must be a Git clone outside this public repository whose remote isn't this repository.
function assertVault(vault, { needRemote }) {
  if (!fs.existsSync(vault) || !fs.statSync(vault).isDirectory()) throw new Error(`The vault folder doesn't exist: ${vault}`);
  const real = realPath(vault);
  const repoReal = realPath(REPO_ROOT);
  if (samePathOrInside(real, repoReal)) throw new Error('Refused: the vault is inside the public Mako repository. Use the private vault clone.');
  const top = git(real, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) throw new Error(`The vault folder is not a Git clone: ${firstLine(top.stderr)}`);
  const topReal = realPath(top.stdout.trim());
  if (process.platform === 'win32' ? topReal.toLowerCase() !== real.toLowerCase() : topReal !== real) {
    throw new Error('The vault folder must be the top of its Git clone, not a folder inside one.');
  }
  // Every URL of every remote, fetch and push, counts (issue #744): a second remote, a second URL
  // or a push URL set apart from the fetch URL can point at the public repository too.
  const remotes = git(real, ['remote']);
  if (remotes.status !== 0) throw new Error(`The vault clone's remotes could not be listed: ${firstLine(remotes.stderr)}`);
  const names = remotes.stdout.split(/\r?\n/).map((n) => n.trim()).filter(Boolean);
  for (const name of names) {
    for (const extra of [[], ['--push']]) {
      const urls = git(real, ['remote', 'get-url', ...extra, '--all', name]);
      if (urls.status !== 0) throw new Error(`The URLs of the vault clone's remote "${core.cleanLine(name, 64)}" could not be read: ${firstLine(urls.stderr)}`);
      if (/agentcommandcenter/i.test(urls.stdout)) {
        throw new Error(`Refused: the vault's remote is the public Mako repository (remote "${core.cleanLine(name, 64)}"${extra.length ? ', its push URL' : ''}). The vault syncs only with the private vault repository; remove that remote or URL in the vault ("git remote -v" lists them).`);
      }
    }
  }
  if (needRemote && !names.includes('origin')) throw new Error('The vault clone has no "origin" remote to sync with (BLUE-CHECKLIST.md step 56).');
  return real;
}

// The one branch a push may update: the current branch's upstream, which must be a branch on
// "origin" (issues #744 and #823). The push names it, so no push.default, push refspec or tag
// setting in the vault's own Git config can send another branch or tag with it.
function pushTarget(vault) {
  const head = git(vault, ['symbolic-ref', '--quiet', 'HEAD']);
  if (head.status !== 0) throw Object.assign(new Error('git push refused: the vault is not on a branch. Run "git switch main" in the vault.'), { stage: 'push' });
  const ref = head.stdout.trim();
  const up = git(vault, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', ref]);
  if (up.status !== 0) throw Object.assign(new Error(`git push refused: the branch's upstream could not be read: ${firstLine(up.stderr)}`), { stage: 'push' });
  const [remote, remoteRef] = up.stdout.replace(/\r?\n$/, '').split('\0');
  if (!remoteRef) throw Object.assign(new Error('git push refused: the vault\'s branch has no upstream branch. Run "git push -u origin main" in the vault once (BLUE-CHECKLIST.md step 56).'), { stage: 'push' });
  if (remote !== 'origin' || !/^refs\/heads\/[^\s:]+$/.test(remoteRef)) {
    throw Object.assign(new Error(`git push refused: the vault's branch tracks "${core.cleanLine(`${remote} ${remoteRef}`, 120)}", not a branch on "origin". Run "git branch -u origin/main" in the vault.`), { stage: 'push' });
  }
  // Read as Git reads it (--type=bool), so a bare "mirror" line with no value counts as true.
  const mirror = git(vault, ['config', '--type=bool', '--get', 'remote.origin.mirror']);
  if (mirror.status !== 0 && mirror.status !== 1) throw Object.assign(new Error(`git push refused: remote.origin.mirror could not be read: ${firstLine(mirror.stderr)}`), { stage: 'push' });
  if (mirror.status === 0 && mirror.stdout.trim() === 'true') {
    throw Object.assign(new Error('git push refused: the vault\'s "origin" is set to mirror every branch and tag (remote.origin.mirror). Run "git config --unset remote.origin.mirror" in the vault.'), { stage: 'push' });
  }
  return remoteRef;
}

function gitDir(vault) {
  const r = git(vault, ['rev-parse', '--absolute-git-dir'], { allowFail: false });
  return r.stdout.trim();
}

function hostLabel(deps) {
  return (deps.hostname || os.hostname()).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || 'pc';
}

function listMarkdown(vault, sub) {
  const out = [];
  const root = sub ? path.join(vault, sub) : vault;
  if (!fs.existsSync(root)) return out;
  // A link anywhere on the way down could point outside Mako/ (to Blue's private notes, or
  // another project's folder), so it is refused visibly, never followed.
  let at = vault;
  for (const part of (sub ? sub.split('/') : [])) {
    at = path.join(at, part);
    if (fs.lstatSync(at).isSymbolicLink()) throw new Error(`Refused: ${sub} goes through a link (${part}), which vault memory never follows.`);
  }
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full); }
      else if (e.isFile() && e.name.endsWith('.md')) out.push({ path: path.relative(vault, full).split(path.sep).join('/'), full });
    }
  };
  walk(root);
  return out;
}

function readNotes(vault, sub) {
  return listMarkdown(vault, sub).map((f) => ({ path: f.path, text: fs.readFileSync(f.full, 'utf8') }));
}

function readTaskNotes(vault) {
  return taskFiles(vault).map((f) => ({ path: f.path, text: fs.readFileSync(f.full, 'utf8') }));
}

// Every folder on the way to a file the scripts write, and the file itself, must not be a link: a
// link that came in from the vault repository (Git checks out symbolic links where it may) could
// send a note or a state line out of Mako/, onto Blue's private notes or anywhere on the PC. So a
// link is refused visibly, never followed, before anything is created or written.
function refuseLinkedPath(vault, rel) {
  let at = vault;
  for (const part of rel.split('/')) {
    at = path.join(at, part);
    let st;
    try { st = fs.lstatSync(at); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (st.isSymbolicLink()) throw Object.assign(new Error(`Refused to write ${rel}: it goes through a link (${part}), which vault memory never follows. Remove the link from the vault repository.`), { stage: 'link' });
  }
}

// The vault path of the first link on rel's way (rel up to and including it), for messages: the
// link's own name, never the name of a file behind it (which may be outside Mako/).
function linkPathOn(vault, rel) {
  const parts = String(rel).split('/');
  for (let i = 1; i <= parts.length; i++) {
    const head = parts.slice(0, i).join('/');
    if (linkOnPath(vault, head) === parts[i - 1]) return head;
  }
  return null;
}

// The first part of rel (a folder on the way, or the file itself) that is a link on this PC, or
// null when there is none or the path isn't there yet.
function linkOnPath(vault, rel) {
  let at = vault;
  for (const part of String(rel).split('/')) {
    at = path.join(at, part);
    let st;
    try { st = fs.lstatSync(at); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
    if (st.isSymbolicLink()) return part;
  }
  return null;
}

// Read a vault file the scripts rely on (state, a report), refusing a link on the way as the
// writes do: a link could have the tidy or the check read a file outside Mako/ (#808).
function readVaultText(vault, rel) {
  const part = linkOnPath(vault, rel);
  if (part) throw Object.assign(new Error(`Refused to read ${rel}: it goes through a link (${part}), which vault memory never follows. Remove the link from the vault folder.`), { stage: 'link' });
  return fs.readFileSync(path.join(vault, ...rel.split('/')), 'utf8');
}

function writeVaultFile(vault, rel, text) {
  const full = path.join(vault, ...rel.split('/'));
  refuseLinkedPath(vault, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const old = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  if (old === text) return false;
  fs.writeFileSync(full, text, 'utf8');
  return true;
}

// A project's Memory.md, Decisions.md or Handoff.md is the tidy's to rebuild only while it is
// missing or still carries the tidy's own line (core.ROLLUP_MARK): a file Blue wrote there himself is
// left as it is (worker E's queue, 2026-12-25). Returns false when the file was left alone.
function writeRollup(vault, rel, text) {
  refuseLinkedPath(vault, rel);
  const full = path.join(vault, ...rel.split('/'));
  if (fs.existsSync(full) && !fs.readFileSync(full, 'utf8').includes(core.ROLLUP_MARK)) return false;
  writeVaultFile(vault, rel, text);
  return true;
}

function appendJsonl(vault, rel, entry) {
  const full = path.join(vault, ...rel.split('/'));
  refuseLinkedPath(vault, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.appendFileSync(full, JSON.stringify(entry) + '\n', 'utf8');
}

// The lines of each Mako/System/state/<prefix>*.jsonl file that no earlier night has reported. `base`
// maps a file name to how many of its lines were already reported; `counts` is the new map. Lines
// are counted, not timed, so a line pushed late from a PC that was offline is still reported once.
function readJsonl(vault, prefix, base = {}) {
  const dir = path.join(vault, ...core.STATE_DIR.split('/'));
  const entries = [];
  const bad = [];
  const counts = {};
  if (!fs.existsSync(dir)) return { entries, bad, counts };
  // A linked state folder is never listed: the names of files outside the vault would reach the
  // nightly report, which the sync carries to the vault repository.
  if (linkOnPath(vault, core.STATE_DIR)) { bad.push(`${core.STATE_DIR} goes through a link and was not read; remove the link from the vault folder`); return { entries, bad, counts }; }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.startsWith(prefix) || !name.endsWith('.jsonl')) continue;
    let text;
    try { text = readVaultText(vault, `${core.STATE_DIR}/${name}`); }
    catch (e) { if (e.stage !== 'link') throw e; bad.push(`${core.STATE_DIR}/${name} goes through a link and was not read; remove the link from the vault folder`); continue; }
    const lines = text.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    counts[name] = lines.length;
    const seen = Number.isInteger(base[name]) ? base[name] : 0;
    if (seen > lines.length) bad.push(`${core.STATE_DIR}/${name} is shorter than when it was last read; every line in it is reported again`);
    const from = seen > lines.length ? 0 : seen;
    lines.forEach((line, i) => {
      if (i < from || !line.trim()) return;
      let entry;
      try { entry = JSON.parse(line); } catch { entry = null; }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) bad.push(`${core.STATE_DIR}/${name} line ${i + 1}`);
      else entries.push({ ...entry, file: name });
    });
  }
  return { entries, bad, counts };
}

// Every byte of a file, in 4 MB pieces that overlap, through the credential patterns.
function fileSecrets(full) {
  const CHUNK = 4 * 1024 * 1024;
  const OVERLAP = 1024;
  const names = new Set();
  const buf = Buffer.alloc(CHUNK + OVERLAP);
  const fd = fs.openSync(full, 'r');
  try {
    let pos = 0;
    let carry = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, carry, CHUNK, pos);
      if (n <= 0) break;
      const len = carry + n;
      for (const name of core.findSecretsInBuffer(buf.subarray(0, len))) names.add(name);
      pos += n;
      carry = Math.min(OVERLAP, len);
      buf.copy(buf, 0, len - carry, len);
    }
  } finally {
    fs.closeSync(fd);
  }
  return [...names];
}

// Refuse while the vault has files with unresolved conflicts: "git add" would mark them resolved
// and commit their conflict markers. A rebase with --autostash exits 0 even when putting the
// uncommitted changes back conflicts, so this runs after every pull as well as before staging.
function refuseUnmerged(vault, when) {
  const u = git(vault, ['ls-files', '--unmerged', '-z']);
  if (u.status !== 0) throw Object.assign(new Error(`git could not check the vault for unresolved conflicts: ${firstLine(u.stderr)}`), { stage: 'pull' });
  const files = [...new Set(u.stdout.split('\0').filter(Boolean).map((e) => e.slice(e.indexOf('\t') + 1)))];
  if (!files.length) return;
  throw Object.assign(new Error(`${when}: ${files.length} file(s) in the vault have unresolved conflicts (${files.slice(0, 5).join(', ')}). Nothing was pushed, and nothing more is committed until they are fixed. In the vault, fix the conflict markers in those files, then run "git add" on them; if "git stash list" shows an autostash entry, run "git stash drop" once its changes are back (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'conflict' });
}

// Fetch, refuse incoming changes to the files only Blue changes by hand (core.isProtectedPath),
// then rebase onto exactly what was checked. A conflict is aborted, never forced.
function pullGuarded(vault) {
  // Unresolved conflicts first, as in commitPaths: a pop that conflicts keeps the stash entry too.
  refuseUnmerged(vault, 'Refused to pull');
  refuseStashLeft(vault);
  // The commits waiting to be pushed are checked before any rebase too: replaying a hand commit of a
  // private note or a picture, then the commit that untracked it, would overwrite the PC's newer
  // copy and then delete it (review run 14 on 2e29685). Refused here, nothing on the PC changes.
  refuseOutgoingUnsynced(vault, 'pull');
  const fetched = git(vault, ['fetch', '--quiet', 'origin']);
  if (fetched.status !== 0) throw Object.assign(new Error(`git pull failed (nothing was forced; any commit stays local): ${firstLine(fetched.stderr || fetched.stdout)}`), { stage: 'pull' });
  const upstream = upstreamOf(vault, 'pull');
  // Nothing new on the remote: no rebase, so its autostash never takes Blue's unsaved typing out of
  // an open note and puts it back (Mako main's test of 2026-12-23 saw that 7 times in one hour).
  const behind = git(vault, ['rev-list', '--count', `HEAD..${upstream}`]);
  if (behind.status !== 0) throw Object.assign(new Error(`git pull failed: the incoming commits could not be counted: ${firstLine(behind.stderr)}`), { stage: 'pull' });
  if (behind.stdout.trim() === '0') return false;
  const diff = git(vault, ['diff', '--no-renames', '--name-only', '-z', `HEAD...${upstream}`]);
  if (diff.status !== 0) throw Object.assign(new Error(`git pull failed: the incoming changes could not be listed: ${firstLine(diff.stderr)}`), { stage: 'pull' });
  const incoming = diff.stdout.split('\0').filter(Boolean);
  // An incoming link (or a submodule) could point a later write outside Mako/, so it is refused
  // before anything is pulled, like a file outside Mako/ (refuseLinkedPath guards the writes too).
  const raw = git(vault, ['diff', '--no-renames', '--raw', '-z', `HEAD...${upstream}`]);
  if (raw.status !== 0) throw Object.assign(new Error(`git pull failed: the incoming changes could not be listed: ${firstLine(raw.stderr)}`), { stage: 'pull' });
  const rawParts = raw.stdout.split('\0');
  const links = [];
  const deletedIn = new Set();
  for (let i = 0; i + 1 < rawParts.length; i += 2) {
    const meta = rawParts[i].replace(/^:/, '').split(' ');
    if (meta[1] === '120000' || meta[1] === '160000') links.push(rawParts[i + 1]);
    if (meta[4] === 'D') deletedIn.add(rawParts[i + 1]);
  }
  // An incoming removal of a file the sync never carries is how another clone takes one out of the
  // vault repository. It may come in once this clone's own HEAD no longer has the file either, so
  // the pull removes nothing on this PC.
  const head = git(vault, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']);
  if (head.status !== 0) throw Object.assign(new Error(`git pull failed: this clone's files could not be listed: ${firstLine(head.stderr)}`), { stage: 'pull' });
  const atHead = new Set(head.stdout.split('\0').filter(Boolean));
  const removalOk = (p) => deletedIn.has(p) && !atHead.has(p);
  if (links.length) {
    throw Object.assign(new Error(`Refused to pull: ${links.length} incoming change(s) add a link or a submodule (${links.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}), which could send a later write outside Mako/. Nothing was pulled. Remove them from the vault repository (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
  }
  // An incoming file outside Mako/ and the vault's own files would land on Blue's private notes:
  // they are ignored files to git, and a rebase overwrites an ignored file without a word. Such a
  // file never belongs in the vault repository (isSyncedPath), so the pull is refused.
  const outside = incoming.filter((p) => !isSyncedPath(p) && !removalOk(p));
  if (outside.length) {
    throw Object.assign(new Error(`Refused to pull: ${outside.length} incoming change(s) are outside Mako/ (${outside.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}), where only Blue's private notes are, so pulling could overwrite one. Nothing was pulled. Check those commits in the vault repository and remove the files there (docs/VAULT-MEMORY.md, "Who reads what").`), { stage: 'guard' });
  }
  // Under Mako/ too: a picture, a video or a brief that arrives would overwrite the PC's own copy,
  // which git ignores, so only the note types the sync carries may come in.
  const leftIn = incoming.filter((p) => !core.isSyncedFile(p) && !removalOk(p));
  if (leftIn.length) {
    throw Object.assign(new Error(`Refused to pull: ${leftIn.length} incoming change(s) are files the sync never carries (${leftIn.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}): not a note type, or Mako/Briefs, Mako/Summaries or Mako/Topics.md, which each PC writes for itself. Nothing was pulled. Remove them from the vault repository (docs/VAULT-MEMORY.md, "Who reads what").`), { stage: 'guard' });
  }
  // A file the upstream tree still holds but this clone's HEAD doesn't (taken out here by hand with
  // "git rm --cached", or never committed here) and that is on this PC: the rebase checks out the
  // upstream copy over it (an ignored file is overwritten without a word), then replays the commit
  // that took it out and deletes it. The PC's newer copy would be lost (final security check on
  // d7319d5), so the pull is refused. The message names no file: it may be a private note.
  const onlyUp = git(vault, ['diff', '--no-renames', '--name-only', '--diff-filter=D', '-z', upstream, 'HEAD']);
  if (onlyUp.status !== 0) throw Object.assign(new Error(`git pull failed: the files this clone took out could not be listed: ${firstLine(onlyUp.stderr)}`), { stage: 'pull' });
  const atRisk = onlyUp.stdout.split('\0').filter(Boolean).filter((f) => {
    try { fs.lstatSync(path.join(vault, ...f.split('/'))); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; }
  });
  if (atRisk.length) {
    throw Object.assign(new Error(`Refused to pull: ${atRisk.length} file(s) the vault repository still holds are only on this PC now (taken out of this clone, or never committed here), and pulling would overwrite this PC's copy and then delete it. Nothing was pulled or pushed. To see them, run "git diff --no-renames --name-only --diff-filter=D '@{u}' HEAD" in the vault. Move those files out of the vault folder, let one sync run, then move them back (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
  }
  // An incoming path that goes through a link already on this PC (a folder Blue or an app linked
  // by hand, never committed) would have the rebase write outside Mako/, so it is refused too.
  const viaLink = incoming.filter((p) => linkOnPath(vault, p));
  if (viaLink.length) {
    throw Object.assign(new Error(`Refused to pull: ${viaLink.length} incoming change(s) go through a link already in the vault folder on this PC (${viaLink.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}), so pulling could write outside Mako/. Nothing was pulled. Remove the link from the vault folder (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
  }
  // Last, once every other guard has passed on exactly these commits: the files only Blue changes
  // by hand. The way past it he is given rebases onto the commit checked here, never a new pull,
  // so nothing that arrives later skips the guards above (#808).
  const checked = upstream; // already a commit id (rev-parse of @{u} above), so later fetches don't move it
  const blocked = incoming.filter(core.isProtectedPath);
  if (blocked.length) {
    throw Object.assign(new Error(`Refused to pull: ${blocked.length} incoming change(s) touch files only Blue changes by hand (${blocked.slice(0, 5).join(', ')}). Nothing was pulled. Check those commits in the vault repository; if they are Blue's own, run "git rebase --autostash ${checked}" in the vault once by hand: it takes in exactly the commits every other guard just passed (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard', checked });
  }
  // An edit saved while the rebase runs can stop its autostash from going back: Git then exits 0,
  // leaves no file unmerged and keeps the other edit only in its stash, so the pull would report
  // success with that edit gone from its note (worker E's queue, 2026-12-24: 8 of 60 tries). A new
  // stash entry is how that shows, so it stops the sync as a conflict.
  const stashBefore = stashTip(vault);
  const rebase = git(vault, ['rebase', '--autostash', '--quiet', checked]);
  if (rebase.status !== 0) {
    const abort = git(vault, ['rebase', '--abort']);
    const left = abort.status === 0 ? '' : ` The rebase could not be aborted either (${firstLine(abort.stderr)}); run "git rebase --abort" in the vault.`;
    // A stash that can't be read here never hides the rebase's own error or the abort's advice.
    let stashed = '';
    try {
      const after = stashTip(vault);
      if (after !== stashBefore) { markStashLeft(vault, after); stashed = ` ${STASHED_NOTE}`; }
    } catch (e) { stashed = ` Whether an edit was left in Git's stash is unknown (${e.message}); run "git stash list" in the vault.`; }
    // To resolve it by hand, Blue rebases onto the same checked commit, never a fresh pull (#808).
    throw Object.assign(new Error(`git pull failed (nothing was forced; the commit stays local): ${firstLine(rebase.stderr || rebase.stdout)}.${left}${stashed} To resolve it by hand, run "git rebase --autostash ${checked}" in the vault (the commit every guard passed), keep the right side and finish with "git rebase --continue".`), { stage: stashed ? 'conflict' : 'pull', checked });
  }
  refuseUnmerged(vault, 'Pulled, but putting back the uncommitted changes conflicted (Git keeps them in its stash)');
  const after = stashTip(vault);
  if (after !== stashBefore) {
    // A marker that can't be written still stops this run as a conflict, never as a pull to retry.
    let unmarked = '';
    try { markStashLeft(vault, after); } catch (e) { unmarked = ` The stop could not be remembered for later runs (${e.message}), so check "git stash list" before the next sync.`; }
    throw Object.assign(new Error(`Pulled, but an edit not yet committed could not be put back in its note. ${STASHED_NOTE}${unmarked}`), { stage: 'conflict' });
  }
  return true;
}

const STASHED_NOTE = 'Git keeps that edit in its stash. Nothing was pushed, and every sync and note stops until it has left the stash: in the vault, run "git stash list", then "git stash pop" to put it back. If the pop refuses or shows a conflict, Git keeps the entry: merge the edit into its note by hand (fix any conflict markers, then "git add" the note), then run "git stash drop" on that entry, and the next sync goes on (docs/VAULT-MEMORY.md, "Guards").';
const STASH_LEFT_NAME = 'mako-vault-stash-left';

// The stash entry a pull left behind, kept in the clone's .git folder so the refusal lasts past the
// run that found it (review run 1 on PR #938): every later commit and pull refuses while that entry
// is still in Git's stash, and goes on once Blue has popped or dropped it.
function markStashLeft(vault, tip) {
  fs.writeFileSync(path.join(gitDir(vault), STASH_LEFT_NAME), `${tip}\n`);
}

function refuseStashLeft(vault) {
  const marker = path.join(gitDir(vault), STASH_LEFT_NAME);
  let tip;
  try { tip = fs.readFileSync(marker, 'utf8').trim(); } catch (e) { if (e.code === 'ENOENT') return; throw Object.assign(new Error(`Git's stash marker could not be read: ${e.message}`), { stage: 'conflict' }); }
  const list = git(vault, ['log', '-g', '--format=%H', 'refs/stash']);
  const entries = list.status === 0 ? list.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  // No stash at all: git log -g fails with "bad revision" (or prints nothing), and the entry is gone.
  const noStash = list.status !== 0 && !stashTip(vault);
  if (list.status !== 0 && !noStash) throw Object.assign(new Error(`Git's stash could not be listed: ${firstLine(list.stderr)}`), { stage: 'conflict' });
  if (entries.includes(tip)) throw Object.assign(new Error(`Refused to sync: an edit a pull left in Git's stash is not back in its note yet. ${STASHED_NOTE}`), { stage: 'conflict' });
  fs.rmSync(marker, { force: true });
}


// The commit refs/stash points at, or '' when there is none. A failed read refuses: an unknown
// stash can't show whether an edit was left there.
function stashTip(vault) {
  const r = git(vault, ['rev-parse', '-q', '--verify', 'refs/stash']);
  if (r.status === 0) return r.stdout.trim();
  if (r.status === 1 && !r.stderr.trim()) return '';
  throw Object.assign(new Error(`git pull failed: Git's stash could not be read: ${firstLine(r.stderr || r.stdout)}`), { stage: 'pull' });
}

// Refuse before anything is committed or pushed while the vault repository tracks a file the sync
// must never carry: one outside Mako/ (Blue's private notes, D-142), or under Mako/ a picture, a
// video or any other non-note type, or Mako/Briefs, Mako/Summaries and Mako/Topics.md. Cloud agents can read that
// repository, so a file tracked there by hand must not reach it with the next push.
function refuseTrackedUnsynced(vault) {
  const { files: tracked, reason } = trackedFiles(vault);
  if (tracked === null) throw Object.assign(new Error(`Refused to sync: the files the vault repository tracks could not be listed (${reason}), so whether it holds files outside Mako/ is unknown. Nothing was pushed.`), { stage: 'guard' });
  const outside = tracked.filter((f) => !isSyncedPath(f));
  if (outside.length) throw Object.assign(new Error(`Refused to sync, and nothing was pushed: ${outsideMessage(outside)}`), { stage: 'guard' });
  const left = tracked.filter((f) => !core.isSyncedFile(f));
  if (left.length) throw Object.assign(new Error(`Refused to sync, and nothing was pushed: ${leftOutMessage(left)}`), { stage: 'guard' });
}

// The commits a push would send (those the upstream branch doesn't have) must not touch a file the
// sync never carries, even one added and then removed again (a merge's own changes included), must
// add no link or submodule, and must hold no credential: a commit made by hand in the vault never
// went through the scan, so every version of a file the outgoing commits add or change is scanned.
function refuseOutgoingUnsynced(vault, stage = 'push') {
  const upstream = upstreamOf(vault, stage);
  const range = `${upstream}..HEAD`;
  // Deletions don't count: removing a file the sync never carries (the fix the messages give) must
  // be pushable, and a file added and removed again is still caught by the commit that added it.
  const r = git(vault, ['log', '--root', '--format=', '--name-only', '--no-renames', '--diff-filter=d', '--diff-merges=first-parent', '-z', range]);
  if (r.status !== 0) throw Object.assign(new Error(`git push refused: the commits to push could not be listed: ${firstLine(r.stderr)}`), { stage: 'push' });
  const files = [...new Set(r.stdout.split(/[\0\n]/).filter(Boolean))];
  const bad = files.filter((f) => !core.isSyncedFile(f));
  if (bad.length) {
    throw Object.assign(new Error(`Refused to push: the commits waiting to go to the vault repository touch ${bad.length} file(s) the sync never carries. Nothing was pushed. To see them, run "git log --name-only @{u}..HEAD" in the vault; undo those commits with "git reset --soft @{u}" (the files stay on this PC), then let the next sync commit the notes again (docs/VAULT-MEMORY.md, "Who reads what").`), { stage: 'guard' });
  }
  const raw = git(vault, ['diff', '--no-renames', '--raw', '-z', upstream, 'HEAD']);
  if (raw.status !== 0) throw Object.assign(new Error(`git push refused: the changes to push could not be listed: ${firstLine(raw.stderr)}`), { stage: 'push' });
  const parts = raw.stdout.split('\0');
  let links = 0;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^:/, '').split(' ');
    if (meta[1] === '120000' || meta[1] === '160000') links++;
  }
  if (links) throw Object.assign(new Error(`Refused to push: the commits waiting to go to the vault repository add ${links} link(s) or submodule(s), which vault memory never carries. Nothing was pushed. Undo those commits with "git reset --soft @{u}" in the vault and remove the links (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
  // Every version of a file that an outgoing commit adds or changes is scanned, not only the file as
  // it stands at HEAD: a credential one commit added and a later one cleaned would still be pushed
  // in the earlier commit (issue #814). Each blob is read once, whichever commits hold it.
  const log = git(vault, ['log', '--root', '--format=', '--raw', '--no-abbrev', '--no-renames', '--diff-filter=d', '--diff-merges=first-parent', '-z', range]);
  if (log.status !== 0) throw Object.assign(new Error(`git push refused: the commits to push could not be listed for the credential scan: ${firstLine(log.stderr)}`), { stage: 'push' });
  const { blobs } = outgoingBlobs(log.stdout);
  // Every file the commits touch, and every entry the listing gives, must have come through the
  // parse, or the scan would pass a version unread.
  const unread = unscannedFiles(files, log.stdout);
  if (unread.length) throw Object.assign(new Error(`git push refused: ${unread.length} file(s) in the commits to push could not be read for the credential scan (${unread.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}). Nothing was pushed. Undo those commits with "git reset --soft @{u}" in the vault (the files stay on this PC) and let the next sync commit the notes again (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'push' });
  // One "git cat-file --batch" reads every blob, however many unpushed commits there are (an
  // offline PC's own sync commits pile up in the range too).
  for (const { file, data } of readBlobs(vault, blobs)) {
    const hits = core.findSecretsInBuffer(data);
    if (hits.length) throw Object.assign(new Error(`Refused to push ${file}: a commit waiting to go to the vault repository holds what looks like a credential (${hits.join(', ')}), even if a later commit removed it. Nothing was pushed. First undo the commits with "git reset --soft @{u}" in the vault (the file stays on this PC), then remove the credential from the file if it is still there.`), { stage: 'secret' });
  }
}

// The blobs that "git log --raw -z" lists as added or changed, each once, with the first path that
// holds it; every path whose entry parsed (a blob, or a submodule, mode 160000, which names a commit,
// not a blob, and is refused above anyway); and the paths of entries that didn't parse.
function outgoingBlobs(stdout) {
  const parts = stdout.split('\0');
  const seen = new Map();
  const paths = new Set();
  const malformed = [];
  for (let i = 0; i < parts.length; i++) {
    const meta = parts[i].replace(/^\s+/, '');
    if (!meta.startsWith(':')) continue;
    const file = parts[++i] || '';
    const [, mode, , blob] = meta.slice(1).split(' ');
    if (mode === '160000') { paths.add(file); continue; }
    if (!file || !/^[0-9a-f]{40,64}$/.test(blob || '') || /^0+$/.test(blob)) { malformed.push(file || meta); continue; }
    paths.add(file);
    if (!seen.has(blob)) seen.set(blob, file);
  }
  return { blobs: [...seen].map(([blob, file]) => ({ blob, file })), paths, malformed };
}

// Every blob's bytes through one "git cat-file --batch" run. Any blob it can't give whole (missing,
// not a blob, cut short, or past the 512 MB the run may return) refuses the push.
function readBlobs(vault, blobs) {
  if (!blobs.length) return [];
  const got = spawnSync('git', ['-C', vault, 'cat-file', '--batch'], { input: blobs.map((b) => b.blob).join('\n') + '\n', windowsHide: true, timeout: 300000, maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const refuse = (why) => Object.assign(new Error(`git push refused: the commits to push could not be read for the credential scan (${why}). Nothing was pushed.`), { stage: 'push' });
  if (got.status !== 0 || !Buffer.isBuffer(got.stdout)) throw refuse(firstLine(String(got.stderr || got.error || `git exited ${got.status}`)));
  const out = got.stdout;
  const read = [];
  let pos = 0;
  for (const { blob, file } of blobs) {
    const nl = out.indexOf(0x0a, pos);
    if (nl < 0) throw refuse(`${core.cleanLine(file, 80)}: no answer`);
    const head = out.subarray(pos, nl).toString('latin1');
    const m = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(head);
    if (!m || m[1] !== blob) throw refuse(`${core.cleanLine(file, 80)}: ${core.cleanLine(head, 80)}`);
    const size = Number(m[2]);
    const start = nl + 1;
    if (start + size + 1 > out.length || out[start + size] !== 0x0a) throw refuse(`${core.cleanLine(file, 80)}: cut short`);
    read.push({ file, data: out.subarray(start, start + size) });
    pos = start + size + 1;
  }
  return read;
}

// The files the credential scan would leave unread: an entry the listing gives that didn't parse, or
// a file the --name-only listing names that the --raw listing doesn't.
function unscannedFiles(files, rawLog) {
  const { paths, malformed } = outgoingBlobs(rawLog);
  return [...new Set([...malformed, ...files.filter((f) => !paths.has(f))])];
}

// The upstream branch's commit. With none, nothing is pulled or pushed, and the message says so the
// same way whichever step found it (issue #814, item 3).
function upstreamOf(vault, stage) {
  const up = git(vault, ['rev-parse', '--verify', '--quiet', '@{u}']);
  if (up.status !== 0) throw Object.assign(new Error('Nothing was pulled or pushed: the vault\'s branch has no upstream branch. Run "git push -u origin main" in the vault once (BLUE-CHECKLIST.md step 56).'), { stage });
  return up.stdout.trim();
}

// Commit only the synced files under the given vault paths, then pull (rebase) and push. A
// credential in any of them refuses the commit; a conflict is aborted, never forced. Every guard runs
// before anything is sent, so a refusal leaves the vault repository as it was.
function syncPaths(vault, rels, message) {
  const result = { ...commitPaths(vault, rels, message), pushed: false, pulled: false };
  result.pulled = pullGuarded(vault);
  refuseOutgoingUnsynced(vault);
  // Only HEAD, to its upstream branch on origin: exactly the commits the checks above read.
  const target = pushTarget(vault);
  const push = git(vault, ['-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no', 'push', '--quiet', '--no-follow-tags', '--recurse-submodules=no', 'origin', `HEAD:${target}`]);
  if (push.status !== 0) throw Object.assign(new Error(`git push failed (the commit stays local until the next sync): ${firstLine(push.stderr || push.stdout)}`), { stage: 'push' });
  result.pushed = true;
  return result;
}

// syncPaths' guards and commit, with no pull or push: `note` commits Blue's own edits with it before
// it pulls, so the pull's autostash never holds them (worker E's queue, 2026-12-24).
function commitPaths(vault, rels, message) {
  // Unresolved conflicts first: after a pop that conflicts, Git keeps the stash entry too, and the
  // conflict's own advice (fix the markers, "git add", "git stash drop") is the one to show.
  refuseUnmerged(vault, 'Refused to sync');
  refuseStashLeft(vault);
  refuseTrackedUnsynced(vault);
  // A hand commit waiting to be pushed is refused before the sync commits anything of its own, so a
  // refusal leaves HEAD where it was (pullGuarded and the push check it again after the commit).
  refuseOutgoingUnsynced(vault);
  // Where the push will go is checked before anything is committed or pulled, so a branch that
  // tracks another remote, or a mirroring origin, leaves the vault exactly as it was.
  pushTarget(vault);
  // No paths means nothing to commit (a bare "--" would mean the whole vault): only pull and push.
  const tokens = rels.length ? git(vault, ['status', '--porcelain', '-z', '-uall', '--', ...rels], { allowFail: false }).stdout.split('\0') : [];
  const changed = [];
  const deleted = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length < 4) continue;
    changed.push(t.slice(3));
    if (/D/.test(t.slice(0, 2))) deleted.push(t.slice(3));
    // A rename or copy: the next entry is its old path, which the commit must carry too.
    if (/[RC]/.test(t.slice(0, 2)) && i + 1 < tokens.length) { i++; changed.push(tokens[i]); if (/R/.test(t.slice(0, 2))) deleted.push(tokens[i]); }
  }
  const keep = [...new Set(changed.filter((f) => core.isSyncedFile(f)))];
  const leftOut = [...new Set(changed.filter((f) => !core.isSyncedFile(f)))].length;
  // Renaming or moving the Mako folder removes every synced file at once and would push that as
  // success; more than half of them gone in one sync is refused for Blue to confirm by hand.
  const gone = deleted.filter((f) => core.isSyncedFile(f));
  if (gone.length >= 2) {
    // A listing that fails refuses with git's reason (issue #913): counting it as 0 synced files
    // would refuse with the wrong one ("would remove N of the 0 synced files").
    const listing = trackedFiles(vault);
    if (listing.files === null) throw Object.assign(new Error(`Refused to sync: the files the vault repository tracks could not be listed (${listing.reason}), so whether this sync removes most of the synced files is unknown. Nothing was committed or pushed.`), { stage: 'guard' });
    const tracked = listing.files.filter((f) => core.isSyncedFile(f)).length;
    if (gone.length * 2 > tracked) {
      throw Object.assign(new Error(`Refused to sync: it would remove ${gone.length} of the ${tracked} synced files (was the Mako folder renamed or moved?). Nothing was committed or pushed. If you meant to remove them, run "git add -A Mako; git commit -m 'Remove notes'" in the vault once, and the next sync pushes it (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
    }
  }
  // A link already in Mako/ (made by hand or by an app, never committed yet) is refused before
  // anything is scanned or staged: git would commit it as a link, and the scan would follow it (#808).
  const linked = keep.filter((rel) => linkOnPath(vault, rel));
  if (linked.length) {
    // The count and each link's own path only: a file behind a link is named nowhere (#808's follow-up).
    const links = [...new Set(linked.map((rel) => linkPathOn(vault, rel)))];
    throw Object.assign(new Error(`Refused to sync: ${linked.length} changed file(s) are or go through ${links.length} link(s) (${links.slice(0, 5).map((f) => core.cleanLine(f, 80)).join(', ')}), which vault memory never carries. Nothing was committed or pushed. Remove the link from the vault folder (docs/VAULT-MEMORY.md, "Guards").`), { stage: 'guard' });
  }
  for (const rel of keep) {
    const full = path.join(vault, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const hits = fileSecrets(full);
    if (hits.length) throw Object.assign(new Error(`Refused to commit ${rel}: it looks like it holds a credential (${hits.join(', ')}). Remove it from the file.`), { stage: 'secret' });
  }
  const result = { committed: false, leftOut };
  if (keep.length) {
    // The files are named one by one (never the folders, which would take every file in them),
    // through standard input so a long list fits on Windows, and literally, so no name is a pattern.
    const list = keep.join('\0') + '\0';
    const add = spawnSync('git', ['-C', vault, '--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: list, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (add.status !== 0) throw Object.assign(new Error(`git add failed: ${firstLine(add.stderr || add.stdout)}`), { stage: 'commit' });
    const staged = git(vault, ['diff', '--cached', '--quiet']);
    if (staged.status === 1) {
      const id = git(vault, ['config', 'user.email']).stdout.trim() ? [] : ['-c', 'user.name=Mako vault memory', '-c', 'user.email=vault-memory@mako.invalid'];
      const c = spawnSync('git', ['-C', vault, '--literal-pathspecs', ...id, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: list, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      if (c.status !== 0) throw Object.assign(new Error(`git commit failed: ${firstLine(c.stderr || c.stdout)}`), { stage: 'commit' });
      result.committed = true;
    }
  }
  return result;
}

// A Windows toast with fixed text (never a path, a title or vault text). Elsewhere: stderr only.
function notify(kind, deps) {
  if (deps.notify) return deps.notify(kind);
  if (process.platform !== 'win32') return;
  const script = path.join(__dirname, 'vault-memory-toast.ps1');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Kind', kind], { windowsHide: true, timeout: 30000, encoding: 'utf8' });
  if (r.status !== 0) process.stderr.write(`The failure toast could not be shown: ${firstLine(r.stderr || (r.error && r.error.message) || '')}\n`);
}

function parseArgs(argv) {
  const opts = { _: [], decisions: [], next: [], supersedes: [], sources: [] };
  const repeat = { '--decision': 'decisions', '--next': 'next', '--supersedes': 'supersedes', '--source': 'sources' };
  const single = { '--project': 'project', '--title': 'title', '--pr': 'pr', '--task': 'task', '--outcome': 'outcome', '--agent': 'agent', '--branch': 'branch', '--status': 'status', '--json': 'json', '--vault': 'vault', '--config': 'config', '--limit': 'limit', '--date': 'date' };
  const flags = { '--no-sync': 'noSync', '--no-log': 'noLog' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags[a]) { opts[flags[a]] = true; continue; }
    if (repeat[a] || single[a]) {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value.`);
      const v = argv[++i];
      if (repeat[a]) opts[repeat[a]].push(v); else opts[single[a]] = v;
      continue;
    }
    if (a.startsWith('--')) throw new UsageError(`Unknown option: ${a}`);
    opts._.push(a);
  }
  return opts;
}

function noteInput(opts) {
  if (!opts.json) return opts;
  let j;
  try { j = JSON.parse(fs.readFileSync(opts.json, 'utf8').replace(/^\ufeff/, '')); }
  catch (e) { throw new UsageError(`--json: ${e.message}`); }
  const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  return {
    ...opts,
    project: j.project ?? opts.project, title: j.title ?? opts.title, pr: j.pr ?? opts.pr, task: j.task ?? opts.task, outcome: j.outcome ?? opts.outcome,
    agent: j.agent ?? opts.agent, branch: j.branch ?? opts.branch, status: j.status ?? opts.status,
    decisions: [...opts.decisions, ...arr(j.decisions)], next: [...opts.next, ...arr(j.next)],
    supersedes: [...opts.supersedes, ...arr(j.supersedes)], sources: [...opts.sources, ...arr(j.sources)],
  };
}

// The project folders under Mako/Projects/ (a folder whose name isn't a valid project is reported
// by the tidy, never read as one).
function listProjects(vault) {
  const dir = path.join(vault, ...core.PROJECTS_DIR.split('/'));
  if (!fs.existsSync(dir)) return { projects: [], bad: [], linked: [] };
  const projects = [];
  const bad = [];
  const linked = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.isSymbolicLink()) { linked.push(e.name); continue; }
    if (!e.isDirectory()) continue;
    (core.isProject(e.name) ? projects : bad).push(e.name);
  }
  return { projects, bad, linked };
}

// Every task note, in every project's Tasks folder.
function taskFiles(vault) {
  return listProjects(vault).projects.flatMap((p) => listMarkdown(vault, core.tasksDir(p)).map((f) => ({ ...f, project: p })));
}

function findByKey(vault, key) {
  for (const f of taskFiles(vault)) {
    const n = core.parseNote(fs.readFileSync(f.full, 'utf8'));
    if (n.fields['mako-task'] === key) return { ...f, source: n.fields.source };
  }
  return null;
}

// Every way a task note can fail, apart from wrong use (exit 2) and no set-up (exit 3), toasts;
// once the vault is known to be usable it also logs a line the next nightly report shows.
async function cmdNote(opts, deps) {
  let vault;
  let config;
  try {
    config = loadConfig(opts, deps.env);
    vault = assertVault(config.vault, { needRemote: !opts.noSync });
  } catch (e) {
    if (!(e instanceof NotSetUp) && !(e instanceof UsageError)) notify('note-failed', deps);
    throw e;
  }
  const input = noteInput(opts);
  const failFile = `${core.STATE_DIR}/note-failures-${hostLabel(deps)}.jsonl`;
  const fail = (stage, message, key) => {
    try { appendJsonl(vault, failFile, { at: deps.now().toISOString(), stage, key: key || null, message: core.cleanLine(message, 300) }); }
    catch (e) { deps.err(`vault-memory: the failure could not be logged in the vault either: ${e.message}\n`); }
    notify('note-failed', deps);
  };
  let built;
  try {
    // A PR note with no --project goes where the tidy puts that repository's notes: the config's
    // `projects` map, else the repository's name (docs/VAULT-MEMORY.md, "The vault's layout").
    const pr = !input.project && input.pr ? core.parsePrUrl(input.pr) : null;
    const project = input.project || (pr && config.projects[pr.repo]) || undefined;
    built = core.buildNoteData({ ...input, project, date: input.date || core.localDate(deps.now()), source: 'agent' });
  } catch (e) {
    if (e.code === 'SECRET') { fail('refused-secret', 'the note looked like it held a credential; nothing was written'); throw e; }
    throw new UsageError(e.message);
  }
  try {
    return await withLockAsync(vault, deps, async () => {
      // Pull first, so a note the tidy already wrote for this task is found and replaced. Blue's own
      // edits are committed before it (every note under Mako/, with sync's guards), so the pull's
      // autostash never holds them; an edit left in Git's stash all the same stops the note as a
      // conflict, never as a pull to retry below (worker E's queue, 2026-12-24).
      if (!opts.noSync) {
        // A commit refused (a credential, a guard) is reported and the pull still runs: its own
        // stash check then stops the note if an uncommitted edit is left in the stash.
        // Only notes under Mako/: the vault's own files (AGENTS.md, CLAUDE.md, .gitignore) are Blue's
        // to commit by hand or with the sync on his PC (review run 1 on PR #938).
        try { commitPaths(vault, syncedPaths(vault).filter((rel) => rel === core.MAKO_DIR), `Vault edits on ${hostLabel(deps)} before a task note`); }
        catch (e) {
          if (e.stage === 'conflict') throw e;
          deps.err(`vault-memory: Blue's edits could not be committed before the pull: ${e.message}\n`);
        }
        try { pullGuarded(vault); }
        catch (e) {
          if (e.stage === 'conflict') throw e;
          deps.err(`vault-memory: the pull before writing failed; the sync below tries again: ${e.message}\n`);
        }
      }
      const existing = findByKey(vault, built.data.key);
      if (existing && existing.project !== built.data.project) {
        throw Object.assign(new Error(`This task's note is in project "${existing.project}" (${existing.path}); give --project ${existing.project}, or move the note there first. Nothing was written.`), { stage: 'write' });
      }
      const rel = existing ? existing.path : built.path;
      if (!existing && fs.existsSync(path.join(vault, ...rel.split('/')))) {
        throw Object.assign(new Error(`Another task's note is already at ${rel}; nothing was written. Give this task a different --title.`), { stage: 'write' });
      }
      const changed = writeVaultFile(vault, rel, built.text);
      deps.out(`${changed ? (existing ? 'updated' : 'written') : 'unchanged'}: ${rel}\n`);
      if (opts.noSync) return 0;
      try {
        const paths = [rel];
        if (fs.existsSync(path.join(vault, failFile))) paths.push(failFile);
        syncPaths(vault, paths, `Task note: ${built.data.key}`);
      } catch (e) {
        throw Object.assign(new Error(`The note is saved in the vault folder but did not sync: ${e.message}`), { stage: e.stage || 'sync' });
      }
      deps.out('synced with the vault repository\n');
      return 0;
    });
  } catch (e) {
    fail(e.stage || 'note', e.message, built.data.key);
    throw e;
  }
}

async function fetchMergedPrs(repo, since, deps) {
  const out = [];
  for (let page = 1; page <= HARVEST_MAX_PAGES; page++) {
    const url = `https://api.github.com/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`;
    const res = await deps.fetch(url, { headers: { 'User-Agent': 'mako-vault-memory', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30000) });
    if (res.status !== 200) throw new Error(`GitHub answered ${res.status} for ${repo}'s pull requests`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error(`GitHub's answer for ${repo} was not a list`);
    for (const pr of list) if (pr && pr.merged_at && pr.merged_at >= since) out.push(pr);
    if (list.length < 100 || list.some((pr) => pr && pr.updated_at < since)) return out;
  }
  throw new Error(`more than ${HARVEST_MAX_PAGES * 100} closed pull requests in ${repo} since ${since}; harvest stopped (raise the page cap)`);
}

function readStatus(vault) {
  const file = path.join(gitDir(vault), STATUS_NAME);
  if (!fs.existsSync(file)) return null;
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { s = null; }
  return s && typeof s === 'object' && !Array.isArray(s) ? s : { result: 'unreadable' };
}

function isObject(v) { return Boolean(v) && typeof v === 'object' && !Array.isArray(v); }
function strings(v) { return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; }

// State in Mako/System/state/tidy.json: `harvestCursors` (newest merge seen, per repository, or the
// oldest merge whose note failed, so it is retried), `harvestStarts` (the first harvest's start, per
// repository, kept until that repository has a cursor), and two
// records of what the nightly reports have shown: `base` (before tonight) and `seen` (after it).
// A re-run the same night starts again from `base`, so it writes the same report.
const EMPTY_SEEN = () => ({ missing: [], prs: [], logs: {} });
function seenRecord(v) {
  if (!isObject(v)) return EMPTY_SEEN();
  const logs = {};
  if (isObject(v.logs)) for (const [k, n] of Object.entries(v.logs)) if (Number.isInteger(n) && n >= 0) logs[k] = n;
  return { missing: strings(v.missing).filter(core.isDate), prs: strings(v.prs).filter(core.isKey), logs };
}

async function cmdTidy(opts, deps) {
  const config = loadConfig(opts, deps.env);
  const vault = assertVault(config.vault, { needRemote: true });
  const now = deps.now();
  const today = core.localDate(now);
  const statusFile = path.join(gitDir(vault), STATUS_NAME);
  let report;
  await withLockAsync(vault, deps, async () => {
    const failures = [];
    const problem = (text) => { if (!failures.includes(text)) failures.push(text); };
    // An edit left in Git's stash stops the tidy's own sync too (review run 1 on PR #938); its
    // report still says so.
    let stashConflict = false;
    try { pullGuarded(vault); } catch (e) { problem(e.message); if (e.stage === 'conflict') stashConflict = true; }

    const stateFull = path.join(vault, ...core.TIDY_STATE_FILE.split('/'));
    let state = {};
    if (fs.existsSync(stateFull)) {
      try { state = JSON.parse(readVaultText(vault, core.TIDY_STATE_FILE)); }
      catch (e) {
        // A linked state file stops the tidy here, before any harvest or write: its own write
        // would be refused at the end anyway. This PC's status says so for the morning check.
        if (e.stage === 'link') {
          problem(e.message);
          fs.writeFileSync(statusFile, JSON.stringify({ night: today, lastRunAt: now.toISOString(), result: 'failed', pushed: false, failures }, null, 2));
          throw e;
        }
        state = null;
      }
      if (!isObject(state)) { state = {}; problem(`${core.TIDY_STATE_FILE} was unreadable and was reset.`); }
    }
    const local = readStatus(vault) || {};
    if (local.result === 'unreadable') problem(`This PC's tidy status file (${STATUS_NAME} in the vault's .git folder) was unreadable.`);
    const sameNight = state.lastNight === today;
    const base = seenRecord(sameNight ? state.base : state.seen);
    const seen = { missing: [...base.missing], prs: [...base.prs], logs: { ...base.logs } };
    const knownProblems = [];

    // Capture: one note per pull request merged in the configured repositories. Each repository
    // keeps its own cursor, moved only when its harvest succeeds.
    const harvested = [];
    const cursors = isObject(state.harvestCursors) ? { ...state.harvestCursors } : {};
    // A repository with no cursor yet keeps its first harvest's start until a harvest sets one, so
    // failed or empty first nights never move the start forward past merges not yet harvested.
    const starts = isObject(state.harvestStarts) ? { ...state.harvestStarts } : {};
    let known;
    try { known = new Set(core.indexNotes(readTaskNotes(vault)).notes.map((n) => n.key)); }
    catch (e) {
      // Without every note's key the harvest could write a second note for a task, so it waits.
      problem(`The task notes could not all be read, so tonight's harvest was skipped: ${core.cleanLine(e.message, 200)}`);
      known = null;
    }
    for (const repo of (known ? config.harvestRepos : [])) {
      const project = config.projects[repo] || repo.split('/')[1];
      const cursor = typeof cursors[repo] === 'string' && !Number.isNaN(Date.parse(cursors[repo])) ? cursors[repo] : null;
      if (!cursor && !(typeof starts[repo] === 'string' && !Number.isNaN(Date.parse(starts[repo])))) {
        starts[repo] = new Date(now.getTime() - HARVEST_FIRST_DAYS * 24 * 3600 * 1000).toISOString();
      }
      const since = cursor ? new Date(Date.parse(cursor) - 24 * 3600 * 1000).toISOString() : starts[repo];
      let prs;
      try { prs = await fetchMergedPrs(repo, since, deps); }
      catch (e) { problem(`Harvest of ${repo}'s merged pull requests failed: ${core.cleanLine(e.message, 300)}`); continue; }
      let newest = cursor;
      // The oldest merge whose note failed holds the cursor, so the next harvest looks back far
      // enough to retry it (and report it) until its note is written.
      let held = null;
      for (const pr of prs.sort((a, b) => (a.merged_at < b.merged_at ? -1 : 1))) {
        const key = `pr:${repo}#${pr.number}`;
        if (!newest || pr.merged_at > newest) newest = pr.merged_at;
        if (known.has(key)) continue;
        try {
          const built = core.buildNoteData({
            title: pr.title || `${repo}#${pr.number}`, pr: `https://github.com/${repo}/pull/${pr.number}`,
            project, date: core.localDate(new Date(pr.merged_at)), status: 'merged', source: 'harvest',
            agent: pr.user && pr.user.login, branch: pr.head && pr.head.ref, outcome: core.prSummary(pr.body),
          });
          if (fs.existsSync(path.join(vault, ...built.path.split('/')))) throw new Error(`another task's note is already at ${built.path}`);
          writeVaultFile(vault, built.path, built.text);
          known.add(key);
          harvested.push({ path: built.path, title: built.data.title });
        } catch (e) {
          if (!held || pr.merged_at < held) held = pr.merged_at;
          const text = `${repo}#${pr.number} was not written: ${core.cleanLine(e.message, 200)}`;
          if (base.prs.includes(key)) knownProblems.push(text);
          else { problem(text); if (!seen.prs.includes(key)) seen.prs.push(key); }
        }
      }
      if (held) cursors[repo] = held;
      else if (newest) cursors[repo] = newest;
      if (cursors[repo]) delete starts[repo];
    }

    // Consolidate: rebuild each project's rollups from its own task notes only.
    const { projects, bad: badProjects } = listProjects(vault);
    for (const b of badProjects) problem(`${core.PROJECTS_DIR}/${core.cleanLine(b, 80)} is not a valid project folder name, so its notes were not read.`);
    for (const l of listProjects(vault).linked) problem(`${core.PROJECTS_DIR}/${core.cleanLine(l, 80)} is a link, which vault memory never follows, so its notes were not read.`);
    // One project's unreadable folder (a link inside it, say) is a problem in tonight's report, never
    // a night with no report.
    const perProject = [];
    for (const p of projects) {
      try { perProject.push({ project: p, idx: core.indexNotes(readNotes(vault, core.tasksDir(p))) }); }
      catch (e) { problem(`${core.projectDir(p)}'s notes could not be read: ${core.cleanLine(e.message, 200)}`); }
    }
    const idx = { notes: perProject.flatMap((x) => x.idx.notes), problems: perProject.flatMap((x) => x.idx.problems) };
    for (const { project, idx: pi } of perProject) {
      for (const n of pi.notes) {
        const field = core.parseNote(fs.readFileSync(path.join(vault, ...n.path.split('/')), 'utf8')).fields.project;
        if (field !== project) idx.problems.push(`${n.path}: its "project" field (${core.cleanLine(field || 'none', 64)}) is not the folder it is in (${project})`);
      }
    }
    // Agents can read the vault repository (BLUE-CHECKLIST.md step 56 part D), so it must hold
    // nothing but Mako/ and the vault's own files: Blue's private notes stay outside it (D-142).
    const { files: outside, reason: outsideReason } = trackedOutside(vault);
    if (outside === null) problem(`The files the vault repository tracks could not be listed (${outsideReason}), so whether it holds files outside Mako/ is unknown.`);
    else if (outside.length) problem(outsideMessage(outside));
    const nightly = readNotes(vault, core.NIGHTLY_DIR).map((f) => ({ path: f.path, fields: core.parseNote(f.text).fields }))
      .filter((n) => core.isDate(n.fields['mako-nightly']));
    const nightlyDates = nightly.map((n) => n.fields['mako-nightly']);
    const firstNight = core.isDate(state.firstNight) ? state.firstNight : today;
    const missing = core.missingNights({ today, firstNight, nightlyDates });
    for (const d of missing) {
      if (base.missing.includes(d)) continue;
      problem(`No nightly report for ${d}: the tidy didn't run or didn't finish that night.`);
      if (!seen.missing.includes(d)) seen.missing.push(d);
    }
    const knownGaps = missing.filter((d) => base.missing.includes(d));

    const misses = readJsonl(vault, 'recall-misses-', base.logs);
    const noteFails = readJsonl(vault, 'note-failures-', base.logs);
    Object.assign(seen.logs, misses.counts, noteFails.counts);
    for (const f of noteFails.entries) {
      problem(`A task note failed on ${f.file.replace(/^note-failures-|\.jsonl$/g, '')} at ${core.cleanLine(f.at, 40)} (${core.cleanLine(f.stage, 40)}${f.key ? `, ${core.cleanLine(f.key, 140)}` : ''}): ${core.cleanLine(f.message, 300)}`);
    }
    for (const b of [...misses.bad, ...noteFails.bad]) problem(`Unreadable log line: ${b}`);
    if (local.result === 'failed' && local.night && local.night !== today && local.pushed === false) {
      problem(`The ${local.night} tidy's push failed; tonight's push carries it if it succeeds.`);
    }

    const lastNights = [];
    for (let i = 3; i >= 1; i--) {
      const d = core.addDays(today, -i);
      if (d < firstNight) continue;
      const n = nightly.find((x) => x.fields['mako-nightly'] === d);
      lastNights.push({ date: d, result: n ? String(n.fields.result || 'unknown') : 'missing' });
    }

    // A re-run the same night keeps the night's earlier harvest in its report.
    if (sameNight && Array.isArray(state.harvestedTonight)) {
      const have = new Set(harvested.map((h) => h.path));
      for (const h of state.harvestedTonight) if (isObject(h) && typeof h.path === 'string' && !have.has(h.path)) harvested.unshift({ path: h.path, title: core.cleanLine(h.title, 160) });
    }
    const lastNightlyPath = `${core.NIGHTLY_DIR}/${today}.md`;
    report = { date: today, failures, harvested, projects, taskCount: idx.notes.length, misses: misses.entries.filter((m) => typeof m.at === 'string'), lastNights, knownGaps, knownProblems };
    const writeReport = () => {
      const r = { ...report, lastNights: [...lastNights, { date: today, result: failures.length ? 'failed' : 'ok' }] };
      let text = core.renderNightly(r);
      if (idx.problems.length) text += `\n## Notes the tidy couldn't read\n\n${idx.problems.map((p) => `- ${core.cleanLine(p, 300)}`).join('\n')}\n`;
      writeVaultFile(vault, lastNightlyPath, text);
    };
    for (const { project, idx: pi } of perProject) {
      for (const [rel, text] of [
        [core.memoryFile(project), core.renderMemory(pi, today, project)],
        [core.decisionsFile(project), core.renderDecisions(pi, project)],
        [core.handoffFile(project), core.renderHandoff(pi, today, project)],
      ]) {
        if (!writeRollup(vault, rel, text)) problem(`Left ${rel} as it is: it doesn't carry the tidy's "${core.ROLLUP_MARK}" line, so it is taken as Blue's own file and never overwritten. To let the tidy rebuild it, rename or move that file.`);
      }
    }
    writeReport();
    const lookback = core.addDays(today, -core.MISSING_LOOKBACK_DAYS);
    seen.missing = seen.missing.filter((d) => d >= lookback).sort();
    seen.prs = seen.prs.slice(-200);
    const newState = { firstNight, lastNight: today, harvestCursors: cursors, harvestStarts: starts, base, seen, harvestedTonight: harvested };
    writeVaultFile(vault, core.TIDY_STATE_FILE, JSON.stringify(newState, null, 2) + '\n');

    let pushed = false;
    try {
      if (stashConflict) throw Object.assign(new Error('the pull stopped as a conflict, so nothing was committed or pushed.'), { stage: 'conflict' });
      syncPaths(vault, ['Mako'], `Nightly tidy ${today}`); pushed = true;
    }
    catch (e) {
      problem(`Sync failed: ${e.message}`);
      // The report on this PC says so; the next tidy's sync carries it to the vault repository.
      writeReport();
    }
    fs.writeFileSync(statusFile, JSON.stringify({ night: today, lastRunAt: now.toISOString(), result: failures.length ? 'failed' : 'ok', pushed, failures }, null, 2));
  });
  deps.out(`Nightly tidy ${today}: ${report.failures.length ? 'failed' : 'ok'}; ${report.harvested.length} note(s) from merged PRs; ${report.taskCount} task note(s).\n`);
  for (const f of report.failures) deps.out(`  problem: ${f}\n`);
  return report.failures.length ? 1 : 0;
}

// One run at a time per clone. A busy lock is retried for about 30 seconds (the 15-minute sync
// usually takes a few), then refused; a lock over 30 minutes old is stale and removed.
async function withLockAsync(vault, deps, fn) {
  const file = path.join(gitDir(vault), LOCK_NAME);
  const take = () => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: deps.now().toISOString() }), { flag: 'wx' });
  for (let attempt = 0; ; attempt++) {
    try { take(); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age;
      try { age = deps.now().getTime() - fs.statSync(file).mtimeMs; } catch { continue; } // released meanwhile
      if (age >= LOCK_STALE_MS) { fs.rmSync(file, { force: true }); continue; }
      if (attempt >= LOCK_RETRIES) throw Object.assign(new Error('Another vault memory run is in progress (its lock is under 30 minutes old).'), { stage: 'lock' });
      await deps.sleep(LOCK_RETRY_MS);
    }
  }
  try { return await fn(); } finally { fs.rmSync(file, { force: true }); }
}

// The marker scripts/vault-memory-task.ps1 keeps next to its log while the 15-minute sync fails
// on this PC: "<kind>\t<since>\t<told>" (the kind of failure, when that kind started, when Blue was
// last told), or one time stamp from before the kind was kept. Returns null when there is none.
const SYNC_KIND_RE = /^[a-z][a-z-]{0,19}$/;
function syncMarkerPath(env) {
  const base = env && env.LOCALAPPDATA && String(env.LOCALAPPDATA).trim() ? env.LOCALAPPDATA : os.tmpdir();
  return path.join(base, 'command-center', 'vault-sync-failing');
}
function readSyncMarker(env) {
  const file = syncMarkerPath(env);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return null;
    return { unreadable: e.code || 'error', file };
  }
  const parts = text.replace(/^\uFEFF/, '').trim().split('\t').map((s) => core.cleanLine(s, 40));
  if (parts.length >= 3 && SYNC_KIND_RE.test(parts[0])) return { kind: parts[0], since: parts[1], told: parts[2], file };
  return { kind: 'unknown', since: parts[0] || 'an unknown time', told: parts[0] || '', file };
}

// The check reports a sync stuck on this PC too (its own toast repeats only once a day), on a line
// before the night's: it doesn't change the night's result, since the check's toast speaks of the night.
function reportStuckSync(deps) {
  const stuck = readSyncMarker(deps.env);
  if (stuck && stuck.unreadable) deps.out(`Vault sync on this PC: its failure marker could not be read (${stuck.unreadable}): ${stuck.file}\n`);
  else if (stuck) deps.out(`Vault sync on this PC: STILL FAILING since ${stuck.since} (latest: ${stuck.kind}). The vault memory task log next to ${stuck.file} says why; your edits stay on this PC until it works.\n`);
}

// The PC where Blue edits in Obsidian: commit everything changed, pull, push (every 15 minutes
// by the "Mako vault sync" scheduled task). Same rules as the other writes: no credential is
// committed, a conflict is aborted and reported, nothing is forced.
async function cmdSync(opts, deps) {
  const config = loadConfig(opts, deps.env);
  const vault = assertVault(config.vault, { needRemote: true });
  return withLockAsync(vault, deps, async () => {
    const r = syncPaths(vault, syncedPaths(vault), `Vault sync ${hostLabel(deps)} ${deps.now().toISOString().slice(0, 16)}`);
    deps.out(`Vault sync: ${r.committed ? 'committed, ' : ''}${r.pulled ? 'pulled' : 'nothing new to pull'} and pushed.\n`);
    if (r.leftOut) deps.out(`Left ${r.leftOut} file(s) on this PC: the sync carries only text notes (${core.SYNC_TYPES.join(', ')}) and never Mako/Briefs, Mako/Summaries or Mako/Topics.md.\n`);
    return 0;
  });
}

// What the vault repository may hold: Mako/ and the vault's own files (core.ROOT_FILES). Blue's
// private notes outside Mako/ are never committed, because cloud agents can read that repository.
function isSyncedPath(rel) {
  const p = String(rel).replace(/\\/g, '/');
  return p === core.MAKO_DIR || p.startsWith(`${core.MAKO_DIR}/`) || core.ROOT_FILES.includes(p);
}

// The paths to sync, as git pathspecs: each is named only when git tracks something under it or
// sees an untracked file there. git refuses a pathspec that matches nothing, as Mako/ would while
// it holds only empty folders (step 56 part B makes Mako/Shared and Mako/Projects that way).
function syncedPaths(vault) {
  const all = [core.MAKO_DIR, ...core.ROOT_FILES];
  const files = [];
  for (const args of [['ls-files', '-z', '--', ...all], ['ls-files', '-z', '--others', '--exclude-standard', '--', ...all]]) {
    const r = git(vault, args);
    if (r.status !== 0) throw new Error(`git could not list the vault's own files: ${firstLine(r.stderr)}`);
    files.push(...r.stdout.split('\0').filter(Boolean));
  }
  return all.filter((p) => files.some((f) => f === p || f.startsWith(`${p}/`)));
}

// Every file the vault repository tracks, as { files }; when git can't list them, { files: null,
// reason } with git's own first line, so a refusal says why (issue #913: a broken repository, a
// missing git and a listing too large to read all read the same without it).
function trackedFiles(vault) {
  const r = git(vault, ['ls-files', '-z']);
  // stderr only: stdout is the NUL-joined file list, and a file's name is itself private (D-142).
  if (r.status !== 0) return { files: null, reason: firstLine(r.stderr) };
  return { files: r.stdout.split('\0').filter(Boolean) };
}

// Files the vault repository tracks outside what it may hold, in the same shape as trackedFiles.
function trackedOutside(vault) {
  const t = trackedFiles(vault);
  return t.files === null ? t : { files: t.files.filter((f) => !isSyncedPath(f)) };
}

// These messages can end up in synced vault files (a task note's failure log, the nightly report),
// so they give a count and the command that lists the files, never a file's name: the name of a
// private note is itself private (D-142).
function leftOutMessage(files) {
  return `the vault repository tracks ${files.length} file(s) under Mako/ that the sync never carries: only text notes (${core.SYNC_TYPES.join(', ')}) go there, never pictures, videos, Mako/Briefs, Mako/Summaries or Mako/Topics.md. To see them, run "git ls-files Mako" in the vault. If they came in a commit that isn't pushed yet, undo it with "git reset --soft @{u}" and then "git reset" (the files stay on this PC); otherwise run "git rm -r --cached" on them and commit (docs/VAULT-MEMORY.md, "Who reads what").`;
}

function outsideMessage(files) {
  return `the vault repository tracks ${files.length} file(s) outside Mako/. Cloud agents can read that repository, and Blue's private notes must stay out of it (D-142). To see them, run "git ls-files" in the vault. If they came in a commit that isn't pushed yet, undo it with "git reset --soft @{u}" and then "git reset" (the files stay on this PC); otherwise run "git rm -r --cached" on them, check the vault's .gitignore, and commit (docs/VAULT-MEMORY.md, "Who reads what").`;
}

// Before a vault's first commit: list every file that looks like it holds a credential. Every
// file is read in full, binary and UTF-16 ones included (fileSecrets); a link is listed as not
// followed, never skipped silently.
function cmdScan(opts, deps) {
  const config = loadConfig(opts, deps.env);
  const vault = assertVault(config.vault, { needRemote: false });
  const hits = [];
  const links = [];
  let files = 0;
  const rel = (full) => path.relative(vault, full).split(path.sep).join('/');
  const check = (full) => {
    files++;
    const found = fileSecrets(full);
    if (found.length) hits.push(`${rel(full)} (${found.join(', ')})`);
  };
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) { links.push(rel(full)); continue; }
      if (e.isDirectory()) { if (e.name !== '.git') walk(full); continue; }
      if (e.isFile()) check(full);
    }
  };
  // Only what the vault repository may hold is scanned: Blue's private notes outside Mako/ are
  // never committed, and no agent reads them (D-142).
  const mako = path.join(vault, core.MAKO_DIR);
  if (fs.existsSync(mako)) {
    if (fs.lstatSync(mako).isSymbolicLink()) links.push(core.MAKO_DIR); else walk(mako);
  }
  for (const f of core.ROOT_FILES) {
    const full = path.join(vault, f);
    if (!fs.existsSync(full)) continue;
    if (fs.lstatSync(full).isSymbolicLink()) links.push(f); else if (fs.statSync(full).isFile()) check(full);
  }
  if (links.length) deps.out(`Not followed (links; check where they point by hand): ${links.join(', ')}\n`);
  if (hits.length) {
    deps.out(`Credential-shaped text in ${hits.length} file(s); remove it before the vault is committed:\n${hits.map((h) => `  ${h}\n`).join('')}`);
    return 1;
  }
  deps.out(`Scanned ${files} file(s): no credential-shaped text.\n`);
  return 0;
}

// The night's report as the vault repository holds it, for a PC whose sync hasn't pulled it yet
// (issue #812: after a night asleep, the check and the sync start together on waking). Fetches
// only (the working files and the branch stay as they are) and reads the upstream branch.
// Returns { text } when found, { missing: true } when the repository doesn't have it either, or
// { error } when it couldn't be looked for ({ error, unreachable: true } when the fetch failed).
async function upstreamNightly(vault, rel, deps, localFile) {
  const remotes = git(vault, ['remote']);
  if (remotes.status !== 0) return { error: `the vault's remotes could not be listed: ${firstLine(remotes.stderr)}` };
  // A vault with no remote at all (H1 before step 56 links one) has nowhere else to look.
  if (!remotes.stdout.trim()) return { missing: true };
  let target;
  try { target = pushTarget(vault); } catch (e) { return { error: `the vault repository could not be looked in: ${e.message.replace(/^git push refused: /, '')}` }; }
  const upstream = `refs/remotes/origin/${target.slice('refs/heads/'.length)}`;
  try {
    return await withLockAsync(vault, deps, async () => {
      // A sync that held the lock may have pulled the report meanwhile: no fetch needed then.
      if (fs.existsSync(localFile)) return { local: true };
      // A short timeout: a fetch that hangs on a half-up network mustn't hold the check for minutes.
      const fetched = git(vault, ['fetch', '--quiet', 'origin'], { timeout: CHECK_FETCH_TIMEOUT_MS });
      if (fetched.status !== 0) return { error: `the vault repository could not be fetched to look for it: ${firstLine(fetched.stderr || fetched.stdout)}`, unreachable: true };
      const ref = git(vault, ['rev-parse', '--verify', '--quiet', `${upstream}^{commit}`]);
      if (ref.status !== 0) return { error: `the fetch brought no ${upstream.slice('refs/remotes/'.length)} to read the report from` };
      const tree = git(vault, ['ls-tree', '--name-only', upstream, '--', rel]);
      if (tree.status !== 0) return { error: `the vault repository's branch could not be read: ${firstLine(tree.stderr)}` };
      if (!tree.stdout.trim()) return { missing: true };
      const shown = git(vault, ['show', `${upstream}:${rel}`]);
      if (shown.status !== 0) return { error: `the report in the vault repository could not be read: ${firstLine(shown.stderr)}` };
      return { text: shown.stdout };
    });
  } catch (e) {
    if (e.stage !== 'lock') throw e;
    return { error: 'a vault sync was running, so the vault repository could not be looked in; the next check, or the sync itself, brings the report', lock: true };
  }
}

// A laptop that wakes before its Wi-Fi is up runs the check with no network: a failed fetch is
// tried again every 15 seconds, 9 tries in all (about 2 minutes), with the lock let go between
// tries so a sync isn't held up. Each fetch gets 20 seconds, and no new try starts after 2.5
// minutes, so a fetch that hangs can't stretch the wait. Still failing: "couldn't check" (exit 4),
// never "missing or failed". A sync that takes the lock between tries (one that came back
// unreachable) leaves it "couldn't check" too: nothing more is known about the night.
const CHECK_FETCH_TRIES = 9;
const CHECK_FETCH_RETRY_MS = 15000;
const CHECK_FETCH_TIMEOUT_MS = 20000;
const CHECK_FETCH_TOTAL_MS = 150000;
async function upstreamNightlyRetried(vault, rel, deps, localFile) {
  const started = deps.clock();
  let remote;
  let lastUnreachable = null;
  for (let attempt = 1; ; attempt++) {
    remote = await upstreamNightly(vault, rel, deps, localFile);
    if (remote.unreachable) lastUnreachable = remote;
    else if (remote.lock && lastUnreachable) remote = lastUnreachable;
    if (!remote.unreachable || attempt >= CHECK_FETCH_TRIES || fs.existsSync(localFile)) break;
    if (deps.clock() - started >= CHECK_FETCH_TOTAL_MS) break;
    await deps.sleep(CHECK_FETCH_RETRY_MS);
  }
  return remote;
}

async function cmdCheck(opts, deps) {
  const config = loadConfig(opts, deps.env);
  const vault = assertVault(config.vault, { needRemote: false });
  // --date names the night to check, for a PC (or a cloud session) whose calendar differs from H1's.
  if (opts.date && !core.isDate(opts.date)) throw new UsageError('--date is a date (YYYY-MM-DD).');
  const today = opts.date || core.localDate(deps.now());
  const problems = [];
  const rel = `${core.NIGHTLY_DIR}/${today}.md`;
  const nightlyFile = path.join(vault, ...core.NIGHTLY_DIR.split('/'), `${today}.md`);
  let text = null;
  let fromRepo = false;
  let unreachable = null;
  if (fs.existsSync(nightlyFile)) text = fs.readFileSync(nightlyFile, 'utf8');
  else {
    const remote = await upstreamNightlyRetried(vault, rel, deps, nightlyFile);
    // The sync may have pulled it while the check waited for the lock.
    if (fs.existsSync(nightlyFile)) text = fs.readFileSync(nightlyFile, 'utf8');
    else if (remote.unreachable) unreachable = `the ${today} report isn't on this PC, and ${remote.error} (tried for about 2 minutes)`;
    else if (remote.error) problems.push(`no nightly report for ${today} on this PC, and ${remote.error}`);
    else if (remote.missing) problems.push(`no nightly report for ${today}: the tidy didn't run or didn't finish`);
    else { text = remote.text; fromRepo = true; }
  }
  if (text !== null) {
    const result = core.parseNote(text).fields.result;
    if (result !== 'ok') problems.push(`the ${today} nightly report says "${core.cleanLine(result || 'no result', 20)}"; read it in the vault`);
  }
  const local = readStatus(vault);
  if (local && local.night === today && local.pushed === false) problems.push(`the ${today} tidy could not push to the vault repository`);
  if (problems.length) { deps.out(`Vault memory check ${today}: NOT OK: ${[...problems, ...(unreachable ? [unreachable] : [])].join('; ')}.\n`); return 1; }
  if (unreachable) { deps.out(`Vault memory check ${today}: COULDN'T CHECK: ${unreachable}. No later check looks at this night again: once online, read the newest note in Mako/System/Nightly, or run \`node scripts/vault-memory.js check --date ${today}\`.\n`); return 4; }
  deps.out(`Vault memory check ${today}: ok${fromRepo ? ' (read from the vault repository; the next sync brings the report to this PC)' : ''}.\n`);
  return 0;
}

function cmdRecall(opts, deps) {
  const config = loadConfig(opts, deps.env);
  const vault = assertVault(config.vault, { needRemote: false });
  const query = opts._.slice(1).join(' ');
  const limit = opts.limit ? Number(opts.limit) : 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new UsageError('--limit is a whole number from 1 to 50.');
  // An agent reads Mako/Shared and its own project's folder, and no other project's; Blue's
  // private notes outside Mako/ are never read (Blue, 2026-12-22, on PR #411; D-142).
  if (!opts.project) throw new UsageError('Give your project with --project <name>: recall reads Mako/Shared and that project\'s folder only.');
  if (!core.isProject(opts.project)) throw new UsageError('A project name may use letters, digits, ".", "_" and "-" only (at most 64, no "..", no "." at the end, and not a Windows device name such as CON or NUL).');
  const scope = [core.SHARED_DIR, core.projectDir(opts.project)];
  const files = scope.flatMap((d) => readNotes(vault, d));
  let r;
  try { r = core.recall(files, query, limit); } catch (e) { throw new UsageError(e.message); }
  deps.out('Private vault text: never paste it into the public repository, a PR, an issue or a comment.\n');
  deps.out(`Searched ${scope.join(' and ')}${fs.existsSync(path.join(vault, ...scope[1].split('/'))) ? '' : ` (${scope[1]} doesn't exist yet)`}.\n`);
  deps.out(`${r.total} match(es) for: ${r.terms.join(' ')}\n`);
  for (const h of r.hits) deps.out(`- ${h.path}${h.date ? ` (${h.date})` : ''}${h.title ? ` · ${h.title}` : ''}\n    ${h.line}\n`);
  if (!r.total && !opts.noLog) {
    try {
      appendJsonl(vault, `${core.STATE_DIR}/recall-misses-${hostLabel(deps)}.jsonl`, { at: deps.now().toISOString(), project: opts.project, query: core.cleanLine(query, 200) });
      deps.out('Logged as a recall miss for the nightly report.\n');
    } catch (e) {
      deps.out(`Could not log this recall miss (${e.message}); mention it in your session-end message.\n`);
    }
  }
  return 0;
}

async function run(argv, deps) {
  const opts = parseArgs(argv);
  const cmd = opts._[0];
  if (cmd === 'note') return cmdNote(opts, deps);
  if (cmd === 'tidy') return cmdTidy(opts, deps);
  if (cmd === 'check') { reportStuckSync(deps); return cmdCheck(opts, deps); }
  if (cmd === 'sync') return cmdSync(opts, deps);
  if (cmd === 'scan') return cmdScan(opts, deps);
  if (cmd === 'recall') return cmdRecall(opts, deps);
  throw new UsageError('Use: note | tidy | check | recall | sync | scan (see the top of scripts/vault-memory.js).');
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const d = {
    env: process.env,
    now: () => new Date(),
    clock: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetch: globalThis.fetch,
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    ...deps,
  };
  try {
    return await run(argv, d);
  } catch (e) {
    if (e instanceof UsageError) { d.err(`vault-memory: ${e.message}\n`); return 2; }
    if (e instanceof NotSetUp) { d.err(`vault-memory: ${e.message}\n`); return 3; }
    d.err(`vault-memory: FAILED: ${e.message}\n`);
    // The kind of failure (its stage), on a line of its own: the sync's task wrapper toasts again
    // when it changes (scripts/vault-memory-task.ps1).
    if (e && typeof e.stage === 'string' && SYNC_KIND_RE.test(e.stage)) d.err(`vault-memory: failure kind: ${e.stage}\n`);
    return 1;
  }
}

module.exports = { main, parseArgs, loadConfig, defaultConfigPath, syncPaths, assertVault, samePathOrInside, isSyncedPath, isSyncedFile: core.isSyncedFile, refuseLinkedPath, outgoingBlobs, unscannedFiles, readBlobs, REPO_ROOT };

// Issue #913's listing, for the tests (a line of its own, so it merges beside other exports).
module.exports.trackedFiles = trackedFiles;
// The stuck-sync marker's reader, for the tests (a line of its own, so it merges beside other exports).
module.exports.readSyncMarker = readSyncMarker;

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

// #808's link guards, for the tests (a line of their own, so it merges beside other exports).
module.exports.linkOnPath = linkOnPath;
module.exports.linkPathOn = linkPathOn;
module.exports.readVaultText = readVaultText;
// Issue #894's git runner and its limit, for the tests (a line of their own, so it merges beside other exports).
Object.assign(module.exports, { git, GIT_MAX_BUFFER });
