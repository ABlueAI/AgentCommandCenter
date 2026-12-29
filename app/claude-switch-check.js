'use strict';
// S96, issue #1156 part 1: DOES THE INSTALLED CLAUDE CODE HONOUR "APPS OFF"?
//
// A pane starts Claude Code with connected apps off (connector-launch.js appsOffLaunch). An older
// Claude Code can ignore a setting it doesn't know without a word, so row S96 asks that a launch that
// can't confirm the installed one honours the switches refuses visibly. The apps pane has its own,
// higher limit (connector-launch.MIN_CLAUDE_VERSION); this is the one for every other Claude pane.
//
// The version is read the way the pane finds its program: in PowerShell, with Blue's profile
// (pane-status-version.js), so an install that comes first on PATH only there is the one checked.
// pty-start is synchronous on purpose, so the reading happens before it: at start-up and, when there
// is no good reading, while pty-reserve hands out a Claude pane's number (no other pane waits: the
// apps pane must open within 3 seconds of Blue's click). pty-start then only looks at it.
//
// A good reading is kept for KEEP_MS, and only while the program's file stays the same. The limit is
// for what the file can't show: a launcher (npm's claude.cmd, or a package manager's small .exe) that
// stays the same when the program behind it changes, and another install that now comes first. A
// refusal is never kept: the next Claude pane reads again, so updating Claude Code is enough and Mako
// needs no restart.
//
// Claude Video Scout (claude-video-scout.js) and the Composer pane (composer/composer-pane-host.js)
// start the program itself, with no PowerShell in between, so each asks that program for its version
// right before it starts and uses judge() and unread() with its own words.
//
// Pure: the reading, the file's stamp and the clock are injected.

const { compareVersions, parseClaudeVersion } = require('./connector-launch');

// The oldest Claude Code an ordinary pane runs on. Anthropic's changelog: 2.1.290 fixed
// `disableClaudeAiConnectors` not reaching some servers declared in .mcp.json, plugins or agents; the
// other switches are older (ENABLE_CLAUDEAI_MCP_SERVERS 2.1.63, syncClaudeAiPlugins 2.1.275).
// Measured 2026-12-28 on Linux with PR #1143's check: on 2.1.290 a real Claude Code started with
// Mako's own pane line asked no planted user, project or plugin server for anything.
const MIN_PANE_VERSION = '2.1.290';
const KEEP_MS = 10 * 60 * 1000;

const REASON = Object.freeze({
  UNREAD: 'claude-version-unread',
  TOO_OLD: 'claude-too-old',
});

// What to do, by pane-status-version's reason for a failed reading.
const ADVICE = Object.freeze({
  'provider-not-found': "PowerShell finds no program named claude. Install Claude Code, or put its folder on PATH, then try again.",
  'provider-unresolved': 'Your PowerShell profile makes claude a function or an alias, so Mako can\'t find its program file. Remove that and put the folder of claude.exe on PATH, then try again.',
  'version-probe-timeout': 'PowerShell took longer than 15 seconds. Try again; if it keeps happening, look for something slow in your PowerShell profile.',
});

// The words of a refusal: what stays closed, and what to do once Claude Code is updated.
const PANE_WORDS = Object.freeze({ closed: 'The pane stays closed.', again: 'open the pane again' });

function unread(why, words = PANE_WORDS) {
  return {
    ok: false,
    reason: REASON.UNREAD,
    message: `Mako couldn't read the installed Claude Code's version (${why}), so it can't confirm that connected apps stay off. `
      + `${words.closed} ${Object.hasOwn(ADVICE, why) ? ADVICE[why] : `Check that "claude --version" works in PowerShell, then ${words.again}.`}`,
  };
}

/** The verdict on what `claude --version` printed. */
function judge(raw, words = PANE_WORDS) {
  const version = parseClaudeVersion(raw);
  if (!version) return unread('its answer is not a version', words);
  if (compareVersions(version, MIN_PANE_VERSION) < 0) {
    return {
      ok: false,
      reason: REASON.TOO_OLD,
      message: `Claude Code ${version} is older than ${MIN_PANE_VERSION}, the oldest one that keeps connected apps off. `
        + `${words.closed} Run "claude update" in PowerShell, then ${words.again}.`,
    };
  }
  return { ok: true, version };
}

/**
 *   readVersion() -> Promise of pane-status-version's discover() answer: { ok, raw, executable, reason }
 *   stampFile(file) -> a string that changes when the file does; throws when it can't be read
 */
function createClaudeSwitchCheck({ readVersion, stampFile, now = () => Date.now() }) {
  let verdictNow = unread('it has not been read yet');
  let kept = null; // { file, stamp, until } of the last good reading
  let reading = null;

  function fresh() {
    if (!verdictNow.ok || !kept || now() >= kept.until) return false;
    try { return stampFile(kept.file) === kept.stamp; } catch { return false; }
  }

  async function read() {
    kept = null;
    verdictNow = unread('it is being read again');
    let answer;
    let why = 'the check failed';
    try { answer = await readVersion(); }
    catch (error) { why += `: ${/^[A-Za-z]{1,40}$/.test(error && error.name) ? error.name : 'unknown error'}`; }
    if (!answer || typeof answer.raw !== 'string') {
      if (answer && typeof answer.reason === 'string' && /^[a-z-]{1,60}$/.test(answer.reason)) why = answer.reason;
      verdictNow = unread(why);
      return;
    }
    verdictNow = judge(answer.raw);
    if (!verdictNow.ok || typeof answer.executable !== 'string') return;
    // Without a stamp the verdict still holds for this pane; the next one reads again.
    try { kept = { file: answer.executable, stamp: stampFile(answer.executable), until: now() + KEEP_MS }; }
    catch { kept = null; }
  }

  /** null when the last good reading still holds; else a promise, never rejected, that ends with a new one. */
  function refresh() {
    if (reading) return reading;
    if (fresh()) return null;
    reading = read().finally(() => { reading = null; });
    return reading;
  }

  /** { ok: true, version } or { ok: false, reason, message }: the last reading, never a new one. */
  function verdict() { return { ...verdictNow }; }

  return { refresh, verdict };
}

module.exports = { MIN_PANE_VERSION, REASON, KEEP_MS, createClaudeSwitchCheck, judge, unread };
