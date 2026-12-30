'use strict';
// Run: node app/build-mode-read.test.js
//
// S95: the build mode reader for the main chat (build-mode-read.js). It shows
// each repository's mode in force beside the mode applied to the sweeper and lanes; a mismatch
// (an end date passed, or a mode not applied) is a NOT READY line; a mode it can't read starts no
// new lane and is a NOT READY line, never the last mode it read; a test clock crossing an end
// date shows the drop.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { report, parseArgs, main, UsageError } = require('./build-mode-read');
const { createBuildModeStore } = require('./build-mode-store');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-build-mode-read-'));
let n = 0;
const freshFile = () => path.join(root, `case-${++n}`, 'build-modes.json');
const BEFORE_END = new Date('2026-12-16T20:00:00Z'); // 3 PM Eastern on the end day
const AFTER_END = new Date('2026-12-17T05:00:00Z');  // midnight Eastern: the next day has started
const run = (argv, now) => {
  let out = '';
  const code = main(argv, (s) => { out += s; }, now);
  return { code, json: JSON.parse(out), lines: out.split('\n').filter(Boolean).length };
};

process.stdout.write('In force and applied\n');
{
  const file = freshFile();
  createBuildModeStore({ file, now: () => new Date('2026-12-11T07:00:00Z') }).set('AgentCommandCenter', { mode: 'full_tilt', ends: '2026-12-16' });
  const ok = run(['--file', file, '--repo', 'AgentCommandCenter', '--applied', 'AgentCommandCenter=full_tilt'], BEFORE_END);
  const r = ok.json.repos[0];
  assert(ok.code === 0 && ok.json.ok === true && ok.lines === 1, 'agreeing modes: exit 0, ok, one line of JSON');
  assert(r.inForce === 'full_tilt' && r.ends === '2026-12-16' && r.lanes === 6 && r.sweeper === 'hourly' && r.newLanes === true, 'it reports the mode in force, its end, lanes and sweeper schedule');
  assert(r.mergeListLine === 'Build mode AgentCommandCenter: Full tilt until 2026-12-16 (applied: full tilt).', 'the merge list line names the mode in force and the mode applied');
  assert(ok.json.mergeListLines.length === 1 && ok.json.mergeListLines[0] === r.mergeListLine, 'mergeListLines lists each repository\'s line');

  const crossed = run(['--file', file, '--repo', 'AgentCommandCenter', '--applied', 'AgentCommandCenter=full_tilt'], AFTER_END);
  const c = crossed.json.repos[0];
  assert(crossed.code === 1 && crossed.json.ok === false && c.inForce === 'steady' && c.expired === true && c.lanes === 2,
    'a test clock crossing the end date: steady in force, expired, exit 1');
  assert(/^NOT READY: build mode mismatch for AgentCommandCenter: Steady in force \(Full tilt ended on 2026-12-16; the mode dropped to steady\.\), full tilt applied to the sweeper and lanes; apply steady\.$/.test(c.mergeListLine),
    'the drop shows as a NOT READY line naming the end, the mode applied and what to apply');
  assert(c.readable === true && c.newLanes === false && crossed.json.newLanes === false, 'an expired mode is a real reading, but until steady is applied no new lane starts (Codex P2 on 8b9397f)');
  const applied = run(['--file', file, '--repo', 'AgentCommandCenter', '--applied', 'AgentCommandCenter=steady'], AFTER_END);
  assert(applied.code === 0 && applied.json.repos[0].mergeListLine === 'Build mode AgentCommandCenter: Steady (applied: steady).', 'once steady is applied, the line is clean again');
  assert(applied.json.repos[0].newLanes === true && applied.json.newLanes === true, 'and steady, applied, allows new lanes again');
  const none = run(['--file', file, '--repo', 'AgentCommandCenter'], BEFORE_END);
  assert(none.code === 1 && none.json.repos[0].inForce === 'full_tilt' && none.json.repos[0].newLanes === false && none.json.newLanes === false,
    'full tilt in force with no mode reported as applied: NOT READY, and no new lane starts');
}

