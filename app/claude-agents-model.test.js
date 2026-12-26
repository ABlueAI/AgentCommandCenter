'use strict';

// Issue #1018: the subagent files in .claude/agents/ name their model by its full ID. Claude Code's
// alias `opus` follows the current Opus release (5.6 on the Anthropic API, verified: the Claude Code
// docs' model-config page, read 2026-12-26), while AGENTS.md "Who does what" names Opus 5.5 for the
// reviewer subagents. The subagents page accepts "a full model ID such as `claude-opus-5-5`".

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const AGENTS = path.join(__dirname, '..', '.claude', 'agents');
const PINNED = 'claude-opus-5-5';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return m ? m[1] : null;
}
function modelOf(text) {
  const fm = frontmatter(text);
  if (fm === null) return { error: 'no frontmatter' };
  const lines = fm.split(/\r?\n/).filter((l) => /^model\s*:/.test(l));
  if (lines.length !== 1) return { error: `${lines.length} model lines` };
  return { model: lines[0].replace(/^model\s*:\s*/, '').trim() };
}

// The one comparison both tests use: a parse result is fine only with no error and the pinned ID.
function problemOf(result) {
  if (result.error) return result.error;
  return result.model === PINNED ? null : `model: ${result.model}`;
}

const files = fs.readdirSync(AGENTS).filter((f) => f.endsWith('.md')).sort();

test('the scan finds the seven subagent files', () => {
  for (const name of ['pr-reviewer', 'security-reviewer', 'silent-failure-hunter', 'pr-test-analyzer',
    'typescript-reviewer', 'planner', 'agent-evaluator']) {
    assert.ok(files.includes(`${name}.md`), `.claude/agents/${name}.md is read`);
  }
});
test('every subagent file names its model by the full Opus 5.5 ID', () => {
  const wrong = files.map((f) => [f, problemOf(modelOf(fs.readFileSync(path.join(AGENTS, f), 'utf8')))])
    .filter(([, p]) => p !== null)
    .map(([f, p]) => `${f}: ${p}`);
  assert.deepEqual(wrong, [], `each .claude/agents/*.md must say "model: ${PINNED}"`);
});
test('the check refuses a short alias, a missing line and two lines', () => {
  assert.deepEqual(modelOf('---\nname: x\nmodel: opus\n---\nbody'), { model: 'opus' });
  assert.deepEqual(modelOf('---\r\nname: x\r\nmodel: claude-opus-5-5\r\n---\r\nbody'), { model: PINNED });
  assert.deepEqual(modelOf('---\nname: x\n---\nbody'), { error: '0 model lines' });
  assert.deepEqual(modelOf('---\nmodel: a\nmodel: b\n---\n'), { error: '2 model lines' });
  assert.deepEqual(modelOf('no frontmatter'), { error: 'no frontmatter' });
  // The comparison itself refuses a short alias, another version and each parse error.
  assert.equal(problemOf(modelOf('---\nmodel: opus\n---\n')), 'model: opus');
  assert.equal(problemOf(modelOf('---\nmodel: claude-opus-5-6\n---\n')), 'model: claude-opus-5-6');
  assert.equal(problemOf(modelOf('---\nname: x\n---\n')), '0 model lines');
  assert.equal(problemOf(modelOf('---\nmodel: claude-opus-5-5\n---\n')), null);
});

process.stdout.write(`\nclaude-agents-model.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
