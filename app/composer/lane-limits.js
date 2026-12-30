'use strict';
// S80 (docs/COMPOSER-V1.md V3 "each lane is one PR", V4 "a build in its own worktree that opens a
// draft PR"; "a write outside the lane's declared files stops the lane"): what every brief tells a
// worker about its own lane, in Mako's own words.
//
//   limitLines(lane, room) -> { text, left_out }
//       text      goes above everything else in the brief, in the same paste
//       left_out  how many of the lane's files did not fit in `room` characters; the text says it too
//   Without room for even the rest of it, the text is one short line that points back (SHORT). Only a
//   retry can be that long, and its worker was told the limits in the brief before it.
//
// Why code writes it: writeCheck (dispatch-policy.js) stops a worker for a file the plan doesn't
// name, but until now the worker knew the plan's files only if the Composer's 600 characters
// happened to list them. The files come from the lane the core checks writes against, so what the
// worker is told and what stops it can't differ. Text only: it allows and refuses nothing.
//
// Pure: no Electron, filesystem or process.

const HEAD = 'Mako\'s limits for this worker (they count over anything below):';
const READ_ONLY = '- Read only: change, add or delete no file, commit nothing and open no pull request.';
const FILES = '- You may write only these files. Mako stops this worker at a write to any other, a new file or a test included:';
const MORE = '- If the task needs another file, leave that file alone, do the rest, and name it in your report.';
const PR = '- Open one draft pull request (gh pr create --draft) from this worktree\'s own branch; if this worker already opened one, push to that branch instead. Keep it a draft. Never merge, and never push to main.';

// The one line for a brief with no room for the limits.
const SHORT = 'Mako\'s limits in the brief before this one still count.\n\n';

// A path as the worker reads it: a character that can't be typed into a pane, or can't be seen, is
// shown by its code, so no file name can add a line or hide a part of itself.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const shown = (file) => String(file).replace(UNSEEN, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);

const cut = (n) => `  - and ${n} more that did not fit here: before you write a file that is not listed, stop and name it in your report`;

function limitLines(lane, room) {
  const files = lane && Array.isArray(lane.files) ? lane.files : null;
  if (!files) throw new TypeError('limitLines: the lane has no list of files');
  if (!Number.isFinite(room)) throw new TypeError('limitLines: room is a number of characters');
  const build = (list) => [HEAD, ...list, '', ''].join('\n');
  const fitting = (text, left) => (text.length > room ? { text: SHORT, left_out: 0 } : { text, left_out: left });
  if (files.length === 0) return fitting(build([READ_ONLY]), 0);
  const lines = files.map((f) => `  - ${shown(f)}`);
  const withFirst = (n) => build([FILES, ...lines.slice(0, n), ...(n < lines.length ? [cut(lines.length - n)] : []), MORE, PR]);
  let n = lines.length;
  while (n > 0 && withFirst(n).length > room) n--;
  return fitting(withFirst(n), lines.length - n);
}

// The brief itself, for the event log: the limits are the same fixed text each time and the plan's own
// files. They hold no empty line, so the first one ends them.
function withoutLimits(text) {
  return text.startsWith(HEAD) || text.startsWith(SHORT) ? text.slice(text.indexOf('\n\n') + 2) : text;
}

module.exports = { limitLines, withoutLimits, HEAD, READ_ONLY, FILES, MORE, PR, SHORT };
