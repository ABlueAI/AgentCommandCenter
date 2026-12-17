'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DIRECTORY_ENV = 'BLUE_HELM_FENCE_LOG_DIR';
const TOOLS = new Set([
  'Read', 'Write', 'Edit', 'MultiEdit', 'WebSearch', 'WebFetch',
  'mcp__playwright__browser_navigate', 'mcp__playwright__browser_snapshot', 'UnknownTool',
]);
const TAGS = new Set([
  'fence-input-unverifiable', 'fence-tool-not-allowed', 'fence-outside-sandbox', 'fence-path-check-failed', 'fence-path-form-refused',
  'fence-webfetch-denied', 'fence-page-denied', 'fence-page-policy-missing', 'fence-page-policy-path-invalid',
  'fence-page-policy-load-failed', 'fence-page-policy-invalid', 'fence-page-check-failed', 'fence-page-check-unavailable',
]);
const MARKER = /^[0-9a-f-]{36}_(.+)_(fence-[a-z-]+)$/;

// The hook creates one empty marker per refusal in this instance's temp directory, outside the
// pane's writable sandbox. Main never opens marker files or handles raw terminal output.
// A marker main does not recognise (a tag or tool missing from the lists above) is still reported,
// with a constant line that never echoes the file name, so a refusal is never dropped unseen.
function lineFor(name) {
  const fields = MARKER.exec(name);
  if (!fields || !TOOLS.has(fields[1]) || !TAGS.has(fields[2])) {
    return 'Web Scout fence: unrecognized refusal diagnostic [fence-log-unrecognized]';
  }
  return 'Web Scout fence: ' + fields[1] + ' [' + fields[2] + ']';
}

function openFenceRefusalLog(tempDir, log) {
  const directory = fs.mkdtempSync(path.join(tempDir, 'mako-web-scout-fence-'));
  let readFailed = false;
  // Markers already logged whose removal failed: retried on each drain, never logged twice.
  const stuck = new Set();
  function drain() {
    let names;
    try {
      names = fs.readdirSync(directory);
      readFailed = false;
    } catch {
      if (!readFailed) log('Web Scout fence: could not read refusal diagnostics [fence-log-read-failed]');
      readFailed = true;
      return;
    }
    // Each marker is logged before it is removed, so a failed removal never loses its refusal
    // or stops the markers after it.
    for (const name of names) {
      if (!stuck.has(name)) log(lineFor(name));
      try {
        fs.unlinkSync(path.join(directory, name));
        stuck.delete(name);
      } catch {
        if (!stuck.has(name)) log('Web Scout fence: could not clear a refusal diagnostic [fence-log-remove-failed]');
        stuck.add(name);
      }
    }
  }
  const timer = setInterval(drain, 500);
  timer.unref();

  return {
    drain,
    // Only base64 reaches PowerShell syntax, regardless of the characters in the temp path.
    commandPrefix: '$env:' + DIRECTORY_ENV + " = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"
      + Buffer.from(directory, 'utf8').toString('base64') + "')); ",
    close() {
      clearInterval(timer);
      drain();
      try { fs.rmSync(directory, { recursive: true, force: true }); }
      catch { log('Web Scout fence: could not clear refusal diagnostics [fence-log-cleanup-failed]'); }
    },
  };
}

module.exports = { openFenceRefusalLog, TOOLS, TAGS };
