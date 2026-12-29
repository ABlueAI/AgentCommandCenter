'use strict';
// Run: node app/composer/merge-list-run.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): one read of the READY TO MERGE list, with a real git, a real
// clone and time limits. GitHub is the reader test's stand-in, and a repository on this disk.

const fs = require('node:fs');
const path = require('node:path');
const { execFile, path: helperPath } = require('../helper-programs.js');
const { createMergeListRun, onlyReads, LIMITS } = require('./merge-list-run.js');
const { QUERIES } = require('./merge-list-read.js');
const { REPO } = require('../commander-read.js');
const { HEAD, MAIN, at, github, must, origin, pull, tmp } = require('../test-helpers/merge-list-github.js');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.log(`  ✗ FAIL: ${label}${got === undefined ? '' : ` (got ${JSON.stringify(got).slice(0, 600)})`}`); }
}

const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
let folders = 0;
// One run on its own new clone. `git(args, next)` may answer in git's place.
function start(prs, o = {}) {
  const hub = github(prs, o);
  const seen = { calls: [], git: [], logs: [], hub };
  seen.dir = o.dir || path.join(tmp, `run${++folders}`);
  let time = Date.parse(at(100));
  seen.wait = (ms) => { time += ms; };
  const run = createMergeListRun({
    repo: REPO, dir: seen.dir, token: o.token || (() => TOKEN), log: (l) => seen.logs.push(l), now: () => time, limits: o.limits,
    originUrl: 'originUrl' in o ? o.originUrl : origin,
    env: { ...process.env, GH_TOKEN: TOKEN, GIT_DIR: path.join(tmp, 'elsewhere'), MAKO_SECRET: 'secret words' },
    fetchImpl: async (url, options) => { seen.calls.push({ url, options }); return o.fetch ? o.fetch(url, options, hub.fetch) : hub.fetch(url, options); },
    gitPath: o.gitPath || (() => helperPath('git')),
    execFile: (file, args, options, done) => {
      seen.git.push({ file, args, options });
      // What git itself said when it failed, for this test's output only.
      const next = () => execFile(file, args, options, (err, stdout, stderr) => { if (err && stderr) console.log(`    git ${args[0]}: ${stderr.trim().split('\n')[0]}`); done(err, stdout, stderr); });
      return o.git ? o.git(args, next, done, options) : next();
    },
  });
  return Object.assign(seen, { run, read: () => run.read() });
}
const command = (args) => args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') || args[0];
const settings = (env) => Object.fromEntries(Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (x, n) => [env[`GIT_CONFIG_KEY_${n}`], env[`GIT_CONFIG_VALUE_${n}`]]));
async function none(label, s, code, why) {
  const l = await s.read();
  assert(l.ok === false && l.code === code && l.text === `merge list unavailable (${code})` && !('ready' in l) && why.test(l.detail), label, l);
  assert(!/a1B2|secret words/.test(JSON.stringify([l, s.logs])), `${label}: neither the answer nor Logs repeats the token or a program's own words`, [l, s.logs]);
}

