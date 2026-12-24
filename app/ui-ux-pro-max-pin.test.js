'use strict';
// Issue #734 (S14's follow-up): UI UX Pro Max's core skill folder is installed at
// `.claude/skills/ui-ux-pro-max/`, pinned at nextlevelbuilder/ui-ux-pro-max-skill@4f2dbb6
// (docs/DESIGN-BRIEF-1.1.md question 14 and section 10; Blue's decision sheet, 2026-11-16:
// "the core skill folder only, pinned at `4f2dbb6`"). This test keeps the folder exactly that
// pin: every file's git blob hash must match upstream's (app/ui-ux-pro-max-pin.json, read from
// upstream's own tree), with one named local change in SKILL.md, and nothing added or missing.
// It also keeps the shipped scripts offline and the plugin, CLI and `stack` parts out.

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.join(__dirname, '..');
const pin = JSON.parse(fs.readFileSync(path.join(__dirname, 'ui-ux-pro-max-pin.json'), 'utf8'));
const skillDir = path.join(repoRoot, pin.folder);

// The one local change: upstream's SKILL.md roots the search command at `${CLAUDE_PLUGIN_ROOT}`,
// which only a plugin install sets. As a project skill it is unset, so the command would point at
// `/.claude/...`. Mako's copy roots it at the repository (worktree) root instead.
const PLUGIN_FORM = '${CLAUDE_PLUGIN_ROOT}/.claude/skills/ui-ux-pro-max/';
const LOCAL_FORM = '.claude/skills/ui-ux-pro-max/';

// Python writes __pycache__ when the skill runs; it is ignored by git and not part of the pin.
const IGNORED_DIRS = new Set(['__pycache__']);

function gitBlobHash(buf) {
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

// A Windows checkout (`* text=auto`) turns LF into CRLF in the working tree; git hashes the LF
// form. No upstream file at the pin contains a CR (checked when the pin was written), so turning
// CRLF back into LF gives upstream's bytes.
function readLf(file) {
  return Buffer.from(fs.readFileSync(file).toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) out.push(...listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`));
    } else {
      out.push(prefix + entry.name);
    }
  }
  return out;
}

let passed = 0, failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL - ${name}\n    ${err.message}`);
  }
}

console.log('ui-ux-pro-max-pin.test.js');

check('the pin names the decided commit and folder', () => {
  assert.strictEqual(pin.upstream, 'nextlevelbuilder/ui-ux-pro-max-skill');
  assert.ok(pin.commit.startsWith('4f2dbb6'), `pinned commit is ${pin.commit}, not 4f2dbb6`);
  assert.strictEqual(pin.folder, '.claude/skills/ui-ux-pro-max');
  assert.ok(Object.keys(pin.files).length > 0, 'the pin lists no files');
});

// Git's tree object for a folder: entries sorted as git sorts them (a folder compares as its name
// plus "/"), each `<mode> <name>\0<20-byte hash>`. Hashing the tree built from the pin's file
// list gives one value, `pin.folderTree`, that anyone can compare with upstream:
// `git rev-parse 4f2dbb67e64969a9a30ab00742f2d55d66ddec2b:.claude/skills/ui-ux-pro-max`.
function gitTreeHash(files) {
  const here = new Map();
  for (const [rel, sha] of Object.entries(files)) {
    const [head, ...rest] = rel.split('/');
    if (rest.length) {
      if (!here.has(head)) here.set(head, { dir: {} });
      here.get(head).dir[rest.join('/')] = sha;
    } else {
      here.set(head, { sha });
    }
  }
  const entries = [...here].map(([name, v]) => (v.dir
    ? { name, key: name + '/', mode: '40000', sha: gitTreeHash(v.dir) }
    : { name, key: name, mode: '100644', sha: v.sha }));
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const body = Buffer.concat(entries.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.sha, 'hex')])));
  return crypto.createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
}

check('the pinned file list is exactly upstream\'s folder tree at the pin', () => {
  // Every upstream file at the pin is mode 100644 (checked when the pin was written).
  assert.strictEqual(gitTreeHash(pin.files), pin.folderTree,
    'app/ui-ux-pro-max-pin.json\'s files no longer hash to upstream\'s tree');
  assert.strictEqual(pin.folderTree, 'd69b734e576aa6b430bc11a435aa11d29bc92c8e',
    'the folder tree differs from upstream 4f2dbb6\'s .claude/skills/ui-ux-pro-max');
});

check('the folder holds exactly the pinned files, nothing added or missing', () => {
  assert.ok(fs.existsSync(skillDir), `${pin.folder} is missing`);
  const have = listFiles(skillDir).sort();
  const want = Object.keys(pin.files).sort();
  const extra = have.filter((f) => !Object.hasOwn(pin.files, f));
  const missing = want.filter((f) => !have.includes(f));
  assert.deepStrictEqual({ extra, missing }, { extra: [], missing: [] });
});

check('every file but SKILL.md is byte for byte upstream at the pin', () => {
  const changed = [];
  for (const [rel, sha] of Object.entries(pin.files)) {
    if (rel === 'SKILL.md') continue;
    const file = path.join(skillDir, rel);
    if (fs.existsSync(file) && gitBlobHash(readLf(file)) !== sha) changed.push(rel);
  }
  assert.deepStrictEqual(changed, [], `changed from upstream: ${changed.join(', ')}`);
});

