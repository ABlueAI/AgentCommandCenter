'use strict';

// S95: per-repository build modes (docs/PLAN-1.1.md "S95 details"; D-117), on Claude Squad's
// pattern, not its code (docs/decisions/OSS-build-mode.md, PATTERN-MINE). Pure: no clock, file or
// IPC of its own. The caller passes `now` and the stored record; this module says which mode is in
// force, what it allows, and why a request is refused.
//
//   MODES                       the three modes and their limits (the settings table in "S95 details")
//   effectiveMode(stored, now)  the mode in force for one repository: an end date that has passed
//                               (also while Mako was closed) drops it to steady; an unreadable or
//                               unknown record shows steady with a notice, never full tilt or off
//   checkSet(request, now)      whether Blue's switch may store this mode (off and full tilt need a
//                               future end date; steady takes none)
//   laneLimit(eff, running)     refusal when one more lane would pass the mode's lane count
//   buildAheadLimit(eff, depth) refusal when a build-ahead is deeper than the mode allows
//   bundleLimit(eff, issues)    refusal when a lane bundles issues the mode doesn't allow
//   describe(eff)               the top bar's one line ("Full tilt until 2026-12-16")
//
// A refusal here is { code, reason }; the dispatch core turns it into its own refusal code.

const MODE_IDS = ['off', 'steady', 'full_tilt'];
const DEFAULT_MODE = 'steady';

// The settings table (docs/PLAN-1.1.md "S95 details"). `lanes` is how many lanes may run at once in
// one repository; `buildAheadDepth` how many levels a build-ahead may go (AGENTS.md "Build ahead",
// D-115 and D-116); `bundleMax` how many issues one lane may bundle (0 or 1: no bundling).
const MODES = Object.freeze({
  off: Object.freeze({
    id: 'off', label: 'Off', endRequired: true, lanes: 0, newWork: 'none (open PRs wait)',
    buildAheadDepth: 0, bundleMax: 1, sweeper: 'every 6 hours', usageTarget: 'none',
  }),
  steady: Object.freeze({
    id: 'steady', label: 'Steady', endRequired: false, lanes: 2,
    newWork: 'its own PRs, then READY rows whose Needs are met',
    buildAheadDepth: 1, bundleMax: 1, sweeper: 'every 6 hours', usageTarget: 'under about 50%',
  }),
  full_tilt: Object.freeze({
    id: 'full_tilt', label: 'Full tilt', endRequired: true, lanes: 6, newWork: 'the full lane queue',
    buildAheadDepth: 2, bundleMax: 5, sweeper: 'hourly', usageTarget: 'about 95%',
  }),
});

// An end date is a calendar day (YYYY-MM-DD). The mode holds through that whole day in the
// repository's time zone and drops to steady when the next day starts; Blue's days are Eastern
// (D-114: "ends after 2026-12-16 Eastern"), so the caller passes the zone's offset for the end day.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDay(s) {
  const m = DAY.exec(String(s));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// The instant the mode ends: the start of the day after `ends`, in a zone `offsetMinutes` from UTC
// (Eastern is -300, or -240 in summer). Returns a millisecond time.
function endInstant(ends, offsetMinutes) {
  const m = DAY.exec(ends);
  return Date.UTC(+m[1], +m[2] - 1, +m[3] + 1) - (offsetMinutes || 0) * 60000;
}

// America/New_York's offset on a given day, from the US rule in force since 2007: summer time from
// the second Sunday of March to the first Sunday of November. Good enough for an end date, which
// only needs the right day; a pure function so tests can cross it without the machine's zone.
function easternOffsetMinutes(ends) {
  const m = DAY.exec(ends);
  const y = +m[1];
  const nthSunday = (month, n) => {
    const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + 7 * (n - 1);
  };
  const t = Date.UTC(y, +m[2] - 1, +m[3] + 1); // the day after the end day, when the drop happens
  const dstStart = Date.UTC(y, 2, nthSunday(2, 2));
  const dstEnd = Date.UTC(y, 10, nthSunday(10, 1));
  // Midnight on the day summer time starts is still standard time (the change is at 2 AM), and
  // midnight on the day it ends is still summer time.
  return t > dstStart && t <= dstEnd ? -240 : -300;
}

function toMs(now) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(t)) throw new TypeError('build-mode: now must be a Date or a time in milliseconds');
  return t;
}

function steady(notice) {
  return { mode: 'steady', ends: null, limits: MODES.steady, stored: null, notice: notice || null };
}

