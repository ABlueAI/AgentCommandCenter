'use strict';
// FENCED-ROLE DECLARATION POLICY (P4 + hook integrity).
//
// Applied to the EFFECTIVE role definition selected by role-definition-resolver.js, at spawn time,
// before any side effect. It answers one question: may this fenced role be launched at all?
//
// It replaces the pre-existing `verify-fence` whole-file regexes, which bound nothing structurally.
// An independent probe drove the real handler against synthetic content and got ok:true for all of:
//   * the canonical role;
//   * a role whose matcher covered only `Read` while its tools still declared `Write`;
//   * a role with an EMPTY `PreToolUse` list whose fence command sat under `PostToolUse`.
// So the checks here bind the approved command to the actual PreToolUse entry, and bind that same
// entry's matcher to the operations the role's own `tools:` line declares.
//
// THREAT LIMITATION, STATED HONESTLY AND NOT SOFTENED: every check here reads files the launching
// user can also write. This defeats an unreviewed or drifted declaration, a renderer-side bypass,
// and a stale deployment. It is NOT isolation from a malicious or compromised same-user process,
// which can edit the deployed role, the hook, or this application before the check runs.
//
// Pure apart from injected filesystem/hash accessors.

const { parseRoleFrontmatter } = require('./role-frontmatter');

// The dormant-but-catastrophic set. `Bash` gives a shell the path fence cannot gate (its input is a
// command string, not a file path); `Glob` and `NotebookEdit` reach paths the matcher does not cover.
// Kept as its own list for two reasons: it heads the main-issued `--disallowedTools` denial
// (CLI_DENIED_TOOLS below, defense in depth at the CLI), and it keeps its specific refusal reason.
// ALLOWED_TOOLS below already excludes it.
const FORBIDDEN_TOOLS = Object.freeze(['Bash', 'Glob', 'NotebookEdit']);

// Tools whose invocation carries a filesystem path and therefore MUST be covered by the fence
// matcher when the role declares them.
const PATH_CAPABLE_TOOLS = Object.freeze(['Read', 'Write', 'Edit', 'MultiEdit']);

// THE EXPLICIT ALLOWLIST. A fenced role may declare ONLY these tools; anything else refuses. It
// replaces acceptance-by-denylist, under which any tool not named in FORBIDDEN_TOOLS was accepted
// with no hook coverage — `Grep` (content search anywhere), `PowerShell` (the Windows equivalent of
// the shell Bash is forbidden for), `Agent`/`Task` (delegation outside the frontmatter hook), or any
// name a future CLI adds.
//
// Derived, not guessed: the three tracked fenced roles declare exactly `WebSearch, WebFetch, Read,
// Write`; the canonical matcher is `Read|Write|Edit|MultiEdit` (web-scout's adds `WebFetch` for the
// controlled-WebFetch gate below), and fence-write.js gates the path of those four. So every allowed filesystem tool is a PATH_CAPABLE_TOOLS member the matcher check
// below requires coverage for, and the only non-filesystem entries are the two web tools. Adding a
// tool here is a policy change that needs its own review.
const ALLOWED_TOOLS = Object.freeze(['Read', 'Write', 'Edit', 'MultiEdit', 'WebSearch', 'WebFetch']);

// THE FENCED LAUNCH'S CLI DENIAL (#270). main.js passes this list as `--disallowedTools` to every fenced
// role launch, so the CLI itself refuses the tools this file refuses at declaration and names above:
// FORBIDDEN_TOOLS, the Windows shell (`PowerShell`), content search (`Grep`) and delegation (`Agent`,
// and its older name `Task`). A declaration check alone proves only what the role file says; this list
// holds even if a deployed role file drifts after the check. A tool name the CLI doesn't know is an
// inert rule. Kept separate from FORBIDDEN_TOOLS so each declared tool keeps its own refusal reason.
const CLI_DENIED_TOOLS = Object.freeze(FORBIDDEN_TOOLS.concat(['PowerShell', 'Grep', 'Agent', 'Task']));