process.stdout.write('\nA repository name with a space\n');
{
  const file = freshFile();
  createBuildModeStore({ file, now: () => new Date('2026-12-11T07:00:00Z') }).set('My Project', { mode: 'full_tilt', ends: '2026-12-16' });
  const ok = run(['--file', file, '--repo', 'My Project', '--applied', 'My Project=full_tilt'], BEFORE_END);
  assert(ok.code === 0 && ok.json.repos[0].inForce === 'full_tilt', 'the reader takes the same name the switch saved, space and all');
  assert(ok.json.repos[0].mergeListLine === 'Build mode My Project: Full tilt until 2026-12-16 (applied: full tilt).', 'and its merge list line names it');
  const edge = run(['--file', file, '--repo', 'My Project '], BEFORE_END);
  assert(edge.code === 1 && edge.json.repos[0].readable === false && /not a repository name/.test(edge.json.repos[0].mergeListLine), 'a space at the end is refused there too, as unreadable');
}

process.stdout.write('\nNothing applied, a name the file lacks, several repositories\n');
{
  const file = freshFile();
  createBuildModeStore({ file, now: () => new Date('2026-12-11T07:00:00Z') }).set('Other', { mode: 'off', ends: '2026-12-20' });
  createBuildModeStore({ file, now: () => new Date('2026-12-11T07:00:00Z') }).set('agent-command-center', { mode: 'off', ends: '2026-12-20' });
  const r = run(['--file', file, '--repo', 'AgentCommandCenter', '--repo', 'Other', '--applied', 'AgentCommandCenter=steady'], BEFORE_END);
  const [acc, other] = r.json.repos;
  assert(acc.stored === null && acc.inForce === null && acc.readable === false && acc.notReady === true && acc.newLanes === false,
    'Off saved under the folder name agent-command-center: AgentCommandCenter is not read as steady; no new lane');
  assert(acc.mergeListLine === "NOT READY: build mode for AgentCommandCenter: build-modes.json has no entry for that name (it has: Other, agent-command-center): check the name, or set a mode for it with the top bar's switch; no new lane starts until then.",
    'its NOT READY line lists the names the file has');
  assert(other.inForce === 'off' && other.lanes === 0 && other.newLanes === false && other.applied === null && other.notReady === true
    && other.mergeListLine === 'NOT READY: build mode mismatch for Other: Off until 2026-12-20 in force, no mode reported as applied to the sweeper and lanes; apply off.',
  'each repository keeps its own mode; off never says newLanes: true beside lanes: 0; one with no applied mode is a NOT READY line');
  assert(r.code === 1 && r.json.notReady === true && r.json.newLanes === false, 'a NOT READY repository makes the run exit 1, and no new lane starts');
  const offOk = run(['--file', file, '--repo', 'Other', '--applied', 'Other=off'], BEFORE_END);
  assert(offOk.code === 0 && offOk.json.repos[0].lanes === 0 && offOk.json.repos[0].newLanes === false && offOk.json.newLanes === false,
    'off in force and applied: a clean line, still no new lane');
  const steadyOk = run(['--file', file, '--repo', 'Other', '--applied', 'Other=steady'], new Date('2026-12-21T06:00:00Z'));
  assert(steadyOk.json.repos[0].inForce === 'steady' && steadyOk.json.repos[0].newLanes === true, 'once off ends, steady allows new lanes again');
  const empty = report({ readRepo: () => undefined, repos: ['A'], applied: {}, now: BEFORE_END, knownNames: () => [] });
  assert(/\(it has no entries\)/.test(empty.repos[0].mergeListLine) && empty.newLanes === false, 'a file with no entries says so');
}

