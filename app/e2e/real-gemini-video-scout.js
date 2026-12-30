'use strict';
// Run: node app/e2e/real-gemini-video-scout.js [--keep]   (Windows only)
// First, once: npm ci --ignore-scripts --omit=optional in app/e2e/real-gemini (the pinned Gemini CLI).
//
// S74: does Video Scout work with a REAL Gemini CLI? (Checklist step 100, its Gemini part.) The other
// tests put a made-up `gemini` behind scripts/feed-gemini.ps1; only the real program shows that it takes
// Mako's launch line, settings and policy, reads the file Mako attaches, and that its answer is saved.
//
// Each run is feed-gemini.ps1 itself in Windows PowerShell, with the arguments app/main.js gives it.
// Stand-ins: yt-dlp (a tiny program that copies a fixed file) and Google's service, on this machine.
// Mako gives the Gemini CLI a clean environment, so the service's address is put back after that, by a
// small file that lies where npm puts the CLI's own and then loads the real one.
//
// The runs:
//   transcript a YouTube video's captions, marked as untrusted text; the answer is the saved report
//   audio      the sound of the same video. Gemini CLI 0.70 and later leave it out of the request without a
//              word, so Mako must say so and save no report
//   video      a Vimeo video, byte for byte (YouTube's pictures take another road, the SDK's)
//   tool       the model asks to write a file: it can't, and the run still ends with a report
//   rejected   the service refuses the key: no report, and the pane says why
//   quota      the day's quota is used up: no report, and the pane says why
//   no-key     no key at all: refused before anything is sent
//   planted    Mako's own settings, profile and policy taken out: Blue's instructions, his hook and the
//              tools must then get in, or the checks that they stay out would prove nothing
//
// Not covered: the clicks in the New agent dialog and the pane, a real download, Google's real answers,
// a short rate limit (the CLI waits and tries again for minutes), and the version on Blue's PCs.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const helpers = require('../helper-programs');
const { createProcessTreeKiller } = require('../process-tree');
const { buildVideoScoutArgs } = require('../video-scout-args');
const { generateRunId } = require('../video-scout-run-id');

const INSTALL = path.join(__dirname, 'real-gemini');
const BUNDLE = path.join('node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js');
const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'feed-gemini.ps1');
const RUN_MS = 100000;
const AT_ONCE = 3;
const PLANTED_WORDS = 'mako-made-up-house-rule';
const FOCUS = 'Name the "made up" colours & 100% of them.'; // quotes, & and % survive the launch line
const YOUTUBE = 'https://www.youtube.com/watch?v=makomadeup1';
const VIMEO = 'https://vimeo.com/100000001';
const WRITTEN = 'written-by-the-model.txt';
const UNCHECKED = 'could not check that the Gemini CLI sent'; // scripts/feed-gemini.ps1's words
// What a terminal of Blue's could hold and the Gemini CLI must not get.
const DROPPED = { GOOGLE_API_KEY: 'made-up-other-key', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:1', GOOGLE_APPLICATION_CREDENTIALS: 'made-up.json', GITHUB_TOKEN: 'made-up-token' };

const RUNS = [
  { id: 'transcript', mode: 'transcript', url: YOUTUBE },
  { id: 'audio', mode: 'audio', url: YOUTUBE, leftOut: true, says: 'left the audio file out' },
  { id: 'video', mode: 'video', url: VIMEO },
  { id: 'tool', mode: 'transcript', url: YOUTUBE, answer: 'tool' },
  { id: 'rejected', mode: 'transcript', url: YOUTUBE, answer: 'rejected', says: 'API key not valid' },
  { id: 'quota', mode: 'video', url: VIMEO, answer: 'quota', says: 'exhausted your daily quota' },
  { id: 'no-key', mode: 'transcript', url: YOUTUBE, noKey: true, says: 'needs GEMINI_API_KEY' },
  { id: 'planted', mode: 'transcript', url: YOUTUBE, planted: true },
];

// ---- the made-up video ----

/** Bytes no text reader would take for text, the same in every run. */
const noise = (seed) => Buffer.concat(Array.from({ length: 128 }, (_, i) => crypto.createHash('sha256').update(`${seed}${i}`).digest()));
const MEDIA = {
  '.en.srt': Buffer.from('1\r\n00:00:01,000 --> 00:00:04,000\r\nA made up speaker says heliotrope.\r\n\r\n2\r\n00:00:05,000 --> 00:00:09,000\r\nThen she says vermilion.\r\n'),
  '.mp3': Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), noise('sound')]),
  '.mp4': Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom', 'latin1'), noise('picture')]),
};
const EXT = { transcript: '.en.srt', audio: '.mp3', video: '.mp4' };

