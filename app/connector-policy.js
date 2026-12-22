'use strict';

// The connected apps Mako knows and the exact tools each may use (S99; docs/CONNECTED-APPS.md,
// section 2).
//
// The first part is a port of brendanlong/clawed-abode src/lib/mcp-tool-filter.ts (MIT), pinned at
// 93c5610eea4bbc586e16886b1de5f1f31f14759e; licence in LICENSES/MIT-clawed-abode.txt and
// THIRD-PARTY-NOTICES.md. Its logic is unchanged. The one change: upstream's zod schema
// (mcpToolFilterSchema) is written as a plain function with the same rules and the same
// safeParse result shape, because Mako doesn't ship zod and this path takes no new dependency.
//
// Upstream lets a server it has no filter for through. The wrapper below (isToolAllowed,
// buildPaneList) refuses an app Mako doesn't list.

const path = require('node:path');

// ---- Port of mcp-tool-filter.ts ---------------------------------------------------------------

function isToolNameList(value) {
  return (
    Array.isArray(value) &&
    value.length <= 1000 &&
    value.every((tool) => typeof tool === 'string' && tool.length >= 1 && tool.length <= 500)
  );
}

/**
 * Which of an MCP server's tools the agent gets. `allowed` is the allowlist; `hidden` is every
 * other tool the server listed when the filter was saved. A tool in neither is still blocked.
 */
const mcpToolFilterSchema = Object.freeze({
  safeParse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: new Error('Expected an object') };
    }
    const { allowed, hidden } = value;
    if (!isToolNameList(allowed) || !isToolNameList(hidden)) {
      return { success: false, error: new Error('allowed and hidden must be lists of tool names') };
    }
    if (hidden.some((tool) => allowed.includes(tool))) {
      return { success: false, error: new Error('A tool cannot be both allowed and hidden') };
    }
    return { success: true, data: { allowed: [...allowed], hidden: [...hidden] } };
  },
});

