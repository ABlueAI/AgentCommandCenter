#!/usr/bin/env node
'use strict';

// Mako connected-apps guard (S99; docs/CONNECTED-APPS.md, section 3). A PreToolUse hook, plain
// Node, no dependencies:   node connector-guard.js <pane list file>
//
// It allows an MCP tool call only when the tool is exactly on the pane's list, the call comes from
// the claude.ai connector of that app, and the argument rules hold. Anything else is refused with
// one plain sentence and no prompt. It logs one line per call before deciding, and refuses if it
// can't. Broken input of any kind exits 2, which Claude Code treats as a block (S96 also sets
// onFailure to block, for a crash or a missing script).

const fs = require('node:fs');
const path = require('node:path');

const LIST_VERSION = 1;
const STDIN_TIMEOUT_MS = 5000;
const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_LIST_BYTES = 256 * 1024;
const FIELD_MAX = 200;
const PANE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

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
function clean(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address]')
    .replace(/\bwww\.\S+/gi, '[address]')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[address]')
    .slice(0, FIELD_MAX);
}

function readList(listFile) {
  if (typeof listFile !== 'string' || !listFile || !path.isAbsolute(listFile)) {
    throw new Broken('The connected-apps guard was started without an absolute pane list path.');
  }
  let raw;
  try {
    const stat = fs.statSync(listFile);
    if (!stat.isFile() || stat.size > MAX_LIST_BYTES) throw new Error('not a small file');
    raw = fs.readFileSync(listFile, 'utf8');
  } catch {
    throw new Broken("The connected-apps guard couldn't read this pane's app list.");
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
  for (const app of apps) {
    if (!isPlainObject(app) || typeof own(app, 'id') !== 'string' || typeof own(app, 'serverName') !== 'string' ||
        typeof own(app, 'source') !== 'string' || !Array.isArray(own(app, 'tools'))) {
      throw new Broken("This pane's connected-apps list is damaged.");
    }
    for (const tool of own(app, 'tools')) {
      if (!isPlainObject(tool) || typeof own(tool, 'name') !== 'string' || !Array.isArray(own(tool, 'args'))) {
        throw new Broken("This pane's connected-apps list is damaged.");
      }
      for (const rule of own(tool, 'args')) {
        if (!isPlainObject(rule) || typeof own(rule, 'name') !== 'string' || typeof own(rule, 'equals') !== 'string') {
          throw new Broken("This pane's connected-apps list is damaged.");
        }
      }
    }
  }
  if (process.env.MAKO_PANE_ID !== paneId) {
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
  const fileName = typeof own(args, 'title') === 'string' ? own(args, 'title') : own(args, 'name');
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
  const record = { app: appId, action: shortName(toolName), file: typeof fileName === 'string' ? fileName : '' };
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
      return { ...record, allowed: false, reason: 'Drafts may only go in the folder you chose for this project, so Mako refused it.' };
    }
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

function handle(raw, listFile) {
  const list = readList(listFile);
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
  const listFile = process.argv[2];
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
      handle(Buffer.concat(chunks).toString('utf8'), listFile);
    } catch (error) {
      brokenExit(error instanceof Broken ? error.message : 'The connected-apps guard failed, so it refused the call.');
    }
  });
}

process.on('uncaughtException', () => brokenExit('The connected-apps guard failed, so it refused the call.'));

if (require.main === module) main();

module.exports = { clean, decide, readList };
