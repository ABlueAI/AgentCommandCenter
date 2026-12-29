// S18: the shark renderer's harness. Real Electron, the real shark-renderer.js on the vendored
// Three.js, the real shark-shape.js and the shipped B3 shape file, on a host the size of the
// approved page (1230 x 992, device scale 1). Software WebGL (SwiftShader), so it runs on CI
// machines and containers without a GPU; the app itself asks for the high-performance GPU.
//
// It reads the canvas in the same script call as the draw (the drawing buffer is not kept), finds
// the shark's landmarks and its orange core, and drives drag, wheel zoom and double-click with real
// input events. Output is one JSON document on stdout; shark-render.test.js reads it.
//
// Pictures for a person to compare with the approved one: set MAKO_SHOT_DIR to a folder and the
// harness writes PNGs there (idle at 1230 x 992 after 9 frames, the other three states, reduced
// motion, and a wide 1300 x 470 stage). Nothing is written without it.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const PAGE = path.join(__dirname, 'shark-render-harness.html');
const SHAPE_TEXT = fs.readFileSync(path.join(__dirname, 'assets', 'shark', 'shark-shape-B3.json'), 'utf8');
const SHOT_DIR = process.env.MAKO_SHOT_DIR || '';
const STEP_TIMEOUT_MS = 60000;
const consoleErrors = [];
let win = null;

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout: ${label}`)), ms); })])
    .finally(() => clearTimeout(t));
}
function run(source) { return withTimeout(win.webContents.executeJavaScript(source, true), STEP_TIMEOUT_MS, 'page step'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Page helpers. `look(png)` copies the WebGL canvas into a 2D canvas right after a draw and measures
// it: lit pixels (brightest channel over 180) that sit in a solid patch (at least 12 lit in their
// 5 x 5 block, so a lone star or dust speck is not a landmark), the shark's landmarks, and its orange
// pixels (red well over green and blue).
const PRELUDE = `(() => {
  const S = window.ccSharkShape;
  window.__h = {
    views: 0,
    logs: [],
    shape: () => S.parseShape(${JSON.stringify(SHAPE_TEXT)}).shape,
    file: () => JSON.parse(${JSON.stringify(SHAPE_TEXT)}),
    make(extra) {
      const host = document.getElementById('host');
      window.__r = window.ccSharkRenderer.create(Object.assign({ host, shape: window.__h.shape(), onView: () => { window.__h.views += 1; }, log: (l) => window.__h.logs.push(l) }, extra || {}));
      return true;
    },
    frames(n, frame) { for (let i = 0; i < n; i++) window.__r.draw(frame); },
    look(png, litMin) {
      const cut = litMin || 180;
      const c = window.__r.canvas, w = c.width, h = c.height;
      const o = document.createElement('canvas'); o.width = w; o.height = h;
      const x = o.getContext('2d'); x.drawImage(c, 0, 0);
      const px = x.getImageData(0, 0, w, h).data;
      const lit = new Uint8Array(w * h);
      let sum = 0, orange = 0, ox = 0, oy = 0, white = 0, hash = 0;
      for (let i = 0, p = 0; i < w * h; i++, p += 4) {
        const r = px[p], g = px[p + 1], b = px[p + 2];
        sum += r + g + b;
        hash = (Math.imul(hash, 31) + r * 65536 + g * 256 + b) | 0;
        if (Math.max(r, g, b) > cut) lit[i] = 1;
        if (r > 150 && r > g * 1.35 && r > b * 1.35) { orange += 1; ox += i % w; oy += (i / w) | 0; }
        if (r > 235 && g > 235 && b > 235) white += 1;
      }
      const solid = (i) => {
        const cx = i % w, cy = (i / w) | 0; let n = 0;
        for (let yy = Math.max(0, cy - 2); yy <= Math.min(h - 1, cy + 2); yy++) for (let xx = Math.max(0, cx - 2); xx <= Math.min(w - 1, cx + 2); xx++) n += lit[yy * w + xx];
        return n >= 12;
      };
      let minX = w, maxX = -1, minY = h, maxY = -1, snout = null, dorsal = null, upperTail = null, lowerTail = null, litCount = 0;
      for (let i = 0; i < w * h; i++) {
        if (!lit[i]) continue;
        litCount += 1;
        if (!solid(i)) continue;
        const cx = i % w, cy = (i / w) | 0;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx; if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        if (!snout || cx > snout.x) snout = { x: cx, y: cy };
        if (!dorsal || cy < dorsal.y) dorsal = { x: cx, y: cy };
      }
      const midY = snout ? snout.y : h / 2;
      for (let i = 0; i < w * h; i++) {
        if (!lit[i]) continue;
        const cx = i % w, cy = (i / w) | 0;
        if (cy < midY && (!upperTail || cx < upperTail.x) && solid(i)) upperTail = { x: cx, y: cy };
        if (cy > midY && (!lowerTail || cx < lowerTail.x) && solid(i)) lowerTail = { x: cx, y: cy };
      }
      const corner = (cx, cy) => { const p = (cy * w + cx) * 4; return [px[p], px[p + 1], px[p + 2]]; };
      return {
        w, h, mean: sum / (w * h * 3), hash, litCount, white,
        box: maxX >= 0 ? { minX, maxX, minY, maxY } : null,
        snout, dorsal, upperTail, lowerTail,
        orange, orangeX: orange ? ox / orange : null, orangeY: orange ? oy / orange : null,
        corners: [corner(4, 4), corner(w - 5, 4), corner(4, h - 5), corner(w - 5, h - 5)],
        png: png ? o.toDataURL('image/png') : null,
      };
    },
  };
})();`;

async function shot(name, look) {
  if (!SHOT_DIR || !look || !look.png) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(look.png.split(',')[1], 'base64'));
}
const strip = (look) => { const o = Object.assign({}, look); delete o.png; return o; };

async function input(events) {
  for (const e of events) { win.webContents.sendInputEvent(e); await sleep(30); }
}

async function main() {
  const out = {};
  await withTimeout(win.loadFile(PAGE), STEP_TIMEOUT_MS, 'loadFile');
  const ready = await run(`new Promise((r) => { const end = Date.now() + 15000; const t = () => { if (window.ccSharkRenderer && window.ccSharkShape) r(true); else if (Date.now() > end) r(false); else setTimeout(t, 25); }; t(); })`);
  out.ready = ready;
  if (!ready) return out;
  await run(PRELUDE);
  out.api = await run(`Object.keys(window.ccSharkRenderer).sort()`);
  out.looks = await run(`Object.keys(window.ccSharkRenderer.LOOKS)`);

  // Refusals: the whole file instead of the checked shape, and no host.
  out.refuseFile = await run(`(() => { try { window.ccSharkRenderer.create({ host: document.getElementById('host'), shape: window.__h.file() }); return 'created'; } catch (e) { return e.kind || 'no-kind'; } })()`);
  out.refuseNoHost = await run(`(() => { try { window.ccSharkRenderer.create({ shape: window.__h.shape() }); return 'created'; } catch (e) { return e.kind || 'no-kind'; } })()`);
  // Shapes the checker passes but the approved geometry can't draw: 4 gills, flat gill angles, a
  // mouth corner in front of its front. Each would draw NaN holes; each is refused instead.
  out.refuseUnsupported = await run(`(() => {
    const base = window.__h.file().shape;
    const tweak = (fn) => { const s = JSON.parse(JSON.stringify(base)); fn(s); try { window.ccSharkRenderer.create({ host: document.getElementById('host'), shape: s }); return 'created'; } catch (e) { return e.kind || 'no-kind'; } };
    return [tweak((s) => { s.gills.s.pop(); }), tweak((s) => { s.gills.th[1] = s.gills.th[0]; }), tweak((s) => { s.mouth.corner = s.mouth.front; })];
  })()`);
  out.canvasesAfterRefusals = await run(`document.querySelectorAll('#host canvas').length`);
  out.looksFrozen = await run(`Object.isFrozen(window.ccSharkRenderer.LOOKS) && Object.values(window.ccSharkRenderer.LOOKS).every(Object.isFrozen)`);

  await run(`window.__h.make()`);
  out.settings = await run(`window.__r.settings()`);

  // The brief's proof frame: idle, motion on, 9 frames of 33.333 ms, read in the same call.
  const idle = await run(`(() => { window.__h.frames(9, { state: 'idle', dt: 33.333, voice: 0, motion: true }); return window.__h.look(${!!SHOT_DIR}); })()`);
  await shot('shark-idle-1230x992', idle); out.idle = strip(idle);
  for (const state of ['listening', 'thinking', 'speaking']) {
    const l = await run(`(() => { window.__h.frames(9, { state: '${state}', dt: 33.333, voice: 0.6, motion: true }); return window.__h.look(${!!SHOT_DIR}); })()`);
    await shot(`shark-${state}-1230x992`, l); out[state] = strip(l);
  }

  // Reduced motion: one still frame with dt 0 shows the new state at once.
  out.still = {};
  for (const state of ['idle', 'listening', 'thinking', 'speaking']) {
    const l = await run(`(() => { window.__r.draw({ state: '${state}', dt: 0, voice: 0, motion: false }); return window.__h.look(${!!SHOT_DIR && state === 'idle'}); })()`);
    if (state === 'idle') await shot('shark-reduced-motion-1230x992', l);
    out.still[state] = strip(l);
  }
  // S81: the live voice level never reaches a still frame, whatever the last moving frames had.
  out.stillAfter = {};
  for (const voice of [0, 1]) {
    out.stillAfter[voice] = (await run(`(() => { window.__h.frames(12, { state: 'speaking', dt: 33.333, voice: ${voice}, motion: true }); const moving = window.__h.look(false).mean; window.__r.draw({ state: 'speaking', dt: 0, voice: ${voice}, motion: false }); return { moving, still: window.__h.look(false).mean }; })()`));
  }

  // Drag, wheel zoom and double-click reset, with real input; each asks for a frame (onView).
  const v0 = await run(`window.__h.views`);
  const before = await run(`(() => { window.__r.draw({ state: 'idle', dt: 0, motion: false }); return window.__h.look(false); })()`);
  await input([
    { type: 'mouseMove', x: 300, y: 200 },
    { type: 'mouseDown', x: 300, y: 200, button: 'left', clickCount: 1 },
    { type: 'mouseMove', x: 420, y: 260, button: 'left' },
    { type: 'mouseMove', x: 520, y: 300, button: 'left' },
    { type: 'mouseUp', x: 520, y: 300, button: 'left', clickCount: 1 },
  ]);
  const v1 = await run(`window.__h.views`);
  const dragged = await run(`(() => { window.__r.draw({ state: 'idle', dt: 0, motion: false }); return window.__h.look(false); })()`);
  await input([{ type: 'mouseWheel', x: 600, y: 500, deltaX: 0, deltaY: -240, canScroll: true }]);
  const v2 = await run(`window.__h.views`);
  // The wheel zooms the shark instead of scrolling the page (the brain tab scrolls).
  out.wheelPrevented = await run(`(() => { const e = new WheelEvent('wheel', { deltaY: 0, cancelable: true, bubbles: true }); window.__r.canvas.dispatchEvent(e); return e.defaultPrevented; })()`);
  const zoomed = await run(`(() => { window.__r.draw({ state: 'idle', dt: 0, motion: false }); return window.__h.look(false); })()`);
  await input([
    { type: 'mouseDown', x: 600, y: 500, button: 'left', clickCount: 1 }, { type: 'mouseUp', x: 600, y: 500, button: 'left', clickCount: 1 },
    { type: 'mouseDown', x: 600, y: 500, button: 'left', clickCount: 2 }, { type: 'mouseUp', x: 600, y: 500, button: 'left', clickCount: 2 },
  ]);
  const v3 = await run(`window.__h.views`);
  const reset = await run(`(() => { window.__r.draw({ state: 'idle', dt: 0, motion: false }); return window.__h.look(false); })()`);
  out.view = { v0, v1, v2, v3, before: before.hash, dragged: dragged.hash, zoomed: zoomed.hash, reset: reset.hash, beforeSnout: before.snout, draggedSnout: dragged.snout };

  // setLook: every look, an unknown look, every setting, the show switches.
  out.lookResults = await run(`window.ccSharkRenderer.LOOKS && Object.keys(window.ccSharkRenderer.LOOKS).map((k) => [k, window.__r.setLook(k), window.__r.settings().shell === window.ccSharkRenderer.LOOKS[k].shell && window.__r.settings().name === window.ccSharkRenderer.LOOKS[k].name])`);
  out.unknownLook = await run(`(() => { const s0 = JSON.stringify(window.__r.settings()); const r = window.__r.setLook({ look: 'not-a-look', water: 0.9 }); return { r, same: JSON.stringify(window.__r.settings()) === s0 }; })()`);
  out.everyKey = await run(`(() => {
    window.__r.setLook('dusk');
    const next = { shape: 'Z9', water: 0.3, shell: '#112233', edge: '#223344', rim: 1.1, fill: 0.4, grain: 0.2, bloom: 0.7, filaments: 0.5, sparkles: 0.3,
      core: 0.4, hot: '#334455', deep: '#445566', flow: 0.2, mist: '#556677', nebula: 1, path: 'loop', speed: 0.5, tail: 0.6, pectoral: 1.2, eye: 0.9 };
    const ok = window.__r.setLook(next);
    const s = window.__r.settings();
    const wrong = Object.keys(next).filter((k) => k !== 'shape' && s[k] !== next[k]);
    return { ok, wrong, shapeKept: s.shape };
  })()`);
  // Bad values: each refuses the whole call (the good `rim` beside it is not applied), with a reason.
  out.badValues = await run(`(() => {
    const before = JSON.stringify(window.__r.settings());
    const bad = [{ water: 1.5 }, { rim: '2' }, { core: NaN }, { bloom: -1 }, { eye: 0 }, { hot: 'red' }, { path: 'zigzag' }, { show: { glow: 1 } }, { show: null }, { look: 'nope' },
      { look: 'forge', water: 9 }, { show: { shark: false, glow: 1 } }, { show: [] }, { pectoral: 0 }, { nebula: 2 }, { sparkles: 2 }];
    const calls = bad.map((b) => Object.assign({ rim: 1.9 }, b)).concat([5], [[]]);
    return calls.map((b) => { window.__h.logs.length = 0; const r = window.__r.setLook(b); return { r, same: JSON.stringify(window.__r.settings()) === before, logs: window.__h.logs.slice() }; });
  })()`);
  out.goodLogs = await run(`(() => { window.__h.logs.length = 0; const next = { core: 4, rim: 0, hot: '#FFB04a', water: 0, nebula: 1, sparkles: 1, eye: 0.1, pectoral: 4 }; const r = window.__r.setLook(next); const s = window.__r.settings(); return { r, wrong: Object.keys(next).filter((k) => s[k] !== next[k]), logs: window.__h.logs.slice() }; })()`);
  await run(`window.__r.setLook({ look: 'dusk', water: 0.05, path: 'cruise', speed: 1, tail: 1, pectoral: 1, eye: 1 })`);
  const still = (cmd) => run(`(() => { ${cmd}; window.__r.draw({ state: 'idle', dt: 0, motion: false }); return window.__h.look(false); })()`);
  out.show = {
    all: strip(await still(`window.__r.setLook({ show: { shark: true, glow: true, stars: true } })`)),
    noGlow: strip(await still(`window.__r.setLook({ show: { shark: true, glow: false, stars: true } })`)),
    none: strip(await still(`window.__r.setLook({ show: { shark: false, glow: false, stars: false } })`)),
    showKept: await run(`window.__r.settings().show`),
  };
  await run(`window.__r.setLook({ show: { shark: true, glow: true, stars: true } })`);

  // A wide, short stage (the brain tab at 1440 x 900 is about this shape): resize redraws at once,
  // with no draw call (the clock may be paused), and the fit rule keeps the shark large.
  await run(`(() => { window.__r.draw({ state: 'idle', dt: 33.333, voice: 0, motion: true }); const h = document.getElementById('host'); h.style.width = '1300px'; h.style.height = '470px'; return true; })()`);
  const wide = await run(`(() => { window.__r.resize(); return window.__h.look(${!!SHOT_DIR}); })()`);
  await shot('shark-idle-1300x470', wide); out.wide = strip(wide);

  out.disposed = await run(`(() => { window.__r.dispose(); return document.querySelectorAll('#host canvas').length; })()`);

  // A redraw that throws during resize: reported once as draw-failed, and resize itself never throws.
  out.resizeThrows = await run(`(() => {
    const say = console.error, said = [];
    // clockFirst: the clock's own draw fails (and reports itself) before the window is resized.
    const go = (clockFirst) => {
      const errors = []; let threw = 0, clockThrew = 0;
      window.__h.make({ onError: (k) => errors.push(k) });
      window.__r.draw({ state: 'idle', dt: 0, motion: false });
      const gl = window.__r.canvas.getContext('webgl2');
      for (const k of ['drawElements', 'drawArrays']) gl[k] = () => { throw new Error('planted'); };
      if (clockFirst) try { window.__r.draw({ state: 'idle', dt: 0, motion: false }); } catch { clockThrew += 1; }
      for (let i = 0; i < 2; i++) try { window.__r.resize(); } catch { threw += 1; }
      window.__r.dispose();
      return { errors, threw, clockThrew };
    };
    console.error = (...a) => said.push(a.join(' '));
    try { return { resize: go(false), clock: go(true), said }; } finally { console.error = say; }
  })()`);

  // A create that fails after its canvas joined the page (no tap module) leaves no canvas behind.
  out.lateFailure = await run(`(() => {
    const shape = window.__h.shape(), keep = window.ccSharkShape; let kind = 'created', during = 0;
    const host = document.getElementById('host'), append = host.appendChild;
    host.appendChild = function (c) { during += 1; return append.call(this, c); };
    window.ccSharkShape = undefined;
    try { window.ccSharkRenderer.create({ host, shape, onSharkClick: () => {} }); } catch (e) { kind = e.kind || 'no-kind'; }
    window.ccSharkShape = keep; delete host.appendChild;
    return { kind, during, left: document.querySelectorAll('#host canvas').length };
  })()`);

  // A fragment shader that won't compile: shader-failed, and that shader's own log on the console.
  out.shaderFailure = await run(`(() => {
    const P = WebGL2RenderingContext.prototype, source = P.shaderSource, say = console.error, said = [], errors = [];
    P.shaderSource = function (s, text) { return source.call(this, s, text.includes('uniform vec3 uHot') && text.includes('gl_FragColor') ? text + '\\nplanted_error' : text); };
    console.error = (...a) => said.push(a.join(' '));
    try { window.__h.make({ onError: (k) => errors.push(k) }); window.__r.draw({ state: 'idle', dt: 0, motion: false }); window.__r.dispose(); }
    finally { P.shaderSource = source; console.error = say; }
    return { errors, said };
  })()`);

  // A graphics reset, by the browser's own WEBGL_lose_context: the loss is reported as
  // webgl-context-lost, and the return of the graphics reaches onRestored (app.js then starts the
  // shark again through startShark).
  out.contextRestore = await run(`new Promise((resolve) => {
    const errors = [], said = { restored: 0 };
    window.__h.make({ onError: (k) => errors.push(k), onRestored: () => { said.restored += 1; } });
    window.__r.draw({ state: 'idle', dt: 0, motion: false });
    const ext = window.__r.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    if (!ext) { window.__r.dispose(); resolve({ ext: false, errors, restored: said.restored }); return; }
    const c = window.__r.canvas;
    const end = (why) => { window.__r.dispose(); resolve({ ext: true, errors, restored: said.restored, why }); };
    const timer = setTimeout(() => end('timeout'), 10000);
    c.addEventListener('webglcontextlost', () => setTimeout(() => ext.restoreContext(), 50), { once: true });
    c.addEventListener('webglcontextrestored', () => setTimeout(() => { clearTimeout(timer); end('restored'); }, 0), { once: true });
    ext.loseContext();
  })`);
  return out;
}

app.whenReady().then(async () => {
  win = new BrowserWindow({
    show: false, width: 1230, height: 992, useContentSize: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 3) consoleErrors.push({ message: String(message).slice(0, 300), line, file: String(sourceId || '').split('/').pop() });
  });
  const watchdog = setTimeout(() => {
    process.stdout.write(JSON.stringify({ ok: false, fatal: 'over budget', consoleErrors }) + '\n');
    app.exit(1);
  }, 200000);
  let out = null, fatal = null;
  try { out = await main(); } catch (e) { fatal = String(e && e.message || e).slice(0, 300); }
  clearTimeout(watchdog);
  process.stdout.write(JSON.stringify({ ok: fatal === null, fatal, out, consoleErrors: consoleErrors.slice(0, 50) }) + '\n');
  app.exit(fatal === null ? 0 : 1);
});