// S15 PAGE READER (Blue's verdict 2026-11-03: ADOPT Playwright MCP). The ONLY MCP tools any fenced
// role may declare, granted to `page-reader` by role IDENTITY and to no other role. The same role must
// route both through the canonical fence hook entry (matcher coverage, below), because the hook is
// what limits navigation to https: and refuses a snapshot written to a file. Literals equal
// page-reader.js MCP_TOOLS and scripts/hooks/fence-write.js (tripwire-tested in page-reader.test.js).
const ROLE_MCP_TOOLS = Object.freeze({
  'page-reader': Object.freeze(['mcp__playwright__browser_navigate', 'mcp__playwright__browser_snapshot']),
});

function roleMcpTools(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_MCP_TOOLS, role) ? ROLE_MCP_TOOLS[role] : [];
}

// CONTROLLED WEBFETCH GRANT (run -d case 6). The ONE destination a controlled run may fetch without a
// terminal permission dialog, which controlled-run admission cannot answer. MAIN-ISSUED, like
// FORBIDDEN_TOOLS: no renderer field, role Markdown or prompt text reaches it.
//
// Two layers, because the CLI rule alone is too wide. Claude Code keys WebFetch permission on the URL's
// hostname only (port, scheme, path and userinfo discarded) and auto-allows its built-in pre-approved
// hosts, so `allowedToolsRule` by itself would approve https://example.com:8443/ and docs hosts. The
// fence hook therefore applies the exact origin gate first, switched on by `modeEnvKey`, which main
// issues to every fenced web-scout pane: the origin for the admission-controlled pane, `disabledMode`
// for every other one. A missing or unexpected mode refuses WebFetch in the hook, so losing the
// variable can never leave the CLI grant without the gate.
//
// Blue decision D1 bounds what this guarantees: the INITIAL request must be https://example.com on the
// default HTTPS port. Claude Code may internally follow its built-in example.com/www.example.com
// redirect rule, which no hook or permission check sees.
//
// scripts/hooks/fence-write.js is deployed standalone and cannot require this module; it carries the
// same literals, and a tripwire test holds them equal.
const CONTROLLED_WEBFETCH = Object.freeze({
  role: 'web-scout',
  origin: 'https://example.com',
  hostname: 'example.com',
  allowedToolsRule: 'WebFetch(domain:example.com)',
  modeEnvKey: 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE',
  disabledMode: 'disabled',
});

/**
 * Validate a controlled-WebFetch policy object. Returns the list of problems (empty when valid).
 * Checked when this module loads, so a malformed constant stops the application instead of issuing a
 * wider grant than reviewed.
 */
function controlledWebFetchProblems(p) {
  const problems = [];
  const v = p && typeof p === 'object' ? p : {};
  if (v.role !== 'web-scout') problems.push('role');
  // Plain lowercase DNS labels with at least one dot: no wildcard, port, userinfo, path or space.
  if (typeof v.hostname !== 'string' || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v.hostname)) problems.push('hostname');
  if (typeof v.origin !== 'string' || v.origin !== 'https://' + v.hostname) {
    problems.push('origin');
  } else {
    let u = null;
    try { u = new URL(v.origin); } catch (e) { u = null; }
    if (!u || u.origin !== v.origin || u.port !== '' || u.hostname !== v.hostname) problems.push('origin');
  }
  if (typeof v.allowedToolsRule !== 'string' || v.allowedToolsRule !== 'WebFetch(domain:' + v.hostname + ')') {
    problems.push('allowedToolsRule');
  }
  if (typeof v.modeEnvKey !== 'string' || !/^BLUE_HELM_[A-Z_]+$/.test(v.modeEnvKey)) problems.push('modeEnvKey');
  if (v.disabledMode !== 'disabled' || v.disabledMode === v.origin) problems.push('disabledMode');
  return problems;
}

{
  const problems = controlledWebFetchProblems(CONTROLLED_WEBFETCH);
  if (problems.length) throw new Error('role-fence-policy: CONTROLLED_WEBFETCH invalid: ' + problems.join(', '));
}

/**
 * controlledWebFetchLaunch({ fenced, role, controlled }) -> { allowedToolsRule, mode }
 *
 * Every input is MAIN-OWNED: `fenced` and `role` from the main classification, `controlled` from the
 * admission claim. Only a strict `true` counts. `allowedToolsRule` is non-null for the controlled,
 * fenced web-scout pane alone; `mode` is issued to every fenced web-scout pane and to nothing else.
 */
