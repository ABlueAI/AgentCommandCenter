'use strict';
// Run: node app/main-log-level.test.js
// S31 item 5: routine main-process lines show as "[main]", refusals and failures as "[main error]".

const { CHANNEL, channelFor, safePhraseKind } = require('./main-log-level');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const routine = [
  '[TIMING +12ms] pty-start: START pane-1',
  '[TIMING +40ms] env built for pane-1',
  '[admission] run created; allowance 5, admitted 0',
  '[admission] pane bound; remaining 5',
  '[admission] admitted 1/5; remaining 4',
  '[usage] panel refreshed',
  '[TIMING +5ms] pty-start: authority=null permission-mode=not-applied',
  '[TIMING +5ms] pty-start: env built — mode=unfenced; scrub=forced; pane-status=not-enrolled; agent-git=n/a',
];
for (const l of routine) assert(channelFor(l, 'routine') === CHANNEL.INFO, `routine: ${l}`);

const failures = [
  '[TIMING +3ms] pty-start refused [classify]: classify-fenced-initial-prompt-refused',
  '[TIMING +3ms] new-agent: REFUSED invalid task: bad',
  '[admission] REFUSED: allowance of 5 is fully consumed; nothing was written to the PTY',
  '[admission] admission 2/5 CONSUMED but the PTY write failed; not refunded',
  '[admission] run NOT started: ledger-unreadable.',
  '[TIMING +9ms] Fenced launch refused [x]',
  '[TIMING +1ms] uncaught exception',
  '[TIMING +1ms] Agent pane started WITHOUT the ABlueAgent token',
  '[TIMING +1ms] git worktree add error: exit 128',
  '[TIMING +1ms] could not read settings',
  // Real failure lines in the repo that reach tlog (review run 1 on PR #152):
  '[TIMING +1ms] [agent-git] stored ABlueAgent token unreadable (different OS user?)',
  '[TIMING +1ms] [pane-status] liveness resolver unavailable',
  '[TIMING +1ms] [pane-status] descriptor is missing or corrupt; manual recovery required',
  '[TIMING +1ms] [pane-status] connection closed: idle timeout',
];
for (const l of failures) assert(channelFor(l, 'routine') === CHANNEL.ERROR, `a refusal or failure stays an error: ${l}`);

for (const kind of [undefined, null, 'error', 'refusal', 'ROUTINE']) {
  assert(channelFor('[admission] pane bound; remaining 5', kind) === CHANNEL.ERROR, `kind ${String(kind)}: error by default`);
}
assert(channelFor(undefined, 'routine') === CHANNEL.INFO && channelFor(null, 'routine') === CHANNEL.INFO, 'an empty routine line is info');
assert(CHANNEL.ERROR === 'main-error' && CHANNEL.INFO === 'main-info' && Object.isFrozen(CHANNEL), 'the two channel names');

// Wiring: main uses the classifier for timing, usage and admission lines; preload exposes the info
// channel; the renderer labels it "[main]".
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
assert(/function sendMainLog\(line, kind\)/.test(main) && /channelFor\(line, kind\)/.test(main), 'main has one sender that uses channelFor');
assert(/function tlog\(msg, kind = 'routine'\)/.test(main) &&
  /const line = `\[TIMING \+\$\{elapsed\}ms\] \$\{msg\}`;\s*console\.log\(line\);\s*sendMainLog\(line, kind\);/.test(main),
  'timing lines default to routine and forward an explicit kind');
