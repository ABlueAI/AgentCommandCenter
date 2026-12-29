'use strict';

// S80 (docs/COMPOSER-V1.md V1: "The raw terminal is one click away under the conversation"): main's
// side of that view. The Composer pane is not one of the window's panes, so nothing drew its output.
//
//   const out = createComposerOutput({ status });
//   out.add(paneId, data)   main hands over each piece of the Composer pane's output as it arrives
//   out.read(since)         the window's read. since: null or undefined asks for the state only;
//                           0 asks for all that is kept; a `next` from an earlier answer asks for
//                           what came after it. Answers { ok, state, next, text, cut, cols, rows }
//
// At most MAX_CHARS characters are kept, the newest, in memory only (never in a file or in Logs: it
// can quote a worker). When output the caller has not read is no longer kept, `cut` is true. A pane
// that ended keeps its output, and the pane that starts after it follows below a line that says so,
// so a reply Mako's conversation points here for is still here after a restart. `status` is
// composer-pane.js status(); it only gives the state's name, never its reason, which Logs has.
//
// It takes nothing from the window but that number, types nothing and starts nothing.

const { COLS, ROWS } = require('./composer-pane-host');

const MAX_CHARS = 1000 * 1000;
// Leaves the old pane's full-screen mode, resets its colours, modes and mouse reporting, says what
// follows on the bottom row, then scrolls a whole screen up: a new pane starts by clearing the screen,
// which would otherwise wipe the old pane's last rows and this line.
const NEW_PANE = `\x1b[?1049l\x1b[!p\x1b[0m\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[${ROWS};1H\r\n[Mako's pane started again here]${'\r\n'.repeat(ROWS)}`;
const STATES = new Set(['off', 'starting', 'running', 'waiting-to-restart', 'stopped', 'failed']);

function createComposerOutput(deps) {
  const d = deps || {};
  if (typeof d.status !== 'function') throw new TypeError('composer-output: status is required');
  const max = Number.isInteger(d.maxChars) && d.maxChars > 0 ? d.maxChars : MAX_CHARS;
  const pieces = []; // the kept pieces, oldest first; the first one is number `first`
  let first = 0;
  let chars = 0;
  let pane = null;

  function push(text) {
    pieces.push(text);
    chars += text.length;
    while (chars > max && pieces.length > 1) { chars -= pieces.shift().length; first += 1; }
  }

  function add(paneId, data) {
    if (typeof data !== 'string' || !data) return;
    if (pane !== null && pane !== paneId) push(NEW_PANE);
    pane = paneId;
    push(data);
  }

  function read(since) {
    let state = 'unknown';
    try { const s = d.status(); if (s && STATES.has(s.state)) state = s.state; } catch { /* shown as unknown */ }
    const next = first + pieces.length;
    if (since === null || since === undefined) return { ok: true, state, next };
    if (!Number.isSafeInteger(since) || since < 0 || since > next) return { ok: false, reason: 'bad-request' };
    const from = Math.max(since, first);
    return { ok: true, state, next, text: pieces.slice(from - first).join(''), cut: since < first, cols: COLS, rows: ROWS };
  }

  return { add, read };
}

module.exports = { createComposerOutput, MAX_CHARS, NEW_PANE, STATES };
