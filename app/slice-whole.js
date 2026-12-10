'use strict';
// The first `max` code units of text, one fewer if the cut would split a surrogate pair (issues #616
// and #621), so a cut emoji never leaves a lone half that shows as U+FFFD in Logs. Shared by main.js
// and branch-status.js, whose failure details reach Logs through the branch-status view.
function sliceWhole(text, max) {
  const cut = String(text).slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

module.exports = { sliceWhole };
