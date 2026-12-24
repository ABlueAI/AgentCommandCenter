'use strict';
// S74: a test-only preload for the cut-check scenarios (app/e2e/cut-checks.js). Electron loads it with
// `-r` before app/main.js, so every folder Mako keeps state in points into the scenario's own
// temporary directory, never a real copy's settings:
//   - appData -> $MAKO_E2E_APPDATA, so the dev copy's userData is <appData>/command-center-dev
//     (instance-profile.js) and the stable copy's is <appData>/command-center;
//   - home    -> $MAKO_E2E_HOME, where main looks for Claude Code's settings and the fence hook
//     (the runner also sets USERPROFILE and HOME to it for the child, for the code that reads those).
// It refuses to load unless both variables name absolute, existing folders inside a folder whose
// name starts with "mako-e2e-" (the runner's mkdtemp prefix), so a stray `-r` can't point Mako at a
// real profile. cut-checks.js also asks the launched Mako for its folders and stops if any is
// outside the scenario's own folder.
//
// With MAKO_E2E_FAKE_MEDIA=1 it also turns on Chromium's fake camera and microphone
// (`--use-fake-device-for-media-stream`), so dictation's capture path runs on a machine with no
// microphone. Mako's own permission handler (media-permission-policy.js) still decides the request.
//
// It also stands in for GitHub's public API in main (below), so no scenario reaches the real one.
//
// Nothing in app/main.js knows about this file; it is only ever loaded from the command line.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function checkedDir(name) {
  const v = process.env[name];
  if (typeof v !== 'string' || !path.isAbsolute(v)) throw new Error(`isolated-profile: ${name} must be an absolute path`);
  const resolved = path.resolve(v);
  if (!resolved.split(path.sep).some((part) => part.startsWith('mako-e2e-'))) {
    throw new Error(`isolated-profile: ${name} is not inside a mako-e2e- temporary folder`);
  }
  let st;
  try { st = fs.statSync(resolved); } catch { throw new Error(`isolated-profile: ${name} does not exist`); }
  if (!st.isDirectory()) throw new Error(`isolated-profile: ${name} is not a folder`);
  return resolved;
}

const appData = checkedDir('MAKO_E2E_APPDATA');
const home = checkedDir('MAKO_E2E_HOME');
app.setPath('appData', appData);
app.setPath('home', home);
// The stable copy keeps Electron's default userData, which Electron computed from the real appData
// before this file ran; point it into the scenario folder too. The dev copy overrides this in main.
app.setPath('userData', path.join(appData, 'command-center'));
if (process.env.MAKO_E2E_FAKE_MEDIA === '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');
// With MAKO_E2E_SOFTWARE_GL=1 (app/e2e/screen-fixes.js), Chromium's software WebGL, so the shark draws
// on a machine with no GPU.
if (process.env.MAKO_E2E_SOFTWARE_GL === '1') app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// With MAKO_E2E_SIDE_BY_SIDE=1 (app/brain-map-app.test.js), several copies run at once and their
// windows cover each other: Windows then calls the covered ones hidden, and Chromium stops drawing
// them. These switches keep a covered window drawing.
if (process.env.MAKO_E2E_SIDE_BY_SIDE === '1') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}
// No scenario reads the real GitHub: main's public-API reads (the agent list's PR data without gh,
// app/agent-prs-fallback.js) fail as "GitHub could not be reached", the same answer an offline PC
// gets. Every other fetch is left as it is.
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    if (/^https:\/\/api\.github\.com\//.test(String(url && url.url ? url.url : url))) return Promise.reject(new TypeError('mako-e2e: no network to api.github.com'));
    return realFetch(url, opts);
  };
}
