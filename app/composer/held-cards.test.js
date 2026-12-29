'use strict';
// Run: node app/composer/held-cards.test.js
// S97: the list of held words Blue can open (references only), and its lines in main.js, preload.js.

const fs = require('fs');
const path = require('path');
const { createHeldCards, MAX_HELD } = require('./held-cards');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; } else { process.stderr.write(`  x FAIL: ${label}\n`); failed += 1; }
}
const id = (n) => `var_${n.toString(16).padStart(16, '0')}`;
const ev = (n, over) => ({ type: 'held_words', caller_id: 'pty1', pane_id: 'pty2', plan_id: 'plan-1', lane_id: 'lane-1', variable_id: id(n), source: 'receipt', ...over });
const now = () => new Date('2026-12-28T15:00:00Z');

{
  const c = createHeldCards({ now });
  assert(c.note(ev(1, { content: 'PLANTED' })) === true && c.note(ev(2)) === true, 'each held_words event is listed');
  const r = c.read();
  assert(r.ok && r.dropped === 0 && r.held.map((e) => e.variable_id).join() === `${id(2)},${id(1)}`, 'newest first');
  assert(Object.keys(r.held[1]).sort().join() === 'at,caller_id,lane_id,pane_id,source,variable_id' && !JSON.stringify(r).includes('PLANTED'), 'an entry is a lane and a reference: nothing else of the event is kept');
  assert(c.note(ev(1)) === false && c.read().held.length === 2, 'the same reference is listed once');
  assert(c.note(ev(1, { caller_id: 'pty9' })) === true, 'another Composer pane\'s reference is its own entry');
  r.held[0].lane_id = 'changed';
  assert(c.read().held.every((e) => e.lane_id === 'lane-1'), 'what a reader changes doesn\'t change the list');
  assert(c.note({ type: 'approved' }) === false && c.note(null) === false, 'other events are left alone');
}
{
  // The event read_note sends (#1098, dispatch-server.js): a path, and no pane or lane.
  const c = createHeldCards({ now });
  const e = { type: 'held_words', caller_id: 'c1', variable_id: id(7), source: 'vault_note', note: 'Mako/Topics.md' };
  assert(c.note(e) === true, 'a held vault note is listed without a lane');
  assert(JSON.stringify(c.read().held) === JSON.stringify([{ caller_id: 'c1', variable_id: id(7), note: 'Mako/Topics.md', source: 'vault_note', at: '2026-12-28T15:00:00.000Z' }]), 'its entry names the note\'s path');
}
for (const [over, what] of [[{ variable_id: 'var_XYZ' }, 'a bad reference'], [{ caller_id: 'PTY 1' }, 'a bad Composer pane'], [{ lane_id: undefined }, 'no lane'],
  [{ source: 'vault_note' }, 'a vault note with no path'], [{ source: 'vault_note', note: '../private.md' }, 'a vault note outside the vault'], [{ source: 'vault_note', note: 'Mako/run.js' }, 'a path that is no note'], [{ source: 'toString' }, 'an unknown source']]) {
  const c = createHeldCards({ now });
  let threw = false;
  try { c.note(ev(1, over)); } catch { threw = true; }
  assert(threw && c.read().held.length === 0, `${what} throws (main names it in Logs), never a silent gap`);
}
{
  const c = createHeldCards({ now });
  for (let i = 0; i < MAX_HELD + 3; i += 1) c.note(ev(i));
  const r = c.read();
  assert(r.held.length === MAX_HELD && r.dropped === 3 && r.held[MAX_HELD - 1].variable_id === id(3), 'past the cap the oldest go and are counted');
}
{
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(/onEvent: \(event\) => \{\n\s+tlog\([^\n]+\);\n\s+try \{ composerHeldCards\.note\(event\); \} catch \(e\) \{ tlog\(/.test(main), 'main.js: the core\'s events feed the list, and a failure is logged');
  assert(/\nhandleTrustedIpc\('composer-held-read', \(\) => composerHeldCards\.read\(\)\);\n/.test(main), 'main.js: the list is its own sender-checked IPC call, with no argument');
  assert(/composerHeldRead: \(\) => ipcRenderer\.invoke\('composer-held-read'\),/.test(preload), 'preload.js sends no argument');
}

process.stdout.write(`\nheld-cards: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
