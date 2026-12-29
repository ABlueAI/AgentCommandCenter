#!/usr/bin/env node
'use strict';

// Mako connected-apps guard (S99; docs/CONNECTED-APPS.md, section 3). A PreToolUse hook, plain
// Node, no dependencies:
//   "<node.exe>" connector-guard.js <pane list file> <pane id> <sha256 of the list file>
//
// It allows an MCP tool call only when the tool is exactly on the pane's list, the call comes from
// the claude.ai connector of that app, and the argument rules hold. Anything else is refused with
// one plain sentence and no prompt. It logs one line per call before deciding, and refuses if it
// can't. Broken input of any kind exits 2, which Claude Code treats as a block (S96 also sets
// onFailure to block, for a crash or a missing script).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LIST_VERSION = 1;
const STDIN_TIMEOUT_MS = 5000;
const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_LIST_BYTES = 256 * 1024;
const FIELD_MAX = 200;
const PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

// The most any pane list may allow. A list can only narrow this: a list that names any other
// tool (each app is held to its own entry), another server or source, or a tool without exactly
// the argument rules its entry names (Drive's create_file needs parentId; Canva's and Gmail's drafts
// carry none; Gmail's create_draft has its recipients checked from this copy) is refused as damaged,
// so an edited list file can never widen what Mako allows. It is a fixed copy of the read and
// draft tools in app/connector-policy.js (the guard has no dependencies); app/connector-guard.test.js
// fails if the two ever differ.
const CEILING = Object.freeze([
  Object.freeze({
    id: 'google-drive',
    serverName: 'claude.ai Google Drive',
    source: 'claudeai',
    tools: Object.freeze([
      'mcp__claude_ai_Google_Drive__search_files',
      'mcp__claude_ai_Google_Drive__list_recent_files',
      'mcp__claude_ai_Google_Drive__get_file_metadata',
      'mcp__claude_ai_Google_Drive__get_file_permissions',
      'mcp__claude_ai_Google_Drive__read_file_content',
      'mcp__claude_ai_Google_Drive__list_file_revisions',
      'mcp__claude_ai_Google_Drive__list_shared_drives',
      'mcp__claude_ai_Google_Drive__get_shared_drive_metadata',
      'mcp__claude_ai_Google_Drive__create_file',
    ]),
    // Tools that must carry exactly these argument rules (by argument name).
    requiredArgs: Object.freeze([Object.freeze({ tool: 'mcp__claude_ai_Google_Drive__create_file', args: Object.freeze(['parentId']) })]),
  }),
  Object.freeze({
    id: 'canva',
    serverName: 'claude.ai Canva',
    source: 'claudeai',
    tools: Object.freeze([
      'mcp__claude_ai_Canva__search-designs',
      'mcp__claude_ai_Canva__get-design',
      'mcp__claude_ai_Canva__get-design-pages',
      'mcp__claude_ai_Canva__get-design-content',
      'mcp__claude_ai_Canva__get-export-formats',
      'mcp__claude_ai_Canva__list-folder-items',
      'mcp__claude_ai_Canva__search-folders',
      'mcp__claude_ai_Canva__list-comments',
      'mcp__claude_ai_Canva__list-replies',
      'mcp__claude_ai_Canva__generate-design',
      'mcp__claude_ai_Canva__create-design-from-candidate',
    ]),
    // No Canva tool carries an argument rule, so a Canva tool in a list must have none.
    requiredArgs: Object.freeze([]),
  }),
  Object.freeze({
    id: 'gmail',
    serverName: 'claude.ai Gmail',
    source: 'claudeai',
    tools: Object.freeze([
      'mcp__claude_ai_Gmail__search_threads',
      'mcp__claude_ai_Gmail__get_thread',
      'mcp__claude_ai_Gmail__get_message',
      'mcp__claude_ai_Gmail__list_drafts',
      'mcp__claude_ai_Gmail__list_labels',
      'mcp__claude_ai_Gmail__create_draft',
    ]),
    requiredArgs: Object.freeze([]),
    // The only tool that may name a recipient. Its recipient arguments are checked here, from this
    // fixed copy, never from the list file, so an edited list can't turn the check off.
    recipientTools: Object.freeze([
      // `args` are its recipient arguments; `otherArgs` the only other arguments it may carry. Any
      // other argument (a `recipients` list, a raw message with its own "To:" line, a `To` key) could
      // name a recipient this check never reads, so it is refused by name.
      Object.freeze({ tool: 'mcp__claude_ai_Gmail__create_draft', args: Object.freeze(['to', 'cc', 'bcc']), otherArgs: Object.freeze(['subject', 'body']) }),
    ]),
  }),
  Object.freeze({
    id: 'google-calendar',
    serverName: 'claude.ai Google Calendar',
    source: 'claudeai',
    // Read only: Calendar has no draft tool.
    tools: Object.freeze([
      'mcp__claude_ai_Google_Calendar__list_calendars',
      'mcp__claude_ai_Google_Calendar__list_events',
      'mcp__claude_ai_Google_Calendar__search_events',
      'mcp__claude_ai_Google_Calendar__get_event',
      'mcp__claude_ai_Google_Calendar__suggest_time',
    ]),
    requiredArgs: Object.freeze([]),
  }),
]);