/** Claude Code's rule for turning a server or tool name into part of a tool id. */
function normalizeForToolId(name) {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function toolIdPrefix(serverName) {
  return `mcp__${normalizeForToolId(serverName)}__`;
}

/** The id Claude Code gives an MCP tool, e.g. `mcp__todoist__add-tasks`. */
function mcpToolId(serverName, toolName) {
  return toolIdPrefix(serverName) + normalizeForToolId(toolName);
}

/** Deny rules that remove every filtered server's known, non-allowed tools from context. */
function mcpToolDenyRules(servers) {
  return servers
    .flatMap((server) => ((server.toolFilter && server.toolFilter.hidden) || []).map((tool) => mcpToolId(server.name, tool)))
    .sort();
}

/**
 * Whether a tool call must be refused: it belongs to a filtered server and isn't on that server's
 * allowlist. Fails closed for tools the filter has never seen. The owner is the server with the
 * longest matching prefix; every entry for the owner must allow the tool.
 */
function isMcpToolBlocked(servers, toolId) {
  const ownerPrefix = servers
    .map((server) => toolIdPrefix(server.name))
    .filter((prefix) => toolId.startsWith(prefix))
    .reduce((longest, prefix) => (longest && longest.length >= prefix.length ? longest : prefix), null);
  return servers.some(
    (server) =>
      toolIdPrefix(server.name) === ownerPrefix &&
      server.toolFilter &&
      !server.toolFilter.allowed.some((tool) => mcpToolId(server.name, tool) === toolId),
  );
}

/** The filter that allows exactly `allowed` out of the tools a server listed. */
function buildMcpToolFilter(tools, allowed) {
  const names = tools.map((tool) => tool.name);
  return {
    allowed: names.filter((name) => allowed.has(name)),
    hidden: names.filter((name) => !allowed.has(name)),
  };
}

// ---- Mako's app list ---------------------------------------------------------------------------

// Every name below comes from public pages, not from Blue's PC (not verified on a live
// connector). Blue's main chat confirms them on his PC before first use; a correction changes only
// this entry and docs/CONNECTED-APPS.md.
const GOOGLE_DRIVE = deepFreeze({
  id: 'google-drive',
  label: 'Google Drive',
  serverUrl: 'https://drivemcp.googleapis.com/mcp/v1',
  serverName: 'claude.ai Google Drive',
  source: 'claudeai',
  toolPrefix: 'mcp__claude_ai_Google_Drive__',
  readTools: [
    'search_files',
    'list_recent_files',
    'get_file_metadata',
    'get_file_permissions',
    'read_file_content',
    'list_file_revisions',
    'list_shared_drives',
    'get_shared_drive_metadata',
  ],
  draftTools: ['create_file'],
  // Each rule: the argument must be a string exactly equal to the named setting's value.
  argRules: [{ tool: 'create_file', arg: 'parentId', equalsSetting: 'driveFolderId' }],
  neverTools: [
    'share_file',
    'request_access',
    'add_comment_reply',
    'trash_file',
    'update_file',
    'upload_file_revision',
    'copy_file',
    'resolve_comment_thread',
    'download_file_content',
  ],
});

const APPS = Object.freeze([GOOGLE_DRIVE]);

const PANE_LIST_VERSION = 1;
const PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const DRIVE_FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;

function deepFreeze(value) {
  for (const inner of Object.values(value)) {
    if (inner && typeof inner === 'object') deepFreeze(inner);
  }
  return Object.freeze(value);
}

/** The app entry for an id, or null. Compares ids; never indexes an object by the caller's key. */
function getApp(id) {
  if (typeof id !== 'string') return null;
  return APPS.find((app) => app.id === id) || null;
}

/** The server entries the ported filter reads: every known app, filtered to read and draft tools. */
function filterServers() {
  return APPS.map((app) => ({
    name: app.serverName,
    toolFilter: { allowed: [...app.readTools, ...app.draftTools], hidden: [...app.neverTools] },
  }));
}

/**
 * Whether Mako's policy allows a tool id at all (before argument rules and before the profile).
 * The ported filter refuses an unlisted tool of a known app; the wrapper refuses every tool of an
 * app Mako doesn't know, which upstream would let through.
 */
function isToolAllowed(toolId) {
  if (typeof toolId !== 'string') return false;
  const app = APPS.find((entry) => toolId.startsWith(entry.toolPrefix));
  if (!app) return false;
  return !isMcpToolBlocked(filterServers(), toolId);
}

function fail(message) {
  throw new Error(message);
}

/**
 * The pane list the guard reads (docs/CONNECTED-APPS.md, section 4). Throws one plain sentence on
 * bad input. The list carries only tools the ported filter allows.
 */
function buildPaneList({ apps, driveFolderId = null, paneId, logFile } = {}) {
  if (typeof paneId !== 'string' || !PANE_ID_PATTERN.test(paneId)) fail('The pane id is not valid.');
  if (typeof logFile !== 'string' || !logFile || !path.isAbsolute(logFile) || /[\0\r\n]/.test(logFile)) {
    fail('The log file must be an absolute path.');
  }
  if (!Array.isArray(apps)) fail('Apps must be a list of app ids.');
  const settings = { driveFolderId };
  const seen = new Set();
  const servers = filterServers();
  const entries = apps.map((id) => {
    const app = getApp(id);
    if (!app) fail(`Mako doesn't know the app "${String(id).slice(0, 40)}".`);
    if (seen.has(app.id)) fail(`The app ${app.label} is listed twice.`);
    seen.add(app.id);
    if (app.id === GOOGLE_DRIVE.id && (typeof driveFolderId !== 'string' || !DRIVE_FOLDER_ID_PATTERN.test(driveFolderId))) {
      fail('Google Drive needs a valid folder id for drafts.');
    }
    const tools = [...app.readTools.map((t) => [t, 'read']), ...app.draftTools.map((t) => [t, 'draft'])].map(
      ([short, action]) => {
        const name = app.toolPrefix + short;
        if (name !== mcpToolId(app.serverName, short)) fail(`The tool prefix for ${app.label} doesn't match its server name.`);
        if (isMcpToolBlocked(servers, name)) fail(`The tool ${short} is not allowed for ${app.label}.`);
        const args = app.argRules
          .filter((rule) => rule.tool === short)
          .map((rule) => ({ name: rule.arg, equals: settings[rule.equalsSetting] }));
        return { name, action, args };
      },
    );
    return { id: app.id, serverName: app.serverName, source: app.source, tools };
  });
  return { version: PANE_LIST_VERSION, paneId, logFile, apps: entries };
}

module.exports = {
  APPS,
  PANE_LIST_VERSION,
  buildMcpToolFilter,
  buildPaneList,
  getApp,
  isMcpToolBlocked,
  isToolAllowed,
  mcpToolDenyRules,
  mcpToolFilterSchema,
  mcpToolId,
};
