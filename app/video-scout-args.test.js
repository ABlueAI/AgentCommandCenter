'use strict';
// Run: node app/video-scout-args.test.js
//
// Plain Node.js — no test framework, no build step (matches app/renderer/pty-parser.test.js).
// Exit 0 = all pass. Exit 1 = at least one failure.

const {
  VALID_VIDEO_MODELS,
  VALID_MEDIA_RESOLUTIONS,
  VALID_ANALYSIS_MODES,
  DEFAULT_VIDEO_MODEL,
  DEFAULT_MEDIA_RESOLUTION,
  DEFAULT_ANALYSIS_MODE,
  YOUTUBE_HOSTS,
  MAX_OFFSET_SECONDS,
  MIN_MULTI_SLICES,
  MAX_SLICES,
  AGGREGATE_SLICE_CAP_SECONDS,
  MAX_SLICE_RANGES_JSON_UNITS,
  isValidOffset,
  predictVideoRoute,
  buildVideoScoutArgs,
} = require('./video-scout-args');

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    process.stdout.write(`  ✓ ${label}\n`);
    passed++;
  } else {
    process.stderr.write(`  ✗ FAIL: ${label}\n`);
    failed++;
  }
}

// --- accept: non-default valid values are pushed as flags -------------------------
{
  const { args, notes } = buildVideoScoutArgs({ videoModel: 'gemini-2.5-pro', mediaResolution: 'HIGH' });
  assert(args.includes('-Model') && args[args.indexOf('-Model') + 1] === 'gemini-2.5-pro',
    'accepts an allowlisted non-default videoModel and pushes -Model');
  assert(args.includes('-MediaResolution') && args[args.indexOf('-MediaResolution') + 1] === 'HIGH',
    'accepts an allowlisted non-default mediaResolution and pushes -MediaResolution');
  assert(notes.some(n => /sent as -Model/.test(n)), 'notes describe videoModel as sent');
  assert(notes.some(n => /sent as -MediaResolution/.test(n) && /ENFORCED on the SDK\/YouTube route/.test(n)),
    'notes describe mediaResolution as sent, with the route-dependent enforcement caveat');
}

// --- V4Q BINDING RULING: every validated model selection is serialized, Lite included -----------
// mediaResolution keeps its default-omission behavior (the script's default is unambiguous there),
// but videoModel must NOT be omitted: feed-gemini.ps1 resolves an OMITTED -Model on a sliced run to
// gemini-2.5-pro, so dropping an explicit Lite choice would run -- and bill -- Pro against the
// user's stated intent. Omitted-model defaulting is reserved for direct PowerShell/SDK callers.
{
  const { args, notes } = buildVideoScoutArgs({ videoModel: DEFAULT_VIDEO_MODEL, mediaResolution: DEFAULT_MEDIA_RESOLUTION });
  assert(args.join(' ') === `-Model ${DEFAULT_VIDEO_MODEL}`,
    'an explicit Flash-Lite selection is STILL serialized (never re-read downstream as "omitted")');
  assert(notes.some(n => /videoModel="gemini-2.5-flash-lite" sent as -Model/.test(n)),
    'notes record that the explicit model was sent');
  assert(notes.some(n => /always serialized/.test(n)),
    'notes state why the app never relies on the script default for the model');
  assert(notes.some(n => /mediaResolution="MEDIUM" omitted/.test(n)), 'notes explain mediaResolution omission (unchanged)');
}

// Every allowlisted model round-trips explicitly, at every scope. This is the exact defect the
// ruling closes: an app-originated sliced run must never resolve to a model the user did not pick.
{
  for (const m of ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro']) {
    const { args } = buildVideoScoutArgs({ videoModel: m, mediaResolution: 'MEDIUM' });
    assert(args[args.indexOf('-Model') + 1] === m, `app-originated videoModel="${m}" is serialized exactly`);
  }
  const sliced = buildVideoScoutArgs({
    videoModel: 'gemini-2.5-flash-lite', mediaResolution: 'MEDIUM', analysisMode: 'video',
    videoUrl: 'https://www.youtube.com/watch?v=abc12345678',
    sliceRanges: [{ startOffset: 10, endOffset: 30 }, { startOffset: 60, endOffset: 90 }],
  });
  assert(sliced.args[sliced.args.indexOf('-Model') + 1] === 'gemini-2.5-flash-lite',
    'a SLICED app request still carries the explicit Lite choice (never silently upgraded to Pro)');
}