// A draft's recipients: plain addresses only, an apostrophe in the name included, as in "o'brien"
// (Google's create_draft refuses "Name <address>" too), at most this many across to, cc and bcc.
const MAX_DRAFT_RECIPIENTS = 20;
const PLAIN_ADDRESS = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,63}$/;

// The recipients a recipient tool's call names, or a refusal reason. An argument outside the rule's
// fixed recipient and other arguments is refused by name. A recipient argument may be left out or be
// an empty string (both name nobody), one address or a list of addresses; anything else is refused.
function draftRecipients(rule, args) {
  const recipients = [];
  for (const name of Object.keys(args)) {
    if (!rule.args.includes(name) && !rule.otherArgs.includes(name)) {
      return { reason: `The draft has an argument Mako doesn't check ("${clean(name)}"), so Mako refused it: it could name a recipient you wouldn't see.` };
    }
  }
  // A subject is one line of text: a line break could start a header line (such as "Bcc:") with a
  // recipient this check never reads, if the message were built by pasting it into the headers.
  const subject = own(args, 'subject');
  if (subject !== undefined && (typeof subject !== 'string' || /[\u0000-\u001f\u007f]/.test(subject))) {
    return { reason: "The draft's subject isn't one plain line of text, so Mako refused it." };
  }
  const body = own(args, 'body');
  if (body !== undefined && typeof body !== 'string') {
    return { reason: "The draft's body isn't text, so Mako refused it." };
  }
  for (const name of rule.args) {
    const value = own(args, name);
    if (value === undefined || value === '') continue;
    const list = typeof value === 'string' ? [value] : value;
    if (!Array.isArray(list)) return { reason: `The draft's ${name} isn't a list of addresses, so Mako refused it.` };
    for (const address of list) {
      if (typeof address !== 'string' || address.length > 254 || !PLAIN_ADDRESS.test(address)) {
        return { reason: `The draft's ${name} holds something that isn't a plain email address, so Mako refused it.` };
      }
      recipients.push(`${name}: ${address}`);
      if (recipients.length > MAX_DRAFT_RECIPIENTS) {
        return { reason: `The draft names more than ${MAX_DRAFT_RECIPIENTS} recipients, so Mako refused it.` };
      }
    }
  }
  return { recipients };
}

class Broken extends Error {}

function own(object, key) {
  return object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Control characters removed, addresses replaced, length capped.
// The field is cut before any pattern runs: the patterns below take time that grows with the
// square of a crafted string's length, and a field can be close to the 1 MiB input cap. A cut
// address at the edge is still replaced, since each pattern needs only its start.
function clean(value) {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, FIELD_MAX * 2)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]')
    .replace(/\bwww\.\S+/gi, '[address]')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/gi, '[address]')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[address]')
    .slice(0, FIELD_MAX);
}

