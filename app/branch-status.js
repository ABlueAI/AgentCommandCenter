'use strict';
// S47 piece 3: branch status per agent. Reads one worktree's branch, its upstream, ahead/behind and
// changed files with `git status --porcelain=v2 --branch -z` (docs/decisions/OSS-symvibe.md: BUILD
// FRESH on porcelain v2, git called, not linked).
//
// Design points:
// - `--no-optional-locks` (git(1), GIT_OPTIONAL_LOCKS): a plain `git status` may refresh the index
//   and take index.lock, which would race the agent working in that worktree (its own `git add`
//   or `git commit` could fail with "index.lock exists"). This read never writes.
// - `-z`: every record ends in NUL, so a path with spaces, quotes or newlines is never re-quoted or
//   split. A rename record ("2 ...") carries its original path as one more NUL-ended field.
// - This runs on a timer in Mako's main process, in folders agents can write to, so git is kept from
//   running programs the repository's config names: `-c core.fsmonitor=false` (a configured
//   fsmonitor is a command git would start), `--ignore-submodules=all` (no git run inside a
//   submodule with its own config), and a minimal environment (gitEnv, app/git-hardening.js: no
//   tokens or keys from main's environment, no inherited GIT_* variable, GIT_ALLOW_PROTOCOL=none).
// - Before the status, git lists the folder's config (app/git-hardening.js, CONFIG_LIST_ARGS, issue
//   #366's branch-status half): the status then runs with worktreeGitEnv, the environment the
//   Reviewer's diff uses, so every filter program the folder's config names is emptied (a `git
//   status` runs a clean filter on a file whose timestamps moved) along with its fsmonitor, hooks and
//   protocols. The listing must show git-hardening's base keys back at command scope
//   (commandScopeApplied), or the read refuses (`git-config-check-failed`): a git older than 2.31
//   ignores that config without a word. A filter that is emptied can make a file it would have
//   cleaned (Git LFS's, for one) count as changed until the agent's own git refreshes the index.
// - The system config is read, as every other git run Mako makes reads it (S19, 2026-12-22). An
//   earlier GIT_CONFIG_NOSYSTEM=1 dropped it, so a folder whose safe.directory exception is set at
//   system scope would get "detected dubious ownership" here while Mako's agent list (main's git())
//   read it fine, and Git for Windows' core.autocrlf was dropped, so this read could count files the
//   agent's git calls clean. That was not the cause on Blue's PC (no safe.directory set there): main's
//   handler named an undefined `execFile`, so git never started (fixed in main.js, 2026-12-23). Reading it trusts it no more than the global config (~/.gitconfig), which was
//   always read: the safety here comes from the arguments above, the emptied programs and the
//   minimal environment, not from which config files git reads.
//
// Failures refuse visibly (AGENTS.md "Security rules"): a failed or unreadable status returns
// { ok: false, error } with a fixed reason; it never comes back as "clean".

// Failure details reach Logs through the branch-status view, so each fixed-length cut keeps a
// surrogate pair whole (issue #621).
const { sliceWhole } = require('./slice-whole');
const gitHardening = require('./git-hardening');

const STATUS_ARGS = Object.freeze([
  '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '--branch', '-z',
  '--untracked-files=all', '--ignore-submodules=all', // all: each file in a new folder counts
]);
const LIST_WORKTREES_ARGS = Object.freeze(['worktree', 'list', '--porcelain']);

// The environment git gets: git-hardening's (issue #366), the one the Reviewer's diff uses. Only
// what git needs to find itself, the user's and the system's config and a temp folder, matched
// case-insensitively (Windows spells them Path, SystemRoot, ...); nothing else from main's
// environment, so a command git might start never sees a token or key.
function gitEnv(env) {
  return gitHardening.gitEnv(env);
}
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_BUFFER = 8 * 1024 * 1024;

const REASON = Object.freeze({
  INVALID_INPUT: 'branch-status-invalid-input',
  GIT_FAILED: 'git-status-failed',
  TOO_LARGE: 'git-status-too-large',
  TIMED_OUT: 'git-status-timed-out',
  UNPARSEABLE: 'git-status-unparseable',
  CONFIG_CHECK_FAILED: 'git-config-check-failed',
  CONFIG_CHANGED: 'git-config-changed',
});

