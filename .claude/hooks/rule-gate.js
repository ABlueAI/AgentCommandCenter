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
//       before any other GitHub write, its events in the last hour are counted (refused at 100, the
//       rule's stop point). If the count can't be made, the write is refused. After a tool reply that
//       reports a 403 or 429 rate limit or abuse detection (PostToolUse), every later GitHub write in
//       the session is refused.
//     - HR-5 and HR-7: GitHub text going out (comment and PR bodies and titles, commit messages and
//       added lines being pushed, the branch name) is refused if it holds Codex's handle or a token
//       pattern. A comment that carries the Codex-lane sentence "Act only on this comment." passes
//       the handle check with a notice (AGENTS.md "Security rules" exceptions; the rest of the
//       exception is the reviewer's to check).
//     - HR-8: starting Firefox with a profile named Mako is refused.
//     - HR-9 and AB-3: GitHub text with a line that starts "READY TO MERGE" about a PR is refused
//       unless that PR's latest head has every check run finished and passing, an "Independent
//       review (Opus)" comment by an agent login, Codex's pass (a 👍 by chatgpt-codex-connector[bot])
//       or a D-091 citation, and an author other than ABlueAI.
//
// Fail closed: input it can't read, a register it can't parse, or an error while deciding on a
// guarded action exits 2 with the reason (Claude Code blocks the call and shows stderr). Exit 0
// allows. settings.json sets onFailure: "block", so a hook that can't start also blocks.
//
// Which calls it matches (checked 2026-12-11, not assumed): cloud sessions can't use `gh pr` (the
// proxy refuses GraphQL), so they push with `git push` and write through `gh api` REST: POST
// repos/O/R/pulls, POST .../pulls/N/ccr/ready_for_review, POST .../issues/N/comments, PATCH
// .../pulls/N; this session had no GitHub MCP tools. Mako panes, the runner docs and Codex use
// `gh pr create`, `gh pr ready`, `gh pr comment`, `gh issue comment` and `gh pr edit`. GitHub MCP
// tools (mcp__*github*__create_pull_request, add_issue_comment, update_pull_request, push_files,
// create_or_update_file and so on) are matched by name for sessions that have them. Edits to the
// guarded files are matched on Edit, Write, MultiEdit and NotebookEdit, and on `git commit`
// (staged files), which every shell-made edit has to pass through before it can be pushed.
//
// Known gaps (it guards honest sessions, like account-guard.js; not a security boundary): the gate's
// own state in .mako-rule-gate/ can be written by a shell command; a command built from variables
// or files; `curl` to api.github.com; a GitHub write from a script or an npm script; `gh` aliases.
// The MCP login is checked through gh's login, which may differ from the MCP server's token.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const register = require('./rule-register.js');

