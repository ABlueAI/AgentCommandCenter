'use strict';
// Run: node app/composer/safe-phrase.test.js
//
// S79: the safe phrase (docs/COMPOSER-V1.md "The safe phrase"; docs/PLAN-1.1.md S79). Model-free.
// The phrases here are fixture values made up for this file; Blue's phrase is never in the repo.
//
// Covers the row's tests: the hash verifies and rejects; three wrong tries lock it for 15 minutes,
// and the lock survives a restart; the deny-list entry; the change warning; the talk-box refusal;
// Tier 3 refused without a correct phrase; a reset refused when Windows Hello fails, is cancelled
// or can't run (an injected verifier); an approval for one lane refused for another lane and for a
// restart of the same lane; nothing writes the phrase anywhere (logs, the event log, settings and
// the stored file are grepped). And S51's failure paths: safeStorage unavailable, a hash that won't
// decrypt, a hash missing after one was set, each refusing Tier 3 by name, never storing plain
// text, and needing Windows Hello to set a phrase.

const fs = require('fs');
const os = require('os');
const path = require('path');
const sp = require('./safe-phrase');
const hello = require('./windows-hello');
const policy = require('./dispatch-policy');
const { createEventLog } = require('./event-log');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

// Fixture values only, made up for this test.
const PHRASE = 'fixture only lantern copper seventeen';
const OTHER = 'fixture only granite willow ninety';
const FAST = { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 };

// A rig: an in-memory hash file and settings marker, a fake safeStorage (reversible, so the test
// can see what was encrypted), a clock, Hello, and every line the module logs or warns.
function rig(o = {}) {
  const r = {
    file: o.file === undefined ? null : o.file,
    marker: o.marker === undefined ? null : o.marker,
    t: o.t || 1_000_000,
    logs: [], warns: [], writes: [], markerSets: [], encrypted: [],
    available: o.available !== undefined ? o.available : true,
    decryptThrows: false,
    hello: o.hello || (async () => ({ result: 'verified' })),
    helloCalls: 0,
  };
  r.deps = {
    store: {
      read: () => { if (r.readThrows) { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } return r.file; },
      write: (text) => { if (r.writeThrows) { const e = new Error('nope'); e.code = 'EACCES'; throw e; } r.writes.push(text); r.file = text; },
    },
    marker: { get: () => r.marker, set: (v) => { r.markerSets.push(v); r.marker = v; } },
    encryption: {
      isAvailable: () => r.available,
      encrypt: (s) => { r.encrypted.push(s); return Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'); },
      decrypt: (b) => {
        if (r.decryptThrows) throw new Error('decrypt failed');
        const s = Buffer.from(b).toString('utf8');
        if (!s.startsWith('ENC:')) throw new Error('not ours');
        return Buffer.from(s.slice(4), 'base64').toString('utf8');
      },
    },
    verifyHello: async (msg) => { r.helloCalls++; return r.hello(msg); },
    now: () => r.t,
    log: (l) => r.logs.push(l),
    warn: (l) => r.warns.push(l),
    scryptParams: FAST,
  };
  r.make = () => sp.createSafePhrase(r.deps);
  return r;
}
// A real dispatch core (event log, Claude adapter, checked send path) with fake panes and the given
// phrase hooks.
function tier3Core(dir, hooks, events) {
  const { createClaudeAdapter } = require('./adapters');
  const { createSendPath } = require('./send-path');
  const { createDispatchCore } = require('./dispatch-server');
  const log = createEventLog({ dir });
  log.readBack();
  const launches = [];
  let panes = 0, sids = 0, ids = 0;
  const adapter = createClaudeAdapter({
    log, records: [],
    launch: async (req) => { launches.push(req); return { ok: true, pane_id: `pane-${++panes}` }; },
    write: () => ({ ok: true }), status: () => null, lastMessage: () => undefined,
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    isPaused: () => false,
  });
  let core;
  const sendPath = createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: (i) => events.push(i), isPaused: () => core.isPaused() });
  core = createDispatchCore({ unguardedAdaptersForTests: true,
    log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sendPath,
    sleep: async () => {}, now: () => new Date(Date.parse('2026-12-08T08:00:00Z')), randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, Date.parse('2026-12-08T08:00:00Z')),
    phraseGate: hooks.phraseGate, phraseUsed: hooks.phraseUsed,
  });
  return { core, launches };
}
// The digest Mako keeps on record for a hash file: its ciphertext and its lock.
const digest = (enc, lk) => require('crypto').createHash('sha256').update(`${enc}\u0000${lk.failures}\u0000${lk.until}`, 'utf8').digest('hex');
const START = (plan, lane) => ({ kind: 'start', plan_id: plan, lane_id: lane });
const RESTART = (task, lane) => ({ kind: 'restart', task_id: task, lane_id: lane });

