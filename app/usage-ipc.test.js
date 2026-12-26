'use strict';
// Run: node app/usage-ipc.test.js
// S11: the `usage-read` channel. Trusted sender first, a size cap before reading, validated numbers
// out, and a visible refusal (once per reason) for a bad file. Also pins the main.js and preload
// wiring, since the handler is only as good as the gate it is built with.

const fs = require('fs');
const path = require('path');
const { createUsageIpc, buildSetupLine } = require('./usage-ipc');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function eq(actual, expected, label) { assert(actual === expected, `${label} (got ${JSON.stringify(actual)})`); }

const NOW = 1792850000000;
const GOOD = JSON.stringify({ v: 1, captured_at: NOW, five_hour: { used_percentage: 42.3, resets_at: 1792860000 }, seven_day: { used_percentage: 18, resets_at: 1793300000 } });
const FILE = 'C:\\Users\\blue\\AppData\\Local\\Mako\\usage.json';
const SCRIPT = 'C:\\Mako\\AgentCommandCenter\\app\\usage\\usage-statusline.js';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';

function make({ trusted = true, stat, read, offerSetup = true, nodePath = NODE, nodeProblem, scriptPath = SCRIPT } = {}) {
  const logs = [];
  const calls = { stat: 0, read: 0 };
  const ipc = createUsageIpc({
    assessSender: () => (trusted ? { ok: true } : { ok: false, reason: 'untrusted-sender' }),
    statFile: (p) => { calls.stat += 1; assert(p === FILE, 'stats the main-owned path'); return stat ? stat() : { size: GOOD.length }; },
    readFile: (p) => { calls.read += 1; assert(p === FILE, 'reads the main-owned path'); return read ? read() : GOOD; },
    filePath: FILE,
    scriptPath,
    offerSetup,
    nodePath,
    nodeProblem,
    logRefusal: (line) => logs.push(line),
  });
  return { ipc, logs, calls };
}
const enoent = () => { const e = new Error(`ENOENT ${FILE}`); e.code = 'ENOENT'; throw e; };

