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
