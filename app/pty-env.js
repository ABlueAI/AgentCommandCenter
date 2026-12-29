'use strict';
// PTY ENVIRONMENT CONSTRUCTION BOUNDARY.
//
// P1 hardens the existing, owned pty-start boundary. It adds no subsystem or dependency, so the
// OSS procurement gate does not reopen. Fenced roles receive a Windows environment built from an
// EMPTY object and this exact Tier 1 allowlist. Unfenced panes begin with the pre-P1 environment
// expression from stripAdmissionEnv(baseEnv), with one deliberate correction: only printable-ASCII
// ambient names survive, and every ASCII-case-insensitive variant of a main-owned name is removed
// before explicit values are layered. Values are never inspected or transformed.
//
// Pure: no Electron, process, filesystem, logging, or spawning. Environment values are never
// inspected, transformed, or emitted here.

const { stripAdmissionEnv } = require('./admission-budget-config');
const { CONTROLLED_WEBFETCH } = require('./role-fence-policy');
const { ROLE_ARG_ENV, ROLE_SETTINGS_ENV } = require('./role-definition-resolver');
const { POLICY_ENV_KEY } = require('./page-reader');
// S06: the ABlueAgent GitHub identity for unfenced agent panes (agent-git-env.js).
const { AGENT_GIT_ENV_KEYS, buildAgentGitEnv } = require('./agent-git-env');
// S96: connected apps off. ENABLE_CLAUDEAI_MCP_SERVERS=false is set for EVERY pane (a shell pane
// too, so a Claude Code Blue starts there by hand gets no account connector) and reserved, so no
// ambient spelling can turn it back on. The apps pane alone leaves it unset (still reserved) and gets
// its own entries instead (app/connector-launch.js).
const { OFF_ENV, OFF_ENV_KEY, APPS_PANE_ENV } = require('./connector-launch');
// S80 part 2, step 4b: a Composer lane's receipt file (composer/receipt-hook.js reads it in its Stop
// hook). Reserved for EVERY pane, so no ambient spelling points a pane's hook at a file; emitted only
// for the lane pane main names, as one path receipt-hook.isReceiptFile accepts, and never for a fenced
// role, Video Scout or the apps pane.
const { FILE_ENV: RECEIPT_FILE_ENV_KEY, isReceiptFile } = require('./composer/receipt-hook');
// S80 part 2b: a Composer lane worker's write check (composer/write-hook.js reads these two names:
// the write route's pipe and the pane's own `lane-writer` token, from composer/write-wiring.js
// openPane). Reserved for EVERY pane, so no ambient or inherited spelling reaches one; emitted only
// for the lane pane main names, both or neither, as a pipe name the hook accepts and a token of 64
// lower-case hex characters, and never for a fenced role, Video Scout or the apps pane. Neither name
// looks like a credential, so the subprocess scrub leaves them for the hook.
const { PIPE_ENV: LANE_WRITE_PIPE_ENV_KEY, REF_ENV: LANE_WRITE_REF_ENV_KEY, isWritePipeName } = require('./composer/write-hook');
const LANE_WRITE_ENV_KEYS = Object.freeze([LANE_WRITE_PIPE_ENV_KEY, LANE_WRITE_REF_ENV_KEY]);
// S80 part 2b, step 4: a Composer lane worker's own "ask" token (composer/ask-wiring.js openPane),
// which the lane's --mcp-config hands to the shim. Reserved for EVERY pane; emitted only for the lane
// pane main names, as 64 lower-case hex characters, never for a fenced role, Video Scout, the apps
// pane or a pane that also holds the Composer's own token, so one pane never holds both kinds.
const { ASK_PANE_REF_ENV: LANE_ASK_REF_ENV_KEY, ASK_ENV_NAMES: LANE_ASK_ENV_KEYS, MCP_CONFIG_ENV: LANE_MCP_CONFIG_ENV_KEY } = require('./composer/ask-wiring');
// S80 part 2b, step 4 (fifth piece): that lane pane's `--mcp-config` text (main.js laneReceiptPart puts
// it on the role definition as laneMcpConfigArg). Reserved for EVERY pane, so no ambient spelling can
// add an MCP server to a launch; emitted only together with the ask token above, as a bounded string,
// so a pane never gets the worker's server without its own token, nor the token without the server.
const LANE_MCP_CONFIG_MAX = 8000;

