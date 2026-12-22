'use strict';
// Run: node app/build-mode-ipc.test.js
//
// S95: the build mode switch's IPC (build-mode-ipc.js) on the real store in a temporary folder.
// Only the trusted window's main frame at the entry document may read or set a mode; a payload
// with any other field, a repository not on the rail or a bad request is refused, and nothing is
// written; a set mode reads back with its top-bar line.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuildModeIpcHandlers } = require('./build-mode-ipc');
const { createBuildModeStore } = require('./build-mode-store');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const ENTRY = 'file:///D:/Workspace/agent-command-center/app/renderer/index.html';
function makeWindow() {
  const mainFrame = { url: ENTRY };
  const wc = { mainFrame };
  return { win: { isDestroyed: () => false, webContents: wc }, wc, mainFrame };
}
const ev = (wc, frame) => ({ sender: wc, senderFrame: frame });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-build-mode-ipc-'));
const file = path.join(root, 'build-modes.json');
const store = createBuildModeStore({ file, now: () => new Date('2026-12-11T02:00:00Z') });
const t = makeWindow();
const logs = [];
const h = createBuildModeIpcHandlers({ store, repos: () => ['AgentCommandCenter', 'Other'], entryUrl: ENTRY, getTrustedWindow: () => t.win, log: (l) => logs.push(l) });
const ok = ev(t.wc, t.mainFrame);

process.stdout.write('Reading and setting\n');
let r = h.handleGet(ok, 'AgentCommandCenter');
assert(r.ok && r.mode === 'steady' && r.line === 'Steady' && r.lanes === 2 && r.notice === null, 'nothing set: steady, 2 lanes');
r = h.handleSet(ok, { repo: 'AgentCommandCenter', mode: 'full_tilt', ends: '2026-12-16' });
assert(r.ok && r.mode === 'full_tilt' && r.line === 'Full tilt until 2026-12-16' && r.lanes === 6 && r.sweeper === 'hourly' && r.usage === 'about 95%', 'full tilt with an end date is set and shown with its end');
assert(h.handleGet(ok, 'AgentCommandCenter').mode === 'full_tilt' && h.handleGet(ok, 'Other').mode === 'steady', 'each repository keeps its own mode');
assert(logs.some((l) => /AgentCommandCenter: Full tilt until 2026-12-16/.test(l)), 'a change is logged');
r = h.handleSet(ok, { repo: 'Other', mode: 'steady' });
assert(r.ok && r.mode === 'steady', 'steady is set with no end date');

process.stdout.write('\nRefusals\n');
const before = fs.readFileSync(file, 'utf8');
r = h.handleSet(ok, { repo: 'AgentCommandCenter', mode: 'off' });
assert(!r.ok && r.error === 'refused' && /needs an end date/.test(r.message), 'off without an end date is refused with the reason');
r = h.handleSet(ok, { repo: 'AgentCommandCenter', mode: 'full_tilt', ends: '2026-12-01' });
assert(!r.ok && /already passed/.test(r.message), 'an end date in the past is refused');
assert(h.handleSet(ok, { repo: 'Elsewhere', mode: 'steady' }).error === 'unknown-repo' && h.handleGet(ok, 'Elsewhere').error === 'unknown-repo', 'a repository not on the rail is refused');
for (const bad of [null, 'full_tilt', [], { repo: 'AgentCommandCenter', mode: 'full_tilt', ends: '2026-12-16', lanes: 12 }, { repo: 'AgentCommandCenter', mode: 3 }, { repo: 'AgentCommandCenter', mode: 'off', ends: 20261216 }]) {
  assert(h.handleSet(ok, bad).error === 'invalid-payload', `a payload ${JSON.stringify(bad)} is refused`);
}
assert(fs.readFileSync(file, 'utf8') === before, 'no refused request changed the file');

