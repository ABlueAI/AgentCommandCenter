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
// is no good reading, while pty-reserve hands out the pane's number. pty-start then only looks at it.
//
// A good reading is kept while the program's file stays the same; one of a script (npm's claude.cmd
// stays the same when the package behind it changes) for SCRIPT_KEEP_MS. A refusal is never kept: the
// next pane reads again, so updating Claude Code is enough and Mako needs no restart.
//
// Pure: the reading, the file's stamp and the clock are injected.

const { compareVersions, parseClaudeVersion } = require('./connector-launch');

// The oldest Claude Code an ordinary pane runs on. Anthropic's changelog: 2.1.290 fixed
// `disableClaudeAiConnectors` not reaching some servers declared in .mcp.json, plugins or agents; the
// other switches are older (ENABLE_CLAUDEAI_MCP_SERVERS 2.1.63, syncClaudeAiPlugins 2.1.275).
// Measured 2026-12-28 on Linux with PR #1143's check: on 2.1.290 a real Claude Code started with
// Mako's own pane line asked no planted user, project or plugin server for anything.
const MIN_PANE_VERSION = '2.1.290';
const SCRIPT_KEEP_MS = 10 * 60 * 1000;

const REASON = Object.freeze({
  UNREAD: 'claude-version-unread',
  TOO_OLD: 'claude-too-old',
});

function unread(why) {
  return {
    ok: false,
    reason: REASON.UNREAD,
    message: `Mako couldn't read the installed Claude Code's version (${why}), so it can't confirm that connected apps stay off. `
      + 'The pane stays closed. Check that "claude --version" works in PowerShell, then try again.',
  };
}

/** The verdict on what `claude --version` printed. */
function judge(raw) {
  const version = parseClaudeVersion(raw);
  if (!version) return unread('its answer is not a version');
  if (compareVersions(version, MIN_PANE_VERSION) < 0) {
    return {
      ok: false,
      reason: REASON.TOO_OLD,
      message: `Claude Code ${version} is older than ${MIN_PANE_VERSION}, the oldest one that keeps connected apps off. `
        + 'The pane stays closed. Run "claude update" in PowerShell, then open the pane again.',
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
    let answer;
    try { answer = await readVersion(); } catch { answer = null; }
    if (!answer || typeof answer.raw !== 'string') {
      const why = answer && typeof answer.reason === 'string' && /^[a-z-]{1,60}$/.test(answer.reason) ? answer.reason : 'the check failed';
      verdictNow = unread(why);
      return;
    }
    verdictNow = judge(answer.raw);
    if (!verdictNow.ok || typeof answer.executable !== 'string') return;
    // Without a stamp the verdict still holds for this pane; the next one reads again.
    try {
      const file = answer.executable;
      kept = { file, stamp: stampFile(file), until: /\.exe$/i.test(file) ? Infinity : now() + SCRIPT_KEEP_MS };
    } catch { kept = null; }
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

module.exports = { MIN_PANE_VERSION, REASON, SCRIPT_KEEP_MS, createClaudeSwitchCheck, judge };