check('SKILL.md is upstream with only the search path re-rooted', () => {
  const text = readLf(path.join(skillDir, 'SKILL.md')).toString('utf8');
  assert.ok(!text.includes('CLAUDE_PLUGIN_ROOT'), 'SKILL.md still uses ${CLAUDE_PLUGIN_ROOT}, which a project skill never sets');
  const back = Buffer.from(text.split(LOCAL_FORM).join(PLUGIN_FORM), 'utf8');
  assert.strictEqual(gitBlobHash(back), pin.files['SKILL.md'], 'SKILL.md differs from upstream beyond the re-rooted path');
});

check('every script SKILL.md runs exists from the repository root', () => {
  const text = readLf(path.join(skillDir, 'SKILL.md')).toString('utf8');
  const paths = [...text.matchAll(/python3?\s+"([^"]+\.py)"/g)].map((m) => m[1]);
  assert.ok(paths.length > 0, 'SKILL.md names no script');
  const bad = [...new Set(paths)].filter((p) => !p.startsWith(LOCAL_FORM) || !fs.existsSync(path.join(repoRoot, p)));
  assert.deepStrictEqual(bad, [], `script paths that don't resolve: ${bad.join(', ')}`);
});

check('the licence is upstream\'s MIT text, credited in THIRD-PARTY-NOTICES.md', () => {
  const lic = path.join(repoRoot, 'LICENSES', 'MIT-ui-ux-pro-max.txt');
  assert.strictEqual(gitBlobHash(readLf(lic)), pin.license, 'LICENSES/MIT-ui-ux-pro-max.txt is not upstream\'s LICENSE at the pin');
  const notices = fs.readFileSync(path.join(repoRoot, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.ok(notices.includes('`.claude/skills/ui-ux-pro-max/`') && notices.includes(pin.commit),
    'THIRD-PARTY-NOTICES.md does not name the folder and the full pinned commit');
});

check('the plugin, command-line tool and stack parts are not installed', () => {
  // docs/DESIGN-BRIEF-1.1.md section 10: "its plugin, command-line tool and `stack` folder are
  // never installed" (upstream's top-level `.claude-plugin/`, `cli/` and `stack/`).
  // The skill folder itself is covered by the exact file-set check; these are where a copy of
  // upstream's other parts would land.
  for (const dir of [repoRoot, path.join(repoRoot, '.claude'), path.join(repoRoot, '.claude', 'skills')]) {
    for (const name of ['.claude-plugin', 'skill.json']) {
      assert.ok(!fs.existsSync(path.join(dir, name)), `${path.relative(repoRoot, path.join(dir, name))} exists`);
    }
  }
  for (const name of ['cli', 'stack']) {
    assert.ok(!fs.existsSync(path.join(repoRoot, '.claude', 'skills', name)), `.claude/skills/${name} exists`);
  }
  const commands = path.join(repoRoot, '.claude', 'commands');
  if (fs.existsSync(commands)) {
    const named = fs.readdirSync(commands).filter((f) => /ui-ux-pro-max/i.test(f));
    assert.deepStrictEqual(named, [], 'a .claude/commands entry installs the plugin\'s command');
  }
});

check('the scripts the skill runs stay offline and start no process', () => {
  // The pin-and-scan step found no network access, no process start and no AI model in the
  // shipped scripts (only upstream's own tests start `python` on these scripts). A later pin that
  // adds one has to be scanned again, so this fails until the test is changed on purpose.
  const scripts = Object.keys(pin.files).filter((f) => f.startsWith('scripts/') && !f.startsWith('scripts/tests/') && f.endsWith('.py'));
  assert.ok(scripts.length > 0, 'no shipped scripts found');
  // A tripwire for the next pin, not the gate: a re-pin is scanned again by hand (docs/decisions/
  // OSS-ui-ux-pro-max.md). It matches a banned module anywhere on an import line, and the calls.
  const MODULES = 'socket|subprocess|requests|http|urllib3|ssl|ftplib|smtplib|asyncio|multiprocessing|importlib|pty|ctypes|webbrowser|telnetlib|xmlrpc';
  const banned = new RegExp(`^\\s*(?:from\\s+\\S+\\s+)?import\\s+.*\\b(?:${MODULES})\\b|^\\s*from\\s+(?:${MODULES})\\b|^\\s*from\\s+urllib\\s+import\\s+.*\\brequest\\b|^\\s*from\\s+os\\s+import\\s+.*\\b(?:system|popen|spawn\\w*|exec\\w*|startfile)\\b|urllib\\.request|urlopen|os\\.(?:system|popen|spawn|exec|startfile)|__import__|\\beval\\(|\\bexec\\(`);
  const planted = ['import json, subprocess', 'from urllib import request', 'from os import system',
    'os.spawnv(0, "x", [])', 'import importlib', 'from asyncio import run', 'import urllib.request as r', 'x = eval("1")'];
  const missed = planted.filter((line) => !banned.test(line));
  assert.deepStrictEqual(missed, [], 'the tripwire misses planted forms');
  assert.ok(!banned.test('from urllib.parse import parse_qs, quote_plus, urlsplit') && !banned.test('import json'),
    'the tripwire flags the standard-library imports the scripts really use');
  const hits = [];
  for (const rel of scripts) {
    readLf(path.join(skillDir, rel)).toString('utf8').split('\n').forEach((line, i) => {
      if (banned.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepStrictEqual(hits, []);
});

check('Python caches inside the skill are ignored by git', () => {
  const ignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes('__pycache__/'), '.gitignore lacks __pycache__/');
});

process.stdout.write(`\nui-ux-pro-max-pin: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
