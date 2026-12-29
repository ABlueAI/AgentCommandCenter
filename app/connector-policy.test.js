'use strict';
// Run: node app/connector-policy.test.js
//
// S99: the connected apps Mako knows and their exact tools. The first 11 cases are
// brendanlong/clawed-abode's src/lib/mcp-tool-filter.test.ts at
// 93c5610eea4bbc586e16886b1de5f1f31f14759e (MIT), moved to node:test unchanged. The cases after
// them are Mako's own: the wrapper that refuses an unlisted app, and buildPaneList.

const assert = require('node:assert/strict');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const {
  APPS,
  buildMcpToolFilter,
  buildPaneList,
  getApp,
  isMcpToolBlocked,
  isToolAllowed,
  mcpToolDenyRules,
  mcpToolFilterSchema,
  mcpToolId,
} = require('./connector-policy');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`connector-policy: ${passed} passed, ${failed} failed\n`));

// ---- Ported: mcp-tool-filter.test.ts -----------------------------------------------------------

test('ported mcpToolId: normalizes server and tool names the way Claude Code does', () => {
  assert.equal(mcpToolId('todoist', 'add-tasks'), 'mcp__todoist__add-tasks');
  assert.equal(mcpToolId('my fx.v2', 'sp ace/x'), 'mcp__my_fx_v2__sp_ace_x');
});

const servers = [
  { name: 'todo', toolFilter: { allowed: ['find-tasks'], hidden: ['delete-object'] } },
  { name: 'open', toolFilter: null },
  { name: 'mail' },
];

test('ported isMcpToolBlocked: allows only the allowlisted tools of a filtered server', () => {
  assert.equal(isMcpToolBlocked(servers, 'mcp__todo__find-tasks'), false);
  assert.equal(isMcpToolBlocked(servers, 'mcp__todo__delete-object'), true);
});

test('ported isMcpToolBlocked: blocks a tool the server added after the filter was saved', () => {
  assert.equal(isMcpToolBlocked(servers, 'mcp__todo__brand-new-tool'), true);
});

test('ported isMcpToolBlocked: leaves unfiltered servers and non-MCP tools alone', () => {
  assert.equal(isMcpToolBlocked(servers, 'mcp__open__anything'), false);
  assert.equal(isMcpToolBlocked(servers, 'mcp__mail__send'), false);
  assert.equal(isMcpToolBlocked(servers, 'Bash'), false);
});

test('ported isMcpToolBlocked: blocks when any copy of a server blocks, so the stricter filter wins', () => {
  const loosened = [{ name: 'todo', toolFilter: null }, ...servers];
  assert.equal(isMcpToolBlocked(loosened, 'mcp__todo__delete-object'), true);
});

test('ported isMcpToolBlocked: attributes a tool to the server with the longest matching name', () => {
  const nested = [{ name: 'gh', toolFilter: { allowed: ['search'], hidden: [] } }, { name: 'gh__ent' }];
  assert.equal(isMcpToolBlocked(nested, 'mcp__gh__ent__delete'), false);
  assert.equal(isMcpToolBlocked(nested, 'mcp__gh__delete'), true);
});

test('ported isMcpToolBlocked: blocks every tool of a server with an empty allowlist', () => {
  const none = [{ name: 'todo', toolFilter: { allowed: [], hidden: ['find'] } }];
  assert.equal(isMcpToolBlocked(none, 'mcp__todo__find'), true);
});

test('ported isMcpToolBlocked: matches allowlisted tools whose names need normalizing', () => {
  const odd = [{ name: 'my srv', toolFilter: { allowed: ['get.item'], hidden: [] } }];
  assert.equal(isMcpToolBlocked(odd, 'mcp__my_srv__get_item'), false);
  assert.equal(isMcpToolBlocked(odd, 'mcp__my_srv__put_item'), true);
});

test('ported mcpToolDenyRules: lists every filtered server’s hidden tools, sorted', () => {
  assert.deepEqual(
    mcpToolDenyRules([
      { name: 'b', toolFilter: { allowed: [], hidden: ['z', 'y'] } },
      { name: 'a', toolFilter: { allowed: ['x'], hidden: ['w'] } },
      { name: 'c', toolFilter: null },
    ]),
    ['mcp__a__w', 'mcp__b__y', 'mcp__b__z'],
  );
});