// Explicit invalid Video Scout model and resolution values refuse launch.
{
  const { args, notes, error } = buildVideoScoutArgs({ videoModel: 'gemini-3-ultra-secret', mediaResolution: 'ULTRA' });
  assert(typeof error === 'string' && error.length > 0, 'an invalid videoModel sets a launch-refusing error');
  assert(/Invalid video model/.test(error) && /Launch refused/.test(error), 'the error names the problem and says the launch is refused');
  assert(args.length === 0, 'a refused launch emits NO launchable argument set at all');
  assert(!args.includes('-Model'), 'the invalid model is never spliced into args');
  assert(notes.some(n => /videoModel=.*REJECTED/.test(n)), 'notes flag the rejected videoModel explicitly');
  assert(notes.some(n => /never silently downgraded/.test(n)), 'notes state that no silent downgrade happened');
}
{
  // mediaResolution is unchanged: dropped with a note, launch still proceeds.
  const { args, notes, error } = buildVideoScoutArgs({ videoModel: 'gemini-2.5-pro', mediaResolution: 'ULTRA' });
  assert(typeof error === 'string' && error.includes('resolution'), 'an invalid mediaResolution refuses the launch');
  assert(!args.includes('-MediaResolution'), 'rejects a mediaResolution outside VALID_MEDIA_RESOLUTIONS');
  assert(args.length === 0, 'a refused request returns no arguments');
  assert(notes.some(n => /mediaResolution.*REJECTED/.test(n)), 'notes flag the rejected mediaResolution explicitly');
}
{
  // The exact escalation the correction closes: an invalid model on a SLICED request must never be
  // able to reach PowerShell's omitted-model sliced-Pro default.
  const r = buildVideoScoutArgs({
    videoModel: 'gemini-3-ultra-secret', mediaResolution: 'MEDIUM', analysisMode: 'video',
    videoUrl: 'https://www.youtube.com/watch?v=abc12345678',
    sliceRanges: [{ startOffset: 10, endOffset: 30 }, { startOffset: 60, endOffset: 90 }],
  });
  assert(typeof r.error === 'string' && r.error.length > 0, 'invalid model + valid slices returns a visible error');
  assert(r.args.length === 0, 'invalid model + valid slices emits no launchable argument set');
  assert(!r.args.includes('-SliceRangesJson'), 'the slice payload is not emitted either — nothing launches');
  assert(!r.args.includes('-Model'), 'no -Model reaches PowerShell, so its omitted-model default is unreachable by this path');
}
{
  // Malformed / injection-shaped payloads refuse without interpolating anything unsafe.
  for (const bad of ['gemini-2.5-pro"; rm -rf /', 'gemini-2.5-pro `whoami`', '$(id)', 12345, {}, [], true]) {
    const r = buildVideoScoutArgs({ videoModel: bad, mediaResolution: 'MEDIUM' });
    assert(typeof r.error === 'string' && r.error.length > 0, `invalid videoModel ${JSON.stringify(String(bad))} refuses`);
    assert(r.args.length === 0, 'a refused launch emits no arguments');
    assert(!r.args.some(a => String(a).includes('rm -rf') || String(a).includes('whoami') || String(a).includes('$(')),
      'no model value is interpolated into an argument');
  }
  // A BigInt/cyclic value must not crash the refusal path itself.
  const cyclic = {}; cyclic.self = cyclic;
  const rc = buildVideoScoutArgs({ videoModel: cyclic, mediaResolution: 'MEDIUM' });
  assert(typeof rc.error === 'string' && rc.args.length === 0, 'a cyclic videoModel refuses without throwing');
}
{
  // A genuinely ABSENT model keeps the separately specified omitted-model behavior: no -Model, no
  // error, and PowerShell's own scope-based resolution applies.
  for (const absent of [undefined, null, '']) {
    const r = buildVideoScoutArgs({ videoModel: absent, mediaResolution: 'MEDIUM' });
    assert(!r.error, `an absent videoModel (${JSON.stringify(absent)}) is not an error`);
    assert(!r.args.includes('-Model'), 'an absent videoModel emits no -Model (omitted-model resolution applies downstream)');
  }
}

// --- reject: shell-metacharacter / injection-shaped values are dropped too ----------
{
  const { args, notes } = buildVideoScoutArgs({ videoModel: 'gemini-2.5-pro"; rm -rf /', mediaResolution: '$(whoami)' });
  assert(!args.includes('-Model'), 'rejects a videoModel containing shell metacharacters (not in allowlist)');
  assert(!args.includes('-MediaResolution'), 'rejects a mediaResolution containing shell metacharacters (not in allowlist)');
  assert(notes.every(n => !/sent as/.test(n)), 'no note claims either malicious value was sent');
}

// --- analysisMode: cheaper modes are sent explicitly as -Mode -----------------------
{
  const { args, notes } = buildVideoScoutArgs({ analysisMode: 'transcript' });
  assert(args.includes('-Mode') && args[args.indexOf('-Mode') + 1] === 'transcript',
    'accepts analysisMode=transcript and pushes -Mode transcript');
  assert(notes.some(n => /analysisMode="transcript" sent as -Mode/.test(n)),
    'notes describe transcript mode as sent');
}
{
  const { args } = buildVideoScoutArgs({ analysisMode: 'audio' });
  assert(args.includes('-Mode') && args[args.indexOf('-Mode') + 1] === 'audio',
    'accepts analysisMode=audio and pushes -Mode audio');
}

// --- analysisMode: 'video' matches the script's -VideoScout fallback, so it is omitted
{
  const { args, notes } = buildVideoScoutArgs({ analysisMode: DEFAULT_ANALYSIS_MODE });
  assert(!args.includes('-Mode'), 'omits -Mode when analysisMode matches the -VideoScout fallback (video)');
  assert(notes.some(n => /analysisMode="video" omitted/.test(n)), 'notes explain the video-mode omission');
}

