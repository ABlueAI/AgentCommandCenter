'use strict';
// Run: node app/remove-pane-start.test.js
// Worker B item 9 (1): a pane never starts in a folder Remove is working on. startPtyPane (main.js)
// asks folderBeingRemoved about the pane's resolved folder before any claim or spawn, and refuses
// with a plain reason. main.js needs Electron, so this reads its source, as e2e-remove-agent.test.js
// does.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const start = src.indexOf('function startPtyPane(');
const body = start >= 0 ? src.slice(start, src.indexOf('\n}\n', start)) : '';
assert(body.length > 0, 'main.js has startPtyPane');

const cwdAt = body.indexOf('const resumeSessionId = resumeCheck.sessionId;');
const checkAt = body.indexOf('if (folderBeingRemoved(cwd)) return refuse(PANE_FOLDER_BEING_REMOVED);');
assert(cwdAt >= 0 && checkAt > cwdAt, 'startPtyPane asks folderBeingRemoved about the resolved folder, after the Resume check (outside the pinned fenced-folder gate)');
for (const later of ['prepareAdmissionPaneLaunch(', 'pty.spawn(']) {
  const at = body.indexOf(later);
  assert(at > checkAt, `the check comes before ${later}, which is in startPtyPane`);
}

// agent-remove.js: the second pane check comes after the last slow check (the second status read),
// right before the in-progress note, not beside the first one.
const rm = fs.readFileSync(path.join(__dirname, 'agent-remove.js'), 'utf8').replace(/\r\n/g, '\n');
const again = rm.indexOf('const again = await readStatus(inTree);');
const second = rm.indexOf('if (paneInFolder(worktree)) refuse(paneRefusal(worktree));', again);
const mark = rm.indexOf('try { inProgress.mark(noteKey); }');
assert(again > 0 && second > again && mark > second && !rm.slice(second, mark).includes('await '),
  'Remove checks for panes again after its last slow check, with no wait before the in-progress note');
const reason = /const PANE_FOLDER_BEING_REMOVED = '([^']+)';/.exec(src);
assert(reason && /removing/.test(reason[1]) && /wait/i.test(reason[1]) && !/[a-z]-[a-z]+-[a-z]/.test(reason[1].split(' ')[0]),
  `the refusal is a plain sentence, not a code (got ${reason && reason[1]})`);

process.stdout.write(`\nremove-pane-start: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
