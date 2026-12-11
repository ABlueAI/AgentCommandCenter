'use strict';

// S93: the main process's side of the injection detector. It starts detector-child.js and talks to
// it over stdin and stdout, one JSON line each way.
//
// Launch contract (as followup-child.js): spawn, never a shell; process.execPath with a child-only
// ELECTRON_RUN_AS_NODE=1; an allowlisted environment (SystemRoot and WINDIR, which Node needs on
// Windows, copied with their exact names); text only through stdin; stdout lines and stderr bounded.
//
// Every failure is named and refuses, never passes text unchecked (S51 details, S93):
//   not loaded yet, a load that fails or takes longer than loadTimeoutMs, a child that exits or
//   can't be started, a request that takes longer than requestTimeoutMs, an answer that isn't
//   JSON or isn't for a request we sent, and output over the bounds. After a failure the detector
//   stays failed, with its reason, until reload() is called; it never quietly restarts.
//
// deps (injected, so the tests drive it with a fake child):
//   spawnImpl        child_process.spawn (helper-programs' spawn in the app)
//   execPath         process.execPath
//   scriptPath       detector-child.js's absolute path
//   cacheDir         the model cache folder (userData/llm-guard-model in the app)
//   allowDownload    true to let the child download the model once from huggingface.co
//   getBaseEnv       () => process.env
//   loadTimeoutMs, requestTimeoutMs   optional

const { sliceWhole } = require('../../slice-whole');
const { spawn } = require('../../helper-programs');
const { DetectorError } = require('./prompt-injection');

// The model folder's name under Mako's userData folder (%APPDATA%\\command-center on Blue's PCs).
// The Composer's wiring (S80) passes path.join(userData, MODEL_FOLDER) as cacheDir, and
// BLUE-CHECKLIST.md step 114 fills the same folder.
const MODEL_FOLDER = 'llm-guard-model';
const LOAD_TIMEOUT_MS = 30 * 60 * 1000; // the first load may include the one-time download
const REQUEST_TIMEOUT_MS = 120 * 1000;
const LINE_MAX = 1024 * 1024;
const STDERR_MAX = 16 * 1024;

function buildDetectorChildEnv(baseEnv) {
  const env = { ELECTRON_RUN_AS_NODE: '1' };
  for (const name of Object.keys(baseEnv || {})) {
    const upper = name.toUpperCase();
    if ((upper === 'SYSTEMROOT' || upper === 'WINDIR') && typeof baseEnv[name] === 'string') env[name] = baseEnv[name];
  }
  return env;
}

