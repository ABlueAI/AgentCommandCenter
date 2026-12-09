'use strict';
// Run: node app/pane-status/pane-status-freshness.test.js
//
// The staleness policy, asserted at EXACT millisecond boundaries on a fake clock, and the full
// PostToolUse matrix. These are the numbers a future edit is most likely to nudge, so they are pinned
// on both sides rather than "roughly two minutes".

const freshness = require('./pane-status-freshness');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const R = freshness.UNKNOWN_REASON;

// ---------------------------------------------------------------- constants and their coupling
assert(freshness.MAX_NONTERMINAL_STALE_MS === 120000, 'MAX_NONTERMINAL_STALE_MS is 120000');
assert(freshness.HEARTBEAT_MS === 5000, 'HEARTBEAT_MS is 5000');
assert(freshness.WORST_CASE_STALE_MS === 125000, 'documented worst case is 125000 = 120000 + 5000');
assert(freshness.WORST_CASE_STALE_MS === freshness.MAX_NONTERMINAL_STALE_MS + freshness.HEARTBEAT_MS,
  'the worst case is DERIVED from the two constants, so it cannot drift from them');

function resolve(over) {
  return freshness.resolveDisplayState(Object.assign({
    lastEvent: 'UserPromptSubmit', lastEventAt: 0, lastRefreshAt: null,
    now: 0, versionSupported: true, overrideReason: null,
  }, over));
}

// ---------------------------------------------------------------- the 120000 boundary, exactly
// Only `working` ages: a turn that goes silent for over 2 minutes may have crashed mid-turn.
assert(resolve({ now: 119999 }).state === 'working', 'working: at 119999ms the state still shows');
assert(resolve({ now: 120000 }).state === 'working', 'working: at exactly 120000ms the state STILL shows (boundary is strictly greater)');
const past = resolve({ now: 120001 });
assert(past.state === 'unknown' && past.reason === R.STALE, 'working: at 120001ms it becomes unknown/stale (a crash mid-turn)');

// ---------------------------------------------------------------- wait states hold (Blue, step 55)
// Needs you, turn ended and idle are WAIT states: Claude Code is waiting for Blue, and no hook fires
// while it waits. They stay true until the next event, or until the PTY exits (main publishes
// `exited` itself). Ageing them to unknown after 2 minutes turned a waiting pane grey (Blue's step 55
// on H1, 2026-12-03: "tasks do mot change the colors at all. constant grey.").
for (const [ev, st] of [['Notification', 'attention'], ['Stop', 'turn ended'], ['SessionStart', 'idle']]) {
  for (const now of [119999, 120000, 120001, 600000, 86400000]) {
    const r = resolve({ lastEvent: ev, now });
    assert(r.state === st && r.reason === null, `${ev} -> ${st} still shows at ${now}ms (a wait state does not age)`);
  }
}
eq(freshness.AGEING_STATES, ['working'], 'working is the only state that ages');
eq(freshness.WAIT_STATES, ['attention', 'turn ended', 'idle'], 'needs you, turn ended and idle are the wait states');
// Every state an event can set is classified exactly once: it ages, it holds, or it is terminal. A
// state added to the protocol fails here until someone decides which.
{
  const protocol = require('./pane-status-protocol');
  const states = Array.from(new Set(Object.values(protocol.EVENT_STATE).filter((s) => typeof s === 'string')));
  assert(states.length > 0, 'the protocol maps events to states');
  for (const st of states) {
    const homes = [freshness.AGEING_STATES.includes(st), freshness.WAIT_STATES.includes(st), protocol.TERMINAL_STATES.has(st)].filter(Boolean).length;
    eq(homes, 1, `"${st}" ages, holds or is terminal: exactly one`);
  }
}
// The hold reads WAIT_STATES: a non-terminal state outside it ages (fail-closed for new states).
{
  const protocol = require('./pane-status-protocol');
  const saved = protocol.EVENT_STATE;
  const fake = Object.freeze(Object.assign({}, saved, { SessionStart: 'brand-new-state' }));
  protocol.EVENT_STATE = fake;
  let aged = null;
  try { aged = resolve({ lastEvent: 'SessionStart', now: 120001 }); } finally { protocol.EVENT_STATE = saved; }
  assert(aged && aged.state === 'unknown' && aged.reason === R.STALE, 'a state that is not a listed wait state ages to stale');
}

// Claude Code's idle Notification after a turn (docs/NEEDS-YOU-ALERTS.md) is kept on purpose: it moves
// a finished pane to needs you, which then holds like any wait state.
assert(freshness.classifyEvent('Notification', 'turn ended').apply === 'state',
  'a Notification after a turn ended is applied (it is not suppressed)');
{
  const r = resolve({ lastEvent: 'Notification', lastEventAt: 60000, now: 60000 + 3600000 });
  assert(r.state === 'attention' && r.reason === null, 'and the pane then holds needs you an hour later');
}