function readList(listFile, options = {}) {
  if (typeof listFile !== 'string' || !listFile || !path.isAbsolute(listFile)) {
    throw new Broken('The connected-apps guard was started without an absolute pane list path.');
  }
  let raw;
  let rawBytes;
  try {
    const stat = fs.statSync(listFile);
    if (!stat.isFile() || stat.size > MAX_LIST_BYTES) throw new Error('not a small file');
    rawBytes = fs.readFileSync(listFile);
    raw = rawBytes.toString('utf8');
  } catch (error) {
    const why = error && error.code === 'ENOENT' ? 'it is missing'
      : error && (error.code === 'EACCES' || error.code === 'EPERM') ? 'permission was refused'
        : 'it is not a small file';
    throw new Broken(`The connected-apps guard couldn't read this pane's app list (${why}).`);
  }
  // The list must be byte for byte the one S96 wrote at launch: its sha256 is an argument of the
  // hook command in the pane's own --settings, not an environment variable a settings file's env
  // might override (Node's own variables, such as NODE_OPTIONS, are S96's to clear:
  // docs/CONNECTED-APPS.md, section 3). An edited list (a new folder id included) is refused.
  const expected = options.sha256;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) {
    throw new Broken("The connected-apps guard was started without a valid list fingerprint.");
  }
  const actual = crypto.createHash('sha256').update(rawBytes).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
    throw new Broken("This pane's connected-apps list was changed after the pane started.");
  }
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    throw new Broken("This pane's connected-apps list is damaged.");
  }
  if (!isPlainObject(list) || own(list, 'version') !== LIST_VERSION) {
    throw new Broken("This pane's connected-apps list has an unknown version.");
  }
  const paneId = own(list, 'paneId');
  const logFile = own(list, 'logFile');
  const apps = own(list, 'apps');
  if (typeof paneId !== 'string' || !PANE_ID_PATTERN.test(paneId)) throw new Broken("This pane's connected-apps list is damaged.");
  if (typeof logFile !== 'string' || !path.isAbsolute(logFile) || /[\0\r\n]/.test(logFile)) {
    throw new Broken("This pane's connected-apps list is damaged.");
  }
  if (!Array.isArray(apps)) throw new Broken("This pane's connected-apps list is damaged.");
  const seenApps = new Set();
  for (const app of apps) {
    if (!isPlainObject(app) || typeof own(app, 'id') !== 'string' || typeof own(app, 'serverName') !== 'string' ||
        typeof own(app, 'source') !== 'string' || !Array.isArray(own(app, 'tools'))) {
      throw new Broken("This pane's connected-apps list is damaged (an app entry).");
    }
    const ceiling = CEILING.find((entry) => entry.id === own(app, 'id'));
    if (!ceiling || seenApps.has(ceiling.id) || own(app, 'serverName') !== ceiling.serverName || own(app, 'source') !== ceiling.source) {
      throw new Broken("This pane's connected-apps list names an app or server Mako doesn't allow.");
    }
    seenApps.add(ceiling.id);
    for (const tool of own(app, 'tools')) {
      if (!isPlainObject(tool) || typeof own(tool, 'name') !== 'string' || !Array.isArray(own(tool, 'args'))) {
        throw new Broken("This pane's connected-apps list is damaged (a tool entry).");
      }
      if (!ceiling.tools.includes(own(tool, 'name'))) {
        throw new Broken("This pane's connected-apps list names a tool Mako never allows.");
      }
      for (const rule of own(tool, 'args')) {
        if (!isPlainObject(rule) || typeof own(rule, 'name') !== 'string' || typeof own(rule, 'equals') !== 'string' || !own(rule, 'equals')) {
          throw new Broken("This pane's connected-apps list is damaged (an argument rule).");
        }
      }
      const required = ceiling.requiredArgs.find((entry) => entry.tool === own(tool, 'name'));
      const names = own(tool, 'args').map((rule) => own(rule, 'name')).sort();
      const expected = required ? [...required.args].sort() : [];
      if (names.length !== expected.length || names.some((name, i) => name !== expected[i])) {
        throw new Broken("This pane's connected-apps list is missing a required argument rule.");
      }
    }
  }
  if (options.paneId !== paneId) {
    throw new Broken("This connected-apps list belongs to a different pane.");
  }
  return { paneId, logFile, apps };
}

function shortName(toolName) {
  if (typeof toolName !== 'string') return '';
  const at = toolName.lastIndexOf('__');
  return at >= 0 ? toolName.slice(at + 2) : toolName;
}

function decide(list, input) {
  const toolName = own(input, 'tool_name');
  const toolInput = own(input, 'tool_input');
  const server = own(input, 'mcp_server');
  const args = isPlainObject(toolInput) ? toolInput : {};
  const fileName = typeof own(args, 'title') === 'string' ? own(args, 'title')
    : typeof own(args, 'name') === 'string' ? own(args, 'name') : own(args, 'subject');
  let appId = 'unknown';
  let entry = null;
  if (typeof toolName === 'string') {
    for (const app of list.apps) {
      const match = own(app, 'tools').find((tool) => own(tool, 'name') === toolName);
      if (match) {
        appId = own(app, 'id');
        entry = { app, tool: match };
        break;
      }
    }
  }
  const record = {
    app: appId,
    action: shortName(toolName).slice(0, FIELD_MAX * 2),
    file: typeof fileName === 'string' ? fileName.slice(0, FIELD_MAX * 2) : '',
  };
  if (!entry) return { ...record, allowed: false, reason: "This app action isn't on the list for this pane, so Mako refused it." };
  if (!isPlainObject(server) || own(server, 'source') !== 'claudeai' || own(server, 'source') !== own(entry.app, 'source') ||
      own(server, 'name') !== own(entry.app, 'serverName')) {
    return { ...record, allowed: false, reason: "This call didn't come from the connected app Mako allows, so Mako refused it." };
  }
  if (!isPlainObject(toolInput)) {
    return { ...record, allowed: false, reason: 'This app action had no readable arguments, so Mako refused it.' };
  }
  for (const rule of own(entry.tool, 'args')) {
    if (own(toolInput, own(rule, 'name')) !== own(rule, 'equals')) {
      const reason = own(rule, 'name') === 'parentId'
        ? 'Drafts may only go in the folder you chose for this project, so Mako refused it.'
        : `The ${clean(own(rule, 'name'))} argument isn't the one this pane allows, so Mako refused it.`;
      return { ...record, allowed: false, reason };
    }
  }
  const ceiling = CEILING.find((item) => item.id === appId);
  const recipientRule = ceiling && ceiling.recipientTools ? ceiling.recipientTools.find((rule) => rule.tool === toolName) : null;
  if (recipientRule) {
    const found = draftRecipients(recipientRule, toolInput);
    if (found.reason) return { ...record, allowed: false, reason: found.reason };
    const shown = found.recipients.length ? found.recipients.join(', ') : 'no recipients';
    return {
      ...record,
      recipients: found.recipients,
      allowed: true,
      reason: `Draft allowed (${shown}). It stays in the linked account's Gmail drafts until you send it yourself.`,
      // Shown in the pane itself (Claude Code's systemMessage, documented as shown to the user), so
      // Blue sees who a draft is for before he opens it; whether an allow's reason alone is shown
      // in the pane is not verified (issue #885). The hook runs before the call, so the line says
      // the draft is allowed, not that it was made: Google may still refuse it.
      paneNote: found.recipients.length
        ? `Gmail draft allowed for: ${shown}. If it is made, it stays in the linked account's Gmail drafts until you send it yourself.`
        : "Gmail draft allowed with no recipients. If it is made, it stays in the linked account's Gmail drafts until you send it yourself.",
    };
  }
  return { ...record, allowed: true, reason: 'Allowed by this pane\'s connected-apps list.' };
}