function controlledWebFetchLaunch(input) {
  const i = input || {};
  const fencedWebScout = i.fenced === true && i.role === CONTROLLED_WEBFETCH.role;
  if (!fencedWebScout) return { allowedToolsRule: null, mode: null };
  if (i.controlled === true) {
    return { allowedToolsRule: CONTROLLED_WEBFETCH.allowedToolsRule, mode: CONTROLLED_WEBFETCH.origin };
  }
  return { allowedToolsRule: null, mode: CONTROLLED_WEBFETCH.disabledMode };
}

// #389 WEB SCOUT SEARCH GRANT (D-118 D; Blue, 2026-12-26 on #544: "D is yes: Web Scout may search
// without asking me each time, and fetching a page still asks."). A fenced web-scout pane runs in the CLI's
// default permission mode, where nothing pre-allowed WebSearch, so each search raised a terminal
// prompt and a refused prompt cancelled every parallel search with it. MAIN-ISSUED, like
// FORBIDDEN_TOOLS: no renderer field, role Markdown or prompt text reaches it. It names the bare
// WebSearch tool only; WebFetch stays behind CONTROLLED_WEBFETCH and the fence hook's origin gate.
// The admission-controlled pane does not get it: its reviewed live-run tool set stays as it was.
const WEB_SCOUT_SEARCH_GRANT = Object.freeze({ role: 'web-scout', allowedTools: Object.freeze(['WebSearch']) });

/**
 * fencedAllowedTools({ fenced, role, webFetch }) -> string[]
 *
 * The one `--allowedTools` list for a fenced role launch other than the page reader (which carries its
 * own MCP list). `fenced` and `role` are main-owned classification values (strict `true` only);
 * `webFetch` is controlledWebFetchLaunch()'s result. An ordinary fenced web-scout pane gets WebSearch.
 * The admission-controlled pane keeps its reviewed tool set unchanged: exactly CONTROLLED_WEBFETCH's
 * rule and no WebSearch (its live-run limits treat WebSearch as unauthorized there). Any other non-null
 * rule, or the controlled rule on another launch, THROWS (FENCED_ALLOWED_TOOLS_UNEXPECTED_RULE), which
 * pty-start turns into a visible `command-build-failed` refusal, never a pane launched without the
 * grant its admission run expects. Every other launch gets an empty list, so no flag is emitted.
 */
const FENCED_ALLOWED_TOOLS_UNEXPECTED_RULE = 'fenced-allowed-tools: unexpected webFetch rule';
function fencedAllowedTools(input) {
  const i = input || {};
  if (i.fenced !== true) return [];
  const rule = i.webFetch ? i.webFetch.allowedToolsRule : null;
  if (rule === null || rule === undefined) {
    return i.role === WEB_SCOUT_SEARCH_GRANT.role ? WEB_SCOUT_SEARCH_GRANT.allowedTools.slice() : [];
  }
  if (i.role !== CONTROLLED_WEBFETCH.role || rule !== CONTROLLED_WEBFETCH.allowedToolsRule) {
    throw new Error(FENCED_ALLOWED_TOOLS_UNEXPECTED_RULE);
  }
  return [rule];
}

// S58 FENCED WEB-READING AGENTS. Every agent that reads the open web runs fenced: this tool
// allowlist plus the fence hook, as S15's page reader does. Decided by ALLOWLIST, not by naming the
// web tools: a tool counts as able to reach the web unless it is in NON_WEB_TOOLS. So `WebSearch`,
// `WebFetch`, every MCP tool (an MCP server can fetch anything), the delegation tools `Agent` and
// `Task` (a subagent they start has WebFetch and WebSearch by default and runs outside this fence)
// and any tool name a future Claude Code adds all count, and a role declaring one must be fenced.
// `Bash` can reach the network too; it is in NON_WEB_TOOLS only because it is the builder's ordinary
// shell, and it is FORBIDDEN_TOOLS for every fenced role. That boundary is S58's stated scope: the
// builder and bare `claude` panes are unfenced by design (docs/PLAN-1.1.md S58, PR #245).
const WEB_READING_TOOLS = Object.freeze(['WebSearch', 'WebFetch']);
const NON_WEB_TOOLS = Object.freeze(['Read', 'Grep', 'Glob', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'TodoWrite', 'Bash']);
// S80 part 2c (d): the one MCP tool that is not web-reading, by its exact name. Mako's own worker
// server (app/composer/worker-server.js, SERVER_NAME 'mako-worker') has this single tool, which puts
// a worker's question to Blue over Mako's local pipe (worker-wiring.js) and returns his answer; it
// fetches nothing. Every other MCP tool, that server's included, still counts as web-reading. It is
// not in any fenced role's allowlist, so a fenced role still can't declare it.
const MAKO_LOCAL_TOOLS = Object.freeze(['mcp__mako-worker__ask']);

