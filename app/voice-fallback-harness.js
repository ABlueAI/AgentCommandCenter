// Issue #1112: APPLICATION harness for voice-fallback-integration.test.js. Real Electron, the real
// index.html with its security policy, and its real tts.js and stt.js with their real bundles, loaded
// the way a click loads them (window.ccTTS, window.ccSTT). Two stand-ins only: a graphics card that is there but gives no
// device, and Hugging Face, answered with a tiny model (one ONNX "Identity" step) and tokenizer, so
// nothing is downloaded. Output is one JSON document on stdout.

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A profile of its own, so no run sees the files an earlier one kept.
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-voice-fallback-'));
app.setPath('userData', PROFILE);

// A one-step ONNX model, written byte by byte: Identity(x) -> y, one float.
function tinyModel() {
  const str = (s) => [...Buffer.from(s)];
  const field = (n, bytes) => [(n << 3) | 2, bytes.length, ...bytes]; // every part is under 128 bytes
  const int = (n, v) => [n << 3, v];
  const io = (name) => [...field(1, str(name)), ...field(2, field(1, [...int(1, 1), ...field(2, field(1, int(1, 1)))]))];
  const node = [...field(1, str('x')), ...field(2, str('y')), ...field(4, str('Identity'))];
  const graph = [...field(1, node), ...field(2, str('g')), ...field(11, io('x')), ...field(12, io('y'))];
  return [...int(1, 8), ...field(7, graph), ...field(8, int(2, 13))];
}

// Runs in the page before any of its scripts: the bundles look for a graphics card when they start.
function plantCard() {
  window.plantedDevices = 0;
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({
    features: new Set(['shader-f16']), limits: {}, info: {},
    requestDevice: async () => { window.plantedDevices++; throw new Error('planted: the graphics card is out of memory'); },
  }) } });
}

// Runs in the page.
async function scenario(model) {
  const out = {};
  const says = (e) => String((e && e.message) || e);
  const within = (step, p) => Promise.race([p, new Promise((_, no) => { setTimeout(() => no(new Error(`timed out: ${step} ${JSON.stringify(out)}`)), 30000); })]);
  const asked = [];
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (!u.startsWith('https://huggingface.co/')) return realFetch(url, opts);
    asked.push(u.split('/').pop());
    // One of Whisper's two processor files comes late, so a load that fails before it is here shows.
    if (u.endsWith('/decoder_model_merged_quantized.onnx')) await new Promise((r) => { setTimeout(r, 500); });
    if (u.endsWith('.onnx')) return new Response(new Uint8Array(model), { status: 200 });
    if (u.endsWith('/config.json')) return json(/whisper/.test(u) ? { model_type: 'whisper' } : { model_type: 'style_text_to_speech_2' });
    if (u.endsWith('/tokenizer.json')) return json({ version: '1.0', added_tokens: [], normalizer: null, pre_tokenizer: null, post_processor: null, decoder: null, model: { type: 'WordPiece', vocab: { a: 0, '[UNK]': 1 }, unk_token: '[UNK]', continuing_subword_prefix: '##' } });
    if (u.endsWith('/tokenizer_config.json')) return json({ tokenizer_class: /whisper/.test(u) ? 'WhisperTokenizer' : 'PreTrainedTokenizer', model_max_length: 512 });
    if (u.endsWith('/preprocessor_config.json')) return json({ feature_extractor_type: 'WhisperFeatureExtractor', feature_size: 80, n_fft: 400, sampling_rate: 16000, hop_length: 160, chunk_length: 30, n_samples: 480000, nb_max_frames: 3000 });
    if (u.endsWith('/generation_config.json')) return json({});
    return new Response('', { status: 404 });
  };
  const at = (p) => new URL(p, location.href).href;
  const { bootstrapModel } = await import(at('tts-bootstrap.js'));
  const { configureTtsRuntime } = await import(at('speech-runtime-paths.js'));
  const { getKokoroLoadOptions } = await import(at('tts-device-config.js'));
  const { createWhisperLoader } = await import(at('stt-bootstrap.js'));
  const { configureSttEnv } = await import(at('stt-env-config.js'));
  const attempt = async (fn) => { try { const r = await fn(); return { loaded: r.model ? true : false, device: r.device }; } catch (e) { return { loaded: false, error: says(e) }; } };

  const kokoro = async (KokoroTTS, env) => {
    let device = '';
    const model = await bootstrapModel((d) => { configureTtsRuntime(env); return KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', getKokoroLoadOptions(d)); }, { onSelected: (d) => { device = d; } });
    return { model, device };
  };
  // The fault itself: each bundle used directly, as before the fix.
  const plain = await import(at('vendor/kokoro.web.js?plain=1'));
  out.readPlain = await within('the read-aloud bundle', attempt(() => kokoro(plain.KokoroTTS, plain.env)));
  const lib = await import(at('../node_modules/@huggingface/transformers/dist/transformers.min.js?plain=1'));
  configureSttEnv(lib.env);
  out.dictatePlain = await within('the Dictate bundle', attempt(async () => { let device = ''; const m = await createWhisperLoader(lib.pipeline)({ onSelected: (d) => { device = d; } }); return { model: m, device }; }));

  // Mako's own read aloud. The tiny model can't speak, so the read ends in an error after it loaded.
  let before = window.plantedDevices;
  out.read = [];
  window.ccTTS.onStatus((e) => out.read.push(`${e.state}: ${e.detail || ''}`));
  await within('read aloud', window.ccTTS.speak('Hello there.'));
  out.readAskedCard = window.plantedDevices - before;
  before = window.plantedDevices;
  asked.length = 0;
  for (const key of await caches.keys()) await caches.delete(key); // the files the steps above kept
  // Mako's own Whisper, through Video Scout's door: it needs no microphone.
  out.dictate = [];
  await within('Dictate', window.ccSTT.transcribeVideoPcm(new Uint8Array(32000), (line) => out.dictate.push(line)));
  out.dictateAskedCard = window.plantedDevices - before;
  out.dictateFiles = asked.filter((f) => /quantized\.onnx$/.test(f)).sort();
  return out;
}

const report = (o) => { process.stdout.write(`${JSON.stringify({ ...o, profile: PROFILE })}\n`); app.exit(0); };
setTimeout(() => report({ ok: false, fatal: `timed out: ${step}` }), 100000);
let step = 'starting';
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const hosts = [];
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (d, cb) => { hosts.push(d.url); cb({ cancel: true }); });
  win.webContents.on('console-message', (e) => process.stderr.write(`[page] ${e.message}\n`));
  step = 'planting the graphics card';
  await win.loadURL('about:blank'); // the debugger answers only once a page's process runs
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Page.enable');
  await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `(${plantCard})()` });
  step = 'loading the page';
  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  step = 'running in the page';
  const result = await win.webContents.executeJavaScript(`(${scenario})(${JSON.stringify(tinyModel())})`, true);
  report({ ok: true, ...result, hosts });
}).catch((e) => report({ ok: false, fatal: String((e && e.stack) || e) }));
