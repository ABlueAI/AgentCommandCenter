'use strict';
// The line Mako logs, and shows on main-error, when a pane ends before it printed anything.
//
// node-pty 1.2.0-beta.19 ends a pane whose ConPTY start failed (connect refused, or its output
// worker not ready within 5 s) as an ordinary exit, where beta.12 threw to uncaughtException, which
// showed the reason in the Logs tab. So pty-start's onExit names that case itself, with the exit
// code, instead of the pane only saying "[process exited]". Pure and bounded: the pane id and role
// come from main's own launch record, and anything unexpected is shown as "?".
function shortText(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && /^[A-Za-z0-9._:-]{1,48}$/.test(v) ? v : '?';
}

function paneExitBeforeOutputLine(id, role, exit) {
  const code = exit && Number.isInteger(exit.exitCode) ? String(exit.exitCode) : '?';
  const who = role ? `pane ${shortText(id)} (${shortText(role)})` : `pane ${shortText(id)}`;
  return `[pty-start] ${who} ended before it printed anything (exit code ${code}): `
    + 'its terminal may have failed to start. Close the pane and start it again.';
}

module.exports = { paneExitBeforeOutputLine };