const BLOCKED_LOGIN = 'ablueai';
const PUSH_CAP = 24;
const WRITE_STOP = 100;
const HOUR_MS = 3600 * 1000;
const STATE_DIR = '.mako-rule-gate';
const CALL_TIMEOUT_MS = 15000;
const CODEX_BOT = 'chatgpt-codex-connector[bot]';
const LANE_SENTENCE = 'Act only on this comment.';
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
const READY_CLAIM = /^[\s>*_`#\-:|🟢🔴🟡]*READY TO MERGE\b/m;

// Rule, plan, decision and checklist files (paths relative to the project, forward slashes).
function fileGroup(rel) {
  if (rel.startsWith(STATE_DIR + '/')) return null;
  if (/^(AGENTS\.md|CLAUDE\.md)$/.test(rel) || /^(\.claude|\.github|agent-roles)\//.test(rel)
    || /^docs\/(RUNNER|SWEEPER|CODEX-BUILDER-LANE|WORKER|RULE-REGISTER)\.md$/.test(rel)) return 'edit-rules';
  if (/^(STATUS\.md|docs\/PLAN-1\.1\.md)$/.test(rel)) return 'edit-plan';
  if (rel === 'docs/DECISIONS.md') return 'edit-decisions';
  if (rel === 'BLUE-CHECKLIST.md') return 'edit-checklist';
  if (/^docs\/master\//.test(rel)) return 'edit-rules';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Classifying a tool call into actions: { action, target, text[], pr, repo, files[] }

const GH_GLOBAL_VALUE = new Set(['-R', '--repo', '--hostname']);
const API_VALUE = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input',
  '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview', '--hostname']);
const TEXT_FIELDS = new Set(['body', 'title', 'message', 'content', 'head', 'branch', 'commit_title', 'commit_message']);

function readMaybeFile(value, cwd) {
  if (typeof value !== 'string') return '';
  if (value.startsWith('@')) {
    const p = value.slice(1);
    if (p === '-') return '';
    return fs.readFileSync(path.resolve(cwd, p), 'utf8');
  }
  return value;
}

function classifyGhApi(args, cwd) {
  let method = null; let body = false; let endpoint = null; const fields = {}; let input = null;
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
      fields[k] = name === '-F' || name === '--field' ? readMaybeFile(v, cwd) : v;
    }
    if (name === '--input') { body = true; input = value; }
  }
  if (!endpoint) return null;
  const verb = method || (body ? 'POST' : 'GET');
  if (verb === 'GET' || verb === 'HEAD') return null;
  const route = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  const text = Object.entries(fields).filter(([k]) => TEXT_FIELDS.has(k)).map(([, v]) => v);
  if (input) {
    const raw = input === '-' ? '' : fs.readFileSync(path.resolve(cwd, input), 'utf8');
    try {
      const obj = JSON.parse(raw);
      for (const [k, v] of Object.entries(obj)) if (TEXT_FIELDS.has(k) && typeof v === 'string') text.push(v);
      if (obj.draft === false) fields.draft = 'false';
    } catch { text.push(raw); }
  }
  const m = /^repos\/([^/]+)\/([^/]+)\/(.*)$/.exec(route);
  const repo = m ? `${m[1]}/${m[2]}` : null;
  const rest = m ? m[3] : route;
  let r;
  if (route === 'graphql') return { action: 'write', text: [], repo: null };
  if (rest === 'pulls' && verb === 'POST') return { action: 'pr-create', target: fields.head || null, text, repo };
  if ((r = /^pulls\/(\d+)\/ccr\/ready_for_review$/.exec(rest))) return { action: 'pr-ready', target: r[1], pr: r[1], text, repo };
  if ((r = /^(?:issues|pulls)\/(\d+)\/comments$/.exec(rest)) && verb === 'POST') return { action: 'comment', target: r[1], pr: r[1], text, repo };
  if ((r = /^(?:issues|pulls)\/comments\/\d+$/.exec(rest))) return { action: 'comment', target: 'edit', text, repo };
  if ((r = /^(?:pulls|issues)\/(\d+)$/.exec(rest)) && verb === 'PATCH') {
    if (fields.draft === 'false') return { action: 'pr-ready', target: r[1], pr: r[1], text, repo };
    return { action: text.length ? 'comment' : 'write', target: r[1], pr: r[1], text, repo };
  }
  if ((r = /^issues$/.exec(rest)) && verb === 'POST') return { action: 'comment', target: 'new-issue', text, repo };
  return { action: 'write', text, repo };
}

function optionValues(args, names) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    for (const n of names) {
      if (a === n) out.push(args[i + 1]);
      else if (a.startsWith(n + '=')) out.push(a.slice(n.length + 1));
    }
  }
  return out.filter((v) => typeof v === 'string');
}

function classifyGh(words, cwd) {
  let i = 1; let repo = null;
  while (i < words.length && words[i].startsWith('-')) {
    if (GH_GLOBAL_VALUE.has(words[i])) { if (words[i] !== '--hostname') repo = words[i + 1]; i += 2; } else i++;
  }
  const [group, verb] = [words[i], words[i + 1]];
  const args = words.slice(i + 2);
  const firstPositional = args.find((a) => !a.startsWith('-'));
  const repoOpt = optionValues(args, ['-R', '--repo'])[0] || repo;
  const textOf = () => [...optionValues(args, ['-b', '--body', '-t', '--title']),
    ...optionValues(args, ['-F', '--body-file']).map((f) => (f === '-' ? '' : fs.readFileSync(path.resolve(cwd, f), 'utf8')))];
  if (group === 'api') return classifyGhApi(words.slice(i + 1), cwd);
  if (group === 'pr' && (verb === 'create' || verb === 'new')) return { action: 'pr-create', target: optionValues(args, ['-H', '--head'])[0] || null, text: textOf(), repo: repoOpt };
  if (group === 'pr' && verb === 'ready') {
    if (args.includes('--undo')) return { action: 'write', text: [], repo: repoOpt };
    return { action: 'pr-ready', target: firstPositional || null, pr: firstPositional || null, text: [], repo: repoOpt };
  }
  if ((group === 'pr' || group === 'issue') && verb === 'comment') return { action: 'comment', target: firstPositional || null, pr: firstPositional || null, text: textOf(), repo: repoOpt };
  if ((group === 'pr' || group === 'issue') && (verb === 'edit' || verb === 'create')) return { action: 'comment', target: firstPositional || verb, pr: firstPositional || null, text: textOf(), repo: repoOpt };
  if ((group === 'pr' || group === 'issue' || group === 'label' || group === 'release' || group === 'repo') && !['list', 'view', 'status', 'diff', 'checks', 'checkout'].includes(verb)) {
    return { action: 'write', text: textOf(), repo: repoOpt };
  }
  return null;
}

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
function classifyGit(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += GIT_VALUE.has(words[i]) ? 2 : 1;
  const sub = words[i];
  const args = words.slice(i + 1);
  if (sub === 'push') return { action: 'push', args };
  if (sub === 'commit') {
    const all = args.some((a) => a === '-a' || a === '--all' || /^-[A-Za-z]*a[A-Za-z]*$/.test(a));
    return { action: 'commit', all, text: optionValues(args, ['-m', '--message']) };
  }
  return null;
}

function programName(w) {
  return String(w).split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

// Words of every simple command in a shell call. Reuses account-guard.js's parsers.
function commandWords(command, mode) {
  const guard = require('./account-guard.js');
  return (mode === 'ps' ? guard.splitPowerShell : guard.splitCommands)(command);
}

function classifyShell(command, mode, cwd) {
  const hits = [];
  for (let words of commandWords(command, mode)) {
    words = words.filter((w) => typeof w === 'string');
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['sudo', 'env', 'command', 'exec', 'nohup', 'time', '&', '.'].includes(words[i]))) i++;
    const w = words.slice(i);
    if (!w.length) continue;
    const prog = programName(w[0]);
    let hit = null;
    if (prog === 'gh') hit = classifyGh(w, cwd);
    else if (prog === 'git') hit = classifyGit(w);
    else if (prog === 'firefox' || prog === 'firefox-esr') {
      const prof = optionValues(w, ['-P', '-p', '--profile', '-profile', '--P']);
      if (prof.some((p) => /mako/i.test(p))) hit = { action: 'firefox' };
    }
    if (hit) hits.push(hit);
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
    return { action: 'push', target: input.branch || null, text: [...text, ...files.map((f) => f && f.content).filter(Boolean), input.content || ''], repo, mcpPush: true };
  }
  if (/^(create|update|add|delete|remove|fork|merge|request|assign|dismiss|close|reopen|lock|star|label|set)/.test(op)) return { action: 'write', text, repo };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Facts a program can check (real implementations; tests pass their own)

function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: CALL_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function ghPath() {
  const guard = require('./account-guard.js');
  const gh = guard.resolveGh();
  if (!gh) throw new Error('gh was not found on PATH, so the gate cannot check the login or the pacing count');
  return gh;
}

function realFacts(cwd) {
  const gh = () => ghPath();
  const api = (p) => JSON.parse(run(gh(), ['api', p], cwd));
  return {
    login() {
      try { return run(gh(), ['api', 'user', '--jq', '.login'], cwd).trim(); } catch (err) {
        const msg = String(err.stderr || err.message);
        if (/Resource not accessible by integration/i.test(msg)) return 'app-installation[bot]';
        throw new Error(`could not read the GitHub login (${msg.split('\n')[0].slice(0, 160)})`);
      }
    },
    branch() { return run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd).trim(); },
    head() { return run('git', ['rev-parse', 'HEAD'], cwd).trim(); },
    repo() {
      const url = run('git', ['remote', 'get-url', 'origin'], cwd).trim().replace(/\.git$/, '');
      const m = /[/:]([^/:]+)\/([^/]+)$/.exec(url);
      if (!m) throw new Error(`could not read the repository from origin (${url})`);
      return `${m[1]}/${m[2]}`;
    },
    // Every changed file in the worktree, not only the staged ones: the hook runs before the whole
    // command, so in `git add -A && git commit` nothing is staged yet when it looks.
    stagedFiles() {
      return run('git', ['status', '--porcelain', '--untracked-files=all'], cwd).split('\n')
        .filter(Boolean).flatMap((l) => l.slice(3).split(' -> ')).map((f) => f.replace(/^"|"$/g, ''));
    },
    pushedText() {
      const range = ['HEAD', '--not', '--remotes'];
      const msgs = run('git', ['log', '--format=%B', ...range], cwd);
      const diff = run('git', ['log', '-p', '--format=', ...range], cwd);
      const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
      return [msgs, added];
    },
    pushCount(login, repo, now) {
      const list = api(`repos/${repo}/activity?time_period=day&per_page=100`);
      return list.filter((e) => e.actor && e.actor.login.toLowerCase() === login.toLowerCase()
        && now - Date.parse(e.timestamp) < HOUR_MS).length;
    },
    writeCount(login, repo, now) {
      let count = 0;
      for (let page = 1; page <= 3; page++) {
        const list = api(`repos/${repo}/events?per_page=100&page=${page}`);
        for (const e of list) {
          if (now - Date.parse(e.created_at) >= HOUR_MS) return count;
          if (e.actor && e.actor.login.toLowerCase() === login.toLowerCase()) count++;
        }
        if (list.length < 100) return count;
      }
      throw new Error('the events list did not reach an hour back in 3 pages, so the write count is unknown');
    },
    prFacts(repo, n) {
      const pr = api(`repos/${repo}/pulls/${n}`);
      const runs = api(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`).check_runs;
      const comments = [];
      for (let page = 1; page <= 5; page++) {
        const list = api(`repos/${repo}/issues/${n}/comments?per_page=100&page=${page}`);
        comments.push(...list);
        if (list.length < 100) break;
      }
      const reactions = api(`repos/${repo}/issues/${n}/reactions?per_page=100`);
      return {
        author: pr.user.login, headSha: pr.head.sha,
        checks: runs.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion })),
        opusReview: comments.some((c) => /^#*\s*Independent review \(Opus\)/m.test(c.body || '') && c.user.login.toLowerCase() !== BLOCKED_LOGIN),
        codexThumb: reactions.some((r) => r.user && r.user.login === CODEX_BOT && r.content === '+1'),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// State: .mako-rule-gate/<session>/ in the project (gitignored)

function sessionDir(env) {
  const id = String(env.sessionId || 'no-session').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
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
    JSON.stringify({ at: new Date(env.now).toISOString(), session: env.sessionId, ...entry }) + '\n');
}

