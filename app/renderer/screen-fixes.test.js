'use strict';
// Run: node app/renderer/screen-fixes.test.js
//
// Worker F item 2, the CSS half: things that looked broken on screen. The behaviour halves (the apps
// screen, an ended apps pane, the paused start, Esc in the dock) are tested in apps-view.test.js and
// launch-dialogs.test.js. A layout engine can't run here, so these pin the rules; the PR records a
// measurement in a real Chromium page.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const rule = (selector) => {
  const at = css.indexOf(`\n${selector} {`);
  return at === -1 ? '' : css.slice(at, css.indexOf('}', at));
};

// A running agent's row also holds its provider badge and branch status; the name had flex: 1 with
// no minimum, so it could shrink to nothing. It now keeps 6em and the branch status gives way first.
const name = rule('.agent-row .name');
assert(/min-width:\s*6em/.test(name) && /flex:\s*1 1 0/.test(name), 'sidebar: the agent name keeps at least 6em');
const branch = rule('.agent-row .branch-status');
const shrink = Number((branch.match(/flex:\s*0 (\d+) auto/) || [])[1]);
assert(shrink >= 100 && /min-width:\s*0/.test(branch), 'sidebar: the branch status shrinks before the name');

// Every theme is dark (styles.css :root and its data-theme blocks), so scrollbars are drawn dark.
const root = rule(':root');
assert(/color-scheme:\s*dark/.test(root), 'scrollbars: the page says it is dark, so Chromium draws dark scrollbars');
assert(/\n\* \{ scrollbar-color: var\(--border\) var\(--panel\); \}/.test(css), 'scrollbars: they take the theme\'s own colours');
assert(!/color-scheme:\s*light/.test(css), 'scrollbars: no screen asks for light ones');

process.stdout.write(`screen-fixes: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