process.stdout.write('\nCan\'t read the mode: no new lane, never the last mode read\n');
{
  const file = freshFile();
  createBuildModeStore({ file, now: () => new Date('2026-12-11T07:00:00Z') }).set('AgentCommandCenter', { mode: 'full_tilt', ends: '2026-12-16' });
  fs.writeFileSync(file, '{ damaged');
  const r = run(['--file', file, '--repo', 'AgentCommandCenter', '--applied', 'AgentCommandCenter=full_tilt'], BEFORE_END);
  const a = r.json.repos[0];
  assert(r.code === 1 && a.readable === false && a.newLanes === false && r.json.newLanes === false, 'a damaged file: unreadable, no new lane, exit 1');
  assert(a.inForce === null && a.lanes === null && a.sweeper === null, 'it reports no mode in force, never steady or the full tilt applied before');
  assert(/^NOT READY: build mode for AgentCommandCenter not readable \(.*not valid JSON.*\): no new lane starts until it can be read\.$/.test(a.mergeListLine), 'the NOT READY line names the reason');

  fs.writeFileSync(file, JSON.stringify({ v: 1, repos: { AgentCommandCenter: { mode: 'turbo' }, B: { mode: 'full_tilt' }, C: 'x' } }));
  const u = run(['--file', file, '--repo', 'AgentCommandCenter', '--repo', 'B', '--repo', 'C'], BEFORE_END);
  assert(u.json.repos.every((x) => x.readable === false && x.newLanes === false && x.notReady), 'an unknown mode, a full tilt with no end date and a record that is not an object are each unreadable');
  assert(/"turbo" is not one Mako knows/.test(u.json.repos[0].mergeListLine) && /without a valid end date/.test(u.json.repos[1].mergeListLine), 'each line says why');

  const thrown = report({ readRepo: () => { throw new Error('EACCES'); }, repos: ['A'], applied: {}, now: BEFORE_END });
  assert(thrown.newLanes === false && /not readable \(The build mode could not be read \(EACCES\)\): no new lane/.test(thrown.repos[0].mergeListLine), 'a read that throws is unreadable, with its reason');
  assert(u.json.repos.concat(thrown.repos).every((x) => !/shows steady/.test(x.mergeListLine)), 'no unreadable line claims the mode shows steady');
}

process.stdout.write('\nNames with other signs in them\n');
{
  const file = freshFile();
  const s = createBuildModeStore({ file, now: () => BEFORE_END });
  const argv = ['--file', file];
  const names = ['Café R&D (old)', 'a+b=c;d!'];
  for (const n of names) { s.set(n, { mode: 'steady' }); argv.push('--repo', n, '--applied', `${n}=steady`); }
  const r = run(argv, BEFORE_END);
  assert(r.code === 0 && r.json.repos.map((x) => x.repo).join() === names.join() && r.json.repos.every((x) => x.applied === 'steady' && !x.notReady),
    'a name with an accent, & or "=" is read and reported as applied');
}

process.stdout.write('\nA --file that does not exist\n');
{
  const missing = freshFile();
  const r = run(['--file', missing, '--repo', 'AgentCommandCenter', '--applied', 'AgentCommandCenter=steady'], BEFORE_END);
  const a = r.json.repos[0];
  assert(r.code === 1 && r.json.ok === false && a.readable === false && a.newLanes === false && r.json.newLanes === false && a.inForce === null,
    'a missing file is not readable: no new lane, exit 1, never steady');
  assert(/^NOT READY: build mode for AgentCommandCenter not readable \(.*no build-modes\.json at that --file path.*\): no new lane starts until it can be read\.$/.test(a.mergeListLine),
    'the NOT READY line says the file is missing and what that may mean');
  assert(!fs.existsSync(missing), 'the reader creates nothing');
}

process.stdout.write('\nUsage\n');
{
  const bad = (argv, re) => { try { parseArgs(argv); return false; } catch (e) { return e instanceof UsageError && re.test(e.message); } };
  const abs = path.join(root, 'x.json');
  assert(bad([], /--file is required/), 'no --file is refused');
  assert(bad(['--file', 'build-modes.json', '--repo', 'A'], /absolute/), 'a relative --file is refused');
  assert(bad(['--file', abs], /at least one --repo/), 'no --repo is refused');
  assert(bad(['--file', abs, '--repo', 'A', '--applied', 'A=turbo'], /--applied takes/), 'an unknown applied mode is refused');
  assert(bad(['--file', abs, '--repo', 'A', '--applied', 'B=steady'], /no --repo names/), 'an applied mode for a repository not named is refused');
  assert(bad(['--file', abs, '--repo', 'A', '--applied', 'A=steady', '--applied', 'A=off'], /twice/), 'an applied mode given twice is refused');
  assert(bad(['--file', abs, '--repo'], /needs a value/) && bad(['--file', abs, '--repo', '--applied'], /needs a value/), 'a flag without its value is refused');
  assert(bad(['--file', abs, '--repo', 'A', '--yes'], /unknown argument/), 'an unknown argument is refused');
  const u = run(['--repo', 'A'], BEFORE_END);
  assert(u.code === 2 && u.json.ok === false && u.json.error === 'usage', 'a usage error exits 2 with ok false and reads nothing');
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nbuild-mode-read: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
