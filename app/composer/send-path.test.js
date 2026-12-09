'use strict';
// Run: node app/composer/send-path.test.js
//
// S77: the checked send path (send-path.js), with a fake clock and a fake pane. Never pastes into a
// pane waiting on Blue (it queues and delivers once the turn ends); submit confirmation with at most
// 2 retries that press Enter, never re-paste; a brief still unconfirmed after the retry cap is "not
// delivered" with submit_not_confirmed, recorded in the event log, drawn as a red node, and its
// unsent paste flagged.

const { createSendPath, SendError, MAX_RETRIES } = require('./send-path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
async function refuses(promise, code, label) {
  try { await promise; assert(false, `${label} (no refusal)`); }
  catch (e) { assert(e instanceof SendError && e.code === code, `${label} [${e && e.code}]`); }
}

// A fake pane: `script` gives its state after each send or Enter (a list consumed in order).
function rig(opts) {
  const o = opts || {};
  const state = { value: o.state || 'turn_ended' };
  const writes = [];
  const records = [];
  const red = [];
  let reactions = (o.reactions || []).slice(); // the state the pane goes to after each paste or Enter
  const react = () => { if (reactions.length) state.value = reactions.shift(); };
  // statusSeq: states the next status reads return, in order, before falling back to state.value
  // (a pane that changes between send()'s check and the read just before the paste).
  const statusSeq = (o.statusSeq || []).slice();
  const adapter = {
    async status() { return { state: statusSeq.length ? statusSeq.shift() : state.value }; },
    async send(id, text) { writes.push(['paste', id, text]); react(); return { pane_id: id, delivery: 'delivered' }; },
  };
  const sp = createSendPath({
    write: (id, data) => { writes.push(['key', id, data]); react(); return o.writeFails ? { ok: false, reason: 'pty-gone' } : { ok: true }; },
    sleep: async () => {},
    log: { append: (e) => { records.push(e); return o.logFails ? { ok: false, reason: 'disk full' } : { ok: true }; } },
    onNotDelivered: (i) => red.push(i),
    isPaused: () => (o.paused ? o.paused() : false),
    confirmMs: 1000,
    pollMs: 250,
  });
  return { sp, adapter, state, writes, records, red, setReactions: (r) => { reactions = r.slice(); } };
}

async function main() {
  process.stdout.write('Delivered\n');
  {
    const r = rig({ reactions: ['working'] });
    const out = await r.sp.send(r.adapter, 'pane-1', 'the brief');
    assert(out.delivery === 'delivered', 'a pane whose turn ended takes the brief and the submit is confirmed');
    assert(r.writes.length === 1 && r.writes[0][0] === 'paste', 'one paste, no extra Enter');
    assert(r.records.length === 0 && r.red.length === 0, 'nothing is refused or drawn red');
  }
  {
    const r = rig({ state: 'starting', reactions: ['needs_you'] });
    assert((await r.sp.send(r.adapter, 'pane-1', 'b')).delivery === 'delivered', 'a prompt that leads straight to a permission prompt counts as taken');
  }

  process.stdout.write('Never typed into a pane waiting on Blue\n');
  {
    const r = rig({ state: 'needs_you', reactions: ['working'] });
    const out = await r.sp.send(r.adapter, 'pane-1', 'queued brief');
    assert(out.delivery === 'queued_waiting_on_you', 'a pane waiting on Blue gets "queued: waiting on you"');
    assert(r.writes.length === 0, 'nothing is typed into it');
    assert(r.sp.isQueued('pane-1'), 'the brief is held');
    await refuses(r.sp.send(r.adapter, 'pane-1', 'second'), 'thread_not_sendable', 'a second brief while one is queued is refused');
    assert((await r.sp.deliverQueued('pane-1', 'needs_you')) === null && r.writes.length === 0, 'still waiting on Blue: still not typed');
    assert((await r.sp.deliverQueued('pane-1', 'working')) === null && r.writes.length === 0, 'working: not typed either');
    r.state.value = 'turn_ended';
    const d = await r.sp.deliverQueued('pane-1', 'turn_ended');
    assert(d && d.delivery === 'delivered' && r.writes.length === 1 && r.writes[0][2] === 'queued brief', 'once the turn has ended, the queued brief is delivered');
    assert(!r.sp.isQueued('pane-1'), 'and is no longer queued');
  }
  {
    const r = rig({ state: 'working' });
    assert((await r.sp.send(r.adapter, 'pane-1', 'b')).delivery === 'queued_waiting_on_you', 'a working pane queues the brief too');
    const d = await r.sp.deliverQueued('pane-1', 'gone');
    assert(d && d.delivery === 'dropped' && r.records[0].code === 'thread_not_sendable' && r.red.length === 1, 'a queued brief whose pane ends is dropped visibly, logged and drawn red');
  }
  for (const s of ['gone', 'paused', 'stalled', 'waiting_for_reset']) {
    const r = rig({ state: s });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'thread_not_sendable', `a pane that is ${s} is refused`);
    assert(r.writes.length === 0, `nothing is typed into a ${s} pane`);
  }

  process.stdout.write('Submit confirmation and retry cap\n');
  {
    const r = rig({ reactions: ['turn_ended', 'working'] }); // the paste does nothing; the first Enter takes it
    const out = await r.sp.send(r.adapter, 'pane-1', 'b');
    assert(out.delivery === 'delivered', 'an unconfirmed submit is retried and then confirmed');
    assert(r.writes.length === 2 && r.writes[1][0] === 'key' && r.writes[1][2] === '\r', 'the retry presses Enter; it never pastes again');
  }
  {
    const r = rig({ reactions: [] }); // the pane never reports working
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'submit_not_confirmed', 'still unconfirmed after the retries: refused submit_not_confirmed');
    const enters = r.writes.filter((w) => w[0] === 'key');
    assert(enters.length === MAX_RETRIES && MAX_RETRIES === 2, 'at most 2 retries (2 extra Enters)');
    assert(r.writes.filter((w) => w[0] === 'paste').length === 1, 'the brief was pasted exactly once');
    assert(r.records.length === 1 && r.records[0].kind === 'refusal' && r.records[0].code === 'submit_not_confirmed' && r.records[0].tool === 'send_brief', 'the event log records it');
    assert(r.red.length === 1 && r.red[0].code === 'submit_not_confirmed' && r.red[0].unsent_paste === 'flagged' && /Open the pane/.test(r.red[0].message), 'the node turns red "brief not delivered" with its code, Open pane and the unsent paste flagged');
  }
  {
    const r = rig({ reactions: ['turn_ended', 'needs_you'] });
    // after the first wait the pane is waiting on Blue: no Enter may be pressed into it
    r.setReactions(['turn_ended']);
    r.adapter.status = (() => { let n = 0; return async () => ({ state: ++n > 4 ? 'needs_you' : 'turn_ended' }); })();
    const out = await r.sp.send(r.adapter, 'pane-1', 'b');
    assert(out.delivery === 'delivered' && r.writes.filter((w) => w[0] === 'key').length === 0, 'a pane that turns to waiting on Blue before a retry gets no Enter');
  }
  {
    // Codex's P2 on 2777857: the pane takes the brief and ends its turn before the next poll, so
    // no poll sees 'working'; its turn_ended `since` is newer than the one read before the paste.
    const r = rig({});
    let since = '2026-12-08T08:00:00.000Z';
    r.adapter.status = async () => ({ state: 'turn_ended', since });
    const send = r.adapter.send;
    r.adapter.send = async (id, text) => { const out = await send(id, text); since = '2026-12-08T08:00:05.000Z'; return out; };
    const out = await r.sp.send(r.adapter, 'pane-1', 'b');
    assert(out.delivery === 'delivered', 'a turn that starts and ends between two polls still confirms the submit');
    assert(r.writes.filter((w) => w[0] === 'key').length === 0 && r.records.length === 0 && r.red.length === 0, 'no extra Enter, nothing refused or drawn red');
  }
  {
    // the same turn_ended (its `since` unchanged) is not a confirmation: Enter is pressed again
    const r = rig({});
    r.adapter.status = async () => ({ state: 'turn_ended', since: '2026-12-08T08:00:00.000Z' });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'submit_not_confirmed', 'a turn_ended whose since did not move is not read as delivered');
    assert(r.writes.filter((w) => w[0] === 'key').length === MAX_RETRIES, 'the retries press Enter as before');
  }
  {
    // a newer since on the re-check before a retry also counts: no Enter goes into the idle pane
    const r = rig({});
    let n = 0;
    r.adapter.status = async () => ({ state: 'turn_ended', since: ++n > 6 ? '2026-12-08T08:00:09.000Z' : '2026-12-08T08:00:00.000Z' });
    const out = await r.sp.send(r.adapter, 'pane-1', 'b');
    assert(out.delivery === 'delivered' && r.writes.filter((w) => w[0] === 'key').length === 0, 'a turn found ended on the re-check before a retry is delivered with no Enter');
  }
  {
    const r = rig({ reactions: [], logFails: true });
    try { await r.sp.send(r.adapter, 'pane-1', 'b'); assert(false, 'refused'); } catch (e) {
      assert(e.code === 'submit_not_confirmed' && /refusal not recorded: disk full/.test(e.message), 'a refusal the log could not record says so in the refusal');
    }
  }
  {
    const r = rig({ reactions: [], writeFails: true });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'submit_not_confirmed', 'an Enter that cannot be written ends the retries with submit_not_confirmed');
    assert(r.writes.filter((w) => w[0] === 'key').length === 1, 'no further Enter after a failed write');
  }

  process.stdout.write('Review run 1 fixes\n');
  {
    // two sends to one pane at once: one paste, the other refused
    const r = rig({ reactions: ['working'] });
    const [x, y] = await Promise.allSettled([r.sp.send(r.adapter, 'pane-1', 'a'), r.sp.send(r.adapter, 'pane-1', 'b')]);
    assert(r.writes.filter((w) => w[0] === 'paste').length === 1, 'two sends at once paste exactly one brief');
    assert([x, y].filter((z) => z.status === 'rejected' && z.reason.code === 'thread_not_sendable').length === 1, 'the other is refused thread_not_sendable');
  }
  {
    let paused = false;
    const r = rig({ state: 'working', paused: () => paused, reactions: ['working'] });
    await r.sp.send(r.adapter, 'pane-1', 'held');
    paused = true;
    r.state.value = 'turn_ended';
    assert((await r.sp.deliverQueued('pane-1', 'turn_ended')) === null && r.writes.length === 0, 'a queued brief is not typed while Pause all is on');
    paused = false;
    assert((await r.sp.deliverQueued('pane-1', 'turn_ended')).delivery === 'delivered', 'after Resume all it goes in at the next state change');
  }
  {
    let paused = false;
    const r = rig({ reactions: [] });
    r.adapter.send = async (id, text) => { r.writes.push(['paste', id, text]); paused = true; return {}; };
    const rr = rig({ paused: () => paused });
    void rr;
    const sp = createSendPath({ write: (id, d) => { r.writes.push(['key', id, d]); return { ok: true }; }, sleep: async () => {}, log: { append: (e) => { r.records.push(e); return { ok: true }; } },
      onNotDelivered: (i) => r.red.push(i), isPaused: () => paused, confirmMs: 500, pollMs: 250 });
    await refuses(sp.send(r.adapter, 'pane-1', 'b'), 'submit_not_confirmed', 'Pause all coming on before the submit is confirmed ends the retries');
    assert(r.writes.filter((w) => w[0] === 'key').length === 0 && /Pause all/.test(r.red[0].message), 'no Enter is pressed after the pause, and the reason says so');
  }
  {
    const r = rig({ paused: () => true });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'paused', 'nothing is pasted while Pause all is on');
    const r2 = rig({});
    const sp = createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log: { append: () => ({ ok: true }) }, onNotDelivered: () => {} });
    await refuses(sp.send(r2.adapter, 'pane-1', 'b'), 'paused', 'a send path with no pause check counts as paused (fail closed)');
    let threw = null;
    try { createSendPath({ write: () => ({}), sleep: async () => {}, log: { append: () => ({}) } }); } catch (e) { threw = e; }
    assert(threw && /onNotDelivered/.test(threw.message), 'a send path with no way to show "not delivered" fails at creation');
  }
  {
    const r = rig({ reactions: ['stalled'] });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'submit_not_confirmed', 'a pane that stalls after the paste gets no Enter');
    assert(r.writes.filter((w) => w[0] === 'key').length === 0 && /became stalled/.test(r.red[0].message), 'the reason names the state');
  }
  {
    const r = rig({ reactions: [] });
    r.adapter.status = async () => { throw new Error('malformed status'); };
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'thread_not_sendable', 'a pane whose status can\'t be read is never typed into');
    assert(r.writes.length === 0, 'nothing was typed');
  }
  {
    const r = rig({ reactions: [], writeFails: true });
    try { await r.sp.send(r.adapter, 'pane-1', 'b'); } catch (e) { assert(/pty-gone/.test(e.message), 'a failed Enter names the write\'s own reason'); }
  }
  {
    const r = rig({ state: 'working', logFails: true });
    await r.sp.send(r.adapter, 'pane-1', 'b');
    const d = await r.sp.deliverQueued('pane-1', 'gone');
    assert(d.delivery === 'dropped' && /refusal not recorded: disk full/.test(r.red[0].message), 'a dropped queued brief that the log could not record says so');
    const r2 = rig({ state: 'working' });
    await r2.sp.send(r2.adapter, 'pane-1', 'b');
    r2.adapter.send = async () => { throw Object.assign(new Error('pty write failed'), { code: 'unknown_pane' }); };
    r2.state.value = 'turn_ended'; // the pane really ended its turn, so the read before the paste agrees
    const d2 = await r2.sp.deliverQueued('pane-1', 'turn_ended');
    assert(d2.delivery === 'not_delivered' && r2.records[0].code === 'thread_not_sendable' && r2.red[0].unsent_paste === 'unknown', 'an adapter failure during delivery is recorded by name, not as an unconfirmed submit');
    const r3 = rig({ state: 'working' });
    await r3.sp.send(r3.adapter, 'pane-1', 'b');
    assert(r3.sp.dropQueued('pane-1', 'the lane was stopped').delivery === 'dropped' && r3.red.length === 1 && !r3.sp.isQueued('pane-1'), 'dropQueued drops a queued brief visibly');
  }

  // Codex's P2 on 6423b8e: the read just before the paste is checked again, not only send()'s first
  // read or the state change deliverQueued() was told about.
  process.stdout.write('Checked again just before the paste\n');
  {
    // Codex's example: turn_ended at send()'s check, then working, then working.
    const r = rig({ statusSeq: ['turn_ended', 'working'], state: 'working', reactions: ['working'] });
    const out = await r.sp.send(r.adapter, 'pane-1', 'the brief');
    assert(out.delivery === 'queued_waiting_on_you', 'a pane that became busy before the paste gets "queued: waiting on you", not "delivered"');
    assert(r.writes.length === 0, 'nothing is pasted into the busy pane');
    assert(r.sp.isQueued('pane-1') && r.records.length === 0 && r.red.length === 0, 'the brief is held, with no refusal');
    r.state.value = 'turn_ended';
    const d = await r.sp.deliverQueued('pane-1', 'turn_ended');
    assert(d && d.delivery === 'delivered' && r.writes.length === 1 && r.writes[0][2] === 'the brief', 'it is delivered once that turn ends');
  }
  {
    const r = rig({ statusSeq: ['turn_ended', 'needs_you'], state: 'needs_you' });
    assert((await r.sp.send(r.adapter, 'pane-1', 'b')).delivery === 'queued_waiting_on_you' && r.writes.length === 0, 'a pane that started waiting on Blue before the paste is not typed into either');
  }
  {
    // Pause all comes on during the second status read (the one just before the paste); send()'s own
    // check, after the first read, still sees it off.
    let reads = 0;
    const r = rig({ paused: () => reads > 1 });
    const status = r.adapter.status;
    r.adapter.status = async (id) => { const st = await status(id); reads += 1; return st; };
    let err = null;
    try { await r.sp.send(r.adapter, 'pane-1', 'b'); } catch (e) { err = e; }
    assert(err instanceof SendError && err.code === 'paused' && /came on before the paste/.test(err.message) && reads === 2,
      'Pause all coming on during the read before the paste refuses the send, from the new check');
    assert(r.writes.length === 0 && !r.sp.isQueued('pane-1'), 'nothing is pasted and nothing is left queued');
  }
  {
    const r = rig({ statusSeq: ['turn_ended', 'stalled'] });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'thread_not_sendable', 'a pane that stalled before the paste is refused');
    assert(r.writes.length === 0, 'and not typed into');
  }
  {
    const r = rig({ statusSeq: ['turn_ended', 'unknown'] });
    await refuses(r.sp.send(r.adapter, 'pane-1', 'b'), 'thread_not_sendable', 'a status that can\'t be read just before the paste is refused, never typed into');
    assert(r.writes.length === 0, 'nothing is typed');
  }
  {
    // A queued brief: told turn_ended, but the pane is working again by the read before the paste.
    const r = rig({ state: 'working' });
    await r.sp.send(r.adapter, 'pane-1', 'held');
    const d = await r.sp.deliverQueued('pane-1', 'turn_ended');
    assert(d === null && r.writes.length === 0 && r.sp.isQueued('pane-1'), 'a queued brief stays queued when the pane is busy again before the paste');
    assert(r.records.length === 0 && r.red.length === 0, 'with no refusal');
    let paused = true;
    const r2 = rig({ state: 'working', paused: () => paused });
    paused = false;
    await r2.sp.send(r2.adapter, 'pane-1', 'held');
    r2.state.value = 'turn_ended';
    let checks = 0;
    const status = r2.adapter.status;
    r2.adapter.status = async (id) => { const st = await status(id); paused = true; checks += 1; return st; };
    const d2 = await r2.sp.deliverQueued('pane-1', 'turn_ended');
    assert(checks === 1 && d2 === null && r2.writes.length === 0 && r2.sp.isQueued('pane-1'), 'Pause all coming on before the paste keeps the queued brief queued, untyped');
    const r3 = rig({ state: 'working' });
    await r3.sp.send(r3.adapter, 'pane-1', 'held');
    r3.state.value = 'gone';
    const d3 = await r3.sp.deliverQueued('pane-1', 'turn_ended');
    assert(d3 && d3.delivery === 'dropped' && r3.red.length === 1 && r3.records[0].code === 'thread_not_sendable' && !r3.sp.isQueued('pane-1') && r3.writes.length === 0,
      'a pane gone before the paste drops the queued brief visibly (recorded and drawn red)');
  }

  process.stdout.write(`\ncomposer-send-path: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