// --- analysisMode: an EXPLICIT invalid value REFUSES the launch (fail-closed) -------
// This used to be a silent drop-to-default (the costliest 'video' fallback) — now it's a visible
// refusal: an explicitly supplied, nonempty analysisMode that isn't transcript/audio/video must
// never launch Video Scout.
{
  const { args, notes, error } = buildVideoScoutArgs({ analysisMode: 'video"; Remove-Item -Recurse /' });
  assert(typeof error === 'string' && /Allowed modes: transcript, audio, video/.test(error) && /refused/i.test(error),
    'REFUSES an injection-shaped analysisMode with a user-facing error naming the allowed modes');
  assert(!args.includes('-Mode'), 'rejects an analysisMode outside VALID_ANALYSIS_MODES — no -Mode arg pushed');
  assert(args.length === 0, 'no args at all are emitted on an invalid-mode refusal');
  assert(notes.some(n => /analysisMode=.*REJECTED/.test(n)), 'notes flag the rejected analysisMode explicitly');
  assert(notes.every(n => !/sent as -Mode/.test(n)), 'no note claims the malicious analysisMode was sent');
  assert(notes.every(n => !/^route=/.test(n)), 'no route note is emitted — refusal happens before route prediction');
}
{
  const { error } = buildVideoScoutArgs({ analysisMode: 'not-a-real-mode' });
  assert(typeof error === 'string', 'REFUSES a plain unrecognized string analysisMode');
}
// --- analysisMode: wrong TYPES (number/object) also REFUSE, not just bad strings ----
{
  const { args, error } = buildVideoScoutArgs({ analysisMode: 42 });
  assert(typeof error === 'string', 'REFUSES a numeric analysisMode');
  assert(!args.includes('-Mode'), 'no -Mode arg pushed for a numeric analysisMode');
}
{
  const { error } = buildVideoScoutArgs({ analysisMode: { mode: 'video' } });
  assert(typeof error === 'string', 'REFUSES an object analysisMode');
}
{
  const { error } = buildVideoScoutArgs({ analysisMode: ['video'] });
  assert(typeof error === 'string', 'REFUSES an array analysisMode');
}
{
  const { error } = buildVideoScoutArgs({ analysisMode: true });
  assert(typeof error === 'string', 'REFUSES a boolean analysisMode');
}

// --- analysisMode compatibility: null and '' are LEGACY, not invalid — same omitted/video
// fallback as omitting the field entirely, no error, no -Mode arg. (Omitted-field coverage
// already exists via `buildVideoScoutArgs({})`; these two prove null and '' specifically, since
// the fail-closed gate above must treat them as "not given," not as an invalid explicit value.)
{
  const { args, notes, error } = buildVideoScoutArgs({ analysisMode: null });
  assert(error === null, 'analysisMode=null produces no error (legacy fallback, not a refusal)');
  assert(!args.includes('-Mode'), 'analysisMode=null pushes no -Mode arg');
  assert(notes.every(n => !/REJECTED/.test(n)), 'analysisMode=null is never logged as rejected');
}
{
  const { args, notes, error } = buildVideoScoutArgs({ analysisMode: '' });
  assert(error === null, "analysisMode='' produces no error (legacy fallback, not a refusal)");
  assert(!args.includes('-Mode'), "analysisMode='' pushes no -Mode arg");
  assert(notes.every(n => !/REJECTED/.test(n)), "analysisMode='' is never logged as rejected");
}
{
  // Same compatibility guarantee holds when a range rides along: null/'' still resolve to the
  // video default, so a valid YouTube range is still accepted (mirrors the omitted-mode case).
  const YT_COMPAT = 'https://youtu.be/aqz-KE-bpKQ';
  const { error: errNull } = buildVideoScoutArgs({ videoUrl: YT_COMPAT, analysisMode: null, startOffset: 10, endOffset: 20 });
  assert(errNull === null, 'analysisMode=null + a valid YouTube range is accepted (video fallback)');
  const { error: errEmpty } = buildVideoScoutArgs({ videoUrl: YT_COMPAT, analysisMode: '', startOffset: 10, endOffset: 20 });
  assert(errEmpty === null, "analysisMode='' + a valid YouTube range is accepted (video fallback)");
}

// --- analysisMode crash-safety: the refusal path must never THROW, even for values on which
// JSON.stringify itself throws (BigInt, cyclic objects) — the fail-closed gate must not itself
// become an unhandled exception surfacing through the PTY. -------------------------------------
{
  let result;
  let threw = false;
  try {
    result = buildVideoScoutArgs({ analysisMode: 10n });
  } catch {
    threw = true;
  }
  assert(!threw, 'REFUSES a BigInt analysisMode without throwing (JSON.stringify(10n) itself throws)');
  assert(result && typeof result.error === 'string', 'a BigInt analysisMode still produces a visible error string');
  assert(result && !result.args.includes('-Mode'), 'no -Mode arg pushed for a BigInt analysisMode');
}
{
  const cyclic = { mode: 'video' };
  cyclic.self = cyclic; // JSON.stringify(cyclic) throws "Converting circular structure to JSON"
  let result;
  let threw = false;
  try {
    result = buildVideoScoutArgs({ analysisMode: cyclic });
  } catch {
    threw = true;
  }
  assert(!threw, 'REFUSES a cyclic-object analysisMode without throwing');
  assert(result && typeof result.error === 'string', 'a cyclic-object analysisMode still produces a visible error string');
  assert(result && !result.args.includes('-Mode'), 'no -Mode arg pushed for a cyclic-object analysisMode');
}

