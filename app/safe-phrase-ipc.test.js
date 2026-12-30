'use strict';
// Run: node app/safe-phrase-ipc.test.js
//
// S79: the safe phrase's IPC channels (safe-phrase-ipc.js) with the real core (composer/safe-phrase.js)
// on fakes. The sender gate runs first on every channel; nothing typed reaches a log or an answer;
// the main.js wiring names the four channels and preload exposes them. Fixture phrases only.

const fs = require('fs');
const path = require('path');
const { createSafePhraseIpc, MAX_INPUT_CHARS } = require('./safe-phrase-ipc');
const sp = require('./composer/safe-phrase');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const PHRASE = 'fixture only harbour pebble ninety';
const OTHER = 'fixture only meadow anvil thirteen';

function rig(o = {}) {
  const r = { file: null, marker: null, logs: [], refusals: [], hello: o.hello || (async () => ({ result: 'verified' })) };
  const core = sp.createSafePhrase({
    store: { read: () => r.file, write: (t) => { r.file = t; } },
    marker: { get: () => r.marker, set: (v) => { r.marker = v; } },
    encryption: { isAvailable: () => true, encrypt: (s) => Buffer.from('E' + s), decrypt: (b) => Buffer.from(b).toString().slice(1) },
    verifyHello: (...a) => r.hello(...a),
    now: () => 5_000_000,
    log: (l) => r.logs.push(l),
    scryptParams: { N: 1024, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 },
  });
  r.ipc = createSafePhraseIpc({
    assessSender: (e) => (e && e.trusted ? { ok: true } : { ok: false, reason: 'untrusted IPC sender' }),
    getSafePhrase: o.getSafePhrase || (() => core),
    logRefusal: (l) => r.refusals.push(l),
    laneEdits: o.laneEdits || (() => 0),
  });
  return r;
}
const OK = { trusted: true };
const BAD = { trusted: false };

