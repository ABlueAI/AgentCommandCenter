'use strict';

// Issue #1107: on Windows another program (a virus scanner, an indexer, a backup) can hold one of
// Mako's small files for a few milliseconds, and a read or a rename of it then fails with one of the
// codes below. Those codes, and only those, are tried again after a short wait: four tries, 170 ms
// of waiting at most for each call, the same numbers as app/agent-records.js. Any other error, and the last of the
// four, is thrown as it came, so the caller still refuses visibly.
//
// The wait blocks, because its caller has to finish at once: when Mako quits there is no later.

const fs = require('fs');

const BUSY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
const BUSY_WAITS_MS = Object.freeze([20, 50, 100]);

function defaultSleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function retryBusy(fn, sleepSync = defaultSleepSync) {
  for (let attempt = 0; ; attempt++) {
    try { return fn(); }
    catch (error) {
      if (!error || !BUSY_CODES.includes(error.code) || attempt >= BUSY_WAITS_MS.length) throw error;
      sleepSync(BUSY_WAITS_MS[attempt]);
    }
  }
}

/** The given fs, with its look-up, read and rename tried again while the file is busy. Nothing else changes. */
function busyRetryFs(fsImpl = fs, sleepSync = defaultSleepSync) {
  const out = Object.create(fsImpl);
  for (const name of ['lstatSync', 'readFileSync', 'renameSync']) {
    out[name] = (...args) => retryBusy(() => fsImpl[name](...args), sleepSync);
  }
  return out;
}

module.exports = { retryBusy, busyRetryFs, BUSY_CODES, BUSY_WAITS_MS };