async function main() {
  process.stdout.write('\nthe hash verifies and rejects\n');
  {
    const r = rig();
    const s = r.make();
    assert(s.status().state === 'not_set' && s.gate(START('p1', 'l1')) !== true, 'nothing set: no Tier 3 approval');
    assert((await s.setPhrase(PHRASE, 'fixture only lantern copper seventeen!')).code === 'mismatch', 'the two entries must match');
    assert((await s.setPhrase('short one', 'short one')).code === 'invalid_phrase', `a phrase under ${sp.MIN_CHARS} characters is refused`);
    assert((await s.setPhrase('fixture\u0007 only bell phrase', 'fixture\u0007 only bell phrase')).code === 'invalid_phrase', 'a control character is refused');
    assert((await s.setPhrase(PHRASE, PHRASE)).ok === true, 'the first phrase is set without Windows Hello');
    assert(r.helloCalls === 0, 'and Hello was not asked');
    assert(s.status().state === 'ok' && s.status().triesLeft === 3, 'the phrase is usable, three tries');
    const stored = JSON.parse(r.file);
    const rec = JSON.parse(r.encrypted[r.encrypted.length - 1]);
    assert(stored.v === 1 && typeof stored.enc === 'string' && Object.keys(stored).sort().join() === 'enc,lock,v', 'the file holds only the encrypted hash and the lock');
    assert(rec.N === FAST.N && Buffer.from(rec.salt, 'base64').length === 16 && Buffer.from(rec.hash, 'base64').length === 32, 'the encrypted record is a scrypt hash with a 16-byte salt');
    assert((await s.approve(START('p1', 'l1'), OTHER)).code === 'wrong_phrase', 'a wrong phrase is rejected');
    assert((await s.approve(START('p1', 'l1'), PHRASE)).ok === true, 'the right phrase verifies');
    assert((await s.approve(START('p1', 'l1'), '  fixture only   lantern copper seventeen ')).ok === true, 'spaces at the ends and runs of spaces don\'t matter');
    assert((await s.approve(START('p1', 'l1'), PHRASE.toUpperCase())).code === 'wrong_phrase', 'case does');
    assert((await s.setPhrase(OTHER, OTHER)).code === 'needs_hello', 'once a phrase is set, a new one needs Windows Hello');
    // The production scrypt settings run (the maxmem raise is needed for N 2^15, r 8).
    const real = rig(); delete real.deps.scryptParams;
    const sr = real.make();
    assert((await sr.setPhrase(PHRASE, PHRASE)).ok && JSON.parse(real.encrypted[0]).N === 32768, 'the app\'s own settings (N 2^15, r 8, p 1) hash and verify');
    assert((await sr.approve(START('p', 'l'), PHRASE)).ok && (await sr.approve(START('p', 'l'), OTHER)).code === 'wrong_phrase', 'and verify and reject with them');
  }

  process.stdout.write('\nlockout and its timer\n');
  {
    const r = rig();
    const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    let a = await s.approve(START('p1', 'l1'), OTHER);
    assert(a.code === 'wrong_phrase' && a.triesLeft === 2, 'first wrong try: two left');
    a = await s.approve(START('p1', 'l1'), OTHER);
    assert(a.code === 'wrong_phrase' && a.triesLeft === 1, 'second wrong try: one left');
    a = await s.approve(START('p1', 'l1'), OTHER);
    assert(a.code === 'locked' && a.lockedUntil === r.t + 15 * 60 * 1000, 'third wrong try locks it for 15 minutes');
    assert((await s.approve(START('p1', 'l1'), PHRASE)).code === 'locked', 'while locked, even the right phrase is refused');
    assert(s.gate(START('p1', 'l1')) === false, 'and nothing was approved');
    // A restart of Mako doesn't clear the lock.
    const s2 = r.make();
    assert((await s2.approve(START('p1', 'l1'), PHRASE)).code === 'locked', 'the lock survives a restart of Mako (kept on disk)');
    r.t += 15 * 60 * 1000 - 1;
    assert((await s.approve(START('p1', 'l1'), PHRASE)).code === 'locked', 'one millisecond before the 15 minutes: still locked');
    r.t += 1;
    assert((await s.approve(START('p1', 'l1'), PHRASE)).ok === true, 'after 15 minutes the right phrase passes');
    assert(s.status().triesLeft === 3, 'and the tries start again at three');
    assert((await s.approve(START('p1', 'l1'), OTHER)).triesLeft === 2, 'a later wrong try counts from three again');
    // Wrong tries before a restart still count after it.
    const s3 = r.make();
    assert((await s3.approve(START('p1', 'l1'), OTHER)).triesLeft === 1, 'a restart doesn\'t reset the count of wrong tries');
    // Three tries at once still lock (one try at a time).
    const q = rig(); const sq = q.make(); await sq.setPhrase(PHRASE, PHRASE);
    const all = await Promise.all([1, 2, 3, 4].map(() => sq.approve(START('p', 'l'), OTHER)));
    assert(all.map((x) => x.code).join() === 'wrong_phrase,wrong_phrase,locked,locked', 'four tries sent at once: two wrong, then locked');
  }

  process.stdout.write('\none approval covers one lane, once\n');
  {
    const r = rig();
    const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    await s.approve(START('p1', 'l1'), PHRASE);
    assert(s.gate(START('p1', 'l1')) === true, 'the lane Blue typed it for passes');
    assert(s.gate(START('p1', 'l2')) === false, 'an approval given for one lane is refused for another lane');
    assert(s.gate(START('p2', 'l1')) === false, 'and for the same lane name in another plan');
    assert(s.gate(RESTART('p1', 'l1')) === false && s.use(RESTART('task-1', 'l1')) === false, 'and for a restart of the same lane');
    assert(s.gate(START('p1', 'l1')) === true, 'looking doesn\'t use it up');
    assert(s.use(START('p1', 'l1')) === true, 'the start uses it');
    assert(s.gate(START('p1', 'l1')) === false && s.use(START('p1', 'l1')) === false, 'once used, it is gone');
    await s.approve(RESTART('task-1', 'l1'), PHRASE);
    assert(s.gate(START('p1', 'l1')) === false, 'a restart approval doesn\'t start the lane fresh');
    assert(s.use(RESTART('task-1', 'l1')) === true && s.use(RESTART('task-1', 'l1')) === false, 'a restart approval restarts once');
    // use() while scrypt runs: the phrase was submitted for what the lane was before. scrypt answers in a
    // later turn of the event loop, so after these microtasks the check has begun and can't have ended.
    let ended = false;
    const during = s.approve(START('p1', 'l6'), PHRASE).then((x) => { ended = true; return x; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert(ended === false, 'the check is still running');
    s.use(START('p1', 'l6'));
    assert((await during).code === 'lane_moved_on' && s.gate(START('p1', 'l6')) === false, 'an approval taken back while the phrase is checked approves nothing');
    // And before the check has begun.
    const late = s.approve(START('p1', 'l4'), PHRASE);
    assert(s.use(START('p1', 'l4')) === false, 'nothing to take back yet while the phrase is checked');
    const lateRes = await late;
    assert(lateRes.ok === false && lateRes.code === 'lane_moved_on' && s.gate(START('p1', 'l4')) === false, 'the same when it is taken back before the check begins');
    assert(s.status().triesLeft === 3, 'and it is not a wrong try');
    const waiting = [s.approve(START('p1', 'l5'), PHRASE), s.approve(START('p1', 'l4'), PHRASE)];
    s.use(START('p1', 'l4')); s.use(START('p1', 'l9'));
    const [other, queued] = await Promise.all(waiting);
    assert(other.ok === true && queued.code === 'lane_moved_on', 'the same for a phrase still waiting its turn; another lane\'s approval stands');
    assert((await s.approve(START('p1', 'l4'), PHRASE)).ok === true && s.gate(START('p1', 'l4')) === true, 'typed again afterwards, it counts');
    await s.approve(START('p1', 'l3'), PHRASE);
    r.t += sp.APPROVAL_TTL_MS;
    assert(s.gate(START('p1', 'l3')) === false, 'an approval not used within 10 minutes expires');
    assert((await s.approve({ kind: 'start', plan_id: 'p1' }, PHRASE)).code === 'invalid_scope', 'an approval must name one lane');
    assert((await s.approve({ kind: 'start', plan_id: '../x', lane_id: 'l' }, PHRASE)).code === 'invalid_scope', 'with plain ids');
    // The hooks S77 and S76 take.
    const h = sp.dispatchHooks(s);
    await s.approve(START('p9', 'l9'), PHRASE);
    assert(h.phraseGate('p9', 'l9') === true && h.phraseGate('p9', 'l8') === false, 'phraseGate answers for the start of one lane');
    h.phraseUsed('p9', 'l9');
    assert(h.phraseGate('p9', 'l9') === false, 'phraseUsed uses it up');
    await s.approve(START('p9', 'l9'), PHRASE);
    assert(h.usePhraseApproval({ task_id: 'p9', lane_id: 'l9' }) === false, 'usePhraseApproval (a restart) is not passed by a start approval');
    await s.approve(RESTART('task-9', 'l9'), PHRASE);
    assert(h.usePhraseApproval({ task_id: 'task-9', lane_id: 'l9' }) === true && h.phraseCheckAvailable() === true, 'but by a restart approval for that task\'s lane');
  }

  process.stdout.write('\nTier 3 refused without a correct phrase\n');
  {
    const lane = { lane_id: 'l1', tier: 3 };
    const r = rig();
    const s = r.make();
    const h = sp.dispatchHooks(s);
    const gate = () => policy.tierGate(lane, { phraseGate: () => h.phraseGate('p1', 'l1') });
    let g = gate();
    assert(g && g.code === 'phrase_check_unavailable' && /no safe phrase is set/.test(g.reason), 'no phrase set: Tier 3 refused, named');
    await s.setPhrase(PHRASE, PHRASE);
    g = gate();
    assert(g && g.code === 'tier_needs_phrase', 'a phrase set but not typed: Tier 3 waits for it');
    await s.approve(START('p1', 'l1'), OTHER);
    assert(gate().code === 'tier_needs_phrase', 'a wrong phrase: still refused');
    await s.approve(START('p1', 'l1'), PHRASE);
    assert(gate() === null, 'the right phrase for this lane: Tier 3 passes');
  }

  process.stdout.write('\nthe change warning\n');
  {
    const r = rig();
    const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    await s.approve(START('p1', 'l1'), PHRASE);
    const good = r.file;
    // Something else replaces the hash file while Mako runs (say, with a hash of a phrase it knows).
    const other = rig(); const so = other.make(); await so.setPhrase(OTHER, OTHER);
    r.file = other.file;
    const g = s.gate(START('p1', 'l1'));
    assert(g && g.unavailable === sp.REASONS.changed, 'a hash file changed outside Mako: the check refuses by name');
    assert(r.warns.length === 1 && /changed outside Mako/.test(r.warns[0]), 'and Blue is warned, once');
    assert((await s.approve(START('p1', 'l1'), OTHER)).code === 'phrase_check_unavailable', 'the replaced hash\'s phrase is not accepted');
    r.file = good;
    assert(s.status().state === 'changed', 'putting the file back doesn\'t clear it: only a new phrase does');
    s.status(); s.gate(START('p1', 'l1'));
    assert(r.warns.length === 1, 'the warning is not repeated on every check');
    assert((await s.setPhrase(PHRASE, PHRASE)).code === 'needs_hello', 'setting a phrase now needs Windows Hello');
    assert((await s.resetWithHello(PHRASE, PHRASE)).ok === true && s.status().state === 'ok', 'after Windows Hello, a new phrase clears it');
    // At start-up: a file with no digest on record, or a different digest, is a change.
    // The file changes while a correct phrase is being checked: no approval is given.
    const rc = rig(); const sc = rc.make(); await sc.setPhrase(PHRASE, PHRASE);
    // The first read (before scrypt) sees the real file; every read after it sees a replaced one.
    const realRead = rc.deps.store.read;
    let reads = 0;
    rc.deps.store.read = () => (++reads === 1 ? realRead() : other.file);
    const res = await sc.approve(START('p1', 'l1'), PHRASE);
    rc.deps.store.read = realRead;
    assert(reads >= 2 && res.code === 'phrase_check_unavailable' && sc.gate(START('p1', 'l1')) !== true, 'a hash file changed while the phrase was being checked gives no approval');
    const r2 = rig({ file: good, marker: null });
    assert(r2.make().status().state === 'changed' && r2.warns.length === 1, 'at start-up, a hash file Mako has no record of writing is a change');
    const r3 = rig({ file: good, marker: 'f'.repeat(64) });
    assert(r3.make().status().state === 'changed', 'at start-up, a digest that doesn\'t match is a change');
  }

  process.stdout.write('\nfailure paths (S51 details): refused by name, never plain text, Hello to set\n');
  {
    // safeStorage unavailable.
    const r = rig({ available: false });
    const s = r.make();
    assert(s.status().state === 'unavailable' && /safeStorage/.test(s.status().reason), 'safeStorage unavailable: named');
    const g = policy.tierGate({ lane_id: 'l', tier: 3 }, { phraseGate: () => sp.dispatchHooks(s).phraseGate('p', 'l') });
    assert(g.code === 'phrase_check_unavailable' && /safeStorage/.test(g.reason), 'and Tier 3 is refused with that reason');
    assert((await s.setPhrase(PHRASE, PHRASE)).code === 'unavailable' && (await s.resetWithHello(PHRASE, PHRASE)).code === 'unavailable', 'no phrase can be set while it is unavailable');
    assert(r.writes.length === 0 && r.markerSets.length === 0, 'and nothing is written: never a plain-text fallback');
    // A stored hash that won't decrypt.
    const base = rig(); await base.make().setPhrase(PHRASE, PHRASE);
    const r2 = rig({ file: base.file, marker: base.marker }); r2.decryptThrows = true;
    const s2 = r2.make();
    assert(s2.status().state === 'unreadable' && /could not be read or decrypted/.test(s2.status().reason), 'a hash that won\'t decrypt: named');
    assert(s2.gate(START('p', 'l')).unavailable === sp.REASONS.unreadable, 'and Tier 3 is refused with that reason');
    assert((await s2.setPhrase(OTHER, OTHER)).code === 'needs_hello', 'setting a phrase in that state needs Windows Hello');
    r2.decryptThrows = false;
    assert((await s2.resetWithHello(OTHER, OTHER)).ok === true, 'and works after Hello');
    // A record that decrypts but isn't a hash record, and a file that isn't JSON.
    const r2b = rig({ file: JSON.stringify({ v: 1, enc: Buffer.from('ENC:' + Buffer.from('{"v":1}').toString('base64')).toString('base64'), lock: { failures: 0, until: 0 } }) });
    r2b.marker = digest(JSON.parse(r2b.file).enc, { failures: 0, until: 0 });
    assert(r2b.make().status().state === 'unreadable', 'a decrypted record that isn\'t a scrypt hash is unreadable');
    const r2c = rig({ file: '{not json', marker: 'a'.repeat(64) });
    assert(r2c.make().status().state === 'unreadable', 'a file that isn\'t JSON is unreadable');
    const r2d = rig({ file: base.file, marker: base.marker }); r2d.readThrows = true;
    assert(r2d.make().status().state === 'unreadable', 'a file that can\'t be read is unreadable, never "not set"');
    // A hash missing after one was set.
    const r3 = rig({ file: null, marker: base.marker });
    const s3 = r3.make();
    assert(s3.status().state === 'missing' && /missing, though one was set/.test(s3.status().reason), 'a hash missing after one was set: named, never read as "not set"');
    assert(s3.gate(START('p', 'l')).unavailable === sp.REASONS.missing, 'and Tier 3 is refused with that reason');
    assert((await s3.setPhrase(OTHER, OTHER)).code === 'needs_hello', 'setting a phrase in that state needs Windows Hello');
    // The hash file deleted while Mako runs.
    const r4 = rig(); const s4 = r4.make(); await s4.setPhrase(PHRASE, PHRASE); r4.file = null;
    assert(s4.status().state === 'missing', 'a hash file deleted while Mako runs is noticed at the next check');
    const c4 = await s4.checkOutgoingText(PHRASE);
    assert(c4.ok === true && c4.checked === false && c4.state === 'missing' && !c4.reason.includes(PHRASE), 'the talk-box check names a missing hash (a phrase may exist), so S80 can say the check is off');
    // A save that fails is named and leaves Tier 3 refused.
    const r5 = rig(); r5.writeThrows = true; const s5 = r5.make();
    const w = await s5.setPhrase(PHRASE, PHRASE);
    assert(w.code === 'write_failed' && /EACCES/.test(w.reason) && s5.status().usable === false, 'a save that fails is refused by name and nothing is usable');
  }

  process.stdout.write('\na reset needs Windows Hello (an injected verifier)\n');
  {
    for (const [label, fn, why] of [
      ['fails', async () => ({ result: 'failed', detail: 'NotConfiguredForUser' }), /failed/],
      ['is cancelled', async () => ({ result: 'canceled' }), /cancelled/],
      ['can\'t run', async () => ({ result: 'unavailable', detail: 'not Windows' }), /not available/],
      ['throws', async () => { throw new Error('boom'); }, /failed/],
      ['answers something else', async () => ({ result: 'Verified' }), /failed/],
      ['answers nothing', async () => undefined, /failed/],
    ]) {
      const r = rig({ hello: fn });
      const s = r.make();
      await s.setPhrase(PHRASE, PHRASE);
      const before = r.file;
      const res = await s.resetWithHello(OTHER, OTHER);
      assert(res.code === 'hello_refused' && why.test(res.reason) && r.file === before, `a reset is refused when Windows Hello ${label}, and the phrase is unchanged`);
      assert((await s.approve(START('p', 'l'), PHRASE)).ok === true, `the old phrase still works after Hello ${label}`);
    }
    const r = rig();
    const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    await s.approve(START('p', 'l'), PHRASE);
    assert((await s.resetWithHello(OTHER, OTHER + 'x')).code === 'mismatch' && r.helloCalls === 0, 'entries that don\'t match are refused before Hello is asked');
    assert((await s.resetWithHello(OTHER, OTHER)).ok === true && r.helloCalls === 1, 'Hello verified: the new phrase is set');
    assert(s.gate(START('p', 'l')) === false, 'a reset drops approvals given under the old phrase');
    assert((await s.approve(START('p', 'l'), PHRASE)).code === 'wrong_phrase' && (await s.approve(START('p', 'l'), OTHER)).ok, 'the old phrase no longer works; the new one does');
    // A reset while locked (Hello is the way out of a forgotten phrase).
    const rl = rig(); const sl = rl.make(); await sl.setPhrase(PHRASE, PHRASE);
    for (let i = 0; i < 3; i++) await sl.approve(START('p', 'l'), OTHER);
    assert((await sl.resetWithHello(OTHER, OTHER)).ok && (await sl.approve(START('p', 'l'), OTHER)).ok, 'a reset after Hello also clears a lock');
  }

  process.stdout.write('\nthe talk-box refusal\n');
  {
    const r = rig();
    const s = r.make();
    let c = await s.checkOutgoingText(PHRASE);
    assert(c.ok === true && c.checked === false && c.capped === undefined && c.state === 'not_set' && /no safe phrase is set/.test(c.reason), 'no phrase set: nothing to compare with, and it says so (state not_set, not marked capped)');
    await s.setPhrase(PHRASE, PHRASE);
    c = await s.checkOutgoingText(PHRASE);
    assert(c.ok === false && c.code === 'phrase_in_talk_box' && !c.reason.includes(PHRASE), 'a phrase typed into the talk box is refused, without echoing it');
    assert((await s.checkOutgoingText(`  ${PHRASE.replace(/ /g, '   ')}  `)).ok === false, 'with stray spaces too');
    assert((await s.checkOutgoingText(`hi Mako, next step\n${PHRASE}\nthanks`)).ok === false, 'on its own line inside a longer message');
    assert((await s.checkOutgoingText('please start the build lane for S79 and report back')).ok === true, 'an ordinary message goes through');
    assert((await s.checkOutgoingText(OTHER)).ok === true, 'a different phrase of the same length goes through');
    assert((await s.checkOutgoingText(PHRASE.toUpperCase())).ok === true, 'the check is exact, like the phrase box');
    assert((await s.checkOutgoingText(42)).ok === true && (await s.checkOutgoingText('')).ok === true, 'non-text and empty text are not the phrase');
  }

  process.stdout.write('\nnothing writes the phrase anywhere\n');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s79-'));
    try {
      // The app's own store shapes: a real file for the hash, the digest in secure.json (as main.js
      // keeps it), and Mako's settings.json, which nothing here should touch.
      const hashFile = path.join(dir, sp.PHRASE_FILE_NAME);
      const settingsFile = path.join(dir, 'secure.json');
      const appSettings = path.join(dir, 'settings.json');
      fs.writeFileSync(settingsFile, JSON.stringify({ geminiKeyEnc: 'fixture' }));
      fs.writeFileSync(appSettings, JSON.stringify({ theme: 'dark' }));
      const r = rig();
      r.deps.store = {
        read: () => { try { return fs.readFileSync(hashFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
        write: (t) => fs.writeFileSync(hashFile, t),
      };
      r.deps.marker = {
        get: () => JSON.parse(fs.readFileSync(settingsFile, 'utf8')).safePhraseDigest || null,
        set: (v) => fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), safePhraseDigest: v })),
      };
      const s = r.make();
      const answers = [];
      answers.push(await s.setPhrase(PHRASE, PHRASE));
      answers.push(await s.approve(START('p1', 'l1'), OTHER));
      answers.push(await s.approve(START('p1', 'l1'), PHRASE));
      answers.push(await s.checkOutgoingText(`note\n${PHRASE}`));
      answers.push(s.status());
      answers.push(await s.resetWithHello(OTHER, OTHER));
      for (let i = 0; i < 3; i++) answers.push(await s.approve(START('p1', 'l1'), PHRASE));
      // A real dispatch core with its own event log, its phrase hooks from this safe phrase: a Tier 3
      // start refused without the phrase, then started after Blue typed it for that lane.
      const coreEvents = [];
      const core = tier3Core(path.join(dir, 'events'), sp.dispatchHooks(s), coreEvents);
      const plan = await core.core.handle('c1', 'propose_plan', { task_id: 'task-s79', title: 'A Tier 3 task', repo: 'AgentCommandCenter',
        lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'tests pass', tier: 3, context: 'the brief' }] });
      const planId = plan.ok.plan_id;
      const before = await core.core.handle('c1', 'start_pane', { plan_id: planId, lane_id: 'l1' });
      assert(before.refusal && before.refusal.code === 'tier_needs_phrase' && core.launches.length === 0, 'the real core refuses the Tier 3 start before the phrase');
      r.t += 15 * 60 * 1000; // the three wrong tries above locked it; the lock has ended
      answers.push(await s.approve(START(planId, 'l1'), OTHER));
      const started = await core.core.handle('c1', 'start_pane', { plan_id: planId, lane_id: 'l1' });
      assert(started.ok && core.launches.length === 1 && s.gate(START(planId, 'l1')) === false, 'and starts it after the phrase, using the approval up');
      answers.push(before, started);
      const eventFiles = fs.readdirSync(path.join(dir, 'events'));
      assert(eventFiles.length > 0 && eventFiles.some((f) => /tier_needs_phrase|"tier":3/.test(fs.readFileSync(path.join(dir, 'events', f), 'utf8'))), 'the core wrote its refusal and its Tier 3 start to its event log (what the grep below reads)');
      const texts = [
        ...r.logs, ...r.warns, ...r.encrypted, JSON.stringify(coreEvents), JSON.stringify(core.launches),
        fs.readFileSync(hashFile, 'utf8'), fs.readFileSync(settingsFile, 'utf8'), fs.readFileSync(appSettings, 'utf8'),
        ...fs.readdirSync(path.join(dir, 'events')).map((f) => fs.readFileSync(path.join(dir, 'events', f), 'utf8')),
        JSON.stringify(answers),
      ];
      const lower = texts.join('\n').toLowerCase();
      for (const secret of [PHRASE, OTHER]) {
        const words = secret.split(' ').slice(2); // the fixture's own words ("fixture only" is shared)
        assert(!lower.includes(secret.toLowerCase()) && words.every((w) => !lower.includes(w)), `no log, warning, stored file, secure.json, settings.json, event log or answer holds the phrase or any of its words ("${secret.split(' ')[0]} ...")`);
      }
      assert(r.logs.length >= 5, 'the grep covered the lines the module logged');
      const enc = fs.readFileSync(hashFile, 'utf8');
      assert(!enc.includes(Buffer.from(PHRASE).toString('base64')) && !enc.includes(Buffer.from(OTHER).toString('base64')), 'the stored file doesn\'t hold the phrase in base64 either');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // The module's own source: no line logs or returns a typed value.
    const src = fs.readFileSync(path.join(__dirname, 'safe-phrase.js'), 'utf8');
    assert(!/d\.log\([^)]*\b(typed|confirm|n)\b[^)]*\)/.test(src) && !/warn\([^)]*\b(typed|confirm)\b/.test(src), 'no log or warning line in safe-phrase.js takes the typed phrase');
  }

  process.stdout.write('\nthe deny-list entry\n');
  {
    assert(sp.PHRASE_FILE_NAME === 'mako-safe-phrase.json', 'the hash file has its own distinct name');
    assert(sp.PHRASE_DENY_RULES.includes('Read(//**/mako-safe-phrase.json)') && sp.PHRASE_DENY_RULES.includes('Edit(//**/mako-safe-phrase.json)'),
      '[T14] the deny rules cover reading and editing the hash file anywhere on the disk');
    assert(sp.PHRASE_DENY_RULES.every((r) => /^[A-Za-z]+\(\/\/\*\*\/[a-z.-]+\)$/.test(r)), 'the rules are constants with no quote, comma, space or path spliced in');
    assert(Object.isFrozen(sp.PHRASE_DENY_RULES), 'and cannot be changed at run time');
    // main.js: every Claude pane gets them (the launch line itself is tested in fence-launch-flags.test.js).
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert(/path\.join\(app\.getPath\('userData'\), safePhraseMod\.PHRASE_FILE_NAME\)/.test(main), 'main.js stores the hash in the file the rules name');
  }

  process.stdout.write('\nWindows Hello (the verifier, with a fake spawn)\n');
  {
    const P = hello.parseHelloOutput;
    assert(P('result:Verified\r\n', 0).result === 'verified', 'exactly "result:Verified" passes');
    assert(P('result:Canceled', 0).result === 'canceled', 'Canceled is cancelled');
    for (const [out, code, label] of [
      ['result:Verified', 1, 'a non-zero exit'], ['result:Verified\nresult:Verified', 0, 'two lines'], ['Verified', 0, 'no prefix'],
      ['result:DeviceBusy', 0, 'another result'], ['', 0, 'no output'], ['result:Verified', null, 'no exit code'],
    ]) assert(P(out, code).result === 'failed', `${label} fails`);
    assert(P('unavailable:NotConfiguredForUser', 0).result === 'unavailable', 'not set up for the user: unavailable');
    const off = hello.createHelloVerifier({ platform: 'linux', spawn: () => { throw new Error('must not run'); } });
    assert((await off()).result === 'unavailable', 'off Windows: unavailable, nothing spawned');
    function fakeSpawn(behave) {
      const calls = [];
      const fn = (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        const { EventEmitter } = require('events');
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.kill = () => { child.killed = true; };
        setImmediate(() => behave(child));
        return child;
      };
      fn.calls = calls;
      return fn;
    }
    let spawn = fakeSpawn((c) => { c.stdout.emit('data', Buffer.from('result:Verified\r\n')); c.emit('close', 0); });
    let v = hello.createHelloVerifier({ platform: 'win32', spawn, env: { SystemRoot: 'D:\\Win' } });
    assert((await v()).result === 'verified', 'a verified prompt passes');
    const call = spawn.calls[0];
    assert(call.cmd === 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' && call.opts.shell === false, 'Windows PowerShell from SystemRoot, no shell');
    const enc = call.args[call.args.indexOf('-EncodedCommand') + 1];
    assert(Buffer.from(enc, 'base64').toString('utf16le') === hello.SCRIPT && call.args.includes('-NoProfile') && call.args.includes('-NonInteractive'), 'the fixed script, encoded, with no profile');
    assert(hello.SCRIPT.includes('UserConsentVerifier') && hello.SCRIPT.includes(hello.PROMPT_TEXT) && !/\$args|\$env:|Read-Host/.test(hello.SCRIPT), 'the script calls Windows\' consent API with a fixed message and reads no input');
    assert(hello.powershellPath({ SystemRoot: 'C:\\Windows"; calc' }) === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'an odd SystemRoot falls back to C:\\Windows');
    spawn = fakeSpawn((c) => { c.stdout.emit('data', 'result:Canceled\n'); c.emit('close', 0); });
    assert((await hello.createHelloVerifier({ platform: 'win32', spawn, env: {} })()).result === 'canceled', 'a cancelled prompt is cancelled');
    spawn = fakeSpawn((c) => { const e = new Error('x'); e.code = 'ENOENT'; c.emit('error', e); });
    v = await hello.createHelloVerifier({ platform: 'win32', spawn, env: {} })();
    assert(v.result === 'failed' && v.detail === 'ENOENT', 'PowerShell that won\'t start fails');
    spawn = fakeSpawn(() => {});
    let killed = null;
    const slow = (cmd, args, opts) => { const c = spawn(cmd, args, opts); const k = c.kill; c.kill = () => { killed = true; k(); }; return c; };
    v = await hello.createHelloVerifier({ platform: 'win32', spawn: slow, env: {}, timeoutMs: 20 })();
    assert(v.result === 'failed' && v.detail === 'timed out' && killed, 'a prompt nobody answers times out, fails, and the child is ended');
    spawn = fakeSpawn((c) => { c.stdout.emit('data', 'x'.repeat(5000)); c.emit('close', 0); });
    assert((await hello.createHelloVerifier({ platform: 'win32', spawn, env: {} })()).result === 'failed', 'too much output fails');
    spawn = () => { throw Object.assign(new Error('nope'), { code: 'EACCES' }); };
    assert((await hello.createHelloVerifier({ platform: 'win32', spawn, env: {} })()).result === 'failed', 'a spawn that throws fails');
  }

  process.stdout.write('\nreview run 1 fixes (#512)\n');
  {
    // Mako's own save fails part-way: the old digest is put back, nothing is blamed on an outside program.
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    const goodMarker = r.marker;
    r.writeThrows = true;
    const w = await s.resetWithHello(OTHER, OTHER);
    r.writeThrows = false;
    assert(w.code === 'write_failed' && /EACCES/.test(w.reason), 'a reset whose file write fails is refused by name');
    assert(r.marker === goodMarker && s.status().state === 'ok' && r.warns.length === 0, 'the old digest is put back: no "changed outside Mako" warning');
    assert((await s.approve(START('p', 'l'), PHRASE)).ok, 'and the old phrase still works');
  }
  {
    // ... and when the old digest can't be put back either, the state names Mako's own save.
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    r.writeThrows = true;
    const set = r.deps.marker.set;
    let calls = 0;
    r.deps.marker.set = (v) => { calls++; if (calls === 2) { const e = new Error('x'); e.code = 'EBUSY'; throw e; } set(v); };
    await s.resetWithHello(OTHER, OTHER);
    r.writeThrows = false;
    const st = s.status();
    assert(st.state === 'changed' && /Mako's own save of the safe phrase failed part-way \[EACCES\]/.test(st.reason), 'a digest that can\'t be put back: refused, naming Mako\'s own failed save');
    assert(r.warns.length === 1 && /own save/.test(r.warns[0]) && !/outside Mako/.test(r.warns[0]), 'and the warning says so, not "changed outside Mako"');
    assert(r.logs.some((l) => /could not put the previous digest back \[EBUSY\]/.test(l)), 'the failed put-back is logged with its code');
  }
  {
    // A first set whose file write fails leaves "not set", not "missing" (which would need Hello).
    const r = rig(); const s = r.make();
    r.writeThrows = true;
    await s.setPhrase(PHRASE, PHRASE);
    r.writeThrows = false;
    assert(s.status().state === 'not_set' && (await s.setPhrase(PHRASE, PHRASE)).ok, 'a failed first set can simply be tried again');
  }
  {
    // The digest covers the lock: a lock rewritten outside Mako is a change.
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    for (let i = 0; i < 3; i++) await s.approve(START('p', 'l'), OTHER);
    const f = JSON.parse(r.file);
    assert(f.lock.failures === 3 && r.marker === digest(f.enc, f.lock), 'a lock Mako writes goes on record with its digest');
    r.file = JSON.stringify({ ...f, lock: { failures: 0, until: 0 } });
    const s2 = r.make();
    assert(s2.status().state === 'changed' && r.warns.length === 1, 'a lockout cleared outside Mako is a change: refused, and Blue is warned');
  }
  for (const [label, lock] of [['a count given as text', { failures: '3', until: 0 }], ['a time that isn\'t a number', { failures: 0, until: 'x' }], ['no lock', null], ['a count past 3', { failures: 9, until: 0 }]]) {
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    const f = JSON.parse(r.file);
    r.file = JSON.stringify({ ...f, lock });
    r.marker = digest(f.enc, { failures: 0, until: 0 });
    const s2 = r.make();
    assert(s2.status().state === 'unreadable' && r.logs.some((l) => /lock record unreadable/.test(l)), `a malformed lock (${label}) is unreadable and logged, never read as "no lock"`);
  }
  {
    // A lock that can't be saved still holds for this run, and the log names the error, not the phrase.
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    r.writeThrows = true;
    for (let i = 0; i < 3; i++) await s.approve(START('p', 'l'), OTHER);
    assert((await s.approve(START('p', 'l'), PHRASE)).code === 'locked', 'a lock whose write fails still holds in this run');
    const line = r.logs.find((l) => /could not save the lock/.test(l));
    assert(line && /EACCES/.test(line) && !line.toLowerCase().includes('granite') && !line.toLowerCase().includes('lantern'), 'and the log line names the error code, without the phrase');
  }
  for (const [label, ans, want] of [
    ['NotConfiguredForUser', { result: 'failed', detail: 'NotConfiguredForUser' }, /\(failed: NotConfiguredForUser\)/],
    ['a timeout', { result: 'failed', detail: 'timed out' }, /\(failed: timed out\)/],
    ['a script error', { result: 'failed', detail: 'script error RuntimeException' }, /\(failed: script error RuntimeException\)/],
    ['DisabledByPolicy', { result: 'unavailable', detail: 'DisabledByPolicy' }, /\(Windows Hello is not available: DisabledByPolicy\)/],
    ['a detail that isn\'t a plain word', { result: 'failed', detail: 'C:\\Users\\x <script>' }, /\(failed\)$/],
  ]) {
    const r = rig({ hello: async () => ans }); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    const res = await s.resetWithHello(OTHER, OTHER);
    const line = r.logs.find((l) => /reset refused: Windows Hello/.test(l)) || '';
    const plain = typeof ans.detail === 'string' && /^[A-Za-z ]+$/.test(ans.detail);
    assert(want.test(res.reason) && (plain ? line.includes(ans.detail) : !/Users|script>/.test(line)), `a Hello refusal names its detail in the reason and the log (${label})`);
  }
  assert(hello.parseHelloOutput('error:MethodInvocationException\r\n', 3).detail === 'script error MethodInvocationException', 'a script error is named by its exception type');
  assert(hello.parseHelloOutput('error:has spaces in it\n', 3).detail === 'exit 3' && hello.parseHelloOutput('', 3).detail === 'exit 3', 'anything else on exit 3 is only the exit code');
  assert(hello.SCRIPT.includes("trap { [Console]::Out.WriteLine('error:' + $_.Exception.GetType().Name); exit 3 }") && hello.AVAILABILITY_SCRIPT.startsWith(hello.SCRIPT.split('\n')[0]) && !hello.AVAILABILITY_SCRIPT.includes('RequestVerificationAsync'), 'the script names its own errors; the availability script is the same without the prompt');
  {
    const r = rig(); const s = r.make();
    await s.setPhrase(PHRASE, PHRASE);
    const filler = Array.from({ length: 21 }, (_, i) => `line ${i} has five words`).join('\n');
    const c = await s.checkOutgoingText(`${filler}\n${PHRASE}`);
    assert(c.ok === true && c.checked === false && c.capped === true && /first 20 lines/.test(c.reason), 'past 20 candidate lines, the talk-box check says it didn\'t check everything, marked capped');
    // #512 (Codex review): a message past the 64 KiB cap is checked only up to it, so it is marked capped, not checked.
    const long = 'x'.repeat(64 * 1024 + 10);
    const past = await s.checkOutgoingText(`${long}\n${PHRASE}`);
    assert(past.ok === true && past.checked === false && past.capped === true && /first 64 KiB/.test(past.reason), 'a message longer than 64 KiB is marked capped with the reason, not checked');
    const atCap = await s.checkOutgoingText('y'.repeat(64 * 1024));
    assert(atCap.ok === true && atCap.checked === true && atCap.capped === undefined, 'a message of exactly 64 KiB is checked whole');
    const early = await s.checkOutgoingText(`${PHRASE}\n${long}`);
    assert(early.ok === false && early.code === 'phrase_in_talk_box', 'the phrase inside the checked part of a long message is still refused');
    assert(s.gate({ kind: 'start', plan_id: ['p'], lane_id: 'l' }) === false && (await s.approve({ kind: 'start', plan_id: ['p'], lane_id: 'l' }, PHRASE)).code === 'invalid_scope', 'a scope whose ids aren\'t text is refused');
  }
  if (process.platform === 'win32') {
    // The real script on Windows, without the prompt: it must load the Windows Runtime types and
    // answer "available" or "unavailable:<reason>", never a script error.
    const { spawnSync } = require('child_process');
    const exe = hello.powershellPath(process.env);
    const res = spawnSync(exe, hello.helloArgs(hello.AVAILABILITY_SCRIPT), { encoding: 'utf8', timeout: 60000, windowsHide: true });
    const out = String(res.stdout || '').trim();
    assert(res.status === 0 && /^(available|unavailable:[A-Za-z]{1,40})$/.test(out), `the Windows Hello script runs on Windows (exit ${res.status}, "${out.slice(0, 80)}")`);
  } else {
    process.stdout.write('  - skipped off Windows: the real Windows Hello script run\n');
  }
}

main().then(() => {
  process.stdout.write(`\ncomposer-safe-phrase: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => {
  process.stderr.write(`composer-safe-phrase: crashed: ${e && e.stack ? e.stack : e}\n`);
  process.exitCode = 1;
});