function createInjectionDetector(deps) {
  const d = deps || {};
  const spawnImpl = d.spawnImpl || spawn;
  const execPath = d.execPath || process.execPath;
  if (typeof d.scriptPath !== 'string' || !d.scriptPath) throw new TypeError('the injection detector needs scriptPath');
  if (typeof d.cacheDir !== 'string' || !d.cacheDir) throw new TypeError('the injection detector needs cacheDir');
  const getBaseEnv = d.getBaseEnv || (() => process.env);
  const loadTimeoutMs = d.loadTimeoutMs || LOAD_TIMEOUT_MS;
  const requestTimeoutMs = d.requestTimeoutMs || REQUEST_TIMEOUT_MS;

  let state = 'idle'; // idle | loading | ready | failed
  let reason = null;
  let child = null;
  let loading = null;
  let endLoad = null; // settles the load in progress, if any (fail() ends it, so reload() starts fresh)
  let nextId = 1;
  const pending = new Map(); // id -> { resolve, reject, timer }

  function fail(why) {
    if (state === 'failed') return;
    state = 'failed';
    reason = why;
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new DetectorError('detector_failed', why)); }
    pending.clear();
    if (child) { try { child.kill(); } catch { /* already gone */ } }
    child = null;
    if (endLoad) endLoad(why);
  }

  function load() {
    if (state === 'ready') return Promise.resolve();
    if (state === 'failed') return Promise.reject(new DetectorError('detector_not_loaded', reason));
    if (loading) return loading;
    state = 'loading';
    loading = new Promise((resolve, reject) => {
      let settled = false;
      const settle = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        loading = null;
        endLoad = null;
        if (err) { fail(err); reject(new DetectorError('detector_not_loaded', err)); } else resolve();
      };
      endLoad = settle;
      const timer = setTimeout(() => settle(`the detector model did not load within ${Math.round(loadTimeoutMs / 1000)} s`), loadTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref(); // never keeps Mako (or a test) running by itself
      try {
        child = spawnImpl(execPath, [d.scriptPath, d.cacheDir, d.allowDownload ? 'download' : 'local-only'], {
          shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: buildDetectorChildEnv(getBaseEnv()),
        });
      } catch (e) {
        settle(`the detector could not be started (${e && e.message ? e.message : String(e)})`);
        return;
      }
      // Every handler is tied to the child it was attached to: a child that was killed (a failure,
      // close()) and is still reporting never fails or readies the one a reload() started.
      const me = child;
      const mine = () => child === me;
      const failMine = (w) => { settle(w); if (mine()) fail(w); };
      let buf = '';
      let stderr = '';
      me.on('error', (e) => failMine(`the detector could not be started (${e && e.message ? e.message : String(e)})`));
      // A write to a child that has just died reports EPIPE here, later, not as a throw from write().
      me.stdin.on('error', (e) => failMine(`the detector could not be sent the text (${e && e.message ? e.message : String(e)})`));
      me.stdout.on('error', (e) => failMine(`the detector's answers could not be read (${e && e.message ? e.message : String(e)})`));
      me.stderr.on('error', () => { /* only the reason's tail is read from stderr; stdout and close still report */ });
      me.stderr.on('data', (c) => { if (stderr.length < STDERR_MAX) stderr += String(c).slice(0, STDERR_MAX - stderr.length); });
      // 'close', not 'exit': it comes after stdout has ended, so a fatal line the child wrote just
      // before it exited is read first and its reason is the one reported.
      me.on('close', (code, signal) => {
        if (!mine()) { settle(reason || 'the detector was stopped'); return; }
        const tail = stderr.trim().split(/\r?\n/).slice(-1)[0];
        failMine(`the detector stopped (${signal ? `signal ${signal}` : `exit ${code}`})${tail ? `: ${sliceWhole(tail, 200)}` : ''}`);
      });
      me.stdout.on('data', (c) => {
        if (!mine()) return;
        buf += String(c);
        if (buf.length > LINE_MAX && !buf.includes('\n')) { failMine('the detector wrote a line over the size cap'); return; }
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          let msg;
          try { msg = JSON.parse(line); } catch { failMine('the detector wrote a line that is not JSON'); return; }
          if (!settled) {
            if (msg && msg.ready === true) { state = 'ready'; settle(null); continue; }
            failMine(msg && typeof msg.fatal === 'string' ? sliceWhole(msg.fatal, 300) : 'the detector answered before it was ready');
            return;
          }
          const p = msg && Number.isInteger(msg.id) ? pending.get(msg.id) : undefined;
          if (!p) { fail('the detector answered a request that was not sent'); return; }
          pending.delete(msg.id);
          clearTimeout(p.timer);
          if (typeof msg.error === 'string') p.reject(new DetectorError('detector_failed', sliceWhole(msg.error, 300)));
          else p.resolve(msg.results);
        }
      });
    });
    return loading;
  }

  // classify(inputs) -> Promise of [{ label, score }]: the classifier prompt-injection.js scan() uses.
  function classify(inputs) {
    if (state !== 'ready' || !child) {
      return Promise.reject(new DetectorError('detector_not_loaded', state === 'failed' ? reason : `the detector is ${state === 'loading' ? 'still loading' : 'not loaded'}`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new DetectorError('detector_failed', `the detector did not answer within ${Math.round(requestTimeoutMs / 1000)} s`));
        fail(`the detector did not answer within ${Math.round(requestTimeoutMs / 1000)} s`);
      }, requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, inputs })}\n`);
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        const w = `the detector could not be sent the text (${e && e.message ? e.message : String(e)})`;
        reject(new DetectorError('detector_failed', w));
        fail(w);
      }
    });
  }

  function reload() {
    // A failed load is over (its promise may still be held here, e.g. after a spawn that threw): start fresh.
    if (state === 'failed') { state = 'idle'; reason = null; loading = null; }
    return load();
  }

  function close() {
    fail('the detector was closed');
  }

  return { load, reload, classify, close, status: () => ({ state, reason }) };
}

module.exports = { createInjectionDetector, buildDetectorChildEnv, MODEL_FOLDER, LOAD_TIMEOUT_MS, REQUEST_TIMEOUT_MS };