test('ported mcpToolFilterSchema: rejects a tool that is both allowed and hidden', () => {
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: ['a'], hidden: ['b'] }).success, true);
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: ['a'], hidden: ['a'] }).success, false);
});

test('ported buildMcpToolFilter: splits the listed tools into allowed and hidden in server order', () => {
  const tools = [
    { name: 'find', readOnly: true },
    { name: 'add', readOnly: false },
    { name: 'get', readOnly: true },
  ];
  assert.deepEqual(buildMcpToolFilter(tools, new Set(['get', 'find', 'gone'])), {
    allowed: ['find', 'get'],
    hidden: ['add'],
  });
});

// ---- Mako's own cases --------------------------------------------------------------------------

const DRIVE = 'mcp__claude_ai_Google_Drive__';
const FOLDER = '1AbCdEfGhIjKlMnOp';
const LOG = path.resolve('/mako/logs/pane-1.log');
const READ = [
  'search_files',
  'list_recent_files',
  'get_file_metadata',
  'get_file_permissions',
  'read_file_content',
  'list_file_revisions',
  'list_shared_drives',
  'get_shared_drive_metadata',
];
const NEVER = [
  'share_file',
  'request_access',
  'add_comment_reply',
  'trash_file',
  'update_file',
  'upload_file_revision',
  'copy_file',
  'resolve_comment_thread',
  'download_file_content',
];

test('the schema keeps upstream’s limits: non-empty names of at most 500, at most 1000 of them', () => {
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: [''], hidden: [] }).success, false);
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: ['x'.repeat(501)], hidden: [] }).success, false);
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: Array(1001).fill('a'), hidden: [] }).success, false);
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: [1], hidden: [] }).success, false);
  assert.equal(mcpToolFilterSchema.safeParse(null).success, false);
  assert.equal(mcpToolFilterSchema.safeParse({ allowed: ['a'] }).success, false);
});

test('Google Drive, Canva, Gmail and Google Calendar are the only apps, and Drive\'s names live in one entry', () => {
  assert.deepEqual(APPS.map((app) => app.id), ['google-drive', 'canva', 'gmail', 'google-calendar']);
  const drive = getApp('google-drive');
  assert.equal(drive.label, 'Google Drive');
  assert.equal(drive.serverUrl, 'https://drivemcp.googleapis.com/mcp/v1');
  assert.equal(drive.serverName, 'claude.ai Google Drive');
  assert.equal(drive.source, 'claudeai');
  assert.equal(drive.toolPrefix, DRIVE);
  assert.equal(mcpToolId(drive.serverName, 'x'), `${DRIVE}x`, 'the prefix follows from the server name');
  assert.deepEqual([...drive.readTools], READ);
  assert.deepEqual([...drive.draftTools], ['create_file']);
  assert.deepEqual([...drive.neverTools], NEVER);
  assert.ok(Object.isFrozen(drive) && Object.isFrozen(drive.readTools) && Object.isFrozen(APPS));
});

test('the wrapper allows exactly the read and draft tools, and refuses every other', () => {
  for (const tool of [...READ, 'create_file']) assert.equal(isToolAllowed(DRIVE + tool), true, tool);
  for (const tool of [...NEVER, 'brand_new_tool', 'delete_file', '']) assert.equal(isToolAllowed(DRIVE + tool), false, tool);
});

test('the wrapper refuses an app Mako does not list, which upstream would let through', () => {
  const unknown = 'mcp__claude_ai_Gmail__send_email';
  assert.equal(isMcpToolBlocked([], unknown), false, 'upstream alone lets it through');
  assert.equal(isToolAllowed(unknown), false);
  for (const tool of ['Bash', 'mcp__mako_page_reader__read', `${DRIVE.toLowerCase()}search_files`, null, 7, {}]) {
    assert.equal(isToolAllowed(tool), false, String(tool));
  }
});

test('look-alike, path and prototype tool names are refused', () => {
  const tricks = [
    `${DRIVE}search_filеs`, // Cyrillic e
    `${DRIVE}search_files `,
    `${DRIVE}search_files\u200b`,
    `${DRIVE}../share_file`,
    `${DRIVE}search_files/../share_file`,
    `${DRIVE}__proto__`,
    `${DRIVE}constructor`,
    `${DRIVE}toString`,
    'mcp__claude_ai_Google_Drivе__search_files', // Cyrillic e in the server
    `${DRIVE}SEARCH_FILES`,
  ];
  for (const tool of tricks) assert.equal(isToolAllowed(tool), false, JSON.stringify(tool));
});