function isWebReadingTool(t) {
  return typeof t !== 'string' || (NON_WEB_TOOLS.indexOf(t) === -1 && MAKO_LOCAL_TOOLS.indexOf(t) === -1);
}

const WEB_FENCE_PROBLEM = Object.freeze({
  UNPARSEABLE: 'web-fence-definition-unparseable',
  TOOLS_NOT_DECLARED: 'web-fence-tools-not-declared',
  NOT_FENCED: 'web-fence-web-reader-not-fenced',
  FENCE_REFUSED: 'web-fence-fenced-role-refused',
  DUPLICATE_NAME: 'web-fence-duplicate-name',
});

/**
 * webReadingFenceProblems({ definitions, fencedRoles, checkFenced }) -> [{ file, problem, detail }]
 *
 * The S58 drift check, pure. `definitions` is every agent definition of one kind ([{ file, text }]),
 * for example every tracked agent-roles/*.md, or every .claude/agents/*.md. `fencedRoles` is the set
 * the launcher fences (main.js FENCED_ROLES; empty for definitions Mako never fences).
 * `checkFenced(name, text)` runs assertFencedRoleDefinition for a fenced role. An empty result means:
 *   - every definition parses and declares its tools (an omitted `tools:` inherits every tool,
 *     WebFetch and WebSearch included, so it counts as web-reading and must be fenced or refused);
 *   - every definition that declares a tool outside NON_WEB_TOOLS and MAKO_LOCAL_TOOLS (isWebReadingTool) is fenced;
 *   - every fenced definition passes the fence policy (allowlist, hook entry, matcher coverage).
 * Problems are bounded constants plus the definition's file name and, for FENCE_REFUSED, the
 * policy's own reason constant.
 */
function webReadingFenceProblems(input) {
  const inp = input || {};
  const fenced = inp.fencedRoles instanceof Set ? inp.fencedRoles : new Set(inp.fencedRoles || []);
  const defs = Array.isArray(inp.definitions) ? inp.definitions : [];
  const problems = [];
  const seen = new Set();
  for (const d of defs) {
    const file = d && d.file;
    const parsed = parseRoleFrontmatter(d && d.text);
    if (!parsed.ok) { problems.push({ file, problem: WEB_FENCE_PROBLEM.UNPARSEABLE, detail: parsed.reason }); continue; }
    if (seen.has(parsed.name)) problems.push({ file, problem: WEB_FENCE_PROBLEM.DUPLICATE_NAME, detail: null });
    seen.add(parsed.name);
    const isFenced = fenced.has(parsed.name);
    if (!parsed.toolsDeclared || parsed.tools.length === 0) {
      problems.push({ file, problem: WEB_FENCE_PROBLEM.TOOLS_NOT_DECLARED, detail: null });
      continue;
    }
    if (!isFenced && parsed.tools.some(isWebReadingTool)) {
      problems.push({ file, problem: WEB_FENCE_PROBLEM.NOT_FENCED, detail: null });
    }
    if (isFenced) {
      let r;
      try { r = inp.checkFenced(parsed.name, d.text); } catch (e) { r = { ok: false, reason: 'check-threw:' + String((e && (e.code || e.name)) || 'error') }; }
      if (!r || r.ok !== true) problems.push({ file, problem: WEB_FENCE_PROBLEM.FENCE_REFUSED, detail: r ? r.reason : null });
    }
  }
  return problems;
}

