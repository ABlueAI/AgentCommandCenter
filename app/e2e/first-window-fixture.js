'use strict';

// Loaded by Electron before the smoke app entry point. Keep profile and OS side effects here so
// the test runs the same BrowserWindow, renderer and Quick Links IPC as the dev copy.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const electron = require('electron');
const { app, BrowserWindow, session, shell } = electron;

const profile = process.env.MAKO_FIRST_WINDOW_SMOKE_PROFILE;
if (!profile || !path.isAbsolute(profile) || !path.basename(profile).startsWith('mako-first-window-') ||
    fs.realpathSync(profile) !== profile || path.dirname(profile) !== fs.realpathSync(os.tmpdir()) ||
    !fs.statSync(profile).isDirectory()) {
  throw new Error('first-window smoke requires a temporary profile');
}

app.setPath('home', profile);
app.setPath('appData', profile);
app.setPath('userData', path.join(profile, 'command-center-dev'));
app.commandLine.appendSwitch('disable-background-networking');

const observations = { icons: new Map(), openedUrls: [], blockedRequests: 0 };
app[Symbol.for('mako.first-window-smoke')] = observations;
shell.openExternal = async (url) => { observations.openedUrls.push(url); };
app.once('ready', () => {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
    const cancel = /^(https?|wss?):/i.test(url);
    if (cancel) observations.blockedRequests++;
    callback({ cancel });
  });
});

// Electron has no BrowserWindow icon getter. Record the option passed to the real constructor
// for this app entry point, without replacing the native window or changing app/main.js.
const ObservedWindow = new Proxy(BrowserWindow, {
  construct(target, args) {
    const win = Reflect.construct(target, args);
    observations.icons.set(win.id, args[0]?.icon);
    return win;
  },
});
const mainFile = path.join(process.cwd(), 'main.js');
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron' && parent?.filename === mainFile) {
    Module._load = load;
    return Object.create(electron, { BrowserWindow: { value: ObservedWindow } });
  }
  return load.call(this, request, parent, isMain);
};
