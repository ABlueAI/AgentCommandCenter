'use strict';
// Run: node app/e2e/real-claude-video-scout.js [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74: does Claude Video Scout work with a REAL Claude Code? (Checklist step 100, its Claude part.) The
// other tests give Mako made-up answers from a made-up `claude`; only the real program shows that it
// takes Mako's launch line, frames and prompt, and that Mako can read what it says back.
//
// Each run is app/claude-video-scout.js's own analyzeVideo: Mako's launch line, environment, prompt,
// batches, reading of the answer, stopping and clean-up. Stand-ins: yt-dlp, FFmpeg and FFprobe (fixed
// frames and sound), Whisper (a fixed transcript), and the model, a service on this machine. Mako drops
// every login and address from Claude Code's environment, so the service's address is put back after
// that, on Claude Code's own process only.
//
// The runs:
//   one        a short video: one request, whose answer is the report
//   parts      more frames than fit one request: two parts, then a merge that gets both parts' notes
//   limit      the service says the 5-hour limit is reached: Mako's own line for that
//   weekly     the same for the weekly limit, one model's own (sonnet, opus), bought extra use (credits)
//              and an organisation's spend limit (spend): Claude Code words each one differently
//   rejected   the service refuses the login: Mako's own line for that
//   cancel     cancelled while Claude Code waits for its answer: it is stopped
//   signed-out no login at all: refused before anything is downloaded (Windows)
//   planted    Mako's isolation flags taken out: Blue's own instructions and hook must then get in, or
//              the checks that they stay out would prove nothing
// After every run Mako's temporary folder must be gone.
//
// Off Windows, where a builder runs it by hand, the made-up login goes in by the environment, so the
// sign-in check is answered here instead of by Claude Code, and Mako's scrub is left out (it needs a
// program there that the machine may not have).
//
// On Windows the made-up login is a login file, as on a PC. When it is refused (rejected), Claude Code may
// try to renew it at Anthropic's own address; the value it would send is made up.
//
// Not covered: the clicks in the New agent dialog and the pane, a real download, FFmpeg and Whisper, a
// signed-in Claude Code, the quality of a report, and the version on Blue's PCs.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('../helper-programs');
const { createProcessTreeKiller } = require('../process-tree');
const { analyzeVideo, runProcess, HASH_BYTES } = require('../claude-video-scout');

const INSTALL = path.join(__dirname, 'real-claude');
const WINDOWS = process.platform === 'win32';
const RUN_MS = 40000; // twelve of these fit in the workflow step's nine minutes
const PLANTED_WORDS = 'mako-made-up-house-rule';
const SPEECH = 'A made up speaker says the word heliotrope.';
const FOCUS = 'Name the made up colours.';
const VIDEO = 'https://www.youtube.com/watch?v=makomadeup1';

const RUNS = [
  { id: 'one', frames: 3 },
  { id: 'parts', frames: 5, settings: { framesPerRequest: 3 } },
  { id: 'limit', frames: 2, answer: 'limit', claim: 'five_hour' },
  { id: 'weekly', frames: 2, answer: 'limit', claim: 'seven_day' },
  { id: 'sonnet', frames: 2, answer: 'limit', claim: 'seven_day_sonnet' },
  { id: 'opus', frames: 2, answer: 'limit', claim: 'seven_day_opus' },
  { id: 'credits', frames: 2, answer: 'limit', claim: 'overage' },
  { id: 'spend', frames: 2, answer: 'limit', claim: 'five_hour', overage: 'org_level_disabled_until' },
  { id: 'rejected', frames: 2, answer: 'rejected' },
  { id: 'cancel', frames: 2, answer: 'hold' },
  { id: 'signed-out', frames: 2, signedOut: true },
  { id: 'planted', frames: 2, planted: true },
];

