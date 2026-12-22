# Connected apps: the contract between S99 and S96

S99 ("App choice, tool list and guard") builds three modules. S96 (the launch settings, the apps
pane and its button) calls them. This file fixes what each module takes and returns, so the two
rows can be built at the same time. It changes only with a comment on S99's PR (or, after S99
merges, a PR that changes this file and the code together).

The design (Blue, relayed by his main chat on 2026-12-22: "we are moving the connectors into 1.1
now ... lets please set this up this week", and "Yes to all" to it): every Mako pane starts with
connected apps off. One button opens an apps pane with only the apps Blue ticked for that project.
It may read and make drafts; everything else is refused with no pop-up.

S99 touches no launch code (`app/main.js`, `app/pty-env.js`, `app/preload.js`, the renderer). S96
does all of that.

## 1. `app/connector-profiles.js`: which apps a project may use

Ported from gsong/ccmcp `src/selection-cache.ts` (MIT), pinned at
`d95db761fc769f2a7efa97babd2a041a6bab465f`. CommonJS, Node built-ins only.

```js
const profiles = require('./connector-profiles');

// The project's key: the real path of the repository's main working tree, so every worktree
// of one repository shares a choice and two folders with the same name never do. A folder
// that isn't in a git repository is keyed by its own real path.
profiles.getProjectDir(projectPath, executor?)   // -> string (absolute real path)

await profiles.loadProfile({ storeDir, projectPath })
// -> { apps: string[], driveFolderId: string | null, state, notice }
//    state:  'ok' | 'none' | 'damaged' | 'unknown-version' | 'other-project' | 'unreadable'
//    notice: null when state is 'ok'; otherwise one plain sentence for S96 to show.
//    Anything but 'ok' gives apps [] and driveFolderId null. It never throws for a bad file.

await profiles.saveProfile({ storeDir, projectPath, apps, driveFolderId })
// apps: app ids (strings, /^[a-z0-9-]{1,40}$/, no repeats). driveFolderId: null or a Drive id
// (/^[A-Za-z0-9_-]{10,200}$/). Bad input throws. An empty apps list with no folder id deletes the
// project's file. Writes atomically (temporary file, then rename).

await profiles.clearProfiles({ storeDir })   // removes only this module's files in storeDir
```

- `storeDir` is a folder the caller passes: Mako's user data folder (for example
  `path.join(app.getPath('userData'), 'connected-apps')`). It must be an absolute path. The module
  never writes inside a repository: `saveProfile` throws if `storeDir` is inside the project's
  repository.
- One file per project: `profile-<sha256 of the key, 64 hex>.json`, holding
  `{ version: 1, projectDir, lastModified, apps, driveFolderId }`.
- The profile says only what Blue ticked. It does not decide what a tool may do; the policy does.

## 2. `app/connector-policy.js`: the apps Mako knows and their exact tools

Wraps a port of brendanlong/clawed-abode `src/lib/mcp-tool-filter.ts` (MIT), pinned at
`93c5610eea4bbc586e16886b1de5f1f31f14759e`. The upstream filter lets an app it has no entry for
through; the wrapper refuses an unlisted app.

```js
const policy = require('./connector-policy');

policy.APPS        // frozen array of app entries (below); today only Google Drive
policy.getApp(id)  // -> the entry, or null (never reads an object by a caller's key)

policy.buildPaneList({ apps, driveFolderId, paneId, logFile })
// -> the pane list object (section 4). Throws, with one plain sentence, on an unknown app id,
//    a bad pane id (/^[A-Za-z0-9_-]{1,80}$/), a log file that isn't an absolute path, or a
//    Drive folder id that is missing or malformed when Google Drive is in apps.
//    S96 writes JSON.stringify(list) to the pane's list file.
```

An app entry:

