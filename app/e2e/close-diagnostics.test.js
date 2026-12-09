'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`close-diagnostics: ${passed} passed, ${failed} failed\n`));

const diag = require('./close-diagnostics');
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
// A stand-in for the shared process boundary: it resolves PowerShell to System32's absolute path.
const HELPERS = { path: (name) => { assert.equal(name, 'powershell'); return PS; }, execFileSync: () => { throw new Error('use exec'); } };

const LISTING = [
  '1 0 init',
  '100 1 electron.exe',
  '101 100 electron.exe',
  '102 100 powershell.exe',
  '103 102 node.exe',
  '104 103 conhost.exe',
  '200 1 unrelated.exe',
  'not a process line',
  '',
].join('\r\n');

test('a process listing parses into rows and skips lines that do not fit', () => {
  const rows = diag.parseProcessRows(LISTING);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[1], { pid: 100, ppid: 1, name: 'electron.exe' });
  assert.deepEqual(diag.parseProcessRows('  7   3   name with spaces  '), [{ pid: 7, ppid: 3, name: 'name with spaces' }]);
  assert.deepEqual(diag.parseProcessRows(undefined), []);
});

test('the tree is the root and everything under it, breadth first, and never an unrelated process', () => {
  const tree = diag.descendants(diag.parseProcessRows(LISTING), 100);
  assert.deepEqual(tree.map((r) => r.pid), [100, 101, 102, 103, 104]);
  assert.deepEqual(diag.descendants(diag.parseProcessRows(LISTING), 999), [], 'an unknown root has no tree');
  // A root that already exited, whose children still name it as their parent (Windows keeps a dead
  // parent's ParentProcessId): the children are still listed.
  assert.deepEqual(diag.descendants(diag.parseProcessRows('300 77 conhost.exe\n301 300 node.exe\n9 1 other'), 77).map((r) => r.pid), [300, 301]);
  // A cycle in the listing (pid reuse) is taken once and ends.
  const cyclic = diag.parseProcessRows('5 6 a\n6 5 b');
  assert.deepEqual(diag.descendants(cyclic, 5).map((r) => r.pid), [5, 6]);
});

test('the process-list command is System32 PowerShell CIM on Windows and ps by absolute path elsewhere', () => {
  const win = diag.processListCommand('win32', { helpers: HELPERS });
  assert.equal(win.file, PS, 'the boundary\'s absolute path, never a bare name');
  assert.match(win.args.join(' '), /Get-CimInstance Win32_Process/);
  assert.deepEqual(diag.processListCommand('linux', { exists: (p) => p === '/usr/bin/ps' }),
    { file: '/usr/bin/ps', args: ['-A', '-o', 'pid=,ppid=,comm='] });
  assert.equal(diag.processListCommand('linux', { exists: () => true }).file, '/bin/ps');
  assert.throws(() => diag.processListCommand('linux', { exists: () => false }), { code: 'ps-not-found' });
  const missing = { path: () => { throw Object.assign(new Error('powershell-not-found'), { code: 'powershell-not-found' }); } };
  assert.equal(diag.describeStuckClose({ pid: 100, platform: 'win32', helpers: missing }).summary,
    'process tree unavailable (powershell-not-found)', 'a missing PowerShell is reported, never looked up on PATH');
  assert.equal(diag.describeStuckClose({ pid: 100, platform: 'linux', exists: () => false }).summary,
    'process tree unavailable (ps-not-found)');
});

