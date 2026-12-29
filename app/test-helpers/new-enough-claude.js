'use strict';
// For a test that starts main.js and opens Claude panes but isn't about Claude Code's version: main's
// version check (app/claude-switch-check.js) as if a new enough Claude Code were installed, so no
// PowerShell runs. The check itself is tested in claude-switch-check.test.js and, through main.js,
// in pty-start-authority-main.test.js.
module.exports = {
  createClaudeSwitchCheck: () => ({ refresh: () => null, verdict: () => ({ ok: true, version: '2.1.358' }) }),
};
