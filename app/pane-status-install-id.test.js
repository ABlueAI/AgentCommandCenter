'use strict';
// Run: node app/pane-status-install-id.test.js
// app/pane-status-install-id.js: a new id only when the file is missing or invalid; any other read
// error leaves the file alone. Real temporary folder; read errors injected through a wrapped fs.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveInstallId, FILE_NAME, ID_UNREADABLE, createIdUnreadableController } = require('./pane-status-install-id');
const { INSTALL_ID_PATTERN } = require('./pane-status/pane-status-settings-doc');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-psid-'));
const idPath = path.join(dir, FILE_NAME);
const REAL = 'a'.repeat(32);
let k = 0;
const randomHex = () => (++k).toString(16).padStart(32, 'b');
function run(fsx) {
  const lines = [];
  const res = resolveInstallId({ fs: fsx || fs, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: (l, kind) => lines.push({ l, kind }), sleep: () => {} });
  return { res, lines };
}

assert(INSTALL_ID_PATTERN.test(REAL) && INSTALL_ID_PATTERN.test(randomHex()), 'the fixture ids match the real pattern');

// Missing: a new id is made, saved and logged as missing.
{
  const { res, lines } = run();
  assert(res.source === 'minted-missing' && fs.readFileSync(idPath, 'utf8').trim() === res.id, 'missing file: a new id is made and saved');
  assert(lines.length === 1 && /no pane-status-install-id yet/.test(lines[0].l), 'missing file: the log says so');
}

// Present and valid: returned as it is, nothing written, nothing logged.
{
  fs.writeFileSync(idPath, REAL + '\n');
  const { res, lines } = run();
  assert(res.id === REAL && res.source === 'file' && lines.length === 0, 'a valid id is kept, with no log line');
}

