'use strict';
// Run: node app/claude-trust.test.js
//
// S96: the trust entry Mako writes for the apps pane's `rooms` folder (app/claude-trust.js), and
// main.js's writer (pretrustFolder) run for real against a temporary USERPROFILE, so the real
// `~/.claude.json` is never touched. Blue's first use on 2026-12-22 asked "do you trust this
// folder?" on every opening; the stand-in Claude Code in the e2e smoke never asks, so this test
// checks the written entry itself.

const fs = require('fs');
const os = require('os');
const path = require('path');
const trust = require('./claude-trust');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function throwsCode(fn, code) { try { fn(); return false; } catch (e) { return e.code === code; } }

const ROOMS = 'C:\\Users\\blue\\AppData\\Roaming\\Mako\\connected-apps\\rooms';
const KEY = 'C:/Users/blue/AppData/Roaming/Mako/connected-apps/rooms';

// ---- the pure part ---------------------------------------------------------------------------------
{
  assert(trust.trustKey(ROOMS) === KEY, 'key: forward slashes, as Claude Code stores it');
  const fresh = JSON.parse(trust.withTrust(null, ROOMS));
  assert(Object.keys(fresh.projects).length === 1 && fresh.projects[KEY].hasTrustDialogAccepted === true,
    'no file: one entry, the rooms folder, trusted');
  assert(JSON.stringify(Object.keys(fresh.projects[KEY]).sort()) === JSON.stringify(Object.keys(trust.TRUST_FIELDS).sort()),
    'the entry has the same fields as the output sandbox entry main.js writes');
  assert(fresh.projects[KEY].allowedTools.length === 0 && Object.keys(fresh.projects[KEY].mcpServers).length === 0,
    'the entry allows no tool and adds no MCP server');

  const existing = JSON.stringify({ numStartups: 7, oauthAccount: { a: 1 }, projects: { 'D:/code/shop': { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls)'] }, [KEY]: { hasTrustDialogAccepted: false, lastCost: 3 } } });
  const merged = JSON.parse(trust.withTrust(existing, ROOMS));
  assert(merged.numStartups === 7 && merged.oauthAccount.a === 1, 'every other key in the file is kept');
  assert(merged.projects['D:/code/shop'].allowedTools[0] === 'Bash(ls)', 'other projects are kept as they were');
  assert(merged.projects[KEY].hasTrustDialogAccepted === true && merged.projects[KEY].lastCost === 3,
    'an existing entry for the folder keeps its fields and gets the trust flag');
  assert(Object.keys(merged.projects).length === 2, 'nothing wider is trusted: no parent, no other folder');

  const two = JSON.parse(trust.withTrust(null, [ROOMS, ROOMS, 'C:\\Users\\BLUE~1\\AppData\\Roaming\\Mako\\connected-apps\\rooms']));
  assert(Object.keys(two.projects).length === 2, 'the same folder under its real spelling adds one entry, a repeat none');

  assert(throwsCode(() => trust.withTrust('{not json', ROOMS), 'UNPARSEABLE'), 'a file that is not JSON refuses (never overwritten)');
  assert(throwsCode(() => trust.withTrust('[1]', ROOMS), 'UNPARSEABLE'), 'a file that is not an object refuses');
  assert(throwsCode(() => trust.withTrust('{"projects":[1]}', ROOMS), 'UNPARSEABLE'), 'a malformed projects entry refuses');
  assert(throwsCode(() => trust.withTrust(null, ''), 'BAD_PATH') && throwsCode(() => trust.withTrust(null, 'a\nb'), 'BAD_PATH'), 'a bad path refuses');
  assert(trust.isTrusted(trust.withTrust(null, ROOMS), ROOMS) && !trust.isTrusted('{}', ROOMS) && !trust.isTrusted('nope', ROOMS), 'isTrusted reads the flag');
}

// ---- main.js's writer, for real, in a temporary home -------------------------------------------------
{
  // A Windows checkout has CRLF line endings (.gitattributes text=auto).
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf('async function pretrustFolder(dir) {');
  assert(start !== -1, 'main.js has pretrustFolder');
  const end = src.indexOf('\n}\n', start);
  assert(end > start, 'pretrustFolder ends where it should');
  const body = src.slice(start, end + 2);
  assert(/claudeJsonLock = new Promise/.test(body) && /await prev/.test(body) && /finally \{\s*release\(\);/.test(body),
    'pretrustFolder takes the same ~/.claude.json lock as the sandbox entry and always releases it');
  assert(/claudeJsonWrite\.writeClaudeJson\(/.test(body) && /withTrust\(raw, \[dir, real\]\)/.test(body),
    'pretrustFolder reads inside the lock and writes through claude-json-write (flush, second read, rename)');
  assert(/trustFolder: \(dir\) => pretrustFolder\(dir\)/.test(src), 'the apps pane controller gets pretrustFolder');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-trust-'));
  const rooms = path.join(home, 'userdata', 'connected-apps', 'rooms');
  fs.mkdirSync(rooms, { recursive: true });
  const fakeApp = { getPath: () => home };
  const factory = new Function('path', 'fs', 'crypto', 'app', 'process', 'tlog', 'claudeTrust', 'claudeJsonWrite',
    `let claudeJsonLock = Promise.resolve();\n${body}\nreturn pretrustFolder;`);
  const pretrust = factory(path, fs, require('crypto'), fakeApp, { env: { USERPROFILE: home }, pid: 1 }, () => {}, trust, require('./claude-json-write'));
  const file = path.join(home, '.claude.json');
  (async () => {
    fs.writeFileSync(file, JSON.stringify({ keep: true, projects: { 'X:/other': { hasTrustDialogAccepted: true } } }));
    await Promise.all([pretrust(rooms), pretrust(rooms)]);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(data.keep === true && data.projects['X:/other'] && trust.isTrusted(JSON.stringify(data), rooms),
      'written for real: the rooms folder is trusted and the rest of the file is kept');
    assert(fs.readdirSync(home).filter((f) => f.endsWith('.tmp')).length === 0, 'no temp file is left');
    fs.writeFileSync(file, '{broken');
    let code = null;
    try { await pretrust(rooms); } catch (e) { code = e.code; }
    assert(code === 'UNPARSEABLE' && fs.readFileSync(file, 'utf8') === '{broken', 'a broken file refuses and is left as it was');
    fs.rmSync(home, { recursive: true, force: true });
    process.stdout.write(`\nclaude-trust: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  })().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e && e.stack}\n`); process.exit(1); });
}
