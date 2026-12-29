'use strict';
// S98 part 2: the star map inside the brain tab's shark. Blue, 2026-12-24: "i should be able to zoom
// into the sharks center and see essentially what youve shown here"; 2026-12-25: "yes clicking should
// open the nebula". A click on the shark's body, or zooming in past the shark's closest view, opens
// the approved map (brain-map/map.js, unchanged) over the stage and flies into its nebula.
//
//   createMapView({ doc, win, field, load, api, onKnows, onChange, getTasks, rings, log })
//     field     the stage's box; the map covers it, and the nodes under it can't be reached meanwhile
//     load()    -> the map module ({ mountBrainMap }), loaded the first time only
//     api       Mako's guarded calls: { data, save, file, addFolder, relink }
//     onKnows   the "What Mako knows" button's click: still one click away
//     panel     that panel's box: closed from the keyboard, it gives the keyboard back to that button
//     onUnsaved a last change was not saved, known only after the map closed (app.js says it)
//     onChange  the map opened or closed (app.js stops or wakes the shark under it)
//     getTasks  -> brain-stage.js's tasks; rings: brain-map-tasks.js
//   -> { open, close, isOpen, refreshTasks, setHeld, setFrameRate, setShark, map }
//
// Esc goes back one step inside the map (file, folder, project, nebula, the whole shark), then closes
// it. "Back to the shark" closes it at once. Hidden or resized while zoomed in, the map stays where it
// was (page.js). A map that can't open says why in its own box, and the way back still works.
//
// Dual browser-<script> / CommonJS module; brain-map-open.test.js, app/e2e/brain-map-tab.js.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ccBrainMapOpen = api;
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const words = (e) => String((e && e.message) || e || 'unknown').split(/\r?\n/)[0].slice(0, 200);

  function createMapView(deps) {
    const d = deps;
    const { doc, win, field } = d;
    const log = (line) => d.log(`[brain map] ${line}\n`);
    const el = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const box = el('section', 'mk-map', '', { id: 'makoMap', 'aria-label': 'Star map' });
    const bar = el('div', 'mk-map-bar');
    const back = el('button', 'mk-btn', 'Back to the shark', { type: 'button', id: 'makoMapBack' });
    const knows = el('button', 'mk-btn', 'What Mako knows', { type: 'button', id: 'makoMapKnows', 'aria-controls': 'makoKnows' });
    const note = el('span', 'mk-meta mk-map-note', '', { id: 'makoMapNote', role: 'status' });
    // One host for every opening: page.js closes what an earlier, failed opening left in it.
    const host = el('div', 'mk-map-host', '', { id: 'makoMapHost' });
    for (const n of [back, knows, note]) bar.appendChild(n);
    box.appendChild(bar);
    box.appendChild(host);

    let turn = 0; // this opening's number; a slower, older one that answers late is thrown away
    let shown = false;
    let map = null;
    let held = false;
    let rate = '30';
    let shark = { state: 'idle', voice: 0 };
    let drawnRings = '';
    let ringsRefused = false;
    let hadRings = false;
    let from = null; // where the keyboard was, to go back there

    const say = (text, error) => { note.textContent = text; note.className = error ? 'mk-meta mk-map-note mk-shark-error' : 'mk-meta mk-map-note'; };
    const inMap = (id) => map.page.root.getElementById(id);

    // Close a map that opened: its last change is saved first (dispose's promise), and a save that
    // failed is said on the brain tab (onUnsaved) and in Logs, since the map's own message closes with it.
    function letGo(m) {
      Promise.resolve(m.dispose()).then((ok) => { if (ok === false) { log('REFUSED: the last change on the map was not saved'); d.onUnsaved(); } }, (e) => log(`REFUSED: the map did not close cleanly (${words(e)})`));
    }

    async function open() {
      if (shown) return true;
      shown = true;
      const mine = ++turn;
      drawnRings = ''; hadRings = false; ringsRefused = false;
      field.appendChild(box);
      field.classList.add('mk-map-open');
      from = doc.activeElement;
      if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' }); // the taller stage may reach below the window
      back.focus({ preventScroll: true }); // so Esc is the map's, also after its button opened it
      say('Opening the star map');
      d.onChange(true);
      try {
        const mod = await d.load();
        if (mine !== turn) return false;
        const m = await mod.mountBrainMap({ host, api: d.api });
        if (mine !== turn) { letGo(m); return false; }
        map = m;
        say('');
        map.setFrameRate(rate);
        map.setShark(shark);
        if (held) map.pause();
        refreshTasks();
        map.go(null); // from the whole shark into its nebula
        return true;
      } catch (e) {
        if (mine !== turn) return false; // closed while it was opening: nothing went wrong
        log(`REFUSED: the map did not open (${words(e)})`);
        say(`The star map did not open: ${words(e)}`, true);
        return false;
      }
    }

    function close() {
      if (!shown) return;
      turn++;
      shown = false;
      const m = map;
      map = null;
      if (m) letGo(m);
      const here = !doc.activeElement || doc.activeElement === doc.body || box.contains(doc.activeElement);
      box.remove();
      if (here && from && from.isConnected && from !== doc.body) from.focus({ preventScroll: true });
      from = null;
      field.classList.remove('mk-map-open');
      d.onChange(false);
    }

    // The whole shark (or, with the shark switched off, the whole nebula) with nothing open on it: one
    // more Esc leaves the map. Anything else is the map's own step back.
    function atTop() {
      if (!map) return true;
      const shut = (id) => inMap(id).hidden;
      return !map.focus && (map.outside || inMap('shark').getAttribute('aria-pressed') !== 'true')
        && shut('menu') && shut('viewmenu') && shut('file') && map.page.root.activeElement !== inMap('q');
    }
    // Added before any map opens, so it hears a key before the map's own listener does.
    win.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !shown || !box.getClientRects().length) return;
      const at = doc.activeElement;
      if (at && at !== doc.body && !box.contains(at)) return; // Blue is typing somewhere else
      if (atTop()) { e.preventDefault(); close(); return; }
      if (bar.contains(at)) at.blur(); // the map listens only while the keyboard is in it, or nowhere
    });
    back.addEventListener('click', () => close());
    knows.addEventListener('click', (e) => d.onKnows(e));
    // Whatever closes the panel, the keyboard would be nowhere: its own button lies hidden under the map.
    new win.MutationObserver(() => {
      const at = doc.activeElement;
      if (shown && d.panel.hidden && (!at || at === doc.body || d.panel.contains(at))) knows.focus({ preventScroll: true });
    }).observe(d.panel, { attributes: true, attributeFilter: ['hidden'] });

    // The live tasks as rings, again whenever the tasks or the map's projects changed. They show as
    // soon as there are some; after that the map's own View > Tasks switch is Blue's.
    function refreshTasks() {
      if (!map) return;
      try {
        const r = d.rings.ringsFor({ tasks: d.getTasks(), slots: map.slots, stars: map.stars });
        const key = JSON.stringify(r);
        if (key === drawnRings) return;
        map.setTasks(r.rings);
        say(d.rings.elsewhereLine(r.elsewhere));
        if (r.rings.length && !hadRings) { hadRings = true; if (inMap('tasks').getAttribute('aria-pressed') !== 'true') inMap('tasks').click(); }
        drawnRings = key;
        ringsRefused = false;
      } catch (e) {
        if (!ringsRefused) log(`REFUSED: the live tasks could not be shown on the map (${words(e)})`);
        ringsRefused = true;
        drawnRings = '';
        say('The live tasks could not be shown on the map. Details in Logs.', true);
      }
    }

    return {
      open, close, refreshTasks,
      isOpen: () => shown,
      map: () => map,
      // Blue paused the view, or the window is minimized: the map holds its last picture.
      setHeld: (v) => { if (held === !!v) return; held = !!v; if (map) { if (held) map.pause(); else map.resume(); } },
      setFrameRate: (v) => { rate = String(v); return map ? map.setFrameRate(rate) : true; },
      setShark: (s) => { shark = { ...shark, ...s }; if (map) map.setShark(s); },
    };
  }

  // Zooming in on the shark past its closest view opens the map. The shark's own zoom (shark-renderer.js,
  // the approved wheel line) is followed here by the same sum: it can't be read from outside. `past` is
  // how much more wheel it takes, so the last notch of an ordinary zoom doesn't open it.
  const NEAR = 0.35, FAR = 1.8, PAST = 200;
  function createZoomIn(onIn) {
    let zoom = 1;
    let past = 0;
    return {
      wheel(deltaY) {
        if (!Number.isFinite(deltaY)) return;
        if (deltaY >= 0 || zoom > NEAR) { zoom = Math.max(NEAR, Math.min(FAR, zoom * (1 + deltaY * 0.001))); past = 0; return; }
        past -= deltaY;
        if (past > PAST) { past = 0; onIn(); }
      },
      reset() { zoom = 1; past = 0; },
    };
  }

  return { createMapView, createZoomIn };
});