assert(/const processTree = createProcessTreeKiller\(\{[^}]*\blog: tlog,/.test(main),
  'process-tree logging reaches tlog with its kind');
assert(/: createPaneStatusController\(\{[\s\S]*?commandName: AGENT_CMD\.claude,\s*log: tlog,[\s\S]*?publishSetupState: paneStatusPublishers\.publishSetupState,\s*log: tlog,/.test(main),
  'pane-status version, lock and pipe logging reach tlog with their kind');
assert(/logUsage: \(line\) => \{\s*console\.log\(line\);\s*sendMainLog\(line, 'routine'\);/.test(main), 'usage lines go through it as routine');
assert(/log: \(line\) => \{ tlog\(line\); sendMainLog\(line, 'routine'\); \}/.test(main), 'admission budget lines go through it as routine');
assert(/onMainInfo: \(cb\) => ipcRenderer\.on\('main-info', \(_e, m\) => cb\(m\)\)/.test(preload), 'preload exposes main-info (receive only)');
assert(/cc\.onMainInfo\(\(m\) => appendLog\('\\n\[main\] ' \+ m \+ '\\n'\)\)/.test(app), 'the renderer labels it [main]');
assert(/cc\.onMainError\(\(m\) => appendLog\('\\n\[main error\] ' \+ m \+ '\\n'\)\)/.test(app), 'errors keep [main error]');

// Exercise the renderer's actual log appender with a stand-in for the Logs panel. Since #308 the
// appender batches writes into one animation frame and bounds the log itself (renderer-state.test.js
// #236 checks reader position); this checks the bound and the truncation notice. A hidden panel
// (clientHeight 0) skips the scroll handling.
const logView = { textContent: '', scrollTop: 0, scrollHeight: 42, clientHeight: 0 };
const logSection = app.slice(app.indexOf('// ---- logs '), app.indexOf('// ---- wiring '));
const frames = [];
const appendLog = vm.runInNewContext(logSection + '\nappendLog;', {
  $(selector) {
    if (selector !== '#logView') throw new Error(`Unexpected selector: ${selector}`);
    return logView;
  },
  requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
});
const flush = () => frames.splice(0).forEach((fn) => fn());
const maxLogChars = 128 * 1024;
const trimNotice = '[Older log output truncated]\n';
appendLog('[main] starting\n');
appendLog('[main] ready\n');
flush();
assert(logView.textContent === '[main] starting\n[main] ready\n', 'short log entries retain their text and order');

const latest = '\n[main error] startup failed\n';
const oversized = 'x'.repeat(maxLogChars + 100) + latest;
appendLog(oversized);
flush();
assert(logView.textContent.length <= maxLogChars + trimNotice.length && logView.textContent.indexOf(trimNotice) === 0
  && logView.textContent.endsWith(latest),
  'an oversized append keeps the newest output within the cap and marks truncation');
appendLog('[main] retried\n');
flush();
assert(logView.textContent.length <= maxLogChars + trimNotice.length &&
  logView.textContent.indexOf(trimNotice) === 0 && logView.textContent.lastIndexOf(trimNotice) === 0 &&
  logView.textContent.endsWith(latest + '[main] retried\n'),
  'continued appends stay bounded with one notice and retain the latest lines');

// #597 item 3: only the safe phrase's two routine lines are routine.
const spRoutine = [
  '[safe-phrase] approved: start of lane lane-1',
  '[safe-phrase] approved: restart of lane L2',
  '[safe-phrase] a new safe phrase was set (first set)',
  '[safe-phrase] a new safe phrase was set (after Windows Hello)',
];
for (const l of spRoutine) {
  assert(safePhraseKind(l) === 'routine' && channelFor(l, safePhraseKind(l)) === CHANNEL.INFO, `safe phrase, routine: ${l}`);
}
const spErrors = [
  '[safe-phrase] wrong phrase (2 tries left)',
  '[safe-phrase] the safe phrase is locked for 15 minutes',
  '[safe-phrase] Tier 3 refused: the check is off [x]',
  '[safe-phrase] the new safe phrase was not saved [EACCES]',
  '[safe-phrase] reset refused: Windows Hello unavailable',
  '[safe-phrase] a message for Mako that was the safe phrase was refused (talk box)',
  '[safe-phrase] approved: start of lane L1 but the write failed',
  '[safe-phrase] a new safe phrase was set (first set) and then lost',
  'approved: start of lane L1',
  '[safe-phrase] approved: other of lane L1',
];
for (const l of spErrors) {
  assert(safePhraseKind(l) === 'error' && channelFor(l, safePhraseKind(l)) === CHANNEL.ERROR, `safe phrase, stays an error: ${l}`);
}
assert(safePhraseKind(undefined) === 'error' && safePhraseKind(null) === 'error', 'a missing line is an error');
// A lane id with an error word still shows as an error (channelFor's own word check applies).
assert(channelFor('[safe-phrase] approved: start of lane failed', safePhraseKind('[safe-phrase] approved: start of lane failed')) === CHANNEL.ERROR, 'a routine safe-phrase line that names an error word is still an error');
// The routine examples above are typed here, so also pin them to the module that writes them: if
// app/composer/safe-phrase.js rewords either line or one of its `how` values, this fails instead of
// the label quietly going back to "[main error]".
const spSrc = fs.readFileSync(path.join(__dirname, 'composer', 'safe-phrase.js'), 'utf8');
assert(spSrc.includes('d.log(`[safe-phrase] approved: ${scope.kind} of lane ${scope.lane_id}`);'), "safe-phrase.js still writes the approval line this label matches");
assert(spSrc.includes('d.log(`[safe-phrase] a new safe phrase was set (${how})`);'), "safe-phrase.js still writes the new-phrase line this label matches");
assert(spSrc.includes("store(typed, confirm, 'first set')") && spSrc.includes("store(typed, confirm, 'after Windows Hello')"), "safe-phrase.js still passes only the two `how` values this label matches");
// Where the label is applied is pinned by safe-phrase-ipc.test.js (the whole safePhraseLine body).

process.stdout.write(`\nmain-log-level: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
