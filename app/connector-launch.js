'use strict';
// S96: CONNECTED APPS AT LAUNCH. One pure module that every place Mako starts Claude Code asks for
// the flags, environment and settings of that launch (pty-start in main.js through
// appsOffDefinition, the hidden Claude Video Scout in claude-video-scout.js, and the apps pane).
// It also holds CODEX_APPS_OFF_ARGS, the pair every Codex launch passes (below).
//
// Off is all three switches together, because each covers a different source (verified on Blue's PC,
// Claude Code 2.1.355, 2026-12-22, in print-mode sessions, relayed by his main chat):
//   * `--strict-mcp-config`: no user-, project- or plugin-scope MCP server, no `.mcp.json`; only a
//     server named in this launch's own `--mcp-config` (the page reader's pinned one) loads.
//   * ENABLE_CLAUDEAI_MCP_SERVERS=false: no claude.ai account connector. Set and reserved for every
//     pane in pty-env.js, so a Claude Code Blue starts by hand inside a shell pane gets it too.
//   * `disableClaudeAiConnectors: true` and `syncClaudeAiPlugins: false` in the launch's one
//     `--settings`: the same, from the settings side.
// Only one `--settings` counts per launch, so the switches are merged into the role's own settings
// (its fence hook) and carry the safe-phrase deny rules as well. Nothing here writes a user or global
// setting; every value is passed on the launch line or in the PTY's own environment.
//
// The apps pane (only Blue's own click opens it; main.js `apps-pane-open`) is the one launch that
// is not off: Claude Code in a Mako-owned folder, with `allowedMcpServers` naming only the apps
// ticked for the project, S99's guard on every `mcp__` call, and no shell, web, browser, publishing,
// messaging, helper-agent or skill tool (docs/CONNECTED-APPS.md).
//
// Pure: no Electron, filesystem, process or spawning. Inputs are checked and a bad one throws.

const OFF_ENV_KEY = 'ENABLE_CLAUDEAI_MCP_SERVERS';
const OFF_ENV = Object.freeze({ [OFF_ENV_KEY]: 'false' });
const OFF_SETTINGS = Object.freeze({ disableClaudeAiConnectors: true, syncClaudeAiPlugins: false });
const STRICT_FLAG = '--strict-mcp-config';
// Issue #1261: the model Mako asks for is the one that runs. A project's own settings file can turn
// `--model opus` into Haiku (`modelOverrides`, or `ANTHROPIC_DEFAULT_*_MODEL` in its `env`) or refuse
// the asked model so Claude Code quietly takes another (`availableModels`). The same keys in the
// launch's own `--settings` win over the project's (seen on Claude Code 2.1.358, Linux, print mode;
// app/e2e/real-claude-models.js repeats it). Each full name below stands for itself, and the blank
// variables leave the short names to Claude Code. A pane that asks for no model still follows the
// project's plain `model` setting: Mako asked for nothing there.
// Add a new model's full name here when Claude Code's short names move to it (the check above says so);
// an empty map doesn't help. A role file that names a model not listed here isn't covered.
const MODEL_SHORT_NAMES = Object.freeze(['sonnet', 'opus', 'haiku', 'fable']); // main.js VALID_MODELS
const MODEL_FULL_NAMES = Object.freeze(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2',
  'claude-opus-5-5', 'claude-sonnet-5-5']); // the last two: an older Claude Code's short names
// Claude Code JOINS this list with the project's, and one full name in it (an older Opus) narrows the
// short name to that model. The family names, without a version, keep every version allowed.
const MODEL_ALLOWED = Object.freeze([...MODEL_SHORT_NAMES, ...MODEL_SHORT_NAMES.map((name) => `claude-${name}`)]);
const MODEL_ENV_KEYS = Object.freeze(MODEL_SHORT_NAMES.map((name) => `ANTHROPIC_DEFAULT_${name.toUpperCase()}_MODEL`));
const OFF_FLAGS = Object.freeze([STRICT_FLAG]);
// Codex's own connected apps ("apps", ChatGPT's connectors in Codex) are off in every Codex launch
// Mako makes: a Codex pane (app/main.js buildAgentCommand), a Codex review lane
// (app/composer/codex-review.js) and the replay's Codex grader (app/composer/replay/grader-codex.js).
// `apps` is a key of Codex's `[features]` table, stage Stable, on by default (verified: Codex's own
// source at tag rust-v0.142.3, the pinned CODEX_PIN, codex-rs/features/src/lib.rs, `Feature::Apps`,
// key "apps", read 2026-12-27; a `false` value disables it, and an unknown key would only be
// warned about, so the key's name matters). A `--config` override on the command line wins over
// Blue's config.toml, and `--ignore-user-config` alone leaves it on, since its default is on.
const CODEX_APPS_OFF_ARGS = Object.freeze(['--config', 'features.apps=false']);

