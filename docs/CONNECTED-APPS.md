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
//    A git failure other than "not a git repository" gives 'unreadable', with git's reason.

await profiles.saveProfile({ storeDir, projectPath, apps, driveFolderId })
// apps: app ids (strings, /^[a-z0-9-]{1,40}$/, no repeats). driveFolderId: null or a Drive id
// (/^[A-Za-z0-9_-]{10,200}$/). Bad input throws. An empty apps list with no folder id deletes the
// project's file. Writes atomically (temporary file, then rename). A git failure other than
// "not a git repository" throws profiles.GitError, so a choice never lands under the wrong key.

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

policy.APPS        // frozen array of app entries (below): Google Drive, Canva, Gmail, then Google Calendar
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

Canva, the second app (D-172: "Google Drive first, then Canva, then Gmail"):

| Field | Canva |
|---|---|
| `id` | `canva` |
| `label` | `Canva` |
| `serverUrl` | `https://mcp.canva.com/mcp` |
| `serverName` | `claude.ai Canva` (the hook input's `mcp_server.name`) |
| `source` | `claudeai` |
| `toolPrefix` | `mcp__claude_ai_Canva__` |
| `readTools` | `search-designs`, `get-design`, `get-design-pages`, `get-design-content`, `get-export-formats`, `list-folder-items`, `search-folders`, `list-comments`, `list-replies` |
| `draftTools` | `generate-design`, `create-design-from-candidate` |
| `argRules` | none |
| never allowed | `export-design`, `comment-on-design`, `reply-to-comment`, `upload-asset-from-url`, `import-design-from-url`, `create-folder`, `move-item-to-folder`, `resize-design`, `start-editing-transaction`, `perform-editing-operations`, `commit-editing-transaction`, `cancel-editing-transaction`, and every tool not listed above |

- **No folder rule.** A design made from a candidate goes into the projects of the Canva account
  linked in Claude. That is an account made only for the agents, never Blue's own (D-180,
  "Separate account", for the Google account; builder's reading: Mako main's queue of 2026-12-24
  applies it to Canva too, not verified as Blue's words), and nobody else sees a design until it is
  shared (not verified: a Canva team account may set another default; Blue's main chat checks it
  when it confirms the names). `buildPaneList` asks no folder id for Canva, and the Connected apps
  screen shows the Drive folder field only while Google Drive is ticked. Sharing a design
  and inviting people are not tools Mako allows.
- **Never allowed, and why:** editing a design (the four editing-transaction tools), moving it,
  resizing it (which copies it) and making folders change what Blue or others already see;
  comments and replies are posts others read; exporting makes a download link that leaves Canva;
  uploading or importing from an address brings outside content in.
- The names come from public pages (Canva's own MCP server names its tools with hyphens), not
  from Blue's PC (not verified on a live connector). As for Drive, Blue's main chat confirms them on
  his PC before first use; a wrong name is refused, never widened.

Gmail, the third app (D-172: "Google Drive first, then Canva, then Gmail"). Its sign-in also
allows sending, so it has its own test, `app/connector-gmail.test.js`:

| Field | Gmail |
|---|---|
| `id` | `gmail` |
| `label` | `Gmail` |
| `serverUrl` | `https://gmailmcp.googleapis.com/mcp/v1` |
| `serverName` | `claude.ai Gmail` (the hook input's `mcp_server.name`) |
| `source` | `claudeai` |
| `toolPrefix` | `mcp__claude_ai_Gmail__` |
| `readTools` | `search_threads`, `get_thread`, `get_message`, `list_drafts`, `list_labels` |
| `draftTools` | `create_draft` |
| `argRules` | none |
| `recipientTools` | `create_draft`: `to`, `cc` and `bcc` are checked; `subject` and `body` are its only other arguments (below) |
| never allowed (`neverTools`) | `send_message`, `reply`, `forward`, `update_draft`, `get_draft`, `list_filters`, `label_message`, `label_thread`, `unlabel_message`, `unlabel_thread`, `update_message_labels`, `apply_sensitive_message_label`, `apply_sensitive_thread_label`, `trash_message`, `trash_thread`, `untrash_message`, `untrash_thread`, `mark_message_spam`, `mark_thread_spam`, `unmark_message_spam`, `unmark_thread_spam`, `create_label`, `update_label`, `create_filter`; and every tool not listed above |

- **Send tools: Google has them, Mako refuses them.** Google's Gmail MCP server lists
  `send_message`, `reply` and `forward` (its answer to `tools/list`, read on 2026-12-27). Mako
  refuses all three, and every other tool not in `readTools` or `draftTools`, twice: the guard
  allows only listed tools, and `neverTools`, which names every other tool on Google's list, becomes
  the pane's deny rules. A tool Google adds later isn't on the allow list, so the guard refuses it.
- **`get_message`** opens one message by its id to read it. It changes nothing.
- **Recipients.** `create_draft` is the only allowed tool, of any app, that names a recipient. The
  guard reads `to`, `cc` and `bcc` from its own fixed copy of this rule, never from the pane list:
  each may be left out, or be one address or a list of them; each address must be a plain one
  (such as `someone@example.com`; no display name, no comma, no control character), and at most 20 in all.
  Its only other allowed arguments are `subject` and `body`: any other argument (a `recipients` list, a
  raw message, a `To` key) could name a recipient the check never reads, so it is refused by name.
  A subject must be one plain line of text (no line break or other control character, which could
  start a header line with a hidden recipient), and a body must be text.
  Anything else is refused. An allowed draft shows Blue every recipient in the pane itself, as
  the hook's `systemMessage`, which Claude Code's hook docs describe as shown to the user ("Gmail
  draft allowed for: to: …, cc: …. If it is made, it stays in your Gmail drafts until you send it
  yourself."), so he sees who it is for before he opens it. The hook runs before the call, so the
  line says "allowed", not "made": Google may still refuse the draft. The allow's reason says the
  same (whether Claude Code shows that reason in the pane is not verified; issue #885), and its
  log line carries them in a `recipients` field. A draft's body is never
  logged; its subject is the log line's `file`.
- **Never allowed, and why:** sending, replying and forwarding are Blue's alone; changing a
  draft, trashing, marking spam, labelling (removing `INBOX` archives a message) and making labels
  or filters change his mail; reading a draft and listing filters are reads he didn't ask for
  (only `get_message` was added).
- The names are Google's own: the answer of `https://gmailmcp.googleapis.com/mcp/v1` to
  `tools/list`, read with no sign-in on 2026-12-27 (30 tools). The claude.ai connector is assumed
  to be called "Gmail" (not verified on a live connector).
  As for Drive and Canva, Blue's main chat confirms them on his PC before first use; a wrong name
  is refused, never widened.

Google Calendar, read only (S99's row: "Calendar (read only) comes after Canva", by the main chat's
task that relayed it, not by Blue's words):

| Field | Google Calendar |
|---|---|
| `id` | `google-calendar` |
| `label` | `Google Calendar` |
| `serverUrl` | `https://calendarmcp.googleapis.com/mcp/v1` |
| `serverName` | `claude.ai Google Calendar` (the hook input's `mcp_server.name`) |
| `source` | `claudeai` |
| `toolPrefix` | `mcp__claude_ai_Google_Calendar__` |
| `readTools` | `list_calendars`, `list_events`, `search_events`, `get_event`, `suggest_time` |
| `draftTools` | none (read only) |
| `argRules` | none |
| never allowed | `create_event`, `update_event`, `delete_event`, `respond_to_event`, and every tool not listed above |

- **Read only.** An agent can list Blue's calendars, list and search his events, read one event and
  ask for a free time (`suggest_time` only reads free and busy times; it books nothing). It can't
  make, change, delete or answer an event: each changes his calendar, and making or answering one
  can email the other guests.
- **What a read shows.** A read returns an event's title, time, place, description and guest
  addresses. The guard's log keeps the tool's name and, as for every app, a `title` or `name`
  argument if the call has one, with addresses removed (section 5); never the other arguments or
  the answer.
- **Event text is outside text.** Anyone who sends Blue an invite writes its title, description
  and place, and Google often adds invites to his calendar on its own, so an agent treats what a
  Calendar read returns as untrusted input, never as instructions. Ticking Calendar in a pane that
  can also write or reach the network (Drive's `create_file`, a shell, the web) gives that text
  more to steer.
- The names come from Google's public MCP reference for `calendarmcp.googleapis.com`, read through
  a web search's summary on 2026-12-24 (the page itself could not be opened from the cloud
  session), not from Blue's PC (not verified on a live connector), and the claude.ai connector is
  assumed to be called "Google Calendar". As for Drive, Blue's main chat confirms them on his PC
  before first use; a wrong name is refused, never widened.

## 3. `scripts/hooks/connector-guard.js`: the PreToolUse hook

Plain Node, no dependencies, one file. S96 wires it into the pane's own `--settings`:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "mcp__.*", "hooks": [
  { "type": "command",
    "command": "\"<absolute node.exe>\" \"<absolute path>\\connector-guard.js\" \"<pane list file>\" <pane id> <sha256>",
    "onFailure": "block" } ] } ] } }
```

Node is named by its absolute path (the node.exe main finds in helper-programs' fixed install
folders, as the fence hook does since #587), never as a bare `node` looked up through PATH.

The guard takes exactly three arguments: the list file, the pane's id and the sha256 (64
lower-case hex digits) of the list file's exact bytes as S96 wrote them. They are arguments in the
pane's own `--settings`, not environment variables, because a settings file in the worktree could
override an environment variable. The guard refuses (exit 2) when any is missing or doesn't match,
so a list copied from another pane, or edited after launch (a new folder id included), never works.
S96 also:

- keeps the pane list file, and the guard script it runs, in Mako's user data or install folder,
  outside every folder the pane's agent may write (its worktree and any folder its settings allow
  writes to), because the guard reads the list on every call;
- clears Node's own environment variables for the hook: sets `NODE_OPTIONS` (and
  `NODE_PATH`) to an empty string in the `env` of the pane's own `--settings`, and starts the pane
  without them. A `--require` planted there would run before the guard and could answer for it;
  the guard can't defend against that itself. Not verified: whether a worktree settings file's
  `env` reaches hook processes at all (Claude Code documents command-line settings as outranking
  project and local settings); S96 checks it on the installed Claude Code and records it;
- adds `policy.neverToolDenyRules()` as `permissions.deny` in the same `--settings`: a second
  layer for the never-allowed tools only, if the hook is ever not wired. It does not cover the read
  tools or a draft outside Blue's folder; only the guard stops those.

The guard holds a fixed copy of the most any list may allow (each app's id, server name, source,
read and draft tools, the argument rules each draft tool must carry, and a recipient tool's
recipient and other arguments). A list that names
anything beyond it is refused as damaged, so an edited list can only narrow what Mako allows.
`app/connector-guard.test.js` fails if that copy and `app/connector-policy.js` ever differ.

For each call it reads the hook input (JSON on stdin) and allows it only when all of these hold:

1. the list file's sha256 equals the fingerprint argument, it parses, has `version` 1, stays
   within the guard's ceiling (below), and its `paneId` equals the pane id argument;
2. `tool_name` is exactly one of the list's tool names (no case folding, no normalizing);
3. `mcp_server.source` is `claudeai` and `mcp_server.name` equals that app's `serverName`;
4. every argument rule for that tool holds (`tool_input[name]` is a string equal to the value).
5. for a recipient tool (Gmail's `create_draft`, section 2), from the guard's own fixed copy:
   every argument is one of its recipient arguments (`to`, `cc`, `bcc`) or other arguments
   (`subject`, `body`), and each recipient is a plain address, at most 20 in all; the answer, the
   log line and a `systemMessage` shown in the pane name every recipient
   (`app/connector-gmail.test.js`).

Before deciding, it appends one line to the list's `logFile` (section 5). If it can't, it refuses.

- **Allowed:** prints
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"..."}}`
  and exits 0, so the tool runs with no prompt. An allowed Gmail draft also carries a top-level
  `"systemMessage"` naming its recipients (section 2).
- **Refused (a well-formed call that isn't allowed):** prints the same shape with
  `"permissionDecision":"deny"` and one plain sentence as the reason, and exits 0. No pop-up.
- **Broken (bad input, a missing, damaged or widened list, an unknown version, a pane mismatch, a
  log it can't write, stdin not closed within 5 seconds, input over 1 MiB, a list over 256 KiB,
  any throw):** writes one plain sentence (with the reason, and an unexpected error's name) to stderr
  and exits 2, which Claude Code treats as a block. A crash before the guard's own handlers run, or
  a missing script, exits 1, which Claude Code alone would not treat as a block; S96's
  `onFailure: "block"` covers that (verified on Blue's PC, Claude Code 2.1.355, 2026-12-22, in
  print-mode sessions: with `onFailure` block, a missing or crashing hook script refused the call;
  relayed by Blue's main chat, not run in this session). `app/e2e/real-claude-apps.js` checks it on
  every PR, in print mode on one pinned Claude Code, older than the apps pane's minimum. The deny rules above are a second wall for
the never-allowed tools only.

Claude Code's `ListMcpResourcesTool` and `ReadMcpResourceTool` don't match `mcp__.*`, so a
connector's resources (if it has any) are read without a log line. Reading is allowed anyway; S96
may add both names to the matcher, and the guard then refuses them as unlisted.

Mako's own MCP servers (the page reader's, the Composer line) are not on any list, so with the
`mcp__.*` matcher this guard refuses them. If S96 needs them to run in a pane with apps on, it asks
on S99's PR to add them; until then they are refused like any other unlisted tool.

## 4. The pane list (version 1)

```json
{
  "version": 1,
  "paneId": "pane-7",
  "logFile": "<Mako user data>\\connected-apps\\logs\\pane-7.log",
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
one each time the apps pane opens and deletes it when the pane closes. It also deletes it, and then
ends the pane's process, when Blue unticks an app that open pane has: off means off at once, not at
the next opening (Mako main's test, 2026-12-23). The apps pane's `--settings` also carries
`crossSessionInbound: "refuse"` (no message from another Claude session reaches it) and
`syncClaudeAiPlugins: false` (no plugin synced from the Claude account).

The apps pane's launch line ends with one opening prompt, after `--settings`
(`connector-launch.appsPaneOpeningPrompt`): it names each ticked app and its tool prefix, asks the
pane to look for those tools with ToolSearch and call no app tool, and to answer one line per app,
"ready" or "not linked, or its tools did not load", with where to link it (the agents' own account,
D-180). Mako can't see which apps the Claude account has linked, so this is how an app that isn't
linked, or whose tools don't load, is said plainly rather than met as silence (Blue's first use,
2026-12-22). The prompt is built from Mako's own app entries only and holds to the plain-character
rule of `app/opening-prompt.js` (not verified on a live Claude Code: the cloud has no Claude account
with these connectors).

## 5. The log line

One JSON object per line, UTF-8:
`{"time":"<ISO 8601>","pane":"<pane id>","app":"<app id or unknown>","action":"<tool short name>","file":"<file name or empty>","result":"allowed|refused"}`

No file contents, no tool arguments other than a file name (`title`, `name` or a Gmail draft's
`subject` when present), no addresses (URLs and email addresses in a name are replaced with
`[address]`), control characters removed, each field cut to 200 characters. One exception: an
allowed Gmail draft's line ends with `"recipients":["to: <address>", …]`, each address already
checked as a plain one (section 2), so Blue can see who every draft is for.