// The mode in force. `stored` is what the store read for this repository: undefined or null when
// nothing was ever set (steady, no notice), { mode, ends } when set, or { unreadable: reason } when
// the store couldn't read it.
function effectiveMode(stored, now) {
  const t = toMs(now);
  if (stored === undefined || stored === null) return steady(null);
  if (typeof stored !== 'object' || Array.isArray(stored)) return steady('The build mode could not be read, so it shows steady.');
  if (typeof stored.unreadable === 'string') return steady(`The build mode could not be read (${stored.unreadable.slice(0, 200)}), so it shows steady.`);
  const id = stored.mode;
  if (!MODE_IDS.includes(id)) return steady(`The stored build mode "${String(id).slice(0, 40)}" is not one Mako knows, so it shows steady.`);
  const limits = MODES[id];
  if (!limits.endRequired) return { mode: id, ends: null, limits, stored: { mode: id, ends: null }, notice: null };
  if (!validDay(stored.ends)) return steady(`${limits.label} was stored without a valid end date, so it shows steady.`);
  if (t >= endInstant(stored.ends, easternOffsetMinutes(stored.ends))) {
    const out = steady(`${limits.label} ended on ${stored.ends}; the mode dropped to steady.`);
    out.stored = { mode: id, ends: stored.ends };
    out.expired = true;
    return out;
  }
  return { mode: id, ends: stored.ends, limits, stored: { mode: id, ends: stored.ends }, notice: null };
}

// Whether Blue's switch may store { mode, ends }. Returns null when it may, or { reason }.
function checkSet(request, now) {
  const t = toMs(now);
  const r = request && typeof request === 'object' ? request : {};
  if (!MODE_IDS.includes(r.mode)) return { reason: 'Pick off, steady or full tilt.' };
  const limits = MODES[r.mode];
  if (!limits.endRequired) {
    return r.ends === undefined || r.ends === null || r.ends === '' ? null : { reason: 'Steady runs until it is changed: it takes no end date.' };
  }
  if (r.ends === undefined || r.ends === null || r.ends === '') return { reason: `${limits.label} needs an end date; it drops to steady then.` };
  if (!validDay(r.ends)) return { reason: 'The end date must be a day written YYYY-MM-DD.' };
  if (t >= endInstant(r.ends, easternOffsetMinutes(r.ends))) return { reason: `The end date ${r.ends} has already passed.` };
  return null;
}

function limitsOf(eff) {
  if (!eff || !eff.limits || !MODE_IDS.includes(eff.mode)) throw new TypeError('build-mode: pass the result of effectiveMode');
  return eff.limits;
}

function laneLimit(eff, running) {
  const l = limitsOf(eff);
  const n = Number(running);
  if (!Number.isInteger(n) || n < 0) throw new TypeError('build-mode: running must be a count');
  if (l.lanes === 0) return { code: 'build_mode_limit', reason: 'The build mode is off: no lane starts.' };
  if (n >= l.lanes) return { code: 'build_mode_limit', reason: `${l.label} allows ${l.lanes} lanes at once in this repository; ${n} are running.` };
  return null;
}

function buildAheadLimit(eff, depth) {
  const l = limitsOf(eff);
  const n = depth === undefined || depth === null ? 0 : Number(depth);
  if (!Number.isInteger(n) || n < 0) throw new TypeError('build-mode: depth must be a count');
  if (n > l.buildAheadDepth) {
    return { code: 'build_mode_limit', reason: `${l.label} allows a build-ahead ${l.buildAheadDepth === 0 ? 'of no levels' : `of at most ${l.buildAheadDepth} level${l.buildAheadDepth === 1 ? '' : 's'}`}; this lane asks for ${n}.` };
  }
  return null;
}

function bundleLimit(eff, issues) {
  const l = limitsOf(eff);
  const n = issues === undefined || issues === null ? 0 : (Array.isArray(issues) ? new Set(issues).size : NaN);
  if (!Number.isInteger(n)) throw new TypeError('build-mode: issues must be a list');
  if (n > l.bundleMax) {
    return { code: 'build_mode_limit', reason: l.bundleMax <= 1 ? `${l.label} does not bundle issues; this lane bundles ${n}.` : `${l.label} bundles at most ${l.bundleMax} issues; this lane bundles ${n}.` };
  }
  return null;
}

function describe(eff) {
  const l = limitsOf(eff);
  return eff.ends ? `${l.label} until ${eff.ends}` : l.label;
}

module.exports = {
  MODE_IDS,
  DEFAULT_MODE,
  MODES,
  validDay,
  endInstant,
  easternOffsetMinutes,
  effectiveMode,
  checkSet,
  laneLimit,
  buildAheadLimit,
  bundleLimit,
  describe,
};
