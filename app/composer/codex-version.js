'use strict';

// S80, for S83's review lane (docs/COMPOSER-V1.md V6): which Codex CLI a pane would run, so that the
// adapter can hold the lane to its pin (codex-review.js checkPin). Nothing calls this yet: main.js
// passes it as the Codex adapter's `codexVersion`.
//
//   const codexVersion = createCodexVersion({ execFile, resolvePowerShell, env, timeoutMs? })
//   await codexVersion()   -> "0.142.3", or throws with a `code` and the reason in plain words
//
// The question is asked as pane status asks it for Claude Code (pane-status-version.js, whose script
// and reading are used here): Windows PowerShell with the user's profile, as a pane has it, finds
// `codex` and runs that very file with --version. Mako's own PATH can name another copy. The profile is
// the user's own code and runs in every pane already.
//
// Nothing is remembered: Codex can be updated while Mako runs, and an old answer would let the new one
// past the pin. Two questions at the same moment share one answer. No reason holds the program's path
// or its output.

const { PS_FLAGS, PROBE_TIMEOUT_MS, SOURCE_TAG, ERROR_TAG, buildProbeScript, interpretProbe, readTag } = require('../pane-status/pane-status-version');
const { parseCodexVersion } = require('./codex-review');

const MAX_OUTPUT_BYTES = 65536;
const WORDS = Object.freeze({
  'provider-not-found': 'Codex is not installed, or a Mako pane can\'t find it',
  'provider-unresolved': 'the name codex stands for something in PowerShell that is no program file',
  'version-command-failed': 'codex --version failed',
  'version-unparseable': 'codex --version answered something Mako can\'t read',
  'version-probe-timeout': 'codex --version gave no answer in time',
  'version-too-long': 'PowerShell answered far more than a version',
  'version-probe-failed': 'PowerShell could not be asked for Codex\'s version',
});
const TOO_LONG = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
// `detail`: an error's code (ENOENT), an exit code or an error's name; never its words, which hold paths.
const fail = (code, detail) => Object.assign(new Error(detail ? `${WORDS[code]} (${detail})` : WORDS[code]), { code });
function kindOf(e) {
  if (e && Number.isInteger(e.code)) return `exit ${e.code}`;
  return e && [e.code, e.name].find((x) => typeof x === 'string' && /^[A-Za-z_]{3,60}$/.test(x)) || 'error';
}

function createCodexVersion(deps) {
  const d = deps || {};
  for (const n of ['execFile', 'resolvePowerShell']) if (typeof d[n] !== 'function') throw new TypeError(`the Codex version needs ${n}`);
  // Left out, the child would get Mako's whole environment, keys included.
  if (!d.env || typeof d.env !== 'object') throw new TypeError('the Codex version needs the environment a Codex pane gets');
  const timeout = d.timeoutMs === undefined ? PROBE_TIMEOUT_MS : d.timeoutMs;
  if (!Number.isInteger(timeout) || timeout < 1) throw new TypeError('the Codex version needs timeoutMs in whole milliseconds');
  let asking = null;

  const ask = () => new Promise((resolve, reject) => {
    const done = (error, stdout) => {
      if (error && error.code === TOO_LONG) { reject(fail('version-too-long')); return; }
      const timedOut = !!(error && error.killed);
      if (error && !timedOut) { reject(fail('version-probe-failed', kindOf(error))); return; }
      // Neither tag: the script itself didn't run, so nothing is known about codex.
      if (!timedOut && readTag(stdout, SOURCE_TAG) === null && readTag(stdout, ERROR_TAG) === null) { reject(fail('version-probe-failed')); return; }
      const r = interpretProbe({ error: null, timedOut, stdout });
      // `raw` is what the program said. Whether it reads as Claude Code's version doesn't matter here.
      if (r.raw === '') { reject(fail('version-command-failed')); return; }
      if (typeof r.raw !== 'string') { reject(fail(WORDS[r.reason] ? r.reason : 'version-probe-failed')); return; }
      const version = parseCodexVersion(r.raw);
      if (version === null) reject(fail('version-unparseable'));
      else resolve(version);
    };
    try {
      d.execFile(d.resolvePowerShell(), [...PS_FLAGS, buildProbeScript('codex')], { env: d.env, timeout, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true }, done);
    } catch (e) { reject(fail('version-probe-failed', kindOf(e))); }
  });

  return function codexVersion() {
    if (!asking) asking = ask().finally(() => { asking = null; });
    return asking;
  };
}

module.exports = { createCodexVersion, WORDS };