test('the real boundary refuses a bare name, so the listing can only run by absolute path', () => {
  const helpers = require('../helper-programs.js');
  assert.throws(() => helpers.execFileSync('powershell.exe', []), { code: 'helper-path-invalid' });
  assert.throws(() => helpers.execFileSync('ps', []), { code: 'helper-path-invalid' });
  const src = require('node:fs').readFileSync(path.join(__dirname, 'close-diagnostics.js'), 'utf8');
  assert.ok(!/['"](?:node:)?child_process['"]/.test(src), 'close-diagnostics.js never imports child_process itself');
});

test('the report names what is alive, the windows and main\'s last lines, and a short summary', () => {
  let called = null;
  const exec = (file, args, opts) => { called = { file, args, opts }; return LISTING; };
  const mainOut = Array.from({ length: 30 }, (_, n) => `line ${n}`).join('\n') + '\n\n[process-tree] shutdown: ' + 'x'.repeat(500);
  const r = diag.describeStuckClose({ pid: 100, windowUrls: ['file:///app/index.html'], mainOut, platform: 'win32', exec, helpers: HELPERS });
  assert.equal(called.file, PS);
  assert.equal(called.opts.timeout, diag.PROCESS_LIST_TIMEOUT_MS, 'the listing itself is time-bounded');
  assert.equal(r.summary, '5 process(es) alive: electron.exe, powershell.exe, node.exe, conhost.exe');
  assert.ok(r.lines.includes('process tree under 100: 5 alive'));
  assert.ok(r.lines.includes('  103 (parent 102) node.exe'));
  assert.ok(!r.lines.some((l) => l.includes('unrelated')), 'an unrelated process is never listed');
  assert.ok(r.lines.includes('windows: 1 open') && r.lines.includes('  file:///app/index.html'));
  const tailAt = r.lines.findIndex((l) => l.startsWith("main's last"));
  assert.equal(r.lines[tailAt], `main's last ${diag.MAX_TAIL_LINES} log line(s):`);
  const tail = r.lines.slice(tailAt + 1);
  assert.equal(tail.length, diag.MAX_TAIL_LINES);
  assert.ok(tail[tail.length - 1].startsWith('  [process-tree] shutdown:'), 'the last line main wrote is last');
  assert.ok(tail.every((l) => l.length <= diag.MAX_LINE_CHARS + 2), 'each line is bounded');
});

test('a long tree is capped, and says how many more there were', () => {
  const rows = ['1 0 root'].concat(Array.from({ length: 60 }, (_, n) => `${n + 2} 1 child${n}`)).join('\n');
  const r = diag.describeStuckClose({ pid: 1, windowUrls: [], mainOut: '', exec: () => rows, platform: 'linux', exists: () => true });
  assert.ok(r.lines.includes('process tree under 1: 61 alive'));
  assert.ok(r.lines.includes(`  ... and ${61 - diag.MAX_PROCESSES} more`));
  assert.equal(r.summary, `61 process(es) alive: root, ${Array.from({ length: diag.MAX_SUMMARY_NAMES - 1 }, (_, n) => `child${n}`).join(', ')} +${61 - diag.MAX_SUMMARY_NAMES} more`,
    'the summary stays one short line');
  assert.ok(r.lines.includes('windows: 0 open'));
});

test('a part that cannot be read says why, and describing never throws', () => {
  const failing = () => { throw Object.assign(new Error('spawn powershell.exe ENOENT\nmore'), { code: 'ENOENT' }); };
  const r = diag.describeStuckClose({ pid: 100, windowUrls: null, windowsError: 'Target closed\nstack', mainOut: undefined, exec: failing, platform: 'win32', helpers: HELPERS });
  assert.equal(r.summary, 'process tree unavailable (ENOENT)');
  assert.ok(r.lines.includes('windows: unavailable (Target closed)'), 'the windows failure says why');
  assert.ok(diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 100, exec: failing }).lines.includes('windows: unavailable'));
  // A non-zero exit names its status and first stderr line, not execFileSync's command-line message.
  const exited = () => { throw Object.assign(new Error('Command failed: powershell.exe -NoProfile ...\nAccess denied'), { status: 1, stderr: '\nAccess denied\nmore', stdout: '' }); };
  assert.equal(diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 100, exec: exited }).summary, 'process tree unavailable (exit 1: Access denied)');
  // ...and if it still printed the listing, that listing is used, with how it exited.
  const partial = () => { throw Object.assign(new Error('Command failed'), { status: 1, stderr: 'one process failed', stdout: LISTING }); };
  const p = diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 100, exec: partial });
  assert.equal(p.summary, '5 process(es) alive: electron.exe, powershell.exe, node.exe, conhost.exe');
  assert.ok(p.lines.includes('process tree under 100: 5 alive (listing exit 1: one process failed)'));
  // A listing cut off before it reached the stuck tree says it failed, never "no process left alive".
  const cutOff = () => { throw Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT', stdout: '1 0 init\n200 1 unrelated.exe\n' }); };
  const c = diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 100, exec: cutOff });
  assert.equal(c.summary, 'process tree unavailable (ETIMEDOUT)');
  assert.ok(!c.lines.some((l) => /nothing alive/.test(l)));
  const timedOut = () => { throw Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT', stdout: '' }); };
  assert.equal(diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 100, exec: timedOut }).summary, 'process tree unavailable (ETIMEDOUT)');
  assert.ok(r.lines.includes("main's last 0 log line(s):"));
  for (const pid of [undefined, 0, -1, 1.5, '100']) {
    const n = diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid, exec: () => LISTING });
    assert.equal(n.summary, 'process tree unavailable (no process id)', 'pid ' + JSON.stringify(pid));
  }
  const gone = diag.describeStuckClose({ platform: 'win32', helpers: HELPERS, pid: 999, windowUrls: [], exec: () => LISTING });
  assert.equal(gone.summary, 'no process left alive');
});