process.stdout.write('\nsetup line\n');
{
  const line = buildSetupLine(SCRIPT, NODE);
  eq(line, '"statusLine": {"type":"command","command":"\\"C:/Program Files/nodejs/node.exe\\" \\"C:/Mako/AgentCommandCenter/app/usage/usage-statusline.js\\""}', 'forward slashes, both paths quoted, valid JSON value');
  const parsed = JSON.parse('{' + line + '}');
  eq(parsed.statusLine.command, '"C:/Program Files/nodejs/node.exe" "C:/Mako/AgentCommandCenter/app/usage/usage-statusline.js"', 'pastes as a valid settings.json member');
  // #593: node is named by its absolute path, never as a bare program name the shell looks up on PATH.
  assert(!/^node\s/.test(parsed.statusLine.command), 'the command doesn\'t start with a bare `node`');
  const { throws } = require('node:assert/strict');
  for (const [bad, label] of [[null, 'no node path'], ['node', 'a bare program name'], ['nodejs\\node.exe', 'a relative path'],
    ['C:\\Program Files\\nodejs\\no"de.exe', 'a path with a quote'],
    ['C:\\Program Files\\nodejs\\node\n.exe', 'a path with a control character'],
    ['C:\\Pro$gram Files\\nodejs\\node.exe', 'a path with $ (Git Bash expands it inside quotes)'],
    ['C:\\Pro`gram Files\\nodejs\\node.exe', 'a path with a backtick'],
    ['C:\\Program Files\\%NODE%\\node.exe', 'a path with % (cmd.exe expands it)'],
    ['C:\\Program Files\\nodejs!\\node.exe', 'a path with !'],
    ['\\\\server\\share\\nodejs\\node.exe', 'a UNC path']]) {
    throws(() => buildSetupLine(SCRIPT, bad), /nodePath must be an absolute path/, `refuses ${label}`);
    assert(true, `buildSetupLine refuses ${label} as the node path`);
  }
  throws(() => buildSetupLine('usage-statusline.js', NODE), /scriptPath must be an absolute path/);
  assert(true, 'buildSetupLine refuses a relative script path');
  throws(() => buildSetupLine('C:\\Ma"ko\\app\\usage\\usage-statusline.js', NODE), /scriptPath must be an absolute path/);
  assert(true, 'buildSetupLine refuses a script path with a quote');
  assert(buildSetupLine('/opt/mako/app/usage/usage-statusline.js', '/usr/bin/node').includes('"\\"/usr/bin/node\\" \\"/opt/mako/app/usage/usage-statusline.js\\""'),
    'POSIX absolute paths work too');
}
{
  // No node.exe in its install folders: no setup line at all (not one that names node through PATH),
  // and the first read says why, once; the figures still show.
  const { ipc, logs } = make({ nodePath: null, nodeProblem: 'node-not-found' });
  eq(ipc.setupLine, undefined, 'no node found: no setup line built');
  const r = ipc.handleRead({});
  assert(r.ok && r.state === 'ok' && !('setupLine' in r), 'no node found: figures shown, no setup line offered');
  eq(r.setupUnavailable, 'node-not-found', 'no node found: the result says why, so the panel can');
  ipc.handleRead({});
  eq(logs.length, 1, 'no node found: said once, not on every poll');
  assert(/^Usage panel: no Set up line \(node-not-found\): node\.exe wasn't found in Program Files\\nodejs/.test(logs[0] || ''), `no node found: the reason is visible (${logs[0]})`);
  const none = make({ nodePath: null, nodeProblem: 'node-not-found', stat: enoent }).ipc.handleRead({});
  assert(none.state === 'not-set-up' && none.setupUnavailable === 'node-not-found' && !('setupLine' in none), 'no node and no file yet: not-set-up, with the reason and no line');
  const bad = make({ nodePath: null, read: () => '{' }).ipc.handleRead({});
  assert(!bad.ok && bad.setupUnavailable === 'node-not-found', 'no node and a bad file: the refusal carries the reason too');
  const untrusted = make({ nodePath: null, trusted: false });
  const ur = untrusted.ipc.handleRead({});
  assert(!untrusted.logs.some((l) => /node\.exe/.test(l)) && !('setupUnavailable' in ur), 'an untrusted sender learns nothing about the setup line');
  const dev = make({ nodePath: null, offerSetup: false });
  const dr = dev.ipc.handleRead({});
  eq(dev.logs.length, 0, 'the dev copy, which offers no setup line, says nothing about node');
  assert(!('setupUnavailable' in dr), 'the dev copy\'s results carry no setup reason (the panel shows the dev-copy note)');
}
{
  // node.exe is there but can't be read: say so, not "install Node.js".
  const { ipc, logs } = make({ nodePath: null, nodeProblem: 'node-executable-unreadable' });
  eq(ipc.handleRead({}).setupUnavailable, 'node-executable-unreadable', 'unreadable node: its own reason');
  assert(/\(node-executable-unreadable\): node\.exe is in Program Files\\nodejs but Mako can't read it/.test(logs[0] || ''), `unreadable node: says it can't be read (${logs[0]})`);
  eq(make({ nodePath: null, nodeProblem: 'helper-unknown' }).ipc.handleRead({}).setupUnavailable, 'node-not-found', 'any other resolve reason reads as not found');
}
{
  // A path the command can't quote never throws at startup (main builds this at module load, before
  // the IPC handlers after it are registered): no line, one logged reason, the figures still show.
  for (const [opts, reason, label] of [
    [{ scriptPath: '\\\\server\\share\\Mako\\app\\usage\\usage-statusline.js' }, 'script-path-unquotable', 'a UNC script path'],
    [{ scriptPath: '\\\\?\\C:\\Mako\\app\\usage\\usage-statusline.js' }, 'script-path-unquotable', 'a \\\\?\\ script path'],
    [{ scriptPath: 'D:\\Ma$ko\\app\\usage\\usage-statusline.js' }, 'script-path-unquotable', 'a script path with $'],
    [{ nodePath: 'C:\\Program Files\\no"dejs\\node.exe' }, 'node-path-unquotable', 'a node path with a quote'],
  ]) {
    let built;
    try { built = make(opts); } catch (err) { assert(false, `${label}: construction threw (${err.message})`); continue; }
    eq(built.ipc.setupLine, undefined, `${label}: no setup line`);
    const res = built.ipc.handleRead({});
    assert(res.ok && res.state === 'ok' && res.setupUnavailable === reason, `${label}: figures shown, reason ${reason}`);
    built.ipc.handleRead({});
    assert(built.logs.length === 1 && built.logs[0].startsWith(`Usage panel: no Set up line (${reason}): `), `${label}: logged once (${built.logs[0]})`);
  }
}

{
  const { throws } = require('node:assert/strict');
  const deps = {
    assessSender: () => ({ ok: true }),
    statFile: () => ({ size: 0 }),
    readFile: () => '',
    filePath: FILE,
    scriptPath: SCRIPT,
    offerSetup: false,
  };
  throws(() => createUsageIpc({ ...deps, filePath: '' }), /filePath is required/);
  throws(() => createUsageIpc({ ...deps, scriptPath: null }), /scriptPath is required/);
  throws(() => createUsageIpc({ ...deps, offerSetup: true, nodePath: undefined }), /nodePath must be a path or null/);
  throws(() => createUsageIpc({ ...deps, offerSetup: true, nodePath: 42 }), /nodePath must be a path or null/);
  throws(() => createUsageIpc({ ...deps, offerSetup: true, nodePath: null, nodeProblem: 7 }), /nodeProblem must be a reason or null/);
  assert(true, 'construction refuses a left-out or non-string nodePath, and a non-string nodeProblem');
}

for (const stats of [undefined, { size: '12' }]) {
  const { ipc, calls, logs } = make({ stat: () => stats });
  eq(ipc.handleRead({}).reason, 'usage-file-too-large', 'invalid stat result refuses before reading');
  eq(calls.read, 0, 'invalid stat result did not trigger a read');
  eq(logs[0], 'Usage panel: usage-file-too-large', 'invalid stat result is visible');
}

process.stdout.write('\nhandleRead\n');
{
  const { ipc, logs, calls } = make({ trusted: false });
  const r = ipc.handleRead({});
  assert(!r.ok && r.reason === 'untrusted-sender' && r.setupLine === undefined, 'untrusted sender refused, with nothing else returned');
  eq(calls.stat + calls.read, 0, 'and no file touched');
  assert(logs.length === 1 && logs[0] === 'Usage read refused: untrusted-sender', 'refusal logged with a constant reason');
}
{
  const { ipc } = make();
  const r = ipc.handleRead({});
  assert(r.ok && r.state === 'ok', 'good file: ok');
  assert(r.fiveHour.usedPercentage === 42.3 && r.fiveHour.resetsAt === 1792860000 && r.sevenDay.usedPercentage === 18 && r.capturedAt === NOW, 'numbers passed through');
  eq(JSON.stringify(Object.keys(r).sort()), JSON.stringify(['capturedAt', 'fiveHour', 'ok', 'setupLine', 'sevenDay', 'state']), 'only the documented fields');
  eq(r.setupLine, buildSetupLine(SCRIPT, NODE), 'carries the setup line: node first, then this copy\'s script');
  assert(r.setupLine.includes('C:/Program Files/nodejs/node.exe\\" \\"C:/Mako/'), 'the offered line names the node.exe main found, then the script');
}
{
  const { ipc, logs } = make({ stat: enoent });
  const r = ipc.handleRead({});
  assert(r.ok && r.state === 'not-set-up' && typeof r.setupLine === 'string', 'no file yet: not-set-up, with the setup line');
  eq(logs.length, 0, 'not-set-up is a state, not an error');
}
{
  const { ipc, logs, calls } = make({ stat: () => ({ size: 5000 }) });
  const r = ipc.handleRead({});
  assert(!r.ok && r.reason === 'usage-file-too-large', 'oversized file refused');
  eq(calls.read, 0, 'without reading it');
  ipc.handleRead({});
  ipc.handleRead({});
  eq(logs.length, 1, 'a repeated refusal is logged once, not on every poll');
  eq(logs[0], 'Usage panel: usage-file-too-large', 'with a constant reason');
}
{
  const { ipc, logs } = make({ read: () => '{"v":1' });
  const r = ipc.handleRead({});
  assert(!r.ok && r.reason === 'usage-file-malformed' && typeof r.setupLine === 'string', 'malformed file refused visibly, setup line still offered');
  eq(logs[0], 'Usage panel: usage-file-malformed', 'logged');
}
{
  let content = '{"v":1';
  const { ipc, logs } = make({ read: () => content });
  ipc.handleRead({});
  content = GOOD;
  assert(ipc.handleRead({}).ok, 'recovers when the file is good again');
  content = '{"v":1';
  ipc.handleRead({});
  eq(logs.length, 2, 'a refusal after a recovery is logged again');
}
{
  const { ipc } = make({ read: () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; } });
  eq(ipc.handleRead({}).reason, 'usage-file-unreadable', 'an unreadable file is refused');
}
{
  // The dev copy (S07) never offers the statusLine setting, but still shows the shared figures.
  const dev = make({ offerSetup: false });
  eq(dev.ipc.setupLine, undefined, 'dev copy: no setup line built');
  const r = dev.ipc.handleRead({});
  assert(r.ok && r.state === 'ok' && r.fiveHour.usedPercentage === 42.3, 'dev copy: figures still shown');
  assert(!('setupLine' in r), 'dev copy: no setup line in an ok result');
  const missing = make({ offerSetup: false, stat: enoent }).ipc.handleRead({});
  assert(missing.ok && missing.state === 'not-set-up' && !('setupLine' in missing), 'dev copy: no setup line when there is no file');
  const bad = make({ offerSetup: false, read: () => '{' }).ipc.handleRead({});
  assert(!bad.ok && !('setupLine' in bad), 'dev copy: no setup line on a refusal');
}
{
  let threw = 0;
  const base = { assessSender: () => ({ ok: true }), statFile: () => ({}), readFile: () => '', filePath: FILE, scriptPath: SCRIPT };
  for (const bad of [{}, { assessSender: () => ({ ok: true }) }, base, Object.assign({}, base, { offerSetup: 'yes' })]) {
    try { createUsageIpc(bad); } catch { threw += 1; }
  }
  eq(threw, 4, 'construction refuses missing dependencies and a non-boolean offerSetup');
}

process.stdout.write('\nwiring\n');
{
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(/const usageIpc = createUsageIpc\(\{\s*assessSender: \(e\) => launcherGate\.assess\(e\),/.test(main), 'main builds the handler on the shared trusted-sender gate');
  assert(/scriptPath: path\.join\(__dirname, 'usage', 'usage-statusline\.js'\)/.test(main), 'the setup line points at this copy\'s status-line script');
  assert(/const usageNode = helpers\.resolve\('node'\);\r?\nconst usageIpc = createUsageIpc\(/.test(main)
    && /nodePath: usageNode && usageNode\.ok === true \? usageNode\.exe : null,/.test(main)
    && /nodeProblem: usageNode && usageNode\.ok === true \? null : \(usageNode && usageNode\.reason\) \|\| null,/.test(main),
    'the setup line\'s node is the one helper-programs finds in its fixed install folders (#593), or null with its reason');
  assert(/offerSetup: instanceProfile\.claudeHooks === true,/.test(main), 'only the copy that may change Claude hooks (stable) offers the setup line');
  assert(/ipcMain\.handle\('usage-read', \(e\) => usageIpc\.handleRead\(e\)\);/.test(main), 'usage-read passes only the event (no renderer payload)');
  const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  assert(/usageRead: \(\) => ipcRenderer\.invoke\('usage-read'\),/.test(preload), 'preload exposes usageRead with no arguments');
}

process.stdout.write(`\nusage-ipc: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