function ackKey(action, target) {
  return `${action}-${String(target || 'any').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80)}`;
}

// ---------------------------------------------------------------------------------------------
// Checks

class Refusal extends Error {}
const refuse = (msg) => { throw new Refusal(msg); };

function checkText(texts, notices) {
  for (const t of texts) {
    if (typeof t !== 'string' || !t) continue;
    for (const [what, re] of SECRET_PATTERNS) if (re.test(t)) refuse(`HR-5: the text going to GitHub holds what looks like ${what}. Remove it; if it was real, tell Blue (it may need rotating).`);
    if (HANDLE.test(t)) {
      if (t.includes(LANE_SENTENCE)) notices.push('HR-7: Codex\'s handle allowed only because this is a Codex-lane comment ("Act only on this comment."); the reviewer checks the rest of that exception.');
      else refuse('HR-7: the text going to GitHub holds Codex\'s handle. Write "at-codex" instead (AGENTS.md "Security rules").');
    }
  }
}

function checkReadyClaim(hit, texts, env) {
  if (!texts.some((t) => typeof t === 'string' && READY_CLAIM.test(t))) return;
  const n = hit.pr;
  if (!n) refuse('HR-9: this text says READY TO MERGE, but the gate cannot tell which PR it is about, so it cannot check the passes. Post it on the PR itself.');
  const repo = hit.repo || env.facts.repo();
  const f = env.facts.prFacts(repo, n);
  const problems = [];
  if (f.author.toLowerCase() === BLOCKED_LOGIN) problems.push('AB-3: its author is ABlueAI');
  if (!f.checks.length) problems.push('no check runs on its latest head');
  const bad = f.checks.filter((c) => c.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(c.conclusion));
  if (bad.length) problems.push(`checks not green on ${f.headSha.slice(0, 7)}: ${bad.map((c) => `${c.name} (${c.conclusion || c.status})`).join(', ')}`);
  if (!f.opusReview) problems.push('no "Independent review (Opus)" comment by an agent login');
  if (!f.codexThumb && !texts.some((t) => /D-091/.test(t))) problems.push('no 👍 from Codex\'s bot and no D-091 quota line');
  if (problems.length) refuse(`HR-9: this text says READY TO MERGE for #${n}, but ${problems.join('; ')}. Write NOT READY: <reason> instead.`);
}