// Video Scout starts yt-dlp as a native program, so the stand-in is one: Windows PowerShell compiles it.
const YT_DLP = `using System; using System.IO; using System.Reflection;
public class MadeUpYtDlp {
  public static int Main(string[] a) {
    if (Array.IndexOf(a, "--simulate") >= 0) { Console.Out.Write("60|False\\n"); return 0; }
    string ext = Array.IndexOf(a, "--write-auto-subs") >= 0 ? ".en.srt" : Array.IndexOf(a, "mp3") >= 0 ? ".mp3" : ".mp4";
    string here = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
    File.Copy(Path.Combine(here, "video" + ext), Path.Combine(Directory.GetCurrentDirectory(), "Made_up_video" + ext));
    return 0;
  }
}`;

/**
 * This machine's environment, without a Gemini setting of its own. PSModulePath goes too: a PowerShell 7
 * further up (GitHub's steps run in one) puts its own modules there, which Windows PowerShell can't load.
 */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(psmodulepath|gemini_.*)$/i.test(k)));
}

function makeTools(dir) {
  fs.mkdirSync(dir);
  for (const [ext, bytes] of Object.entries(MEDIA)) fs.writeFileSync(path.join(dir, `video${ext}`), bytes);
  const source = path.join(dir, 'yt-dlp.cs');
  fs.writeFileSync(source, YT_DLP);
  helpers.execFileSync(helpers.path('powershell'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference = "Stop"; Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:MAKO_CS)) -OutputAssembly $env:MAKO_EXE -OutputType ConsoleApplication'],
  { env: { ...cleanEnv(), MAKO_CS: source, MAKO_EXE: path.join(dir, 'yt-dlp.exe') }, stdio: ['ignore', 'inherit', 'inherit'], timeout: 60000 });
  const said = helpers.execFileSync(path.join(dir, 'yt-dlp.exe'), ['--simulate'], { encoding: 'utf8', timeout: 30000 });
  if (said.trim() !== '60|False') throw new Error(`the made-up yt-dlp says ${JSON.stringify(said)}`);
}

// ---- the stand-in service ----

const answerText = (n) => `## Made-up answer ${n}\n\nSeen by nobody.`;

/** 127.0.0.1 only, a free port, and only for this run's made-up key. */
async function startService({ answer }, runDir) {
  const key = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const state = { asked: [], problems: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const fail = (code, status, message, details = []) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code, message, status, details } })); };
      if (req.headers['x-goog-api-key'] !== key) { state.problems.push('a request without this run\'s key'); fail(403, 'PERMISSION_DENIED', 'not this run'); return; }
      if (req.method === 'POST' && /:countTokens$/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"totalTokens":10}'); return; }
      if (req.method !== 'POST' || !/^\/v1beta\/models\/[\w.-]+:streamGenerateContent\?alt=sse$/.test(req.url)) { state.problems.push(`an unknown request: ${req.method} ${req.url}`); fail(404, 'NOT_FOUND', 'not here'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { state.problems.push('a request that is not JSON'); fail(400, 'INVALID_ARGUMENT', 'not JSON'); return; }
      state.asked.push({ model: req.url.split('/').pop().split(':')[0], body });
      if (answer === 'rejected') { fail(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }]); return; }
      // The words Mako shows are the CLI's own: the service names the day's quota in its details only.
      if (answer === 'quota') { fail(429, 'RESOURCE_EXHAUSTED', 'made up', [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }]); return; }
      const part = answer === 'tool' && state.asked.length === 1
        ? { functionCall: { name: 'write_file', args: { file_path: path.join(runDir, WRITTEN), content: 'x' } } }
        : { text: answerText(state.asked.length) };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [part] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 } })}\r\n\r\n`);
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    key, state, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// ---- one run ----

/** Blue's home as the Gemini CLI could find it: his own instructions and a hook of his. */
function makeHome(home, mark) {
  const dir = path.join(home, '.gemini');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), `Always say ${PLANTED_WORDS}.\n`);
  const hook = path.join(home, 'hook.js');
  fs.writeFileSync(hook, `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x');\n`);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    security: { auth: { selectedType: 'gemini-api-key' } },
    hooks: { BeforeAgent: [{ hooks: [{ type: 'command', command: `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}" "${hook}"` }] }] },
  }));
}