// --- analysisMode: an invalid mode plus an otherwise-valid range REFUSES, and emits no
// route note implying a route will run, and no offset args ---------------------------
{
  const { args, notes, error } = buildVideoScoutArgs({
    videoUrl: 'https://youtu.be/aqz-KE-bpKQ', analysisMode: 'not-a-real-mode', startOffset: 10, endOffset: 20,
  });
  assert(typeof error === 'string' && /Allowed modes/.test(error),
    'REFUSES an invalid mode even with an otherwise-valid YouTube range — the range is never reached');
  assert(!args.includes('-StartOffset') && !args.includes('-EndOffset'),
    'no offset args are pushed when the mode itself is invalid');
  assert(!args.includes('-Mode'), 'no -Mode arg pushed on the invalid-mode-plus-range refusal');
  assert(notes.every(n => !/^route=/.test(n)),
    'no route note (which would otherwise imply a Video/SDK or CLI route will run) is emitted');
  assert(notes.every(n => !/range sent/.test(n)), 'no note claims the range was sent');
}

// --- route prediction: YouTube + video → SDK, everything else → CLI -----------------
{
  assert(predictVideoRoute('https://www.youtube.com/watch?v=abc', 'video').route === 'sdk',
    'youtube.com + video mode predicts SDK');
  assert(predictVideoRoute('https://youtu.be/abc', 'video').route === 'sdk',
    'youtu.be + video mode predicts SDK');
  assert(predictVideoRoute('https://youtu.be/abc', undefined).route === 'sdk',
    'absent analysisMode falls back to video (script -VideoScout fallback) → SDK');
  assert(predictVideoRoute('https://vimeo.com/123', 'video').route === 'cli',
    'Vimeo predicts CLI (fileUri only ingests YouTube)');
  // Blue, 2026-12-05 ("Add it in 1.1"): X video posts take the same download + CLI-attach route.
  for (const url of ['https://x.com/someone/status/1234567890', 'https://twitter.com/someone/status/1234567890',
    'https://mobile.twitter.com/someone/status/1234567890']) {
    for (const mode of ['video', 'transcript', 'audio']) {
      assert(predictVideoRoute(url, mode).route === 'cli', `${new URL(url).hostname} in ${mode} mode predicts CLI`);
    }
  }
  {
    const x = 'https://x.com/someone/status/1234567890';
    const ranged = buildVideoScoutArgs({ videoUrl: x, analysisMode: 'video', startOffset: 0, endOffset: 30 });
    assert(/only works for YouTube URLs/.test(ranged.error || ''), 'a time range on an X post is refused (slices stay YouTube-only)');
    const sliced = buildVideoScoutArgs({ videoUrl: x, analysisMode: 'video', sliceRanges: [{ start: 0, end: 10 }, { start: 20, end: 30 }] });
    assert(typeof sliced.error === 'string' && sliced.error.length > 0, 'time slices on an X post are refused');
    const plain = buildVideoScoutArgs({ videoUrl: x, analysisMode: 'video' });
    assert(plain.error === null && plain.notes.some((n) => /^route=CLI/.test(n)), 'a plain X video run is accepted with a route=CLI note');
  }
  assert(predictVideoRoute('https://www.youtube.com/watch?v=abc', 'transcript').route === 'cli',
    'transcript mode predicts CLI even for YouTube');
  assert(predictVideoRoute('https://www.youtube.com/watch?v=abc', 'audio').route === 'cli',
    'audio mode predicts CLI even for YouTube');
  assert(predictVideoRoute('not a url', 'video').route === 'cli',
    'malformed URL predicts CLI');
  assert(predictVideoRoute('https://notyoutube.com/watch?v=abc', 'video').route === 'cli',
    'lookalike host predicts CLI');
  assert(YOUTUBE_HOSTS.has('youtube.com') && YOUTUBE_HOSTS.has('youtu.be') && YOUTUBE_HOSTS.has('m.youtube.com') && YOUTUBE_HOSTS.has('www.youtube.com'),
    'YOUTUBE_HOSTS matches the YouTube subset of main.js VIDEO_HOSTS');
}

// --- route note flows through buildVideoScoutArgs when videoUrl is present ----------
{
  const { notes } = buildVideoScoutArgs({ videoUrl: 'https://youtu.be/abc', analysisMode: 'video' });
  assert(notes.some(n => /^route=SDK/.test(n)), 'buildVideoScoutArgs emits a route=SDK note for a YouTube video run');
  const { notes: n2 } = buildVideoScoutArgs({ videoUrl: 'https://youtu.be/abc', analysisMode: 'transcript' });
  assert(n2.some(n => /^route=CLI/.test(n)), 'buildVideoScoutArgs emits a route=CLI note for a transcript run');
}

// A valid range now REQUIRES a YouTube videoUrl (offsets ride on the SDK/generateContent path,
// which only exists for YouTube) — a non-YouTube source refuses (see the CLI-route case below).
const YT = 'https://youtu.be/aqz-KE-bpKQ';