function checkPacing(hit, env) {
  const repo = hit.repo || env.facts.repo();
  const login = env.login;
  if (hit.action === 'push') {
    const pushes = env.facts.pushCount(login, repo, env.now);
    if (pushes >= PUSH_CAP) refuse(`HR-4: ${login} has ${pushes} pushes to ${repo} in the last hour (cap ${PUSH_CAP}). Wait for the hour to roll over or stop.`);
  } else {
    const writes = env.facts.writeCount(login, repo, env.now);
    if (writes >= WRITE_STOP) refuse(`HR-4: ${login} has ${writes} counted GitHub events in ${repo} in the last hour (stop at ${WRITE_STOP} of 120). Wait or stop.`);
  }
}

// The acknowledgement: every ID on its own line, "<ID>: <what you did>; evidence: <evidence>".
function checkAck(action, target, env) {
  const dir = sessionDir(env);
  const passedFile = path.join(dir, 'passed.json');
  const passed = readJson(passedFile, {});
  const key = ackKey(action, target);
  if (passed[key]) return null;
  const card = register.cardText(env.register(), action);
  const ackFile = path.join(dir, `ack-${key}.md`);
  let ack = '';
  try { ack = fs.readFileSync(ackFile, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const missing = [];
  for (const id of card.ids) {
    const line = ack.split('\n').find((l) => l.trim().startsWith(id + ':'));
    const answer = line ? line.trim().slice(id.length + 1) : '';
    if (!line || answer.trim().length < 12 || !/evidence\s*:/i.test(answer)) missing.push(id);
  }
  const needsHead = action === 'push' || action === 'pr-ready';
  let head = null;
  if (needsHead && !missing.length) {
    head = env.facts.head();
    if (!ack.includes(head.slice(0, 7))) missing.push(`the head commit ${head.slice(0, 7)}`);
  }
  if (!missing.length) {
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
      + (needsHead ? ' Name the head commit (git rev-parse --short HEAD) in it.' : ''),
    `Then retry. Not yet answered: ${missing.join(', ')}.`,
  ].join('\n'));
  return null;
}

const GITHUB_WRITES = new Set(['push', 'pr-create', 'pr-ready', 'comment', 'write']);

function decideHit(hit, env, notices) {
  if (hit.action === 'never') refuse('HR-1: merging, auto-merge and PR reviews are Blue\'s alone (AGENTS.md "Never"). This tool is refused under every login.');
  if (hit.action === 'firefox') refuse('HR-8: agents never drive the Mako Firefox profile. Use your own browser (Playwright\'s Chromium in the cloud).');
  if (hit.action === 'commit') {
    const groups = new Set(env.facts.stagedFiles(hit.all).map((f) => fileGroup(f.replace(/\\/g, '/'))).filter(Boolean));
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
  if (env.login.toLowerCase() === BLOCKED_LOGIN) refuse('HR-3: this session\'s GitHub login is ABlueAI. No PR work under it; hand the work to an ABlueAgent session.');
  let texts = [...(hit.text || [])];
  if (hit.action === 'push' && !hit.mcpPush) {
    const branch = env.facts.branch();
    texts = [...texts, ...env.facts.pushedText(), branch];
    hit.target = hit.target || branch;
  }
  checkText(texts, notices);
  checkPacing(hit, env);
  if (hit.action === 'comment' || hit.action === 'pr-create' || hit.action === 'write') checkReadyClaim(hit, texts, env);
  if (hit.action !== 'write') {
    let target = hit.target;
    if (hit.action === 'pr-create' && !target) target = env.facts.branch();
    const n = checkAck(hit.action, target, env); if (n) notices.push(n);
  }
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
    if (rel.startsWith(STATE_DIR + '/') && !/\/ack-[^/]+\.md$/.test(rel)) refuse(`only ack files may be written in ${STATE_DIR}/; the gate keeps its own state there.`);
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
    for (const hit of classify(input, env)) decideHit(hit, env, notices);
    return { code: 0, notices };
  } catch (err) {
    const reason = err instanceof Refusal ? err.message : `it could not finish its checks, so it refuses (${err.message})`;
    try { log(env, { event: 'refuse', tool: input.tool_name, reason: reason.split('\n')[0].slice(0, 300) }); } catch { /* the refusal below still stands */ }
    return { code: 2, stderr: `${PREFIX} ${reason}`, notices };
  }
}

// PostToolUse: a 403 or 429 reply that names a rate limit or abuse detection stops GitHub writes.
const RATE_LIMIT = /(secondary rate limit|rate limit exceeded|abuse detection|API rate limit)/i;
function postCheck(input, env) {
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  const githubCall = /^mcp__.*github/i.test(tool)
    || ((tool === 'Bash' || tool === 'PowerShell') && /\b(gh|git)\b/.test(String(ti.command || '')));
  if (!githubCall) return null;
  const resp = input.tool_response;
  const text = resp && typeof resp === 'object' && typeof resp.stderr === 'string'
    ? `${resp.stderr}\n${/^mcp__/.test(tool) ? JSON.stringify(resp) : ''}` : JSON.stringify(resp || '');
  if (!RATE_LIMIT.test(text) || !/\b(403|429)\b/.test(text)) return null;
  const dir = sessionDir(env);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'STOP-rate-limit'), new Date(env.now).toISOString() + '\n');
  log(env, { event: 'rate-limit-stop', tool });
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

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function main() {
  let input;
  try { input = JSON.parse(readStdin()); } catch (err) {
    process.stderr.write(`${PREFIX} it could not read the hook input as JSON (${err.message}), so it refuses.\n`);
    process.exit(2);
  }
  if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string') {
    process.stderr.write(`${PREFIX} the hook input has no tool name, so it refuses.\n`);
    process.exit(2);
  }
  const env = envFor(input);
  if (input.hook_event_name === 'PostToolUse') {
    let msg = null;
    try { msg = postCheck(input, env); } catch (err) { msg = `Rule gate: the rate-limit check failed (${err.message}); check the reply yourself and stop on a rate limit.`; }
    if (msg) process.stdout.write(JSON.stringify({ systemMessage: msg, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } }));
    process.exit(0);
  }
  const res = decide(input, env);
  if (res.code === 2) { process.stderr.write(res.stderr + '\n'); process.exit(2); }
  if (res.notices.length) process.stdout.write(JSON.stringify({ systemMessage: res.notices.join(' ') }));
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  decide, postCheck, realFacts, classify, classifyShell, classifyGhApi, classifyMcp, fileGroup, checkText, ackKey, sessionDir,
  HANDLE, SECRET_PATTERNS, READY_CLAIM, PUSH_CAP, WRITE_STOP, STATE_DIR, LANE_SENTENCE,
};