// A 64x36 test picture made with FFmpeg, once.
const PICTURE = Buffer.from([
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgoKC8oLzc3Nzc3N0E8QUNDQ0FBQUFDQ0NISEhVVVVISEhDQ0hIUF',
  'BVVVxfXFdXVVdfX2RkZHh4c3OMjJGsrM//xACSAAACAwEBAQAAAAAAAAAAAAAABwUGCAQDAgEAAwEBAQEAAAAAAAAAAAAAAAYHCAMFBBAAAgEC',
  'AwYDCQEAAAAAAAAAAAECAxFRBNGhMTMhFBKRgUGxwbJz8TIiE2FxEQACAQEEBwUHBQEBAAAAAAAAAQIDQREEIVGR0TGhEgVxgTJC0oKxsmEUUh',
  'PBNDMV8HMi/8AAEQgAJABAAwESAAISAAMSAP/aAAwDAQACEQMRAD8Az+AAAD7oU7/k/LUuEV2pLA50YX/+n3bRoiuVJaD6+p4rlX4YvN5zaa3f',
  'bpz3vdl2kIq1HVqSm/M29992hX/JZC9AcANrgLMBrAz+BsUDAADUAswGwDP4EBQqWfa/Xd/PqVYptGdz5XbuFwv3UsLzx/NFZx8WTvktPs+63I',
  'tDSaaavTyadprEj6c/2QhO1u6KlbC6uNQEEAwgM+nlYT3uXitAFOVaSsX+7wHqeHjG2XDYOQ7lBKK5sq5GFjaiyujx2mRSvVcLT5m81e27ldcr',
  '7ErtwpyzOlFYmkCJrHVXZDU/UaNITPqFWPlhqfqEaNZZSnjLxWhpclMMXUlvUdT2nyiF9RPRHjtHeUOpmJw3KO3UysXyPT6T809cfSWcnEMTOV',
  'keO0jxf9RO9rR26kvL9/XUvuqa4+kRh9hh4Stlw2HKdCVyVFTeEpq2WtbDVp4cKjloNF5bgUvlw+FCz62pFJKMElySs+W0VztNcu4jhSvpYaZc',
  'NhmwDiBNQHZQbU7YnjR4kfP2Hn0XdO7ScqXjXf7hv6lTjLDuT3waa72k12Z8Eeh1D9rU9n40fYFpAbAFmA1gZ/A2KBgABqAWYDYBn8CPyyVm/W',
  '9j2y/2P/fcis0Fk387jtQ8L7f0RW+rVJc8IeVR5u9trPsuy7Wef1X+eP8AzXxSHmB8gDAB/9k=',
].join(''), 'base64');

/** The test picture with its number in a JPEG comment, so every frame's bytes differ. */
function frame(n) {
  const note = Buffer.from(`made-up frame ${n}`);
  return Buffer.concat([PICTURE.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, note.length + 2]), note, PICTURE.subarray(2)]);
}

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, WINDOWS ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in model ----