// Invalid content: replaced, logged as invalid.
{
  fs.writeFileSync(idPath, 'not an id\n');
  const { res, lines } = run();
  assert(res.source === 'minted-invalid' && fs.readFileSync(idPath, 'utf8').trim() === res.id, 'invalid content: replaced with a new id');
  assert(lines.length === 1 && /didn't hold a valid id/.test(lines[0].l) && lines[0].kind === 'error', 'invalid content: the log says so');
}

// Any other read error (Windows holding the file): the file is left alone, the log names the code.
for (const code of ['EBUSY', 'EPERM', 'EACCES', 'EIO']) {
  fs.writeFileSync(idPath, REAL + '\n');
  const wrapped = Object.create(fs);
  let writes = 0;
  wrapped.readFileSync = () => { throw Object.assign(new Error('held'), { code }); };
  wrapped.writeFileSync = (...a) => { writes++; return fs.writeFileSync(...a); };
  const { res, lines } = run(wrapped);
  assert(writes === 0 && fs.readFileSync(idPath, 'utf8').trim() === REAL, `${code}: the saved id is not overwritten (it was before)`);
  assert(res.source === 'temporary' && res.id !== REAL && INSTALL_ID_PATTERN.test(res.id), `${code}: this run gets a temporary id`);
  assert(lines.length === 1 && lines[0].kind === 'error' && lines[0].l.includes(`(${code})`) && /left it as it is/.test(lines[0].l), `${code}: the log names the code and says the file was left alone`);
}

// A brief Windows lock at start-up (a virus scanner holding the file for a moment): the read is tried
// again for about a second, so the real id is kept and pane status stays on for the run.
{
  fs.writeFileSync(idPath, REAL + '\n');
  const wrapped = Object.create(fs);
  let reads = 0;
  wrapped.readFileSync = (...a) => {
    reads += 1;
    if (reads <= 2) throw Object.assign(new Error('held'), { code: 'EBUSY' });
    return fs.readFileSync(...a);
  };
  const waits = [];
  const lines = [];
  const res = resolveInstallId({ fs: wrapped, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: (l, kind) => lines.push({ l, kind }), sleep: (ms) => waits.push(ms) });
  assert(res.id === REAL && res.source === 'file', 'a lock that clears within the retries: the real id is read, not a temporary one');
  assert(reads === 3 && waits.length === 2, 'it waited between the tries and stopped trying once the read worked');
  assert(lines.length === 1 && lines[0].kind === 'routine' && /on try 3/.test(lines[0].l) && lines[0].l.includes('(EBUSY)'), 'the routine log line (console only: it runs before the window) says the read worked on a later try, with the code');
}

// A lock that never clears: about a second of tries in all, then the run's pane status is off.
{
  fs.writeFileSync(idPath, REAL + '\n');
  const wrapped = Object.create(fs);
  let reads = 0;
  wrapped.readFileSync = () => { reads += 1; throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  wrapped.writeFileSync = () => { throw new Error('must not write'); };
  const waits = [];
  const lines = [];
  const res = resolveInstallId({ fs: wrapped, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: (l, kind) => lines.push({ l, kind }), sleep: (ms) => waits.push(ms) });
  const total = waits.reduce((a, b) => a + b, 0);
  assert(res.source === 'temporary' && reads === waits.length + 1, 'a lock that stays: every try fails, then a temporary id');
  assert(total >= 900 && total <= 1200, `the tries span about a second (${total} ms)`);
  assert(lines.length === 1 && /Restart Mako/.test(lines[0].l) && /by hand/.test(lines[0].l), 'the log says to restart Mako and to change nothing by hand');
}

// A wait that throws ends the tries: pane status off for the run, never a thrown start-up.
{
  fs.writeFileSync(idPath, REAL + '\n');
  const wrapped = Object.create(fs);
  wrapped.readFileSync = () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  const lines = [];
  let res;
  try { res = resolveInstallId({ fs: wrapped, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: (l, kind) => lines.push({ l, kind }), sleep: () => { throw new Error('no wait here'); } }); }
  catch { res = null; }
  assert(res && res.source === 'temporary', 'a wait that throws gives the temporary id, not a thrown start-up');
  assert(lines.length === 2 && lines[0].kind === 'error' && /no more tries/.test(lines[0].l) && fs.readFileSync(idPath, 'utf8').trim() === REAL, 'and both lines are errors, with the file left alone');
}

// Held, then gone on a later try (a sync client moved it): treated as missing, a new id is made.
{
  fs.rmSync(idPath, { force: true });
  const wrapped = Object.create(fs);
  let reads = 0;
  wrapped.readFileSync = (...a) => { reads += 1; if (reads === 1) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(...a); };
  const waits = [];
  const res = resolveInstallId({ fs: wrapped, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: () => {}, sleep: (ms) => waits.push(ms) });
  assert(res.source === 'minted-missing' && waits.length === 1 && fs.readFileSync(idPath, 'utf8').trim() === res.id, 'held then missing: one wait, then a new id as for any missing file');
}

// A missing file is not retried: there is nothing to wait for.
{
  fs.rmSync(idPath, { force: true });
  const waits = [];
  const res = resolveInstallId({ fs, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: () => {}, sleep: (ms) => waits.push(ms) });
  assert(res.source === 'minted-missing' && waits.length === 0, 'a missing file is made at once, with no waiting');
}

// With no sleep passed in, the real wait is used, and it really waits.
{
  fs.writeFileSync(idPath, REAL + '\n');
  const wrapped = Object.create(fs);
  let reads = 0;
  wrapped.readFileSync = (...a) => { reads += 1; if (reads === 1) throw Object.assign(new Error('held'), { code: 'EPERM' }); return fs.readFileSync(...a); };
  const t0 = Date.now();
  const res = resolveInstallId({ fs: wrapped, path, userDataPath: dir, pattern: INSTALL_ID_PATTERN, randomHex, log: () => {} });
  assert(res.id === REAL && Date.now() - t0 >= 40, 'the default wait pauses before the next try');
}

// A new id that can't be saved: still returned, and logged.
{
  fs.rmSync(idPath, { force: true });
  const wrapped = Object.create(fs);
  wrapped.writeFileSync = () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };
  const { res, lines } = run(wrapped);
  assert(res.source === 'minted-missing' && lines.some((x) => /couldn't save a new .*ENOSPC/.test(x.l)), 'an id that cannot be saved is logged with its code');
}

// main.js uses this module and no longer has its own copy.
{
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(!/function resolvePaneStatusInstallId/.test(src) && /require\('\.\/pane-status-install-id'\)/.test(src), 'main.js resolves the id through this module');
}

// A temporary id gets the inert controller: it touches nothing (so an installed descriptor and the
// Claude settings stay as they are), shows as unreadable, and refuses every action by a fixed reason.
(async () => {
  const c = createIdUnreadableController();
  const started = await c.start();
  const setup = c.getSetupState();
  assert(started.setupState === 'malformed' && setup.state === 'malformed' && setup.detail === ID_UNREADABLE, 'the inert controller shows the setup as unreadable');
  for (const name of ['install', 'remove', 'clearStaleLock']) {
    const out = await c[name]();
    assert(out.ok === false && out.reason === ID_UNREADABLE, `the inert controller refuses ${name} with ${ID_UNREADABLE}`);
  }
  assert(c.enrollPane('pty1').ok === false && c.releasePane('pty1') === false && c.shutdown() === false, 'the inert controller enrols no pane');
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(/source === 'temporary' \? paneStatusInstallId\.createIdUnreadableController\(\)/.test(src), 'main.js starts the inert controller when the id is temporary');
  assert(/kind === 'error' \? noteCredential\(line\)/.test(src), "main.js queues the id's error lines for Logs (they run before the window exists)");
  finish();
})();

function finish() {
fs.rmSync(dir, { recursive: true, force: true });
process.stdout.write(`\npane-status-install-id: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
}
