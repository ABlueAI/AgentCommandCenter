#!/usr/bin/env node
'use strict';
// Rule gate (R6): a Claude Code PreToolUse and PostToolUse hook (.claude/settings.json).
//
// Blue, 2026-12-11: "yes like this but targeted. not optional. direct acknowledgement, keeping usage
// low to keep the agent receptive to rules and reacting properly." and "A guard for every hard rule
// - yes". docs/RULE-REGISTER.md is the register; AGENTS.md "Hard rules" and "Guards" are the rules.
//
// Two layers:
//  1. The acknowledgement gate. When an agent is about to push, open a PR, mark a PR ready, post a
//     comment (or edit a PR's text), or edit a rule, plan, decision or checklist file, the first
//     try is refused and shows only that action's rules (docs/RULE-REGISTER.md "Gate cards", at most
//     6 rules and 150 words). The agent writes one line per rule ID to the ack file the refusal
//     names ("<ID>: what I did; evidence: ..."), then retries. It passes once every ID is answered
//     and every fact a program can check is true; then that action passes for the rest of the run
//     (once per action, per PR or file group, per session). Each refusal and pass is logged to
//     .mako-rule-gate/log.jsonl.
//  2. Standing guards, checked on every try, whatever was acknowledged:
//     - HR-1: GitHub MCP merge, auto-merge and review-write tools are refused (the Bash forms are
//       already refused by .claude/settings.json and account-guard.js).
//     - HR-3: a GitHub write (push, PR, ready, comment, PR text, labels and other writes through
//       `gh`, `gh api` or a GitHub MCP tool) under the ABlueAI login is refused.
//     - HR-4: before a push, the account's pushes in the last hour are counted (refused at 24);
//       before every GitHub write, pushes included, its events in the last hour are counted (refused
//       at 100, the rule's stop point); a refused call reserves no write. This session's own writes in the last hour (kept in writes.json in its
//       state folder) are added to both counts, since the lists lag and never show labels or
//       reactions; a write the lists already show is then counted twice, which only stops earlier.
//       If the count can't be made, or the login can't be named (an App
//       installation token), the write is refused. After a tool reply that reports a 403 or 429
//       rate limit or abuse detection, every later GitHub write in the session is refused.
//     - HR-5 and HR-7: GitHub text going out is refused if it holds a token pattern or Codex's
//       handle: comment and PR bodies and titles (a body from stdin is read from the whole command,
//       heredoc included), commit messages and the branch name being pushed. Lines added to files
//       are checked for token patterns only (AGENTS.md lets repo files keep the handle); a match in
//       a test file is a notice, since tests hold token-shaped fixtures. A comment body carrying the
//       Codex-lane sentence "Act only on this comment." passes the handle check with a notice.
//     - HR-8: starting Firefox with a profile named Mako is refused.
//     - HR-9 and AB-3: GitHub text with a line that starts "READY TO MERGE" about a PR is refused
//       unless that PR's latest head has every check run finished and passing, an "Independent
//       review (Opus)" comment by an agent login since the head commit, Codex's pass (a 👍 by
//       chatgpt-codex-connector[bot] since the head commit) or the TLDR's D-091 line ("Claude's
//       review alone (D-091"), and an author other than ABlueAI.
//
// Fail closed: input it can't read, a missing session id, a register it can't parse, a body it
// can't read, a push whose directory it can't place, or an error while deciding on a guarded
// action exits 2 with the reason (Claude Code blocks the call and shows stderr). Exit 0 allows.
// settings.json sets onFailure: "block", so a hook that can't start also blocks.
//
// Which calls it matches (checked 2026-12-11, not assumed): cloud sessions can't use `gh pr` (the
// proxy refuses GraphQL), so they push with `git push` and write through `gh api` REST: POST
// repos/O/R/pulls, POST .../pulls/N/ccr/ready_for_review, POST .../issues/N/comments, PATCH
// .../pulls/N; this session had no GitHub MCP tools. Mako panes, the runner docs and Codex use
// `gh pr create`, `gh pr ready`, `gh pr comment`, `gh issue comment` and `gh pr edit`. GitHub MCP
// tools (mcp__*github*__create_pull_request, add_issue_comment, update_pull_request, push_files,
// create_or_update_file and so on) are matched by name for sessions that have them. Edits to the
// guarded files are matched on Edit, Write, MultiEdit and NotebookEdit, and on `git commit` (every
// changed file in the worktree), which every shell-made edit has to pass before it can be pushed.
// Wrappers `bash -c`, `sh -c`, `pwsh -Command`, `powershell -Command` and `cmd /c` are unwrapped.
//
// Known gaps (it guards honest sessions, like account-guard.js; not a security boundary): the gate's
// own state in .mako-rule-gate/ can be written by a shell command; a command built from variables
// or files; `pwsh -EncodedCommand` and a body piped into stdin (both refused, since they can't be read); `curl` to api.github.com; a
// GitHub write from a script or an npm script; `gh` aliases; PowerShell array splats (`gh @a`). The
// MCP login is checked through gh's login, which may differ from the MCP server's token.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const register = require('./rule-register.js');

const BLOCKED_LOGIN = 'ablueai';
const AGENT_LOGINS = new Set(['ablueagent', 'mako-agents[bot]']);
const APP_TOKEN = Symbol('app-installation-token');
const PUSH_CAP = 24;
const WRITE_STOP = 100;
const HOUR_MS = 3600 * 1000;
const STATE_DIR = '.mako-rule-gate';
const CALL_TIMEOUT_MS = 15000;
const CODEX_BOT = 'chatgpt-codex-connector[bot]';
const LANE_SENTENCE = 'Act only on this comment.';
const D091_LINE = /Claude's review alone \(D-091/;
const PREFIX = "Refused by Mako's rule gate (.claude/hooks/rule-gate.js):";

