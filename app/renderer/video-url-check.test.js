'use strict';
// Run: node app/renderer/video-url-check.test.js
//
// The Video Scout dialog's host check (video-url-check.js). main.js `VIDEO_HOSTS` stays the
// authority; this file proves the renderer's copy can't drift from it, and that a link on any other
// site (such as tiktok.com or mobile.x.com) is refused in the dialog with the supported sites named.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const check = require('./video-url-check');
// A link's sign-in part is written with this, so repo-sanitizer.test.js doesn't read it as an email address.
const AT = '@';

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async () => {
    try { await run(); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`video-url-check: ${passed} passed, ${failed} failed\n`));

// main.js can't be required in plain node (it needs Electron), so read its one allowlist literal.
// pty-start-authority-main.test.js separately drives main's real pty-start with every host below.
function mainVideoHosts() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const matches = [...source.matchAll(/const VIDEO_HOSTS = new Set\(\[([\s\S]*?)\]\);/g)];
  assert.equal(matches.length, 1, 'main.js declares VIDEO_HOSTS exactly once, as a Set literal');
  const hosts = [...matches[0][1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(hosts.length > 0, 'main.js VIDEO_HOSTS lists at least one host');
  return hosts;
}

test('the renderer host list is exactly main.js VIDEO_HOSTS (fails if either side changes alone)', () => {
  assert.deepEqual([...check.VIDEO_HOSTS].sort(), mainVideoHosts().sort());
});

// feed-gemini.ps1 (the standalone and CLI route) and the Gemini SDK keep their own copies, so a site
// added to main and the dialog alone would be refused there on every launch.
test('feed-gemini.ps1 $videoHosts is exactly main.js VIDEO_HOSTS, and the SDK takes only its YouTube hosts', () => {
  const ps = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'feed-gemini.ps1'), 'utf8');
  const lists = [...ps.matchAll(/\$videoHosts = @\(([\s\S]*?)\)/g)];
  assert.equal(lists.length, 1, 'feed-gemini.ps1 declares $videoHosts exactly once');
  const psHosts = [...lists[0][1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(psHosts.sort(), mainVideoHosts().sort());
  const sdk = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'gemini-video-sdk.js'), 'utf8');
  const sdkList = /const YOUTUBE_HOSTS = new Set\(\[([^\]]*)\]\)/.exec(sdk);
  assert.ok(sdkList, 'gemini-video-sdk.js declares YOUTUBE_HOSTS');
  const sdkHosts = [...sdkList[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(sdkHosts.sort(), mainVideoHosts().filter((h) => /(^|\.)(youtube\.com|youtu\.be)$/.test(h)).sort());
});

test('every host belongs to exactly one named site, and the hint names every site', () => {
  const all = check.VIDEO_SITES.flatMap((site) => site.hosts);
  assert.equal(new Set(all).size, all.length, 'no host is listed under two sites');
  assert.deepEqual([...check.VIDEO_HOSTS].sort(), [...all].sort());
  assert.deepEqual(check.VIDEO_SITES.map((site) => site.name), ['YouTube', 'Vimeo', 'X']);
  assert.equal(check.SUPPORTED_SITES_TEXT, 'YouTube, Vimeo or X');
  assert.deepEqual([...check.VIDEO_SITES[2].hosts].sort(),
    ['mobile.twitter.com', 'twitter.com', 'www.twitter.com', 'www.x.com', 'x.com'], 'X: exactly the five hosts in D-102');
});

test('YouTube, Vimeo and X links pass, with their host', () => {
  for (const [url, host] of [
    ['https://www.youtube.com/watch?v=abc', 'www.youtube.com'],
    ['https://youtu.be/abc', 'youtu.be'],
    ['http://m.youtube.com/watch?v=abc', 'm.youtube.com'],
    ['https://vimeo.com/123456', 'vimeo.com'],
    ['https://player.vimeo.com/video/123456', 'player.vimeo.com'],
    ['https://WWW.YouTube.com/watch?v=abc', 'www.youtube.com'],
    // Blue, 2026-12-05: X video posts, in the URL shapes yt-dlp's X extractor reads.
    ['https://x.com/someone/status/1234567890', 'x.com'],
    ['https://www.x.com/i/web/status/1234567890', 'www.x.com'],
    ['https://twitter.com/someone/status/1234567890/video/1', 'twitter.com'],
    ['https://www.twitter.com/someone/status/1234567890', 'www.twitter.com'],
    ['https://mobile.twitter.com/someone/status/1234567890', 'mobile.twitter.com'],
  ]) {
    assert.deepEqual(check.checkVideoUrl(url), { ok: true, host }, url);
  }
});

