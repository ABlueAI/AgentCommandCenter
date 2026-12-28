'use strict';
// S18: the shark's shape file (docs/DESIGN-BRIEF-1.1.md section 7) and the shark's state clock.
//
// The shape is swappable data, `app/assets/shark/shark-shape-B3.json`, format `mako-shark-shape/1`.
// This module checks a shape file strictly before anything draws it: a bad or missing file is
// refused with a reason, shown and logged, and the last good shape stays in use (never silent).
//
// It also holds the shark's clock: the four states and no others (idle, listening, thinking,
// speaking), the frame-rate modes (30 fps by default), pause and resume, "hidden means stopped"
// and reduced motion. The renderer (shark-renderer.js, Three.js) is handed to it as `draw`, so
// every rule here is tested in plain node without a GPU. The shark's geometry, swim and looks are
// the approved design's own code, in shark-renderer.js; it builds them from the checked shape.
//
// Dual browser-<script> / CommonJS module; tested in plain node (shark-shape.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccSharkShape = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const FORMAT = 'mako-shark-shape/1';
  const MAX_BYTES = 64 * 1024;
  const FIN_KEYS = Object.freeze(['dorsalLead', 'dorsalTrail', 'upperLead', 'upperTrail', 'lowerLead', 'lowerTrail', 'pelvicLead', 'pelvicTrail', 'd2Lead', 'd2Trail', 'analLead', 'analTrail']);
  const STATES = Object.freeze(['idle', 'listening', 'thinking', 'speaking']);
  const FRAME_RATES = Object.freeze(['30', '60', '120', '144', 'max', 'auto']);
  const DEFAULT_FRAME_RATE = '30';
  // How many times a session starts the shark again after the graphics come back from a reset
  // (createSharkRecovery): enough for a driver update or a sleep, never a loop on a failing GPU.
  const SHARK_RESTART_LIMIT = 3;

  const fin = (v) => typeof v === 'number' && Number.isFinite(v);
  const inRange = (v, lo, hi) => fin(v) && v >= lo && v <= hi;
  function fail(reason) { return { ok: false, reason }; }

  /**
   * Check one parsed shape file. Returns { ok: true, shape } (the `shape` object, frozen deep) or
   * { ok: false, reason } with a short fixed reason that never echoes the file's content.
   */
  function validateShape(doc) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return fail('not-an-object');
    if (doc.format !== FORMAT) return fail('wrong-format');
    const s = doc.shape;
    if (!s || typeof s !== 'object') return fail('shape-missing');
    if (typeof s.id !== 'string' || !/^[A-Za-z0-9_-]{1,20}$/.test(s.id)) return fail('bad-id');
    const b = s.body;
    if (!b || !Array.isArray(b.s) || !Array.isArray(b.top) || !Array.isArray(b.bot) || !Array.isArray(b.wr)) return fail('body-missing');
    const n = b.s.length;
    if (n < 3 || n > 200 || b.top.length !== n || b.bot.length !== n || b.wr.length !== n) return fail('body-lengths');
    if (b.s[0] !== 0 || b.s[n - 1] !== 1) return fail('body-ends');
    for (let i = 0; i < n; i++) {
      if (!inRange(b.s[i], 0, 1) || (i > 0 && !(b.s[i] > b.s[i - 1]))) return fail('body-s-order');
      if (!inRange(b.top[i], 0, 0.5) || !inRange(b.bot[i], 0, 0.5)) return fail('body-depth');
      if (!inRange(b.wr[i], 0, 3)) return fail('body-width');
    }
    if (!s.eye || !inRange(s.eye.s, 0, 1) || !fin(s.eye.th) || !inRange(s.eye.r, 0, 0.1)) return fail('eye');
    if (!s.mouth || !inRange(s.mouth.front, 0, 1) || !inRange(s.mouth.corner, 0, 1) || !inRange(s.mouth.spread, 0, 2)) return fail('mouth');
    if (!s.gills || !Array.isArray(s.gills.s) || s.gills.s.length > 10 || !s.gills.s.every((v) => inRange(v, 0, 1)) || !Array.isArray(s.gills.th) || s.gills.th.length !== 2 || !s.gills.th.every(fin)) return fail('gills');
    const p = s.pectoral;
    if (!p || !inRange(p.s0, 0, 1) || !inRange(p.s1, 0, 1) || !(p.s1 > p.s0) || !inRange(p.h, -0.5, 0.5) || !inRange(p.length, 0, 1) || !inRange(p.broad, 0, 0.5)
      || !Array.isArray(p.dir) || p.dir.length !== 3 || !p.dir.every((v) => inRange(v, -1, 1))) return fail('pectoral');
    if (!s.fins || typeof s.fins !== 'object') return fail('fins-missing');
    for (const k of FIN_KEYS) {
      const edge = s.fins[k];
      if (!Array.isArray(edge) || edge.length < 2 || edge.length > 64) return fail('fin-edge');
      for (const pt of edge) if (!Array.isArray(pt) || pt.length !== 2 || !inRange(pt[0], -0.1, 1.5) || !inRange(pt[1], -1, 1)) return fail('fin-point');
    }
    if (!inRange(s.tailThick, 0, 0.2)) return fail('tail');
    return { ok: true, shape: deepFreeze(JSON.parse(JSON.stringify(s))) };
  }

  function deepFreeze(o) {
    if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
    return o;
  }

  /** Parse and check the file's text. Over 64 KB, not JSON or not a valid shape: refused. */
  function parseShape(text) {
    if (typeof text !== 'string') return fail('not-text');
    if (text.length > MAX_BYTES) return fail('too-large');
    let doc;
    try { doc = JSON.parse(text); } catch { return fail('not-json'); }
    return validateShape(doc);
  }

  /**
   * Load a shape file through `readText()` (a Promise of the file's text). On any failure the
   * last good shape stays in use, and the result says so: { ok, shape, reason?, fellBack }.
   * `shape` is null only when there has never been a good one.
   */
  function createShapeLoader(deps) {
    const d = deps || {};
    const log = typeof d.log === 'function' ? d.log : () => {};
    let lastGood = null;
    async function load(readText) {
      let res;
      try { res = parseShape(await readText()); } catch { res = fail('missing'); }
      if (res.ok) { lastGood = res.shape; return { ok: true, shape: res.shape, fellBack: false }; }
      log(`[shark] REFUSED: shape file ${res.reason}; ${lastGood ? `keeping the last good shape (${lastGood.id})` : 'no shape to draw'}\n`);
      return { ok: false, reason: res.reason, shape: lastGood, fellBack: lastGood !== null };
    }
    return { load, lastGood: () => lastGood };
  }

  // ---- the shark's clock ----------------------------------------------------------------------

  function frameInterval(mode) {
    if (mode === 'max' || mode === 'auto') return 0; // every animation frame the display gives
    const fps = Number(mode);
    return fps > 0 ? 1000 / fps : 1000 / 30;
  }

  /**
   * The clock that drives the renderer.
   * deps: { draw({ state, t, dt, voice, motion }), requestFrame(cb), cancelFrame(id), now(),
   *         isHidden(), prefersReducedMotion(), log, voiceLevel() }
   * voiceLevel (S81, optional) gives the voice's loudness now, 0 to 1. It is asked once per frame and
   * only while speaking; null, or a call that throws, leaves the steady level from setVoiceLevel.
   * Rules (brief 3.6 and 7): only the four states; 30 fps by default; nothing is drawn while
   * paused or hidden; under reduced motion one still frame is drawn per state change (it holds
   * still and keeps its glow) and the clock stops.
   */
  function createSharkClock(deps) {
    const d = deps || {};
    if (typeof d.draw !== 'function' || typeof d.requestFrame !== 'function' || typeof d.cancelFrame !== 'function') throw new Error('shark-clock: deps-missing');
    const now = typeof d.now === 'function' ? d.now : () => Date.now();
    const hidden = typeof d.isHidden === 'function' ? d.isHidden : () => false;
    const reduced = typeof d.prefersReducedMotion === 'function' ? d.prefersReducedMotion : () => false;
    const log = typeof d.log === 'function' ? d.log : () => {};
    const st = { state: 'idle', mode: DEFAULT_FRAME_RATE, paused: false, failed: false, frameId: null, last: null, t: 0, voice: 0, drawnVoice: 0, voiceFailed: false, frames: 0, stateSince: now() };

    function voiceNow() {
      if (st.state !== 'speaking' || typeof d.voiceLevel !== 'function') return st.voice;
      try {
        const v = d.voiceLevel();
        if (fin(v)) return Math.max(0, Math.min(1, v));
      } catch (e) {
        // Logged once, not on every frame, with the error's class name only, never its message.
        const kind = e && typeof e.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
        if (!st.voiceFailed) log(`[shark] REFUSED: the voice level could not be read (voice-level-failed: ${kind}); the glow stays steady while Mako speaks\n`);
        st.voiceFailed = true;
      }
      return st.voice;
    }
    // A frame that throws (a shader that won't compile, a lost GPU context) stops the clock and is
    // reported once through onError, never left as a silently frozen shark.
    function drawOnce(dt) {
      st.frames += 1;
      st.drawnVoice = voiceNow();
      try {
        d.draw({ state: st.state, t: st.t, dt, voice: st.drawnVoice, motion: !reduced(), stateFor: now() - st.stateSince });
        return true;
      } catch {
        st.failed = true;
        stop();
        if (typeof d.onError === 'function') d.onError('draw-failed');
        return false;
      }
    }
    function fail(kind) { st.failed = true; stop(); if (typeof d.onError === 'function') d.onError(kind); }
    function tick() {
      st.frameId = null;
      if (st.paused || hidden()) { st.last = null; return; }
      if (st.failed) return;
      if (reduced()) { st.last = null; drawOnce(0); return; }
      const t = now();
      const gap = frameInterval(st.mode);
      if (st.last === null || t - st.last >= gap - 1) {
        const dt = st.last === null ? 0 : Math.min(t - st.last, 250);
        st.last = t;
        st.t += dt;
        if (!drawOnce(dt)) return;
      }
      schedule();
    }
    function schedule() { if (st.frameId === null && !st.paused && !st.failed && !hidden()) st.frameId = d.requestFrame(tick); }
    function stop() { if (st.frameId !== null) { d.cancelFrame(st.frameId); st.frameId = null; } st.last = null; }

    function setState(next) {
      if (!STATES.includes(next)) { log('[shark] REFUSED: unknown state; the shark keeps its state\n'); return false; }
      if (next !== st.state) { st.state = next; st.stateSince = now(); if (next !== 'speaking') st.voice = 0; }
      schedule();
      return true;
    }
    function setVoiceLevel(v) { st.voice = st.state === 'speaking' && fin(v) ? Math.max(0, Math.min(1, v)) : 0; }
    function setFrameRate(mode) {
      if (!FRAME_RATES.includes(String(mode))) { log('[shark] REFUSED: unknown frame rate; keeping the current one\n'); return false; }
      st.mode = String(mode); return true;
    }
    function pause() { st.paused = true; stop(); }
    function resume() { st.paused = false; schedule(); }
    // Called on visibilitychange and when the brain tab is shown or hidden.
    function visibilityChanged() { if (hidden()) stop(); else schedule(); }

    return {
      setState, setVoiceLevel, setFrameRate, pause, resume, visibilityChanged, start: schedule, fail,
      state: () => ({ state: st.state, mode: st.mode, paused: st.paused, running: st.frameId !== null, frames: st.frames, voice: st.voice, drawnVoice: st.drawnVoice, failed: !!st.failed }),
    };
  }

  // ---- a click on the shark's body (S82: it opens "What Mako knows") ---------------------------

  /**
   * Tells a click on the shark from the canvas's other gestures (shark-renderer.js wires it to the
   * canvas, and asks the GPU-side hit test only through `hit`). A click opens the panel only when:
   * the left button went down and up within `slop` pixels and `holdMs`; `hit(x, y)` says the point is
   * on the shark's body, not the water around it; the click event that follows is a real input event
   * (isTrusted, the isBlueClick rule); and no second press follows within `dblMs` (a double-click
   * resets the view and never opens it). A drag that turns the shark moves more than `slop` and never
   * opens it.
   * deps: { hit(clientX, clientY) -> boolean, onTap(event), setTimer(fn, ms) -> id, clearTimer(id),
   *         now() -> ms, log(line), slop (6), holdMs (700), dblMs (500, Windows' double-click time) }
   */
  function createSharkTap(deps) {
    const d = deps || {};
    if (typeof d.hit !== 'function' || typeof d.onTap !== 'function' || typeof d.setTimer !== 'function' || typeof d.clearTimer !== 'function') {
      throw Object.assign(new Error('shark-tap: deps-missing'), { kind: 'deps-missing' });
    }
    const now = typeof d.now === 'function' ? d.now : () => Date.now();
    const slop = Number.isFinite(d.slop) ? d.slop : 6;
    const holdMs = Number.isFinite(d.holdMs) ? d.holdMs : 700;
    const dblMs = Number.isFinite(d.dblMs) ? d.dblMs : 500; // Windows' default double-click time
    let press = null;   // { x, y, t, second }
    let armed = false;  // the last release was a tap on the body: the click event that follows may open it
    let pending = null; // a timer id: a tap waiting to see whether a second press follows
    let lastUp = -Infinity;
    const cancel = () => { if (pending !== null) { d.clearTimer(pending); pending = null; } };
    // A hit test that throws counts as water (nothing opens), and says so once in Logs, so a shark
    // that stops answering clicks is never silent.
    let hitSaid = false;
    const hitFailed = (err) => {
      if (hitSaid || typeof d.log !== 'function') return;
      hitSaid = true;
      d.log(`[shark] REFUSED: the click test on the shark failed (${String((err && err.message) || err).slice(0, 120)}); that click did nothing; later failures are not logged again\n`);
    };
    function down(e) {
      armed = false;
      if (!e || e.button !== 0) { press = null; return; }
      const t = now();
      const second = pending !== null || t - lastUp < dblMs;
      cancel();
      press = { x: e.clientX, y: e.clientY, t, second, moved: false };
    }
    // Every move while pressed: once the pointer has gone past `slop`, this press is a drag for good,
    // even if it comes back near where it started before the release.
    function move(e) {
      if (!press || !e || press.moved) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > slop) press.moved = true;
    }
    // The release decides whether this press was a tap on the shark's body.
    function up(e) {
      const p = press;
      press = null;
      armed = false;
      if (!p || !e || e.button !== 0) return false;
      const t = now();
      lastUp = t;
      if (p.second) return false;                                                    // a double-click
      if (p.moved || Math.hypot(e.clientX - p.x, e.clientY - p.y) > slop || t - p.t > holdMs) return false; // a drag or a hold
      let onShark = false;
      try { onShark = d.hit(e.clientX, e.clientY) === true; } catch (err) { hitFailed(err); onShark = false; }
      armed = onShark;                                                                // false: empty water
      return armed;
    }
    // The click event that follows a tap opens the panel after dblMs, unless a second press comes
    // first. It is the click event itself that is handed on, so the stage's isBlueClick (a trusted
    // event of type "click") checks it, the same check as the Mako button's.
    function click(e) {
      if (!armed) return false;
      armed = false;
      if (!e || e.isTrusted !== true) return false;                                   // isBlueClick
      cancel();
      pending = d.setTimer(() => { pending = null; d.onTap(e); }, dblMs);
      return true;
    }
    // A drag that leaves the canvas, or a lost pointer, is no click.
    function cancelPress() { press = null; armed = false; }
    function dblclick() { cancel(); press = null; armed = false; }
    function over(x, y) { try { return d.hit(x, y) === true; } catch (err) { hitFailed(err); return false; } }
    return { down, move, up, click, cancelPress, dblclick, over, pending: () => pending !== null };
  }

  /**
   * What happens when the graphics come back after a reset (the canvas's webglcontextrestored,
   * after webglcontextlost stopped the clock): the shark is started again through `restart()`, at
   * most `limit` times a session (SHARK_RESTART_LIMIT), each logged as what really happened.
   * restart() answers 'started' (drawing again) or 'waiting' (it starts when the brain tab shows);
   * anything else, or a throw, is restart-failed. Past the limit, or on restart-failed, it answers
   * { ok: false, reason } and logs why, so app.js can say so on the stage.
   * deps: { restart(), limit (tests), log(line) }
   */
  function createSharkRecovery(deps) {
    const d = deps || {};
    if (typeof d.restart !== 'function') throw new Error('shark-recovery: deps-missing');
    const limit = Number.isInteger(d.limit) && d.limit > 0 ? d.limit : SHARK_RESTART_LIMIT;
    const log = typeof d.log === 'function' ? d.log : () => {};
    let used = 0;
    function restored() {
      if (used >= limit) {
        log(`[shark] REFUSED: the graphics came back, but the shark already started again ${limit} times; it stays stopped until Mako restarts\n`);
        return { ok: false, reason: 'restart-limit', restarts: used };
      }
      used += 1;
      let how;
      try { how = d.restart(); } catch { how = null; }
      if (how === 'started') {
        log(`[shark] the graphics came back; the shark started again (${used} of ${limit})\n`);
        return { ok: true, restarts: used, how };
      }
      if (how === 'waiting') {
        log(`[shark] the graphics came back; the shark starts again when the brain tab shows (${used} of ${limit})\n`);
        return { ok: true, restarts: used, how };
      }
      log(`[shark] REFUSED: the graphics came back, but the shark did not start again (restart-failed, ${used} of ${limit})\n`);
      return { ok: false, reason: 'restart-failed', restarts: used };
    }
    return { restored, limit, count: () => used };
  }

  return {
    FORMAT, MAX_BYTES, FIN_KEYS, STATES, FRAME_RATES, DEFAULT_FRAME_RATE, SHARK_RESTART_LIMIT,
    validateShape, parseShape, createShapeLoader, frameInterval, createSharkClock, createSharkTap,
    createSharkRecovery,
  };
});