// The handle is built so this file never contains it whole.
const HANDLE = new RegExp('(^|[^A-Za-z0-9_.@-])@' + 'codex(?![A-Za-z0-9_-])', 'i');
const SECRET_PATTERNS = [
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/],
  ['an Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}/],
  ['an AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
];
const TEST_FILE = /(\.test\.[cm]?js|\.Tests\.ps1|(^|\/)(fixtures|__fixtures__|test|tests)\/)/i;
const READY_CLAIM = /^[\s>*_`#\-:|🟢🔴🟡]*READY TO MERGE\b/m;

// Rule, plan, decision and checklist files (paths relative to the project, forward slashes).
// Compared in lower case: Windows paths are not case-sensitive.
function fileGroup(relPath) {
  const rel = relPath.toLowerCase();
  if (rel.startsWith(STATE_DIR + '/')) return null;
  if (/^(agents\.md|claude\.md)$/.test(rel) || /^(\.claude|\.github|agent-roles)\//.test(rel)
    || /^docs\/(runner|sweeper|codex-builder-lane|worker|rule-register)\.md$/.test(rel)
    || /^(scripts\/brain\.js|app\/brain\.test\.js)$/.test(rel)) return 'edit-rules';
  if (/^(status\.md|docs\/plan-1\.1\.md)$/.test(rel)) return 'edit-plan';
  if (rel === 'docs/decisions.md') return 'edit-decisions';
  if (rel === 'blue-checklist.md') return 'edit-checklist';
  if (/^docs\/master\//.test(rel)) return 'edit-rules';
  return null;
}

class Refusal extends Error {}
const refuse = (msg) => { throw new Refusal(msg); };

// ---------------------------------------------------------------------------------------------
// Reading a body: a file, stdin or inline text

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A body named as a file is read before the command runs. A file the same command writes would be
// read in its old state (or not at all), so that is refused with a reason.
function readBodyFile(file, ctx) {
  if (file === '-') { ctx.stdinBody = true; return ''; }
  const base = path.basename(file);
  if (new RegExp(`(>>?|\\btee\\b(\\s+-a)?|Out-File|Set-Content|Add-Content)\\s*['"]?[^\\s'"]*${escapeRe(base)}`, 'i').test(ctx.command)) {
    refuse(`this command writes ${file} and posts it in the same call, so the gate would read the old text. Write the body file in an earlier call, then post it.`);
  }
  const full = path.resolve(ctx.dir, file);
  try { return fs.readFileSync(full, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') refuse(`the body file ${file} doesn't exist yet. Write it in an earlier call, then post it.`);
    throw err;
  }
}

const fieldValue = (v, ctx, isTyped) => (isTyped && typeof v === 'string' && v.startsWith('@') ? readBodyFile(v.slice(1), ctx) : v);

// ---------------------------------------------------------------------------------------------
// Classifying a tool call into hits: { action, target, text[], pr, repo, dir, ... }

const GH_GLOBAL_VALUE = new Set(['-R', '--repo', '--hostname']);
const API_VALUE = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input',
  '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview', '--hostname']);
const TEXT_FIELDS = new Set(['body', 'title', 'message', 'content', 'head', 'branch', 'commit_title', 'commit_message']);

function classifyGhApi(args, ctx) {
  let method = null; let body = false; let endpoint = null; const fields = {}; let input = null; let query;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let name = a; let value; const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) { name = a.slice(0, eq); value = a.slice(eq + 1); }
    else if (/^-[A-Za-z]$/.test(a) || a.startsWith('--')) { if (API_VALUE.has(a)) value = args[++i]; }
    else if (/^-[XfFHqtp]./.test(a)) { name = a.slice(0, 2); value = a.slice(2); }
    else if (endpoint === null && !a.startsWith('-')) { endpoint = a; continue; }
    if (name === '-X' || name === '--method') method = String(value || '').toUpperCase();
    if (['-f', '--raw-field', '-F', '--field'].includes(name)) {
      body = true;
      const k = String(value || '').split('=')[0];
      const v = String(value || '').slice(k.length + 1);
      if (k === 'query') query = (name === '-F' || name === '--field') && v.startsWith('@') ? null : v;
      else if (TEXT_FIELDS.has(k) || k === 'draft') fields[k] = fieldValue(v, ctx, name === '-F' || name === '--field');
    }
    if (name === '--input') { body = true; input = value; }
  }
  if (!endpoint) return null;
  const verb = method || (body ? 'POST' : 'GET');
  if (verb === 'GET' || verb === 'HEAD') return null;
  const route = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  const text = Object.entries(fields).filter(([k]) => TEXT_FIELDS.has(k)).map(([, v]) => v);
  if (input) {
    const raw = readBodyFile(input, ctx);
    if (raw) {
      try {
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj)) if (TEXT_FIELDS.has(k) && typeof v === 'string') text.push(v);
        if (obj.draft === false) fields.draft = 'false';
      } catch { text.push(raw); }
    }
  }
  const m = /^repos\/([^/]+)\/([^/]+)\/(.*)$/.exec(route);
  const repo = m ? `${m[1]}/${m[2]}` : null;
  const rest = m ? m[3] : route;
  let r;
  // GraphQL is a write unless its query is inline text with no mutation (a query from a file, stdin
  // or --input can't be read here).
  if (route === 'graphql') {
    const readOnly = typeof query === 'string' && !input && !/\bmutation\b/i.test(query);
    return readOnly ? null : { action: 'write', text: [], repo: null };
  }
  if (rest === 'pulls' && verb === 'POST') return { action: 'pr-create', target: fields.head || null, text, repo };
  if ((r = /^pulls\/(\d+)\/ccr\/ready_for_review$/.exec(rest))) return { action: 'pr-ready', target: r[1], pr: r[1], text, repo };
  if ((r = /^(?:issues|pulls)\/(\d+)\/comments$/.exec(rest)) && verb === 'POST') return { action: 'comment', target: r[1], pr: r[1], text, repo };
  if (/^(?:issues|pulls)\/comments\/\d+$/.test(rest)) return { action: 'comment', target: 'edit', text, repo };
  if ((r = /^(?:pulls|issues)\/(\d+)$/.exec(rest)) && verb === 'PATCH') {
    if (fields.draft === 'false') return { action: 'pr-ready', target: r[1], pr: r[1], text, repo };
    return { action: text.length || ctx.stdinBody ? 'comment' : 'write', target: r[1], pr: r[1], text, repo };
  }
  if (rest === 'issues' && verb === 'POST') return { action: 'comment', target: 'new-issue', text, repo };
  return { action: 'write', text, repo };
}

function optionValues(args, names) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const n of names) {
      if (a === n) out.push(args[i + 1]);
      else if (n.startsWith('--') && a.startsWith(n + '=')) out.push(a.slice(n.length + 1));
    }
  }
  return out.filter((v) => typeof v === 'string');
}

// gh pr/issue options that take a value, so a value is never read as the PR number.
const GH_SUB_VALUE = new Set(['-b', '--body', '-t', '--title', '-F', '--body-file', '-R', '--repo', '-H', '--head',
  '-B', '--base', '-a', '--assignee', '-l', '--label', '-m', '--milestone', '-p', '--project', '-r', '--reviewer',
  '-T', '--template', '--add-label', '--remove-label', '--add-assignee', '--remove-assignee', '--add-reviewer',
  '--remove-reviewer', '--add-project', '--remove-project', '-q', '--jq', '--json', '--recover', '-s', '--state']);
function firstPositional(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (GH_SUB_VALUE.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    return a;
  }
  return null;
}

const GH_READ_VERBS = new Set(['list', 'view', 'status', 'diff', 'checks', 'checkout', 'clone', 'download', 'set-default', 'watch', 'browse']);
const GH_WRITE_GROUPS = new Set(['pr', 'issue', 'label', 'release', 'repo', 'workflow', 'run', 'secret', 'variable', 'gist', 'ruleset', 'cache']);

function classifyGh(words, ctx) {
  let i = 1; let repo = null;
  while (i < words.length && words[i].startsWith('-')) {
    if (GH_GLOBAL_VALUE.has(words[i])) { if (words[i] !== '--hostname') repo = words[i + 1]; i += 2; } else i++;
  }
  const [group, verb] = [words[i], words[i + 1]];
  const args = words.slice(i + 2);
  const pos = firstPositional(args);
  const repoOpt = optionValues(args, ['-R', '--repo'])[0] || repo;
  const textOf = () => [...optionValues(args, ['-b', '--body', '-t', '--title']),
    ...optionValues(args, ['-F', '--body-file']).map((f) => readBodyFile(f, ctx))];
  if (group === 'api') return classifyGhApi(words.slice(i + 1), ctx);
  if (group === 'pr' && (verb === 'create' || verb === 'new')) return { action: 'pr-create', target: optionValues(args, ['-H', '--head'])[0] || null, text: textOf(), repo: repoOpt };
  if (group === 'pr' && verb === 'ready') {
    if (args.includes('--undo')) return { action: 'write', text: [], repo: repoOpt };
    return { action: 'pr-ready', target: pos, pr: pos, text: [], repo: repoOpt };
  }
  if ((group === 'pr' || group === 'issue') && verb === 'comment') return { action: 'comment', target: pos, pr: pos, text: textOf(), repo: repoOpt };
  if ((group === 'pr' || group === 'issue') && (verb === 'edit' || verb === 'create')) return { action: 'comment', target: pos || verb, pr: pos, text: textOf(), repo: repoOpt };
  if (GH_WRITE_GROUPS.has(group) && verb && !GH_READ_VERBS.has(verb)) return { action: 'write', text: textOf(), repo: repoOpt };
  return null;
}

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);
const PUSH_VALUE = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec']);
function classifyGit(words, ctx) {
  let i = 1; let dir = ctx.dir;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') dir = path.resolve(dir, words[i + 1] || '.');
    if (words[i] === '--git-dir' || words[i] === '--work-tree' || /^--(git-dir|work-tree)=/.test(words[i])) ctx.unplaced = true;
    i += GIT_VALUE.has(words[i]) ? 2 : 1;
  }
  const sub = words[i];
  const args = words.slice(i + 1);
  if (sub === 'push') {
    const pos = [];
    for (let j = 0; j < args.length; j++) {
      if (PUSH_VALUE.has(args[j])) { j++; continue; }
      if (!args[j].startsWith('-')) pos.push(args[j]);
    }
    // The commits being pushed: the refspec's source (before ':'), or HEAD.
    const spec = pos[1] || null;
    const src = spec ? spec.replace(/^\+/, '').split(':')[0] || null : 'HEAD';
    const dst = spec ? (spec.includes(':') ? spec.split(':')[1] : spec.replace(/^\+/, '')) : null;
    if (pos.length > 2) ctx.unplaced = true;
    return { action: 'push', dir, src, dst, unplaced: ctx.unplaced || ctx.dirChanges > 1 || src === null };
  }
  if (sub === 'commit') return { action: 'commit', dir, text: optionValues(args, ['-m', '--message']) };
  return null;
}

// A body read from stdin: only a heredoc in the same command can be read. Its text is checked as it
// is and, if it parses as JSON, field by field (as --input <file> is). Piped or redirected stdin
// can't be read before the command runs, so it is refused.
function stdinTexts(command) {
  const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?:\n|$)/.exec(command);
  if (!m) refuse('this GitHub write reads its body from stdin through a pipe or a redirect, which the gate can\'t read before it runs. Write the body to a file and pass the file (--input <file>, --body-file <file> or -F body=@<file>).');
  const body = m[3];
  const out = [command, body];
  try {
    const obj = JSON.parse(body);
    if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (TEXT_FIELDS.has(k) && typeof v === 'string') out.push(v);
  } catch { /* not JSON: the raw body above is checked */ }
  return out;
}

function programName(w) {
  return String(w).split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

// Words of every simple command in a shell call. Reuses account-guard.js's parsers.
function commandWords(command, mode) {
  const guard = require('./account-guard.js');
  return (mode === 'ps' ? guard.splitPowerShell : guard.splitCommands)(command);
}

const DIR_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const PWSH = new Set(['pwsh', 'powershell']);

function classifyShell(command, mode, cwd, depth = 0, ctx = null) {
  if (depth > 4) refuse('the command nests shells too deeply for the gate to read.');
  ctx = ctx || { command, dir: cwd, dirChanges: 0, unplaced: false };
  const hits = [];
  for (let words of commandWords(command, mode)) {
    words = words.filter((w) => typeof w === 'string');
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['sudo', 'env', 'command', 'exec', 'nohup', 'time', '&', '.'].includes(words[i]))) i++;
    const w = words.slice(i);
    if (!w.length) continue;
    const prog = programName(w[0]);
    if (DIR_COMMANDS.has(prog)) {
      ctx.dirChanges++;
      if (w[1] && !/[$%`]/.test(w[1]) && !/^(popd|pop-location)$/.test(prog)) ctx.dir = path.resolve(ctx.dir, w[1]);
      else ctx.unplaced = true;
      continue;
    }
    let hit = null;
    if (prog === 'gh') hit = classifyGh(w, ctx);
    else if (prog === 'git') hit = classifyGit(w, ctx);
    else if (prog === 'firefox' || prog === 'firefox-esr') {
      const prof = optionValues(w, ['-P', '-p', '--profile', '-profile', '--P']);
      if (prof.some((p) => /mako/i.test(p))) hit = { action: 'firefox' };
    } else if (SHELLS.has(prog)) {
      const c = w.indexOf('-c');
      if (c > 0 && typeof w[c + 1] === 'string') hits.push(...classifyShell(w[c + 1], 'bash', ctx.dir, depth + 1, ctx));
    } else if (PWSH.has(prog)) {
      const enc = w.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
      if (enc > 0) hit = { action: 'opaque' };
      const c = w.findIndex((a) => /^-(c|command)$/i.test(a));
      if (c > 0 && w.length > c + 1) hits.push(...classifyShell(w.slice(c + 1).join(' '), 'ps', ctx.dir, depth + 1, ctx));
    } else if (prog === 'cmd') {
      const c = w.findIndex((a) => /^\/[ck]$/i.test(a));
      if (c > 0 && w.length > c + 1) hits.push(...classifyShell(w.slice(c + 1).join(' '), 'bash', ctx.dir, depth + 1, ctx));
    }
    if (hit) {
      // gh reads the repository from the directory it runs in, like git push (Codex, PR #676).
      if (prog === 'gh' && !hit.dir) { hit.dir = ctx.dir; hit.dirUnknown = ctx.unplaced; }
      if (ctx.stdinBody && hit.text) { hit.text.push(...stdinTexts(command)); hit.stdinBody = true; ctx.stdinBody = false; }
      hits.push(hit);
    }
  }
  return hits;
}

