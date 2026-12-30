'use strict';

// S79: the safe phrase (docs/COMPOSER-V1.md "V4", "The safe phrase"). Tier 3 waits for it.
//
// What it is, in the app's code:
//   - Blue sets it in Settings. The app keeps only a scrypt hash (Node's built-in crypto), and that
//     hash only encrypted by Electron safeStorage (DPAPI on Windows), in its own file
//     (PHRASE_FILE_NAME under userData). Nothing else about the phrase is stored, and the phrase
//     itself is never written, logged or returned: every answer here is a fixed code and a fixed
//     reason, never the text Blue typed.
//   - The app's own window asks for it, typed only (safe-phrase-view.js); never a pane. A message
//     for Mako that is the phrase is refused (checkOutgoingText, for the talk box).
//   - One approval covers one lane, once: an approval names its scope ("start" of one plan's lane,
//     or "restart" of one task's lane), and is used up by that start or restart. An approval for
//     one lane never passes another lane, or a restart of the same lane.
//   - Three wrong tries lock it for 15 minutes; the lock is kept on disk, so a restart of Mako
//     doesn't clear it.
//   - The hash file is on every Claude pane's deny list (PHRASE_DENY_RULES) and the app warns if
//     it changes: the digest of what the app last wrote is kept in Mako's settings, and the file is
//     compared with it on start-up and before every check. A changed, missing or unreadable hash, or
//     safeStorage being unavailable, refuses Tier 3 with a named reason, never falls back to plain
//     text, and setting a phrase in that state needs Windows Hello, like a reset.
//   - Forgot it: a new phrase is set after Windows Hello (windows-hello.js). A Hello check that
//     fails, is cancelled or can't run refuses the reset.
//
// The limit, said plainly (docs/COMPOSER-V1.md): any program running under Blue's Windows account
// could still read or replace the stored hash. The deny rules cover only Claude Code's own Read and
// Edit tools in Claude panes, not a shell (Bash, PowerShell) or a Codex or Gemini pane, and the
// change warning catches a replaced hash file but not one rewritten together with the digest in
// secure.json. The main control is that the phrase is typed only in Mako's own window.
//
// createSafePhrase(deps):
//   store        { read() -> string | null (null: no file), write(text), remove() } on the hash
//                file; read throws on anything but "no such file". Synchronous, so the dispatch
//                core's tier check (synchronous) can re-read the file before it answers.
//   marker       { get() -> string | null, set(digest | null) }: the digest kept in Mako's settings
//   encryption   { isAvailable() -> bool, encrypt(string) -> Buffer, decrypt(Buffer) -> string }
//                (Electron safeStorage in the app)
//   verifyHello(reason) -> Promise<{ result: 'verified' | 'canceled' | 'failed' | 'unavailable',
//                detail? }> (windows-hello.js in the app; an injected fake in CI)
//   now()        ms clock
//   log(line)    the app's log; gets fixed text and codes only
//   warn(line)   optional: the change warning, shown to Blue (defaults to log)
//   scryptParams optional, tests only: cheaper scrypt settings

const crypto = require('crypto');

const PHRASE_FILE_NAME = 'mako-safe-phrase.json';
const FILE_VERSION = 1;
const HASH_VERSION = 1;
const MIN_CHARS = 12;
const MAX_CHARS = 256;
const MAX_TRIES = 3;
const LOCK_MS = 15 * 60 * 1000;
const APPROVAL_TTL_MS = 10 * 60 * 1000;
const FILE_MAX_BYTES = 16 * 1024;
const TEXT_CHECK_MAX_CHARS = 64 * 1024;
const TEXT_CHECK_MAX_CANDIDATES = 20;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

// scrypt: N 2^15, r 8, p 1 (OWASP's minimum for scrypt), 32-byte key, 16-byte salt. N*r*128 is
// 32 MiB, which is Node's default maxmem exactly, so maxmem is raised.
const SCRYPT = Object.freeze({ N: 32768, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 });

