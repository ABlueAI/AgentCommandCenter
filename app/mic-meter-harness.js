'use strict';
// S18: the brain tab's mic meter in real Electron. The real dictation module (stt.js) opens
// Chromium's fake microphone, which plays a made-up sound: 3.5 s of silence, then 3 s with the
// timing of speech, over and over. The real stage's own line is read while it records. The speech
// model is never fetched: every request to the network is refused here. Output is one JSON line on
// stdout; mic-meter.test.js reads it. --shots=<folder> as the last argument also saves pictures.

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RATE = 48000;
const SILENT_S = 3.5;
const LOUD_S = 3;

function writeSound(file) {
  const total = Math.floor((SILENT_S + LOUD_S) * RATE);
  const wav = Buffer.alloc(44 + total * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + total * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(total * 2, 40);
  for (let i = Math.floor(SILENT_S * RATE); i < total; i++) {
    const t = i / RATE;
    // A buzz with a voice's pitch and overtones, swelling four times a second.
    let s = 0;
    for (let k = 1; k <= 12; k++) s += Math.sin(2 * Math.PI * 130 * k * t) / k;
    wav.writeInt16LE(Math.round(32767 * 0.25 * s * Math.sin(Math.PI * 4 * t) ** 2 / 2), 44 + i * 2);
  }
  fs.writeFileSync(file, wav);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-mic-meter-'));
const wavFile = path.join(dir, 'sound.wav');
writeSound(wavFile);
const reduced = process.argv.includes('--reduced');
const last = process.argv[process.argv.length - 1];
const shots = last.startsWith('--shots=') ? last.slice('--shots='.length) : null;
app.setPath('userData', path.join(dir, 'profile'));
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', wavFile);
// Chromium's audio service opens that file itself, and on Windows its sandbox may refuse to; off for
// this test's own launch only (the same switch as app/e2e's fake microphone, PR #1110).
app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('mute-audio');
if (reduced) app.commandLine.appendSwitch('force-prefers-reduced-motion');

const consoleErrors = [];
const refused = [];

function mount() {
  window.ccUiTokens.applyTabTokens(document.documentElement, 'brain');
  window.ccBrainStage.createBrainStage({
    doc: document, host: document.getElementById('host'), inFocus: window.ccInFocusCard,
    onKeys: async () => ({ ok: false, reason: 'harness' }), onOpenPane: () => {},
  });
  const contexts = [];
  const Real = window.AudioContext;
  window.AudioContext = class extends Real { constructor(...a) { super(...a); contexts.push(this); } };
  const seen = [];
  const statuses = [];
  window.ccSTT.onStatus(({ state, detail }) => statuses.push(`${state}${detail ? `: ${detail}` : ''}`));
  const line = document.querySelector('.mk-stage-voice');
  const read = () => {
    const fill = line.querySelector('.mk-mic-fill');
    return { words: line.textContent, bar: fill ? fill.getBoundingClientRect().width / fill.parentNode.getBoundingClientRect().width : null };
  };
  window.__m = {
    seen, statuses, read, contexts: () => contexts.map((c) => c.state),
    // Until the voice has been heard for 1.5 s, or `ms` at most: how soon the sound starts is the machine's.
    async record(ms) {
      seen.length = 0;
      await window.ccSTT.toggle();
      const from = performance.now();
      let heardAt = null;
      while (performance.now() - from < ms && !(heardAt !== null && performance.now() - heardAt > 1500)) {
        seen.push({ at: performance.now() - from, ...read() });
        if (heardAt === null && /hears you/.test(line.textContent)) heardAt = performance.now();
        await new Promise((r) => setTimeout(r, 50));
      }
      return seen;
    },
    // Not awaited to the end: with no model the transcription fails, which is not what is tested.
    async stop() { const p = window.ccSTT.toggle(); const at = read(); await p; return at; },
  };
  return read();
}

function finish(payload) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the profile is still open: a temporary folder stays behind */ }
  process.stdout.write(`${JSON.stringify({ ...payload, refused, consoleErrors: consoleErrors.slice(0, 20) })}\n`);
  app.exit(payload.ok ? 0 : 1);
}

app.whenReady().then(async () => {
  setTimeout(() => finish({ ok: false, fatal: 'over budget' }), 60000);
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
    const out = /^(https?|wss?):/.test(d.url);
    if (out) refused.push(new URL(d.url).host);
    cb({ cancel: out });
  });
  const win = new BrowserWindow({
    show: false, width: 1100, height: 700,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(String(message).slice(0, 300)); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    if (!shots) return;
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };
  try {
    await win.loadFile(path.join(__dirname, 'mic-meter-harness.html'));
    const before = await run(`(${mount})()`);
    if (shots) { await new Promise((r) => setTimeout(r, 400)); await shot('off'); }
    const going = run('window.__m.record(20000)');
    if (shots) {
      await new Promise((r) => setTimeout(r, 2800)); await shot('quiet');
      await new Promise((r) => setTimeout(r, 1900)); await shot('heard');
    }
    const seen = await going;
    const atStop = await run('window.__m.stop()');
    await new Promise((r) => setTimeout(r, 200));
    const after = await run('window.__m.read()');
    finish({ ok: true, out: { before, seen, atStop, after, contexts: await run('window.__m.contexts()'), statuses: await run('window.__m.statuses') } });
  } catch (e) { finish({ ok: false, fatal: String((e && e.message) || e).slice(0, 300) }); }
});
