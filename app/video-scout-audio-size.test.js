'use strict';
// Mako worker D, item 0 (c): Video Scout's audio pass asks yt-dlp for speech-sized audio, so a longer
// video fits under the Gemini CLI's 20 MB attach limit. This reads the arguments feed-gemini.ps1 gives
// yt-dlp in audio mode and the limit lib/compact-captions.ps1 refuses at (the Pester suites run the
// script itself with a stub yt-dlp; they can't measure a real download). No yt-dlp or ffmpeg runs here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const feed = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'feed-gemini.ps1'), 'utf8').replace(/\r\n/g, '\n');
const captions = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'lib', 'compact-captions.ps1'), 'utf8');

let passed = 0;
let failed = 0;
function check(label, fn) {
  try { fn(); passed++; process.stdout.write('  ok ' + label + '\n'); }
  catch (e) { failed++; process.stderr.write('  x FAIL: ' + label + '\n    ' + e.message + '\n'); }
}

const block = feed.match(/\n\s*'audio' \{\n([\s\S]*?)\n\s*\$pattern = '\*\.mp3'/);
check('feed-gemini.ps1 has one audio download block', () => assert.ok(block, 'audio block not found'));
const argsText = (block ? block[1] : '').replace(/^\s*#.*$/gm, '');
const modeArgs = [...argsText.matchAll(/'([^']*)'/g)].map((m) => m[1]);

check('the audio pass still extracts MP3', () => {
  assert.deepEqual(modeArgs.slice(0, 3), ['-x', '--audio-format', 'mp3']);
});

const quality = modeArgs[modeArgs.indexOf('--audio-quality') + 1];
const pp = modeArgs[modeArgs.indexOf('--postprocessor-args') + 1];
check('it asks for a fixed low bitrate, not yt-dlp\'s default quality 5', () => {
  assert.ok(modeArgs.includes('--audio-quality'), '--audio-quality is missing: ' + JSON.stringify(modeArgs));
  assert.match(quality, /^\d+K$/);
});
check('it mixes down to one channel at 16 kHz when it converts', () => {
  assert.ok(modeArgs.includes('--postprocessor-args'), '--postprocessor-args is missing');
  assert.match(pp, /^ExtractAudio:/);
  assert.match(pp, /(^|\s|:)-ac 1(\s|$)/);
  assert.match(pp, /(^|\s|:)-ar 16000(\s|$)/);
});

const limitMatch = captions.match(/\$script:GeminiCliMaxFileBytes = (\d+) \* 1024 \* 1024/);
check('the Gemini CLI limit is still 20 MB', () => assert.equal(Number(limitMatch && limitMatch[1]), 20));
check('at that bitrate a video of at least 80 minutes fits under the limit', () => {
  const bitsPerSecond = Number(String(quality).slice(0, -1)) * 1000;
  const minutes = (20 * 1024 * 1024 * 8) / bitsPerSecond / 60;
  assert.ok(minutes >= 80, 'only ' + minutes.toFixed(1) + ' minutes fit');
  assert.ok(bitsPerSecond >= 24000, 'below 24 kbps speech starts to suffer: ' + bitsPerSecond);
});

process.stdout.write(`\nvideo-scout-audio-size: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exitCode = 1;
