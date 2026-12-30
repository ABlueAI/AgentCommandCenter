'use strict';
// Run: node app/e2e-remove-agent.test.js
// Issue #405: the e2e script that presses Remove in the real Mako (app/e2e/remove-agent.js) is well
// formed and runs in CI. The script itself starts Electron, so it runs in CI's Windows e2e job, not
// here: this checks its fourteen cases (nine by id, five old sibling agents), main's side of it and
// the CI step.

const fs = require('fs');
const path = require('path');
const R = require('./e2e/remove-agent.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

assert(R.SCENARIO.id === 'remove-agent-on-disk' && typeof R.SCENARIO.run === 'function', 'the scenario is defined');
assert(JSON.stringify(R.CASES.map((c) => [c.id, c.want])) === JSON.stringify([
  ['cleanagt', 'removed'], ['paneagnt', 'refused'], ['lockagnt', 'refused'], ['envagent', 'refused'], ['asaragnt', 'removed'],
  ['outagent', 'refused'], ['rowagnta', 'removed'], ['rowagntb', 'removed'], ['rowagntc', 'removed'],
  ['oldclean', 'removed'], ['oldpane', 'refused'], ['oldlock', 'refused'], ['oldenv', 'refused'], ['oldout', 'refused'],
]), 'its fourteen cases: a merged agent, one holding a .asar and three in a row are removed; an open pane, a lock, a .env and an ignored out/ are refused; and the same for old sibling agents');
assert(R.CASES.filter((c) => !c.old).every((c) => /^[a-z][a-z2-7]{7}$/.test(c.id)), 'each new case id is a valid agent id');
assert(R.CASES.filter((c) => c.old).every((c) => /^[a-z0-9_][a-z0-9_-]*$/.test(c.id) && c.id.length <= 64), 'each old case id is a valid task name');
assert(R.CASES.filter((c) => c.windowsOnly).map((c) => c.id).join() === 'oldclean', 'only the old removal, which runs scripts/remove-agent.ps1, needs Windows');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'remove-agent.js'), 'utf8');
assert(/symlinkSync\(dummy, path\.join\(folders\.cleanagt, 'app', 'node_modules'\), 'junction'\)/.test(src), 'case 1 plants an app/node_modules junction to a dummy folder');
assert(/git\(\['merge', '-q', '--no-ff'[^\n]*'agent\/cleanagt'\]/.test(src) && /git\(\['commit', '-q', '-m', 'cleanagt work'\]/.test(src), 'case 1 is a merged agent: a commit of its own, merged into the default branch');
assert(/sameText\(l\.slice\(9\), dir\)/.test(src) && !/real\(l\.slice\(9\)\)/.test(src), '"Git no longer lists it" compares the path text, never a realpath that throws once the folder is gone');
{
  const left = src.indexOf('fs.renameSync(asideReal, asideReal + ASIDE_SUFFIX);');
  const click = src.indexOf("await clickCard(ASIDE_ID, 'rm');");
  assert(left > 0 && left < src.indexOf('ctx.launch(') && /if \(ctx\.isWindows\) \{\r?\n      const before = m\.dialogs\.length;\r?\n      await clickCard\(ASIDE_ID, 'rm'\);/.test(src) && click > left,
    'the last agent is left under its other name before Mako starts, and its Remove is pressed on Windows');
}
assert(/folders\.outagent, 'out', '\.env'/.test(src) && /\\nout\/\\n'/.test(src), 'case 6 holds an .env in an ignored out/ folder');
// Main's side of PR #764 items c and d, which only the Windows e2e run presses for real.
// CRLF on a Windows checkout: compared with plain newlines.
const mainSrc = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
assert(/app\.on\('before-quit', \(e\) => \{\n  if \(!runningRemoves\.size\) return;\n  e\.preventDefault\(\);/.test(mainSrc)
  && /Promise\.allSettled\(\[\.\.\.runningRemoves\]\)\.finally\(\(\) => \{ waitingForRemoves = false; app\.quit\(\); \}\)/.test(mainSrc),
  'quitting waits for a running remove, then quits');
assert(/folderBeingRemoved\(p\) \? \{ ok: false, reason: 'agent-being-removed' \} : inner\.authorize\(p\)/.test(mainSrc) && /onWorktree,\n    inProgress: removesInProgressStore\(\),\n  \}\);/.test(mainSrc),
  'branch status leaves out a folder Remove is working on, and main keeps the in-progress note in its own store');
assert(/path\.join\(app\.getPath\('userData'\), REMOVES_IN_PROGRESS_FILE\)/.test(mainSrc), 'the in-progress note lives in userData, not beside the agent\'s folder');
{
  // The old path (a sibling <repo>-<task> folder): the new path's refusals run before the script,
  // in a known repository, and the script gets the digest of Git's ignored paths.
  const at = mainSrc.indexOf("handleTrustedIpc('remove-agent'");
  const oldPath = mainSrc.slice(at, mainSrc.indexOf('\n});\n', at));
  const pre = oldPath.indexOf('agentRemove.checkOldAgentFolder(');
  const ps = oldPath.indexOf("runHelper('powershell'");
  assert(pre > 0 && ps > pre && /if \(!pre\.ok\) return \{ ok: false/.test(oldPath), 'the old path runs checkOldAgentFolder, and stops on its refusal, before the script');
  assert(/paneInFolder,\n/.test(oldPath.slice(pre, ps)), 'the old path checks for an open pane');
  assert(oldPath.indexOf('knownRepo(repo)') > 0 && oldPath.indexOf('knownRepo(repo)') < pre && /cwd: authorized\.dir/.test(oldPath), 'the old path runs only in a known repository');
  assert(/'-IgnoredDigest', pre\.ignoredDigest, '-IgnoredCount', String\(pre\.ignoredCount\)/.test(oldPath), 'the script gets the digest and count of the ignored paths Mako saw');
}
assert(/default_app\.asar/.test(src) && /copyFileSync\(asarSource/.test(src), 'case 5 holds a real Electron .asar file');
assert(/\[data-act="\$\{a\}"\]/.test(src) && /clickIn\(c\.id, 'rm'\)/.test(src), 'Remove is clicked in the Agents view, not called from code');
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/run: node e2e\/remove-agent\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');

// When a pressed Remove counts as ended (seen once in CI: case 10's wait ended after 1.7 s with the
// folder still there, most likely because its one look fell in Mako's rename-and-back check).
// `gone` and `alert` are functions of a made-up clock, in milliseconds after the click. With `aside`, the third look
// at the folder misses it, whenever that look comes: Mako's rename-and-back.
async function settledAt({ gone = () => false, alert = () => false, aside = false }) {
  let t = 0, looks = 0;
  const present = () => { looks += 1; return !gone(t) && !(aside && looks === 3); };
  const settled = await R.removeSettled({ alerted: () => alert(t), present, now: () => t, sleep: async (ms) => { t += ms; } });
  return { t, settled };
}
(async () => {
  const aside = await settledAt({ aside: true, gone: (t) => t >= 3000 });
  assert(aside.settled === true && aside.t >= 3500 && aside.t < 4500, `a folder named aside for a moment is not taken for a removal: the wait goes on to the real one (${aside.t} ms)`);
  const removed = await settledAt({ gone: (t) => t >= 1000 });
  assert(removed.settled === true && removed.t >= 1500 && removed.t < 2000, `a removal ends the wait half a second after the folder is gone (${removed.t} ms)`);
  const refused = await settledAt({ alert: (t) => t >= 1000 });
  assert(refused.settled === true && refused.t >= 1500 && refused.t < 2000, `so does an alert (${refused.t} ms)`);
  const late = await settledAt({ aside: true, alert: (t) => t >= 800 });
  assert(late.settled === true && late.t >= 800 && late.t < 1500, `an alert that comes just after the folder was named back ends it too (${late.t} ms)`);
  const never = await settledAt({});
  assert(never.settled === false && never.t >= 30000 && never.t < 31000, `a Remove that does nothing ends the wait after 30 seconds, and it says so (${never.t} ms)`);
  assert(/await clickIn\(c\.id, 'rm'\);\s*const settled = await removeSettled\(\{ alerted: \(\) => m\.dialogs\.length > dialogsBefore, present: \(\) => fs\.existsSync\(folders\[c\.id\]\) \}\);/.test(src), 'each pressed Remove is waited for that way');
  assert(/\$\{settled \? '' : `, still not over after \$\{STEP_MS \/ 1000\} s`\}/.test(src), 'a wait that ran out is named in the result line');

  process.stdout.write(`\ne2e-remove-agent: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`e2e-remove-agent crashed: ${(e && e.stack) || e}\n`); process.exit(1); });
