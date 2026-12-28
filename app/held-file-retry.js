'use strict';

// One short, bounded wait for a file another program holds for a moment (issue #1107).
//
// On Windows a virus scanner or indexer that briefly holds a file fails a read or a rename with
// EPERM, EACCES or EBUSY. Those codes, and only those, are tried again: four tries, 170 ms at most
// for each step, then the last error is thrown for the caller to refuse with. A save in
// session-memory.js has three such steps (look, read, rename), so about half a second at worst. The
// same codes and waits as the rename in app/agent-records.js (#945).

const RETRY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
const WAITS_MS = Object.freeze([20, 50, 100]);

// Callers are synchronous (at quit, main has no later turn to save in), so the wait blocks this
// thread for its few ms.
function defaultSleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// Runs `step` and returns its value. `sleepSync` is for the tests.
function retryHeldFile(step, { sleepSync = defaultSleepSync } = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return step(); }
    catch (error) {
      if (!error || !RETRY_CODES.includes(error.code) || attempt >= WAITS_MS.length) throw error;
      sleepSync(WAITS_MS[attempt]);
    }
  }
}

module.exports = { retryHeldFile, RETRY_CODES, WAITS_MS };
