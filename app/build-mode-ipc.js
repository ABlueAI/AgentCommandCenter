'use strict';

// S95: the build mode switch's two IPC channels (docs/PLAN-1.1.md "S95 details").
//
//   build-mode-get  (repo)                 the mode in force for one repository, for the top bar
//   build-mode-set  ({ repo, mode, ends }) Blue's switch: store a new mode (off and full tilt need
//                                          a future end date; steady takes none)
//
// Pure (no Electron import): main.js injects the store, the rail's repositories and the trusted
// window, as clipboard-ipc.js does, so both handlers are tested in plain node. Every request must
// come from the trusted window's main frame at the entry document (trusted-ipc-sender.js); a
// payload with any other field, or a repository not on the rail, is refused. A refusal is
// { ok: false, error: <constant>, message? }; a mode is { ok: true, mode, label, ends, line, notice,
// lanes, sweeper, usage }.

const { createTrustedSenderGate } = require('./trusted-ipc-sender');
const bm = require('./build-mode');
const { BuildModeError } = require('./build-mode-store');

const SET_KEYS = new Set(['repo', 'mode', 'ends']);

function view(eff) {
  return {
    ok: true,
    mode: eff.mode,
    label: eff.limits.label,
    ends: eff.ends,
    line: bm.describe(eff),
    notice: eff.notice || null,
    lanes: eff.limits.lanes,
    sweeper: eff.limits.sweeper,
    usage: eff.limits.usageTarget,
  };
}

function createBuildModeIpcHandlers(deps) {
  const d = deps || {};
  if (!d.store || typeof d.store.effective !== 'function' || typeof d.store.set !== 'function') throw new Error('build-mode-ipc: a build mode store is required.');
  if (typeof d.repos !== 'function') throw new Error('build-mode-ipc: repos() is required.');
  const gate = createTrustedSenderGate({ entryUrl: d.entryUrl, getTrustedWindow: d.getTrustedWindow });
  const log = typeof d.log === 'function' ? d.log : () => {};

  function refuse(op, error, message) {
    log(`[build-mode] refused ${op}: ${error}${message ? ` (${message})` : ''}`);
    return message ? { ok: false, error, message } : { ok: false, error };
  }
  function onRail(repo) {
    let rail;
    try { rail = d.repos(); } catch { return false; }
    return typeof repo === 'string' && Array.isArray(rail) && rail.includes(repo);
  }

  function handleGet(event, repo) {
    const g = gate.assess(event);
    if (!g.ok) return refuse('get', g.reason);
    if (!onRail(repo)) return refuse('get', 'unknown-repo');
    try { return view(d.store.effective(repo)); } catch (e) {
      // The store reads a damaged file as steady with a notice; a throw here is a bug or a bad
      // clock, and dispatch refuses every start on the same throw. So the top bar says "not
      // readable" too (never steady or full tilt), and the reason reaches Logs as an error.
      return refuse('get', 'not-readable', e && e.message ? String(e.message).slice(0, 200) : 'error');
    }
  }

  function handleSet(event, payload) {
    const g = gate.assess(event);
    if (!g.ok) return refuse('set', g.reason);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some((k) => !SET_KEYS.has(k))) return refuse('set', 'invalid-payload');
    const { repo, mode } = payload;
    const ends = payload.ends === undefined ? null : payload.ends;
    if (typeof mode !== 'string' || (ends !== null && typeof ends !== 'string')) return refuse('set', 'invalid-payload');
    if (!onRail(repo)) return refuse('set', 'unknown-repo');
    try {
      const eff = d.store.set(repo, { mode, ends });
      log(`[build-mode] ${repo}: ${bm.describe(eff)}`);
      return view(eff);
    } catch (e) {
      if (e instanceof BuildModeError) return refuse('set', 'refused', String(e.message).slice(0, 300));
      return refuse('set', 'store-failed', e && e.message ? String(e.message).slice(0, 200) : 'error');
    }
  }

  return { handleGet, handleSet };
}

module.exports = { createBuildModeIpcHandlers };