// Claude Code permission rules for every Claude pane Mako launches (and every Composer worker):
// the hash file by name, anywhere on the disk. `//` starts an absolute path in Claude Code's
// rules, and on Windows a path is matched in its POSIX form (the drive letter as the first
// folder), so `//**/` matches it under any user folder (builder's reading of Claude Code's
// permission docs; not verified against the installed Claude Code, which S80 checks).
// Constants: no path is spliced in. Edit also covers Write and NotebookEdit.
const PHRASE_DENY_RULES = Object.freeze([
  `Read(//**/${PHRASE_FILE_NAME})`,
  `Edit(//**/${PHRASE_FILE_NAME})`,
]);

// The rules as one single-quoted PowerShell literal for a pane's `--disallowedTools` list (the
// launch line runs inside powershell -Command). The check makes "no quote, comma or space in a
// rule" a guarantee, not a hope.
function phraseDenyList() {
  if (!PHRASE_DENY_RULES.every((r) => /^[A-Za-z]+\([A-Za-z0-9/*._-]+\)$/.test(r))) throw new Error('a deny rule must be a plain constant');
  return "'" + PHRASE_DENY_RULES.join(',') + "'";
}

// Fixed reasons. Nothing here quotes the phrase, a file's text or an error's own message.
const REASONS = Object.freeze({
  not_set: 'no safe phrase is set yet (Settings, Safe phrase)',
  unavailable: 'Windows-protected storage (safeStorage) is not available, so no phrase can be stored or checked',
  unreadable: 'the stored safe phrase could not be read or decrypted',
  missing: 'the stored safe phrase is missing, though one was set',
  changed: 'the stored safe phrase changed outside Mako',
  locked: 'three wrong tries: the safe phrase is locked',
  wrong_phrase: 'that is not the safe phrase',
  invalid_phrase: `a safe phrase is ${MIN_CHARS} to ${MAX_CHARS} characters, with no control characters`,
  mismatch: 'the two entries are not the same',
  needs_hello: 'a phrase is already set, or the stored one is not usable: setting a new one needs Windows Hello',
  hello_refused: 'Windows Hello did not confirm it is you, so the phrase was not changed',
  invalid_scope: 'the approval does not name one lane',
  lane_moved_on: 'the lane was started, changed or tried while the phrase was checked, so it approved nothing; close this and look at the lane before you approve it again',
  write_failed: 'the safe phrase could not be saved',
});

class PhraseError extends Error {
  constructor(code, reason) {
    super(reason || REASONS[code] || code);
    this.code = code;
  }
}

// One form for hashing and comparing: Unicode NFC, no space at either end, any run of white space
// as one space. Returns null for anything that can't be a phrase.
function normalizePhrase(value) {
  if (typeof value !== 'string') return null;
  if (value.length > MAX_CHARS * 4) return null;
  const n = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(n)) return null;
  const chars = [...n].length;
  if (chars < MIN_CHARS || chars > MAX_CHARS) return null;
  return n;
}
const wordCount = (n) => n.split(' ').length;

function scryptAsync(text, salt, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(text, salt, p.keylen, { N: p.N, r: p.r, p: p.p, maxmem: p.maxmem }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPhrase(normalized, params) {
  const p = params || SCRYPT;
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(normalized, salt, p);
  return { v: HASH_VERSION, N: p.N, r: p.r, p: p.p, keylen: p.keylen, salt: salt.toString('base64'), hash: key.toString('base64'), words: wordCount(normalized) };
}

function hashRecordOk(h) {
  return !!h && typeof h === 'object' && !Array.isArray(h) && h.v === HASH_VERSION
    && Number.isInteger(h.N) && h.N >= 1024 && h.N <= 1048576 && (h.N & (h.N - 1)) === 0
    && Number.isInteger(h.r) && h.r >= 1 && h.r <= 32 && Number.isInteger(h.p) && h.p >= 1 && h.p <= 16
    && h.keylen === 32 && typeof h.salt === 'string' && typeof h.hash === 'string'
    && Buffer.from(h.salt, 'base64').length === 16 && Buffer.from(h.hash, 'base64').length === 32
    && Number.isInteger(h.words) && h.words >= 1 && h.words <= MAX_CHARS;
}

async function verifyAgainst(normalized, h) {
  const key = await scryptAsync(normalized, Buffer.from(h.salt, 'base64'), { N: h.N, r: h.r, p: h.p, keylen: h.keylen, maxmem: SCRYPT.maxmem * 4 });
  return crypto.timingSafeEqual(key, Buffer.from(h.hash, 'base64'));
}

// The digest on record covers the ciphertext and the lock, so a lock rewritten outside Mako (a
// lockout cleared, the tries reset) is a change like a replaced hash.
const digestOf = (enc, lk) => crypto.createHash('sha256')
  .update(`${String(enc)}\u0000${lk ? lk.failures : 0}\u0000${lk ? lk.until : 0}`, 'utf8').digest('hex');
// A bounded detail from Windows Hello's answer (helper codes and Windows' own enum words only).
const helloDetail = (r) => (r && typeof r.detail === 'string' && /^[A-Za-z0-9 _:.-]{1,60}$/.test(r.detail) ? r.detail : null);

// A scope is { kind: 'start', plan_id, lane_id } or { kind: 'restart', task_id, lane_id }.
function scopeKey(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const id = (v) => typeof v === 'string' && ID_RE.test(v);
  if (scope.kind === 'start' && id(scope.plan_id) && id(scope.lane_id)) return `start\u0000${scope.plan_id}\u0000${scope.lane_id}`;
  if (scope.kind === 'restart' && id(scope.task_id) && id(scope.lane_id)) return `restart\u0000${scope.task_id}\u0000${scope.lane_id}`;
  return null;
}

function createSafePhrase(deps) {
  const d = deps || {};
  for (const k of ['store', 'marker', 'encryption', 'verifyHello', 'now', 'log']) {
    if (!d[k]) throw new TypeError(`createSafePhrase: ${k} is required`);
  }
  const params = d.scryptParams || SCRYPT;
  const warn = typeof d.warn === 'function' ? d.warn : d.log;

  // state: 'not_set' | 'ok' | 'unavailable' | 'unreadable' | 'missing' | 'changed'
  let state = 'not_set';
  let hashRec = null;   // the decrypted hash record (never the phrase)
  let encText = null;   // the ciphertext as stored, base64
  let lock = { failures: 0, until: 0 };
  let warnedChanged = false;
  let ownSaveFailed = null; // Mako's own save failed part-way and the old digest couldn't be put back: its code
  const approvals = new Map(); // scope key -> expiry (ms)
  const uses = new Map(); // scope key -> how often use() was called for it: a phrase submitted before a use never counts after it
  let queue = Promise.resolve(); // one try at a time, so three quick wrong tries still lock

  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.then(() => {}, () => {});
    return run;
  };

  // The reason for a state. A mismatch Mako caused itself (its own save failed part-way) is named
  // as that, never blamed on a program outside Mako.
  const reasonOf = (st) => (st === 'changed' && ownSaveFailed ? `Mako's own save of the safe phrase failed part-way [${ownSaveFailed}]` : REASONS[st]);

  function setState(next, why) {
    if (next !== 'ok') { hashRec = null; approvals.clear(); }
    if (next === 'changed' && !warnedChanged) {
      warnedChanged = true;
      warn(`[safe-phrase] WARNING: ${reasonOf('changed')}. Tier 3 is refused until you set a new phrase in Settings after Windows Hello.`);
    }
    if (next !== state && next !== 'ok' && next !== 'not_set') d.log(`[safe-phrase] Tier 3 refused: ${reasonOf(next)}${why ? ` [${why}]` : ''}`);
    state = next;
  }

  function encryptionAvailable() {
    try { return d.encryption.isAvailable() === true; } catch { return false; }
  }

  function readFile() {
    const text = d.store.read();
    if (text === null) return null;
    if (typeof text !== 'string' || text.length > FILE_MAX_BYTES) throw new PhraseError('unreadable', 'not a hash file');
    const f = JSON.parse(text);
    if (!f || typeof f !== 'object' || Array.isArray(f) || f.v !== FILE_VERSION || typeof f.enc !== 'string' || !f.enc) throw new PhraseError('unreadable', 'not a hash file');
    // A lock Mako didn't write (not an object, a count out of range, a time that isn't a whole
    // number) is never read as "no lock": the file is unreadable and Tier 3 is refused.
    const l = f.lock;
    if (!l || typeof l !== 'object' || Array.isArray(l) || !Number.isInteger(l.failures) || l.failures < 0 || l.failures > MAX_TRIES
        || !Number.isSafeInteger(l.until) || l.until < 0) throw new PhraseError('unreadable', 'lock record unreadable');
    return { enc: f.enc, lock: { failures: l.failures, until: l.until } };
  }

  function writeFile(enc, lk) {
    d.store.write(JSON.stringify({ v: FILE_VERSION, enc, lock: { failures: lk.failures, until: lk.until } }));
  }

  // Writes the hash file and the digest of what it holds. The digest goes on record first: a crash
  // between the two writes leaves a refused state, never a file Mako would accept without its
  // digest. If the file write fails, the previous digest is put back (best effort: that write can
  // fail too), so the old file stays usable and Mako's own failed save is never read as a change
  // made outside Mako; if it can't be put back, the next check names Mako's own save instead.
  function saveFile(enc, lk) {
    let prev;
    try { prev = d.marker.get(); } catch { prev = undefined; }
    d.marker.set(digestOf(enc, lk)); // if this throws, nothing on disk changed
    try {
      writeFile(enc, lk);
    } catch (e) {
      let restored = false;
      if (prev === null || typeof prev === 'string') {
        try { d.marker.set(prev); restored = true; } catch (e2) { d.log(`[safe-phrase] could not put the previous digest back [${codeOf(e2)}]`); }
      }
      if (!restored) ownSaveFailed = codeOf(e);
      throw e;
    }
  }

  // Reads the file and settles the state. Called at start-up (load) and before every check, so a
  // file replaced while Mako runs is noticed at the next check.
  function refresh() {
    // A change stays a change for the rest of the run, even if the file is put back: only a new
    // phrase (after Windows Hello) clears it.
    if (state === 'changed') return state;
    if (!encryptionAvailable()) { setState('unavailable'); return state; }
    let marker;
    try { marker = d.marker.get(); } catch { marker = undefined; }
    if (marker !== null && marker !== undefined && typeof marker !== 'string') marker = undefined;
    let f;
    try { f = readFile(); } catch (e) { setState('unreadable', e instanceof PhraseError ? e.message : (e && e.name === 'SyntaxError' ? 'not valid JSON' : codeOf(e))); return state; }
    if (marker === undefined) { setState('unreadable', 'digest record unreadable'); return state; }
    if (f === null) {
      if (marker) { setState('missing'); return state; }
      encText = null; lock = { failures: 0, until: 0 };
      setState('not_set'); return state;
    }
    // A file Mako didn't write (no digest on record, or a different one) is a change.
    if (!marker || digestOf(f.enc, f.lock) !== marker) { setState('changed'); return state; }
    if (state === 'ok' && encText === f.enc && hashRec) return state;
    // The lock on disk is read when the hash is loaded (start-up, or a new phrase), so a restart of
    // Mako doesn't clear tries or a lock; after that, this run's own count is the one it writes.
    lock = { failures: f.lock.failures, until: f.lock.until };
    let h;
    try { h = JSON.parse(d.encryption.decrypt(Buffer.from(f.enc, 'base64'))); } catch { setState('unreadable', 'decrypt failed'); return state; }
    if (!hashRecordOk(h)) { setState('unreadable', 'not a hash record'); return state; }
    hashRec = h; encText = f.enc;
    setState('ok');
    return state;
  }

  function lockedUntil() {
    const t = d.now();
    if (lock.until && t < lock.until) return lock.until;
    if (lock.until && t >= lock.until) lock = { failures: 0, until: 0 };
    return 0;
  }

  function persistLock() {
    if (!encText) return;
    try {
      saveFile(encText, lock); // the digest covers the lock, so it is written again with it
    } catch (e) {
      d.log(`[safe-phrase] could not save the lock on disk [${codeOf(e)}]; it holds until Mako restarts`);
    }
  }

  function status() {
    refresh();
    const until = state === 'ok' ? lockedUntil() : 0;
    return {
      state,
      set: state !== 'not_set',
      usable: state === 'ok',
      reason: state === 'ok' ? null : reasonOf(state),
      lockedUntil: until || null,
      triesLeft: state === 'ok' && !until ? MAX_TRIES - lock.failures : 0,
    };
  }

  // For S77's tier check: true once, for the lane Blue typed the phrase for; false when there is no
  // approval for it; { unavailable: reason } when the check can't run.
  function gate(scope) {
    const key = scopeKey(scope);
    if (!key) return false;
    if (refresh() !== 'ok') return { unavailable: reasonOf(state) };
    const exp = approvals.get(key);
    if (!exp) return false;
    if (d.now() >= exp) { approvals.delete(key); return false; }
    return true;
  }

  // Uses the approval up, once the start or restart it was for went through. Returns whether there
  // was one.
  function use(scope) {
    const key = scopeKey(scope);
    if (!key) return false;
    const ok = gate(scope) === true;
    approvals.delete(key);
    uses.set(key, (uses.get(key) || 0) + 1);
    return ok;
  }

  // Whether a check can run at all (the recovery card's "phrase check exists").
  function available() {
    return refresh() === 'ok';
  }

  // Blue typed the phrase in the app's window for one lane.
  function approve(scope, typed) {
    const key = scopeKey(scope);
    const usesWhenTyped = uses.get(key) || 0; // read now, not once the check's turn comes
    return serial(async () => {
      if (!key) return refusal('invalid_scope');
      if (refresh() !== 'ok') return refusal('phrase_check_unavailable', reasonOf(state));
      const until = lockedUntil();
      if (until) return { ...refusal('locked'), lockedUntil: until };
      const n = normalizePhrase(typed);
      const h = hashRec;
      let ok = false;
      if (n !== null) {
        try { ok = await verifyAgainst(n, h); } catch (e) { return refusal('phrase_check_unavailable', `the check failed [${codeOf(e)}]`); }
      }
      // The hash file may have changed while scrypt ran: an approval is given only against the hash
      // that is still the one on record.
      if (refresh() !== 'ok' || hashRec !== h) return refusal('phrase_check_unavailable', reasonOf(state) || REASONS.changed);
      if (!ok) {
        lock.failures += 1;
        if (lock.failures >= MAX_TRIES) {
          lock = { failures: MAX_TRIES, until: d.now() + LOCK_MS };
          persistLock();
          d.log(`[safe-phrase] ${REASONS.locked} for 15 minutes`);
          return { ...refusal('locked'), lockedUntil: lock.until };
        }
        persistLock();
        d.log(`[safe-phrase] wrong phrase (${MAX_TRIES - lock.failures} tries left)`);
        return { ...refusal('wrong_phrase'), triesLeft: MAX_TRIES - lock.failures };
      }
      if (lock.failures) { lock = { failures: 0, until: 0 }; persistLock(); }
      // The approval was taken back or used up (use()) while this check ran: what Blue typed the
      // phrase for is no longer what the lane would start with.
      if ((uses.get(key) || 0) !== usesWhenTyped) {
        d.log(`[safe-phrase] not approved: ${scope.kind} of lane ${scope.lane_id}, used or taken back while the phrase was checked`);
        return refusal('lane_moved_on');
      }
      approvals.set(key, d.now() + APPROVAL_TTL_MS);
      d.log(`[safe-phrase] approved: ${scope.kind} of lane ${scope.lane_id}`);
      return { ok: true, expiresAt: approvals.get(key) };
    });
  }

  async function store(typed, confirm, how) {
    if (!encryptionAvailable()) return refusal('unavailable');
    const n = normalizePhrase(typed);
    if (n === null) return refusal('invalid_phrase');
    if (normalizePhrase(confirm) !== n) return refusal('mismatch');
    let h;
    try { h = await hashPhrase(n, params); } catch (e) { return refusal('write_failed', `${REASONS.write_failed} [${codeOf(e)}]`); }
    let enc;
    try { enc = d.encryption.encrypt(JSON.stringify(h)).toString('base64'); } catch (e) { return refusal('unavailable', `${REASONS.unavailable} [${codeOf(e)}]`); }
    const fresh = { failures: 0, until: 0 };
    try { saveFile(enc, fresh); }
    catch (e) {
      d.log(`[safe-phrase] the new safe phrase was not saved [${codeOf(e)}]`);
      return refusal('write_failed', `${REASONS.write_failed} [${codeOf(e)}]`);
    }
    approvals.clear();
    lock = fresh; warnedChanged = false; ownSaveFailed = null; hashRec = null; encText = null; state = 'not_set';
    refresh();
    if (state !== 'ok') return refusal('write_failed', `${REASONS.write_failed}: it did not read back`);
    d.log(`[safe-phrase] a new safe phrase was set (${how})`);
    return { ok: true };
  }

  // First set: only when none was ever set and storage works. Anything else needs Windows Hello.
  function setPhrase(typed, confirm) {
    return serial(async () => {
      refresh();
      if (state === 'unavailable') return refusal('unavailable');
      if (state !== 'not_set') return refusal('needs_hello');
      return store(typed, confirm, 'first set');
    });
  }

  // Forgot it, or the stored one is not usable: Windows Hello first.
  function resetWithHello(typed, confirm) {
    return serial(async () => {
      if (!encryptionAvailable()) return refusal('unavailable');
      const n = normalizePhrase(typed);
      if (n === null) return refusal('invalid_phrase');
      if (normalizePhrase(confirm) !== n) return refusal('mismatch');
      let r;
      try { r = await d.verifyHello('Mako: set a new safe phrase'); } catch (e) { r = { result: 'failed', detail: codeOf(e) }; }
      const result = r && typeof r === 'object' ? r.result : null;
      if (result !== 'verified') {
        // The bounded detail (a timeout, a helper code, Windows' own reason) says which fix is needed.
        const detail = helloDetail(r);
        const base = result === 'canceled' ? 'cancelled' : result === 'unavailable' ? 'Windows Hello is not available' : 'failed';
        const why = detail && result !== 'canceled' ? `${base}: ${detail}` : base;
        d.log(`[safe-phrase] reset refused: Windows Hello ${why}`);
        return refusal('hello_refused', `${REASONS.hello_refused} (${why})`);
      }
      return store(typed, confirm, 'after Windows Hello');
    });
  }

  // For the talk box (S80 wires it on the Composer pane's write path): is this message the phrase? Checks the whole
  // message and each of its lines (at most 20 candidates with the phrase's word count), so the
  // usual slip, typing it on its own line, is caught. A phrase in the middle of a longer line is not
  // (the check would need one scrypt run per word window).
  // { ok: true, checked: true } to send; { ok: false, code: 'phrase_in_talk_box' } to refuse.
  // { ok: true, checked: false } has two meanings. With state: no usable phrase is stored, so
  // there is nothing to compare with: on 'not_set' (none was ever set) the message goes; on any
  // other state a phrase may exist but can't be read, so S80 sends it with a visible notice that
  // the talk-box check is off (Tier 3 is refused in those states). With capped: true, more lines
  // had the phrase's word count than the limit, or the message was longer than 64 KiB, and some
  // of it was never checked: S80 holds the message and says so.
  async function checkOutgoingText(text) {
    if (typeof text !== 'string') return { ok: true, checked: true };
    if (refresh() !== 'ok') return { ok: true, checked: false, state, reason: reasonOf(state) };
    const h = hashRec;
    // A message longer than the cap is checked only up to it, so it can't be marked checked (#512).
    const cut = text.length > TEXT_CHECK_MAX_CHARS;
    const src = cut ? text.slice(0, TEXT_CHECK_MAX_CHARS) : text;
    const seen = new Set();
    const cands = [];
    for (const piece of [src, ...src.split(/\r?\n/)]) {
      const n = normalizePhrase(piece);
      if (n === null || seen.has(n) || wordCount(n) !== h.words) continue;
      seen.add(n);
      cands.push(n);
      if (cands.length >= TEXT_CHECK_MAX_CANDIDATES) break;
    }
    // Lines past the limit go unchecked: say so rather than "checked".
    const linesCapped = cands.length >= TEXT_CHECK_MAX_CANDIDATES && src.split(/\r?\n/)
      .some((piece) => { const n = normalizePhrase(piece); return n !== null && !seen.has(n) && wordCount(n) === h.words; });
    for (const n of cands) {
      let hit = false;
      try { hit = await verifyAgainst(n, h); } catch (e) { return { ok: false, code: 'phrase_check_unavailable', reason: `the talk-box check failed [${codeOf(e)}], so the message was held` }; }
      if (hit) {
        d.log('[safe-phrase] a message for Mako that was the safe phrase was refused (talk box)');
        return { ok: false, code: 'phrase_in_talk_box', reason: 'That looks like the safe phrase, so it was not sent to Mako. The phrase is typed only in the app\'s own phrase box.' };
      }
    }
    if (cut) return { ok: true, checked: false, capped: true, reason: `only the first ${TEXT_CHECK_MAX_CHARS / 1024} KiB of the message were checked` };
    if (linesCapped) return { ok: true, checked: false, capped: true, reason: `only the first ${TEXT_CHECK_MAX_CANDIDATES} lines with the phrase's word count were checked` };
    return { ok: true, checked: true };
  }

  refresh();
  return { status, gate, use, available, approve, setPhrase, resetWithHello, checkOutgoingText, refresh: () => refresh() };
}

// The hooks S77's dispatch core and S76's adapters take (dispatch-server.js phraseGate and
// phraseUsed; adapters.js phraseCheckAvailable and usePhraseApproval), from one safe phrase. A
// start approval and a restart approval are different scopes, so neither passes the other.
function dispatchHooks(sp) {
  return {
    phraseGate: (planId, laneId) => sp.gate({ kind: 'start', plan_id: planId, lane_id: laneId }),
    phraseUsed: (planId, laneId) => sp.use({ kind: 'start', plan_id: planId, lane_id: laneId }),
    phraseCheckAvailable: () => sp.available(),
    usePhraseApproval: (t) => sp.use({ kind: 'restart', task_id: t && t.task_id, lane_id: t && t.lane_id }),
  };
}

function refusal(code, reason) {
  return { ok: false, code, reason: reason || REASONS[code] || code };
}

// A bounded code for an error: its short code, or a fixed word. Never its message.
function codeOf(err) {
  if (err && typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(err.code)) return err.code;
  if (err && err.name === 'SyntaxError') return 'not valid JSON';
  return 'error';
}

module.exports = {
  createSafePhrase,
  dispatchHooks,
  normalizePhrase,
  scopeKey,
  PHRASE_FILE_NAME,
  PHRASE_DENY_RULES,
  phraseDenyList,
  REASONS,
  MIN_CHARS,
  MAX_CHARS,
  MAX_TRIES,
  LOCK_MS,
  APPROVAL_TTL_MS,
  SCRYPT,
};