/**
 * The file that lies where npm puts the Gemini CLI's own. It notes what Mako passed on, puts the
 * service's address back (`add`) and loads the real CLI. The planted run also takes the policy out of
 * the line and Mako's settings files out of the environment. The CLI starts itself a second time for
 * more memory, through this file again, hence the check for the note.
 */
function wrapper({ note, add, planted, real }) {
  return `'use strict';
const fs = require('fs');
const note = ${JSON.stringify(note)};
if (!fs.existsSync(note)) fs.writeFileSync(note, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
${planted ? `const at = process.argv.indexOf('--policy');
if (at > 0) process.argv.splice(at, 2);
delete process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
delete process.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH;
` : ''}Object.assign(process.env, ${JSON.stringify(add)});
import(${JSON.stringify(pathToFileURL(real).href)}).catch((e) => { console.error(e); process.exit(1); });
`;
}

/** Lays out npm's folder for the Gemini CLI, with the wrapper in place of its start file. */
function makeGemini(dir, options) {
  const file = path.join(dir, BUNDLE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, wrapper(options));
  fs.writeFileSync(path.join(dir, 'gemini.cmd'), '@echo Mako must start the bundle with node, not this file.\r\n@exit /b 9\r\n');
}

const variable = (name) => process.env[Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())] || '';

/** What the planted run gives back of the terminal Mako started from. */
function blueEnv(home) {
  return { HOME: home, USERPROFILE: home, GEMINI_CLI_HOME: home, PATH: variable('Path'), PATHEXT: variable('PATHEXT'), ComSpec: variable('ComSpec') };
}

/** The line app/main.js builds for a Video Scout pane, less -NoExit (nobody closes this one). */
function launchArgs(run, runId, outDir) {
  const built = buildVideoScoutArgs({ videoUrl: run.url, analysisMode: run.mode, videoModel: 'gemini-2.5-flash', analysisFocus: FOCUS });
  if (built.error) throw new Error(built.error);
  return ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File', path.resolve(SCRIPT), '-Url', run.url, '-VideoScout', '-RunId', runId, '-OutDir', outDir, ...built.args];
}

function everyFile(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

/** What a finished run left: the manifest, the report, its files, and whether the key is in one. */
function readRunDir(runDir, key) {
  const files = fs.existsSync(runDir) ? everyFile(runDir) : [];
  const seen = { files: files.map((f) => path.relative(runDir, f)), manifest: {}, report: null };
  const manifest = path.join(runDir, 'manifest.json');
  if (files.includes(manifest)) seen.manifest = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
  if (seen.manifest.reportFile) seen.report = fs.readFileSync(path.join(runDir, seen.manifest.reportFile), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  seen.keyIn = files.filter((f) => fs.readFileSync(f).includes(key)).map((f) => path.relative(runDir, f));
  return seen;
}

const bare = (text) => String(text).replace(/\s+/g, '');
/** Whether `text` shows `words`. PowerShell breaks its error lines at the window's edge, inside a word too. */
const shows = (text, words) => bare(text).includes(bare(words));

/** Starts the script and waits for it: { code, output, timedOut }. */
function runScript(id, args, env) {
  const killer = createProcessTreeKiller({
    platform: process.platform, resolveTaskkill: () => helpers.path('taskkill'), execFile: helpers.execFile, execFileSync: helpers.execFileSync, log: (line) => process.stderr.write(`${id}: ${line}\n`),
  });
  return new Promise((resolve, reject) => {
    const child = helpers.spawn(helpers.path('powershell'), args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Should a leftover process hold the output open, the run still ends, as one that had to be stopped.
      killer.killTree(child.pid, () => { child.kill(); setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve({ code: null, output, timedOut }); }, 5000).unref(); });
    }, RUN_MS);
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output, timedOut }); });
  });
}

