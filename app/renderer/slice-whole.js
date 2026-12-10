// The renderer's copy of app/slice-whole.js (issue #648): the first `max` code units of text, one
// fewer if the cut would split a surrogate pair, so a cut emoji never leaves a lone half (U+FFFD in
// Logs, or a literal \udXXX escape once it goes through JSON.stringify). Renderer modules run with
// nodeIntegration off, so they can't require the main-process copy; app/renderer/slice-whole.test.js
// checks that the two copies give the same answers.
export function sliceWhole(text, max) {
  const cut = String(text).slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}
