'use strict';
// A microphone that drops out mid-dictation, in real Electron: the real dictation module (stt.js)
// records Chromium's fake microphone (its own beeps), and the microphone's track then ends, as it
// does when a headset is unplugged. The speech model is never fetched: the network is refused here.
// Output is one JSON line on stdout; mic-drop.test.js reads it.

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-mic-drop-'));
app.setPath('userData', path.join(dir, 'profile'));
for (const s of ['use-fake-ui-for-media-stream', 'use-fake-device-for-media-stream', 'disable-renderer-backgrounding', 'mute-audio']) app.commandLine.appendSwitch(s);

async function drop() {
  const statuses = [];
  window.ccSTT.onStatus((s) => statuses.push(s));
  const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  let track;
  navigator.mediaDevices.getUserMedia = async (c) => { const s = await open(c); [track] = s.getTracks(); return s; };
  await window.ccSTT.toggle();
  const recording = window.ccSTT.isRecording();
  await new Promise((r) => setTimeout(r, 3000));
  track.stop(); // no call to Dictate's own stop: only the microphone goes
  for (let i = 0; i < 100 && (window.ccSTT.isRecording() || window.ccSTT.isBusy()); i++) await new Promise((r) => setTimeout(r, 50));
  return { recording, stillRecording: window.ccSTT.isRecording(), busy: window.ccSTT.isBusy(), hasRetry: window.ccSTT.hasRetry(), statuses };
}

function finish(payload) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the profile is still open: a temporary folder stays behind */ }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  app.exit(payload.ok ? 0 : 1);
}

app.whenReady().then(async () => {
  setTimeout(() => finish({ ok: false, fatal: 'over budget' }), 45000);
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?):/.test(d.url) }));
  const win = new BrowserWindow({
    show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  try {
    await win.loadFile(path.join(__dirname, 'mic-drop-harness.html'));
    finish({ ok: true, out: await win.webContents.executeJavaScript(`(${drop})()`, true) });
  } catch (e) { finish({ ok: false, fatal: String((e && e.message) || e).slice(0, 300) }); }
});
