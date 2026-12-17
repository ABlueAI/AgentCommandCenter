'use strict';
// The first `max` code units of text, one fewer if the cut would split a surrogate pair (issues #616
// and #621), so a cut emoji never leaves a lone half that shows as U+FFFD in Logs. Shared by main.js,
// branch-status.js (whose failure details reach Logs through the branch-status view) and the
// Composer's files (#648); the renderer has its own copy, app/renderer/slice-whole.js.
function sliceWhole(text, max) {
  const cut = String(text).slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

module.exports = { sliceWhole };