test('getApp never matches prototype keys or look-alike ids', () => {
  for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'google-drivе', 'Google-Drive', ' google-drive', undefined, null, ['google-drive']]) {
    assert.equal(getApp(id), null, String(id));
  }
});

test('buildPaneList gives the exact tool list, with the draft folder rule', () => {
  const list = buildPaneList({ apps: ['google-drive'], driveFolderId: FOLDER, paneId: 'pane-1', logFile: LOG });
  assert.equal(list.version, 1);
  assert.equal(list.paneId, 'pane-1');
  assert.equal(list.logFile, LOG);
  assert.equal(list.apps.length, 1);
  const [app] = list.apps;
  assert.equal(app.id, 'google-drive');
  assert.equal(app.serverName, 'claude.ai Google Drive');
  assert.equal(app.source, 'claudeai');
  assert.deepEqual(
    app.tools.map((tool) => [tool.name, tool.action]),
    [...READ.map((tool) => [DRIVE + tool, 'read']), [`${DRIVE}create_file`, 'draft']],
  );
  for (const tool of app.tools) {
    if (tool.action === 'read') assert.deepEqual(tool.args, []);
  }
  assert.deepEqual(app.tools.at(-1).args, [{ name: 'parentId', equals: FOLDER }]);
  for (const tool of NEVER) assert.equal(app.tools.some((entry) => entry.name === DRIVE + tool), false, tool);
  assert.deepEqual(JSON.parse(JSON.stringify(list)), list, 'the list survives JSON');
});

test('buildPaneList with no apps refuses everything', () => {
  const list = buildPaneList({ apps: [], paneId: 'pane-2', logFile: LOG });
  assert.deepEqual(list.apps, []);
});