async function main() {
  process.stdout.write('\nthe sender gate runs first on every channel\n');
  {
    const r = rig();
    const answers = [
      r.ipc.handleStatus(BAD),
      await r.ipc.handleSet(BAD, PHRASE, PHRASE),
      await r.ipc.handleReset(BAD, PHRASE, PHRASE),
      await r.ipc.handleApprove(BAD, { kind: 'start', plan_id: 'p', lane_id: 'l' }, PHRASE),
    ];
    assert(answers.every((a) => a.ok === false && /untrusted/.test(a.reason)), 'an untrusted sender is refused on all four channels');
    assert(r.file === null && r.marker === null, 'and nothing was stored');
    assert(r.refusals.length === 4 && r.refusals.every((l) => !l.includes('harbour')), 'each refusal is logged, without the phrase');
  }

  process.stdout.write('\nset, approve, reset through IPC\n');
  {
    const r = rig();
    let s = r.ipc.handleStatus(OK);
    assert(s.ok && s.state === 'not_set' && s.set === false, 'status: not set');
    assert((await r.ipc.handleSet(OK, PHRASE, PHRASE)).ok === true, 'the first phrase is set');
    s = r.ipc.handleStatus(OK);
    assert(s.ok && s.usable === true && s.triesLeft === 3 && !JSON.stringify(s).includes('hash'), 'status: usable, with no hash in it');
    assert((await r.ipc.handleSet(OK, OTHER, OTHER)).code === 'needs_hello', 'a second set needs Windows Hello');
    assert((await r.ipc.handleApprove(OK, { kind: 'start', plan_id: 'p', lane_id: 'l' }, OTHER)).code === 'wrong_phrase', 'a wrong phrase is refused');
    assert((await r.ipc.handleApprove(OK, { kind: 'start', plan_id: 'p', lane_id: 'l', extra: 'x' }, PHRASE)).ok === true, 'the right one approves the lane');
    assert((await r.ipc.handleApprove(OK, null, PHRASE)).ok === false, 'an approval with no lane is refused');
    assert((await r.ipc.handleApprove(OK, ['start'], PHRASE)).ok === false, 'an array is not a scope');
    assert((await r.ipc.handleReset(OK, OTHER, OTHER)).ok === true, 'a reset after Windows Hello sets a new phrase');
    const r2 = rig({ hello: async () => ({ result: 'canceled' }) });
    await r2.ipc.handleSet(OK, PHRASE, PHRASE);
    assert((await r2.ipc.handleReset(OK, OTHER, OTHER)).code === 'hello_refused', 'a cancelled Hello refuses the reset through IPC');
  }

  process.stdout.write('\na window opened for an older version of the lane (issue #1288)\n');
  {
    let edits = 0; const asked = [];
    const r = rig({ laneEdits: (p, l) => { asked.push(`${p}/${l}`); return edits; } });
    await r.ipc.handleSet(OK, PHRASE, PHRASE);
    const ask = (more, phrase) => r.ipc.handleApprove(OK, { kind: 'start', plan_id: 'p', lane_id: 'l', ...more }, phrase || PHRASE);
    edits = 1;
    const old = await ask({ edits: 0 });
    assert(old.ok === false && old.code === 'lane_changed' && /look at the lane again/.test(old.reason) && asked[0] === 'p/l', 'the right phrase approves nothing once the lane was changed, and says why');
    assert((await ask({})).code === 'lane_changed' && (await ask({ edits: '1' })).code === 'lane_changed', 'no version, or a text for one, counts as another version');
    assert(!r.logs.some((l) => /approved/.test(l)) && r.refusals.some((l) => /lane was changed/.test(l)) && !r.refusals.join().includes('harbour'), 'nothing was approved; Logs name the refusal, never the phrase');
    await ask({ edits: 0 }, OTHER); await ask({ edits: 0 }, OTHER); await ask({ edits: 0 }, OTHER);
    assert(r.ipc.handleStatus(OK).triesLeft === 3, 'a phrase typed for the old version is no wrong try');
    assert((await ask({ edits: 1 })).ok === true, 'a window opened for the new version approves');
    assert((await r.ipc.handleApprove(OK, { kind: 'restart', task_id: 't', lane_id: 'l' }, PHRASE)).ok === true, 'a restart has no version');
    const broken = rig({ laneEdits: () => { throw new Error('boom'); } });
    await broken.ipc.handleSet(OK, PHRASE, PHRASE);
    assert((await broken.ipc.handleApprove(OK, { kind: 'start', plan_id: 'p', lane_id: 'l' }, PHRASE)).ok === false, 'a version that can\'t be read approves nothing');
  }

  process.stdout.write('\nbad input and a broken core are refused, never echoed\n');
  {
    const r = rig();
    assert((await r.ipc.handleSet(OK, 42, 42)).ok === false, 'a non-text phrase is refused');
    assert((await r.ipc.handleSet(OK, 'x'.repeat(MAX_INPUT_CHARS + 1), 'x')).ok === false, 'an over-long one is refused before the core');
    const notReady = rig({ getSafePhrase: () => null });
    assert(/not ready/.test(notReady.ipc.handleStatus(OK).reason), 'before start-up finishes, the channels say "not ready"');
    const throwing = { status: () => { throw new Error(PHRASE); }, setPhrase: async () => { throw new Error(PHRASE); }, approve: async () => { throw new Error(PHRASE); }, resetWithHello: async () => { throw new Error(PHRASE); } };
    const b = rig({ getSafePhrase: () => throwing });
    const all = [b.ipc.handleStatus(OK), await b.ipc.handleSet(OK, PHRASE, PHRASE), await b.ipc.handleReset(OK, PHRASE, PHRASE), await b.ipc.handleApprove(OK, { kind: 'start', plan_id: 'p', lane_id: 'l' }, PHRASE)];
    assert(all.every((a) => a.ok === false), 'a core that throws is a refusal on every channel');
    assert(!JSON.stringify(all).includes('harbour') && !b.refusals.join('\n').includes('harbour'), 'and its error message (which could quote the phrase) reaches no answer and no log');
    const throwsGet = rig({ getSafePhrase: () => { throw new Error('boom'); } });
    assert(throwsGet.ipc.handleStatus(OK).ok === false, 'a safe phrase that can\'t be opened is a refusal');
    const notOpened = rig({ getSafePhrase: () => { throw Object.assign(new Error('x'), { code: 'SAFE_PHRASE_NOT_OPENED', reason: 'EACCES' }); } });
    const no = notOpened.ipc.handleStatus(OK);
    assert(no.ok === false && /could not be opened at start-up \(EACCES\)/.test(no.reason) && !/still starting/.test(no.reason), 'a safe phrase that failed to open at start-up says so, with its code, never "still starting"');
    const oddReason = rig({ getSafePhrase: () => { throw Object.assign(new Error('x'), { reason: 'D:\\odd\\place <b>' }); } });
    assert(!/odd|place|<b>/.test(oddReason.ipc.handleStatus(OK).reason), 'a reason that isn\'t a plain code is left out');
  }

  process.stdout.write('\nthe app wiring\n');
  {
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    for (const ch of ['safe-phrase-status', 'safe-phrase-set', 'safe-phrase-reset', 'safe-phrase-approve']) {
      assert(main.includes(`ipcMain.handle('${ch}', (e`) && main.includes(`safePhraseIpc.handle`), `main.js answers ${ch} through safe-phrase-ipc.js`);
    }
    assert(/assessSender: \(e\) => launcherGate\.assess\(e\),\s*getSafePhrase,/.test(main), 'with the shared trusted-sender gate');
    assert(/laneEdits: \(planId, laneId\) => composerApp\.laneEdits\(planId, laneId\),\s*\}\);/.test(main), 'and the Composer\'s own count of a lane\'s edits');
    assert(main.indexOf('safePhrase = createAppSafePhrase()') > main.indexOf('loadStoredCredentials(); // decrypt stored credentials before any PTY can launch'), 'the safe phrase opens at start-up, after the credential store');
    assert(/decrypt: \(buf\) => safeStorage\.decryptString\(buf\)/.test(main) && /encrypt: \(text\) => safeStorage\.encryptString\(text\)/.test(main), 'the hash is encrypted with safeStorage');
    assert(/s\.safePhraseDigest = digest; saveSecure\(s\)/.test(main), 'the digest on record lives in secure.json');
    // Start-up runs before the window exists: the safe phrase's lines go through noteCredential then
    // (queued for main-error), so a hash changed while Mako was closed still reaches Logs.
    assert(/function safePhraseLine\(line\) \{\s*if \(win && !win\.isDestroyed\(\)\) tlog\(line, safePhraseKind\(line\)\);\s*else noteCredential\(line\);\s*\}/.test(main), 'before the window exists, a safe-phrase line is queued through noteCredential (and after, its label comes from safePhraseKind)');
    assert(/log: safePhraseLine,\s*warn: safePhraseLine,/.test(main), 'both the log and the change warning use it');
    assert(/catch \(err\) \{\s*safePhraseOpenError = secureStoreReason\(err\);/.test(main) && /if \(!safePhrase && safePhraseOpenError\)/.test(main), 'a failed open keeps its reason, and the channels report it');
    const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
    for (const ch of ['safe-phrase-status', 'safe-phrase-set', 'safe-phrase-reset', 'safe-phrase-approve']) {
      assert(preload.includes(`ipcRenderer.invoke('${ch}'`), `preload exposes ${ch}`);
    }
  }
}

main().then(() => {
  process.stdout.write(`\nsafe-phrase-ipc: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (e) => { process.stderr.write(`safe-phrase-ipc: crashed: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