function classifyMcp(tool, input) {
  if (!/^mcp__/.test(tool) || !/github/i.test(tool)) return null;
  const op = tool.split('__').pop().toLowerCase();
  const text = ['body', 'title', 'message', 'commit_message'].map((k) => input[k]).filter((v) => typeof v === 'string');
  const repo = input.owner && input.repo ? `${input.owner}/${input.repo}` : null;
  const pr = String(input.pullNumber || input.pull_number || input.issue_number || input.issueNumber || '') || null;
  if (/merge_pull_request|auto_merge|pull_request_review_write|create_pull_request_review|submit_pending_pull_request_review|create_pending_pull_request_review/.test(op)) return { action: 'never' };
  if (op === 'create_pull_request') return { action: 'pr-create', target: input.head || null, text, repo };
  if (/comment/.test(op) && /^(add|create|update|reply)/.test(op)) return { action: 'comment', target: pr, pr, text, repo };
  if (op === 'update_pull_request') {
    if (input.draft === false) return { action: 'pr-ready', target: pr, pr, text, repo };
    return { action: 'comment', target: pr, pr, text, repo };
  }
  if (/^(push_files|create_or_update_file|delete_file)$/.test(op)) {
    const files = Array.isArray(input.files) ? input.files : [];
    const added = [...files.map((f) => f && ({ file: f.path || '', line: f.content || '' })), { file: input.path || '', line: input.content || '' }].filter(Boolean);
    return { action: 'push', target: input.branch || null, text, added, repo, mcpPush: true };
  }
  if (/^(create|update|add|delete|remove|fork|merge|request|assign|dismiss|close|reopen|lock|star|label|set)/.test(op)) return { action: 'write', text, repo };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Counting and PR facts from API JSON (pure, tested with fixtures)

const sameLogin = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// activity: one page (up to 100) of the repository's activity, newest first. A full page whose
// oldest entry is still inside the hour may leave pushes out, so the count is unknown and the push
// is refused (AGENTS.md "Count before writing": "If you can't count (a call fails, or the listing
// runs out before reaching an hour back), write nothing more"; Codex, PR #676).
function countPushes(activity, login, now) {
  if (!Array.isArray(activity)) throw new Error('the activity list is not a list, so the push count is unknown');
  if (activity.length >= 100 && activity.every((e) => now - Date.parse(e.timestamp) < HOUR_MS)) {
    throw new Error('the activity list holds 100 entries from the last hour, so the push count is unknown');
  }
  return activity.filter((e) => e.actor && sameLogin(e.actor.login, login) && now - Date.parse(e.timestamp) < HOUR_MS).length;
}

// One page of repository events: { count, done, short }. GitHub's list is in delivery order, not
// creation order (a push can show up hours after its created_at), so the page is read in full: every
// event of the login created in the last hour counts, and the count is only complete at a page with
// no such event from anyone, or at the list's last page once it holds an event an hour old (done).
// short: fewer than 100 events, so the list ends there.
function countEventsPage(events, login, now) {
  let count = 0; let recent = 0;
  for (const e of events) {
    if (now - Date.parse(e.created_at) >= HOUR_MS) continue;
    recent++;
    if (e.actor && sameLogin(e.actor.login, login)) count++;
  }
  const short = events.length < 100;
  const old = events.length - recent;
  return { count, done: (events.length > 0 && recent === 0) || (short && old > 0), short };
}

// Only a page with no event from the last hour proves the count complete. A list that runs out
// before that leaves the count unknown, so the write is refused (AGENTS.md "Count before writing":
// "If you can't count (a call fails, or the listing runs out before reaching an hour back), write
// nothing more"; Codex, PR #676).
function countWrites(fetchPage, login, now, maxPages = 3) {
  let count = 0;
  for (let page = 1; page <= maxPages; page++) {
    const r = countEventsPage(fetchPage(page), login, now);
    count += r.count;
    if (r.done) return count;
    if (r.short) throw new Error(`the events list ran out on page ${page} before reaching an hour back, so the write count is unknown`);
  }
  throw new Error(`the events list did not reach an hour back in ${maxPages} pages, so the write count is unknown`);
}

// The commit a pass must postdate: the PR's latest commit that isn't a merge of `main`. AGENTS.md
// lets a pass survive later commits that only merge `main` (step 3, Codex's pass; "Merging `main`"
// needs no new review). A merge commit counts as one here when it has two parents and git's own
// message names `main` as what was merged; whether it changed anything beyond a conflict is the
// reviewer's to check (docs/RULE-REGISTER.md, HR-9). commits: the PR's commits, oldest first.
// The merged ref itself must be `main` or `origin/main`, followed by " into " or the end of the line,
// so a merge of `maintenance`, `main-v2` or `origin/claude/x-main-y` is new work.
const MAIN_MERGE = /^Merge (?:(?:remote-tracking )?branch )?'?(?:origin\/)?main'?(?: into |\s*$)/i;
function reviewedHeadDate(commits) {
  for (let i = commits.length - 1; i >= 0; i--) {
    const c = commits[i];
    const merge = (c.parents || []).length === 2 && MAIN_MERGE.test((c.commit && c.commit.message) || '');
    if (!merge || i === 0) return c.commit.committer.date;
  }
  throw new Error('the PR has no commits');
}

function prFactsFrom({ pr, runs, comments, reactions, headDate }) {
  const since = Date.parse(headDate);
  if (!Number.isFinite(since)) throw new Error('could not read the head commit\'s date');
  return {
    author: pr.user.login, headSha: pr.head.sha,
    checks: runs.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion })),
    opusReview: comments.some((c) => /^#*\s*Independent review \(Opus\)/m.test(c.body || '')
      && c.user && AGENT_LOGINS.has(String(c.user.login).toLowerCase()) && Date.parse(c.created_at) >= since),
    // Codex's pass: its bot's 👍 since the head commit, or its bot's comment since then that names the
    // head and says it found no major issues (who else edited it is the reviewer's to check).
    codexThumb: reactions.some((r) => r.user && r.user.login === CODEX_BOT && r.content === '+1' && Date.parse(r.created_at) >= since)
      || comments.some((c) => c.user && c.user.login === CODEX_BOT && Date.parse(c.created_at) >= since
        && (c.body || '').includes(pr.head.sha.slice(0, 7)) && /\b(no|didn't find any|did not find any) major issues\b/i.test(c.body || '')),
  };
}

