'use strict';
// Run: node app/pane-jobs.test.js
//
// Issue #1244: a program whose starter has ended is ended with its pane (app/pane-jobs.js, pane-jobs.cs).
//   1. everywhere: what pane-jobs.js tells its helper and says in Logs, with a made-up helper;
//   2. Windows: the real helper and real programs. A stand-in shell starts, each through a starter that
//      ends at once: a server, then a program of the kind that has windows (wscript.exe, as VS Code is
//      one) with a server under it, then a second server. Only the first may be ended.
// The running app, with real panes: quit-leaves-nothing-app-integration.test.js.
// Not covered: VS Code itself, and programs run as administrator.

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const helpers = require('./helper-programs');
const { createPaneJobs, helperArgs, CS_FILE } = require('./pane-jobs');

const LIFE_MS = 90000;
const at = process.argv.indexOf('--as');
if (at > 0) { program(process.argv[at + 1], process.argv[at + 2]); return; }

// ---- the stand-in programs (Windows) ----
function program(kind, dir) {
  const run = (exe, args) => helpers.spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  const start = (as) => run(process.execPath, [__filename, '--as', as, dir]);
  if (kind.startsWith('starter-')) { // starts one program and ends at once
    const what = kind.slice('starter-'.length);
    if (what === 'windowed') run(path.join(process.env.SystemRoot, 'System32', 'wscript.exe'), ['//B', '//E:JScript', path.join(dir, 'windowed.txt')]);
    else start(what);
    return;
  }
  fs.writeFileSync(path.join(dir, `${kind}.pid.tmp`), String(process.pid));
  fs.renameSync(path.join(dir, `${kind}.pid.tmp`), path.join(dir, `${kind}.pid`));
  if (kind === 'under-windowed') fs.writeFileSync(path.join(dir, 'windowed.pid'), String(process.ppid)); // wscript.exe itself
  if (kind === 'shell') process.stdin.on('data', (d) => {
    for (const word of String(d).split(/\s+/).filter(Boolean)) if (word === 'exit') process.exit(0); else start(word);
  });
  setTimeout(() => process.exit(0), LIFE_MS);
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed += 1; process.stderr.write(`  ✗ FAIL: ${name}\n    ${(e && e.stack) || e}\n`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(good, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await good(); if (v) return v; if (Date.now() > end) throw new Error(`not in time: ${what}`); await sleep(100); }
}

// ---- 1. with a made-up helper ----
function fakePty(pid) {
  const e = new EventEmitter();
  const on = (name) => (fn) => { e.on(name, fn); return { dispose: () => e.removeListener(name, fn) }; };
  return { pid, onData: on('data'), onExit: on('exit'), print: () => e.emit('data', 'x'), exit: () => e.emit('exit', { exitCode: 0 }) };
}
function fake(over) {
  const f = { logs: [], sent: [], children: [] };
  const spawn = (exe, args, options) => {
    const c = new EventEmitter();
    Object.assign(c, { exe, args, options, killed: 0, kill: () => { c.killed += 1; } });
    for (const n of ['stdout', 'stderr', 'stdin']) { c[n] = new EventEmitter(); c[n].setEncoding = () => {}; }
    c.stdin.write = (t) => f.sent.push(t);
    c.say = (...lines) => c.stdout.emit('data', lines.map((l) => `${l}\r\n`).join(''));
    f.children.push(c);
    return c;
  };
  f.jobs = createPaneJobs({ platform: 'win32', spawn, exe: () => 'C:\\ps.exe', log: (line, kind) => f.logs.push(`${kind || 'info'}: ${line}`), ...over });
  f.open = (pid) => { const p = fakePty(pid); f.jobs.track(p); return p; };
  return f;
}
const errors = (f) => f.logs.filter((l) => l.startsWith('error'));

async function unit() {
  await test('one helper for all panes; a pane is tracked at its first output and ended at its exit, once', () => {
    const f = fake();
    const a = f.open(11);
    const b = f.open(12);
    assert.equal(f.children.length, 1);
    assert.equal(f.children[0].options.windowsHide, true);
    assert.deepEqual(f.sent, []);
    a.print(); a.print(); b.print(); a.exit(); a.exit();
    assert.deepEqual(f.sent, ['track 1 11\n', 'track 2 12\n', 'end 1\n']);
    f.children[0].say('ready', 'tracked\t1\t3', 'tracked\t2\t1', 'ended\t1\tnode.exe x2\tCode.exe');
    assert.deepEqual(errors(f), []);
    assert.match(f.logs[0], /ended with their pane.*: node\.exe x2$/);
    assert.match(f.logs[1], /left running.*: Code\.exe$/);
  });
  await test('elsewhere than Windows nothing starts; a pane with no output or no process ID is never named to the helper', () => {
    const l = fake({ platform: 'linux' });
    l.open(5).print();
    assert.equal(l.children.length, 0);
    assert.equal(l.jobs.endAll(), null);
    const f = fake();
    const early = f.open(6);
    early.exit(); early.print();
    f.open(0).print();
    f.open('7; x').print();
    assert.deepEqual(f.sent, []);
    assert.equal(errors(f).length, 2);
  });
  await test('Mako\'s end waits for every pane\'s answer, and for nothing when there is none', async () => {
    const f = fake();
    assert.equal(f.jobs.endAll(), null);
    f.open(11).print(); f.open(12).print();
    let over = false;
    const end = f.jobs.endAll(5000).then(() => { over = true; });
    assert.deepEqual(f.sent.slice(2), ['end 1\n', 'end 2\n']);
    f.children[0].say('tracked\t1\t1', 'tracked\t2\t1', 'ended\t1\t\t');
    await sleep(20);
    assert.equal(over, false);
    f.children[0].say('ended\t2\t\t');
    await end;
    assert.deepEqual(f.logs, []);
    assert.equal(f.jobs.endAll(), null);
  });
  await test('a helper that doesn\'t answer holds Mako\'s end only so long, and Logs says so', async () => {
    const f = fake();
    f.open(11).print();
    await f.jobs.endAll(30);
    assert.match(errors(f)[0], /did not wait longer/);
  });
  await test('a refusal is said once, also when the pane has closed by then', async () => {
    const f = fake();
    const p = f.open(11);
    p.print(); p.exit();
    const end = f.jobs.endAll(5000);
    f.children[0].say('refused\t1\tnot a running shell of Mako\'s', 'refused\t1\tthis pane isn\'t tracked');
    await end;
    assert.equal(errors(f).length, 1);
    assert.match(errors(f)[0], /can't be followed \(not a running shell/);
  });
  await test('a helper that stops is said, frees a waiting end, and is started again for a later pane, at most twice', async () => {
    const f = fake();
    f.open(11).print();
    const end = f.jobs.endAll(5000);
    f.children[0].stderr.emit('data', 'csc is\nmissing');
    f.children[0].emit('close', 1);
    await end;
    assert.match(errors(f)[0], /exit 1: csc is missing/);
    for (let i = 0; i < 5; i += 1) { f.open(20 + i); if (f.children[i + 1]) f.children[i + 1].emit('close', 1); }
    assert.equal(f.children.length, 3);
    assert.equal(errors(f).length, 3);
  });
  await test('a helper that can\'t start is an error in Logs, and the pane goes on', () => {
    const f = fake({ exe: () => { throw Object.assign(new Error('x'), { code: 'powershell-not-found' }); } });
    f.open(11).print();
    assert.match(errors(f)[0], /could not start \(powershell-not-found\)/);
    assert.deepEqual(f.sent, []);
  });
  await test('an answer that isn\'t one is an error, and one without end stops the helper', () => {
    const f = fake();
    f.open(11).print();
    f.children[0].say('ended\t9\tnode.exe\t');
    assert.match(errors(f)[0], /unexpected answer/);
    f.children[0].stdout.emit('data', 'x'.repeat(5000));
    assert.equal(f.children[0].killed, 1);
  });
  await test('the helper\'s command names only Mako\'s own file, with a quote in the folder kept a quote', () => {
    const args = helperArgs('D:\\Blue\'s\\pane-jobs.cs');
    assert.equal(args[args.indexOf('-InputFormat') + 1], 'None');
    assert.match(Buffer.from(args[args.length - 1], 'base64').toString('utf16le'), /-LiteralPath 'D:\\Blue''s\\pane-jobs\.cs'; \[MakoPaneJobs\]::Run\(\)$/);
    assert.ok(fs.existsSync(CS_FILE));
  });
  await test('main.js: every pane is tracked where it is spawned, and quitting ends the trees first, then waits', () => {
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const spawn = main.slice(main.indexOf('const pty = Object.freeze({'), main.indexOf('// Video-scout\'s Gemini'));
    assert.match(spawn, /paneJobs\.track\(p\)/);
    const trees = main.indexOf("app.on('before-quit', () => { killPaneTreesOnShutdown(); });");
    const jobs = main.indexOf('paneJobs.endAll()');
    assert.ok(trees > 0 && jobs > trees);
    assert.match(main.slice(jobs, jobs + 400), /pending\.finally\(.*app\.quit\(\)/);
  });
}

// ---- 2. the real helper (Windows) ----
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function real(name, make) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pane-jobs-'));
  const pidOf = (kind) => { const f = path.join(dir, `${kind}.pid`); return fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0; };
  const logs = [];
  let helper;
  const jobs = createPaneJobs({
    platform: 'win32', exe: () => helpers.path('powershell'), log: (l, kind) => logs.push(`${kind || 'info'}: ${l}`),
    spawn: (exe, args, o) => { helper = helpers.spawn(exe, make ? make(args) : args, o); helper.said = ''; helper.stdout.on('data', (d) => { helper.said += d; }); return helper; },
  });
  // JScript for wscript.exe: a server of its own, then it stays.
  const q = (s) => JSON.stringify(s);
  fs.writeFileSync(path.join(dir, 'windowed.txt'), `new ActiveXObject("WScript.Shell").Run(${q(`"${process.execPath}" "${__filename}" --as under-windowed "${dir}"`)}, 0, false); WScript.Sleep(${LIFE_MS});`);
  const shell = helpers.spawn(process.execPath, [__filename, '--as', 'shell', dir], { stdio: ['pipe', 'ignore', 'inherit'] });
  const kinds = ['server', 'under-windowed', 'late-server'];
  try {
    const p = fakePty(shell.pid);
    shell.on('exit', () => p.exit());
    jobs.track(p);
    p.print();
    const t0 = Date.now();
    await until(() => /tracked|refused/.test(helper.said) || errors({ logs }).length, 'the helper\'s answer', 60000);
    process.stdout.write(`    ${name}: the helper answered after ${Date.now() - t0} ms\n`);
    assert.deepEqual(logs, []);
    for (const [starter, kind] of [['starter-server', 'server'], ['starter-windowed', 'under-windowed'], ['starter-late-server', 'late-server']]) {
      shell.stdin.write(`${starter}\n`);
      await until(() => pidOf(kind), `${kind} runs`);
      await sleep(500); // its starter has ended, and the next one is clearly younger
    }
    assert.deepEqual(kinds.filter((k) => !alive(pidOf(k))), [], 'all run before the shell ends');
    shell.stdin.write('exit\n');
    await until(() => /ended\t|refused/.test(helper.said), 'the helper\'s answer to the end');
    await sleep(500);
    const left = kinds.filter((k) => alive(pidOf(k)));
    process.stdout.write(`    ${name}: left running: ${left.join(', ') || 'none'}; ${logs.join(' | ')}\n`);
    return { left, logs };
  } finally {
    if (shell.exitCode === null) shell.kill();
    if (helper) helper.kill();
    for (const k of [...kinds, 'windowed']) if (pidOf(k) && alive(pidOf(k))) process.kill(pidOf(k));
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main() {
  await unit();
  if (process.platform !== 'win32') process.stdout.write('  (the real helper runs on Windows only)\n');
  else {
    await test('Windows: the server let go of is ended; a program with windows, its server, and one younger than it stay and are named', async () => {
      const r = await real('as shipped');
      assert.deepEqual(r.left, ['under-windowed', 'late-server']);
      assert.ok(r.logs.some((l) => /^info: .*ended with their pane.*: node\.exe$/.test(l)), r.logs.join('\n'));
      assert.ok(r.logs.some((l) => /^info: .*left running.*: node\.exe x2, wscript\.exe$/.test(l)), r.logs.join('\n'));
    });
    // Measured once for this PR, then removed: does the job's breakaway setting change what stays in it?
    const other = (args) => { const s = Buffer.from(args[args.length - 1], 'base64').toString('utf16le').replace('::Run()', '::Run($false)'); return [...args.slice(0, -1), Buffer.from(s, 'utf16le').toString('base64')]; };
    await test('Windows, measured: the same with a job that lets nothing break away', async () => { await real('no breakaway', other); });
  }
  process.stdout.write(`\npane-jobs: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main();