function writeLog(list, result) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    pane: clean(list.paneId),
    app: clean(result.app),
    action: clean(result.action),
    file: clean(result.file),
    result: result.allowed ? 'allowed' : 'refused',
    // A draft's recipients, so Blue sees each one (each already checked as a plain address).
    ...(result.recipients ? { recipients: result.recipients } : {}),
  });
  try {
    fs.mkdirSync(path.dirname(list.logFile), { recursive: true });
    fs.appendFileSync(list.logFile, `${line}\n`, { encoding: 'utf8' });
  } catch {
    throw new Broken("Mako couldn't write this pane's connected-apps log, so it refused the call.");
  }
}

function respond(result) {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: result.allowed ? 'allow' : 'deny',
        permissionDecisionReason: result.reason,
      },
      ...(result.allowed && result.paneNote ? { systemMessage: result.paneNote } : {}),
    })}\n`,
  );
}

function brokenExit(message) {
  try {
    process.stderr.write(`${message}\n`);
  } finally {
    process.exit(2);
  }
}

function handle(raw, argv) {
  if (argv.length !== 3) {
    throw new Broken('The connected-apps guard needs exactly three arguments: the list file, the pane id and its fingerprint.');
  }
  const [listFile, paneId, sha256] = argv;
  const list = readList(listFile, { paneId, sha256 });
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new Broken("The connected-apps guard got input it couldn't read, so it refused the call.");
  }
  if (!isPlainObject(input) || typeof own(input, 'tool_name') !== 'string') {
    throw new Broken("The connected-apps guard got input it couldn't read, so it refused the call.");
  }
  const result = decide(list, input);
  writeLog(list, result);
  respond(result);
}

function main() {
  process.on('uncaughtException', (error) => brokenExit(failedMessage(error)));
  const argv = process.argv.slice(2);
  const chunks = [];
  let size = 0;
  let done = false;
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    brokenExit('The connected-apps guard got no input in time, so it refused the call.');
  }, STDIN_TIMEOUT_MS);
  process.stdin.on('data', (chunk) => {
    if (done) return;
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) {
      done = true;
      clearTimeout(timer);
      brokenExit('The connected-apps guard got too much input, so it refused the call.');
      return;
    }
    chunks.push(chunk);
  });
  process.stdin.on('error', () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    brokenExit("The connected-apps guard couldn't read its input, so it refused the call.");
  });
  process.stdin.on('end', () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try {
      handle(Buffer.concat(chunks).toString('utf8'), argv);
    } catch (error) {
      brokenExit(error instanceof Broken ? error.message : failedMessage(error));
    }
  });
}

function failedMessage(error) {
  const name = clean(error && error.name ? String(error.name) : 'Error').slice(0, 40);
  const detail = clean(error && error.message ? String(error.message).split('\n')[0] : '').slice(0, 120);
  return `The connected-apps guard failed (${name}${detail ? `: ${detail}` : ''}), so it refused the call.`;
}

if (require.main === module) main();

module.exports = { CEILING, MAX_DRAFT_RECIPIENTS, clean, decide, draftRecipients, readList };