// Parse porcelain v2 output (with --branch and -z) into counts. Returns null when the text isn't
// porcelain v2 (no "# branch.oid" header), so a caller never mistakes garbage for a clean tree.
function parseStatusV2(text) {
  if (typeof text !== 'string') return null;
  const fields = text.split('\0');
  const st = {
    oid: null, head: null, detached: false, upstream: null, ahead: null, behind: null,
    staged: 0, unstaged: 0, untracked: 0, conflicted: 0, changed: 0,
  };
  let sawOid = false;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f === '') continue;
    if (f.startsWith('# ')) {
      const sp = f.indexOf(' ', 2);
      const key = sp === -1 ? f.slice(2) : f.slice(2, sp);
      const val = sp === -1 ? '' : f.slice(sp + 1);
      if (key === 'branch.oid') { sawOid = true; st.oid = val === '(initial)' ? null : val; }
      else if (key === 'branch.head') {
        if (val === '(detached)') { st.detached = true; st.head = null; } else st.head = val;
      } else if (key === 'branch.upstream') st.upstream = val;
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (!m) return null;
        st.ahead = Number(m[1]);
        st.behind = Number(m[2]);
      }
      continue;
    }
    const kind = f[0];
    if (f[1] !== ' ') return null;
    if (kind === '?') { st.untracked++; st.changed++; continue; }
    if (kind === '!') continue; // ignored files (only with --ignored, which we never pass)
    if (kind !== '1' && kind !== '2' && kind !== 'u') return null;
    const xy = f.slice(2, 4);
    if (!/^[.A-Z?!]{2}$/.test(xy)) return null;
    st.changed++;
    if (kind === 'u') st.conflicted++;
    else {
      if (xy[0] !== '.') st.staged++;
      if (xy[1] !== '.') st.unstaged++;
    }
    if (kind === '2') i++; // a rename or copy: the next NUL field is its original path
  }
  return sawOid ? st : null;
}

// One git run in `dir`: resolves { err, stdout, stderr }, a throw from execFile included as err.
function runGit(execFile, args, opts) {
  return new Promise((resolve) => {
    try { execFile('git', args, opts, (err, stdout, stderr) => resolve({ err, stdout, stderr })); }
    catch (e) { resolve({ err: e, stdout: '', stderr: '' }); }
  });
}

// A failed run as { ok: false, error, detail }: a status run that hit the buffer cap or the timeout
// says so in its error; the config listing's failures are all `git-config-check-failed`, and one that
// hit the cap or the timeout says so in its detail instead of git's command line.
function failureOf(r, error) {
  const err = r.err;
  const tooLarge = err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
  const timedOut = !tooLarge && err && err.killed && err.signal;
  if (error === REASON.GIT_FAILED && tooLarge) error = REASON.TOO_LARGE;
  else if (error === REASON.GIT_FAILED && timedOut) error = REASON.TIMED_OUT;
  if (error === REASON.CONFIG_CHECK_FAILED && (tooLarge || timedOut)) {
    return { ok: false, error, detail: tooLarge ? 'the config listing was larger than its 4 MB cap' : 'the config listing timed out' };
  }
  const detail = sliceWhole(String(r.stderr || (err && err.message) || err || '').trim().split(/\r?\n/)[0], 300);
  return { ok: false, error, detail };
}