// --- offsets: valid range (YouTube, video mode) is sent as -StartOffset/-EndOffset --
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 120, endOffset: 240 });
  assert(error === null, 'a valid YouTube range produces no error (launch proceeds)');
  assert(args.includes('-StartOffset') && args[args.indexOf('-StartOffset') + 1] === '120',
    'accepts a valid range and pushes -StartOffset as a STRING (node-pty spawn expects string[] argv)');
  assert(args.includes('-EndOffset') && args[args.indexOf('-EndOffset') + 1] === '240',
    'pushes -EndOffset as a string too');
  assert(args.indexOf('-StartOffset') < args.indexOf('-EndOffset'), '-StartOffset precedes -EndOffset in argv order');
  assert(notes.some(n => /range sent: -StartOffset 120 -EndOffset 240/.test(n)), 'notes confirm the range was sent');
}

// --- offsets: absent analysisMode falls back to 'video' (script's own -VideoScout fallback), so a
// valid YouTube range is still accepted -- proves the mode-gate isn't bypassable by omitting mode.
{
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, startOffset: 10, endOffset: 20 });
  assert(error === null && args.includes('-StartOffset'), 'omitted analysisMode still resolves to video mode, so a valid range is accepted');
}
{
  // An EXPLICIT invalid analysisMode REFUSES outright (fail-closed) — it must NOT fall back to
  // the video default and accept the range. See the dedicated invalid-mode-plus-range block above.
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'not-a-real-mode', startOffset: 10, endOffset: 20 });
  assert(typeof error === 'string' && !args.includes('-StartOffset'),
    'invalid analysisMode refuses rather than falling back to video and accepting the range');
}

// --- offsets: REFUSED outside video mode (error set, no args) ------------------------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'transcript', startOffset: 10, endOffset: 20 });
  assert(typeof error === 'string' && /only valid in video mode/.test(error), 'REFUSES a range in transcript mode (error set, user-facing)');
  assert(!args.includes('-StartOffset') && !args.includes('-EndOffset'), 'no offset args pushed on the transcript-mode refusal');
  assert(notes.some(n => /REJECTED.*only applies in video mode/.test(n)), 'notes explain the mode-gate refusal');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'audio', startOffset: 10, endOffset: 20 });
  assert(typeof error === 'string' && /only valid in video mode/.test(error), 'REFUSES a range in audio mode too');
}

// --- offsets: NEW — a range on a non-YouTube (CLI-route) source is REFUSED -----------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: 'https://vimeo.com/12345', analysisMode: 'video', startOffset: 30, endOffset: 90 });
  assert(typeof error === 'string' && /only works for YouTube URLs/.test(error), 'REFUSES a range when the source routes to the CLI/download path (non-YouTube)');
  assert(!args.includes('-StartOffset'), 'no offset args pushed on the CLI-route refusal');
  assert(notes.some(n => /routes to the CLI\/download path/.test(n)), 'notes explain the CLI-route refusal');
}
{
  // Missing/unparseable URL also predicts CLI -> a range can't be honored -> refuse.
  const { error } = buildVideoScoutArgs({ analysisMode: 'video', startOffset: 30, endOffset: 90 });
  assert(typeof error === 'string' && /only works for YouTube URLs/.test(error), 'REFUSES a range when no usable (YouTube) URL is present');
}

// --- offsets: both-or-neither REFUSAL -------------------------------------------------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 10 });
  assert(typeof error === 'string' && /both a start and an end/.test(error), 'REFUSES a lone startOffset (error set)');
  assert(!args.includes('-StartOffset'), 'no offset args on the lone-start refusal');
  assert(notes.some(n => /both are required/.test(n)), 'notes explain the both-or-neither refusal');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', endOffset: 20 });
  assert(typeof error === 'string' && /both a start and an end/.test(error), 'REFUSES a lone endOffset (error set)');
}

// --- offsets: end must be strictly after start (REFUSAL) ------------------------------
{
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 100, endOffset: 50 });
  assert(typeof error === 'string' && /must be after start/.test(error), 'REFUSES end < start (error set)');
  assert(!args.includes('-StartOffset'), 'no offset args on the end<start refusal');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 100, endOffset: 100 });
  assert(typeof error === 'string' && /must be after start/.test(error), 'REFUSES end === start (strictly-after: a zero-length slice is invalid)');
}

// --- offsets: non-negative integers only, 0-86400 (REFUSAL; mirrors ValidateRange) ---
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: -5, endOffset: 20 });
  assert(typeof error === 'string' && /whole seconds/.test(error), 'REFUSES a negative startOffset (error set)');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 10.5, endOffset: 20 });
  assert(typeof error === 'string', 'REFUSES a non-integer (fractional) startOffset');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: '10', endOffset: 20 });
  assert(typeof error === 'string', 'REFUSES a startOffset sent as a string instead of a number (strict type check)');
}
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 0, endOffset: MAX_OFFSET_SECONDS + 1 });
  assert(typeof error === 'string', 'REFUSES an endOffset beyond MAX_OFFSET_SECONDS (86400s / 24h)');
}
{
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: 0, endOffset: MAX_OFFSET_SECONDS });
  assert(error === null && args.includes('-StartOffset'), 'accepts endOffset exactly at MAX_OFFSET_SECONDS (boundary is inclusive)');
}
{
  assert(isValidOffset(0) === true, 'isValidOffset(0) is valid (non-negative boundary)');
  assert(isValidOffset(-1) === false, 'isValidOffset(-1) is invalid');
  assert(isValidOffset(1.5) === false, 'isValidOffset(1.5) is invalid (not an integer)');
  assert(isValidOffset(MAX_OFFSET_SECONDS + 1) === false, 'isValidOffset beyond the 24h cap is invalid');
}

