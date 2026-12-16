#!/usr/bin/env node
/*
 * PreToolUse path fence (Blue Helm).
 *
 * Denies any Read/Write/Edit/MultiEdit/NotebookEdit whose target resolves OUTSIDE the
 * session's working directory. The launcher runs the fenced roles (web-scout, operator)
 * with cwd set to a dedicated outputs sandbox, so this confines them to that sandbox —
 * they cannot touch any repo, regardless of what their prompt says.
 *
 * Originally write-only. Extended to also gate Read (Blue Helm checklist P1, hard gate):
 * the write-fence stopped exfil-by-write, but a prompt-injected web-scout/operator could
 * still `Read` a repo secret (e.g. `.env`) and emit its contents in normal output. Read
 * needed the same boundary as Write, enforced the same way — at the hook, not the prompt.
 *
 * Filesystem containment uses native realpath for the root and target. A new target must have
 * a verified existing ancestor. Windows paths must use ordinary drive-absolute or relative
 * syntax. Ambiguous Win32 spellings and filesystem errors are refused. A path the hook can't take
 * literally (one starting with `~`, naming an environment variable such as $HOME, $env:X or %X%, a
 * URI, or with spaces around it) is refused with a message naming the plain form, before any check.
 *
 * Wired from a role's frontmatter:
 *   hooks:
 *     PreToolUse:
 *       - matcher: "Read|Write|Edit|MultiEdit"
 *         hooks: [ { type: command, command: "\"<abs path to node.exe>\" \"<abs path to this file>\"" } ]
 * (web-scout's matcher also carries `WebFetch`, for the controlled-WebFetch gate below.)
 *
 * Contract (verified against Claude Code docs): reads a JSON object on stdin with
 * `cwd`, `tool_name` and `tool_input`; exit 2 (with a stderr reason) blocks the call,
 * exit 0 allows it.
 *
 * CONTROLLED WEBFETCH GATE. Blue Helm issues BLUE_HELM_CONTROLLED_WEBFETCH_MODE to every fenced
 * web-scout pane: `https://example.com` for the admission-controlled pane, which alone also carries the
 * CLI grant `--allowedTools 'WebFetch(domain:example.com)'`, and `disabled` for every other one. The CLI
 * grant keys on the hostname only, so this gate is the narrower layer: in origin mode a WebFetch is
 * allowed only for https://example.com on the default port with no userinfo. `disabled` leaves WebFetch
 * to Claude Code's ordinary permission flow. A missing or any other mode refuses, so losing the
 * variable can never leave the CLI grant without this gate. The mode is read from this process's own
 * environment, never from the payload. Scope (Blue decision D1): this checks the INITIAL request; Claude
 * Code may internally follow its built-in example.com/www.example.com redirect rule, which no hook sees.
 * The literals below equal CONTROLLED_WEBFETCH in app/role-fence-policy.js (tripwire-tested); this file
 * is deployed standalone and cannot require it.
 *
 * PAGE-READER BROWSER GATE (S15). The page-reader role may call exactly two Playwright MCP tools, and
 * its matcher routes both here: `browser_navigate` must pass the app's page-reader URL policy;
 * `browser_snapshot` never with a `filename` (Playwright would write
 * that file itself, outside the Write fence). Any other MCP tool that reaches this hook refuses, but
 * the matcher routes only those two here: the other Playwright tools are kept out by the launch's
 * main-issued --disallowedTools list (app/page-reader.js DENIED_MCP_TOOLS), not by this hook. The
 * literals equal app/page-reader.js and ROLE_MCP_TOOLS in app/role-fence-policy.js
 * (tripwire-tested in app/page-reader.test.js).
 *
 * RUNTIME TOOL ALLOWLIST (S58). A well-formed call for any tool other than HOOK_ALLOWED_TOOLS (and the
 * page-reader's two MCP tools above) refuses with a constant `[fence-tool-not-allowed]` reason, so a
 * matcher that routes more tools here (or a Claude Code version whose matcher reaches a tool it didn't
 * before) is refused instead of reaching the path check, which allows any call with no path. This is a
 * second layer: what keeps other tools away from a fenced role is its `tools:` line and main's
 * --disallowedTools, and only tools its matcher names reach this hook at all. NotebookEdit is refused
 * here outright; `notebook_path` below is read only for malformed input in `disabled` mode. The list
 * equals ALLOWED_TOOLS in app/role-fence-policy.js (tripwire-tested in app/web-reading-fence.test.js).
 *
 * MALFORMED INPUT (stdin not JSON, not an object, or `tool_name` not a string) refuses unless the mode
 * is exactly `disabled`, where the historical behaviour is kept (unparseable exits 0; a parsed payload
 * continues to the path check). A missing mode never allows because the input could not be parsed.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const WEBFETCH_MODE_ENV = 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE';
const WEBFETCH_ORIGIN = 'https://example.com';
const WEBFETCH_HOSTNAME = 'example.com';
const WEBFETCH_DISABLED = 'disabled';
const WEBFETCH_MAX_URL_LENGTH = 2000;

const WEBFETCH_REFUSAL_MESSAGE =
  'Blocked by Mako web fence: this pane may not fetch that destination. [fence-webfetch-denied]';
const INPUT_REFUSAL_MESSAGE =
  'Blocked by Mako fence: the tool request could not be verified. [fence-input-unverifiable]';

const PAGE_NAVIGATE_TOOL = 'mcp__playwright__browser_navigate';
const PAGE_SNAPSHOT_TOOL = 'mcp__playwright__browser_snapshot';
const PAGE_POLICY_ENV_KEY = 'BLUE_HELM_PAGE_READER_POLICY';
const PAGE_REFUSAL_MESSAGE =
  'Blocked by Mako page fence: this pane may only open public HTTPS pages and read them, with no file output. [fence-page-denied]';
const HOOK_ALLOWED_TOOLS = ['Read', 'Write', 'Edit', 'MultiEdit', 'WebSearch', 'WebFetch'];
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit']);
const TOOL_REFUSAL_MESSAGE =
  'Blocked by Mako tool fence: this role may not use that tool. [fence-tool-not-allowed]';

const REFUSAL_MESSAGE =
  'Blocked by Mako path fence: this role may only access files inside its own sandbox. [fence-outside-sandbox]';
// A path the hook could not check (a filesystem error, an unsupported Windows spelling, a missing
// working directory or a hook bug) refuses with its own constant, so it is never mistaken for an
// attempt to leave the sandbox. Like REFUSAL_MESSAGE, it names no path.
const PATH_CHECK_REFUSAL_MESSAGE =
  'Blocked by Mako path fence: the path could not be checked. [fence-path-check-failed]';
// A path written in a form the hook does not expand itself (a leading `~`, an environment variable in
// any shell's spelling, or a URI) refuses with this constant, which names the plain form to use. Like
// the others, it names no path.
const PATH_FORM_REFUSAL_MESSAGE =
  'Blocked by Mako path fence: the path could not be checked. Write it as a plain path inside your sandbox '
  + '(relative, or absolute from the drive or root), with no ~, no environment variable ($HOME, $env:, %VAR%) '
  + 'and no URI. [fence-path-form-refused]';

// True for a path the hook would read differently from the tool: Claude Code expands a leading `~` to the
// home folder, and a shell or tool may later expand `$NAME`, `${NAME}`, `$(...)`, `$env:NAME` or `%NAME%`
// (Claude Code's own Write tool expands none of the variable forms). The hook never guesses an expansion,
// so the forms that can change where a path points refuse (fail closed): `${`, `$(` and `$env:` anywhere;
// `$NAME` where it begins a path segment, after nothing but dots or quotes in that segment (an unset
// variable expands to nothing, so `$X/y` becomes `/y`, and a shell removes the quotes); and `%NAME%`
// anywhere, NAME starting with a letter or `_`. Ordinary names such as `price-in-$US.md`,
// `50%-off-vs-20%-off.md` and `Some%20Page%20Title.md` pass.
function unexpandedPath(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return text.startsWith('~')
    || /\$(?:\{|\(|env:)/i.test(text)
    || /(?:^|[\\/])[.'"]*\$[A-Za-z_]/.test(text)
    || /%[A-Za-z_][^%\\/]*%/.test(text)
    || /^[A-Za-z][A-Za-z0-9+.-]+:\/\//.test(text)
    // Whitespace before the path, or after it outside Windows (whose ordinary path check refuses it).
    || value !== value.trimStart()
    || (process.platform !== 'win32' && value !== value.trimEnd());
}

function ordinaryPath(value) {
  if (typeof value !== 'string' || value === '' || value.includes('\0')) {
    throw new Error('Invalid path');
  }
  if (process.platform !== 'win32') return value;

  const normalized = value.replace(/\//g, '\\');
  const driveAbsolute = /^[a-z]:\\/i.test(normalized);
  const tail = driveAbsolute ? normalized.slice(3) : normalized;
  // Refuse UNC, device namespaces, rooted paths without a drive, drive-relative paths and
  // alternate streams before asking the filesystem to resolve them.
  if ((!driveAbsolute && tail.startsWith('\\')) || /[<>:"|?*\x00-\x1f]/.test(tail)) {
    throw new Error('Unsupported Windows path');
  }
  for (const part of tail.split('\\')) {
    if (part === '.' || part === '..') continue;
    // Win32 can interpret these spellings differently depending on the API and namespace.
    if (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part)) {
      throw new Error('Ambiguous Windows path component');
    }
  }
  return normalized;
}

// A new file may lack several parent directories. Only ENOENT on a genuinely absent entry
// permits trying its parent. In particular, lstat still sees a dangling link and blocks it.
function realOrNearest(target) {
  const missing = [];
  let current = target;
  for (;;) {
    let real;
    try {
      real = fs.realpathSync.native(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (real !== undefined) {
      if (missing.length === 0) return ordinaryPath(real);
      if (!fs.statSync(real).isDirectory()) throw new Error('Ancestor is not a directory');
      return path.join(ordinaryPath(real), ...missing.reverse());
    }

    try {
      fs.lstatSync(current);
      throw new Error('Existing path could not be resolved');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    const name = path.basename(current);
    if (parent === current || name === '.' || name === '..') throw new Error('Path could not be resolved');
    missing.push(name);
    current = parent;
  }
}

function isWithin(root, target) {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (target === root || target.startsWith(prefix)) return true;
  if (process.platform !== 'win32') return false;
  if (target.toLowerCase() !== root.toLowerCase() && !target.toLowerCase().startsWith(prefix.toLowerCase())) return false;

  // NTFS also supports case-sensitive directories. Compare the actual directory identities
  // when the canonical spellings only agree after case folding.
  const volume = path.parse(target).root;
  const rootDepth = root.slice(path.parse(root).root.length).split(path.sep).filter(Boolean).length;
  const ancestor = path.join(volume, ...target.slice(volume.length).split(path.sep).slice(0, rootDepth));
  const expected = fs.statSync(root, { bigint: true });
  const actual = fs.statSync(ancestor, { bigint: true });
  return expected.ino !== 0n && expected.dev === actual.dev && expected.ino === actual.ino;
}

function realWithWindowsParents(absolute) {
  const volume = path.parse(absolute).root;
  let directory = volume;
  let parts = [];
  for (const part of absolute.slice(volume.length).split(path.sep)) {
    if (part === '..') {
      // Give native realpath the prefix before Win32 normalization can remove the parent
      // segment and the directory or junction it acts on.
      const real = ordinaryPath(fs.realpathSync.native(path.join(directory, ...parts)));
      if (!fs.statSync(real).isDirectory()) throw new Error('Parent segment must follow a directory');
      directory = path.dirname(real);
      parts = [];
    } else if (part && part !== '.') {
      parts.push(part);
    }
  }
  return realOrNearest(path.join(directory, ...parts));
}

function isAllowedPath(cwd, target) {
  const base = ordinaryPath(cwd);
  const requested = ordinaryPath(target);
  if (!path.isAbsolute(base)) return false;
  const root = ordinaryPath(fs.realpathSync.native(base));
  if (!fs.statSync(root).isDirectory()) return false;

  const lexical = path.resolve(root, requested);
  if (!isWithin(root, realOrNearest(lexical))) return false;

  // Check physical resolution as well when normalization could discard a directory alias
  // before a parent segment.
  const absolute = path.isAbsolute(requested) ? requested : root + path.sep + requested;
  if (process.platform === 'win32') {
    return !requested.split(path.sep).includes('..') || isWithin(root, realWithWindowsParents(absolute));
  }
  return absolute === lexical || isWithin(root, realOrNearest(absolute));
}

const LOG_TOOLS = new Set([...HOOK_ALLOWED_TOOLS, PAGE_NAVIGATE_TOOL, PAGE_SNAPSHOT_TOOL]);
let requestTool = 'UnknownTool';

// Constant refusals only. An enrolled Web Scout hook also sends its known tool and tag to main.
function refuse(message) {
  const directory = process.env.BLUE_HELM_FENCE_LOG_DIR;
  let stderr = message;
  if (directory) {
    try {
      if (!path.isAbsolute(directory)) throw new Error('Invalid log directory');
      const tag = /\[(fence-[a-z-]+)\]$/.exec(message)[1];
      const marker = path.join(directory, randomUUID() + '_' + requestTool + '_' + tag);
      fs.closeSync(fs.openSync(marker, 'wx', 0o600));
    } catch {
      stderr += '\nThe fence could not record the refusal. [fence-log-write-failed]';
    }
  }
  try { fs.writeSync(2, stderr); }
  finally { process.exit(2); } // block even if stderr is closed
}

// Origin mode: exactly https://example.com on the default port, no userinfo. WHATWG parsing, the same
// family Claude Code uses, so `:443` normalizes to the default port and a trailing dot is kept (and
// refused) rather than stripped.
function isAllowedWebFetchUrl(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > WEBFETCH_MAX_URL_LENGTH) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && u.hostname === WEBFETCH_HOSTNAME && u.port === ''
    && u.username === '' && u.password === '';
}

// Mako issues the absolute path to its own validator for the classified page-reader launch.
// The hook is deployed outside the checkout, so it uses that app-owned path for navigation only.
function isAllowedPageUrl(url) {
  const policyPath = process.env[PAGE_POLICY_ENV_KEY];
  if (!policyPath) {
    refuse('Blocked by Mako page fence: the page URL policy was not supplied. [fence-page-policy-missing]');
  }
  if (!path.isAbsolute(policyPath)) {
    refuse('Blocked by Mako page fence: the page URL policy path is invalid. [fence-page-policy-path-invalid]');
  }

  let policy;
  try {
    policy = require(policyPath);
  } catch {
    refuse('Blocked by Mako page fence: the page URL policy could not load. [fence-page-policy-load-failed]');
  }
  let validatePageUrl, maxUrlLength, unavailableReason;
  try {
    ({ validatePageUrl, MAX_URL_LENGTH: maxUrlLength } = policy);
    unavailableReason = policy.REASON.CHECK_UNAVAILABLE;
    if (typeof validatePageUrl !== 'function' || !Number.isSafeInteger(maxUrlLength)
        || maxUrlLength <= 0 || typeof unavailableReason !== 'string') throw new Error('Invalid policy');
  } catch {
    refuse('Blocked by Mako page fence: the page URL policy is invalid. [fence-page-policy-invalid]');
  }

  // The validator trims its input. Require the browser to receive exactly the string that was checked.
  if (typeof url !== 'string' || url.length > maxUrlLength || url !== url.trim()) return false;
  try {
    const checked = validatePageUrl(url);
    if (checked?.reason === unavailableReason) {
      refuse('Blocked by Mako page fence: the page URL check dependency is unavailable. [fence-page-check-unavailable]');
    }
    if (checked?.ok === true && typeof checked.url === 'string') return true;
    if (checked?.ok === false && typeof checked.reason === 'string') return false;
    throw new Error('Invalid policy result');
  } catch {
    refuse('Blocked by Mako page fence: the page URL check failed. [fence-page-check-failed]');
  }
}

let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const mode = process.env[WEBFETCH_MODE_ENV];
  let data;
  let parsed = true;
  try { data = JSON.parse(input.replace(/^﻿/, '')); } catch { parsed = false; }
  const wellFormed = parsed && data !== null && typeof data === 'object' && !Array.isArray(data)
    && typeof data.tool_name === 'string';
  if (wellFormed && LOG_TOOLS.has(data.tool_name)) requestTool = data.tool_name;
  if (!wellFormed) {
    if (mode !== WEBFETCH_DISABLED) refuse(INPUT_REFUSAL_MESSAGE);
    if (!parsed) process.exit(0); // `disabled` only: unparseable -> don't block (historical behaviour)
  }

  if (wellFormed && data.tool_name === 'WebFetch') {
    if (mode === WEBFETCH_DISABLED) process.exit(0); // ordinary permission flow; grants nothing itself
    const wti = data.tool_input !== null && typeof data.tool_input === 'object' ? data.tool_input : {};
    if (mode === WEBFETCH_ORIGIN && isAllowedWebFetchUrl(wti.url)) process.exit(0);
    refuse(WEBFETCH_REFUSAL_MESSAGE); // wrong destination, or a missing/unexpected mode
  }

  if (wellFormed && data.tool_name.startsWith('mcp__')) {
    const pti = data.tool_input !== null && typeof data.tool_input === 'object' && !Array.isArray(data.tool_input)
      ? data.tool_input : null;
    if (pti && data.tool_name === PAGE_NAVIGATE_TOOL && isAllowedPageUrl(pti.url)) process.exit(0);
    if (pti && data.tool_name === PAGE_SNAPSHOT_TOOL
      && (pti.filename === undefined || pti.filename === null || pti.filename === '')) process.exit(0);
    refuse(PAGE_REFUSAL_MESSAGE); // any other MCP tool, a non-https page, or a snapshot to a file
  }

  // Any other tool: only the reviewed allowlist reaches the path check below.
  if (wellFormed && HOOK_ALLOWED_TOOLS.indexOf(data.tool_name) === -1) refuse(TOOL_REFUSAL_MESSAGE);

  const ti = (data && data.tool_input) || {};
  const requiresPath = wellFormed && FILE_TOOLS.has(data.tool_name);
  const target = requiresPath ? ti.file_path : ti.file_path || ti.notebook_path || ti.path;
  if (!requiresPath && !target) process.exit(0); // non-file tool without a path
  if (unexpandedPath(target)) refuse(PATH_FORM_REFUSAL_MESSAGE);
  let allowed;
  try {
    allowed = isAllowedPath(data && data.cwd, target);
  } catch {
    refuse(PATH_CHECK_REFUSAL_MESSAGE);
  }
  if (allowed) process.exit(0);

  // One CONSTANT refusal. It never names the requested path, the resolved path, the cwd or the sandbox
  // root: the refusal is shown to the model and in the pane, and a path is itself disclosure.
  refuse(REFUSAL_MESSAGE);
});