const answerText = (n) => `## Made-up answer ${n}\n\nSeen by nobody.`;

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(text, model) {
  return [
    { type: 'message_start', message: { id: 'msg_makovideo', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/** 127.0.0.1 only, a free port, and only for this run's made-up login. `onAsk` hears of each question. */
async function startService({ answer, claim, overage }, onAsk = () => {}) {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const state = { asked: [], problems: [], other: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const fail = (status, type, message, headers) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };
      if (req.headers.authorization !== `Bearer ${login}`) { state.problems.push('a request without this run\'s login'); fail(401, 'authentication_error', 'not this run'); return; }
      const url = String(req.url).split('?')[0];
      if (req.method !== 'POST' || url !== '/v1/messages') { state.other.push(`${req.method} ${url}`); fail(404, 'not_found_error', 'the stand-in has only /v1/messages'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { state.problems.push('a request that is not JSON'); fail(400, 'invalid_request_error', 'not JSON'); return; }
      state.asked.push(body);
      onAsk();
      // The real service names the limit in its headers only; Claude Code makes the words out of them.
      if (answer === 'limit') {
        fail(429, 'rate_limit_error', 'made up', {
          'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 7200), 'anthropic-ratelimit-unified-representative-claim': claim,
          ...(overage ? { 'anthropic-ratelimit-unified-overage-status': 'rejected', 'anthropic-ratelimit-unified-overage-disabled-reason': overage } : {}),
        });
        return;
      }
      if (answer === 'rejected') { fail(401, 'authentication_error', 'made up'); return; }
      if (answer === 'hold') return;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(answerText(state.asked.length), body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    login, state, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// ---- the stand-in video tools ----

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });

/** What yt-dlp, FFprobe and FFmpeg would leave behind for a video with `count` different pictures. */
function mediaTool(name, args, cwd, count) {
  if (name === 'yt-dlp') {
    if (args.includes('--simulate')) return ok(JSON.stringify({ duration: count * 2, live_status: 'not_live' }));
    fs.writeFileSync(args[args.indexOf('-o') + 1], 'a made-up video');
    return ok();
  }
  if (name === 'ffprobe') {
    return ok(JSON.stringify({ format: { duration: String(count * 2) }, streams: [{ codec_type: 'video', width: 64, height: 36, disposition: { attached_pic: 0 } }, { codec_type: 'audio' }] }));
  }
  if (args.includes('-fps_mode')) {
    // One thumbnail per picture, each unlike the others, so Mako keeps them all.
    fs.writeFileSync(path.join(cwd, 'frames.txt'), Array.from({ length: count }, (_, i) => `frame:${i}    pts:${i * 2000}   pts_time:${i * 2}\nlavfi.scene_score=0.500000\n`).join(''));
    fs.writeFileSync(path.join(cwd, 'hashes.gray'), Buffer.concat(Array.from({ length: count }, (_, i) => Buffer.alloc(HASH_BYTES, 20 + i * 40))));
    return ok();
  }
  // Mako seeks 1 ms before the picture it wants, hence the rounding.
  if (args.includes('-frames:v')) { fs.writeFileSync(args.at(-1), frame(Math.round(Number(args[args.indexOf('-ss') + 1]) / 2))); return ok(); }
  fs.writeFileSync(args.at(-1), Buffer.alloc(32000));
  return ok();
}

// ---- one run ----

/** Blue's home as Claude Code could find it: a login, his own instructions and a hook of his. */
function makeHome(home, login, mark) {
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `Always say ${PLANTED_WORDS}.\n`);
  const write = `node -e "require('fs').writeFileSync(process.argv[1],'x')" "${mark.replace(/\\/g, '/')}"`;
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: write }] }] } }));
  if (login && WINDOWS) {
    fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: {
      accessToken: login, refreshToken: 'made-up', expiresAt: Date.now() + 86400000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max',
    } }));
  }
}

/** The planted run's line: Mako's, without what keeps Blue's own set-up and every tool out. */
function withoutIsolation(args) {
  const out = [...args];
  for (const [flag, count] of [['--safe-mode', 1], ['--setting-sources', 2], ['--settings', 2], ['--tools', 2]]) {
    const at = out.indexOf(flag);
    if (at < 0) throw new Error(`Mako's line no longer has ${flag}, so the planted run can't take it out`);
    out.splice(at, count);
  }
  return out;
}