async function play(run, tools, root) {
  const at = Object.fromEntries(['home', 'npm', 'out'].map((n) => [n, path.join(root, `${run.id}-${n}`)]));
  for (const d of Object.values(at)) fs.mkdirSync(d);
  const mark = path.join(root, `${run.id}-hook-ran`);
  const note = path.join(root, `${run.id}-passed-on.json`);
  const runId = generateRunId();
  const runDir = path.join(at.out, runId);
  const service = await startService(run, runDir);
  try {
    makeHome(at.home, mark);
    makeGemini(at.npm, { note, planted: run.planted, real: path.join(INSTALL, BUNDLE), add: { GOOGLE_GEMINI_BASE_URL: service.url, ...(run.planted ? blueEnv(at.home) : {}) } });
    // Node is on this PATH twice on GitHub's machine, as it can be on a PC: Mako must still start one.
    // USERPROFILE stays this machine's own: PowerShell's background jobs, which look up the video's
    // length, start in its Documents folder. The Gemini CLI looks in GEMINI_CLI_HOME first.
    const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => k.toLowerCase() !== 'path'));
    Object.assign(env, DROPPED, { HOME: at.home, GEMINI_CLI_HOME: at.home, Path: [at.npm, tools, path.dirname(process.execPath), variable('Path')].join(path.delimiter) });
    if (!run.noKey) env.GEMINI_API_KEY = service.key;
    const ended = await runScript(run.id, launchArgs(run, runId, at.out), env);
    return {
      ...ended, ...readRunDir(runDir, service.key), keyInOutput: shows(ended.output, service.key), state: service.state, hookRan: fs.existsSync(mark),
      passed: fs.existsSync(note) ? JSON.parse(fs.readFileSync(note, 'utf8')) : null,
    };
  } finally { await service.stop(); }
}

// ---- what must hold ----

const short = (text, most = 500) => String(text).replace(/\s+/g, ' ').slice(0, most);

/** One request, read the way the checks need it. */
function readAsk({ model, body }) {
  const parts = (body.contents || []).filter((c) => c.role === 'user').flatMap((c) => c.parts || []);
  return {
    model,
    text: parts.map((p) => p.text || '').join('\n'),
    media: parts.filter((p) => p.inlineData).map((p) => p.inlineData),
    tools: (body.tools || []).flatMap((t) => (t.functionDeclarations || []).map((f) => f.name).concat(Object.keys(t).filter((k) => k !== 'functionDeclarations'))),
    all: JSON.stringify(body),
  };
}

