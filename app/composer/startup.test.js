'use strict';
// Run: node app/composer/startup.test.js
//
// S76: the start-up step (app/composer/startup.js) and its wiring in app/main.js. With the profile
// lease, it reads the event log back from <userData>/composer and builds the recovery card; every
// log problem is reported to the app's error log; without the lease, or when the log can't be set
// up, the card says why and Mako still starts. main.js runs it once, after session memory's own
// recovery, and only from app.whenReady.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { composerStartup, COMPOSER_DIR } = require('./startup');
const { LOG_FILE } = require('./event-log');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const FENCED = new Set(['web-scout']);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-composer-startup-'));

process.stdout.write('With the profile lease\n');
{
  const ud = path.join(tmp, 'ud1');
  const lines = [];
  const first = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: (l) => lines.push(l) });
  assert(first.log && first.readBack.state === 'ok' && first.card.show === false && lines.length === 0, 'a first start creates nothing to show and reports nothing');
  assert(fs.existsSync(path.join(ud, COMPOSER_DIR)), 'the log lives in <userData>/composer');
  first.log.append({ kind: 'intent', action: 'start', task_id: 't', lane_id: 'l', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1,
    session_id: '00000000-0000-4000-8000-000000000001', repo: 'AgentCommandCenter' });
  first.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'working' });
  fs.appendFileSync(path.join(ud, COMPOSER_DIR, LOG_FILE), '{"v":1,"seq":3');
  const again = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: (l) => lines.push(l) });
  assert(again.card.show && again.card.tasks.length === 1 && again.card.tasks[0].true_state === 'pane_gone', 'after a restart, the running task shows as "pane gone"');
  assert(lines.some((l) => /torn_last_record at line 3/.test(l)), 'the torn record is named in the app\'s error log');
  assert(lines.some((l) => /1 task\(s\) were running/.test(l)), 'the card is announced in the log');
  assert(again.card.log.problems[0].kind === 'torn_last_record', 'and named on the card');
}
process.stdout.write('\nWithout the lease, or with a broken folder\n');
{
  const lines = [];
  const r = composerStartup({ userDataDir: path.join(tmp, 'ud2'), leaseOk: false, leaseReason: 'session-memory-profile-busy', report: (l) => lines.push(l) });
  assert(r.log === null && r.card.show && r.card.log.state === 'unreadable' && /profile lease.*profile-busy/.test(r.card.log.reason),
    'a Mako without the lease does not open the log, and the card says why');
  assert(!fs.existsSync(path.join(tmp, 'ud2', COMPOSER_DIR)), 'it creates nothing');
  assert(lines.length === 1, 'and the reason goes to the error log');
  const throwing = { mkdirSync() { throw Object.assign(new Error('read-only volume'), { code: 'EROFS' }); } };
  const r2 = composerStartup({ userDataDir: path.join(tmp, 'ud3'), leaseOk: true, fs: throwing, report: () => { throw new Error('logger broke'); } });
  assert(r2.card.show && r2.card.log.state === 'unreadable' && /EROFS/.test(r2.card.log.reason), 'a folder that cannot be made is named on the card, even when the error log fails');
  assert(r2.log && r2.log.append({ kind: 'pause', by: 'button' }).ok === false, 'and the log refuses appends');
}

