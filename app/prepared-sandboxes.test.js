'use strict';
// Run: node app/prepared-sandboxes.test.js
// Plain Node.js, no framework. Issue #528: the prepared-sandbox rules on their own (#330, #341), with
// an injected realpath and path comparison, so no file system is needed. The same rules through
// pty-start are in pty-start-authority-main.test.js.

const { createPreparedSandboxes } = require('./prepared-sandboxes');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// A fake file system: each prepared path resolves to a real one; a missing entry throws, like realpath.
function make(links = {}, { caseless = false } = {}) {
  const realpath = (p) => {
    if (!Object.prototype.hasOwnProperty.call(links, p)) {
      const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e;
    }
    return links[p];
  };
  const samePath = (a, b) => (caseless ? a.toLowerCase() === b.toLowerCase() : a === b);
  return createPreparedSandboxes({ realpath, samePath });
}

// Construction refuses visibly without its two functions.
for (const bad of [undefined, {}, { realpath: () => '' }, { samePath: () => true }]) {
  let threw = false;
  try { createPreparedSandboxes(bad); } catch (e) { threw = e instanceof TypeError; }
  assert(threw, `construction without realpath and samePath throws a TypeError (${JSON.stringify(bad)})`);
}

{
  const s = make({ 'O/a': 'R/a', 'O/b': 'R/b' });
  s.prepare('O/a', 'web-scout');
  assert(s.roleOf('O/a') === 'web-scout' && s.roleOf('O/b') === undefined, 'roleOf names the role a folder was prepared for');
  assert(s.consume('R/a', 'operator') === false && s.roleOf('O/a') === 'web-scout',
    'another role cannot spend the sandbox, and it stays prepared');
  assert(s.consume('R/b', 'web-scout') === false, 'a folder never prepared is refused');
  assert(s.wasSpent('R/a', 'web-scout') === false, 'a prepared, unused sandbox is not spent');
  assert(s.consume('R/a', 'web-scout') === true, 'the role it was prepared for spends it');
  assert(s.roleOf('O/a') === undefined, 'once spent, the folder is no longer listed for any role');
  assert(s.consume('R/a', 'web-scout') === false, 'a spent sandbox cannot be spent a second time');
  assert(s.wasSpent('R/a', 'web-scout') === true, '#528: the role that spent it sees it as spent');
  assert(s.wasSpent('R/a', 'operator') === false, '#528: another role does not learn that it was spent');
  assert(s.wasSpent('R/b', 'web-scout') === false, '#528: a folder never prepared is not reported as spent');
}

{
  // A key that no longer resolves is skipped, and the next matching key is still found.
  const s = make({ 'O/live': 'R/x' });
  s.prepare('O/gone', 'operator');
  s.prepare('O/live', 'operator');
  assert(s.consume('R/x', 'operator') === true && s.roleOf('O/gone') === 'operator',
    'a key that no longer resolves is skipped, not spent, and the matching key is spent');
  assert(s.wasSpent('R/x', 'operator') === true, 'the spent record holds the resolved path');
}

{
  // The comparison is the caller's: Windows folds case (main passes equalLaunchPaths).
  const s = make({ 'O/Case': 'C:\\Out\\Case' }, { caseless: true });
  s.prepare('O/Case', 'page-reader');
  assert(s.consume('c:\\out\\case', 'page-reader') === true, 'the same folder in another case matches when samePath folds case');
  assert(s.wasSpent('C:\\OUT\\CASE', 'page-reader') === true, 'and wasSpent compares the same way');
}

{
  // A folder prepared again after use (a fresh prepare) can be launched once more.
  const s = make({ 'O/a': 'R/a' });
  s.prepare('O/a', 'web-scout');
  s.consume('R/a', 'web-scout');
  s.prepare('O/a', 'web-scout');
  assert(s.consume('R/a', 'web-scout') === true, 'a folder prepared again can be spent again');
}

process.stdout.write(`\nprepared-sandboxes: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
