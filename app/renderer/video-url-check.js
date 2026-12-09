'use strict';
// Video Scout's link check in the launch dialog: the sites Video Scout can read, and the wording
// for a link it can't. Plain node and browser <script> (the pty-parser.js pattern), so it is
// unit-tested in video-url-check.test.js.
//
// main.js `VIDEO_HOSTS` and `validateVideoUrl` stay the authority: they refuse a bypassed renderer
// in `pty-start` and in the Claude Video Scout IPC. This copy exists only so the dialog can refuse
// a link main would refuse, under the URL field, before any pane is created (Blue, 2026-12-05: an
// x.com link "just disappeared entirely"). video-url-check.test.js fails if this list and main's
// differ, and pty-start-authority-main.test.js launches every host here through main's real
// pty-start. Adding a site is a change to both lists and to scripts/feed-gemini.ps1 $videoHosts
// (tested too; a YouTube host also to the SDK's YOUTUBE_HOSTS), and to Blue's scope (docs/PLAN-1.1.md;
// X was added on his word, docs/DECISIONS.md 2026-12-05).
const VIDEO_SITES = Object.freeze([
  Object.freeze({ name: 'YouTube', hosts: Object.freeze(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']) }),
  Object.freeze({ name: 'Vimeo', hosts: Object.freeze(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']) }),
  // Blue, 2026-12-05: "Add it in 1.1". Video posts only; time slices stay YouTube-only.
  Object.freeze({ name: 'X', hosts: Object.freeze(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']) }),
]);
const VIDEO_HOSTS = new Set(VIDEO_SITES.flatMap((site) => site.hosts));
// "YouTube, Vimeo or X"
const SITE_NAMES = VIDEO_SITES.map((site) => site.name);
const SUPPORTED_SITES_TEXT = SITE_NAMES.length > 1
  ? `${SITE_NAMES.slice(0, -1).join(', ')} or ${SITE_NAMES.at(-1)}` : SITE_NAMES[0];

const NOT_A_URL = 'Enter a valid video URL starting with http:// or https://.';

// The same scheme, character and length limits as main's validateVideoUrl.
const URL_SHAPE = /^https?:\/\/[^\s"\\$\x00-\x1f\x60\x7f]+$/;
// Returns { ok: true, host } for a link on a supported site, else { ok: false, message } with the
// text the dialog shows under the URL field.
function checkVideoUrl(url) {
  if (typeof url !== 'string' || url.length > 2048 || !URL_SHAPE.test(url)) return { ok: false, message: NOT_A_URL };
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, message: NOT_A_URL }; }
  // main also measures the normalised link: percent-encoding can take a short link past 2,048.
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.href.length > 2048) {
    return { ok: false, message: NOT_A_URL };
  }
  const host = parsed.hostname.toLowerCase();
  if (!VIDEO_HOSTS.has(host)) {
    return { ok: false, message: `Video Scout can't read videos from ${host}. Use a ${SUPPORTED_SITES_TEXT} link.` };
  }
  if (parsed.port || parsed.username || parsed.password) {
    return { ok: false, message: `Remove the port or a sign-in part from the link: Video Scout takes a plain ${SUPPORTED_SITES_TEXT} link.` };
  }
  return { ok: true, host };
}

// The alert for a launch that failed after the dialog closed. `reason` is main's short refusal
// (pty-start's `error`), the renderer's own ('ipc-rejected', 'unexpected-response'), or
// 'pane-not-opened' when no pane could be opened at all.
const REFUSAL_DETAILS = Object.freeze({
  // main gives this one code for every link its validateVideoUrl refuses, so name all its limits.
  'invalid video URL': `Mako refused the link. Use a plain ${SUPPORTED_SITES_TEXT} link (http or https, with no port or sign-in part).`,
  'GEMINI_API_KEY not configured': 'the Gemini API key is not saved. Enter it in the key setup banner.',
  'ipc-rejected': 'Mako could not confirm the start. Try again.',
  'unexpected-response': 'Mako could not confirm the start. Try again.',
  'pane-not-opened': 'Mako could not open a pane for it. Try again.',
});
function refusedStartMessage(reason) {
  const text = (typeof reason === 'string' && reason) ? reason.slice(0, 300) : 'refused';
  const detail = Object.hasOwn(REFUSAL_DETAILS, text) ? REFUSAL_DETAILS[text] : text;
  return `Video Scout did not start: ${detail}\n\nDetails are in the Logs tab.`;
}

// Uniquely named: renderer <script> files share one global scope (see video-range-ui.js).
const videoUrlCheckExports = { VIDEO_SITES, VIDEO_HOSTS, SUPPORTED_SITES_TEXT, checkVideoUrl, refusedStartMessage };
if (typeof module !== 'undefined') module.exports = videoUrlCheckExports;
else window.videoUrlCheck = videoUrlCheckExports;