// Run git status in `dir` (already authorized by the caller) and parse it. First git lists the
// folder's config, so the status runs with every program that config names emptied (issue #366).
// deps.execFile has node's child_process.execFile signature; injected so tests drive it.
async function readBranchStatus(deps, dir) {
  const execFile = deps && deps.execFile;
  if (typeof execFile !== 'function') return { ok: false, error: REASON.INVALID_INPUT };
  if (typeof dir !== 'string' || dir.length === 0 || dir.includes('\0')) {
    return { ok: false, error: REASON.INVALID_INPUT };
  }
  const timeout = (deps && Number.isInteger(deps.timeoutMs) && deps.timeoutMs > 0) ? deps.timeoutMs : DEFAULT_TIMEOUT_MS;
  const baseEnv = deps.env || process.env;
  const listed = await runGit(execFile, ['-C', dir, ...gitHardening.CONFIG_LIST_ARGS],
    { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: gitHardening.gitEnv(baseEnv) });
  if (listed.err) return failureOf(listed, REASON.CONFIG_CHECK_FAILED);
  let env;
  const listing = String(listed.stdout == null ? '' : listed.stdout);
  try {
    if (!gitHardening.commandScopeApplied(listing)) {
      return { ok: false, error: REASON.CONFIG_CHECK_FAILED, detail: 'git ignored its command-line config; git 2.31 or later is needed' };
    }
    env = gitHardening.worktreeGitEnv(baseEnv, listing);
  } catch (e) {
    return { ok: false, error: REASON.CONFIG_CHECK_FAILED, detail: sliceWhole(String((e && e.message) || e), 300) };
  }
  const r = await runGit(execFile, ['-C', dir, ...STATUS_ARGS],
    { encoding: 'utf8', timeout, maxBuffer: MAX_BUFFER, windowsHide: true, env });
  if (r.err) return failureOf(r, REASON.GIT_FAILED);
  // Issue #809: list the config again, so a program setting added while the status ran refuses it.
  const again = await runGit(execFile, ['-C', dir, ...gitHardening.CONFIG_LIST_ARGS],
    { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: gitHardening.gitEnv(baseEnv) });
  if (again.err) return failureOf(again, REASON.CONFIG_CHECK_FAILED);
  let changed;
  try { changed = gitHardening.configAddedSince(listing, String(again.stdout == null ? '' : again.stdout)); }
  catch (e) { return { ok: false, error: REASON.CONFIG_CHECK_FAILED, detail: sliceWhole(String((e && e.message) || e), 300) }; }
  if (changed) return { ok: false, error: REASON.CONFIG_CHANGED, detail: changed };
  const st = parseStatusV2(String(r.stdout == null ? '' : r.stdout));
  return st ? Object.assign({ ok: true }, st) : { ok: false, error: REASON.UNPARSEABLE };
}

// Read several worktrees for one renderer call. deps.authorize(path) -> { ok, dir } | { ok, reason }
// is the main-owned membership check; a path it refuses is never handed to git. Results keep the
// input order. At most CONCURRENCY folders are read at once (each a config listing, the status and
// the listing again: issues #366 and #809), so a repo with many agents doesn't
// start a burst of them every poll.
const MAX_PATHS = 64;
// 8, not 4, since each folder takes several git runs (two then; three since #809): Windows CI read 21 folders in 1008 ms at 4 against
// 473 ms for the status alone (#784, 2026-12-23).
const CONCURRENCY = 8;
// The `git worktree list` of each repo under projectsRoot is one git run, so it keeps #760's cap.
const LIST_CONCURRENCY = 4;
async function readBranchStatuses(deps, paths) {
  if (!Array.isArray(paths) || paths.length > MAX_PATHS) throw new Error(REASON.INVALID_INPUT);
  const authorize = deps && deps.authorize;
  if (typeof authorize !== 'function') throw new Error(REASON.INVALID_INPUT);
  const results = new Array(paths.length);
  let next = 0;
  async function worker() {
    while (next < paths.length) {
      const i = next++;
      let auth;
      try { auth = authorize(paths[i]); }
      catch (e) { auth = { ok: false, reason: 'enumeration-failed', detail: sliceWhole(String((e && e.message) || e), 300) }; }
      if (auth && auth.ok === true) results[i] = await readBranchStatus(deps, auth.dir);
      else {
        results[i] = { ok: false, error: (auth && auth.reason) || 'not-authorized' };
        if (auth && auth.detail) results[i].detail = auth.detail;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, paths.length) }, worker));
  return results;
}