const REASON = Object.freeze({
  PLACEHOLDER: 'fence-policy-unsubstituted-hook-placeholder',
  NODE_NOT_ABSOLUTE: 'fence-policy-hook-interpreter-not-absolute-node',
  NODE_FILE_MISSING: 'fence-policy-hook-interpreter-file-missing',
  NODE_NOT_CANONICAL: 'fence-policy-hook-interpreter-not-canonical',
  PARSE: 'fence-policy-declaration-unparseable',
  IDENTITY_MISMATCH: 'fence-policy-identity-mismatch',
  TOOLS_ABSENT: 'fence-policy-tools-not-declared',
  TOOLS_EMPTY: 'fence-policy-tools-declared-empty',
  FORBIDDEN_TOOL: 'fence-policy-forbidden-tool-declared',
  TOOL_NOT_ALLOWED: 'fence-policy-tool-not-allowed',
  PRETOOLUSE_MISSING: 'fence-policy-pretooluse-absent-or-empty',
  HOOK_NOT_IN_PRETOOLUSE: 'fence-policy-fence-hook-not-in-pretooluse-entry',
  HOOK_COMMAND_FORM: 'fence-policy-hook-command-form-unsupported',
  HOOK_PATH_NOT_CANONICAL: 'fence-policy-hook-path-not-canonical',
  HOOK_FILE_MISSING: 'fence-policy-hook-file-missing',
  HOOK_CONTENT_MISMATCH: 'fence-policy-hook-content-not-tracked-identity',
  MATCHER_UNSUPPORTED: 'fence-policy-matcher-form-unsupported',
  MATCHER_COVERAGE: 'fence-policy-matcher-does-not-cover-declared-tools',
});

