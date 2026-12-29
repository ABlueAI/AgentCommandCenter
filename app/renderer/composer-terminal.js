'use strict';

// S80 (docs/COMPOSER-V1.md V1): "Raw terminal", one click away under the brain tab's conversation.
// It shows the Composer pane's own terminal, to read only: a reply too long for the conversation, or
// one that could not be read, is here in full. Publishes window.ccComposerTerminal; app.js creates it.
//
//   createComposerTerminal({ doc, host, read, makeTerminal, copy, visible, log })
//     host            the element the button and the terminal go under
//     read(since)     main's composer-output.js read, over IPC
//     makeTerminal({ cols, rows, scrollback })  a new xterm with input off; its onData is never listened to, so
//                     nothing typed, pasted or answered by the terminal itself can reach the pane
//     copy(text)      puts Blue's selection on the clipboard (Ctrl+C); resolves true, or logs why not
//     visible()       whether the brain tab is on screen; nothing is read while it isn't
//     log(line)       Logs; never receives the terminal's words
//   -> { refresh(), toggle(), isOpen() }
//
// While the Composer pane is off (the default) nothing shows, the button included. app.js calls refresh()
// every 5 seconds and when the tab is shown, on its own timer. While it is open, new output is read every READ_MS. The terminal
// has the pane's fixed size and scrolls inside its box, so opening it never resizes the pane.

(function (root) {
  const READ_MS = 500;
  const SCROLLBACK = 10000; // lines; past it, or past what main keeps, the note says some is gone
  const NOTE_READS = 8; // about 4 seconds
  const SAYS = {
    starting: 'Mako\'s pane is starting.',
    'waiting-to-restart': 'Mako\'s pane stopped and starts again in a moment.',
    stopped: 'Mako\'s pane has stopped.',
    failed: 'Mako\'s pane is not running. The reason is in Logs.',
    unknown: 'Mako can\'t say whether its pane is running.',
  };

  function createComposerTerminal(opts) {
    const o = opts || {};
    for (const k of ['read', 'makeTerminal', 'copy', 'visible', 'log']) if (typeof o[k] !== 'function') throw new TypeError(`composer-terminal: ${k} is required`);
    if (!o.doc || !o.host) throw new TypeError('composer-terminal: doc and host are required');
    const setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = o.clearTimer || ((t) => clearTimeout(t));

    const make = (tag, cls) => { const e = o.doc.createElement(tag); e.className = cls; return e; };
    const wrap = make('div', 'mk-raw');
    wrap.hidden = true;
    const button = make('button', 'mk-btn mk-raw-toggle');
    button.setAttribute('type', 'button');
    button.setAttribute('aria-controls', 'makoRawTerminal');
    const note = make('p', 'mk-meta mk-raw-note');
    note.setAttribute('role', 'status');
    const box = make('div', 'mk-raw-box');
    box.id = 'makoRawTerminal';
    // As wide as the terminal itself, so a pane wider than the conversation scrolls inside the box.
    const screen = make('div', 'mk-raw-screen');
    box.appendChild(screen);
    for (const e of [button, note, box]) wrap.appendChild(e);
    o.host.appendChild(wrap);

    let open = false;
    let term = null;
    let next = 0;
    let busy = false;
    let timer = null;
    let failed = '';
    let lost = false; // some older output is not in the terminal any more
    let held = 0; // reads a "not copied" note still stands for

    function draw() {
      button.textContent = open ? 'Hide raw terminal' : 'Raw terminal';
      button.setAttribute('aria-expanded', String(open));
      box.hidden = !open || !term;
      note.hidden = !open;
    }
    const say = (text) => { if (note.textContent !== text) note.textContent = text; };
    // A lasting fault is logged once, by its kind and the error's class only, and shown while it
    // lasts. The button shows too, so a first read that fails doesn't look like a pane that is off.
    function fault(kind, e) {
      const name = e && typeof e.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? `: ${e.name}` : '';
      wrap.hidden = false;
      held = 0;
      say('The raw terminal can\'t be shown right now. The reason is in Logs.');
      if (failed !== kind) o.log(`[composer] REFUSED: the raw terminal could not be shown (${kind}${name})\n`);
      failed = kind;
    }

    async function copySelection(text) {
      let ok = false;
      try { ok = (await o.copy(text)) === true; } catch { /* said below */ }
      if (ok) return;
      held = NOTE_READS;
      say('Not copied. The reason is in Logs.');
    }

    function makeTerm(res) {
      const t = o.makeTerminal({ cols: res.cols, rows: res.rows, scrollback: SCROLLBACK });
      try {
        box.hidden = false; // xterm measures its box when it opens
        t.open(screen);
        // "Clear the history" (ESC[3J) is not obeyed: older output is what this view is for.
        t.parser.registerCsiHandler({ final: 'J' }, (params) => params[0] === 3);
        // Every key is left to the window, so Tab still moves on; Ctrl+C copies a selection.
        t.attachCustomKeyEventHandler((e) => {
          if (e.type === 'keydown' && e.ctrlKey && e.code === 'KeyC' && t.getSelection()) {
            e.preventDefault();
            copySelection(t.getSelection());
          }
          return false;
        });
      } catch (e) {
        try { t.dispose(); } catch { /* the first error is the one named */ }
        screen.replaceChildren();
        throw e;
      }
      return t;
    }

    async function load() {
      if (busy) return;
      busy = true;
      const wanted = open;
      try {
        let res;
        try { res = await o.read(wanted ? next : null); } catch (e) { fault('read-failed', e); return; }
        if (!res || res.ok !== true) {
          // A place main no longer knows: start again from what it keeps.
          if (res && res.reason === 'bad-request' && next > 0) {
            o.log('[composer] the raw terminal lost its place and is read again from the start\n');
            next = 0;
            if (term) term.reset();
            return;
          }
          fault('read-refused');
          return;
        }
        wrap.hidden = res.state === 'off';
        // Closed, or opened while a read without words was under way: the next read has them.
        if (!wanted) { failed = ''; return; }
        if (!open) return;
        let step = 'terminal-not-made';
        try {
          if (!term) term = makeTerm(res);
          step = 'draw-failed';
          if (res.cut) { term.reset(); lost = true; }
          if (res.text) term.write(res.text);
          // xterm itself drops its oldest lines once its own history is full.
          if (term.buffer.normal.length >= SCROLLBACK + res.rows) lost = true;
        } catch (e) { fault(step, e); return; }
        next = res.next;
        failed = '';
        if (held > 0) { held -= 1; return; }
        say((SAYS[res.state] || (next === 0 ? 'Nothing has been written here yet.' : 'To read only: nothing you type here reaches Mako.'))
          + (lost ? ' Older output is no longer kept.' : ''));
      } finally {
        busy = false;
        draw();
      }
    }

    function tick() {
      timer = null;
      if (!open) return;
      const again = () => { if (open && timer === null) timer = setTimer(tick, READ_MS); };
      if (!o.visible()) { again(); return; }
      load().then(again, again);
    }

    function toggle() {
      open = !open;
      held = 0;
      if (timer !== null) { clearTimer(timer); timer = null; }
      if (open) say('');
      draw();
      if (open) tick();
    }
    button.addEventListener('click', toggle);
    draw();

    return { refresh: () => (open ? Promise.resolve() : load()), toggle, isOpen: () => open };
  }

  const api = { createComposerTerminal, READ_MS, SCROLLBACK, SAYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccComposerTerminal = api;
})(typeof window !== 'undefined' ? window : globalThis);