(async () => {
  // ---------- the whole way, from an empty folder ----------
  {
    const s = start([pull(1), pull(2), pull(6), pull(7)]);
    const [a, b] = await Promise.all([s.read(), s.read()]);
    assert(a.ok && a.ready.join() === '1,2' && a.not_ready.map((x) => x.number).join() === '6,7' && a.main_sha === MAIN, 'the first read makes the clone and gives the list', a);
    assert(a === b && s.hub.asked.filter((x) => /\/pulls\?/.test(x)).length === 2, 'a second call meanwhile gets the same answer, and GitHub is asked once');
    assert(must(s.dir, ['rev-parse', '--is-bare-repository']) === 'true' && fs.readdirSync(s.dir).every((n) => n !== 'a.txt'), 'the clone is bare: no file of a PR is written out');
    assert(must(s.dir, ['rev-parse', 'refs/heads/main']) === MAIN && !fs.existsSync(path.join(s.dir, 'FETCH_HEAD')), 'it has GitHub\'s branches');
    assert(!/a1B2|x-access|remote/.test(fs.readFileSync(path.join(s.dir, 'config'), 'utf8')), 'nothing about the token or the address is saved in it');
    assert(!s.git.some((g) => g.args.join(' ').includes('a1B2') || g.args.join(' ').includes(BASIC)), 'the token is on no command line');
    assert(s.git.every((g) => g.file === helperPath('git') && !('MAKO_SECRET' in g.options.env) && !('GH_TOKEN' in g.options.env) && !('GIT_DIR' in g.options.env)), 'git gets none of Mako\'s other settings');
    assert(s.git.every((g) => g.options.windowsHide && g.options.timeout > 0 && g.options.timeout <= LIMITS.fetch && g.options.signal), 'every git command is hidden and has a time limit');
    assert(s.calls.every(({ url, options: o }) => o.headers.Authorization === `Bearer ${TOKEN}` && o.redirect === 'manual' && o.signal && new URL(url).origin === 'https://api.github.com'), 'every request goes to GitHub with the agents\' token, a time limit and no redirect');

    const before = s.hub.asked.length;
    const again = await s.read();
    assert(again.ok && again !== a && s.hub.asked.length === before * 2, 'the next call reads again: no list is kept', s.hub.asked.length);
    assert(s.git.some((g) => command(g.args) === 'gc') && !s.logs.length, 'the clone is tidied after a read');
  }

  // ---------- the clone ----------
  {
    const s = start([pull(1)]);
    must(origin, ['update-ref', 'refs/heads/gone', HEAD[2]]);
    await s.read();
    const had = must(s.dir, ['for-each-ref', 'refs/heads/gone']);
    must(origin, ['update-ref', '-d', 'refs/heads/gone']);
    const l = await s.read();
    assert(had && l.ok && !must(s.dir, ['for-each-ref', 'refs/heads/gone']), 'a branch deleted on GitHub leaves the clone at the next read', l);

    const mine = path.join(tmp, 'mine');
    fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'notes.txt'), 'x');
    const other = start([pull(1)], { dir: mine });
    await none('a folder that holds something else', other, 'internal-error', /holds something else/);
    assert(fs.readdirSync(mine).join() === 'notes.txt' && !other.calls.length, 'it is left as it was, and nothing is asked');

    must(s.dir, ['config', 'remote.origin.url', path.join(tmp, 'clone')]);
    await none('a clone that names another repository', s, 'internal-error', /of another repository/);
    const file = path.join(tmp, 'a-file'); fs.writeFileSync(file, 'x');
    await none('a folder that is a file', start([pull(1)], { dir: file }), 'internal-error', /could not be (read|made)/);
    await none('a repository that isn\'t there', start([pull(1)], { originUrl: path.join(tmp, 'nowhere') }), 'internal-error', /^git fetch answered 128$/);
  }

  // ---------- git ----------
  const answers = (name, stdout, err = null) => (args, next, done) => ((name === '--version' ? args[0] === name : command(args) === name) ? void setImmediate(done, err, stdout) : next());
  const version = (v) => start([pull(1)], { git: answers('--version', `git version ${v}\n`) });
  await none('a git before 2.38', version('2.37.9.windows.1'), 'internal-error', /^git 2\.37 is too old: the merge list needs git 2\.38 or later$/);
  await none('a git 1', version('1.99.0'), 'internal-error', /too old/);
  await none('git fails at once', start([pull(1)], { git: answers('--version', '', Object.assign(new Error('secret words'), { code: 128 })) }), 'internal-error', /^git --version answered 128$/);
  await none('something else named git', version('?'), 'internal-error', /didn't say its version/);
  for (const v of ['2.38.0.windows.1', '3.0.0']) assert((await version(v).read()).ok, `git ${v} is new enough`);
  const gone = (args, next, done) => setImmediate(done, Object.assign(new Error('secret words'), { code: 'ENOENT' }), '');
  await none('no git', start([pull(1)], { git: gone }), 'internal-error', /^git was not found$/);
  await none('no git where Mako looks', start([pull(1)], { gitPath: () => { throw new Error('secret words'); } }), 'internal-error', /^git was not found$/);
  await none('git can\'t be started', start([pull(1)], { git: () => { throw new Error('secret words'); } }), 'internal-error', /^git could not start$/);
  await none('git writes too much', start([pull(1), pull(7)], { git: answers('merge-tree', '', Object.assign(new Error('secret words'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true })) }), 'bad-response', /^git merge-tree wrote more than Mako reads$/);
  // A real program that hangs, stopped by the real time limit.
  const hangs = (name) => (args, next, done, options) => (command(args) === name ? execFile(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options, done) : next());
  await none('git hangs', start([pull(1)], { git: hangs('rev-list'), limits: { git: 5000 } }), 'bad-response', /^git rev-list was stopped: it took too long$/);
  {
    const s = start([pull(1)], { git: answers('gc', '', Object.assign(new Error('secret words'), { code: 1 })) });
    const l = await s.read();
    await s.read();
    assert(l.ok && /git gc answered 1; the list is not affected/.test(s.logs[0]), 'a failed tidying is in Logs and changes no list', s.logs);
  }
  {
    // On GitHub itself: https only, the token for git's fetch alone, and never Blue's stored login.
    const s = start([pull(1)], { originUrl: undefined, git: (args, next, done) => (args[0] === 'fetch' ? void setImmediate(done, Object.assign(new Error('secret words'), { code: 128 }), '') : next()) });
    await none('GitHub refuses git', s, 'internal-error', /^git fetch answered 128$/);
    const envOf = (name) => s.git.find((g) => command(g.args) === name).options.env;
    const [net, local] = [envOf('fetch'), envOf('init')];
    assert(net.GIT_ALLOW_PROTOCOL === 'https' && local.GIT_ALLOW_PROTOCOL === 'none', 'git\'s fetch may use https only, every other command no network');
    const c = settings(net);
    assert(c['remote.origin.url'] === `https://github.com/${REPO}.git` && c['http.https://github.com/.extraHeader'] === `Authorization: Basic ${BASIC}` && c['http.followRedirects'] === 'false', 'it goes to this repository on github.com with the token, and follows no redirect');
    assert(c['credential.helper'] === '' && net.GIT_CONFIG_GLOBAL === path.join(s.dir, 'no-settings') && !fs.existsSync(net.GIT_CONFIG_GLOBAL) && net.GIT_TERMINAL_PROMPT === '0', 'Blue\'s own login is never asked for, and nothing waits at a prompt');
    assert(!JSON.stringify(local).includes(BASIC) && !JSON.stringify(local).includes('a1B2'), 'the other commands don\'t get the token');
  }

  // ---------- GitHub ----------
  await none('no agent token', start([pull(1)], { token: () => null }), 'internal-error', /no agent token/);
  await none('key setup fails', start([pull(1)], { token: () => { throw new Error('secret words'); } }), 'internal-error', /no agent token/);
  {
    const s = start([pull(1)], { token: () => 'x' });
    await s.read();
    assert(!s.calls.length && !s.git.length, 'without one nothing is started');
  }
  // GitHub never answers: the real time limit of one call ends it.
  const never = (url, options) => new Promise((resolve, reject) => { const t = setInterval(() => {}, 1000); options.signal.addEventListener('abort', () => { clearInterval(t); reject(options.signal.reason); }); });
  await none('GitHub gives no answer', start([pull(1)], { fetch: never, limits: { call: 300 } }), 'network-error', /GitHub answered nothing/);
  await none('GitHub says no', start([pull(1)], { odd: (u) => (/\/pulls\?/.test(u) ? { status: 404, data: {} } : null) }), 'http-error', /GitHub answered 404/);
  {
    const limit = (headers) => ({ odd: (u) => (/\/files\?/.test(u) ? { status: 403, data: {}, headers: { 'x-ratelimit-remaining': '0', ...headers } } : null) });
    const reset = Date.parse(at(130));
    const s = start([pull(1)], limit({ 'x-ratelimit-reset': String(reset / 1000) }));
    const l = await s.read();
    assert(l.code === 'rate-limited' && l.resets_at === at(130), 'a rate limit says when it ends', l);
    const asked = s.calls.length, ran = s.git.length;
    s.wait(29 * 60000);
    const held = await s.read();
    assert(held.code === 'rate-limited' && held.resets_at === at(130) && !('ready' in held) && s.calls.length === asked && s.git.length === ran, 'until then nothing is asked, by git either', held);
    s.wait(2 * 60000);
    await s.read();
    assert(s.calls.length > asked, 'after it GitHub is asked again');
    const t = start([pull(1)], limit({}));
    assert((await t.read()).resets_at === new Date(Date.parse(at(100)) + LIMITS.hold).toISOString(), 'a limit with no end time holds for a quarter of an hour');
    const far = start([pull(1)], limit({ 'x-ratelimit-reset': '99999999999' }));
    assert((await far.read()).resets_at === new Date(Date.parse(at(100)) + LIMITS.longest).toISOString(), 'a time far away holds for two hours at most');
  }
  {
    // The door itself: whatever asks, only a read of this repository leaves Mako.
    const door = (u, o = {}) => onlyReads(REPO, u, o);
    const s = start([pull(1)]);
    const api = `https://api.github.com/repos/${REPO}`;
    assert(door(`${api}/pulls?state=open`) && door('https://api.github.com/graphql', { method: 'POST', body: JSON.stringify({ query: QUERIES.pr, variables: {} }) }), 'a read of this repository passes');
    const no = [[`${api}/pulls/1/merge`, { method: 'PUT' }], [`${api}/issues/1/comments`, { method: 'POST', body: '{}' }], [`${api}/x`, { method: 'DELETE' }], [`${api}/../other/pulls`], [`${api}/%2e%2e/other/pulls`], [`${api}x/pulls`],
      ['https://api.github.com/user'], ['http://api.github.com/graphql'], [`https://api.github.com@evil.example/repos/${REPO}/pulls`], ['https://api.github.com/graphql', { method: 'POST', body: JSON.stringify({ query: 'mutation { x }' }) }],
      ['https://api.github.com/graphql', { method: 'POST', body: JSON.stringify({ query: `${QUERIES.pr} mutation x { y }` }) }], ['https://api.github.com/graphql', { method: 'POST', body: 'x' }], ['https://api.github.com/graphql', { method: 'POST', body: 'null' }], ['not an address']];
    for (const [u, o] of no) assert(door(u, o) === false, `refused: ${(o && o.method) || 'GET'} ${u.slice(0, 80)}`);
    await s.read();
    assert(s.calls.every(({ url, options }) => door(url, options)), 'everything the reader asks for passes it');
  }

  // ---------- the end of a read ----------
  {
    const s = start([pull(1)], { fetch: never, limits: { read: 3000 } });
    await none('the whole read takes too long', s, 'network-error', /took longer than/);
    const t = start([pull(1)], { git: hangs('init') });
    const reading = t.read();
    setTimeout(() => t.run.stop(), 700);
    const l = await reading;
    assert(l.ok === false && l.detail === 'the read was stopped', 'closing Mako ends a read and the git it runs', l);
    start([pull(1)]).run.stop();
  }
  for (const [name, bad] of [['repo', 'x'], ['dir', ''], ['token', null], ['fetchImpl', null], ['execFile', null], ['gitPath', null], ['log', null]]) {
    let threw = false;
    try { createMergeListRun({ repo: REPO, dir: tmp, token() {}, fetchImpl() {}, execFile() {}, gitPath() {}, log() {}, [name]: bad }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `it can't be made without ${name}`);
  }

  console.log(`merge-list-run: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