// ---------------------------------------------------------------- terminal states never age out
for (const [ev, st] of [['SessionEnd', 'exited'], ['StopFailure', 'failed']]) {
  const r = resolve({ lastEvent: ev, now: 999999999 });
  assert(r.state === st && r.reason === null, `${ev} -> ${st} is terminal and never ages to unknown`);
}

// A wait state still yields to the gates that come first: an override, the version gate.
assert(resolve({ lastEvent: 'Notification', overrideReason: R.NOT_INSTALLED, now: 600000 }).reason === R.NOT_INSTALLED,
  'an override still outranks a held wait state');
assert(resolve({ lastEvent: 'Notification', versionSupported: false, now: 0 }).reason === R.VERSION_MISMATCH,
  'the version gate still outranks a held wait state');

// ---------------------------------------------------------------- the three unknowns are distinct
assert(resolve({ versionSupported: false }).reason === R.VERSION_MISMATCH, 'unsupported version -> version-mismatch');
assert(resolve({ lastEvent: null, lastEventAt: null }).reason === R.NO_SIGNAL, 'never heard anything -> no-signal');
assert(resolve({ now: 200000 }).reason === R.STALE, 'heard something that aged -> stale');
assert(resolve({ overrideReason: R.HOOK_REMOVED }).reason === R.HOOK_REMOVED, 'an override outranks a live state');
eq(R.NOT_ENROLLED, 'not-enrolled', 'a pane main refused to enroll has its own reason');
assert(resolve({ overrideReason: R.RECONCILIATION_REQUIRED, now: 0 }).state === 'unknown',
  'reconciliation-required forces unknown even with a fresh event');

// version gate outranks a fresh event, because we do not trust the vocabulary at all
assert(resolve({ versionSupported: false, now: 0 }).state === 'unknown',
  'an unsupported version shows unknown even when the event just arrived');

{
  const r = resolve({ lastEvent: 'UnrecognizedEvent', lastEventAt: 0, now: 0 });
  assert(r.state === 'unknown' && r.reason === R.NO_SIGNAL,
    'an unrecognized event cannot be used as a state-bearing event');
}
{
  const r = resolve({ lastEvent: 'Notification', lastEventAt: 0, now: 999999,
    versionSupported: false, overrideReason: R.NOT_ENROLLED });
  assert(r.state === 'unknown' && r.reason === R.NOT_ENROLLED,
    'the enrollment refusal takes precedence over the version mismatch and held wait state');
}

// ---------------------------------------------------------------- refresh extends freshness
assert(resolve({ lastEventAt: 0, lastRefreshAt: 100000, now: 220000 }).state === 'working',
  'a refresh at 100000 keeps the pane alive until 220000');
assert(resolve({ lastEventAt: 0, lastRefreshAt: 100000, now: 220001 }).reason === R.STALE,
  'and it ages out 120000ms after the REFRESH, not after the original event');
assert(resolve({ lastEventAt: 100000, lastRefreshAt: 50000, now: 220000 }).state === 'working',
  'an older refresh never shortens freshness');

// ---------------------------------------------------------------- the PostToolUse matrix
// PostToolUse refreshes ONLY when the resolved display state is currently `working`.
const shouldRefresh = ['working'];
const mustNotTouch = ['idle', 'attention', 'turn ended', 'failed', 'exited', 'unknown'];
for (const st of shouldRefresh) {
  assert(freshness.classifyEvent('PostToolUse', st).apply === 'refresh', `PostToolUse refreshes when state is "${st}"`);
}
for (const st of mustNotTouch) {
  assert(freshness.classifyEvent('PostToolUse', st).apply === 'none', `PostToolUse is a NO-OP when state is "${st}"`);
}

// Every state-bearing event applies as a state, regardless of the current state.
for (const ev of ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'StopFailure', 'SessionEnd', 'PreToolUse']) {
  assert(freshness.classifyEvent(ev, 'unknown').apply === 'state', `${ev} applies as a state`);
}
assert(freshness.classifyEvent('PermissionRequest', 'working').apply === 'none', 'a non-allowlisted event does nothing');

// THE RESURRECTION GUARD: a pane that has already aged into stale `unknown` must not be revived by a
// late PostToolUse. This is why classifyEvent takes the RESOLVED state rather than the stored event.
assert(freshness.classifyEvent('PostToolUse', 'unknown').apply === 'none',
  'a stale-unknown pane is NOT resurrected by a late PostToolUse');

assert(resolve({ lastEvent: 'PostToolUse' }).reason === R.NO_SIGNAL,
  'a refresh-only last event cannot stand in for a state-bearing signal');
assert(resolve({ staleMs: 20, now: 20 }).state === 'working' &&
  resolve({ staleMs: 20, now: 21 }).reason === R.STALE,
'custom stale thresholds use the same inclusive freshness boundary');
assert(freshness.resolveDisplayState().reason === R.VERSION_MISMATCH, 'missing version evidence leaves state unknown');

process.stdout.write(`\npane-status-freshness: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