// The folders this channel may read: every git repository directly under projectsRoot plus each
// one's worktrees (the same rule as main's listLauncherAuthorizedDirs for the one-click launchers),
// listed asynchronously so a poll never blocks main, and with every failure kept: { dirs, failures }
// where failures name the step and repo that failed. deps: { projectsRoot, readdir (fs.promises
// shape, withFileTypes), exists (path => bool), execFile, env }.
async function listAuthorizedDirs(deps) {
  const failures = [];
  const root = deps && deps.projectsRoot;
  if (typeof root !== 'string' || !root) return { dirs: [], failures: [{ step: 'settings', detail: 'no projects folder is set' }] };
  let entries;
  try { entries = await deps.readdir(root, { withFileTypes: true }); }
  catch (e) { return { dirs: [], failures: [{ step: 'projects-folder', detail: sliceWhole(String((e && e.message) || e), 300) }] }; }
  // The root's own separator style; a root that already ends in one (such as a drive root, C:\)
  // gets none added before the repo name, but `.git` is always joined with its own separator.
  const endsInSep = root.endsWith('/') || root.endsWith('\\');
  const pathSep = endsInSep ? root.slice(-1) : (root.includes('\\') ? '\\' : '/');
  const repos = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const repo = root + (endsInSep ? '' : pathSep) + d.name;
    let isRepo = false;
    try { isRepo = !!deps.exists(repo + pathSep + '.git'); } catch { isRepo = false; }
    if (isRepo) repos.push(repo);
  }
  const dirs = [];
  let next = 0;
  async function worker() {
    while (next < repos.length) {
      const repo = repos[next++];
      dirs.push(repo);
      const r = await new Promise((resolve) => {
        const opts = { encoding: 'utf8', timeout: DEFAULT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
        if (deps.env) opts.env = deps.env;
        try { deps.execFile('git', ['-C', repo, ...LIST_WORKTREES_ARGS], opts, (err, stdout, stderr) => resolve({ err, stdout, stderr })); }
        catch (e) { resolve({ err: e, stdout: '', stderr: '' }); }
      });
      if (r.err) {
        failures.push({ step: 'git-worktree-list', repo, detail: sliceWhole(String(r.stderr || r.err.message || r.err).trim().split(/\r?\n/)[0], 300) });
        continue;
      }
      for (const line of String(r.stdout || '').split('\n')) {
        if (line.startsWith('worktree ')) { const wp = line.slice(9).trim(); if (wp) dirs.push(wp); }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(LIST_CONCURRENCY, repos.length) }, worker));
  return { dirs, failures };
}

// The whole IPC answer, so main.js only wires it: list the authorized set once, authorize each path
// with the launchers' authorizer against it, read the authorized ones. When the listing had a
// failure, a path that isn't in the set is answered `enumeration-failed` with that failure's detail,
// because it may only be missing because the listing failed.
// deps: { listAuthorizedDirs: async () => { dirs, failures }, createAuthorizer: (listFn) => { authorize },
//         execFile, env }
async function answerBranchStatus(deps, paths) {
  if (!Array.isArray(paths) || paths.length > MAX_PATHS) throw new Error(REASON.INVALID_INPUT);
  let listing;
  try { listing = await deps.listAuthorizedDirs(); }
  catch (e) { listing = { dirs: [], failures: [{ step: 'list', detail: sliceWhole(String((e && e.message) || e), 300) }] }; }
  const dirs = (listing && Array.isArray(listing.dirs)) ? listing.dirs : [];
  const failures = (listing && Array.isArray(listing.failures)) ? listing.failures : [];
  const authorizer = deps.createAuthorizer(() => dirs);
  const failNote = sliceWhole(failures.map((f) => `${f.step}${f.repo ? ` ${f.repo}` : ''}: ${f.detail}`).join('; '), 300);
  return readBranchStatuses({
    execFile: deps.execFile,
    env: deps.env,
    authorize: (p) => {
      const a = authorizer.authorize(p);
      if (!a.ok && a.reason === 'not-authorized' && failures.length) return { ok: false, reason: 'enumeration-failed', detail: failNote };
      return a;
    },
  }, paths);
}

module.exports = {
  parseStatusV2, readBranchStatus, readBranchStatuses, listAuthorizedDirs, answerBranchStatus, gitEnv,
  STATUS_ARGS, LIST_WORKTREES_ARGS, REASON, MAX_BUFFER, DEFAULT_TIMEOUT_MS, MAX_PATHS, CONCURRENCY, LIST_CONCURRENCY,
};