// Blue-approved Tier 1 allowlist, 2026-08-25. Matching is ASCII-case-insensitive because every
// approved name is ASCII and Unicode case folding would admit non-Windows-equivalent aliases. A
// copied entry keeps its source spelling and exact value.
const FENCED_ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'SystemDrive',
  'ComSpec',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'ProgramData',
  'PSModulePath',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
]);

const PANE_STATUS_ENV_KEYS = Object.freeze([
  'BLUE_HELM_PANE_STATUS_PIPE',
  // S31 item 2: was BLUE_HELM_PANE_STATUS_TOKEN. Since Claude Code 2.1.251 the subprocess scrub
  // (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1, always set) removes variables whose NAME looks like a
  // credential (its docs' example: NPM_TOKEN) from Bash commands and hooks, so the reporter hook never
  // got its pane selector and every badge stayed "unknown". The name must not look like a credential.
  'BLUE_HELM_PANE_STATUS_PANE_REF',
]);
// S80 part 2: the Composer pane's dispatch connection (composer/composer-wiring.js, whose
// DISPATCH_ENV_NAMES must equal this list; its test checks). Reserved for EVERY pane, so no ambient or
// inherited spelling reaches one; only the Composer pane main names gets its own token, as
// MAKO_DISPATCH_PANE_REF (a name that doesn't look like a credential, so the subprocess scrub keeps
// it), and never a fenced role or Video Scout. The pipe and token names are set by the pane's
// --mcp-config for the shim alone, never here.
const COMPOSER_DISPATCH_ENV_KEYS = Object.freeze(['MAKO_DISPATCH_PIPE', 'MAKO_DISPATCH_TOKEN', 'MAKO_DISPATCH_PANE_REF']);
const COMPOSER_PANE_REF_ENV_KEY = 'MAKO_DISPATCH_PANE_REF';
const COMPOSER_TOKEN_RE = /^[0-9a-f]{64}$/;
const SUBPROCESS_SCRUB_ENV_KEY = 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB';
const GEMINI_ENV_KEY = 'GEMINI_API_KEY';
// Controlled-WebFetch mode (see role-fence-policy.js). ALWAYS reserved, for every pane, so no ambient or
// inherited spelling can supply it; emitted only for a fenced pane and only with one of the two values
// main can issue. Any other value is simply not emitted, and the hook refuses WebFetch on a missing mode.
const WEBFETCH_MODE_ENV_KEY = CONTROLLED_WEBFETCH.modeEnvKey;
// The page reader alone: Claude Code keeps an over-long MCP result in its context, cut, instead of in
// a file outside the fence (see buildMainIssuedEnv). Emitted, and so reserved, only for that pane.
const LARGE_OUTPUT_FILES_ENV_KEY = 'ENABLE_MCP_LARGE_OUTPUT_FILES';
const LARGE_OUTPUT_FILES_OFF = '0';
// Claude Code cuts only when the counted tokens (its countTokens call) are over this limit, then at
// this many tokens times 4 characters of text, adding a notice of about 330. A result at or under the
// limit goes through uncut, whatever its length. Any tool result whose JSON form is over 100,000
// characters goes to a file, and JSON adds one character for every quote, newline and backslash. At
// 16,000, an uncut result at an assumed worst 5 characters a token (80,000) and a cut one (64,000)
// both leave a page snapshot's escaping room (app/pty-env.test.js measures both).
const MCP_OUTPUT_TOKENS_ENV_KEY = 'MAX_MCP_OUTPUT_TOKENS';
const PAGE_READER_MCP_OUTPUT_TOKENS = '16000';
const WEBFETCH_MODE_VALUES = Object.freeze([CONTROLLED_WEBFETCH.origin, CONTROLLED_WEBFETCH.disabledMode]);