// ---------------------------------------------------------------------------------------------
// Facts a program can check (real implementations; tests pass their own)

function program(name) {
  const guard = require('./account-guard.js');
  const full = guard.resolveProgram(name, process.env);
  if (!full) throw new Error(`${name} was not found on PATH (only absolute PATH entries are searched)`);
  return full;
}

function run(name, args, cwd) {
  return execFileSync(program(name), args, {
    cwd, encoding: 'utf8', timeout: CALL_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
}

function pages(fetch, max) {
  const out = [];
  for (let page = 1; page <= max; page++) {
    const list = fetch(page);
    out.push(...list);
    if (list.length < 100) return out;
  }
  throw new Error(`more than ${max * 100} items; the gate can't read them all`);
}

function realFacts(cwd) {
  const api = (p) => JSON.parse(run('gh', ['api', p], cwd));
  return {
    login() {
      try { return run('gh', ['api', 'user', '--jq', '.login'], cwd).trim(); } catch (err) {
        const msg = String(err.stderr || err.message);
        if (/Resource not accessible by integration/i.test(msg)) return APP_TOKEN;
        throw new Error(`could not read the GitHub login (${msg.split('\n')[0].slice(0, 160)})`);
      }
    },
    branch(dir = cwd) { return run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim(); },
    head(dir = cwd, ref = 'HEAD') { return run('git', ['rev-parse', '--verify', `${ref}^{commit}`], dir).trim(); },
    // The repository whose `origin` is in `dir`: a call that changes into another repository
    // before pushing or writing is counted against that one (Codex, PR #676).
    repo(dir = cwd) {
      const url = run('git', ['remote', 'get-url', 'origin'], dir).trim().replace(/\.git$/, '');
      const m = /[/:]([^/:]+)\/([^/]+)$/.exec(url);
      if (!m) throw new Error(`could not read the repository from origin (${url})`);
      return `${m[1]}/${m[2]}`;
    },
    // Every changed file in the worktree, not only the staged ones: the hook runs before the whole
    // command, so in `git add -A && git commit` nothing is staged yet when it looks.
    stagedFiles(dir = cwd) {
      return run('git', ['status', '--porcelain', '--untracked-files=all'], dir).split('\n')
        .filter(Boolean).flatMap((l) => l.slice(3).split(' -> ')).map((f) => f.replace(/^"|"$/g, ''));
    },
    // The commits a push would send: messages, and each added line with its file.
    pushedText(dir = cwd, ref = 'HEAD') {
      const range = [ref, '--not', '--remotes'];
      const messages = run('git', ['log', '--format=%B', ...range], dir);
      const diff = run('git', ['log', '-p', '--format=', '--no-color', ...range], dir);
      const added = []; let file = '';
      for (const l of diff.split('\n')) {
        if (l.startsWith('+++ ')) file = l.replace(/^\+\+\+ (b\/)?/, '');
        else if (l.startsWith('+')) added.push({ file, line: l.slice(1) });
      }
      return { messages, added };
    },
    pushCount(login, repo, now) { return countPushes(api(`repos/${repo}/activity?time_period=day&direction=desc&per_page=100`), login, now); },
    writeCount(login, repo, now) { return countWrites((page) => api(`repos/${repo}/events?per_page=100&page=${page}`), login, now); },
    prFacts(repo, n) {
      const pr = api(`repos/${repo}/pulls/${n}`);
      const commits = pages((p) => api(`repos/${repo}/pulls/${n}/commits?per_page=100&page=${p}`), 3);
      // GitHub lists at most 250 of a PR's commits, oldest first, so a longer list is cut short; a
      // head that moved between the two calls looks the same. Either way, refuse rather than guess.
      if (!commits.length || commits[commits.length - 1].sha !== pr.head.sha) {
        throw new Error('the PR\'s commit list does not end at its head commit (over 250 commits, or the head moved)');
      }
      return prFactsFrom({
        pr,
        runs: pages((p) => api(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100&page=${p}`).check_runs, 5),
        comments: pages((p) => api(`repos/${repo}/issues/${n}/comments?per_page=100&page=${p}`), 10),
        reactions: pages((p) => api(`repos/${repo}/issues/${n}/reactions?per_page=100&page=${p}`), 5),
        headDate: reviewedHeadDate(commits),
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------
// State: .mako-rule-gate/<session>/ in the project (gitignored)

function sessionDir(env) {
  if (!env.sessionId) refuse('the hook input has no session_id, so the gate can\'t keep this run\'s acknowledgements apart.');
  const id = String(env.sessionId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return path.join(env.projectDir, STATE_DIR, id);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(`could not read ${file} (${err.message})`);
  }
}

function log(env, entry) {
  fs.mkdirSync(path.join(env.projectDir, STATE_DIR), { recursive: true });
  fs.appendFileSync(path.join(env.projectDir, STATE_DIR, 'log.jsonl'),
    JSON.stringify({ at: new Date(env.now).toISOString(), session: env.sessionId || null, ...entry }) + '\n');
}

function ackKey(action, target) {
  return `${action}-${String(target || 'any').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)}`;
}

// ---------------------------------------------------------------------------------------------
// Checks

function checkSecrets(text, where) {
  for (const [what, re] of SECRET_PATTERNS) if (re.test(text)) return `HR-5: ${where} holds what looks like ${what}`;
  return null;
}

// texts: GitHub text (bodies, titles, commit messages, branch names). laneOk: a comment body, where
// the Codex-lane sentence makes the handle a notice instead of a refusal.
function checkText(texts, notices, laneOk = false) {
  for (const t of texts) {
    if (typeof t !== 'string' || !t) continue;
    const s = checkSecrets(t, 'the text going to GitHub');
    if (s) refuse(`${s}. Remove it; if it was real, tell Blue (it may need rotating).`);
    if (HANDLE.test(t)) {
      if (laneOk && t.includes(LANE_SENTENCE)) notices.push('HR-7: Codex\'s handle allowed only because this is a Codex-lane comment ("Act only on this comment."); the reviewer checks the rest of that exception.');
      else refuse('HR-7: the text going to GitHub holds Codex\'s handle. Write "at-codex" instead (AGENTS.md "Security rules").');
    }
  }
}

// Lines added to files: token patterns only (repo files may keep the handle). In a test file a
// match is a notice, since tests hold token-shaped fixtures; anywhere else it is refused.
function checkAdded(added, notices) {
  for (const { file, line } of added) {
    const s = checkSecrets(line, `a line added to ${file || 'a file'}`);
    if (!s) continue;
    if (TEST_FILE.test(file)) notices.push(`${s} (a test file, so allowed; make sure it is a fixture).`);
    else refuse(`${s}. Remove it from the commits; if it was real, tell Blue (it may need rotating and the branch history cleaning).`);
  }
}

// The repository a hit writes to: its own -R or route, else the `origin` of the directory it
// runs in, never the hook's own folder (Codex, PR #676: pacing read repository A for a push to B).
// A `gh api repos/{owner}/{repo}/...` route names no repository: gh fills the placeholders from
// the directory it runs in, so it is read from there too.
function hitRepo(hit, env) {
  if (hit.repo && !/[{}]/.test(hit.repo)) return hit.repo;
  if (hit.dirUnknown) refuse('the gate can\'t tell which repository this GitHub write goes to (a directory change to a variable path). Run it from the repository\'s own directory, or name the repository with -R.');
  return env.facts.repo(hit.dir);
}

function checkReadyClaim(hit, texts, env) {
  if (!texts.some((t) => typeof t === 'string' && READY_CLAIM.test(t))) return;
  const n = hit.pr;
  if (!n || !/^\d+$/.test(String(n))) refuse('HR-9: this text says READY TO MERGE, but the gate cannot tell which PR it is about, so it cannot check the passes. Post it on the PR itself.');
  const repo = hitRepo(hit, env);
  const f = env.facts.prFacts(repo, n);
  const problems = [];
  if (sameLogin(f.author, BLOCKED_LOGIN)) problems.push('AB-3: its author is ABlueAI');
  if (!f.checks.length) problems.push('no check runs on its latest head');
  const bad = f.checks.filter((c) => c.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(c.conclusion));
  if (bad.length) problems.push(`checks not green on ${f.headSha.slice(0, 7)}: ${bad.map((c) => `${c.name} (${c.conclusion || c.status})`).join(', ')}`);
  if (!f.opusReview) problems.push('no "Independent review (Opus)" comment by an agent login since the head commit');
  if (!f.codexThumb && !texts.some((t) => D091_LINE.test(t))) problems.push('no Codex pass since the head commit (its bot\'s 👍, or its no-major-issues comment naming the head) and no "Claude\'s review alone (D-091" line');
  if (problems.length) refuse(`HR-9: this text says READY TO MERGE for #${n}, but ${problems.join('; ')}. Write NOT READY: <reason> instead.`);
}

// This session's GitHub writes in the last hour, as the gate let them through (Codex, PR #676:
// the events list lags and never shows labels or reactions, AGENTS.md "Count before writing").
function sessionWrites(env) {
  const list = readJson(path.join(sessionDir(env), 'writes.json'), []);
  if (!Array.isArray(list)) throw new Error('writes.json is not a list');
  return list.filter((w) => w && env.now - Date.parse(w.at) < 3600 * 1000);
}

// A write is only reserved while the call's checks run, and is saved once every hit of the call
// has passed, so a refused call leaves no write behind (Codex, PR #676).
function recordWrite(hit, env) {
  env.pending = env.pending || [];
  env.pending.push({ at: new Date(env.now).toISOString(), action: hit.action });
}

function savePending(env) {
  if (!env.pending || env.pending.length === 0) return;
  const dir = sessionDir(env);
  const list = [...sessionWrites(env), ...env.pending];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'writes.json'), JSON.stringify(list));
  env.pending = [];
}

function checkPacing(hit, env) {
  const repo = hitRepo(hit, env);
  const login = env.login;
  const own = [...sessionWrites(env), ...(env.pending || [])];
  if (hit.action === 'push') {
    const pushes = env.facts.pushCount(login, repo, env.now) + own.filter((w) => w.action === 'push').length;
    if (pushes >= PUSH_CAP) refuse(`HR-4: ${login} has ${pushes} pushes to ${repo} in the last hour (cap ${PUSH_CAP}). Wait for the hour to roll over or stop.`);
  }
  // A push is a GitHub write too, so it also counts against the total budget (Codex, PR #676).
  const writes = env.facts.writeCount(login, repo, env.now) + own.length;
  if (writes >= WRITE_STOP) refuse(`HR-4: ${login} has ${writes} counted GitHub events in ${repo} in the last hour (stop at ${WRITE_STOP} of 120). Wait or stop.`);
}

// The acknowledgement: every ID on its own line, "<ID>: <what you did>; evidence: <evidence>".
function checkAck(action, target, env, head = null) {
  const dir = sessionDir(env);
  const passedFile = path.join(dir, 'passed.json');
  const passed = readJson(passedFile, {});
  const key = ackKey(action, target);
  if (passed[key]) return null;
  let card;
  try { card = register.cardText(env.register(), action); } catch (err) {
    // A register that can't be parsed must still be fixable with the tools the gate allows.
    if (action === 'edit-rules') {
      log(env, { event: 'pass-broken-register', action, reason: err.message });
      return `Rule gate: docs/RULE-REGISTER.md can't be parsed (${err.message}); rule-file edits are let through so it can be fixed. Fix it first.`;
    }
    throw err;
  }
  const ackFile = path.join(dir, `ack-${key}.md`);
  let ack = '';
  try { ack = fs.readFileSync(ackFile, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const missing = [];
  for (const id of card.ids) {
    const line = ack.split('\n').find((l) => l.trim().startsWith(id + ':'));
    const answer = line ? line.trim().slice(id.length + 1) : '';
    if (!line || answer.trim().length < 12 || !/evidence\s*:/i.test(answer)) missing.push(id);
  }
  if (head && !missing.length && !ack.includes(head.slice(0, 7))) missing.push(`the head commit ${head.slice(0, 7)}`);
  if (!missing.length) {
    // Two hook calls at once could each write this file and lose one pass; that only costs a re-ack.
    passed[key] = { at: new Date(env.now).toISOString(), head };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(passedFile, JSON.stringify(passed, null, 2));
    log(env, { event: 'pass', action, target: target || null });
    return `Rule gate: ${action} acknowledged (${card.ids.join(', ')}).`;
  }
  log(env, { event: 'refuse-ack', action, target: target || null, missing });
  const rel = path.relative(env.cwd, ackFile).split(path.sep).join('/');
  refuse([
    `${action}${target ? ` (${target})` : ''} needs your acknowledgement first, once this run. These rules apply:`,
    ...card.lines.map((l) => `  ${l}`),
    `Write ${rel} with the Write tool, one line per ID: "<ID>: what you did; evidence: <command output, link or file:line>".`
      + (head ? ` Name the head commit (${head.slice(0, 7)}) in it.` : ''),
    `Then retry. Not yet answered: ${missing.join(', ')}.`,
  ].join('\n'));
  return null;
}

const GITHUB_WRITES = new Set(['push', 'pr-create', 'pr-ready', 'comment', 'write']);

function decideHit(hit, env, notices) {
  if (hit.action === 'never') refuse('HR-1: merging, auto-merge and PR reviews are Blue\'s alone (AGENTS.md "Never"). This tool is refused under every login.');
  if (hit.action === 'firefox') refuse('HR-8: agents never drive the Mako Firefox profile. Use your own browser (Playwright\'s Chromium in the cloud).');
  if (hit.action === 'opaque') refuse('pwsh -EncodedCommand can\'t be read, so the gate can\'t tell whether it pushes, posts or edits rule files. Run the command in plain text.');
  if (hit.action === 'commit') {
    const groups = new Set(env.facts.stagedFiles(hit.dir).map((f) => fileGroup(f.replace(/\\/g, '/'))).filter(Boolean));
    for (const g of groups) { const n = checkAck(g, g, env); if (n) notices.push(n); }
    checkText(hit.text || [], notices);
    return;
  }
  if (/^edit-/.test(hit.action)) { const n = checkAck(hit.action, hit.action, env); if (n) notices.push(n); return; }
  if (!GITHUB_WRITES.has(hit.action)) return;
  if (fs.existsSync(path.join(sessionDir(env), 'STOP-rate-limit'))) {
    refuse('HR-4: a GitHub reply in this session reported a rate limit or abuse detection. Stop every GitHub write and tell Blue ("NOT READY: GitHub rate limit"); never retry in a loop.');
  }
  if (env.login === undefined) env.login = env.facts.login();
  if (env.login === APP_TOKEN) refuse('HR-4: this session uses a GitHub App installation token, so the gate can\'t tell which account\'s pushes and writes to count. Use the agent account\'s own login for GitHub writes.');
  if (sameLogin(env.login, BLOCKED_LOGIN)) refuse('HR-3: this session\'s GitHub login is ABlueAI. No PR work under it; hand the work to an ABlueAgent session.');
  let texts = [...(hit.text || [])];
  let head = null;
  if (hit.action === 'push') {
    if (hit.mcpPush) {
      checkAdded(hit.added || [], notices);
    } else {
      if (hit.unplaced) refuse('the gate can\'t tell which directory or commits this push sends (more than one directory change, a variable path, --git-dir, or an unusual refspec). Push the checked-out branch from its own directory: `cd <dir> && git push origin <branch>`.');
      const branch = env.facts.branch(hit.dir);
      const pushed = env.facts.pushedText(hit.dir, hit.src);
      texts = [...texts, pushed.messages, branch, hit.dst || ''];
      checkAdded(pushed.added, notices);
      hit.target = hit.target || (hit.dst && hit.dst !== 'HEAD' ? hit.dst : branch);
      head = env.facts.head(hit.dir, hit.src);
    }
  }
  if (hit.action === 'pr-ready') head = env.facts.head(hit.dir || env.cwd);
  checkText(texts, notices, hit.action === 'comment');
  checkPacing(hit, env);
  if (hit.action === 'comment' || hit.action === 'pr-create' || hit.action === 'write') checkReadyClaim(hit, texts, env);
  if (hit.action !== 'write') {
    let target = hit.target;
    if (hit.action === 'pr-create' && !target) target = env.facts.branch(hit.dir || env.cwd);
    const n = checkAck(hit.action, target, env, head); if (n) notices.push(n);
  }
  recordWrite(hit, env);
}

function classify(input, env) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (typeof ti.command !== 'string') refuse(`the ${tool} call has no command string.`);
    return classifyShell(ti.command, tool === 'PowerShell' ? 'ps' : 'bash', env.cwd);
  }
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = ti.file_path || ti.notebook_path;
    if (typeof p !== 'string') refuse(`the ${tool} call has no file path.`);
    const rel = path.relative(env.projectDir, path.resolve(env.cwd, p)).split(path.sep).join('/');
    if (rel.toLowerCase().startsWith(STATE_DIR + '/') && !/\/ack-[^/]+\.md$/.test(rel)) refuse(`only ack files may be written in ${STATE_DIR}/; the gate keeps its own state there.`);
    const g = rel.startsWith('..') ? null : fileGroup(rel);
    return g ? [{ action: g }] : [];
  }
  const mcp = classifyMcp(tool || '', ti);
  return mcp ? [mcp] : [];
}

// PreToolUse: returns { code, stderr, notices }.
function decide(input, env) {
  const notices = [];
  try {
    env.pending = [];
    for (const hit of classify(input, env)) decideHit(hit, env, notices);
    savePending(env);
    return { code: 0, notices };
  } catch (err) {
    let reason = err instanceof Refusal ? err.message : `it could not finish its checks, so it refuses (${err.message})`;
    if (!(err instanceof Refusal) && gateCallRateLimited(err)) {
      try {
        setRateLimitStop(env, `rule-gate (${input.tool_name})`);
        reason += ' HR-4: that was a GitHub rate-limit or abuse-detection reply, so every GitHub write is now refused for this session. Tell Blue ("NOT READY: GitHub rate limit"); never retry in a loop.';
      } catch (e) { reason += ` HR-4: it was a rate-limit reply, and the stop could not be saved (${e.message}); stop every GitHub write yourself and tell Blue.`; }
    }
    try { log(env, { event: 'refuse', tool: input.tool_name, reason: reason.split('\n')[0].slice(0, 300) }); } catch { /* the refusal below still stands */ }
    return { code: 2, stderr: `${PREFIX} ${reason}`, notices };
  }
}

// PostToolUse and PostToolUseFailure: a 403 or 429 reply that names a rate limit or abuse
// detection stops GitHub writes for the rest of the session.
const RATE_LIMIT = /(secondary rate limit|rate limit exceeded|abuse detection|API rate limit)/i;
const RATE_LIMIT_LINE = (l) => RATE_LIMIT.test(l) && /\b(403|429)\b/.test(l);
function setRateLimitStop(env, source) {
  const dir = sessionDir(env);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'STOP-rate-limit'), new Date(env.now).toISOString() + '\n');
  log(env, { event: 'rate-limit-stop', tool: source });
}
// The gate's own GitHub calls (login, counts, PR facts) can get the rate-limit reply too: that stops
// GitHub writes for the session as well (AGENTS.md "Stop at the first signal"; Codex, PR #676).
function gateCallRateLimited(err) {
  return String((err && err.stderr) || '').split('\n').concat(String((err && err.message) || '').split('\n')).some(RATE_LIMIT_LINE);
}
function postCheck(input, env) {
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  const shell = tool === 'Bash' || tool === 'PowerShell';
  const githubCall = /^mcp__.*github/i.test(tool) || (shell && /\b(gh|git)\b/.test(String(ti.command || '')));
  if (!githubCall) return null;
  const resp = input.tool_response;
  // stderr (and an MCP reply) is GitHub's answer: any line with a 403 or 429 and a rate-limit phrase.
  // stdout and a failed call's error text can hold file contents (`git grep`, `git show` of this
  // repo's own rules), so there only gh's own error shape counts: "gh: ... (HTTP 403)" or an API
  // error body with "message" and "status": "403".
  const lines = (t) => String(t || '').split('\n');
  const anyShape = RATE_LIMIT_LINE;
  const ghShape = (l) => RATE_LIMIT.test(l) && (/^\s*gh: .*\(HTTP (403|429)\)/.test(l) || (/"message"/.test(l) && /"status"\s*:\s*"?(403|429)/.test(l)));
  let hitLine = lines(input.error).some(ghShape);
  if (resp && typeof resp === 'object' && (typeof resp.stderr === 'string' || typeof resp.stdout === 'string')) {
    hitLine = hitLine || lines(resp.stderr).some(anyShape) || lines(resp.stdout).some(ghShape);
  } else if (resp !== undefined && /^mcp__/.test(tool)) {
    hitLine = hitLine || lines(typeof resp === 'string' ? resp : JSON.stringify(resp)).some(anyShape);
  }
  if (!hitLine) return null;
  setRateLimitStop(env, tool);
  return 'Rule gate (HR-4): GitHub answered with a rate-limit or abuse-detection error. Every GitHub write is now refused for this session. Tell Blue: "NOT READY: GitHub rate limit". Never retry in a loop.';
}

function envFor(input) {
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const projectDir = process.env.CLAUDE_PROJECT_DIR || cwd;
  let reg = null;
  return {
    cwd, projectDir, sessionId: input.session_id, now: Date.now(), facts: realFacts(cwd),
    register() { if (!reg) reg = register.readRegister(projectDir); return reg; },
  };
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (err) {
    process.stderr.write(`${PREFIX} it could not read the hook input as JSON (${err.message}), so it refuses.\n`);
    process.exitCode = 2;
    return;
  }
  if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string') {
    process.stderr.write(`${PREFIX} the hook input has no tool name, so it refuses.\n`);
    process.exitCode = 2;
    return;
  }
  const env = envFor(input);
  if (input.hook_event_name === 'PostToolUse' || input.hook_event_name === 'PostToolUseFailure') {
    let msg = null;
    try { msg = postCheck(input, env); } catch (err) { msg = `Rule gate: the rate-limit check failed (${err.message}); check the reply yourself and stop on a rate limit.`; }
    if (msg) process.stdout.write(JSON.stringify({ systemMessage: msg, hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: msg } }));
    return;
  }
  const res = decide(input, env);
  if (res.code === 2) { process.stderr.write(res.stderr + '\n'); process.exitCode = 2; return; }
  if (res.notices.length) process.stdout.write(JSON.stringify({ systemMessage: res.notices.join(' ') }));
}

if (require.main === module) main();

module.exports = {
  decide, postCheck, realFacts, classify, classifyShell, classifyGhApi, classifyMcp, fileGroup, checkText, ackKey, sessionDir,
  countPushes, countEventsPage, countWrites, prFactsFrom, reviewedHeadDate, firstPositional, APP_TOKEN,
  HANDLE, SECRET_PATTERNS, READY_CLAIM, PUSH_CAP, WRITE_STOP, STATE_DIR, LANE_SENTENCE,
};
