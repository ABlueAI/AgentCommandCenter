'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): one read of the READY TO MERGE list, from the agents' token to
// the list. merge-list-read.js asks for a fetch and a git with time limits of their own; this file makes
// both, and the clone git works in. Nothing calls this yet.
//
//   const run = createMergeListRun({ repo, dir, token, fetchImpl, execFile, gitPath, env, log, now?, limits?, originUrl? })
//     repo       "<owner>/<name>"; one run per repository
//     dir        a folder of Mako's own for the clone, made on the first read. Never a folder anyone works in
//     token()    the agent token, from Mako's key setup in the main process; read once for each read
//     execFile, gitPath()   helper-programs.js's execFile, and its full path of git: it throws without one
//     env        main's environment; git gets only what git-hardening.js keeps of it
//     originUrl  for the tests: a repository on this disk in GitHub's place
//   await run.read()   -> what mergeList() answers, never a throw. A second call during a read gets the same
//                         answer. No list is kept: every call after that reads again
//   run.stop()         ends a read that is going on, for when Mako closes
//
// GitHub is only read. GETs go to this repository's own addresses, the one POST is GraphQL's with one of the
// reader's fixed queries, and anything else is refused here before it leaves Mako. A redirect is not followed.
// The token goes to api.github.com and, for git's fetch, to github.com: in git's environment, never on a
// command line, which other programs can see. No answer or log line holds it, or git's own words.
//
// Once GitHub names a limit, nothing is asked until the time it gave (LIMITS.hold when it gave none).
// Workers use the same token, so asking on would hold them up as well.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mergeList, unavailable, isRepo } = require('./merge-list');
const { createMergeListReader, QUERIES } = require('./merge-list-read');
const { isAgentToken } = require('../agent-git-env');
const { gitEnv } = require('../git-hardening');

const GRAPHQL = 'https://api.github.com/graphql';
const MINUTE = 60 * 1000;
const LIMITS = Object.freeze({
  call: 25 * 1000,       // one answer from GitHub, its body included
  git: MINUTE,           // one git command
  fetch: 10 * MINUTE,    // git's fetch: the first one brings the whole repository
  read: 15 * MINUTE,     // everything together
  hold: 15 * MINUTE,     // no asking after a limit with no end time
  longest: 120 * MINUTE, // nor for longer than this, whatever time was given: GitHub's limits are by the hour
});
const GIT_NEEDED = [2, 38]; // `merge-tree --write-tree`
const MAX_OUTPUT = 64 * 1024 * 1024;
const FIXED = new Set(Object.values(QUERIES));

// A fault this file found itself, in words for Logs.
class Stop extends Error {}
const need = (ok, why) => { if (!ok) throw new Stop(why); };

// Whether a request only reads, and from this repository: a GET of an address under it, written the way it is
// sent (no ".." in it), or one of the reader's own queries.
function onlyReads(repo, u, o) {
  if ((o.method || 'GET') === 'GET') return o.body === undefined && u.startsWith(`https://api.github.com/repos/${repo}/`) && URL.canParse(u) && new URL(u).href === u;
  let sent = null;
  try { sent = JSON.parse(o.body); } catch { return false; }
  return o.method === 'POST' && u === GRAPHQL && !!sent && FIXED.has(sent.query);
}