// --- offsets: injection-shaped values are REFUSED, never spliced into args ----------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', startOffset: '0"; rm -rf /', endOffset: 20 });
  assert(typeof error === 'string', 'REFUSES a startOffset carrying shell-metacharacter-shaped content (fails the strict number check)');
  assert(!args.includes('-StartOffset'), 'no offset args pushed on the injection-shaped refusal');
  assert(notes.every(n => !/range sent/.test(n)), 'no note claims the malicious value was sent');
}

// --- no offsets at all: no error, whole-video proceeds normally ---------------------
{
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video' });
  assert(error === null, 'no range given -> no error (whole-video is the explicit both-blank path)');
  assert(!args.includes('-StartOffset'), 'no offset args when no range is given');
}

// --- omission: absent fields produce no args, no notes, no error --------------------
{
  const { args, notes, error } = buildVideoScoutArgs({});
  assert(args.length === 0, 'no args when all fields are absent');
  assert(notes.length === 0, 'no notes when all fields are absent');
  assert(error === null, 'no error when all fields are absent');
}

// --- sanity: allowlists contain the expected known-good members --------------------
assert(VALID_VIDEO_MODELS.has('gemini-2.5-flash-lite') && VALID_VIDEO_MODELS.has('gemini-2.5-pro'),
  'VALID_VIDEO_MODELS contains the documented Gemini models');
assert(VALID_MEDIA_RESOLUTIONS.has('LOW') && VALID_MEDIA_RESOLUTIONS.has('MEDIUM') && VALID_MEDIA_RESOLUTIONS.has('HIGH'),
  'VALID_MEDIA_RESOLUTIONS matches feed-gemini.ps1\'s ValidateSet(LOW, MEDIUM, HIGH)');
assert(VALID_ANALYSIS_MODES.has('transcript') && VALID_ANALYSIS_MODES.has('audio') && VALID_ANALYSIS_MODES.has('video'),
  'VALID_ANALYSIS_MODES matches feed-gemini.ps1\'s ValidateSet(transcript, audio, video)');

// --- V3a analysisFocus: valid focus rides as ONE discrete argv element -------------------------
{
  const focus = 'Prioritize pricing objections and onboarding friction.';
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: focus });
  assert(error === null, 'valid focus -> no error');
  const i = args.indexOf('-AnalysisFocus');
  assert(i !== -1, 'valid focus -> -AnalysisFocus flag present');
  assert(args[i + 1] === focus, 'focus value is exactly one argv element, unmodified');
  assert(notes.some((n) => /analysisFocus sent chars=\d+/.test(n)), 'a metadata note reports the char count');
  assert(!notes.some((n) => n.includes('Prioritize pricing')), 'no note contains the focus TEXT (metadata only)');
}

// --- V3a analysisFocus: shell-metacharacter-shaped content stays ONE literal argv value --------
{
  const focus = '$(rm -rf /) ; cat x | tee `whoami` && echo "hi" > out';
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: focus });
  assert(error === null, 'metacharacter focus -> no error (it is data, not syntax)');
  const i = args.indexOf('-AnalysisFocus');
  assert(args[i + 1] === focus, 'quotes/semicolons/$()/pipes/&&/backticks remain one literal argv value');
}

// --- V3a analysisFocus: normalization (CRLF/CR/LF/tab -> space) + trim before it becomes an arg -
{
  const CR = String.fromCharCode(0x0d), LF = String.fromCharCode(0x0a), TAB = String.fromCharCode(0x09);
  const { args } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: '  a' + CR + LF + 'b' + TAB + 'c  ' });
  const i = args.indexOf('-AnalysisFocus');
  assert(args[i + 1] === 'a b c', 'newlines/tabs normalized to spaces and trimmed in the argv value');
}

// --- V3a analysisFocus: blank / whitespace-only is OMITTED, not refused ------------------------
{
  const CR = String.fromCharCode(0x0d), LF = String.fromCharCode(0x0a), TAB = String.fromCharCode(0x09);
  for (const blank of ['', '     ', TAB + CR + LF + ' ']) {
    const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: blank });
    assert(error === null, 'blank focus -> no error');
    assert(!args.includes('-AnalysisFocus'), 'blank focus -> no -AnalysisFocus arg (default brief unchanged)');
  }
}

// --- V3a analysisFocus: 2001 units REFUSES the launch, no arg, no truncation -------------------
{
  const over = 'x'.repeat(2001);
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: over });
  assert(typeof error === 'string' && error.length > 0, '2001-char focus -> launch refused (visible error)');
  assert(!args.includes('-AnalysisFocus'), 'refused focus -> never spliced into args (not truncated)');
}

