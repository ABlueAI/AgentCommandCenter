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
// It also stands in for GitHub's public API in main (below), so no scenario reaches the real one
// (MAKO_E2E_GITHUB_PULLS: a fixture answer for one listing, when a scenario asks;
// MAKO_E2E_GITHUB_ANSWERS: the same for any listing, by its exact address).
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

function checkedFile(name) {
  const v = process.env[name];
  if (!path.isAbsolute(v)) throw new Error(`isolated-profile: ${name} must be an absolute path`);
  const resolved = path.resolve(v);
  if (!resolved.split(path.sep).some((part) => part.startsWith('mako-e2e-'))) {
    throw new Error(`isolated-profile: ${name} is not inside a mako-e2e- temporary folder`);
  }
  let st;
  try { st = fs.statSync(resolved); } catch { throw new Error(`isolated-profile: ${name} does not exist`); }
  if (!st.isFile()) throw new Error(`isolated-profile: ${name} is not a file`);
  return resolved;
}

const appData = checkedDir('MAKO_E2E_APPDATA');
const home = checkedDir('MAKO_E2E_HOME');
// Checked before anything is changed, like the two folders (S62's fixture, below).
const pullsFile = process.env.MAKO_E2E_GITHUB_PULLS ? checkedFile('MAKO_E2E_GITHUB_PULLS') : null;
const audioFile = process.env.MAKO_E2E_FAKE_AUDIO ? checkedFile('MAKO_E2E_FAKE_AUDIO') : null;
app.setPath('appData', appData);
app.setPath('home', home);
// The stable copy keeps Electron's default userData, which Electron computed from the real appData
// before this file ran; point it into the scenario folder too. The dev copy overrides this in main.
app.setPath('userData', path.join(appData, 'command-center'));
if (process.env.MAKO_E2E_FAKE_MEDIA === '1') app.commandLine.appendSwitch('use-fake-device-for-media-stream');
// With MAKO_E2E_FAKE_AUDIO naming a WAV file inside a mako-e2e- folder (app/e2e/dictation-phrase.js),
// that fake microphone plays the file once, then silence, instead of its beep. Chromium's audio
// service opens the file itself and its sandbox would refuse to, so that one sandbox is off for such
// a launch; the renderer's is not touched. Any feature list already on the command line is kept.
if (audioFile) {
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', `${audioFile}%noloop`);
  const off = app.commandLine.getSwitchValue('disable-features');
  app.commandLine.appendSwitch('disable-features', off ? `${off},AudioServiceSandbox` : 'AudioServiceSandbox');
}
// With MAKO_E2E_SOFTWARE_GL=1 (app/e2e/screen-fixes.js), Chromium's software WebGL, so the shark draws
// on a machine with no GPU.
if (process.env.MAKO_E2E_SOFTWARE_GL === '1') app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// No scenario reads the real GitHub: main's public-API reads (the agent list's PR data without gh,
// app/agent-prs-fallback.js) fail as "GitHub could not be reached", the same answer an offline PC
// gets. Every other fetch is left as it is.
//
// One exception, only when a scenario asks for it: with MAKO_E2E_GITHUB_PULLS naming a JSON file
// inside a mako-e2e- folder, the closed-PR listing of Mako's own repository
// (`/repos/ABlueAI/AgentCommandCenter/pulls?state=closed...`, the one brain-right.js reads for
// S62's merge history) is answered from that file, so the app records merges through its real
// GitHub path (S62's restart check, review run 3 on #856). Every other api.github.com URL is
// still refused. The file is read on each answer, and a file that can't be read or isn't a JSON
// list fails the fetch, so a broken fixture shows as "GitHub: not read", never as an empty week.
//
// A second exception, for the brain tab's buttons (app/e2e/brain-tab-buttons.js): with
// MAKO_E2E_GITHUB_ANSWERS naming a JSON file inside a mako-e2e- folder, { "<path and query>": [...] },
// a read whose URL is exactly one of those keys on api.github.com is answered with that list. The
// file is read and checked here, before Mako starts, so a broken one stops the launch.
const answers = new Map();
if (process.env.MAKO_E2E_GITHUB_ANSWERS) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(checkedFile('MAKO_E2E_GITHUB_ANSWERS'), 'utf8')); }
  catch (e) { throw new Error(`isolated-profile: MAKO_E2E_GITHUB_ANSWERS could not be read (${e.message})`); }
  for (const [key, list] of Object.entries(doc)) {
    if (!key.startsWith('/repos/') || !Array.isArray(list)) throw new Error(`isolated-profile: not a GitHub answer: ${key.slice(0, 120)}`);
    answers.set(`https://api.github.com${key}`, JSON.stringify(list));
  }
}
const PULLS_RE = /^https:\/\/api\.github\.com\/repos\/ABlueAI\/AgentCommandCenter\/pulls\?state=closed&/;
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (pullsFile && PULLS_RE.test(u)) {
      try {
        const data = JSON.parse(fs.readFileSync(pullsFile, 'utf8'));
        if (!Array.isArray(data)) throw new Error('not a JSON list');
        return Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } }));
      } catch (e) {
        return Promise.reject(new TypeError(`mako-e2e: the GitHub pulls fixture could not be read (${e.message})`));
      }
    }
    if (answers.has(u)) return Promise.resolve(new Response(answers.get(u), { status: 200, headers: { 'content-type': 'application/json' } }));
    if (/^https:\/\/api\.github\.com\//.test(u)) return Promise.reject(new TypeError('mako-e2e: no network to api.github.com'));
    return realFetch(url, opts);
  };
}
