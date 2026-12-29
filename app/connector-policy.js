'use strict';

// The connected apps Mako knows and the exact tools each may use (S99; docs/CONNECTED-APPS.md,
// section 2).
//
// The first part is a port of brendanlong/clawed-abode src/lib/mcp-tool-filter.ts (MIT), pinned at
// 93c5610eea4bbc586e16886b1de5f1f31f14759e; licence in LICENSES/MIT-clawed-abode.txt and
// THIRD-PARTY-NOTICES.md. Its logic and its zod schema are unchanged (zod is already one of
// Mako's direct dependencies, app/package.json); only the TypeScript types are dropped.
//
// Upstream lets a server it has no filter for through. The wrapper below (isToolAllowed,
// buildPaneList) refuses an app Mako doesn't list.

const path = require('node:path');
const { z } = require('zod');

// ---- Port of mcp-tool-filter.ts ---------------------------------------------------------------

/**
 * Which of an MCP server's tools the agent gets. `allowed` is the allowlist; `hidden` is every
 * other tool the server listed when the filter was saved, so they can be removed from the agent's
 * context by name. A tool in neither (one the server added later) is still blocked.
 */
const mcpToolFilterSchema = z
  .object({
    allowed: z.array(z.string().min(1).max(500)).max(1000),
    hidden: z.array(z.string().min(1).max(500)).max(1000),
  })
  .refine(({ allowed, hidden }) => !hidden.some((tool) => allowed.includes(tool)), {
    message: 'A tool cannot be both allowed and hidden',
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
    .flatMap((server) => (server.toolFilter?.hidden ?? []).map((tool) => mcpToolId(server.name, tool)))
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

// Every Drive name below comes from public pages, not from Blue's PC (not verified on a live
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

// Canva (S99's second app; D-172 "Google Drive first, then Canva"). Like Drive, every name below
// comes from public pages, not from Blue's PC (not verified on a live connector): Canva's own MCP
// server names its tools with hyphens, and the claude.ai connector is assumed to be called
// "Canva". Blue's main chat confirms them on his PC before first use; a wrong name only refuses.
// Canva has no folder rule: a design made from a candidate goes into the projects of the Canva
// account linked in Claude, an account only for the agents, never Blue's own (D-180, "Separate
// account", is for the Google account; applying it to Canva is a builder's reading of Mako main's
// queue of 2026-12-24, not verified as Blue's words); nobody else sees a design until it is shared (not verified: a Canva team account
// may differ; Blue's main chat checks it with the names). Editing, moving, commenting, exporting and importing are
// never allowed: they change a design others may see, put a copy outside Canva or bring outside
// content in.
const CANVA = deepFreeze({
  id: 'canva',
  label: 'Canva',
  serverUrl: 'https://mcp.canva.com/mcp',
  serverName: 'claude.ai Canva',
  source: 'claudeai',
  toolPrefix: 'mcp__claude_ai_Canva__',
  readTools: [
    'search-designs',
    'get-design',
    'get-design-pages',
    'get-design-content',
    'get-export-formats',
    'list-folder-items',
    'search-folders',
    'list-comments',
    'list-replies',
  ],
  draftTools: ['generate-design', 'create-design-from-candidate'],
  argRules: [],
  neverTools: [
    'export-design',
    'comment-on-design',
    'reply-to-comment',
    'upload-asset-from-url',
    'import-design-from-url',
    'create-folder',
    'move-item-to-folder',
    'resize-design',
    'start-editing-transaction',
    'perform-editing-operations',
    'commit-editing-transaction',
    'cancel-editing-transaction',
  ],
});

// Gmail (S99's third app; D-172 "Google Drive first, then Canva, then Gmail"). Its sign-in also
// allows sending, so Gmail came with its own test first (app/connector-gmail.test.js). The names
// are Google's own: the answer of https://gmailmcp.googleapis.com/mcp/v1 to `tools/list`, read with
// no sign-in on 2026-12-27 (30 tools). The claude.ai connector is assumed to be called "Gmail" (not
// verified on a live connector); Blue's main chat confirms that on his PC before first use (issue
// #885), and a wrong name only refuses.
// Google's server does have send tools (send_message, reply, forward): Mako refuses them, and every
// other tool not allowed below, by the guard's allow list and again by the deny rules built from
// neverTools, which names every tool on Google's list that Mako doesn't allow.
// create_draft is the only tool that names a recipient: the guard checks each address is a plain
// one, at most MAX_DRAFT_RECIPIENTS in all, and shows Blue every recipient in the pane.
// get_message reads one message; it changes nothing.
// Labelling and unlabelling are never allowed: they move or hide mail in Blue's own inbox.
const GMAIL = deepFreeze({
  id: 'gmail',
  label: 'Gmail',
  serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1',
  serverName: 'claude.ai Gmail',
  source: 'claudeai',
  toolPrefix: 'mcp__claude_ai_Gmail__',
  readTools: ['search_threads', 'get_thread', 'get_message', 'list_drafts', 'list_labels'],
  draftTools: ['create_draft'],
  argRules: [],
  // The draft tools whose recipient arguments (args) the guard checks and shows Blue; otherArgs are
  // the only other arguments such a call may carry (the guard refuses any other by name).
  recipientTools: [{ tool: 'create_draft', args: ['to', 'cc', 'bcc'], otherArgs: ['subject', 'body'] }],
  // Every other tool on Google's list, the three that send first. Reading a draft (get_draft) and
  // listing filters (list_filters) are left out too: only get_message was added to the reads.
  neverTools: [
    'send_message',
    'reply',
    'forward',
    'update_draft',
    'get_draft',
    'list_filters',
    'label_message',
    'label_thread',
    'unlabel_message',
    'unlabel_thread',
    'update_message_labels',
    'apply_sensitive_message_label',
    'apply_sensitive_thread_label',
    'trash_message',
    'trash_thread',
    'untrash_message',
    'untrash_thread',
    'mark_message_spam',
    'mark_thread_spam',
    'unmark_message_spam',
    'unmark_thread_spam',
    'create_label',
    'update_label',
    'create_filter',
  ],
});

// Google Calendar (S99's fourth app, read only; the row: "Calendar (read only) comes after Canva",
// by the main chat's task, not by Blue's words). Like Drive, every name below comes from public
// pages (Google's MCP reference for calendarmcp.googleapis.com, read through a web search's summary
// on 2026-12-24; the page itself could not be opened from the cloud session), not from Blue's PC
// (not verified on a live connector), and the claude.ai connector is assumed to be called "Google
// Calendar". Blue's main chat confirms them on his PC before first use; a wrong name only refuses.
// Read only: no draft tool. Making, changing, deleting or answering an event is never allowed: each
// one changes Blue's calendar, and making or answering one emails other people.
const GOOGLE_CALENDAR = deepFreeze({
  id: 'google-calendar',
  label: 'Google Calendar',
  serverUrl: 'https://calendarmcp.googleapis.com/mcp/v1',
  serverName: 'claude.ai Google Calendar',
  source: 'claudeai',
  toolPrefix: 'mcp__claude_ai_Google_Calendar__',
  readTools: ['list_calendars', 'list_events', 'search_events', 'get_event', 'suggest_time'],
  draftTools: [],
  argRules: [],
  neverTools: ['create_event', 'update_event', 'delete_event', 'respond_to_event'],
});

const APPS = Object.freeze([GOOGLE_DRIVE, CANVA, GMAIL, GOOGLE_CALENDAR]);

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

/**
 * Deny rules for every known app's never-allowed tools, for the pane's `permissions.deny` (S96;
 * docs/CONNECTED-APPS.md). They cover only those tools: a read or draft tool, or a draft outside
 * Blue's folder, is stopped by the guard alone.
 */
function neverToolDenyRules() {
  return mcpToolDenyRules(filterServers());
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
  neverToolDenyRules,
};