// --- V3a analysisFocus: non-string and control chars REFUSE ------------------------------------
{
  const NUL = String.fromCharCode(0x00);
  const bad1 = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: 123 });
  assert(typeof bad1.error === 'string' && !bad1.args.includes('-AnalysisFocus'), 'non-string focus -> refused, no arg');
  const bad2 = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: 'has' + NUL + 'control' });
  assert(typeof bad2.error === 'string' && !bad2.args.includes('-AnalysisFocus'), 'control-char focus -> refused, no arg');
}

// --- V3a analysisFocus: Unicode punctuation survives into the argv value -----------------------
{
  const focus = 'Pricing — “friction”, café UX → ✅';
  const { args } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', analysisFocus: focus });
  const i = args.indexOf('-AnalysisFocus');
  assert(args[i + 1] === focus, 'em dash / curly quotes / accents / arrow / emoji survive into the argv value');
}

// --- V3a analysisFocus: absent focus adds nothing (existing fields untouched) ------------------
{
  const { args, notes } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video' });
  assert(!args.includes('-AnalysisFocus'), 'absent focus -> no -AnalysisFocus arg');
  assert(!notes.some((n) => n.includes('analysisFocus')), 'absent focus -> no analysisFocus note');
}

// ================================ V4 bounded multi-slice =======================================
const slices2 = [{ startOffset: 10, endOffset: 30 }, { startOffset: 60, endOffset: 90 }];
const SLICES2_JSON = '[{"startOffset":10,"endOffset":30},{"startOffset":60,"endOffset":90}]';

// --- constants pinned --------------------------------------------------------------------------
{
  assert(MIN_MULTI_SLICES === 2 && MAX_SLICES === 8, 'multi-slice count bounds are 2-8');
  assert(AGGREGATE_SLICE_CAP_SECONDS === 1800, 'aggregate cap is the fixed 1800s');
  assert(MAX_SLICE_RANGES_JSON_UNITS === 2048, 'serialized slice-control bound is 2048 UTF-16 units');
}

// --- accept: 2 valid slices -> exactly one discrete -SliceRangesJson pair ----------------------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: slices2 });
  assert(error === null, '2 valid chronological slices are accepted');
  const i = args.indexOf('-SliceRangesJson');
  assert(i !== -1 && args[i + 1] === SLICES2_JSON,
    'the canonical compact JSON rides as ONE discrete -SliceRangesJson argv value (exact bytes)');
  assert(args.length === 2, 'exactly the flag + value are added — nothing else, never a shell string');
  assert(!args.includes('-StartOffset') && !args.includes('-EndOffset'),
    'multi-slice never also emits the scalar -StartOffset/-EndOffset');
  assert(notes.some((n) => /sliceRanges sent count=2 aggregate=50s/.test(n)), 'note carries count + aggregate');
  assert(!notes.some((n) => n.includes(SLICES2_JSON)), 'the serialized JSON never appears in a note (Logs privacy)');
}

{
  for (const endOffset of [null, '']) {
    const result = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: slices2, endOffset });
    assert(result.error === null && result.args.includes('-SliceRangesJson') && !result.args.includes('-EndOffset'),
      'an unset scalar end does not conflict with a valid slice selection');
  }
  const defaultMode = buildVideoScoutArgs({ videoUrl: YT, sliceRanges: slices2 });
  assert(defaultMode.error === null && defaultMode.args.includes('-SliceRangesJson'),
    'a slice request without an explicit analysis mode uses the default video mode');
}

// --- accept: 8 slices summing to exactly 1800s (cap inclusive) ---------------------------------
{
  const eight = Array.from({ length: 8 }, (_, i) => ({ startOffset: i * 400, endOffset: i * 400 + 225 }));
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: eight });
  assert(error === null && args.includes('-SliceRangesJson'), '8 slices at exactly the 1800s aggregate are accepted');
}

// --- adjacent allowed --------------------------------------------------------------------------
{
  const { error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [{ startOffset: 10, endOffset: 20 }, { startOffset: 20, endOffset: 30 }] });
  assert(error === null, 'adjacent slices (start == previous end) are allowed');
}

// --- refuse: aggregate 1801 --------------------------------------------------------------------
{
  const eight = Array.from({ length: 8 }, (_, i) => ({ startOffset: i * 400, endOffset: i * 400 + 225 }));
  eight[7] = { startOffset: 2800, endOffset: 3026 }; // 226s -> aggregate 1801
  const { args, error, notes } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: eight });
  assert(error !== null && /1801s/.test(error) && /no override can raise it/.test(error),
    '1801s aggregate refuses and states the cap cannot be overridden');
  assert(!args.includes('-SliceRangesJson'), 'no slice arg is emitted on refusal');
  assert(notes.some((n) => /aggregate 1801s > fixed cap 1800s/.test(n)), 'note records the aggregate refusal');
}

// --- refuse: mutual exclusion with scalar offsets ----------------------------------------------
{
  const { args, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: slices2, startOffset: 5, endOffset: 9 });
  assert(error !== null && /mutually exclusive/.test(error), 'sliceRanges + scalar offsets refuses (mutually exclusive)');
  assert(args.length === 0, 'nothing is emitted when the mutual-exclusion refusal fires');
}