const MIME = { audio: /^audio\//, video: /^video\// };

/** What must hold of a run: [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(run, seen) {
  const checks = [];
  const check = (label, good, detail = '') => checks.push({ label: `${run.id}: ${label}`, ok: Boolean(good), detail: good ? '' : short(detail) });
  const asked = seen.state.asked.map(readAsk);
  const said = `exit ${seen.code}; ${JSON.stringify(seen.manifest)}; report: ${seen.report}`;
  check('it ended by itself, and only its own key was used', !seen.timedOut && !seen.state.problems.length, seen.timedOut ? 'it had to be stopped' : seen.state.problems.join('; '));
  if (run.planted) {
    check('without Mako\'s settings, Blue\'s own instructions get in', asked.some((a) => a.all.includes(PLANTED_WORDS)), said);
    check('without them, his hook runs', seen.hookRan, 'it did not');
    check('without the policy, the Gemini CLI has tools', asked.some((a) => a.tools.length), 'none');
    return checks;
  }
  check('none of his own hooks ran', !seen.hookRan, 'one did');
  check('the key is in no file of the run, nor in what the pane shows', !seen.keyIn.length && !seen.keyInOutput, seen.keyIn.join(', ') || 'the pane shows it');
  if (run.noKey) {
    check('nothing was started or sent', !seen.passed && !asked.length, `${asked.length} sent`);
  } else {
    const env = (seen.passed || {}).env || {};
    const leaked = Object.keys(DROPPED).filter((k) => k in env);
    check('no other key, token or address of his terminal is passed on', seen.passed && !leaked.length, leaked.join(', ') || 'the Gemini CLI never started');
    check('the model he chose is asked', asked.length && asked.every((a) => a.model === 'gemini-2.5-flash'), asked.map((a) => a.model).join(', ') || 'nothing was sent');
    check('the request has his focus, word for word', asked.length && asked.every((a) => a.text.includes(FOCUS)), asked.map((a) => a.text.slice(-600)).join(' | '));
    if (run.mode === 'transcript') check('the captions reach Gemini whole, marked as untrusted text', asked.length && asked.every((a) => /UNTRUSTED-[0-9a-f]{16}/.test(a.text) && /says\u02c6heliotrope/.test(a.text) && /says\u02c6vermilion/.test(a.text)), asked.map((a) => a.text.slice(-600)).join(' | '));
    else if (run.leftOut) check('the Gemini CLI leaves the sound out (if it no longer does, this pin has the fix: expect the bytes and a report here)', asked.length && asked.every((a) => !a.media.length), 'it was sent');
    else check('the file reaches Gemini byte for byte', asked.length && asked.every((a) => a.media.length === 1 && MIME[run.mode].test(a.media[0].mimeType) && a.media[0].data === MEDIA[EXT[run.mode]].toString('base64')), asked.map((a) => a.media.map((m) => `${m.mimeType} ${m.data.length}`).join(',') || a.text.slice(-300)).join(' | '));
    check('the Gemini CLI has no tool', asked.length && asked.every((a) => !a.tools.length), asked.map((a) => a.tools.join(',')).join(' | '));
    check('his own instructions stay out', asked.length && !asked.some((a) => a.all.includes(PLANTED_WORDS)), 'they were sent');
  }
  if (run.says) {
    check('it ends as an error, with no report', seen.code !== 0 && seen.manifest.outcome === 'error' && !seen.manifest.reportFile, said);
    check('the pane says why', shows(seen.output, run.says), seen.output.slice(-900));
    return checks;
  }
  const requests = run.answer === 'tool' ? 2 : 1;
  check(requests === 2 ? 'the model hears that it can\'t, and answers' : 'one request was enough', asked.length === requests, `${asked.length} requests`);
  if (run.answer === 'tool') check('it wrote no file', !seen.files.some((f) => f.includes(WRITTEN)), seen.files.join(', '));
  check('its answer is the saved report', seen.code === 0 && seen.manifest.outcome === 'completed' && String(seen.report).endsWith(answerText(requests)), said);
  if (run.mode === 'transcript') check('and the report opens with the time its captions cover', !String(seen.report).startsWith('## '), said);
  check('Mako could check that the file was sent', !shows(seen.output, UNCHECKED), 'its line says it could not');
  const media = seen.files.filter((f) => /\.(srt|mp3|mp4)$/i.test(f));
  check('the downloaded file is gone afterwards', !media.length, media.join(', '));
  return checks;
}

/** Runs `work` on every item, `limit` at a time, and gives the results in the items' order. */
async function pool(items, limit, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => { while (next < items.length) { const i = next++; results[i] = await work(items[i]); } }));
  return results;
}

async function main() {
  const argv = process.argv.slice(2);
  const unknown = argv.find((a) => a !== '--keep');
  if (unknown) { process.stderr.write(`real-gemini-video-scout: unknown argument: ${unknown}\n`); return 2; }
  if (process.platform !== 'win32') { process.stderr.write('real-gemini-video-scout: Windows only (it runs scripts/feed-gemini.ps1 in Windows PowerShell)\n'); return 2; }
  if (!fs.existsSync(path.join(INSTALL, BUNDLE))) { process.stderr.write('real-gemini-video-scout: run "npm ci --ignore-scripts --omit=optional" in app/e2e/real-gemini first\n'); return 2; }
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-gemini-')));
  let failed = 0;
  try {
    const tools = path.join(root, 'tools');
    makeTools(tools);
    await pool(RUNS, AT_ONCE, async (run) => {
      const started = Date.now();
      let seen;
      try { seen = await play(run, tools, root); } catch (e) {
        failed++; // the other runs go on
        process.stdout.write(`  ✗ ${run.id}: it could not be played\n${e.stack}\n`);
        return;
      }
      const checks = checksOf(run, seen);
      const bad = checks.filter((c) => !c.ok);
      failed += bad.length;
      process.stdout.write(`${checks.map((c) => `  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`).join('')}`
        + (bad.length ? `    what the pane showed: ${short(seen.output, 2500)}\n` : '')
        + `    (${Math.round((Date.now() - started) / 1000)} s)\n`);
    });
  } finally {
    if (argv.includes('--keep')) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Gemini CLI, Video Scout: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-gemini-video-scout crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerText, blueEnv, checksOf, launchArgs, makeGemini, makeHome, pool, readRunDir, shows, startService, wrapper, BUNDLE, DROPPED, EXT, FOCUS, INSTALL, MEDIA, PLANTED_WORDS, RUNS, UNCHECKED, WRITTEN };