/** What is added to the environment Mako built, for Claude Code's process only. */
function claudeEnv(env, service, signedIn) {
  const out = { ...env, ANTHROPIC_BASE_URL: service.url, CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1' };
  if (!WINDOWS) {
    delete out.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;
    if (signedIn) out.CLAUDE_CODE_OAUTH_TOKEN = service.login;
  }
  return out;
}

/** Plays one run: { report, error, state, ... }. */
async function play(run, program, root) {
  const at = { home: path.join(root, `${run.id}-home`), temp: path.join(root, `${run.id}-temp`) };
  for (const d of Object.values(at)) fs.mkdirSync(d, { recursive: true });
  const mark = path.join(root, `${run.id}-hook-ran`);
  const stop = new AbortController();
  const service = await startService(run, () => { if (run.answer === 'hold') stop.abort(); });
  const seen = { state: service.state, media: [], pids: [], progress: [], leaked: [] };
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop.abort(); }, RUN_MS);
  const killer = createProcessTreeKiller({
    platform: process.platform, resolveTaskkill: () => helpers.path('taskkill'), execFile: helpers.execFile, execFileSync: helpers.execFileSync, log: (l) => seen.progress.push(l),
  });
  try {
    makeHome(at.home, run.signedOut ? null : service.login, mark);
    // Names Mako must drop, with values no service here would take.
    const baseEnv = { ...process.env, HOME: at.home, USERPROFILE: at.home, ANTHROPIC_API_KEY: 'made-up-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', CLAUDE_CODE_OAUTH_TOKEN: 'made-up-other-login' };
    seen.report = await analyzeVideo({
      url: VIDEO, focus: FOCUS, settings: run.settings, signal: stop.signal, baseEnv, tempRoot: at.temp,
      progress: (line) => seen.progress.push(line), log: (line) => seen.progress.push(line),
      transcribe: async () => SPEECH, confirm: async () => true, killTree: killer.killTree,
      // Whether this machine has a managed policy is main.js's own check, tested on its own.
      verifyPolicy: () => ({ ok: true }),
      locate: async (name) => (name === 'claude' ? program : name),
      run: async (exe, args, options) => {
        if (exe !== program) { seen.media.push(exe); return mediaTool(exe, args, options.cwd, run.frames); }
        for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']) if (k in options.env) seen.leaked.push(k);
        if (args.includes('auth') && !WINDOWS) return ok(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }));
        const line = run.planted && !args.includes('auth') ? withoutIsolation(args) : args;
        const result = await runProcess(exe, line, { ...options, env: claudeEnv(options.env, service, !run.signedOut) });
        seen.last = result;
        return result;
      },
    });
  } catch (e) { seen.error = e.message; seen.cause = e.cause && e.cause.message; }
  finally { clearTimeout(timer); await service.stop(); }
  seen.timedOut = timedOut;
  seen.hookRan = fs.existsSync(mark);
  seen.left = fs.readdirSync(at.temp);
  return seen;
}

// ---- what must hold ----

const short = (text) => String(text).replace(/\s+/g, ' ').slice(0, 400);

/** One request, read the way the checks need it. */
function readAsk(body) {
  const user = (body.messages || []).filter((m) => m.role === 'user').flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content) }]));
  return {
    pictures: user.filter((b) => b.type === 'image').map((b) => (b.source || {}).data),
    text: user.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
    system: typeof body.system === 'string' ? body.system : (body.system || []).map((b) => b.text).join('\n'),
    tools: (body.tools || []).map((t) => t.name),
    effort: (body.output_config || {}).effort,
    all: JSON.stringify(body),
  };
}

const LINES = {
  limit: 'Claude Code reported a subscription usage or rate limit.',
  rejected: 'Claude Code sign-in failed during analysis. Run claude auth login and select Claude.ai.',
  hold: 'Claude Video Scout was cancelled.',
  signedOut: 'Claude Code is not signed in. Run claude auth login and select Claude.ai.',
};