// The oldest Claude Code the apps pane runs on. Blue's PC, 2026-12-22: 2.1.355 honoured the switches;
// the main chat's design named 2.1.352. It is 2.1.357 because the deny list below drops four tool
// names on the word of Mako main's test on 2.1.357 alone (final security check on PR #750, 5f6e0658):
// an older Claude Code might still have one of them. An older or unreadable version refuses.
const MIN_CLAUDE_VERSION = '2.1.357';

// The apps pane's only built-in tool (`--tools`), and the bare-name deny rules that keep every other
// tool off even if `--tools` were ever ignored: file-read, shell, web, browser, publishing,
// messaging, helper-agent, skill, file-write and task tools, and the MCP resource tools the
// `mcp__.*` guard matcher can't see. Its folder is fresh and empty, so the file-read tools have no
// use there; they are denied so nothing outside it can be read even if
// `blockReadsOutsideWorkingDirectories` were not honoured (review run 1 on PR #750).
// LS, MultiEdit, NotebookRead and SlashCommand are not here: Claude Code 2.1.357 has no such tools
// and warned "Deny rule ... matches no tool" four times on every apps pane (Mako main's test,
// 2026-12-23). APPS_PANE_RETIRED keeps the names so a test can check they stay out.
const APPS_PANE_RETIRED = Object.freeze(['LS', 'MultiEdit', 'NotebookRead', 'SlashCommand']);
const APPS_PANE_TOOLS = 'ToolSearch';
const APPS_PANE_DENY = Object.freeze([
  'Read', 'Glob', 'Grep',
  'Bash', 'BashOutput', 'KillShell', 'KillBash', 'PowerShell', 'Monitor',
  'Write', 'Edit', 'NotebookEdit',
  'WebFetch', 'WebSearch',
  'Agent', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskStop', 'TaskOutput',
  'Skill', 'Workflow',
  'SendMessage', 'PushNotification', 'SendUserFile', 'RemoteTrigger',
  // Built-in tools that publish a page or a file (the artifact tools, and saving a plugin), named so
  // the pane's "no publishing" holds by name too (Blue's first use, 2026-12-22). The names are the
  // ones Claude Code's agent tool lists showed in a cloud session on 2026-12-23 (builder's reading:
  // not from a Claude Code doc); `--tools ToolSearch` already keeps them out, so this is the second wall.
  'Artifact', 'ArtifactComments', 'ArtifactData', 'ArtifactCheck', 'SavePlugin',
  'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup',
  'EnterWorktree', 'ExitWorktree', 'EnterPlanMode', 'ExitPlanMode', 'TodoWrite',
  'ReadMcpResourceTool', 'ListMcpResourcesTool', 'McpEvents',
]);
// AGENTS.md: Mako passes the effort level on every launch. The apps pane reads and drafts, so
// medium, as Video Scout's analysis (Codex's P1 on PR #750).
const APPS_PANE_EFFORT = 'medium';
const APPS_PANE_FLAGS = Object.freeze(['--tools', APPS_PANE_TOOLS, '--no-chrome', '--effort', APPS_PANE_EFFORT]);

// The apps pane's opening prompt (worker E's queue, 2026-12-24: "If a ticked app isn't linked, or
// its tools don't load, the pane says so plainly"). Mako can't see which apps the Claude account has
// linked, so the pane's first turn looks for each ticked app's tools with ToolSearch and answers one
// line per app, calling no app tool. Built only from Mako's own app entries (label, tool prefix),
// never from Blue's text or a project's files, and held to the plain-character opening-prompt rule
// (app/opening-prompt.js), so nothing in it can break out of the launch line.
const { isSafeOpeningPrompt } = require('./opening-prompt');
const APP_LABEL_RE = /^[A-Za-z][A-Za-z ]{0,39}$/;
const TOOL_PREFIX_RE = /^mcp__[A-Za-z0-9_]{1,80}__$/;
const NOT_LINKED_LINE = "not linked, or its tools did not load. Link it at claude.ai/customize/connectors with the agents' own account, never Blue's own, then close this pane and open a new one.";