function foldAsciiWindowsEnvName(name) {
  if (typeof name !== 'string' || !/^[\x20-\x7E]+$/.test(name)) return null;
  return name.replace(/[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Copy only allowlisted, printable-ASCII Windows environment entries from baseEnv.
 *
 * `allowedNames` is injectable only so the negative-control test can deliberately admit its poison
 * and prove the detector observes it. Production buildPtyEnv always supplies the frozen Tier 1 list.
 * A synthetic object can contain case-colliding keys even though a real Windows environment cannot;
 * first insertion wins so the output never contains two Windows-equivalent names.
 */
function copyAllowedWindowsEnv(baseEnv, allowedNames) {
  const source = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};
  const approved = Array.isArray(allowedNames) ? allowedNames : FENCED_ENV_ALLOWLIST;
  const approvedFolded = new Set(approved.map(foldAsciiWindowsEnvName).filter(Boolean));
  const copiedFolded = new Set();
  const out = {};

  for (const name of Object.keys(source)) {
    const folded = foldAsciiWindowsEnvName(name);
    if (!folded) continue;
    if (!approvedFolded.has(folded) || copiedFolded.has(folded)) continue;
    if (typeof source[name] !== 'string') continue;
    out[name] = source[name];
    copiedFolded.add(folded);
  }
  return out;
}

/**
 * Return a fresh copy containing only printable-ASCII names and excluding every
 * ASCII-case-insensitive variant of `reservedNames`.
 *
 * This intentionally does not deduplicate unrelated ambient-vs-ambient variants. Changing which
 * Path/PATH, TEMP/Temp, or other unfenced value wins would be a separate launch-behaviour change.
 * Values are copied exactly without a type check; the boundary applies to names only.
 */
function omitReservedWindowsEnv(baseEnv, reservedNames) {
  const source = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};
  const reservedFolded = new Set((reservedNames || []).map(foldAsciiWindowsEnvName).filter(Boolean));
  // A null prototype makes `__proto__` an ordinary ambient key during the copy. The returned spread
  // is a plain object and preserves that own property without invoking Object.prototype's setter.
  const out = Object.create(null);

  for (const name of Object.keys(source)) {
    const folded = foldAsciiWindowsEnvName(name);
    if (!folded || reservedFolded.has(folded)) continue;
    out[name] = source[name];
  }
  return { ...out };
}

/**
 * Build explicit main-issued entries and the complete name set they own for this call.
 *
 * `Object.keys(mainIssued)` makes every emitted key reserved by construction. Pane-status names are
 * owned even when enrollment supplies no string value; Video Scout similarly owns Gemini even when
 * safeStorage supplies no valid key, preventing ambient fallback in both absent-value cases. The
 * controlled-WebFetch mode and page-reader policy names are owned for every pane, emitted or not.
 */
function buildMainIssuedEnv({ videoScout, geminiKey, paneStatusEnv, fencedRole, webFetchMode, pageReaderPolicy, agentGit, agentGitToken, roleDefinition, composerDispatch, appsPane, laneReceipt, laneWriter, laneAsker }) {
  const mainIssued = { [SUBPROCESS_SCRUB_ENV_KEY]: '1' };
  // S96: apps off, unless this is the apps pane (strictly true, from main's own launch only).
  if (appsPane === true) Object.assign(mainIssued, APPS_PANE_ENV);
  else Object.assign(mainIssued, OFF_ENV);
  // S06: an agent pane (main decides, from the classified launch) owns every GitHub/git identity name,
  // emitted or not, so an ambient GH_TOKEN or GIT_CONFIG_* can never stand in for the agent's own.
  // Never for a fenced role or Video Scout, whatever the caller passes.
  const agentPane = agentGit === true && fencedRole !== true && videoScout !== true;
  if (agentPane) Object.assign(mainIssued, buildAgentGitEnv(agentGitToken));
  if (videoScout && typeof geminiKey === 'string' && geminiKey) {
    mainIssued[GEMINI_ENV_KEY] = geminiKey;
  }
  // Pane status owns exactly these two transport names. Copying an arbitrary enrollment object here
  // would let a future/corrupt controller overwrite the forced scrub, Video Scout key, or Tier 1.
  if (paneStatusEnv && typeof paneStatusEnv === 'object') {
    for (const name of PANE_STATUS_ENV_KEYS) {
      if (typeof paneStatusEnv[name] === 'string') mainIssued[name] = paneStatusEnv[name];
    }
  }
  if (fencedRole === true && WEBFETCH_MODE_VALUES.indexOf(webFetchMode) !== -1) {
    mainIssued[WEBFETCH_MODE_ENV_KEY] = webFetchMode;
  }
  if (fencedRole === true && typeof pageReaderPolicy === 'string' && pageReaderPolicy !== '') {
    mainIssued[POLICY_ENV_KEY] = pageReaderPolicy;
    // Worker F item 4c: a very long page. Claude Code (read in its 2.1.42 cli.js; the 2.1.358 build
    // carries both names, its handling not read) saves an MCP result over MAX_MCP_OUTPUT_TOKENS (25,000
    // counted tokens by default) to a file under its own projects folder and tells the model to Read it
    // there; the fence refuses that Read, since the file is outside the sandbox, so the page was lost.
    // With ENABLE_MCP_LARGE_OUTPUT_FILES=0 it cuts the result in place instead, at 4 characters a token,
    // and adds its "[OUTPUT TRUNCATED ...]" notice. Every tool result whose JSON form is over 100,000
    // characters is saved to the same folder all the same, so the token limit is set to 16,000: the cut
    // happens only over the counted limit, so a result just under it (up to about 80,000 characters at 5
    // a token) and a 64,000-character cut, each with its JSON escaping, stay under 100,000. The fence is
    // unchanged.
    mainIssued[LARGE_OUTPUT_FILES_ENV_KEY] = LARGE_OUTPUT_FILES_OFF;
    mainIssued[MCP_OUTPUT_TOKENS_ENV_KEY] = PAGE_READER_MCP_OUTPUT_TOKENS;
  }
  if (typeof roleDefinition?.roleArg === 'string' && roleDefinition.roleArg) {
    mainIssued[ROLE_ARG_ENV] = roleDefinition.roleArg;
  }
  // S96: a bare Claude Code pane has no role text but still one `--settings` (the apps-off switches).
  if (typeof roleDefinition?.settingsArg === 'string' && roleDefinition.settingsArg) {
    mainIssued[ROLE_SETTINGS_ENV] = roleDefinition.settingsArg;
  }
  // Only the one token-shaped value, only for an unfenced pane that isn't Video Scout.
  const composerRef = composerDispatch && typeof composerDispatch === 'object' ? composerDispatch[COMPOSER_PANE_REF_ENV_KEY] : undefined;
  if (fencedRole !== true && videoScout !== true && typeof composerRef === 'string' && COMPOSER_TOKEN_RE.test(composerRef)) {
    mainIssued[COMPOSER_PANE_REF_ENV_KEY] = composerRef;
  }
  const receiptFile = laneReceipt && typeof laneReceipt === 'object' ? laneReceipt[RECEIPT_FILE_ENV_KEY] : undefined;
  if (fencedRole !== true && videoScout !== true && appsPane !== true && isReceiptFile(receiptFile)) {
    mainIssued[RECEIPT_FILE_ENV_KEY] = receiptFile;
  }
  const writePipe = laneWriter && typeof laneWriter === 'object' ? laneWriter[LANE_WRITE_PIPE_ENV_KEY] : undefined;
  const writeRef = laneWriter && typeof laneWriter === 'object' ? laneWriter[LANE_WRITE_REF_ENV_KEY] : undefined;
  if (fencedRole !== true && videoScout !== true && appsPane !== true
    && isWritePipeName(writePipe) && typeof writeRef === 'string' && COMPOSER_TOKEN_RE.test(writeRef)) {
    mainIssued[LANE_WRITE_PIPE_ENV_KEY] = writePipe;
    mainIssued[LANE_WRITE_REF_ENV_KEY] = writeRef;
  }
  const askRef = laneAsker && typeof laneAsker === 'object' ? laneAsker[LANE_ASK_REF_ENV_KEY] : undefined;
  if (fencedRole !== true && videoScout !== true && appsPane !== true && !(COMPOSER_PANE_REF_ENV_KEY in mainIssued)
    && typeof askRef === 'string' && COMPOSER_TOKEN_RE.test(askRef)) {
    mainIssued[LANE_ASK_REF_ENV_KEY] = askRef;
    const mcpConfigArg = roleDefinition && roleDefinition.laneMcpConfigArg;
    if (typeof mcpConfigArg === 'string' && mcpConfigArg && mcpConfigArg.length <= LANE_MCP_CONFIG_MAX) {
      mainIssued[LANE_MCP_CONFIG_ENV_KEY] = mcpConfigArg;
    }
  }
  const reservedNames = [...new Set([
    ...Object.keys(mainIssued),
    ...PANE_STATUS_ENV_KEYS,
    ...(videoScout ? [GEMINI_ENV_KEY] : []),
    ...(agentPane ? AGENT_GIT_ENV_KEYS : []),
    WEBFETCH_MODE_ENV_KEY,
    POLICY_ENV_KEY,
    ROLE_ARG_ENV, ROLE_SETTINGS_ENV,
    ...COMPOSER_DISPATCH_ENV_KEYS,
    RECEIPT_FILE_ENV_KEY,
    ...LANE_WRITE_ENV_KEYS,
    ...LANE_ASK_ENV_KEYS,
    LANE_MCP_CONFIG_ENV_KEY,
    OFF_ENV_KEY,
    ...(appsPane === true ? Object.keys(APPS_PANE_ENV) : []),
  ])];
  return { mainIssued, reservedNames };
}

/**
 * Construct the exact environment handed to pty.spawn.
 *
 * `fencedRole` is computed in main from the standing predicate:
 *   !opts.videoScout && opts.role && FENCED_ROLES.has(opts.role)
 */
function buildPtyEnv({ baseEnv, fencedRole, videoScout, geminiKey, paneStatusEnv, webFetchMode, pageReaderPolicy, agentGit, agentGitToken, roleDefinition, composerDispatch, appsPane, laneReceipt, laneWriter, laneAsker }) {
  const source = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};
  const { mainIssued, reservedNames } = buildMainIssuedEnv({
    videoScout, geminiKey, paneStatusEnv, fencedRole, webFetchMode, pageReaderPolicy, agentGit, agentGitToken, roleDefinition, composerDispatch, appsPane, laneReceipt, laneWriter, laneAsker,
  });
  // S96: the apps pane starts from the same Tier 1 allowlist as a fenced role (no tokens, no git
  // identity, nothing ambient beyond what Windows and Claude Code need).
  const ambientBase = (fencedRole || appsPane === true)
    ? copyAllowedWindowsEnv(source, FENCED_ENV_ALLOWLIST)
    : stripAdmissionEnv(source);
  const ambient = omitReservedWindowsEnv(ambientBase, reservedNames);

  // Main-issued entries are constructed first and ambient remains last, preserving the reviewed
  // object shape. Correctness does not depend on collision order: only printable-ASCII ambient names
  // survive, and every emitted or absent-but-owned main key is removed case-insensitively first.
  return {
    ...mainIssued,
    ...ambient,
  };
}

const api = {
  PANE_STATUS_ENV_KEYS,
  LARGE_OUTPUT_FILES_ENV_KEY,
  MCP_OUTPUT_TOKENS_ENV_KEY,
  PAGE_READER_MCP_OUTPUT_TOKENS,
  COMPOSER_DISPATCH_ENV_KEYS,
  LANE_WRITE_ENV_KEYS,
  LANE_ASK_ENV_KEYS,
  LANE_MCP_CONFIG_ENV_KEY,
  LANE_MCP_CONFIG_MAX,
  FENCED_ENV_ALLOWLIST,
  copyAllowedWindowsEnv,
  omitReservedWindowsEnv,
  buildMainIssuedEnv,
  buildPtyEnv,
};
if (typeof module === 'object' && module.exports) module.exports = api;
