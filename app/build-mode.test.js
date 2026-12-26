'use strict';
// Run: node app/build-mode.test.js
//
// S95: the build mode module (build-mode.js). The settings table, the end date (a test clock that
// crosses it, also as if Mako had been closed over it), an unreadable or unknown stored mode shows
// steady with a notice, never full tilt, and each limit's refusal.

const bm = require('./build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const at = (iso) => new Date(iso);

process.stdout.write('The settings table\n');
assert(bm.MODES.off.lanes === 0 && bm.MODES.steady.lanes === 2 && bm.MODES.full_tilt.lanes === 6, 'lanes: off 0, steady up to 2, full tilt up to 6');
assert(bm.MODES.off.buildAheadDepth === 0 && bm.MODES.steady.buildAheadDepth === 1 && bm.MODES.full_tilt.buildAheadDepth === 2, 'build-ahead depth: 0, 1 and 2 levels');
assert(bm.MODES.off.bundleMax <= 1 && bm.MODES.steady.bundleMax <= 1 && bm.MODES.full_tilt.bundleMax === 5, 'bundling: no, no, up to 5 issues');
assert(bm.MODES.off.sweeper === 'every 6 hours' && bm.MODES.steady.sweeper === 'every 6 hours' && bm.MODES.full_tilt.sweeper === 'hourly', 'sweeper: every 6 hours, every 6 hours, hourly');
assert(bm.MODES.off.endRequired && !bm.MODES.steady.endRequired && bm.MODES.full_tilt.endRequired, 'off and full tilt need an end date; steady takes none');
assert(Object.isFrozen(bm.MODES) && Object.isFrozen(bm.MODES.full_tilt), 'the table can\'t be changed at run time');
assert(bm.DEFAULT_MODE === 'steady', 'steady is the default');

process.stdout.write('\nSetting a mode\n');
const NOW = at('2026-12-11T02:00:00Z'); // 2026-12-10, 9 PM Eastern
assert(bm.checkSet({ mode: 'steady' }, NOW) === null, 'steady is set with no end date');
assert(bm.checkSet({ mode: 'steady', ends: '2026-12-20' }, NOW) !== null, 'steady with an end date is refused (it would only drop to steady again)');
assert(bm.checkSet({ mode: 'full_tilt', ends: '2026-12-16' }, NOW) === null, 'full tilt with a future end date is set');
assert(bm.checkSet({ mode: 'off', ends: '2026-12-12' }, NOW) === null, 'off with a future end date is set');
assert(/needs an end date/.test((bm.checkSet({ mode: 'full_tilt' }, NOW) || {}).reason), 'full tilt without an end date is refused');
assert(/needs an end date/.test((bm.checkSet({ mode: 'off', ends: '' }, NOW) || {}).reason), 'off with an empty end date is refused');
assert(/already passed/.test((bm.checkSet({ mode: 'full_tilt', ends: '2026-12-09' }, NOW) || {}).reason), 'full tilt with an end date in the past is refused');
assert(bm.checkSet({ mode: 'full_tilt', ends: '2026-12-10' }, NOW) === null, 'today (Eastern) is still a valid end day: the mode runs through it');
assert(/already passed/.test((bm.checkSet({ mode: 'full_tilt', ends: '2026-12-10' }, at('2026-12-11T05:00:00Z')) || {}).reason), 'once the end day is over in Eastern time, it is in the past');
assert(/YYYY-MM-DD/.test((bm.checkSet({ mode: 'full_tilt', ends: '2026-02-30' }, NOW) || {}).reason), 'a day that does not exist is refused');
assert(/YYYY-MM-DD/.test((bm.checkSet({ mode: 'full_tilt', ends: '12/16/2026' }, NOW) || {}).reason), 'another date spelling is refused');
assert(bm.checkSet({ mode: 'turbo', ends: '2026-12-16' }, NOW) !== null && bm.checkSet(null, NOW) !== null, 'an unknown mode or no request is refused');

process.stdout.write('\nThe mode in force\n');
let e = bm.effectiveMode(undefined, NOW);
assert(e.mode === 'steady' && e.notice === null, 'nothing stored: steady, no notice');
e = bm.effectiveMode({ mode: 'full_tilt', ends: '2026-12-16' }, NOW);
assert(e.mode === 'full_tilt' && e.ends === '2026-12-16' && e.limits.lanes === 6 && e.notice === null, 'full tilt before its end date is in force');
assert(bm.describe(e) === 'Full tilt until 2026-12-16', 'the top bar line names the mode and its end');
// The end: the mode holds through 2026-12-16 Eastern (EST, UTC-5) and drops at 2026-12-17 05:00 UTC.
e = bm.effectiveMode({ mode: 'full_tilt', ends: '2026-12-16' }, at('2026-12-17T04:59:59Z'));
assert(e.mode === 'full_tilt', 'a test clock one second before the end: still full tilt');
e = bm.effectiveMode({ mode: 'full_tilt', ends: '2026-12-16' }, at('2026-12-17T05:00:00Z'));
assert(e.mode === 'steady' && e.expired === true && /ended on 2026-12-16/.test(e.notice) && e.stored.mode === 'full_tilt', 'the clock crosses the end: steady, with a notice naming the end');
assert(bm.describe(e) === 'Steady', 'after the drop the top bar shows steady');
// Mako closed over the end date: the next read, days later, still drops it.
e = bm.effectiveMode({ mode: 'off', ends: '2026-12-12' }, at('2026-12-20T12:00:00Z'));
assert(e.mode === 'steady' && e.expired === true, 'an end that passed while Mako was closed still drops to steady on the next read');
// Summer time: an end day in July drops at 04:00 UTC the next day.
assert(bm.effectiveMode({ mode: 'full_tilt', ends: '2027-07-04' }, at('2027-07-05T03:59:00Z')).mode === 'full_tilt'
  && bm.effectiveMode({ mode: 'full_tilt', ends: '2027-07-04' }, at('2027-07-05T04:00:00Z')).mode === 'steady', 'in summer time the drop is at midnight Eastern (04:00 UTC)');
assert(bm.easternOffsetMinutes('2026-03-07') === -300 && bm.easternOffsetMinutes('2026-03-08') === -240 && bm.easternOffsetMinutes('2026-10-31') === -240 && bm.easternOffsetMinutes('2026-11-01') === -300,
  'the Eastern offset follows the second Sunday of March and the first Sunday of November (for the day after the end)');

process.stdout.write('\nUnreadable or unknown: steady with a notice, never full tilt\n');
e = bm.effectiveMode({ unreadable: 'the file is not JSON' }, NOW);
assert(e.mode === 'steady' && /could not be read \(the file is not JSON\)/.test(e.notice), 'an unreadable record shows steady and says why');
e = bm.effectiveMode({ mode: 'turbo', ends: '2026-12-16' }, NOW);
assert(e.mode === 'steady' && /"turbo" is not one Mako knows/.test(e.notice), 'an unknown mode shows steady with a notice');
e = bm.effectiveMode({ mode: 'full_tilt' }, NOW);
assert(e.mode === 'steady' && /without a valid end date/.test(e.notice), 'full tilt stored with no end date shows steady, never full tilt');
e = bm.effectiveMode({ mode: 'off', ends: 'soon' }, NOW);
assert(e.mode === 'steady' && e.notice, 'off with a broken end date shows steady');
for (const bad of ['full_tilt', 42, [], true]) assert(bm.effectiveMode(bad, NOW).mode === 'steady' && bm.effectiveMode(bad, NOW).notice, `a stored ${JSON.stringify(bad)} shows steady with a notice`);
assert(bm.effectiveMode({ mode: 'steady', ends: '2020-01-01' }, NOW).mode === 'steady' && bm.effectiveMode({ mode: 'steady', ends: '2020-01-01' }, NOW).notice === null, 'steady ignores a stray end date');
let threw = null; try { bm.effectiveMode(undefined, 'not a time'); } catch (err) { threw = err; }
assert(threw instanceof TypeError, 'a broken clock throws rather than guessing');

process.stdout.write('\nLimits\n');
const off = bm.effectiveMode({ mode: 'off', ends: '2026-12-12' }, NOW);
const st = bm.effectiveMode(undefined, NOW);
const ft = bm.effectiveMode({ mode: 'full_tilt', ends: '2026-12-16' }, NOW);
assert(bm.laneLimit(off, 0) && bm.laneLimit(off, 0).code === 'build_mode_limit' && /off: no lane starts/.test(bm.laneLimit(off, 0).reason), 'off: any lane is refused');
assert(bm.laneLimit(st, 1) === null && bm.laneLimit(st, 2) && /allows 2 lanes/.test(bm.laneLimit(st, 2).reason), 'steady: a second lane starts, a third is refused');
assert(bm.laneLimit(ft, 5) === null && bm.laneLimit(ft, 6) && /allows 6 lanes/.test(bm.laneLimit(ft, 6).reason), 'full tilt: a sixth lane starts, a seventh is refused');
assert(bm.buildAheadLimit(off, 0) === null && bm.buildAheadLimit(off, 1) && /no levels/.test(bm.buildAheadLimit(off, 1).reason), 'off: no build-ahead');
assert(bm.buildAheadLimit(st, 1) === null && bm.buildAheadLimit(st, 2) && /at most 1 level;/.test(bm.buildAheadLimit(st, 2).reason), 'steady: one level, two refused');
assert(bm.buildAheadLimit(ft, 2) === null && bm.buildAheadLimit(ft, 3) && /at most 2 levels/.test(bm.buildAheadLimit(ft, 3).reason), 'full tilt: two levels, three refused');
assert(bm.buildAheadLimit(st, undefined) === null, 'a lane that builds ahead on nothing passes');
assert(bm.bundleLimit(st, [12]) === null && bm.bundleLimit(st, [12, 13]) && /does not bundle/.test(bm.bundleLimit(st, [12, 13]).reason), 'steady: one issue is not a bundle; two are refused');
assert(bm.bundleLimit(off, [1, 2]) !== null, 'off: no bundle');
assert(bm.bundleLimit(ft, [1, 2, 3, 4, 5]) === null && bm.bundleLimit(ft, [1, 2, 3, 4, 5, 6]) && /at most 5 issues/.test(bm.bundleLimit(ft, [1, 2, 3, 4, 5, 6]).reason), 'full tilt: up to 5 issues, a sixth refused');
assert(bm.bundleLimit(st, [7, 7]) === null, 'the same issue twice counts once');
assert(bm.laneLimit(bm.effectiveMode({ mode: 'full_tilt', ends: '2026-12-16' }, at('2026-12-18T00:00:00Z')), 2) !== null, 'after the drop a third lane is refused again (steady\'s limit applies)');
threw = null; try { bm.laneLimit({ mode: 'full_tilt' }, 1); } catch (err) { threw = err; }
assert(threw instanceof TypeError, 'a limit check on something that is not an effective mode throws');
threw = null; try { bm.laneLimit(st, -1); } catch (err) { threw = err; }
assert(threw instanceof TypeError, 'a negative running count throws');

process.stdout.write(`\nbuild-mode: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