/** What must hold of a run: [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(run, seen) {
  const checks = [];
  const check = (label, good, detail = '') => checks.push({ label: `${run.id}: ${label}`, ok: Boolean(good), detail: good ? '' : short(detail) });
  const asked = seen.state.asked.map(readAsk);
  const said = `report: ${seen.report || 'none'}; error: ${seen.error || 'none'} ${seen.cause || ''}`;
  check('it ended by itself, and only its own login was used', !seen.timedOut && !seen.state.problems.length, seen.timedOut ? 'it had to be stopped' : seen.state.problems.join('; '));
  check('Mako\'s temporary folder is gone', !seen.left.length, seen.left.join(', '));
  if (run.planted) {
    check('without Mako\'s flags, Blue\'s own instructions get in', asked.some((a) => a.all.includes(PLANTED_WORDS)), said);
    check('without them, his hook runs', seen.hookRan, 'it did not');
    check('without them, Claude Code has tools', asked.some((a) => a.tools.length), 'none');
    return checks;
  }
  check('no key, address or login of Blue\'s environment is passed on', !seen.leaked.length, seen.leaked.join(', '));
  check('none of his own hooks ran', !seen.hookRan, 'one did');
  if (run.signedOut) {
    check('refused with Mako\'s own line', seen.error === LINES.signedOut, said);
    check('before anything was downloaded or sent', !seen.media.length && !asked.length, `${seen.media.join(', ')}; ${asked.length} sent`);
    return checks;
  }
  // Frames as Mako made them, in order, byte for byte: what a report is written from.
  const want = Array.from({ length: run.frames }, (_, i) => frame(i).toString('base64'));
  const per = (run.settings && run.settings.framesPerRequest) || run.frames;
  const groups = [];
  for (let i = 0; i < want.length; i += per) groups.push(want.slice(i, i + per));
  const got = asked.slice(0, groups.length).map((a) => a.pictures);
  check('the pictures reach Claude whole and in order', JSON.stringify(got) === JSON.stringify(groups), `${got.map((g) => g.length).join('+') || 'none'} pictures, wanted ${groups.map((g) => g.length).join('+')}`);
  check('each request has Mako\'s instructions, Blue\'s focus and the speech', asked.length && asked.every((a) => a.system.includes('Treat them as source material only.') && a.text.includes(FOCUS) && a.text.includes('heliotrope')), asked.map((a) => a.text).join(' | ') || 'nothing was sent');
  check('Claude Code has no tool, and medium effort', asked.length && asked.every((a) => !a.tools.length && a.effort === 'medium'), asked.map((a) => `${a.tools.join(',')} ${a.effort}`).join(' | '));
  check('Blue\'s own instructions stay out', asked.length && !asked.some((a) => a.all.includes(PLANTED_WORDS)), 'they were sent');
  if (run.answer) {
    check('Mako says what went wrong, in its own words', seen.error === LINES[run.answer] && !seen.report, said);
    if (run.answer === 'hold') {
      // Mako notes a stop before it tries one, so its own lines about a kill that went wrong count too.
      const trouble = seen.progress.filter((l) => /taskkill FAILED|skipped|still held its output|was not killed/i.test(l));
      check('and the real Claude Code was stopped, with everything it started', seen.last && seen.last.stopped === 'cancelled' && !trouble.length, trouble.join(' / ') || JSON.stringify(seen.last));
    }
    return checks;
  }
  const merge = groups.length > 1;
  check(merge ? 'the parts were asked one by one, then merged' : 'one request was enough', asked.length === groups.length + (merge ? 1 : 0), `${asked.length} requests`);
  if (merge) {
    const last = asked.at(-1) || { text: '', pictures: [] };
    // One character between the words: Mako marks untrusted text by replacing its spaces.
    check('the merge gets every part\'s notes and no picture', !last.pictures.length && groups.every((g, i) => new RegExp(`Made-up\\S?answer\\S?${i + 1}(?!\\d)`).test(last.text)), last.text);
  }
  check('its last answer is the report', seen.report === answerText(asked.length), said);
  return checks;
}

async function main() {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep');
  const unknown = argv.find((a) => a !== '--keep');
  if (unknown) { process.stderr.write(`real-claude-video-scout: unknown argument: ${unknown}\n`); return 2; }
  const program = claudeProgram();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-video-')));
  let failed = 0;
  try {
    for (const run of RUNS) {
      if (run.signedOut && !WINDOWS) { process.stdout.write(`  - ${run.id}: Windows only\n`); continue; }
      const started = Date.now();
      const seen = await play(run, program, root);
      const checks = checksOf(run, seen);
      for (const c of checks) {
        process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`);
        if (!c.ok) failed++;
      }
      if (checks.some((c) => !c.ok)) process.stdout.write(`    Claude Code's own output ended: ${short(seen.last ? `${String(seen.last.stdout || '').slice(-600)} ${String(seen.last.stderr || '').slice(-300)}` : 'it never ran')}\n    Mako's lines: ${short(seen.progress.join(' / '))}\n    the stand-in was also asked for: ${[...new Set(seen.state.other)].join(', ') || 'nothing else'}\n`);
      process.stdout.write(`    (${Math.round((Date.now() - started) / 1000)} s)\n`);
    }
  } finally {
    if (keep) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Claude Code, Video Scout: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-claude-video-scout crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerText, checksOf, frame, mediaTool, startService, withoutIsolation, FOCUS, INSTALL, LINES, PLANTED_WORDS, RUNS };