process.stdout.write('\nOnly the trusted window\n');
const other = makeWindow();
assert(h.handleSet(ev(other.wc, other.mainFrame), { repo: 'AgentCommandCenter', mode: 'off', ends: '2026-12-12' }).error === 'untrusted-sender', 'another window can\'t set a mode');
assert(h.handleGet(ev(t.wc, { url: ENTRY }), 'AgentCommandCenter').error === 'not-main-frame', 'a subframe can\'t read it');
t.mainFrame.url = 'https://example.invalid/';
assert(h.handleSet(ev(t.wc, t.mainFrame), { repo: 'AgentCommandCenter', mode: 'off', ends: '2026-12-12' }).error === 'untrusted-document', 'the trusted window at another document can\'t set it');
t.mainFrame.url = ENTRY;
assert(fs.readFileSync(file, 'utf8') === before, 'nothing was written by an untrusted sender');

process.stdout.write('\nA damaged file\n');
fs.writeFileSync(file, '{ broken');
r = h.handleGet(ok, 'AgentCommandCenter');
assert(r.ok && r.mode === 'steady' && /not valid JSON/.test(r.notice), 'a damaged file shows steady with a notice, never full tilt');
r = h.handleSet(ok, { repo: 'AgentCommandCenter', mode: 'steady' });
assert(!r.ok && r.error === 'refused' && /can't be changed/.test(r.message) && fs.readFileSync(file, 'utf8') === '{ broken', 'a damaged file is not overwritten by the switch');
const thrownLogs = [];
const throwing = createBuildModeIpcHandlers({ store: { effective: () => { throw new Error('clock broke'); }, set: () => {} }, repos: () => ['AgentCommandCenter'], entryUrl: ENTRY, getTrustedWindow: () => t.win, log: (l) => thrownLogs.push(l) });
r = throwing.handleGet(ok, 'AgentCommandCenter');
assert(!r.ok && r.error === 'not-readable' && /clock broke/.test(r.message) && r.mode === undefined, 'a store that throws is not readable, with the reason, never a mode (dispatch refuses on the same throw)');
assert(thrownLogs.length === 1 && /^\[build-mode\] refused get: not-readable \(clock broke\)$/.test(thrownLogs[0]), 'and the reason is logged on the refused line, which main.js logs as an error');

let threw = null;
try { createBuildModeIpcHandlers({ repos: () => [] , entryUrl: ENTRY, getTrustedWindow: () => t.win }); } catch (e) { threw = e; }
assert(threw instanceof Error, 'no store: refused at creation');

const noRail = createBuildModeIpcHandlers({ store, repos: () => { throw new Error('projects folder gone'); }, entryUrl: ENTRY, getTrustedWindow: () => t.win });
assert(noRail.handleGet(ok, 'AgentCommandCenter').error === 'unknown-repo' && noRail.handleSet(ok, { repo: 'AgentCommandCenter', mode: 'steady' }).error === 'unknown-repo', 'a rail that can\'t be read refuses every repository');

process.stdout.write('\nthe app wiring\n');
{
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(main.includes("ipcMain.handle('build-mode-get', (e, repo) => buildModeIpc.handleGet(e, repo));"), 'main.js answers build-mode-get through build-mode-ipc.js');
  assert(main.includes("ipcMain.handle('build-mode-set', (e, payload) => buildModeIpc.handleSet(e, payload));"), 'main.js answers build-mode-set through build-mode-ipc.js');
  assert(/createBuildModeIpcHandlers\(\{[\s\S]{0,400}entryUrl: ENTRY_URL,\s*getTrustedWindow: \(\) => win,/.test(main), 'with the canonical entry URL and the trusted window');
  assert(main.includes("path.join(app.getPath('userData'), 'build-modes.json')"), 'the store is userData/build-modes.json');
  assert(/function railRepoNames\(\) \{[\s\S]{0,500}\.map\(d => d\.name\);[\s\S]{0,300}tlog\([^\n]*'error'\);\s*throw error;/.test(main), 'the rail is the git folders under projectsRoot, by name; an unreadable folder is logged and refuses');
  const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  assert(preload.includes("buildModeGet: (repo) => ipcRenderer.invoke('build-mode-get', repo),") && preload.includes("buildModeSet: (payload) => ipcRenderer.invoke('build-mode-set', payload),"), 'preload exposes both channels');
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nbuild-mode-ipc: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
