// Panes a reload left running (queue item 2, Blue's real-window try-out of 2026-12-24).
//
// Mako's menu no longer reloads the page on Ctrl+R (app/app-menu.js), but a reload can still
// happen some other way (none is known in Mako today; this guards a future path). The agents keep
// running in main through it (#331), and the new page has no pane for them: Pause all doesn't
// reach them and Remove asks to close a pane that isn't there. So at start the page asks main
// which panes were left running (cc.ptyLeftRunning) and, if any were, lists each with a Stop button
// (cc.ptyKill, the same close a pane's ✕ sends) and a Stop all; once all are stopped, main is asked
// again and any it still runs is listed again. Keep them running leaves them and says so in Logs. A
// failed ask is said in Logs, never dropped.
(function (global) {
  'use strict';

  // The page's own note of each pane's name, kept in sessionStorage, which a reload of the same
  // window keeps: the new page names each pane main still runs from it. Main says which panes are
  // live; this note only names them, so a lost or odd note can only make a name plainer.
  const NOTES_KEY = 'mako.livePaneNames';
  const MAX_NOTES = 200;
  const PANE_ID = /^pty\d{1,6}$/;
  const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) : '');

  // storage: a stand-in with getItem and setItem, or null for the window's own sessionStorage.
  // log: (line) => void.
  function createPaneNotes(given, log) {
    const storage = given || {
      getItem: (k) => global.sessionStorage.getItem(k),
      setItem: (k, v) => global.sessionStorage.setItem(k, v),
    };
    const read = () => {
      let raw = null;
      try { raw = storage.getItem(NOTES_KEY); }
      catch (error) { log(`[left running] couldn't read the pane names noted before a reload: ${(error && error.message) || error}\n`); return {}; }
      if (!raw) return {};
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch { log('[left running] the pane names noted before a reload were unreadable; panes are named by their number\n'); return {}; }
      const out = {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, name] of Object.entries(parsed)) if (PANE_ID.test(id) && clean(name)) out[id] = clean(name);
      }
      return out;
    };
    const write = (notes) => {
      try { storage.setItem(NOTES_KEY, JSON.stringify(notes)); return true; }
      catch (error) { log(`[left running] couldn't note a pane's name for after a reload: ${(error && error.message) || error}\n`); return false; }
    };
    return {
      read,
      note(id, name) {
        if (!PANE_ID.test(String(id)) || !clean(name)) return false;
        const notes = read();
        notes[id] = clean(name);
        const ids = Object.keys(notes);
        for (const old of ids.slice(0, Math.max(0, ids.length - MAX_NOTES))) delete notes[old];
        return write(notes);
      },
      forget(id) {
        const notes = read();
        if (!(id in notes)) return true;
        delete notes[id];
        return write(notes);
      },
      // Keep only the panes still live: those main listed, plus this page's own.
      keepOnly(ids) {
        const keep = new Set(ids);
        const notes = read();
        let changed = false;
        for (const id of Object.keys(notes)) if (!keep.has(id)) { delete notes[id]; changed = true; }
        return changed ? write(notes) : true;
      },
    };
  }

  // One plain line for a pane: its name as the page noted it, else what main says it is.
  function describePane(p, name) {
    const n = clean(name);
    if (n) return n;
    if (p && p.apps === true) return `Apps pane (${p.id})`;
    return `An agent (${p && PANE_ID.test(String(p.id)) ? p.id : 'unknown pane'})`;
  }

  function heading(n) {
    return n === 1
      ? '1 agent is still running from before Mako\'s page reloaded'
      : `${n} agents are still running from before Mako's page reloaded`;
  }

  const EXPLAIN = 'They kept running, but this page has no pane for them, so Pause all and Remove can\'t reach them. Stop each one you don\'t need.';

  // deps: { doc, parent, list: () => Promise<{ok, panes}>, kill: (id) => void, log: (line) => void,
  //         names: () => { [id]: name } (the page's notes from before the reload) }
  function createLeftRunning(deps) {
    const { doc, list, kill, log } = deps;
    // How long after the last Stop main is asked again (main kills the process tree first).
    const CHECK_AFTER_MS = 3000;
    const later = typeof deps.later === 'function' ? deps.later : (fn, ms) => setTimeout(fn, ms);
    let names = {};
    let box = null;

    function remove() {
      if (box && box.parentNode) box.parentNode.removeChild(box);
      box = null;
    }

    function el(tag, cls, text) {
      const e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    }

    function render(panes) {
      remove();
      box = el('section', 'left-running');
      box.setAttribute('role', 'alertdialog');
      box.setAttribute('aria-labelledby', 'leftRunningTitle');
      box.id = 'leftRunning';
      const title = el('h2', 'left-running-title', heading(panes.length));
      title.id = 'leftRunningTitle';
      box.appendChild(title);
      box.appendChild(el('p', 'left-running-explain', EXPLAIN));
      const ul = el('ul', 'left-running-list');
      const running = new Map();
      const stopped = [];
      const stop = (p, li, btn) => {
        if (!running.has(p.id)) return;
        running.delete(p.id);
        // cc.ptyKill is a one-way send, so this catch covers only a send that fails at once; a stop
        // main refuses is found by the check below, which asks main again once every row is done.
        try { kill(p.id); }
        catch (error) {
          running.set(p.id, li);
          log(`[left running] couldn't stop ${describePane(p, names[p.id])}: ${(error && error.message) || error}\n`);
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Stopped';
        li.classList.add('left-running-stopped');
        log(`[left running] asked main to stop ${describePane(p, names[p.id])}\n`);
        stopped.push(p);
        if (running.size === 0) { remove(); later(() => { checkStopped(stopped.slice()); }, CHECK_AFTER_MS); }
      };
      for (const p of panes) {
        const li = el('li', 'left-running-row');
        li.setAttribute('data-pane', p.id);
        li.appendChild(el('span', 'left-running-name', describePane(p, names[p.id])));
        const btn = el('button', 'left-running-stop', 'Stop');
        btn.type = 'button';
        btn.addEventListener('click', () => stop(p, li, btn));
        li.appendChild(btn);
        running.set(p.id, li);
        ul.appendChild(li);
      }
      box.appendChild(ul);
      const actions = el('div', 'left-running-actions');
      const all = el('button', 'left-running-stop-all', 'Stop all');
      all.type = 'button';
      all.addEventListener('click', () => {
        for (const p of panes) {
          const li = running.get(p.id);
          if (li) stop(p, li, li.querySelector('.left-running-stop'));
        }
      });
      const hide = el('button', 'left-running-hide', 'Keep them running');
      hide.type = 'button';
      hide.addEventListener('click', () => {
        log(`[left running] ${running.size} agent(s) left running with no pane; they stop when Mako closes\n`);
        remove();
      });
      actions.appendChild(all);
      actions.appendChild(hide);
      box.appendChild(actions);
      (deps.parent || doc.body).appendChild(box);
      all.focus();
    }

    // Once every row is stopped, main is asked again: a pane it still runs is listed again, so it
    // never loses its Stop button while the page said "stopped".
    async function checkStopped(asked) {
      let r;
      try { r = await list(); }
      catch (error) {
        log(`[left running] couldn't check with main that the agents stopped: ${(error && error.message) || error}\n`);
        return { relisted: 0, error: true };
      }
      if (!r || r.ok !== true || !Array.isArray(r.panes)) {
        log(`[left running] main didn't say whether the agents stopped (${(r && r.error) || 'no answer'})\n`);
        return { relisted: 0, error: true };
      }
      const still = new Set(r.panes.filter((p) => p && typeof p.id === 'string').map((p) => p.id));
      const left = asked.filter((p) => still.has(p.id));
      if (left.length === 0) { log(`[left running] main confirms ${asked.length} agent(s) stopped\n`); return { relisted: 0, error: false }; }
      for (const p of left) log(`[left running] main still runs ${describePane(p, names[p.id])}; it is listed again\n`);
      render(left);
      return { relisted: left.length, error: false };
    }

    async function show() {
      let r;
      try { r = await list(); }
      catch (error) {
        log(`[left running] couldn't ask main for agents left running by a reload: ${(error && error.message) || error}\n`);
        return { shown: 0, error: true };
      }
      if (!r || r.ok !== true || !Array.isArray(r.panes)) {
        log(`[left running] main didn't list the agents left running by a reload (${(r && r.error) || 'no answer'})\n`);
        return { shown: 0, error: true };
      }
      const panes = r.panes.filter((p) => p && typeof p.id === 'string' && PANE_ID.test(p.id));
      try { names = typeof deps.names === 'function' ? (deps.names() || {}) : {}; }
      catch (error) { names = {}; log(`[left running] couldn't read the pane names: ${(error && error.message) || error}\n`); }
      if (panes.length === 0) return { shown: 0, error: false, ids: [] };
      log(`[left running] ${panes.length} agent(s) still running from before the page reloaded\n`);
      render(panes);
      return { shown: panes.length, error: false, ids: panes.map((p) => p.id) };
    }

    return { show, remove, checkStopped };
  }

  const api = { describePane, heading, createLeftRunning, createPaneNotes, NOTES_KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccLeftRunning = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