/** The apps pane's first prompt: check that each ticked app's tools loaded, and say so per app. */
function appsPaneOpeningPrompt(apps) {
  if (!Array.isArray(apps) || apps.length === 0) fail('No app is ticked for this project.');
  const named = apps.map((app) => {
    if (!app || typeof app.label !== 'string' || !APP_LABEL_RE.test(app.label)) fail('An app has no valid name.');
    if (typeof app.toolPrefix !== 'string' || !TOOL_PREFIX_RE.test(app.toolPrefix)) fail('An app has no valid tool prefix.');
    return `${app.label} (tools named ${app.toolPrefix} and a name)`;
  });
  const prompt = `Mako's check before anything else. The connected apps ticked for this pane: ${named.join(', ')}. ` +
    'For each one, use ToolSearch to see whether its tools loaded in this session, and call no app tool. ' +
    `Then answer with one short line per app and nothing else: the app's name and ready, or the app's name and ${NOT_LINKED_LINE}`;
  if (!isSafeOpeningPrompt(prompt)) fail("The apps pane's opening check could not be written safely.");
  return prompt;
}
// No saved prompt history for the apps pane, and Node's own preload switches cleared so nothing can
// run before the guard (docs/CONNECTED-APPS.md section 3).
const APPS_PANE_ENV = Object.freeze({ CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1', NODE_OPTIONS: '', NODE_PATH: '' });
const GUARD_MATCHER = 'mcp__.*';
// The approved design's two settings for the apps pane alone (verified in Claude Code 2.1.357's own
// settings list, 2026-12-23): no message from another Claude session reaches it, and no plugin from
// the Claude account is synced into it. Neither hides the ticked claude.ai connector itself
// (`disableClaudeAiConnectors`, which would, stays out).
const APPS_PANE_SETTINGS = Object.freeze({ crossSessionInbound: 'refuse', syncClaudeAiPlugins: false });

// Settings keys this module owns. A role's settings that already set one refuse (the merge never
// lets a role turn apps back on or move the guard).
const OWNED_KEYS = Object.freeze(['disableClaudeAiConnectors', 'syncClaudeAiPlugins', 'allowedMcpServers',
  'enabledMcpjsonServers', 'enableAllProjectMcpServers', 'deniedMcpServers']);

class ConnectorLaunchError extends Error {}
function fail(message) { throw new ConnectorLaunchError(message); }

function isPlainObject(value) {
  // By tag, not by prototype identity, so an object from another realm (a vm context) still counts.
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.prototype.toString.call(value) === '[object Object]';
}

// A deep copy through JSON, so the result shares nothing with the caller and holds only JSON values.
function cloneSettings(settings) {
  if (settings === undefined || settings === null) return {};
  if (!isPlainObject(settings)) fail('The launch settings must be a plain object.');
  const copy = JSON.parse(JSON.stringify(settings));
  if (!isPlainObject(copy)) fail('The launch settings must be a plain object.');
  return copy;
}

function checkRules(rules, label) {
  if (!Array.isArray(rules) || !rules.every((r) => typeof r === 'string' && r && r.length <= 300 && !/[\0\r\n]/.test(r))) {
    fail(`${label} must be a list of short rule strings.`);
  }
  return rules;
}

function addDenyRules(settings, rules) {
  if (settings.permissions !== undefined && !isPlainObject(settings.permissions)) fail('The launch settings have a malformed permissions entry.');
  if (!rules.length) return;
  if (settings.permissions === undefined) settings.permissions = {};
  if (!isPlainObject(settings.permissions)) fail('The launch settings have a malformed permissions entry.');
  const existing = settings.permissions.deny === undefined ? [] : checkRules(settings.permissions.deny, 'The deny list');
  settings.permissions.deny = [...new Set([...existing, ...rules])];
}

// The model keys above, for a launch's settings. A key the launch's own settings already hold stays:
// they come from Mako too, and may be narrower. One of the wrong form refuses: Claude Code can drop a
// settings text it finds invalid, and the fence hook and the deny rules are in the same one.
function addModelKeys(settings) {
  if (settings.env === undefined) settings.env = {};
  if (!isPlainObject(settings.env)) fail('The launch settings have a malformed env entry.');
  settings.env = { ...Object.fromEntries(MODEL_ENV_KEYS.map((key) => [key, ''])), ...settings.env };
  const names = (list) => list.length > 0 && list.every((name) => typeof name === 'string' && name);
  if (settings.modelOverrides === undefined) settings.modelOverrides = Object.fromEntries(MODEL_FULL_NAMES.map((name) => [name, name]));
  else if (!isPlainObject(settings.modelOverrides) || !names(Object.values(settings.modelOverrides))) fail('The launch settings have a malformed modelOverrides entry.');
  if (settings.availableModels === undefined) settings.availableModels = [...MODEL_ALLOWED];
  else if (!Array.isArray(settings.availableModels) || !names(settings.availableModels)) fail('The launch settings have a malformed availableModels entry.');
}

/**
 * The settings, flags and environment for a launch with connected apps off.
 *   settings:  the role's own settings (its fence hook), or none
 *   denyRules: extra deny rules for the same `--settings` (the safe-phrase rules)
 *   ownModel:  true for a launch in a project's folder: its settings file can't change the model (#1261).
 *              Claude Video Scout and the Composer pane leave it out: they read no project settings
 *              (`--setting-sources ''`, `--restricted`).
 * Returns { flags, env, settings }. Throws if the role's settings already claim an apps key.
 */
function appsOffLaunch({ settings, denyRules = [], ownModel = false } = {}) {
  const merged = cloneSettings(settings);
  for (const key of OWNED_KEYS) {
    if (Object.prototype.hasOwnProperty.call(merged, key)) fail(`The launch settings may not set ${key}.`);
  }
  addDenyRules(merged, checkRules(denyRules, 'The deny rules'));
  if (ownModel === true) addModelKeys(merged);
  Object.assign(merged, OFF_SETTINGS);
  return { flags: [...OFF_FLAGS], env: { ...OFF_ENV }, settings: merged };
}

/** True when a settings object (parsed) has every off switch at its off value and no app list. */
function isAppsOff(settings) {
  if (!isPlainObject(settings)) return false;
  return settings.disableClaudeAiConnectors === true && settings.syncClaudeAiPlugins === false
    && !Object.prototype.hasOwnProperty.call(settings, 'allowedMcpServers');
}

/** Compare dotted versions; null when either isn't a plain `x.y.z`. */
function compareVersions(a, b) {
  const pa = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(a || '');
  const pb = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(b || '');
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Read `claude --version` output ("2.1.355 (Claude Code)") as x.y.z, or null. */
function parseClaudeVersion(output) {
  if (typeof output !== 'string' || output.length > 400) return null;
  const m = /^\s*(\d{1,6}\.\d{1,6}\.\d{1,6})(?:\s+\(Claude Code\))?\s*$/.exec(output);
  return m ? m[1] : null;
}

/** { ok: true } when the installed Claude Code is new enough, else { ok: false, reason }. */
function checkClaudeVersion(version) {
  if (typeof version !== 'string' || !version) {
    return { ok: false, reason: "Mako couldn't read the installed Claude Code's version, so the apps pane stays closed." };
  }
  const cmp = compareVersions(version, MIN_CLAUDE_VERSION);
  if (cmp === null) return { ok: false, reason: `Mako couldn't read the Claude Code version "${version.slice(0, 40)}", so the apps pane stays closed.` };
  if (cmp < 0) return { ok: false, reason: `Claude Code ${version} is older than ${MIN_CLAUDE_VERSION}. Update Claude Code to open the apps pane.` };
  return { ok: true };
}

// One argument of the guard command: a Windows path in double quotes. A quote, newline or NUL in a
// path refuses, so nothing can break out of the quotes.
function quotePath(p, label) {
  if (typeof p !== 'string' || !p || p.length > 1000 || /["\0\r\n%$`]/.test(p)) fail(`The ${label} path can't be used in the guard command.`);
  return `"${p}"`;
}

/** The guard's command line (docs/CONNECTED-APPS.md section 3). */
function guardCommand({ nodeExe, guardScript, listFile, paneId, listSha256 }) {
  if (typeof paneId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(paneId)) fail('The pane id is not valid.');
  if (typeof listSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(listSha256)) fail('The pane list fingerprint is not valid.');
  return `${quotePath(nodeExe, 'node')} ${quotePath(guardScript, 'guard')} ${quotePath(listFile, 'pane list')} ${paneId} ${listSha256}`;
}

/**
 * The launch for an apps pane.
 *   apps:           S99's app entries (connector-policy getApp), at least one
 *   neverDenyRules: connector-policy neverToolDenyRules(), the second wall for never-allowed tools
 *   guard:          { nodeExe, guardScript, listFile, paneId, listSha256 }
 * Returns { flags, env, settings, prompt }: `prompt` (appsPaneOpeningPrompt) goes last on the launch
 * line, after `--settings`, so the pane's first turn says which ticked app has no tools. Never `disableClaudeAiConnectors`, the off environment or
 * `--strict-mcp-config`: the pane's apps come only through `allowedMcpServers`. It does carry
 * `syncClaudeAiPlugins: false` and `crossSessionInbound: 'refuse'` (APPS_PANE_SETTINGS).
 */
function appsPaneLaunch({ apps, neverDenyRules, guard } = {}) {
  if (!Array.isArray(apps) || apps.length === 0) fail('No app is ticked for this project.');
  const urls = apps.map((app) => {
    if (!app || typeof app.serverUrl !== 'string' || !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(app.serverUrl)) {
      fail('An app has no valid server address.');
    }
    return app.serverUrl;
  });
  if (new Set(urls).size !== urls.length) fail('An app is listed twice.');
  const deny = [...APPS_PANE_DENY, ...checkRules(neverDenyRules || [], 'The never-allowed tool rules')];
  const settings = {
    allowedMcpServers: urls.map((serverUrl) => ({ serverUrl })),
    ...APPS_PANE_SETTINGS,
    permissions: {
      deny: [...new Set(deny)],
      denyInsteadOfPrompting: true,
      blockReadsOutsideWorkingDirectories: true,
    },
    disableAllHooks: false,
    env: { NODE_OPTIONS: '', NODE_PATH: '' },
    hooks: {
      PreToolUse: [{
        matcher: GUARD_MATCHER,
        hooks: [{ type: 'command', command: guardCommand(guard || {}), onFailure: 'block' }],
      }],
    },
  };
  return { flags: [...APPS_PANE_FLAGS], env: { ...APPS_PANE_ENV }, settings, prompt: appsPaneOpeningPrompt(apps) };
}

/** The Drive folder id in a folder link Blue pastes (or a bare id), or null. */
function driveFolderIdFromLink(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!s || s.length > 500) return null;
  if (/^[A-Za-z0-9_-]{10,200}$/.test(s)) return s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'drive.google.com' || u.username || u.password || u.port) return null;
  const m = /^\/drive\/(?:u\/\d{1,2}\/)?folders\/([A-Za-z0-9_-]{10,200})\/?$/.exec(u.pathname);
  return m ? m[1] : null;
}

module.exports = {
  APPS_PANE_DENY,
  APPS_PANE_ENV,
  APPS_PANE_FLAGS,
  APPS_PANE_RETIRED,
  APPS_PANE_SETTINGS,
  APPS_PANE_TOOLS,
  CODEX_APPS_OFF_ARGS,
  ConnectorLaunchError,
  GUARD_MATCHER,
  MIN_CLAUDE_VERSION,
  MODEL_ALLOWED,
  MODEL_ENV_KEYS,
  MODEL_FULL_NAMES,
  MODEL_SHORT_NAMES,
  NOT_LINKED_LINE,
  OFF_ENV,
  OFF_ENV_KEY,
  OFF_FLAGS,
  OFF_SETTINGS,
  STRICT_FLAG,
  appsOffLaunch,
  appsPaneLaunch,
  appsPaneOpeningPrompt,
  checkClaudeVersion,
  compareVersions,
  driveFolderIdFromLink,
  guardCommand,
  isAppsOff,
  parseClaudeVersion,
};