test('buildPaneList refuses unknown apps, bad panes, bad logs and bad folders', () => {
  const ok = { apps: ['google-drive'], driveFolderId: FOLDER, paneId: 'pane-1', logFile: LOG };
  const cases = [
    [{ apps: ['dropbox'] }, /doesn't know/],
    [{ apps: ['__proto__'] }, /doesn't know/],
    [{ apps: ['constructor'] }, /doesn't know/],
    [{ apps: ['google-drivе'] }, /doesn't know/],
    [{ apps: ['google-drive', 'google-drive'] }, /twice/],
    [{ apps: 'google-drive' }, /list of app ids/],
    [{ paneId: '' }, /pane id/],
    [{ paneId: '../pane' }, /pane id/],
    [{ paneId: 'pane 1' }, /pane id/],
    [{ paneId: 'pane-1\n' }, /pane id/],
    [{ logFile: 'logs/pane.log' }, /absolute path/],
    [{ logFile: `${LOG}\n{"result":"allowed"}` }, /absolute path/],
    [{ logFile: undefined }, /absolute path/],
    [{ driveFolderId: null }, /folder id/],
    [{ driveFolderId: 'short' }, /folder id/],
    [{ driveFolderId: '../../root-folder' }, /folder id/],
    [{ driveFolderId: '1AbCdEfGhIjKlMnOр' }, /folder id/], // Cyrillic er
    [{ driveFolderId: '__proto__' }, /folder id/],
  ];
  for (const [change, error] of cases) {
    assert.throws(() => buildPaneList({ ...ok, ...change }), error, JSON.stringify(change));
  }
  assert.throws(() => buildPaneList(), /pane id/);
});

test('docs/CONNECTED-APPS.md names the same Drive entry as the code', () => {
  const doc = require('node:fs').readFileSync(path.join(__dirname, '..', 'docs', 'CONNECTED-APPS.md'), 'utf8');
  const drive = getApp('google-drive');
  for (const value of [drive.id, drive.label, drive.serverUrl, drive.serverName, drive.source, drive.toolPrefix]) {
    assert.ok(doc.includes(`\`${value}\``), value);
  }
  for (const tool of [...drive.readTools, ...drive.draftTools, ...drive.neverTools]) {
    assert.ok(doc.includes(`\`${tool}\``), tool);
  }
  assert.ok(doc.includes('`parentId`'));
});

test('neverToolDenyRules lists exactly the never-allowed tools of every app', () => {
  const { neverToolDenyRules } = require('./connector-policy');
  // Gmail's full list (every tool on Google's own list that Mako doesn't allow) is pinned in
  // app/connector-gmail.test.js; here it must include the three that send and the label tools.
  const gmailNever = getApp('gmail').neverTools.map((tool) => `mcp__claude_ai_Gmail__${tool}`);
  for (const tool of ['send_message', 'reply', 'forward', 'label_message', 'label_thread', 'unlabel_message', 'unlabel_thread']) {
    assert.ok(gmailNever.includes(`mcp__claude_ai_Gmail__${tool}`), tool);
  }
  assert.deepEqual(neverToolDenyRules(), [...NEVER.map((tool) => DRIVE + tool), ...CANVA_NEVER.map((tool) => CANVA + tool), ...gmailNever, ...CAL_NEVER.map((tool) => CAL + tool)].sort());
});

// ---- Canva (S99's second app) ------------------------------------------------------------------

const CANVA = 'mcp__claude_ai_Canva__';
const CANVA_READ = [
  'search-designs',
  'get-design',
  'get-design-pages',
  'get-design-content',
  'get-export-formats',
  'list-folder-items',
  'search-folders',
  'list-comments',
  'list-replies',
];
const CANVA_DRAFT = ['generate-design', 'create-design-from-candidate'];
const CANVA_NEVER = [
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
];

test("Canva's names live in one entry, with no folder rule", () => {
  const canva = getApp('canva');
  assert.equal(canva.label, 'Canva');
  assert.equal(canva.serverUrl, 'https://mcp.canva.com/mcp');
  assert.equal(canva.serverName, 'claude.ai Canva');
  assert.equal(canva.source, 'claudeai');
  assert.equal(canva.toolPrefix, CANVA);
  assert.equal(mcpToolId(canva.serverName, 'x'), `${CANVA}x`, 'the prefix follows from the server name');
  assert.deepEqual([...canva.readTools], CANVA_READ);
  assert.deepEqual([...canva.draftTools], CANVA_DRAFT);
  assert.deepEqual([...canva.neverTools], CANVA_NEVER);
  assert.deepEqual([...canva.argRules], []);
  assert.ok(Object.isFrozen(canva) && Object.isFrozen(canva.readTools) && Object.isFrozen(canva.neverTools));
});

test('no allowed Canva tool can share, publish, export, comment, edit, move or import', () => {
  const allowed = [...CANVA_READ, ...CANVA_DRAFT];
  for (const tool of allowed) {
    assert.doesNotMatch(tool, /share|publish|export-design|comment-on|reply-to|edit|move|import|upload|delete|trash|resize|invite|send/, tool);
  }
  for (const tool of CANVA_NEVER) assert.equal(allowed.includes(tool), false, tool);
});

test('the wrapper allows exactly the Canva read and draft tools, and refuses every other', () => {
  for (const tool of [...CANVA_READ, ...CANVA_DRAFT]) assert.equal(isToolAllowed(CANVA + tool), true, tool);
  for (const tool of [...CANVA_NEVER, 'brand-new-tool', 'delete-design', 'share-design', '']) {
    assert.equal(isToolAllowed(CANVA + tool), false, tool);
  }
});

test('look-alike Canva tool names are refused', () => {
  const tricks = [
    `${CANVA}search_designs`, // underscore for hyphen
    `${CANVA}Search-Designs`,
    `${CANVA}search-designs `,
    `${CANVA}search-dеsigns`, // Cyrillic e
    `${CANVA}search-designs\u200b`,
    `${CANVA}../export-design`,
    `${CANVA}__proto__`,
    'mcp__claude_ai_canva__search-designs',
    'mcp__claude_ai_Canvа__search-designs', // Cyrillic a in the server
    'mcp__Canva__search-designs',
    `${DRIVE}search-designs`, // a Canva tool under Drive's prefix
    `${CANVA}search_files`, // a Drive tool under Canva's prefix
  ];
  for (const tool of tricks) assert.equal(isToolAllowed(tool), false, JSON.stringify(tool));
});

test('buildPaneList gives Canva its exact tools with no argument rules, and needs no folder', () => {
  const list = buildPaneList({ apps: ['canva'], paneId: 'pane-3', logFile: LOG });
  assert.equal(list.apps.length, 1);
  const [app] = list.apps;
  assert.equal(app.id, 'canva');
  assert.equal(app.serverName, 'claude.ai Canva');
  assert.equal(app.source, 'claudeai');
  assert.deepEqual(
    app.tools.map((tool) => [tool.name, tool.action, tool.args]),
    [...CANVA_READ.map((tool) => [CANVA + tool, 'read', []]), ...CANVA_DRAFT.map((tool) => [CANVA + tool, 'draft', []])],
  );
  for (const tool of CANVA_NEVER) assert.equal(app.tools.some((entry) => entry.name === CANVA + tool), false, tool);
});

test('buildPaneList with Drive and Canva keeps each app to its own tools, and Drive still needs its folder', () => {
  const list = buildPaneList({ apps: ['google-drive', 'canva'], driveFolderId: FOLDER, paneId: 'pane-4', logFile: LOG });
  assert.deepEqual(list.apps.map((app) => app.id), ['google-drive', 'canva']);
  assert.ok(list.apps[0].tools.every((tool) => tool.name.startsWith(DRIVE)));
  assert.ok(list.apps[1].tools.every((tool) => tool.name.startsWith(CANVA)));
  assert.deepEqual(list.apps[0].tools.at(-1).args, [{ name: 'parentId', equals: FOLDER }]);
  assert.throws(() => buildPaneList({ apps: ['canva', 'google-drive'], paneId: 'pane-4', logFile: LOG }), /folder id/);
  assert.throws(() => buildPaneList({ apps: ['canva', 'canva'], paneId: 'pane-4', logFile: LOG }), /twice/);
  for (const id of ['Canva', 'canva ', 'cаnva']) {
    assert.throws(() => buildPaneList({ apps: [id], paneId: 'pane-4', logFile: LOG }), /doesn't know/, id);
  }
});

test('docs/CONNECTED-APPS.md names the same Canva entry as the code', () => {
  const doc = require('node:fs').readFileSync(path.join(__dirname, '..', 'docs', 'CONNECTED-APPS.md'), 'utf8');
  const canva = getApp('canva');
  for (const value of [canva.id, canva.label, canva.serverUrl, canva.serverName, canva.source, canva.toolPrefix]) {
    assert.ok(doc.includes(`\`${value}\``), value);
  }
  for (const tool of [...canva.readTools, ...canva.draftTools, ...canva.neverTools]) {
    assert.ok(doc.includes(`\`${tool}\``), tool);
  }
});

// ---- Google Calendar (S99's fourth app, read only) ---------------------------------------------

const CAL = 'mcp__claude_ai_Google_Calendar__';
const CAL_READ = ['list_calendars', 'list_events', 'search_events', 'get_event', 'suggest_time'];
const CAL_NEVER = ['create_event', 'update_event', 'delete_event', 'respond_to_event'];

test("Google Calendar's names live in one entry: read tools only, no draft tool, no argument rule", () => {
  const cal = getApp('google-calendar');
  assert.equal(cal.label, 'Google Calendar');
  assert.equal(cal.serverUrl, 'https://calendarmcp.googleapis.com/mcp/v1');
  assert.equal(cal.serverName, 'claude.ai Google Calendar');
  assert.equal(cal.source, 'claudeai');
  assert.equal(cal.toolPrefix, CAL);
  assert.equal(mcpToolId(cal.serverName, 'x'), `${CAL}x`, 'the prefix follows from the server name');
  assert.deepEqual([...cal.readTools], CAL_READ);
  assert.deepEqual([...cal.draftTools], [], 'Calendar is read only');
  assert.deepEqual([...cal.neverTools], CAL_NEVER);
  assert.deepEqual([...cal.argRules], []);
  assert.ok(Object.isFrozen(cal) && Object.isFrozen(cal.readTools) && Object.isFrozen(cal.draftTools) && Object.isFrozen(cal.neverTools));
});

test('no allowed Calendar tool can make, change, delete or answer an event, or name a guest', () => {
  for (const tool of CAL_READ) {
    assert.doesNotMatch(tool, /create|update|delete|respond|move|patch|insert|import|quick_add|share|invite|send|clear|watch/, tool);
  }
  for (const tool of CAL_NEVER) assert.equal(CAL_READ.includes(tool), false, tool);
});

test('the wrapper allows exactly the Calendar read tools, and refuses every other', () => {
  for (const tool of CAL_READ) assert.equal(isToolAllowed(CAL + tool), true, tool);
  for (const tool of [...CAL_NEVER, 'quick_add_event', 'move_event', 'patch_event', 'insert_event', 'brand_new_tool', '']) {
    assert.equal(isToolAllowed(CAL + tool), false, tool);
  }
});

test('look-alike Calendar tool names are refused', () => {
  const tricks = [
    `${CAL}list-events`, // hyphen for underscore
    `${CAL}List_Events`,
    `${CAL}list_events `,
    `${CAL}list_еvents`, // Cyrillic e
    `${CAL}list_events\u200b`,
    `${CAL}../create_event`,
    `${CAL}__proto__`,
    'mcp__claude_ai_google_calendar__list_events',
    'mcp__claude_ai_Google_Calеndar__list_events', // Cyrillic e in the server
    'mcp__Google_Calendar__list_events',
    'mcp__claude_ai_Google_Calendar_list_events',
    `${DRIVE}list_events`, // a Calendar tool under Drive's prefix
    `${CAL}search_files`, // a Drive tool under Calendar's prefix
    `${CAL}search-designs`, // a Canva tool under Calendar's prefix
  ];
  for (const tool of tricks) assert.equal(isToolAllowed(tool), false, JSON.stringify(tool));
});

test('buildPaneList gives Calendar its read tools only, with no argument rules, and needs no folder', () => {
  const list = buildPaneList({ apps: ['google-calendar'], paneId: 'pane-5', logFile: LOG });
  assert.equal(list.apps.length, 1);
  const [app] = list.apps;
  assert.equal(app.id, 'google-calendar');
  assert.equal(app.serverName, 'claude.ai Google Calendar');
  assert.equal(app.source, 'claudeai');
  assert.deepEqual(app.tools.map((tool) => [tool.name, tool.action, tool.args]), CAL_READ.map((tool) => [CAL + tool, 'read', []]));
  assert.equal(app.tools.some((tool) => tool.action !== 'read'), false, 'no draft tool');
});

test('buildPaneList with all three apps keeps each to its own tools, and Drive still needs its folder', () => {
  const list = buildPaneList({ apps: ['google-drive', 'canva', 'google-calendar'], driveFolderId: FOLDER, paneId: 'pane-6', logFile: LOG });
  assert.deepEqual(list.apps.map((app) => app.id), ['google-drive', 'canva', 'google-calendar']);
  assert.ok(list.apps[2].tools.every((tool) => tool.name.startsWith(CAL)));
  assert.ok(list.apps[0].tools.every((tool) => !tool.name.startsWith(CAL)) && list.apps[1].tools.every((tool) => !tool.name.startsWith(CAL)));
  assert.throws(() => buildPaneList({ apps: ['google-calendar', 'google-drive'], paneId: 'pane-6', logFile: LOG }), /folder id/);
  assert.throws(() => buildPaneList({ apps: ['google-calendar', 'google-calendar'], paneId: 'pane-6', logFile: LOG }), /twice/);
  for (const id of ['Google-Calendar', 'google-calendar ', 'calendar', 'google_calendar', 'gооgle-calendar']) {
    assert.throws(() => buildPaneList({ apps: [id], paneId: 'pane-6', logFile: LOG }), /doesn't know/, id);
  }
});

test('docs/CONNECTED-APPS.md names the same Calendar entry as the code', () => {
  const doc = require('node:fs').readFileSync(path.join(__dirname, '..', 'docs', 'CONNECTED-APPS.md'), 'utf8');
  const cal = getApp('google-calendar');
  for (const value of [cal.id, cal.label, cal.serverUrl, cal.serverName, cal.source, cal.toolPrefix]) {
    assert.ok(doc.includes(`\`${value}\``), value);
  }
  for (const tool of [...cal.readTools, ...cal.neverTools]) assert.ok(doc.includes(`\`${tool}\``), tool);
});
