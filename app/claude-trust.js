'use strict';
// S96: CLAUDE CODE'S FOLDER TRUST, the pure part. Claude Code asks "do you trust this folder?" the
// first time an interactive session starts in a folder it has no trust entry for, and stores the
// answer in the user's `~/.claude.json` under `projects["<folder with forward slashes>"]`.
//
// Outside a git repository, the trust is keyed on the folder Claude Code starts in and covers every
// subfolder of it apart from a git repository nested inside (Claude Code docs, "Configure
// permissions", section "Project allow rules and workspace trust", read 2026-12-23: "Outside a
// repository, Claude Code keys the trust on the directory you started it from, and the trust covers
// any subdirectory of that directory"). Each apps pane starts in a new subfolder of Mako's own
// `connected-apps/rooms` folder (app/apps-pane.js), so one entry for `rooms` covers every apps pane,
// and nothing wider: not user data, not a project, not the guard's files (they live in `live`).
//
// The entry is the same record main.js writes for an output sandbox (ensure-output-dir). Trusting a
// parent folder never counts for allow rules or extra folders, which the apps pane has none of.
//
// Pure: text in, text out. main.js does the read, the lock and the atomic write.

const TRUST_FIELDS = Object.freeze({
  allowedTools: [],
  mcpContextUris: [],
  mcpServers: {},
  enabledMcpjsonServers: [],
  disabledMcpjsonServers: [],
  hasTrustDialogAccepted: true,
  projectOnboardingSeenCount: 0,
  hasClaudeMdExternalIncludesApproved: false,
  hasClaudeMdExternalIncludesWarningShown: false,
  hasUnseenTeamArtifacts: false,
});

class ClaudeTrustError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

/** Claude Code's key for a folder: the path with forward slashes. */
function trustKey(dir) {
  if (typeof dir !== 'string' || !dir || dir.length > 1000 || /[\0\r\n]/.test(dir)) {
    throw new ClaudeTrustError('The folder to trust is not a valid path.', 'BAD_PATH');
  }
  return dir.replace(/\\/g, '/');
}

/**
 * `raw`: the current `~/.claude.json` text, or null when the file doesn't exist.
 * `dirs`: the folders to trust (one folder, maybe under two spellings: as given and its real path).
 * Returns the new text. An entry that exists keeps its other fields and gets the trust flag; every
 * other key in the file is left as it was. Text that isn't a JSON object throws (code UNPARSEABLE),
 * so Mako never overwrites a file it can't read.
 */
function withTrust(raw, dirs) {
  const keys = [...new Set((Array.isArray(dirs) ? dirs : [dirs]).map(trustKey))];
  if (!keys.length) throw new ClaudeTrustError('No folder to trust.', 'BAD_PATH');
  let data = {};
  if (raw !== null && raw !== undefined) {
    try { data = JSON.parse(String(raw)); } catch { throw new ClaudeTrustError("Claude Code's settings file is not valid JSON.", 'UNPARSEABLE'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ClaudeTrustError("Claude Code's settings file is not a JSON object.", 'UNPARSEABLE');
  }
  if (data.projects === undefined) data.projects = {};
  if (!data.projects || typeof data.projects !== 'object' || Array.isArray(data.projects)) {
    throw new ClaudeTrustError("Claude Code's settings file has a malformed projects entry.", 'UNPARSEABLE');
  }
  for (const key of keys) {
    const old = data.projects[key];
    const base = old && typeof old === 'object' && !Array.isArray(old) ? old : JSON.parse(JSON.stringify(TRUST_FIELDS));
    data.projects[key] = { ...base, hasTrustDialogAccepted: true };
  }
  return JSON.stringify(data, null, 2);
}

/** True when the text trusts `dir` (its exact key). */
function isTrusted(raw, dir) {
  try {
    const data = JSON.parse(String(raw));
    const entry = data && data.projects && data.projects[trustKey(dir)];
    return !!entry && entry.hasTrustDialogAccepted === true;
  } catch { return false; }
}

module.exports = { ClaudeTrustError, TRUST_FIELDS, isTrusted, trustKey, withTrust };