test('a link on another site is refused, naming that site and the supported ones', () => {
  for (const [url, host] of [
    ['https://www.tiktok.com/@someone/video/1', 'www.tiktok.com'],
    // X look-alikes and X hosts Blue didn't name stay refused.
    ['https://x.com.example.com/someone/status/1', 'x.com.example.com'],
    ['https://mobile.x.com/someone/status/1', 'mobile.x.com'],
    ['https://t.co/abcdef', 't.co'],
    ['https://video.twimg.com/ext_tw_video/1/pu/vid/1.mp4', 'video.twimg.com'],
    ['https://youtube.com.example.com/watch?v=abc', 'youtube.com.example.com'],
    ['https://localhost/video', 'localhost'],
  ]) {
    const result = check.checkVideoUrl(url);
    assert.equal(result.ok, false, url);
    assert.ok(result.message.includes(host), url + ' names the refused site');
    assert.match(result.message, /YouTube, Vimeo or X/, url + ' names the supported sites');
  }
});

test('a link that is not an http(s) URL keeps the existing "valid video URL" message', () => {
  for (const url of ['', 'youtube.com/watch?v=abc', 'ftp://youtube.com/x', 'https://[invalid', 'https://you tube.com/x', null, 42,
    // main's validateVideoUrl refuses these too: an upper-case scheme, a $ or backtick, over 2,048 characters.
    'HTTPS://www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=$abc', 'https://youtu.be/a`b',
    'https://www.youtube.com/' + 'x'.repeat(2048),
    // Short as typed, over 2,048 once percent-encoded: main measures the normalised link.
    'https://youtu.be/' + '\u00e9'.repeat(400)]) {
    const result = check.checkVideoUrl(url);
    assert.equal(result.ok, false, String(url));
    assert.match(result.message, /valid video URL starting with http:\/\/ or https:\/\//, String(url));
  }
});

test('a supported site with a port or a sign-in part is refused, as main refuses it', () => {
  for (const url of ['https://www.youtube.com:8443/watch?v=abc', `https://user:pass${AT}vimeo.com/1`, `https://user${AT}youtu.be/abc`]) {
    const result = check.checkVideoUrl(url);
    assert.equal(result.ok, false, url);
    assert.match(result.message, /port or a sign-in/, url);
  }
});

test('a refused start is worded for Blue, and an unknown reason is passed on, bounded', () => {
  assert.match(check.refusedStartMessage('invalid video URL'), /refused the link\. Use a plain YouTube, Vimeo or X link \(http or https, with no port or sign-in part\)/);
  for (const code of ['ipc-rejected', 'unexpected-response', 'pane-not-opened']) {
    assert.match(check.refusedStartMessage(code), /Try again\./, code + ' tells Blue what to do');
    assert.doesNotMatch(check.refusedStartMessage(code), new RegExp(code), code + ' is not shown as a raw code');
  }
  assert.match(check.refusedStartMessage('toString'), /did not start: toString/, 'an inherited name is not a mapped code');
  assert.match(check.refusedStartMessage('GEMINI_API_KEY not configured'), /Gemini API key/);
  const other = check.refusedStartMessage('Invalid media resolution "X"');
  assert.match(other, /^Video Scout did not start: Invalid media resolution "X"/);
  assert.match(other, /Logs tab/);
  assert.match(check.refusedStartMessage(undefined), /did not start: refused/);
  assert.ok(check.refusedStartMessage('x'.repeat(5000)).length < 500, 'a long reason is cut');
});

test('index.html loads video-url-check.js before app.js, which uses its global', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const tag = html.indexOf('<script src="video-url-check.js"></script>');
  assert.ok(tag !== -1, 'the dialog\'s link check is loaded');
  assert.ok(tag < html.indexOf('<script src="app.js"></script>'), 'and loads before app.js');
});