test('on this machine, the real process list finds a live child and its grandchild by name', async () => {
  // A node parent that starts a node grandchild and waits; both stay alive until killed.
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});"
    + "process.stdout.write(String(c.pid)+'\\n');setTimeout(()=>{},60000);";
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  let grandchild = null;
  try {
    grandchild = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('the fixture never started its child')), 15000);
      parent.stdout.once('data', (b) => { clearTimeout(t); resolve(Number(String(b).trim())); });
    });
    const r = diag.describeStuckClose({ pid: parent.pid, windowUrls: [], mainOut: '' });
    assert.ok(!/unavailable/.test(r.summary), r.summary);
    const pids = r.lines.filter((l) => /^ {2}\d+ \(parent/.test(l)).map((l) => Number(l.trim().split(' ')[0]));
    assert.ok(pids.includes(parent.pid), 'the root is listed: ' + r.lines.join(' | '));
    assert.ok(pids.includes(grandchild), 'its child is listed: ' + r.lines.join(' | '));
    assert.match(r.summary, new RegExp(path.basename(process.execPath, path.extname(process.execPath)), 'i'));
  } finally {
    // Both, whatever happened: killing the parent never kills its child on Windows.
    if (grandchild) { try { process.kill(grandchild); } catch { /* already gone */ } }
    parent.kill();
  }
});

test('cut-checks.js describes a stuck copy before it kills it, and puts the summary in the failed check', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, 'cut-checks.js'), 'utf8');
  const close = src.slice(src.indexOf('m.close = async () => {'), src.indexOf('// Main\'s own console lines'));
  assert.ok(close.length > 0, 'the close helper is found');
  const describeAt = close.indexOf('closeDiagnostics.describeStuckClose({ pid: proc.pid, windowUrls, windowsError, mainOut: m.mainOut })');
  const killAt = close.indexOf('proc.kill()');
  assert.ok(describeAt !== -1 && killAt !== -1 && describeAt < killAt, 'the report is taken before the kill');
  const guardAt = close.indexOf('if (closed === null) return;');
  assert.ok(guardAt !== -1 && guardAt < describeAt, 'only when the close did not finish');
  const catchAt = close.indexOf("diag = { summary: `close report failed: ${oneLine(e)}`, lines: [] };");
  assert.ok(catchAt > describeAt && catchAt < killAt, 'a report that throws is caught before the kill, so the kill always runs');
  assert.match(close, /for \(const line of diag\.lines\) process\.stdout\.write/, 'the full report goes to the log');
  assert.match(close, /copy closed cleanly`, false, `\$\{closed\}; \$\{killed\}\$\{diag \? `; \$\{diag\.summary\}` : ''\}`/,
    'the failed check keeps the timeout and the kill first, then the summary');
});