process.stdout.write('\nA log that has grown to the archive size (issue #618)\n');
{
  const START = { kind: 'intent', action: 'start', task_id: 't', lane_id: 'l', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1,
    session_id: '00000000-0000-4000-8000-000000000001', repo: 'AgentCommandCenter' };
  const composerDir = (ud) => path.join(ud, COMPOSER_DIR);
  const archives = (ud) => fs.readdirSync(composerDir(ud)).filter((f) => /^event-log\.\d{4}-.*\.jsonl$/.test(f));
  // A finished task: nothing on the card, so the log may move aside.
  {
    const ud = path.join(tmp, 'ud-rotate');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'turn_ended' });
    const lines = [];
    const b = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: 100, report: (l) => lines.push(l) });
    assert(b.card.show === false && b.card.tasks.length === 0, 'the finished task needs no card');
    assert(archives(ud).length === 1 && b.readBack.records.length === 0, 'the big log is archived and the new one starts empty');
    assert(lines.some((l) => /was \d+\.\d MiB and was moved to .*event-log\.\d{4}-/.test(l)), 'the move is named in the error log');
    assert(b.log.append({ kind: 'pause', by: 'button' }).ok, 'the app can append to the new log');
    const kept = fs.readFileSync(path.join(composerDir(ud), archives(ud)[0]), 'utf8').trim().split('\n');
    assert(kept.length === 2 && JSON.parse(kept[0]).kind === 'intent', 'the archive keeps both old records');
    const small = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: (l) => lines.push(l) });
    assert(archives(ud).length === 1 && small.readBack.records.length === 1, 'a log under the size is left alone');
  }
  // A task still on the card: the log stays, and the error log says why.
  {
    const ud = path.join(tmp, 'ud-keep');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'working' });
    const lines = [];
    const b = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: 100, report: (l) => lines.push(l) });
    assert(b.card.tasks.length === 1 && archives(ud).length === 0, 'with a task on the card, nothing is archived');
    assert(b.readBack.records.length === 2, 'and the task\'s records are still read back for the card');
    assert(lines.some((l) => /event log log_near_limit: .*was not archived: 1 task\(s\) are still on the recovery card/.test(l)), 'the error log names log_near_limit and says why it was not archived');
    assert(b.card.log.problems.some((p) => p.kind === 'log_near_limit' && /refused at 64 MiB/.test(p.reason)), 'and the card names the big log too, so a task that stays on it does not let the log grow unseen');
    const again = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: 100, report: () => {} });
    assert(again.card.log.problems.filter((p) => p.kind === 'log_near_limit').length === 1 && again.readBack.records.length === 2,
      'at the next start-up it is named once, not stacked, and the log itself is unchanged');
  }
  // Pause all is recorded in the current file only, so a log that holds it is not archived.
  {
    const ud = path.join(tmp, 'ud-paused');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'turn_ended' });
    a.log.append({ kind: 'pause', by: 'button' });
    const lines = [];
    const b = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: 100, report: (l) => lines.push(l) });
    assert(b.card.tasks.length === 0 && b.card.paused, 'the card says Pause all is on, with no task to restart');
    assert(archives(ud).length === 0 && b.card.paused, 'so the log is not archived and the pause is not lost');
    assert(lines.some((l) => /was not archived: Pause all is on and is recorded in this log/.test(l)), 'and the error log says why');
  }
  // The threshold itself: a log of exactly that size is archived, one byte under is not.
  {
    const ud = path.join(tmp, 'ud-edge');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'turn_ended' });
    const size = fs.statSync(path.join(composerDir(ud), LOG_FILE)).size;
    composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: size + 1, report: () => {} });
    assert(archives(ud).length === 0, 'a log one byte under the size is not archived');
    composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: size, report: () => {} });
    assert(archives(ud).length === 1, 'a log of exactly the size is archived');
  }
  // A big log with a corrupt line and no readable task: the card still names the damage, so nothing moves.
  {
    const ud = path.join(tmp, 'ud-damaged');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'turn_ended' });
    fs.appendFileSync(path.join(composerDir(ud), LOG_FILE), '{not json\n');
    const lines = [];
    const b = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, rotateAtBytes: 100, report: (l) => lines.push(l) });
    assert(b.card.tasks.length === 0 && b.card.show && b.card.log.problems.some((p) => p.kind === 'corrupt_record'), 'the damaged log shows on the card with no task to restart');
    assert(archives(ud).length === 0 && b.readBack.records.length === 2, 'so it is not archived');
    assert(lines.some((l) => /was not archived: 1 log problem\(s\) are named on it/.test(l)), 'and the error log says why');
  }
  // An archive that fails: reported, and the log stays usable.
  {
    const ud = path.join(tmp, 'ud-fail');
    const a = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, report: () => {} });
    a.log.append(START);
    a.log.append({ kind: 'state', task_id: 't', lane_id: 'l', pane_id: 'p1', to: 'turn_ended' });
    const lines = [];
    const failing = { ...fs, renameSync() { throw Object.assign(new Error('file is in use'), { code: 'EBUSY' }); } };
    const b = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: FENCED, fs: failing, rotateAtBytes: 100, report: (l) => lines.push(l) });
    assert(lines.some((l) => /could not be archived.*EBUSY/.test(l)) && lines.some((l) => /archive_failed/.test(l)), 'a failed archive is named twice in the error log: the log\'s problem and the start-up line');
    assert(b.readBack.state === 'ok' && b.readBack.records.length === 2 && b.log.append({ kind: 'pause', by: 'button' }).ok, 'the log is untouched and still usable');
    assert(b.card.show && b.card.log.problems.some((p) => p.kind === 'archive_failed' && /EBUSY/.test(p.reason)), 'and the card names the failed archive too, not only the error log');
  }
  // The size threshold's default sits below the read limit.
  const { ROTATE_AT_BYTES, MAX_LOG_BYTES } = require('./event-log');
  assert(ROTATE_AT_BYTES > 0 && ROTATE_AT_BYTES < MAX_LOG_BYTES, 'the default archive size is below the read limit');
}

process.stdout.write('\nmain.js wiring\n');
{
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert(/require\('\.\/composer\/startup'\)/.test(main), 'main.js loads the start-up step');
  const ready = main.indexOf('app.whenReady().then(');
  const archive = main.indexOf('sessionMemory().archiveFinished()', ready);
  const call = main.indexOf('composerStartup(', ready);
  const lease = main.indexOf('acquireProfileLease(', ready);
  assert(ready > 0 && lease > ready && archive > lease && call > archive, 'it runs in app.whenReady, after the profile lease and session memory\'s own recovery');
  assert(/report:[^\n]*noteCredential\(line\)/.test(main.slice(call, call + 600)),
    'its lines are queued for the window (noteCredential), so a problem found before the window exists still reaches main-error');
  assert((main.match(/composerStartup\(/g) || []).length === 1, 'it runs once');
  const callText = main.slice(call, main.indexOf(');', call));
  assert(/leaseOk:\s*sessionMemoryLease\?\.ok === true/.test(callText) && /fencedRoles:\s*FENCED_ROLES/.test(callText),
    'it passes the profile lease and the fenced roles');
}

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`\ncomposer-startup: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