// `"<absolute node path>" "<absolute hook path>"` and nothing else (#587). A bare `node "path"`, which
// the shell would look up through PATH, or an extra argument refuses. The interpreter is the one
// sync-roles.ps1 found in a fixed install folder and wrote into the deployed file.
const COMMAND_FORM = /^"([^"]+)"\s+"(.+)"$/;
// The retired form: a bare program name first. Recognised only to say why it refuses.
const BARE_NODE_FORM = /^node\s+"(.+)"$/;
// An absolute local path to node.exe (Windows) or node (elsewhere): a drive letter or a leading slash,
// forward or back slashes, no dot segment, no character a path can't hold.
const NODE_PATH_WIN = /^[A-Za-z]:[\\/](?:[^"\\/:*?<>|]+[\\/])*node\.exe$/i;
const NODE_PATH_POSIX = /^\/(?:[^"\\:*?<>|/]+\/)*node$/;   // a segment never holds a slash: no ambiguity to backtrack on
function isAbsoluteNodePath(p, platform) {
  const form = platform === 'win32' ? NODE_PATH_WIN : NODE_PATH_POSIX;
  return form.test(p) && !p.split(/[\\/]/).some((seg) => seg === '.' || seg === '..');
}
// Plain alternation only. Any other regex metacharacter refuses rather than being interpreted.
// Underscores and digits are literal in a regex; they allow the page-reader's `mcp__...` tool names.
const MATCHER_FORM = /^[A-Za-z0-9_]+(\|[A-Za-z0-9_]+)*$/;

function refuse(reason) { return { ok: false, reason: reason }; }

/**
 * assertFencedRoleDefinition({ role, text, canonicalHookPath, canonicalNodePath, trackedHookSha256, fsx, hashFile, platform })
 *   -> { ok:true, hookPath, tools, matcher } | { ok:false, reason }
 *
 * `canonicalHookPath`, `canonicalNodePath` and `trackedHookSha256` are MAIN-ISSUED. The renderer supplies none of them.
 * `canonicalNodePath` is the node.exe main finds in helper-programs' fixed install folders (#587), or
 * null when it finds none; the deployed role file must name exactly that file.
 */
function assertFencedRoleDefinition(input) {
  const inp = input || {};
  const role = inp.role;
  const text = inp.text;
  const fsx = inp.fsx || {};
  const platform = inp.platform || process.platform;
  const fold = (p) => (platform === 'win32' ? String(p).toLowerCase() : String(p));

  // A deployed file still carrying the placeholder was never processed by sync-roles.ps1.
  if (typeof text === 'string' && (text.indexOf('__CC_HOOK__') !== -1 || text.indexOf('__CC_NODE__') !== -1)) return refuse(REASON.PLACEHOLDER);

  const parsed = parseRoleFrontmatter(text);
  if (!parsed.ok) return refuse(REASON.PARSE);

  // Identity comes from frontmatter `name`, never the filename (documented resolution rule).
  if (parsed.name !== role) return refuse(REASON.IDENTITY_MISMATCH);

  // An OMITTED `tools:` key inherits ALL tools, which includes Bash. Fail closed — this is
  // documented loader behaviour, not a defensive guess.
  if (!parsed.toolsDeclared) return refuse(REASON.TOOLS_ABSENT);
  // A DECLARED-BUT-EMPTY `tools:` (`tools:`, `tools: ""`, `tools: ,` and their whitespace/quoted
  // equivalents) also refuses. Without this, the allowlist loops below have nothing to check and
  // no matcher coverage is required, so the policy would accept it. Whether the CLI treats an empty
  // value as omitted (inherit ALL tools) is NOT established here, and this refusal does not depend on
  // it: an empty declaration is never a tool set this fence was reviewed against.
  if (parsed.tools.length === 0) return refuse(REASON.TOOLS_EMPTY);

  // `disallowedTools` is deliberately NOT consulted here: a denylist must never be able to rescue a
  // forbidden entry that the allowlist granted. Policy is evaluated on `tools:` alone.
  for (const t of parsed.tools) {
    if (FORBIDDEN_TOOLS.indexOf(t) !== -1) return refuse(REASON.FORBIDDEN_TOOL);
  }
  // Allowlist: exact, case-sensitive names only. Unknown names, lower-case variants, specifiers such
  // as `Read(./x)` and MCP tool names all refuse — none is a tool this fence was reviewed against.
  const mcpGrant = roleMcpTools(role);
  for (const t of parsed.tools) {
    if (ALLOWED_TOOLS.indexOf(t) === -1 && mcpGrant.indexOf(t) === -1) return refuse(REASON.TOOL_NOT_ALLOWED);
  }

  const pre = parsed.events && parsed.events.PreToolUse;
  if (!Array.isArray(pre) || pre.length === 0) return refuse(REASON.PRETOOLUSE_MISSING);

  const canonicalReal = (() => {
    try { return fsx.realpathSync(inp.canonicalHookPath); } catch (e) { return inp.canonicalHookPath; }
  })();

  // Find the PreToolUse entry that ACTUALLY carries the approved fence command. Presence of the
  // command anywhere else in the file (PostToolUse, a comment, another event) counts for nothing.
  let owning = null;
  let owningHookPath = null;
  let owningNodePath = null;
  let sawCommandShaped = false;
  let sawBareNode = false;
  for (const entry of pre) {
    for (const h of entry.hooks) {
      if (h.type !== 'command') continue;
      const command = String(h.command).trim();
      const cm = COMMAND_FORM.exec(command);
      if (!cm) {
        if (BARE_NODE_FORM.test(command)) sawBareNode = true;
        continue;
      }
      sawCommandShaped = true;
      let real = cm[2];
      try { real = fsx.realpathSync(cm[2]); } catch (e) { /* not resolvable: compare literally */ }
      // The EXACT canonical deployed path. A different file that merely happens to be named
      // fence-write.js is NOT accepted — basename proves nothing about content or provenance.
      if (fold(real) === fold(canonicalReal)) { owning = entry; owningHookPath = real; owningNodePath = cm[1]; break; }
    }
    if (owning) break;
  }
  if (!owning) {
    if (sawCommandShaped) return refuse(REASON.HOOK_PATH_NOT_CANONICAL);
    return refuse(sawBareNode ? REASON.NODE_NOT_ABSOLUTE : REASON.HOOK_NOT_IN_PRETOOLUSE);
  }

  // #587: the program that runs the hook must be named by an absolute path, so nothing placed earlier
  // on PATH (or in a working folder) can stand in for it; and it must be the very file main itself
  // found in the fixed install folders, not any node.exe a role file happens to point at.
  if (!isAbsoluteNodePath(owningNodePath, platform)) return refuse(REASON.NODE_NOT_ABSOLUTE);

  if (!fsx.existsSync(owningHookPath)) return refuse(REASON.HOOK_FILE_MISSING);
  if (!fsx.existsSync(owningNodePath)) return refuse(REASON.NODE_FILE_MISSING);
  if (typeof inp.canonicalNodePath !== 'string' || inp.canonicalNodePath === '') return refuse(REASON.NODE_NOT_CANONICAL);
  const realOf = (p) => { try { return fsx.realpathSync(p); } catch (e) { return p; } };
  if (fold(realOf(owningNodePath)) !== fold(realOf(inp.canonicalNodePath))) return refuse(REASON.NODE_NOT_CANONICAL);

  // CONTENT identity, not basename identity: the deployed hook must be byte-identical to the tracked
  // scripts/hooks/fence-write.js this build ships.
  let actualSha = null;
  try { actualSha = inp.hashFile(owningHookPath); } catch (e) { actualSha = null; }
  if (!actualSha || actualSha !== inp.trackedHookSha256) return refuse(REASON.HOOK_CONTENT_MISMATCH);

  // The matcher on THAT SAME entry must cover every path-capable tool the role declares.
  const matcher = String(owning.matcher).trim();
  if (!MATCHER_FORM.test(matcher)) return refuse(REASON.MATCHER_UNSUPPORTED);
  const covered = new Set(matcher.split('|'));
  const required = parsed.tools.filter((t) => PATH_CAPABLE_TOOLS.indexOf(t) !== -1);
  for (const t of required) {
    if (!covered.has(t)) return refuse(REASON.MATCHER_COVERAGE);
  }
  // CONTROLLED WEBFETCH. Main issues the WebFetch CLI grant on role IDENTITY (the controlled fenced
  // web-scout pane), not on the declared tool list, and that grant is only as narrow as the hook's origin
  // gate. So the role main grants to must route WebFetch through this same canonical hook entry, whether
  // or not its `tools:` line declares WebFetch. Without this, a drifted deployed role (for example an
  // interrupted sync-roles.ps1 that installed the new hook but not the new matcher) would be accepted,
  // receive the grant, and fetch past the gate. Other roles receive no grant and are unaffected.
  if (role === CONTROLLED_WEBFETCH.role && !covered.has('WebFetch')) return refuse(REASON.MATCHER_COVERAGE);
  // S15: the page-reader's two MCP tools always go through the same canonical hook entry, whether or
  // not its `tools:` line declares them, since main passes them to --allowedTools on role identity.
  for (const t of mcpGrant) {
    if (!covered.has(t)) return refuse(REASON.MATCHER_COVERAGE);
  }

  return { ok: true, hookPath: owningHookPath, tools: parsed.tools, matcher: matcher };
}

module.exports = {
  ALLOWED_TOOLS: ALLOWED_TOOLS,
  CLI_DENIED_TOOLS: CLI_DENIED_TOOLS,
  CONTROLLED_WEBFETCH: CONTROLLED_WEBFETCH,
  controlledWebFetchProblems: controlledWebFetchProblems,
  controlledWebFetchLaunch: controlledWebFetchLaunch,
  fencedAllowedTools: fencedAllowedTools,
  FENCED_ALLOWED_TOOLS_UNEXPECTED_RULE: FENCED_ALLOWED_TOOLS_UNEXPECTED_RULE,
  WEB_SCOUT_SEARCH_GRANT: WEB_SCOUT_SEARCH_GRANT,
  FORBIDDEN_TOOLS: FORBIDDEN_TOOLS,
  PATH_CAPABLE_TOOLS: PATH_CAPABLE_TOOLS,
  ROLE_MCP_TOOLS: ROLE_MCP_TOOLS,
  WEB_READING_TOOLS: WEB_READING_TOOLS,
  NON_WEB_TOOLS: NON_WEB_TOOLS,
  MAKO_LOCAL_TOOLS: MAKO_LOCAL_TOOLS,
  WEB_FENCE_PROBLEM: WEB_FENCE_PROBLEM,
  isWebReadingTool: isWebReadingTool,
  webReadingFenceProblems: webReadingFenceProblems,
  roleMcpTools: roleMcpTools,
  REASON: REASON,
  assertFencedRoleDefinition: assertFencedRoleDefinition,
};