// --- refuse: shape (array-vs-object/string/null-entry), exact keys, types ----------------------
{
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: { startOffset: 1, endOffset: 2 } }).error !== null,
    'a bare object (not an array) refuses');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: SLICES2_JSON }).error !== null,
    'a pre-serialized string refuses (main serializes; it never trusts a renderer string)');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], null] }).error !== null,
    'a null entry refuses');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], [60, 90]] }).error !== null,
    'an array entry refuses (exact-object shape required)');
  const extra = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: 60, endOffset: 90, note: 'x' }] });
  assert(extra.error !== null && /exactly the keys/.test(extra.error), 'an extra key refuses (exact key set)');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: 60 }] }).error !== null,
    'a missing key refuses');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: 60.5, endOffset: 90 }] }).error !== null,
    'a fractional offset refuses (integers only)');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: '60', endOffset: 90 }] }).error !== null,
    'a string-typed offset refuses (never coerced)');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: 60, endOffset: 86401 }] }).error !== null,
    'an offset beyond 86400 refuses');
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0], { startOffset: 90, endOffset: 90 }] }).error !== null,
    'end == start refuses (zero-length slice)');
}

// --- refuse: count bounds ----------------------------------------------------------------------
{
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [] }).error !== null,
    'an explicit empty array refuses (fail-closed: 2-8 required)');
  const one = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [slices2[0]] });
  assert(one.error !== null && /One slice uses the single start\/end fields/.test(one.error),
    'a 1-entry array refuses and points at the scalar path');
  const nine = Array.from({ length: 9 }, (_, i) => ({ startOffset: i * 20, endOffset: i * 20 + 10 }));
  assert(buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: nine }).error !== null,
    'a 9-entry array refuses (max 8)');
}

// --- refuse: chronological order / overlap / duplicate -----------------------------------------
{
  const overlap = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [{ startOffset: 10, endOffset: 30 }, { startOffset: 20, endOffset: 40 }] });
  assert(overlap.error !== null && /chronological and non-overlapping/.test(overlap.error), 'overlap refuses');
  const dup = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [{ startOffset: 10, endOffset: 30 }, { startOffset: 10, endOffset: 30 }] });
  assert(dup.error !== null, 'duplicate refuses');
  const ooo = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: [{ startOffset: 100, endOffset: 200 }, { startOffset: 10, endOffset: 50 }] });
  assert(ooo.error !== null && /never reordered or merged/.test(ooo.error), 'out-of-order refuses, never silently reordered');
}

// --- refuse: mode / route gates -----------------------------------------------------------------
{
  const transcript = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'transcript', sliceRanges: slices2 });
  assert(transcript.error !== null && /only valid in video mode/.test(transcript.error), 'slices outside video mode refuse');
  const badMode = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'garbage', sliceRanges: slices2 });
  assert(badMode.error !== null && /Invalid analysis mode/.test(badMode.error),
    'an explicit invalid analysisMode still refuses FIRST (slices cannot ride a garbage mode through)');
  const nonYt = buildVideoScoutArgs({ videoUrl: 'https://vimeo.com/12345', analysisMode: 'video', sliceRanges: slices2 });
  assert(nonYt.error !== null && /YouTube/.test(nonYt.error), 'a non-YouTube source (CLI/download route) refuses slices');
}

// --- absent sliceRanges adds nothing -------------------------------------------------------------
{
  const { args, notes, error } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video' });
  assert(error === null && !args.includes('-SliceRangesJson') && !notes.some((n) => n.includes('sliceRanges')),
    'absent sliceRanges -> no slice arg, no slice note (whole-video/scalar behavior untouched)');
}

// --- REAL Windows argv roundtrip (load-bearing boundary; required by the work-order clarification)
// Prove the compact slice JSON survives a main/node-pty-style ARGUMENT ARRAY -> CreateProcess ->
// CommandLineToArgvW -> `powershell.exe -File` -> [string]$SliceRangesJson parameter binding
// BYTE-IDENTICALLY. Non-network: spawns only local powershell.exe with a repo-owned fixture that
// echoes the received value base64-encoded. Parser-only tests cannot prove this boundary — JSON is
// exactly the kind of quote-dense value the PS 5.1 argument boundary has mangled before.
async function argvRoundtrip() {
  const { spawn } = require('child_process');
  const path = require('path');
  const fixture = path.join(__dirname, '..', 'scripts', 'test-fixtures', 'slice-json-echo.ps1');
  const { args } = buildVideoScoutArgs({ videoUrl: YT, analysisMode: 'video', sliceRanges: slices2 });
  const json = args[args.indexOf('-SliceRangesJson') + 1];
  const psArgs = ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', fixture, '-SliceRangesJson', json];
  const out = await new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', psArgs, { windowsHide: true });
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, stdout }));
  });
  assert(out.code === 0, 'argv roundtrip: the fixture PowerShell process exited 0');
  const m = /SLICEJSON:([A-Za-z0-9+/=]+)/.exec(out.stdout);
  const received = m ? Buffer.from(m[1], 'base64').toString('utf8') : '(no marker)';
  assert(received === json,
    `argv roundtrip: -SliceRangesJson arrived byte-identical through the real argument-array -> powershell.exe -File boundary (sent ${json.length} units, got ${received.length})`);
}

argvRoundtrip().catch((err) => {
  assert(false, `argv roundtrip threw: ${err && err.message ? err.message : err}`);
}).finally(() => {
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