function createMergeListRun(deps) {
  const d = deps || {};
  for (const n of ['token', 'fetchImpl', 'execFile', 'gitPath', 'log']) if (typeof d[n] !== 'function') throw new TypeError(`the merge list's run needs ${n}`);
  if (!isRepo(d.repo)) throw new TypeError('the merge list\'s run needs a repository, as "<owner>/<name>"');
  if (typeof d.dir !== 'string' || !d.dir) throw new TypeError('the merge list\'s run needs a folder for its clone');
  const { repo, dir } = d;
  const limits = { ...LIMITS, ...d.limits };
  const clock = d.now || Date.now;
  const url = d.originUrl || `https://github.com/${repo}.git`;
  let running = null, tidying = null, heldUntil = 0, stopNow = null;

  // ---------- GitHub ----------

  const fetchWith = (token, signal, fault) => (u, o = {}) => {
    if (!onlyReads(repo, u, o)) { fault('the merge list asked for something other than a read'); throw new Error('refused'); }
    return d.fetchImpl(u, { ...o, headers: { ...o.headers, 'User-Agent': 'mako-app', Authorization: `Bearer ${token}` },
      cache: 'no-store', redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(limits.call)]) });
  };

  // ---------- git ----------

  // Blue's own git settings and his stored login stay out of it. The machine's stay in: Git for Windows keeps
  // the certificates it trusts there. A file that doesn't exist stands for "none": Git for Windows can't open
  // the null device by the name Node gives it.
  function envFor(network, token) {
    const out = { ...gitEnv(d.env), GIT_CONFIG_GLOBAL: path.join(dir, 'no-settings') };
    const more = [['remote.origin.url', url], ['credential.helper', '']];
    if (network) {
      out.GIT_ALLOW_PROTOCOL = d.originUrl ? 'file' : 'https';
      more.push(['http.followRedirects', 'false'], ['gc.auto', '0'], ['maintenance.auto', 'false']);
      if (!d.originUrl) more.push(['http.https://github.com/.extraHeader', `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]);
    }
    let n = Number(out.GIT_CONFIG_COUNT);
    for (const [k, v] of more) { out[`GIT_CONFIG_KEY_${n}`] = k; out[`GIT_CONFIG_VALUE_${n}`] = v; n++; }
    out.GIT_CONFIG_COUNT = String(n);
    return out;
  }
  // -> { status, stdout }. No exit status (it isn't there, ran too long, wrote too much) throws.
  const gitWith = (token, signal, fault) => (args, { cwd = dir, limit } = {}) => new Promise((resolve, reject) => {
    const network = args[0] === 'fetch';
    const failed = (why) => { fault(why); reject(new Stop(why)); };
    const what = `git ${args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') || args[0]}`;
    let exe;
    try { exe = d.gitPath(); } catch { failed('git was not found'); return; }
    try {
      d.execFile(exe, args, { cwd, env: envFor(network, token), windowsHide: true, encoding: 'utf8', maxBuffer: MAX_OUTPUT, signal,
        timeout: limit || (network ? limits.fetch : limits.git), killSignal: 'SIGKILL' }, (err, stdout) => {
        if (!err) resolve({ status: 0, stdout });
        else if (Number.isInteger(err.code) && !err.killed) resolve({ status: err.code, stdout });
        else if (err.code === 'ENOENT') failed('git was not found');
        else if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') failed(`${what} wrote more than Mako reads`);
        else if (err.name === 'AbortError') reject(err); // the read's own end says why
        else failed(`${what} was stopped${err.killed ? ': it took too long' : ''}`);
      });
    } catch { failed('git could not start'); }
  });

  // The clone: bare, so no file of a PR is ever written out or run. It keeps a name for each of GitHub's branches,
  // so that the next fetch brings only what is new.
  async function prepare(git) {
    const v = await git(['--version'], { cwd: os.tmpdir() });
    const m = /^git version (\d+)\.(\d+)/.exec(v.stdout);
    need(v.status === 0, `git --version answered ${v.status}`);
    need(m, 'git didn\'t say its version');
    const [major, minor] = [Number(m[1]), Number(m[2])];
    need(major > GIT_NEEDED[0] || (major === GIT_NEEDED[0] && minor >= GIT_NEEDED[1]), `git ${major}.${minor} is too old: the merge list needs git ${GIT_NEEDED.join('.')} or later`);
    let there = [];
    try { there = await fs.promises.readdir(dir); } catch (e) { need(e.code === 'ENOENT', 'the folder for the merge list\'s clone could not be read'); }
    // Someone's own folder is never made into a clone.
    need(!there.length || (there.includes('HEAD') && there.includes('objects')), 'the folder for the merge list\'s clone holds something else');
    try { await fs.promises.mkdir(dir, { recursive: true }); } catch { throw new Stop('the folder for the merge list\'s clone could not be made'); }
    const made = await git(['init', '--quiet', '--bare', '--template=', '.']);
    need(made.status === 0, `git init answered ${made.status}`);
    // The address comes with each command. One in the clone's own settings would be used in its place.
    const urls = await git(['config', '--get-all', 'remote.origin.url']);
    need(urls.stdout.trim() === url, 'the merge list\'s clone is of another repository');
    const got = await git(['fetch', '--quiet', '--no-tags', '--prune', '--no-write-fetch-head', 'origin', '+refs/heads/*:refs/heads/*']);
    need(got.status === 0, `git fetch answered ${got.status}`);
  }

  // Every read leaves commits no branch names; git clears old ones by itself when there are many.
  async function tidy() {
    try {
      const r = await gitWith('', stopNow.signal, () => {})(['gc', '--auto', '--quiet'], { limit: limits.fetch });
      if (r.status !== 0) d.log(`[merge list] git gc answered ${r.status}; the list is not affected`);
    } catch (e) { if (e.name !== 'AbortError') d.log(`[merge list] the clone was not tidied (${e.message}); the list is not affected`); }
  }

  // ---------- one read ----------

  async function once() {
    const held = heldUntil > clock() ? heldUntil : 0;
    if (held) return unavailable('rate-limited', 'GitHub named a limit earlier; nothing was asked', held);
    let token = null;
    try { token = await d.token(); } catch { /* said below: the fault's own words could hold it */ }
    if (!isAgentToken(token)) return unavailable('internal-error', 'Mako has no agent token it can use; save it again in Mako');
    if (tidying) await tidying;
    stopNow = new AbortController();
    const { signal } = stopNow;
    let why = null, late = false;
    const timer = setTimeout(() => { late = true; stopNow.abort(); }, limits.read);
    const first = (reason) => { why = why || reason; };
    try {
      const git = gitWith(token, signal, first);
      await prepare(git);
      const reader = createMergeListReader({ repo, git, fetch: fetchWith(token, signal, first), now: clock });
      const { details } = reader;
      reader.details = async (rows) => { try { return await details(rows); } catch (e) { first(e.reason); throw e; } };
      const list = await mergeList(reader);
      if (list.ok) { tidying = tidy().finally(() => { tidying = null; }); return list; }
      if (list.code === 'rate-limited') {
        const until = Date.parse(list.resets_at);
        heldUntil = until > clock() ? Math.min(until, clock() + limits.longest) : clock() + limits.hold;
        return unavailable(list.code, list.detail, heldUntil);
      }
      if (signal.aborted) throw new Stop('stopped');
      return why ? { ...list, detail: why } : list;
    } catch (e) {
      if (late) return unavailable('network-error', `the read took longer than ${Math.round(limits.read / MINUTE)} minutes`);
      if (signal.aborted) return unavailable('internal-error', 'the read was stopped');
      if (e instanceof Stop) return unavailable('internal-error', e.message);
      return unavailable('internal-error', `a fault in the merge list's run (${(e && e.name) || 'error'})`);
    } finally { clearTimeout(timer); }
  }

  return {
    repo,
    read() {
      if (!running) running = once().finally(() => { running = null; });
      return running;
    },
    stop() { if (stopNow) stopNow.abort(); },
  };
}

module.exports = { createMergeListRun, onlyReads, LIMITS };