| Field | Google Drive |
|---|---|
| `id` | `google-drive` |
| `label` | `Google Drive` |
| `serverUrl` | `https://drivemcp.googleapis.com/mcp/v1` |
| `serverName` | `claude.ai Google Drive` (the hook input's `mcp_server.name`) |
| `source` | `claudeai` (the hook input's `mcp_server.source`) |
| `toolPrefix` | `mcp__claude_ai_Google_Drive__` |
| `readTools` | `search_files`, `list_recent_files`, `get_file_metadata`, `get_file_permissions`, `read_file_content`, `list_file_revisions`, `list_shared_drives`, `get_shared_drive_metadata` |
| `draftTools` | `create_file` |
| `argRules` | `create_file`: `parentId` must be exactly Blue's chosen folder id |
| never allowed | `share_file`, `request_access`, `add_comment_reply`, `trash_file`, `update_file`, `upload_file_revision`, `copy_file`, `resolve_comment_thread`, `download_file_content`, and every tool not listed above |

The address, server name, prefix, tool names and the `parentId` argument name come from public
pages, not from Blue's PC (not verified on a live connector). They live only in this one entry in
`app/connector-policy.js`; Blue's main chat confirms the real names on his PC before first use, and
a correction changes only that entry (and this table).

## 3. `scripts/hooks/connector-guard.js`: the PreToolUse hook

Plain Node, no dependencies, one file. S96 wires it into the pane's own `--settings`:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "mcp__.*", "hooks": [
  { "type": "command", "command": "node \"<path>\\connector-guard.js\" \"<pane list file>\"",
    "onFailure": "block" } ] } ] } }
```

and starts the pane with the environment variable `MAKO_PANE_ID` set to the pane's id.

For each call it reads the hook input (JSON on stdin) and allows it only when all of these hold:

1. the list file parses, has `version` 1, and its `paneId` equals `MAKO_PANE_ID`;
2. `tool_name` is exactly one of the list's tool names (no case folding, no normalizing);
3. `mcp_server.source` is `claudeai` and `mcp_server.name` equals that app's `serverName`;
4. every argument rule for that tool holds (`tool_input[name]` is a string equal to the value).

Before deciding, it appends one line to the list's `logFile` (section 5). If it can't, it refuses.

- **Allowed:** prints
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"..."}}`
  and exits 0, so the tool runs with no prompt.
- **Refused (a well-formed call that isn't allowed):** prints the same shape with
  `"permissionDecision":"deny"` and one plain sentence as the reason, and exits 0. No pop-up.
- **Broken (bad input, a missing or damaged list, an unknown version, a pane mismatch, a log it
  can't write, stdin not closed within 5 seconds, any throw):** writes one plain sentence to stderr
  and exits 2, which Claude Code treats as a block; S96's `onFailure: "block"` covers a crash or a
  missing script.

Mako's own MCP servers (the page reader's, the Composer line) are not on any list, so with the
`mcp__.*` matcher this guard refuses them. If S96 needs them to run in a pane with apps on, it asks
on S99's PR to add them; until then they are refused like any other unlisted tool.

## 4. The pane list (version 1)

```json
{
  "version": 1,
  "paneId": "pane-7",
  "logFile": "C:\\Users\\...\\connected-apps\\logs\\pane-7.log",
  "apps": [
    {
      "id": "google-drive",
      "serverName": "claude.ai Google Drive",
      "source": "claudeai",
      "tools": [
        { "name": "mcp__claude_ai_Google_Drive__search_files", "action": "read", "args": [] },
        { "name": "mcp__claude_ai_Google_Drive__create_file", "action": "draft",
          "args": [ { "name": "parentId", "equals": "<Blue's folder id>" } ] }
      ]
    }
  ]
}
```

Arrays, not objects keyed by name, so a planted `__proto__` or `constructor` never matches. An
empty `apps` array is valid and refuses every call. One list belongs to one pane: S96 writes a new
one each time the apps pane opens and deletes it when the pane closes.

## 5. The log line

One JSON object per line, UTF-8:
`{"time":"<ISO 8601>","pane":"<pane id>","app":"<app id or unknown>","action":"<tool short name>","file":"<file name or empty>","result":"allowed|refused"}`

No file contents, no tool arguments other than a file name (`title` or `name` when present), no
addresses (URLs and email addresses in a name are replaced with `[address]`), control characters
removed, each field cut to 200 characters.
