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

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok - ${name}`);
  } catch (err) {
    failures += 1;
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

check('the folder holds exactly the pinned files, nothing added or missing', () => {
  assert.ok(fs.existsSync(skillDir), `${pin.folder} is missing`);
  const have = listFiles(skillDir).sort();
  const want = Object.keys(pin.files).sort();
  const extra = have.filter((f) => !pin.files[f]);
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
  for (const name of ['.claude-plugin', 'cli', 'stack', '.mcp.json', 'skill.json']) {
    assert.ok(!fs.existsSync(path.join(skillDir, name)), `${name} is inside the skill folder`);
    assert.ok(!fs.existsSync(path.join(repoRoot, '.claude', 'skills', name)), `${name} is in .claude/skills/`);
  }
});

check('the scripts the skill runs stay offline and start no process', () => {
  // The pin-and-scan step found no network access, no process start and no AI model in the
  // shipped scripts (only upstream's own tests start `python` on these scripts). A later pin that
  // adds one has to be scanned again, so this fails until the test is changed on purpose.
  const scripts = Object.keys(pin.files).filter((f) => f.startsWith('scripts/') && !f.startsWith('scripts/tests/') && f.endsWith('.py'));
  assert.ok(scripts.length > 0, 'no shipped scripts found');
  const banned = /\b(?:import\s+(?:socket|subprocess|requests|http|ftplib|smtplib|asyncio)\b|from\s+(?:socket|subprocess|requests|http|ftplib|smtplib)\b|urllib\.request|urlopen|os\.system|os\.popen|os\.exec|__import__|\beval\(|\bexec\()/;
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

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
