'use strict';
// S81: the shark's glow while Mako speaks, in real Electron. The real tts.js reads a text and plays
// it through real Audio elements; the real clock (shark-shape.js) asks it for the level on each
// frame and the real renderer draws it. Only Kokoro itself is a stand-in: its model is a download, so
// each sentence is a made-up sound with the timing of speech (test-helpers/speech-like.js), silent
// from 1 to 2.5 seconds. Output is one JSON line on stdout; voice-glow.test.js reads it.

const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const { speechLike } = require('./test-helpers/speech-like');

app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('mute-audio');

const SHAPE_TEXT = fs.readFileSync(path.join(__dirname, 'assets', 'shark', 'shark-shape-B3.json'), 'utf8');
const consoleErrors = [];
let win = null;

// Runs inside the page. `app.js` builds the clock the same way (voice-level.test.js checks its line).
async function inPage(shapeText, makeSound) {
  const { KokoroTTS } = await import('./renderer/vendor/kokoro.web.js');
  const RATE = 24000;
  KokoroTTS.from_pretrained = async () => ({
    generate: async () => {
      const audio = makeSound(4, RATE);
      audio.fill(0, RATE, 2.5 * RATE);
      return { audio, sampling_rate: RATE };
    },
  });
  const shape = window.ccSharkShape.parseShape(shapeText).shape;
  const shark = window.ccSharkRenderer.create({ host: document.getElementById('host'), shape, log: () => {} });
  const probe = document.createElement('canvas');
  probe.width = 64; probe.height = 48;
  const ink = probe.getContext('2d', { willReadFrequently: true });
  const brightness = () => {
    ink.drawImage(shark.canvas, 0, 0, 64, 48);
    const px = ink.getImageData(0, 0, 64, 48).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
    return sum / (px.length / 4) / 3;
  };
  const audios = [];
  const RealAudio = window.Audio;
  window.Audio = function (url) { const el = new RealAudio(url); audios.push(el); return el; };
  let frames = [];
  const clock = window.ccSharkShape.createSharkClock({
    draw: (f) => {
      shark.draw(f);
      const el = audios[audios.length - 1];
      frames.push({ at: el ? el.currentTime : null, n: audios.length, voice: f.voice, bright: brightness() });
    },
    requestFrame: (cb) => requestAnimationFrame(cb), cancelFrame: (id) => cancelAnimationFrame(id), now: () => performance.now(),
    voiceLevel: () => (window.ccTTS ? window.ccTTS.level() : null),
  });
  const said = [];
  window.ccTTS.onStatus(({ state, detail }) => {
    if (said[said.length - 1] !== state) said.push(state === 'error' ? `error: ${detail}` : state);
    clock.setState(state === 'speaking' ? 'speaking' : 'idle');
    clock.setVoiceLevel(state === 'speaking' ? 0.6 : 0);
  });
  clock.start();
  // The level sinks to 0 within the shortest time between two turns (voice-level.js TURN_MS).
  const settled = async () => { await new Promise((r) => setTimeout(r, 200)); return window.ccTTS.level(); };
  const read = async (speed, text) => {
    frames = []; audios.length = 0;
    window.ccTTS.setSpeed(speed);
    await window.ccTTS.speak(text);
    const heard = frames.filter((f) => f.n > 0);
    return { speed, sentences: audios.length, rate: audios[0] && audios[0].playbackRate, frames: heard, after: await settled() };
  };
  const one = await read(1, 'One made-up sentence.');
  const two = await read(2, 'One made-up sentence. And then another one.');
  // Stop in the middle of a sentence.
  const reading = window.ccTTS.speak('One made-up sentence.');
  const until = performance.now() + 20000;
  while (!(window.ccTTS.level() > 0.3) && performance.now() < until) await new Promise((r) => setTimeout(r, 20));
  const before = window.ccTTS.level();
  window.ccTTS.stop();
  const drawn = await new Promise((r) => { frames = []; const look = () => (frames.length ? r(frames[0].voice) : setTimeout(look, 10)); look(); });
  const stopped = await settled();
  await reading;
  clock.pause(); shark.dispose();
  return { one, two, before, drawn, stopped, said };
}

function finish(payload) {
  process.stdout.write(`${JSON.stringify({ ...payload, consoleErrors: consoleErrors.slice(0, 20) })}\n`);
  app.exit(payload.ok ? 0 : 1);
}

app.whenReady().then(async () => {
  setTimeout(() => finish({ ok: false, fatal: 'over budget' }), 90000);
  win = new BrowserWindow({
    show: false, width: 400, height: 300, useContentSize: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.showInactive();
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) consoleErrors.push(String(message).slice(0, 300)); });
  try {
    await win.loadFile(path.join(__dirname, 'voice-glow-harness.html'));
    // true: as after Blue's own click, which is how a read starts.
    const out = await win.webContents.executeJavaScript(`(${inPage})(${JSON.stringify(SHAPE_TEXT)}, ${speechLike})`, true);
    finish({ ok: true, out });
  } catch (e) { finish({ ok: false, fatal: String((e && e.message) || e).slice(0, 300) }); }
});
