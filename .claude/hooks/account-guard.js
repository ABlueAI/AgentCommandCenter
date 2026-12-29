#!/usr/bin/env node
'use strict';
// Account guard: a Claude Code PreToolUse hook on the Bash and PowerShell tools (.claude/settings.json,
// matcher `Bash|PowerShell`; the PowerShell tool was a known gap until S37, issue #217).
//
// Why: Blue can't approve a PR that his own GitHub login (`ABlueAI`) opened or last pushed to,
// because `main`'s ruleset needs a code owner's approval of the latest push and he is the only
// code owner. PRs #142 and #144 (2026-11-04) were opened from Claude desktop chats running under
// his `gh` login and had to be re-opened from a cloud session as #146 and #147. AGENTS.md
// ("No PR work under ABlueAI's login") is the rule; this hook enforces it.
//
// Second rule, added 2026-11-11 ("Agents never approve or merge", Blue): PR #133, authored by ABlueAI,
// was approved and merged by ABlueAgent 11 seconds apart on 2026-10-29, because the `main` ruleset
// accepts an agent approval on a PR Blue authored; the merge audit caught it only afterwards (issue
// #137). Review and merge calls are blocked under every login. Git pushes also check the
// destination and whether another author's open pull request uses the branch.
//
// What it does, in order:
//   1. Reads the hook input (JSON on stdin) and looks, anywhere in the command (chained
//      commands, subshells, command substitution and `bash -c "..."` included; for the PowerShell
//      tool, PowerShell's own syntax: `&` and `.` calls, backtick line continuations, script
//      blocks, `$(...)` groups, here-strings, `$x = ...` assignments, Invoke-Expression,
//      Start-Process and `cmd /c`; a command after `return`, `throw` or `exit`; and, on
//      top, the PowerShell word scan: a PowerShell script that names a guarded command's words
//      anywhere, in any order or case, gets the login check, fail-closed; see psWordScan), for
//        commands that require the login check: `gh pr create` (and its alias
//          `gh pr new`), `gh pr ready` and `git push`, and a `gh api` write (any method but GET or
//          HEAD, or a body flag) to a branch or file address (`git/refs`, `contents/...`,
//          `branches/...`, `merge-upstream`), which counts as a push: 'gh api push';
//        review and merge commands (blocked under any login, without asking gh who you are):
//          `gh pr review`, `gh pr merge`, and a `gh api` call that writes (an explicit
//          `-X`/`--method` POST or PUT, or any body flag `-f -F --field --raw-field --input`, which
//          make gh POST) to a `.../reviews` endpoint, to `.../pulls/N/merge`, to `.../merges` (the
//          branch-merge API) or to the cloud sessions' `.../ccr/auto_merge` route (auto-merge), or
//          a `gh api graphql` call that names a review or merge mutation. A read of those
//          endpoints is not matched here (.claude/settings.json denies `gh api` to them whatever
//          the method, which is stricter).
//      Anything else exits 0 straight away, without starting `gh` or touching the network; the
//      one process it may start is a local `git config --get alias.NAME` for a git subcommand that
//      isn't one of git's built-ins (the git-alias notes below), charged to the work budget.
//   2. For a login-dependent command only, runs `gh api user --jq .login` (same environment as the
//      session, so a Mako agent pane's GH_TOKEN and a cloud session's login are what it sees).
//      The login check uses gh's identity. Git can use a separate credential, so both logins
//      must be removed from Blue's PCs (checklist step 49).
//   3. Login `ABlueAI` (GitHub logins are case-insensitive): exit 2 with a message on stderr.
//      Claude Code blocks the tool call and shows Claude that message.
//      Any other login (`ABlueAgent` in cloud sessions, `mako-agents[bot]`, the GitHub App, in
//      local panes; any login ending in `[bot]` is accepted) passes the login check.
//      An App installation token has no user, so `gh api user` answers 403 "Resource not
//      accessible by integration" for it: that is not an unknown error. The token can't be
//      ABlueAI's, so it passes the login check with a one-line notice.
//      `gh` missing, not logged in, offline or slow: the existing login-only checks allow with a
//      one-line notice (`systemMessage` in JSON on stdout).
//   4. A review or merge command (above) exits 2 with its own message, whatever the login.
//
//   5. Pushes to main, force, deletion and bulk pushes, and pushes to branches used by another
//      author's open PR in the destination repository exit 2. Unverifiable push checks also exit 2,
//      under every login (account-guard-push.js), and so does a push the hook can't read: one found
//      only by the text scan, a git call whose subcommand is a variable, or a PowerShell word-scan push
//      next to a form that runs text or a program (iex, Start-Process, a nested shell, the call
//      operator on a string or variable); a word-scan push with none of those is allowed with a notice;
//      a push after a directory change other than a leading `cd <dir> &&` (or `Set-Location <dir>;`),
//      which the hook follows; and a push whose command sets environment variables that change what
//      git reads (GIT_DIR, GIT_CONFIG_*, HOME and so on). A destination is checked under every name
//      git could give it (`heads/main`, `@`, a remote.<name>.push or push.default=upstream mapping).
//      Redirections (`> file`, `2>&1`) are never read as push arguments.
//      A 'gh api push' to main (a `heads/main` ref, a `branches/main` address, a file write with
//      `branch=main` or with no branch, which writes the default branch), or one whose branch the hook
//      can't read (a variable, gh's `{branch}` placeholder, an `--input` body, a field read from a
//      file), exits 2 under every login, as a push to main does.
//   6. One work budget covers input, nested parsing and subprocess checks. Exhaustion or an internal
//      error exits 2 with a reason on stderr.
//   7. Every shell call gets a verdict (issue #85): hook input that isn't JSON, has no tool name, or
//      has no string command for the Bash or PowerShell tool exits 2, and so does an error thrown
//      while deciding (verdictFor) or anywhere else in main.
//
// settings.json sets `onFailure: "block"` (Blue, 2026-12-03: "yes block", reversing his 2026-11-04
// fail-open choice), so Claude Code also refuses the call when the hook can't start (no node on
// PATH, a missing or unparseable script) or times out: "Without `onFailure` set, the same missing
// script is a non-blocking error and `ls` runs" (docs, "Block the action when a hook fails"). The
// one thing that still goes ahead unchecked is a login-only check (`gh pr create`, `gh pr ready`)
// when gh can't say who is logged in (step 3: allowed with a notice, Blue, 2026-11-04). Exec form: "path placeholders ... are
// substituted into `command` and into each `args` element as plain strings" (docs, "Exec form and
// shell form").
//
// Hook contract (official docs, https://code.claude.com/docs/en/hooks, read 2026-11-04):
// "Exit with code 2 to block the action ... a `PreToolUse` hook blocks the tool call";
// "The message that comes with the block is your hook's stderr"; exit 0 lets the call go ahead
// and applies JSON on stdout, where `systemMessage` is a "Warning message shown to the user".
//
// Known gaps (not a security boundary; it guards against an honest session using the wrong
// login): a git alias defined in a way the guard doesn't read (an `include.path` or a
// GIT_CONFIG_GLOBAL file named on the same command, or a repository's own alias after a `cd`
// earlier in the same call or with GIT_DIR set on the command, since the lookup reads the hook
// input's cwd and the hook's own environment; the lookup still reads a network path that the
// repository's own `.git` file or `include.path` names; see the git-alias notes below for what it
// does read), scripts that build commands from output, wrappers that take unrecognized options
// (`timeout 60 git push` hides the push), a Bash `git $x` whose subcommand is a variable (PowerShell's
// word scan refuses that form),
// `pwsh -EncodedCommand`, `pwsh -File` and a script piped into
// pwsh's standard input, in PowerShell a guarded command whose words appear only as fragments
// (`'g' + 'it'`, `[char]103`, base64; whole words held in a variable or an array, as in `git @a`,
// are found by the word scan, but get only the login check, so a review or merge command found
// that way alone is not blocked under an agent login; `gh @a` is refused under every login, as
// any gh subcommand the hook can't read is), scripts or npm scripts that push, merge or review,
// `gh api` calls that create PRs, a review or merge `gh api` call whose endpoint or method comes from a
// shell variable or a file (`gh api "$URL"`, `--input` bodies are matched by the flag, not their content;
// any other write whose endpoint holds a variable or a command substitution (`"$R/issues/5/comments"`
// included), or a branch or file write with a variable method or an `--input` body, is refused instead),
// GraphQL mutations that move a ref (`createRef`, `updateRef`, `createCommitOnBranch`), `gh repo sync`
// (a gh alias or extension, `gh <word>` with a word that isn't gh's own, is refused under every login;
// gh's own options `-R`, `--repo` and `--hostname` before `api` or `pr` are read, in any order, so
// `gh -R x api` is guarded; issue #271), a GraphQL mutation read from
// a file (`-F query=@mutation.graphql`), `curl` or SDK calls to
// api.github.com with a token, and tools other than Bash and PowerShell (GitHub MCP tools:
// .claude/settings.json denies the ones whose names were checked; every Bash deny rule there has a
// PowerShell counterpart, issue #219). A process running as
// Blue's Windows user can still use his stored logins, which is why he removes them after
// checklist step 35 (BLUE-CHECKLIST.md step 49). Review and merge calls are guarded only as far as
// this hook sees them. See docs/SETUP-GUARDRAILS.md for GitHub-side approval and merge controls.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkPushes, PushRefusal } = require('./account-guard-push.js');

const BLOCKED_LOGIN = 'ABlueAI';
const GH_TIMEOUT_MS = 10000;
const HOOK_WORK_MS = 20000;
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 8;
const MAX_WORK = 1500000;
const BLOCK_PREFIX = "Blocked by Mako's account guard (.claude/hooks/account-guard.js):";

class ScanLimit extends Error {}

function scanWork() {
  return {
    remaining: MAX_WORK, deadline: performance.now() + HOOK_WORK_MS,
    depths: new WeakMap(), pipelineInputs: new WeakMap(), pushes: [], apiPushes: [],
    // Push facts decide() checks after the login: directory changes seen anywhere in the command; a
    // push found only by the text or word scan, or a git call whose subcommand is a variable; a push
    // whose own environment assignments could change what git reads.
    dirChanges: 0, unreadPush: false, wordScanPush: false, dynamicGit: false, pushEnv: false,
  };
}

function charge(work, size = 1) {
  work.remaining -= size;
  if (work.remaining < 0 || performance.now() >= work.deadline) {
    throw new ScanLimit('the hook reached its work budget');
  }
}

function scanContext(work = scanWork()) {
  return { work, unbalanced: false };
}

const BLOCK_MESSAGE = [
  `Blocked by Mako's account guard (.claude/hooks/account-guard.js): this session's GitHub CLI login is ${BLOCKED_LOGIN}.`,
  `Blue can't approve a PR that ${BLOCKED_LOGIN} opened or last pushed to, so a session under his login never opens a PR,`,
  'pushes to a PR branch or marks a PR ready (AGENTS.md, "No PR work under ABlueAI\'s login").',
  'Do not retry or work around this. Hand the work to a cloud session (claude.ai/code, which runs as ABlueAgent) or a',
  'Mako agent pane (which runs as the GitHub App, mako-agents[bot], or as ABlueAgent), and tell Blue which one to start and what to give it.',
].join('\n');

// Printed for a review or merge command, whatever the login (no `gh` call is made).
const NEVER_MESSAGE = [
  "Blocked by Mako's account guard (.claude/hooks/account-guard.js): agent sessions never approve, review through the API or merge.",
  'Agents never approve or merge (Blue, 2026-11-11): Blue approves and merges every PR himself, in the GitHub web UI.',
  'To report on a PR, post a PR comment (a plain comment, not a review). Do not retry or work around this;',
  'if the PR is ready, say READY TO MERGE in your summary and stop.',
].join('\n');

// Commands blocked under any login. Everything else the guard finds is blocked only under ABlueAI.
const ALWAYS_BLOCKED = new Set(['gh pr review', 'gh pr merge', 'gh api review', 'gh api merge']);

// ---------------------------------------------------------------------------------------------
// Command matching

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);
// Words that run the next word as a command; skipped before looking at the program name.
const PREFIX_WORDS = new Set([
  'sudo', 'builtin', 'nohup', 'time', 'nice', 'then', 'do', 'else', 'elif',
  'if', 'while', 'until', '!', '{', '}',
]);
// git's global options that take a separate value (`git -C dir push`).
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

// git aliases (issue #337). git runs an alias when the subcommand is not one of its own commands, so
// `git p` can be a push. The guard reads an alias from, in order: `-c alias.NAME=VALUE` before the
// subcommand; `GIT_CONFIG_KEY_n=alias.NAME` with `GIT_CONFIG_VALUE_n` (or GIT_CONFIG_PARAMETERS) set on
// the same command; a `git config ... alias.NAME` in the same tool call (its value isn't read; a plain
// `git config --get alias.NAME` is a read and defines nothing); and,
// when decide() runs, the configured value (`git config --get alias.NAME`, a local read through
// runCheck, so it counts against the work budget, at most GIT_ALIAS_LOOKUPS per tool call). A value
// starting with `!` is a shell command and is checked as Bash; any other value is expanded like git
// does and checked again, so a push through it is recorded in work.pushes and gets every push check.
// An alias whose value can't be read (`--config-env`, set in the same call, a lookup that fails or
// runs past its budget, a hook input with no usable cwd, a shell alias that reads its arguments, a
// shell alias that pushes when the call has git options other than `-c alias.*`, which its push
// would be recorded without) is
// a push the guard can't read: it gets the login check, and under any other login decide() refuses
// it, as it does every push whose destination can't be checked.
// git's built-in commands (`git --list-cmds=builtins`, git 2.43): git runs these before any alias, so an
// alias with one of these names is ignored and never looked up. Scripts and newer commands are left out
// on purpose: git runs an alias of that name when the script or command isn't installed, so it is looked up.
const GIT_COMMANDS = new Set((
  'add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr '
  + 'check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry '
  + 'cherry-pick clean clone column commit commit-graph commit-tree config count-objects credential '
  + 'credential-cache credential-cache--daemon credential-store describe diagnose diff diff-files '
  + 'diff-index diff-tree difftool fast-export fast-import fetch fetch-pack fmt-merge-msg '
  + 'for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc '
  + 'get-tar-commit-id grep hash-object help hook index-pack init init-db interpret-trailers log '
  + 'ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file '
  + 'merge-index merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs '
  + 'merge-subtree merge-tree mktag mktree multi-pack-index mv name-rev notes pack-objects '
  + 'pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push range-diff read-tree '
  + 'rebase receive-pack reflog remote remote-ext remote-fd repack replace rerere reset restore '
  + 'rev-list rev-parse revert rm send-pack shortlog show show-branch show-index show-ref '
  + 'sparse-checkout stage stash status stripspace submodule--helper switch symbolic-ref tag '
  + 'unpack-file unpack-objects update-index update-ref update-server-info upload-archive '
  + 'upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version whatchanged '
  + 'worktree write-tree'
).split(' '));
const GIT_ALIAS_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
// The note on a push through an alias whose value couldn't be read; the reason follows it.
const GIT_ALIAS_NOTE = ' (through a git alias whose value could not be read';
const aliasNote = (why) => `${GIT_ALIAS_NOTE}: ${why})`;
const GIT_ALIAS_LOOKUPS = 4;
const GIT_ALIAS_TIMEOUT_MS = 3000;

// `git config [opts] [set] alias.NAME VALUE`, or GIT_CONFIG_KEY_n / GIT_CONFIG_PARAMETERS naming
// `alias.NAME` (`export ...` in Bash, `$env:...` in PowerShell), anywhere in the tool call's text.
const GIT_CONFIG_ALIAS = /\bgit(?:\.exe)?["']?\s[^\n;&|]*?\bconfig\b[^\n;&|]*?\balias\.([A-Za-z0-9][A-Za-z0-9-]*)\b/gi;
const GIT_CONFIG_ENV_ALIAS = /\bGIT_CONFIG_(?:KEY_\d+|PARAMETERS)\b[^\n;&|]*?\balias\.([A-Za-z0-9][A-Za-z0-9-]*)\b/gi;
// A plain read defines nothing: exactly `git config [--global|--local|--system|--worktree] --get
// alias.NAME` (or `get`), with nothing else before the next `;`, `&`, `|` or line end. Any other
// spelling (quotes, more words, a redirect, a substitution) still counts as a definition.
const GIT_CONFIG_ALIAS_READ = /^git(?:\.exe)?[ \t]+config(?:[ \t]+--(?:global|local|system|worktree))?[ \t]+(?:--get|get)[ \t]+alias\.[A-Za-z0-9][A-Za-z0-9-]*$/i;
function isPlainAliasRead(text, m) {
  if (!GIT_CONFIG_ALIAS_READ.test(m[0])) return false;
  return /^[ \t]*(?:[\n;&|]|$)/.test(text.slice(m.index + m[0].length));
}
function scriptAliasNames(text) {
  const names = new Set();
  const script = String(text);
  for (const re of [GIT_CONFIG_ALIAS, GIT_CONFIG_ENV_ALIAS]) {
    for (const m of script.matchAll(re)) {
      if (re === GIT_CONFIG_ALIAS && isPlainAliasRead(script, m)) continue;
      names.add(m[1].toLowerCase());
    }
  }
  return names;
}

// The alias names that git's options before the subcommand (`-c`, `--config-env`) and the
// assignments before `git` (GIT_CONFIG_KEY_n, GIT_CONFIG_PARAMETERS) define. git hands these to the
// programs a shell alias starts, so they stay known inside one.
function definedAliasNames(gitOpts, assigns) {
  const names = new Set();
  const add = (v) => {
    const m = /^alias\.([A-Za-z0-9][A-Za-z0-9-]*)(?:=|$)/i.exec(String(v));
    if (m) names.add(m[1].toLowerCase());
  };
  for (let k = 0; k < gitOpts.length; k++) {
    const o = gitOpts[k];
    if (o === '-c' || o === '--config-env') add(gitOpts[++k]);
    else if (o.startsWith('--config-env=')) add(o.slice('--config-env='.length));
  }
  for (const a of assigns) {
    const m = /^GIT_CONFIG_(?:KEY_\d+=(.*)|PARAMETERS=(.*))$/.exec(a);
    if (!m) continue;
    if (m[1] !== undefined) add(m[1]);
    else for (const x of m[2].matchAll(/alias\.([A-Za-z0-9][A-Za-z0-9-]*)/gi)) names.add(x[1].toLowerCase());
  }
  return names;
}

// The alias `name`, as { value } or { unknown: true, why }, or null when it isn't an alias.
// `gitOpts` are git's options before the subcommand; `assigns` the words before `git` (`VAR=value`).
function resolveGitAlias(name, gitOpts, assigns, work) {
  const key = `alias.${name}`.toLowerCase();
  let found = null;
  for (let k = 0; k < gitOpts.length; k++) {
    const o = gitOpts[k];
    let v = null;
    if (o === '-c' || o === '--config-env') v = gitOpts[++k];
    else if (o.startsWith('--config-env=')) v = o.slice('--config-env='.length);
    else continue;
    if (typeof v !== 'string') continue;
    const eq = v.indexOf('=');
    if ((eq === -1 ? v : v.slice(0, eq)).toLowerCase() !== key) continue;
    found = o === '-c' ? (eq === -1 ? null : { value: v.slice(eq + 1) }) : { unknown: true, why: 'its value comes from --config-env' };
  }
  if (found) return found;
  const env = {};
  for (const a of assigns) {
    const eq = a.indexOf('=');
    if (eq > 0) env[a.slice(0, eq)] = a.slice(eq + 1);
  }
  for (const [k, v] of Object.entries(env)) {
    const m = /^GIT_CONFIG_KEY_(\d+)$/.exec(k);
    if (m && v.toLowerCase() === key) {
      const value = env[`GIT_CONFIG_VALUE_${m[1]}`];
      return typeof value === 'string' ? { value } : { unknown: true, why: `GIT_CONFIG_VALUE_${m[1]} is not on the command` };
    }
  }
  if (typeof env.GIT_CONFIG_PARAMETERS === 'string' && env.GIT_CONFIG_PARAMETERS.toLowerCase().includes(key)) return { unknown: true, why: 'set in GIT_CONFIG_PARAMETERS' };
  if (work.aliasNames && work.aliasNames.has(name.toLowerCase())) return { unknown: true, why: 'set in the same command' };
  if (!work.aliasLookup) return null;
  // One lookup per name and set of git options in a tool call (`git lfs ... && git lfs ...`).
  const cacheKey = JSON.stringify([name.toLowerCase(), ...gitOpts]);
  let r = work.aliasCache.get(cacheKey);
  if (r === undefined) {
    if (work.aliasBudget <= 0) return { unknown: true, why: `more than ${GIT_ALIAS_LOOKUPS} aliases to look up` };
    work.aliasBudget--;
    r = work.aliasLookup(name, gitOpts) || null;
    work.aliasCache.set(cacheKey, r);
  }
  if (r && typeof r.value === 'string') return { value: r.value };
  if (r && r.none === true) return null;
  return { unknown: true, why: (r && typeof r.error === 'string' && r.error) || 'the lookup gave no answer' };
}

// A plain alias value split into words the way git does (split_cmdline: quotes and backslashes, no
// `$(...)`, globs or other shell syntax). An unclosed quote, which git refuses, gives null.
function splitAliasValue(value) {
  const words = [];
  let cur = null;
  let quote = null;
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (quote === null && /\s/.test(c)) { if (cur !== null) { words.push(cur); cur = null; } continue; }
    if (cur === null) cur = '';
    if (c === '\\' && quote !== "'" && k + 1 < value.length) { cur += value[++k]; continue; }
    if (quote === null && (c === '"' || c === "'")) { quote = c; continue; }
    if (quote !== null && c === quote) { quote = null; continue; }
    cur += c;
  }
  if (quote !== null) return null;
  if (cur !== null) words.push(cur);
  return words;
}
const shellQuote = (w) => `'${String(w).replace(/'/g, `'\\''`)}'`;
// A shell alias that reads its arguments (`$@`, `$*`, `$0` to `$9`, `${...}` of one of them; `$0`
// because a nested `sh -c '...'` reads its first argument there).
const SHELL_ARGS_REF = /\$(?:[@*0-9]|\{[@*0-9])/;

// git's options before the subcommand hold only `-c alias.NAME=VALUE` pairs (or none).
function onlyAliasOptions(globalArgs) {
  for (let k = 0; k < globalArgs.length; k += 2) {
    if (globalArgs[k] !== '-c' || !/^alias\.[A-Za-z0-9][A-Za-z0-9-]*=/i.test(String(globalArgs[k + 1]))) return false;
  }
  return true;
}

// A push through an alias whose value can't be read: the login check, then refused under any other
// login in decide() (work.unreadAlias), since its destination can't be checked.
function unreadAlias(work, why) {
  if (!work.unreadAlias) work.unreadAlias = why;
  return 'git push' + aliasNote(why);
}

// `git <sub>` where `sub` (at rest[j]) isn't one of git's own commands: whatever guarded command the
// alias runs, or null when it isn't an alias. `before` are the words before `git`.
function classifyGitAlias(rest, j, before, depth, work) {
  const sub = rest[j];
  if (typeof sub !== 'string' || GIT_COMMANDS.has(sub) || !GIT_ALIAS_NAME.test(sub)) return null;
  if (depth >= MAX_DEPTH) return unreadAlias(work, 'an alias loop, or nesting too deep');
  const globalArgs = rest.slice(0, j);
  const alias = resolveGitAlias(sub, globalArgs, before, work);
  if (!alias) return null;
  if (alias.unknown) return unreadAlias(work, alias.why);
  const value = alias.value.trim();
  const args = rest.slice(j + 1);
  if (value.startsWith('!')) {
    // A shell alias: git runs it with the call's remaining words as its arguments (`sh -c '<value>
    // "$@"'`). They are appended, as git does; a script that reads them itself can't be read, since
    // what it does with them is unknown. The aliases this git call defines stay known inside.
    const script = value.slice(1);
    if (args.length && SHELL_ARGS_REF.test(script)) return unreadAlias(work, 'a shell alias that reads its arguments');
    const saved = work.aliasNames;
    const pushesBefore = work.pushes.length;
    work.aliasNames = new Set([...(saved || []), ...definedAliasNames(globalArgs, before)]);
    let hit;
    try {
      hit = scanCommand([script, ...args.map(shellQuote)].join(' '), depth + 1, 'bash', work);
    } finally {
      work.aliasNames = saved;
    }
    // git runs a shell alias in the `-C` folder (or `--git-dir`/`--work-tree` repository) and hands its
    // `-c` settings to the programs it starts, but the push the script runs is recorded without them,
    // so its destination would be checked in the wrong repository or config: refused instead. Only
    // `-c alias.NAME=...` pairs, which can't change a push's destination, are left out of this.
    if (work.pushes.length > pushesBefore && !onlyAliasOptions(globalArgs)) {
      return unreadAlias(work, 'a shell alias run with git options that change where it pushes');
    }
    return hit;
  }
  const expansion = splitAliasValue(value);
  if (expansion === null) return null; // git refuses an alias with an unclosed quote
  return classifySimpleCommand([...before, 'git', ...globalArgs, ...expansion, ...args], depth + 1, 'bash', work);
}
// gh flags that take a separate value, before or after `pr`.
const GH_VALUE_OPTS = new Set(['-R', '--repo', '--hostname']);
// gh's own top-level commands and help topics (`gh help`, gh 2.x), with the short names gh builds into
// them (`ext`, `extensions`, `cs`, `at`). Any other word after `gh` may be an alias or an extension,
// which can stand for `gh api` or `gh pr merge`; `co` is left out because it is a configurable alias
// (`gh alias set co ... --clobber` can redefine it), not one of gh's commands.
const GH_COMMANDS = new Set(['accessibility', 'actions', 'agent-task', 'alias', 'api', 'at', 'attestation', 'auth', 'browse',
  'cache', 'codespace', 'cs', 'ext', 'extensions', 'completion', 'config', 'copilot', 'environment', 'exit-codes', 'extension', 'formatting',
  'gist', 'gpg-key', 'help', 'issue', 'label', 'mintty', 'org', 'pr', 'preview', 'project', 'reference', 'release',
  'repo', 'ruleset', 'run', 'search', 'secret', 'ssh-key', 'status', 'variable', 'version', 'workflow']);
// The hit for a gh alias or extension (a subcommand that isn't gh's own): refused under every login (decide).
const OPAQUE_GH_HIT = 'gh alias or extension';
const SEPARATORS = new Set([';', '&', '|', '\n', '\r', '(', ')']);

// Heredocs (`cat <<'EOF'` ... `EOF`): their bodies are data, not commands, and may hold unbalanced
// quotes (a commit message's "don't"), so their text is never parsed as commands. With an unquoted
// delimiter (`<<EOF`), bash still runs the body's `$(...)` and backticks, so those are checked.
// readHeredoc: at `<<` (index i), returns { delim, stripTabs, quoted, end } or null. `end` is the
// index just after the delimiter word; `quoted` is true when any part of it was quoted or escaped.
function readHeredoc(s, i) {
  if (s[i] !== '<' || s[i + 1] !== '<' || s[i + 2] === '<') return null;
  let j = i + 2;
  const stripTabs = s[j] === '-';
  if (stripTabs) j++;
  while (s[j] === ' ' || s[j] === '\t') j++;
  let delim = '';
  let quoted = false;
  while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
    const c = s[j];
    if (c === "'" || c === '"') {
      const close = s.indexOf(c, j + 1);
      if (close === -1) return null;
      delim += s.slice(j + 1, close);
      quoted = true;
      j = close + 1;
      continue;
    }
    if (c === '\\') { delim += s[j + 1] || ''; quoted = true; j += 2; continue; }
    delim += c;
    j++;
  }
  return delim ? { delim, stripTabs, quoted, end: j } : null;
}

// skipHeredocBodies: `nl` is the index of the newline that ends the heredocs' command line. Returns
// the index of the newline after the last closing delimiter line. A delimiter that never appears
// (or a `<<` that was really an arithmetic shift, `(( x << 3 ))`) marks ctx.unbalanced, so the
// caller's plain text scan still sees whatever followed. `onBody(text)` is called with the body of
// each heredoc whose delimiter was unquoted, so its substitutions can be checked.
function skipHeredocBodies(s, nl, pending, ctx, onBody) {
  let end = nl;
  for (const h of pending) {
    const bodyStart = end + 1;
    let pos = bodyStart;
    let found = false;
    while (pos <= s.length) {
      const next = s.indexOf('\n', pos);
      const lineEnd = next === -1 ? s.length : next;
      charge(ctx.work, lineEnd - pos + 1);
      let line = s.slice(pos, lineEnd).replace(/\r$/, '');
      if (h.stripTabs) line = line.replace(/^\t+/, '');
      if (line === h.delim) {
        if (!h.quoted && onBody) onBody(s.slice(bodyStart, pos));
        end = lineEnd;
        found = true;
        break;
      }
      if (next === -1) break;
      pos = next + 1;
    }
    if (!found) { if (ctx) ctx.unbalanced = true; return s.length; }
  }
  return end;
}

// The command substitutions bash runs inside an unquoted heredoc body: `$(...)` and backticks.
// Everything else in the body, quotes included, is literal text.
function bodySubstitutions(body, ctx) {
  charge(ctx.work, body.length);
  const found = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\') { i++; continue; }
    if (c === '$' && body[i + 1] === '(') {
      const close = matchParen(body, i + 2, ctx);
      found.push(body.slice(i + 2, close));
      i = close;
    } else if (c === '`') {
      const close = body.indexOf('`', i + 1);
      if (close === -1) { if (ctx) ctx.unbalanced = true; found.push(body.slice(i + 1)); break; }
      found.push(body.slice(i + 1, close));
      i = close;
    }
  }
  return found;
}

// Find the index of the `)` closing a `$(` that starts at `open` (the index after `$(`).
// Returns s.length, and marks ctx.unbalanced, if there is none.
function matchParen(s, open, ctx) {
  let depth = 1;
  let quote = null;
  let pending = [];
  let nextCharge = open;
  for (let i = open; i < s.length; i++) {
    if (i >= nextCharge) { charge(ctx.work, 256); nextCharge = i + 256; }
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '\\') { i++; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '<') {
      if (s[i + 1] === '<' && s[i + 2] === '<') { i += 2; continue; } // here-string, not a heredoc
      const h = readHeredoc(s, i);
      if (h) { pending.push(h); i = h.end - 1; continue; }
    }
    if (c === '\n' && pending.length) {
      const p = skipHeredocBodies(s, i, pending, ctx);
      pending = [];
      i = p - 1;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  if (ctx) ctx.unbalanced = true;
  return s.length;
}

// True when a `${...}` in the text holds a quote, a backtick, a `$(` or a `$[` before its closing
// `}`, or never closes (issue #840). Bash reads the quotes inside a `${...}` by rules of their own (within double
// quotes they pair up inside the braces, and some operators take single quotes as quotes), which
// the splitter below doesn't follow, so it could end a string where bash doesn't. Such a script
// gets the text scan too (scanCommand marks it unbalanced). The walk is one linear pass over the
// whole text in every quoting context, so it may also flag text bash reads as data: that only adds
// the text scan, never removes a check. A backslash escapes the next character, as bash's does.
function bracedExpansionHoldsQuote(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '$' && s[i + 1] === '{') { depth++; i++; continue; }
    if (depth === 0) continue;
    if (c === '}') depth--;
    else if (c === '"' || c === "'" || c === '`') return true;
    // Bash reads a `$(...)` or `$[...]` inside the braces as a nested unit, so a `}` in it doesn't
    // close them; rather than follow that, such a `${...}` is flagged too.
    else if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '[')) return true;
  }
  return depth > 0;
}

// Split a shell command line into simple commands (arrays of words). Quote-aware, so text inside
// quotes (a commit message, an echo) is never mistaken for a command; command substitutions
// (`$(...)`, backticks) are split out as commands of their own, since the shell runs them.
// ctx.unbalanced is set when a quote, `$(` or backtick never closes, or a heredoc delimiter never
// appears (scanCommand also sets it for a `${...}` that holds a quote, bracedExpansionHoldsQuote); the caller then falls back to a plain text scan, so a parsing gap can't hide a guarded
// command.
function splitCommands(input, depth = 0, ctx = scanContext()) {
  const commands = [];
  if (typeof input !== 'string') return commands;
  if (depth > MAX_DEPTH) { ctx.unbalanced = true; return commands; }
  charge(ctx.work, input.length + 1);
  let pending = []; // heredocs whose bodies start after the next newline
  let words = [];
  let word = null; // null = no word started
  // The next word is a redirection's target (`> out.log`, `2>&1`, `<<< "$x"`): a file name, a file
  // descriptor or data, never an argument of the command (a push's destination included).
  let dropNext = false;
  const endWord = () => {
    if (word === null) return;
    if (dropNext) dropNext = false;
    else words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    dropNext = false;
    if (words.length) { ctx.work.depths.set(words, depth); commands.push(words); }
    words = [];
  };
  // At a redirection operator (index at): a file descriptor number written right before it (`2>`) is
  // part of the operator. Returns the index of the operator's last character.
  const redirect = (at) => {
    if (word !== null && /^\d+$/.test(word)) word = null;
    else endWord();
    let j = at;
    if (s[j] === '&') j++; // &> and &>>
    const op = s[j++];
    if (op === '>' && (s[j] === '>' || s[j] === '|' || s[j] === '&')) j++; // >> >| >&
    else if (op === '<' && (s[j] === '>' || s[j] === '&')) j++; // <> <&
    dropNext = true;
    return j - 1;
  };
  const sub = (text) => { for (const c of splitCommands(text, depth + 1, ctx)) commands.push(c); };

  const s = input;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] === '\n') { i++; continue; } // line continuation
      word = (word || '') + (s[i + 1] || '');
      i++;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) ctx.unbalanced = true;
      const stop = end === -1 ? s.length : end;
      word = (word || '') + s.slice(i + 1, stop);
      i = stop;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        // Inside double quotes a backslash escapes only these (so `"C:\Program Files\..."` keeps
        // its backslashes, as bash does).
        if (s[j] === '\\' && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1])) { text += s[j + 1]; j++; continue; }
        if (s[j] === '$' && s[j + 1] === '(') {
          const close = matchParen(s, j + 2, ctx);
          sub(s.slice(j + 2, close));
          text += '$()'; // kept as a marker, as outside quotes, so a word built from it reads as unread
          j = close;
          continue;
        }
        if (s[j] === '`') {
          const close = s.indexOf('`', j + 1);
          if (close === -1) ctx.unbalanced = true;
          const stop = close === -1 ? s.length : close;
          sub(s.slice(j + 1, stop));
          text += '``';
          j = stop;
          continue;
        }
        text += s[j];
      }
      if (j >= s.length) ctx.unbalanced = true;
      word = (word || '') + text;
      i = j;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      const close = matchParen(s, i + 2, ctx);
      sub(s.slice(i + 2, close));
      word = (word || '') + '$()';
      i = close;
      continue;
    }
    if (c === '`') {
      const close = s.indexOf('`', i + 1);
      if (close === -1) ctx.unbalanced = true;
      const stop = close === -1 ? s.length : close;
      sub(s.slice(i + 1, stop));
      word = (word || '') + '``';
      i = stop;
      continue;
    }
    if (c === '#' && word === null) { // comment to end of line
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '\n' && pending.length) { // skip the heredoc bodies that start on the next line
      endCommand();
      const p = skipHeredocBodies(s, i, pending, ctx, (body) => {
        for (const text of bodySubstitutions(body, ctx)) sub(text);
      });
      pending = [];
      i = p - 1;
      continue;
    }
    if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>')) {
      if (c === '<' && s[i + 1] === '<') {
        if (s[i + 2] === '<') { endWord(); dropNext = true; i += 2; continue; } // here-string: its word is data
        const h = readHeredoc(s, i);
        if (h) { endWord(); pending.push(h); i = h.end - 1; continue; }
      }
      if (c !== '&' && s[i + 1] === '(') { endWord(); continue; } // process substitution: `(` splits it out
      i = redirect(i);
      continue;
    }
    if (SEPARATORS.has(c)) { endCommand(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    word = (word || '') + c;
  }
  endCommand();
  return commands;
}

// ---------------------------------------------------------------------------------------------
// PowerShell (Claude Code's PowerShell tool, and `pwsh -Command` scripts)
//
// PowerShell's syntax is not Bash's, so its commands get their own splitter, with the same output:
// simple commands as arrays of words, with every nested command (a `$(...)`, `@(...)` or `(...)`
// group, a `{ ... }` script block) split out as a command of its own. The differences that matter:
// the backtick is the escape and line-continuation character (not command substitution); `'...'`
// doubles a quote to escape it; `"..."` runs its `$(...)` groups; `@'...'@` and `@"..."@` are
// here-strings (data; the `@"` kind still runs its `$(...)`); `#` and `<# ... #>` are comments; `&`
// is also the call operator (`& gh pr create`), which splitting on `&` handles; `{ }` script blocks
// run their contents (`if (...) { git push }`, `& { ... }`, `ForEach-Object { ... }`), so their
// contents are always checked; and PowerShell takes the typographic quotes as quotes too.
// Language reference: about_Quoting_Rules, about_Special_Characters, about_Parsing, about_Comments
// (learn.microsoft.com, PowerShell 7). Anything it can't close falls back to the text scan below.

const PS_SINGLE = "'‘’‚‛";
const PS_DOUBLE = '"“”„';
const PS_SEPARATORS = new Set([';', '&', '|', '\n', '{', '}', ')']);
const normalizePowerShellLineEndings = (text) => text.replace(/\r\n?/g, '\n');
// Separates the elements of an array argument (`'pr', 'merge'`) inside one word. PowerShell passes
// each element to a native program as an argument of its own, so classifySimpleCommand splits on it.
const PS_ARRAY_SEP = '\u001F';
const flattenArrays = (words) => words.flatMap((w) => (w.includes(PS_ARRAY_SEP) ? w.split(PS_ARRAY_SEP).filter(Boolean) : [w]));
// True when `ch` is one character of `chars` (a bare `includes` would also accept '' or undefined).
const isOneOf = (chars, ch) => typeof ch === 'string' && ch.length === 1 && chars.includes(ch);

// At a quote (index i), returns the index of its closing quote; a doubled quote is an escaped one.
// In a double-quoted string the backtick escapes the next character and `$(...)` runs (onSub gets
// its text). Returns s.length, and marks ctx.unbalanced, if the string never closes.
function psStringEnd(s, i, ctx, onSub) {
  const single = isOneOf(PS_SINGLE, s[i]);
  const quotes = single ? PS_SINGLE : PS_DOUBLE;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (!single && c === '`') { j++; continue; }
    if (!single && c === '$' && s[j + 1] === '(') {
      const close = psParenEnd(s, j + 2, ctx);
      if (onSub) onSub(s.slice(j + 2, close));
      j = close;
      continue;
    }
    if (isOneOf(quotes, c)) {
      if (isOneOf(quotes, s[j + 1])) { j++; continue; }
      return j;
    }
  }
  ctx.unbalanced = true;
  return s.length;
}

// At `@` followed by a quote and the end of the line (index i), returns { body, end, expandable }
// for a here-string, where `end` is the index of the closing `@`; null if this is not a here-string.
// The closing quote and `@` must start a line, as in PowerShell (about_Quoting_Rules): an indented
// one is body text. An indented one still marks ctx.unbalanced, so the text scan also runs in case
// a PowerShell version reads it differently. A here-string that never closes marks ctx.unbalanced.
function psHereString(s, i, ctx) {
  if (s[i] !== '@' || !isOneOf(PS_SINGLE + PS_DOUBLE, s[i + 1])) return null;
  const m = /^[ \t]*\n/.exec(s.slice(i + 2));
  if (!m) return null;
  const expandable = isOneOf(PS_DOUBLE, s[i + 1]);
  const quotes = expandable ? PS_DOUBLE : PS_SINGLE;
  const bodyStart = i + 2 + m[0].length;
  let pos = bodyStart;
  for (;;) {
    const lineStart = pos;
    if (isOneOf(quotes, s[lineStart]) && s[lineStart + 1] === '@') {
      const body = s.slice(bodyStart, Math.max(bodyStart, lineStart - 1));
      return { body, end: lineStart + 1, expandable };
    }
    let k = lineStart;
    while (s[k] === ' ' || s[k] === '\t') k++;
    if (k > lineStart && isOneOf(quotes, s[k]) && s[k + 1] === '@') ctx.unbalanced = true;
    const next = s.indexOf('\n', pos);
    charge(ctx.work, (next === -1 ? s.length : next + 1) - pos);
    if (next === -1) break;
    pos = next + 1;
  }
  ctx.unbalanced = true;
  return { body: s.slice(bodyStart), end: s.length, expandable };
}

// The `$(...)` groups an expandable here-string body runs (a backtick escapes the `$`).
function psBodySubstitutions(body, ctx) {
  charge(ctx.work, body.length);
  const found = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '`') { i++; continue; }
    if (body[i] === '$' && body[i + 1] === '(') {
      const close = psParenEnd(body, i + 2, ctx);
      found.push(body.slice(i + 2, close));
      i = close;
    }
  }
  return found;
}

// Index of the `)` that closes a group whose text starts at `open` (just after the `(`), skipping
// strings, here-strings, comments and escapes. Returns s.length, and marks ctx.unbalanced, if none.
// Groups nested in strings recurse (`"$("$(...)")"`), so past PS_MAX_NEST levels it gives up the same
// way (the text scan then runs) instead of running out of stack, which would refuse the call with an internal error.
const PS_MAX_NEST = 64;
function psParenEnd(s, open, ctx) {
  ctx.nest = (ctx.nest || 0) + 1;
  try {
    if (ctx.nest > PS_MAX_NEST) { ctx.unbalanced = true; return s.length; }
    return psParenEndInner(s, open, ctx);
  } finally {
    ctx.nest--;
  }
}
function psParenEndInner(s, open, ctx) {
  let depth = 1;
  let nextCharge = open;
  for (let i = open; i < s.length; i++) {
    if (i >= nextCharge) { charge(ctx.work, 256); nextCharge = i + 256; }
    const c = s[i];
    if (c === '`') { i++; continue; }
    if (isOneOf(PS_SINGLE + PS_DOUBLE, c)) { i = psStringEnd(s, i, ctx); continue; }
    if (c === '@') {
      const h = psHereString(s, i, ctx);
      if (h) { i = h.end; continue; }
    }
    if (c === '<' && s[i + 1] === '#') {
      const close = s.indexOf('#>', i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    if (c === '#' && (i === open || /[\s;(|&{]/.test(s[i - 1]))) {
      const nl = s.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  ctx.unbalanced = true;
  return s.length;
}

// Split a PowerShell script into simple commands (arrays of words), like splitCommands does for Bash.
// A group in argument position (`-ArgumentList @('pr','create')`, `& 'gh' @('pr','merge')`) also stays
// in its word, so Start-Process, Invoke-Expression and the program it is passed to can read it: as the
// group's one word when it holds a single value (an array's elements kept apart by PS_ARRAY_SEP, so a
// native program gets them as separate arguments), else as raw text. Its commands are checked either way.
// An array of strings is read as a command wherever it appears (`Write-Output @('gh', 'pr', 'merge')`
// included): the splitter doesn't try to tell a printed value from a run one (fails closed).
function splitPowerShell(input, depth = 0, ctx = scanContext()) {
  const commands = [];
  if (typeof input !== 'string') return commands;
  if (depth > MAX_DEPTH) { ctx.unbalanced = true; return commands; }
  if (!ctx.work) ctx.work = scanWork(); // a caller's plain { unbalanced } context gets its own budget
  charge(ctx.work, input.length + 1);
  // #315: the splitter and its helpers use LF throughout, so CRLF scripts split like LF ones.
  input = normalizePowerShellLineEndings(input);
  let words = [];
  let word = null;
  let pipeInput = null;
  let startsWithLiteral = false;
  let dropNext = false; // the next word is a redirection's file (`> out.txt`, `2> $null`), not an argument
  const endWord = () => {
    if (word === null) return;
    if (dropNext) dropNext = false;
    else words.push(word);
    word = null;
  };
  const endCommand = (separator) => {
    endWord();
    dropNext = false;
    if (words.length) {
      ctx.work.depths.set(words, depth);
      if (pipeInput !== null) ctx.work.pipelineInputs.set(words, pipeInput);
      commands.push(words);
    }
    if (separator === '|' && words.length === 1 && startsWithLiteral) pipeInput = words[0];
    else if (separator === '|' && words.length === 2 && /^write-output$/i.test(words[0])) pipeInput = words[1];
    else if (words.length || separator !== '\n') pipeInput = null;
    startsWithLiteral = false;
    words = [];
  };
  const split = (text) => splitPowerShell(text, depth + 1, ctx);
  const sub = (text) => { for (const c of split(text)) commands.push(c); };

  const s = input;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '`') { // escape; a backtick at the end of a line continues the command
      if (s[i + 1] === '\n') { i++; continue; }
      word = (word || '') + (s[i + 1] || '');
      i++;
      continue;
    }
    if (isOneOf(PS_SINGLE, c)) {
      if (!words.length && word === null) startsWithLiteral = true;
      const end = psStringEnd(s, i, ctx);
      word = (word || '') + s.slice(i + 1, end).replace(/['‘’‚‛]{2}/g, "'");
      i = end;
      continue;
    }
    if (isOneOf(PS_DOUBLE, c)) {
      if (!words.length && word === null) startsWithLiteral = true;
      const end = psStringEnd(s, i, ctx, sub);
      let value = s.slice(i + 1, end);
      const firstSub = value.indexOf('$(');
      const lastClose = value.lastIndexOf(')');
      if (firstSub !== -1 && lastClose > firstSub) value = value.slice(0, firstSub) + '$()' + value.slice(lastClose + 1);
      word = (word || '') + value
        .replace(/`([^])/g, '$1')
        .replace(/["“”„]{2}/g, '"');
      i = end;
      continue;
    }
    if (c === '@') {
      const h = psHereString(s, i, ctx);
      if (h) {
        if (!words.length && word === null) startsWithLiteral = true;
        if (h.expandable) for (const text of psBodySubstitutions(h.body, ctx)) sub(text);
        word = (word || '') + h.body;
        i = h.end;
        continue;
      }
    }
    if (c === '(' || ((c === '$' || c === '@') && s[i + 1] === '(')) {
      const open = c === '(' ? i + 1 : i + 2;
      const close = psParenEnd(s, open, ctx);
      const inner = s.slice(open, close);
      const innerCommands = split(inner);
      for (const cmd of innerCommands) commands.push(cmd);
      if (word !== null || words.length) { // an argument: keep its value, or else its text
        const single = innerCommands.length === 1 && innerCommands[0].length === 1;
        word = (word || '') + (single ? innerCommands[0][0] : inner);
      }
      i = close;
      continue;
    }
    if (c === '$' && s[i + 1] === '{') { // ${name} is a variable, not a script block
      const close = s.indexOf('}', i + 2);
      if (close === -1) { ctx.unbalanced = true; break; }
      word = (word || '') + s.slice(i, close + 1);
      i = close;
      continue;
    }
    if (c === '<' && s[i + 1] === '#') { // block comment
      endWord();
      const close = s.indexOf('#>', i + 2);
      if (close === -1) { ctx.unbalanced = true; break; }
      i = close + 1;
      continue;
    }
    if (c === '#' && word === null) { // comment to end of line
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
      continue;
    }
    if (c === ',') {
      // `'pr', 'merge', '5'` is one array argument, even across spaces, lines and comments; its
      // elements are kept apart by PS_ARRAY_SEP. After a bare parameter name (`-ArgumentList ,'x'`,
      // not `-ArgumentList:'x' , 'y'`, whose value is attached) or with nothing before it, the comma
      // is the unary array operator and starts a new argument.
      if (word !== null) word += PS_ARRAY_SEP;
      else if (words.length && !/^-[A-Za-z][^:]*$/.test(words[words.length - 1])) word = words.pop() + PS_ARRAY_SEP;
      else word = PS_ARRAY_SEP;
      for (;;) { // skip spaces, line breaks, backtick line continuations and comments after it
        const j = i + 1;
        const ws = /^(?:\s+|`\n)/.exec(s.slice(j, j + 66));
        if (ws) { i += ws[0].length; continue; }
        if (s[j] === '#') { const nl = s.indexOf('\n', j); i = (nl === -1 ? s.length : nl) - 1; continue; }
        if (s[j] === '<' && s[j + 1] === '#') {
          const close = s.indexOf('#>', j + 2);
          if (close === -1) { ctx.unbalanced = true; i = s.length - 1; break; }
          i = close + 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (PS_SEPARATORS.has(c)) { endCommand(c); continue; }
    if (c === ' ' || c === '\t') {
      if (word === '--%') { // stop-parsing token: the rest of the line goes to the program as is
        endWord();
        let end = i;
        while (end < s.length && s[end] !== '\n' && s[end] !== '|') end++;
        for (const w of s.slice(i, end).split(/\s+/)) if (w) words.push(w.replace(/"/g, ''));
        i = end - 1;
        continue;
      }
      endWord();
      continue;
    }
    if (c === '>') { // redirection (about_Redirection): `>`, `>>`, `2>`, `*>`, and `2>&1`, which has no file
      if (word !== null && /^[1-6*]$/.test(word)) word = null;
      else endWord();
      let j = i + 1;
      if (s[j] === '>') j++;
      if (s[j] === '&' && /^[1-6]$/.test(s[j + 1] || '')) { i = j + 1; continue; }
      dropNext = true;
      i = j - 1;
      continue;
    }
    if (c === '<') { endWord(); continue; }
    word = (word || '') + c;
  }
  endCommand();
  return commands;
}

// PowerShell statement keywords that take a pipeline: the command is what follows them.
const PS_STATEMENT_KEYWORDS = new Set(['return', 'throw', 'exit']);
// PowerShell assignment operators (`$x = gh pr create`): the command is what comes after.
const PS_VARIABLE = /^(?:\[[^\]]*\])*\$/;
const PS_ASSIGN = /^(?:[-+*/%]|\?\?)?=(?!=)([^]*)$/;
// Common parameters accepted by Invoke-Expression in addition to its Command parameter.
const IEX_VALUE_OPTS = new Set(['erroraction', 'ea', 'warningaction', 'wa', 'informationaction', 'infa',
  'progressaction', 'proga', 'errorvariable', 'ev', 'warningvariable', 'wv', 'informationvariable',
  'iv', 'outvariable', 'ov', 'outbuffer', 'ob', 'pipelinevariable', 'pv']);
// Start-Process's switch parameters (no value); every other named parameter takes one.
const START_SWITCHES = ['wait', 'nonewwindow', 'passthru', 'usenewenvironment', 'loaduserprofile', 'whatif', 'confirm'];

// `Start-Process gh -ArgumentList 'pr create'` (or `-FilePath`, positional, `-Args`, `'pr','create'`,
// `@('pr', 'create')`): the program and its arguments as one simple command's words, or null.
function startProcessWords(args) {
  let file = null;
  let list = null;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^-[A-Za-z]/.test(a)) {
      const colon = a.indexOf(':');
      const name = (colon === -1 ? a.slice(1) : a.slice(1, colon)).toLowerCase();
      const isSwitch = START_SWITCHES.some((sw) => sw.startsWith(name));
      let value = colon === -1 ? undefined : a.slice(colon + 1);
      if (!value && !isSwitch) value = args[++i];
      if (['filepath', 'path', 'pspath'].some((p) => p.startsWith(name))) file = value;
      else if (['argumentlist', 'args'].some((p) => p.startsWith(name))) list = value;
      continue;
    }
    positional.push(a);
  }
  if (file == null) file = positional.shift();
  if (list == null) list = positional.shift();
  if (file == null) return null;
  // Start-Process joins its argument list into a native argument string. Double quotes in that
  // string keep a shell's script together as one argument. PowerShell array elements join with spaces.
  return [file, ...nativeArguments(list || '')];
}

function nativeArguments(line) {
  const words = [];
  let value = null;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (!quoted && /[\s\u001F]/.test(c)) {
      if (value !== null) words.push(value);
      value = null;
      continue;
    }
    value ??= '';
    if (c === '\\') {
      let end = i + 1;
      while (line[end] === '\\') end++;
      const count = end - i;
      if (line[end] === '"') {
        value += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) { value += '"'; end++; }
      } else value += '\\'.repeat(count);
      i = end - 1;
    } else if (c === '"') quoted = !quoted;
    else value += c === PS_ARRAY_SEP ? ' ' : c;
  }
  if (value !== null) words.push(value);
  return words;
}

function expressionScript(args, pipeline) {
  for (let i = 0; i < args.length; i++) {
    const m = /^-([a-z]+)(?::([^]*))?$/i.exec(args[i]);
    if (!m) return flattenArrays(args.slice(i)).join(' ');
    const name = m[1].toLowerCase();
    if ('command'.startsWith(name)) return m[2] || flattenArrays(args.slice(i + 1)).join(' ');
    if (m[2] === undefined && IEX_VALUE_OPTS.has(name)) i++;
  }
  return pipeline || '';
}

// The PowerShell-only forms of a simple command: drops a leading `.` (dot-source) and assignments,
// and reads Invoke-Expression, Start-Process and `cmd /c`. Returns { words } to classify as usual,
// or { hit } when the command was one of the forms that run another command.
function powerShellForms(words, depth, work) {
  let i = 0;
  let attached = '';
  for (; i < words.length; i++) {
    if (words[i] === '.') continue;
    // `return git push`, `throw gh pr merge 5`, `exit git push`: these keywords take a pipeline, so
    // the command starts after them. They are dropped here, like `.`, so each statement is still
    // classified once: classifying it a second time from a later word (review run 8) doubled the
    // nested work at every level of `pwsh -c` or iex and could run the hook past its timeout.
    if (PS_STATEMENT_KEYWORDS.has(words[i].toLowerCase())) continue;
    if (PS_VARIABLE.test(words[i])) {
      const assignment = /^[^=]*=(?!=)([^]*)$/.exec(words[i]);
      const separate = assignment ? null : PS_ASSIGN.exec(words[i + 1] || '');
      if (assignment || separate) {
        if (separate) i++;
        attached = (assignment || separate)[1];
        if (!attached) continue;
        i++;
      }
    }
    break;
  }
  const w = attached ? [attached, ...words.slice(i)] : words.slice(i);
  if (!w.length) return { words: w };
  const prog = programName(w[0]);
  const rest = w.slice(1);
  if (prog === 'invoke-expression' || prog === 'iex') {
    const script = expressionScript(rest, work.pipelineInputs.get(words));
    return { hit: script ? scanCommand(script, depth + 1, 'ps', work) : null };
  }
  if (prog === 'start-process' || prog === 'saps' || prog === 'start') {
    const sp = startProcessWords(rest);
    return { hit: sp ? classifySimpleCommand(sp, depth + 1, 'ps', work) : null };
  }
  if (prog === 'cmd') {
    const k = rest.findIndex((a) => /^\/[ck]/i.test(a));
    if (k === -1) return { hit: null };
    const script = [rest[k].slice(2), ...flattenArrays(rest.slice(k + 1))].join(' ').trimStart();
    return { hit: script ? scanCommand(script, depth + 1, 'bash', work) : null };
  }
  return { words: w };
}

function programName(word) {
  return path.basename(String(word).replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
}

function skipOptions(words, start, valueOpts) {
  let i = start;
  while (i < words.length && words[i].startsWith('-')) {
    i += valueOpts.has(words[i]) ? 2 : 1;
  }
  return i;
}

// gh api: flags that take a separate value, and the ones that attach a request body (which makes
// gh POST when no method is given).
const API_VALUE_OPTS = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview', '--input']);
const API_BODY_OPTS = new Set(['-f', '--raw-field', '-F', '--field', '--input']);
const GRAPHQL_MUTATIONS = ['mergePullRequest', 'mergeBranch', 'enqueuePullRequest', 'enablePullRequestAutoMerge',
  'addPullRequestReview', 'submitPullRequestReview', 'dismissPullRequestReview'];
const GRAPHQL_REVIEW_MERGE = new RegExp(`\\b(?:${GRAPHQL_MUTATIONS.join('|')})\\b`);

// A repository's branch and file addresses (REST): a write to one moves a branch or commits to it, as a
// push does. `git/refs` (create, update or delete a ref), `contents/<path>` (create, update or delete a
// file), `branches/<name>/...` (rename, protection and the like) and `merge-upstream` (sync a fork's
// branch), after `repos/OWNER/REPO/` or `repositories/ID/`. The git object routes (`git/blobs`,
// `git/trees`, `git/commits`, `git/tags`) only create objects and move no branch, so they are left alone.
const API_REPO_PREFIX = /^(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+)\//;
const API_BRANCH_KIND = /^(git\/refs(?:\/.*)?|contents(?:\/.*)?|branches\/.+|merge-upstream)$/;
// The same words anywhere in a route, for a route that isn't in the plain shape above.
const API_BRANCH_WORDS = /(^|\/)(git\/refs|refs|contents|branches|merge-upstream)(\/|$)/;
// A review or merge address (the always-blocked routes classifyGhApi checks).
const API_REVIEW_MERGE_ROUTE = /(^|\/)reviews(\/|$)|(^|\/)pulls\/[^/]*\/merge$|(^|\/)merges$|(^|\/)ccr\/auto_merge$/;
// A value the hook can't read: a shell variable or substitution, gh's `{branch}` placeholder (the
// current git branch) or a field read from a file (`-F ref=@file`).
const API_UNREAD_VALUE = /[$`{}]|^@/;
// A branch or file address anywhere in a command's text (for an endpoint held in a variable).
const API_BRANCH_TEXT = /\b(?:refs|contents|branches|merge-upstream)\b/i;
// `-F` turns these into JSON types (null, a boolean, a number), which GitHub may read as "no branch".
const API_TYPED_VALUE = /^(?:null|true|false|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;

// The route of an endpoint: host and leading slashes dropped, query and fragment cut, percent-decoded.
// null when it can't be decoded.
function apiRoute(endpoint) {
  const raw = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').split(/[?#]/)[0];
  try { return decodeURIComponent(raw); } catch { return null; }
}

// For a write: null when the endpoint is not a branch or file address; otherwise the branch it lands
// on, '' when that can't be read (refused, as an unread push is), or false for a tag ref (no branch).
function apiWriteBranch(endpoint, fields, input) {
  const dynamic = /[$`]/.test(endpoint);
  const decoded = apiRoute(endpoint);
  if (decoded === null) return '';
  const route = decoded.replace(/\/+$/, '');
  const lower = route.toLowerCase();
  if (dynamic) {
    if (API_BRANCH_WORDS.test(lower)) return '';
    // A review or merge address after the variable (`"$R/pulls/5/merge"`): 'dynamic', so the always-blocked
    // review and merge checks below refuse it under every login with their own message.
    const literal = lower.replace(/[$`][^/]*/g, '');
    if (API_REVIEW_MERGE_ROUTE.test(literal)) return 'dynamic';
    // Any other write whose endpoint holds a variable is unread, whatever its literal part names: a variable
    // can hold `.../contents/x?` ahead of a literal `/issues`, so `"$R/issues/5/comments"` is refused too.
    return '';
  }
  const prefix = API_REPO_PREFIX.exec(route);
  const rest = prefix ? route.slice(prefix[0].length) : null;
  const kindMatch = rest !== null && API_BRANCH_KIND.exec(rest.toLowerCase());
  // Not the plain shape (an empty or dot segment, another spelling) but naming these words: unread.
  if (!kindMatch) return API_BRANCH_WORDS.test(lower) ? '' : null;
  // Empty or dot segments, a query string (a second place to name the branch), or a placeholder or
  // variable after the repository: unread.
  if (/(^|\/)\.{0,2}(\/|$)/.test(rest) || /[?#]/.test(endpoint) || /[{}]/.test(rest)) return '';
  const field = (key) => {
    if (input) return ''; // with --input, gh sends -f and -F as the query; the body comes from the file
    if (!Object.hasOwn(fields, key)) return undefined;
    const f = fields[key];
    if (f.count > 1 || API_UNREAD_VALUE.test(f.value) || (f.typed && API_TYPED_VALUE.test(f.value))) return '';
    return f.value;
  };
  const named = (ref) => {
    if (ref === undefined || ref === '') return '';
    const r = ref.replace(/^refs\//, '');
    if (r.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return '';
    if (r.startsWith('tags/')) return false;
    return r.replace(/^heads\//, '');
  };
  const kind = kindMatch[1].toLowerCase();
  if (kind.startsWith('git/refs')) {
    const ref = rest.slice('git/refs'.length).replace(/^\//, '');
    return ref ? named(ref) : named(field('ref'));
  }
  if (kind.startsWith('branches/')) return rest.slice('branches/'.length).split('/')[0] || '';
  // contents/<path> with no branch field writes the default branch, which is main.
  if (kind.startsWith('contents')) { const b = field('branch'); return b === undefined ? 'main' : named(b); }
  return named(field('branch')); // merge-upstream: the branch field is required
}

// The arguments after `gh api`: 'gh api review' or 'gh api merge' for a write to a review or merge
// endpoint, 'gh api push' for a write to a branch or file address (recorded in work.apiPushes for
// decide), else null. A GET with no body, and any other endpoint, is left alone.
function classifyGhApi(args, work, opaque = false) {
  let method = null;
  const positional = [];
  let body = false;
  let input = false; // a --input body: its fields can't be read
  let endpoint = null;
  const fields = {};
  const field = (value, typed) => {
    const v = String(value ?? '');
    const eq = v.indexOf('=');
    if (eq <= 0) return;
    const key = v.slice(0, eq);
    const prev = fields[key];
    fields[key] = { value: v.slice(eq + 1), typed, count: (prev ? prev.count : 0) + 1 };
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq === -1 ? a : a.slice(0, eq);
      const value = eq === -1 ? args[i + 1] : a.slice(eq + 1);
      if (name === '--method') method = value;
      if (API_BODY_OPTS.has(name)) body = true;
      if (name === '--input') input = true;
      else if (API_BODY_OPTS.has(name)) field(value, name === '--field');
      if (eq === -1 && API_VALUE_OPTS.has(name)) i++;
    } else if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const flag = `-${a[j]}`;
        if (!API_VALUE_OPTS.has(flag)) continue;
        const value = j + 1 === a.length ? args[++i] : a.slice(j + 1).replace(/^=/, '');
        if (flag === '-X') method = value;
        if (API_BODY_OPTS.has(flag)) { body = true; field(value, flag === '-F'); }
        break; // the first value-taking short flag consumes the rest of the group
      }
    } else {
      positional.push(a);
      if (endpoint === null) endpoint = a;
    }
  }
  if (endpoint === null) return null;
  // Opaque (a gh subcommand the hook can't read, or not gh's own): each word may be the endpoint, and
  // the method may come from the alias, so it counts as unread; the first hit wins.
  if (opaque) {
    for (const candidate of positional) {
      const hit = classifyGhApiEndpoint(candidate, '$', fields, input, args, work, true);
      if (hit) return hit;
    }
    return null;
  }
  const verb = (method ? String(method) : body ? 'POST' : 'GET').toUpperCase();
  return classifyGhApiEndpoint(endpoint, verb, fields, input, args, work, false);
}

// One endpoint of a gh api call, with its verb: the review and merge check, then the branch check.
// `opaque`: a branch or file address is recorded as unread, whatever branch it names.
function classifyGhApiEndpoint(endpoint, verb, fields, input, args, work, opaque) {
  const route = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  // The review and merge check runs first, so a branch or file address that also spells a review or
  // merge route is still refused under every login. A method the hook can't read (a variable) counts as
  // POST or PUT here, and the route is also read with its variables and substitutions taken out, so a
  // variable after the last word (`.../merge$X`) is still read as a merge.
  const reviewMerge = apiReviewMergeHit(verb, route, args);
  if (reviewMerge) {
    if (work && /[$`]/.test(endpoint)) work.apiDynamicWrite = true;
    return reviewMerge;
  }
  // A branch or file write counts as a push: the login check, and main refused (decide). A method the
  // hook can't read (a variable) counts as a write.
  if (verb !== 'GET' && verb !== 'HEAD') {
    const branch = apiWriteBranch(endpoint, fields, input);
    // 'dynamic' (a review or merge route after a variable) that the check above didn't refuse is unread,
    // as any other write with a variable endpoint is: the exception is never wider than the block.
    if (branch !== null) {
      if (work) work.apiPushes.push({ branch: branch === 'dynamic' || opaque ? '' : branch, route: route.slice(0, 120) });
      return 'gh api push';
    }
  }
  return null;
}

// 'gh api review' or 'gh api merge' for a POST or PUT (or a method held in a variable) to a review or
// merge route, a GraphQL review or merge mutation included; else null.
function apiReviewMergeHit(verb, route, args) {
  const unreadVerb = /[$`]/.test(verb);
  if (verb !== 'POST' && verb !== 'PUT' && !unreadVerb) return null;
  if (route === 'graphql') {
    const m = GRAPHQL_REVIEW_MERGE.exec(args.join(' '));
    return m ? (/review/i.test(m[0]) ? 'gh api review' : 'gh api merge') : null;
  }
  const routes = [route];
  if (/[$`]/.test(route)) routes.push(route.replace(/\$\{[^}]*\}|\$\([^)]*\)|`[^`]*`|\$[a-z0-9_]*/gi, ''));
  for (const r of routes) {
    if (/(^|\/)reviews(\/|$)/.test(r)) return 'gh api review';
    if (/(^|\/)pulls\/[^/]*\/merge$/.test(r) || /(^|\/)merges$/.test(r) || /(^|\/)ccr\/auto_merge$/.test(r)) return 'gh api merge';
  }
  return null;
}

// What a simple command does, if it's one we guard: 'git push', 'gh pr create', 'gh pr ready',
// 'gh pr review', 'gh pr merge', 'gh api review', 'gh api merge'. `mode` is the shell that runs it:
// 'bash' (the Bash tool) or 'ps' (the PowerShell tool).
const ENV_VALUE_OPTS = new Set(['-u', '--unset', '-C', '--chdir', '-a', '--argv0', '-S', '--split-string']);
const XARGS_VALUE_OPTS = new Set(['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '--arg-file', '--delimiter',
  '--eof', '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--process-slot-var']);
const WSL_VALUE_OPTS = new Set(['-d', '--distribution', '-u', '--user', '--cd']);
// Commands that change the working directory (Bash, cmd and PowerShell, aliases included).
// `cd..`, `cd\` and `cd~` are PowerShell's built-in shortcut functions for a directory change.
const DIR_COMMANDS = new Set(['cd', 'cd..', 'cd\\', 'cd~', 'chdir', 'pushd', 'popd', 'set-location', 'sl',
  'push-location', 'pop-location']);
// Environment assignments on a push's own command that can't change which repository, config or
// remote git reads. Any other one (GIT_DIR, GIT_CONFIG_*, HOME and so on) makes decide refuse.
const SAFE_PUSH_ENV = /^(?:GIT_TRACE\w*|GIT_TERMINAL_PROMPT|GIT_PROGRESS_DELAY|GIT_REDACT_COOKIES|GIT_CURL_VERBOSE|GIT_SSH_COMMAND|GIT_SSH|GIT_ASKPASS|GH_\w+|LANG|LC_\w+)$/;

function wrappedCommand(words, start, valueOptions, onValue) {
  let i = start;
  for (; i < words.length; i++) {
    const word = words[i];
    if (word === '--') return i + 1;
    if (word === '-' && valueOptions === ENV_VALUE_OPTS) continue;
    if (!word.startsWith('-') || word === '-') break;
    if (word.startsWith('--')) {
      const eq = word.indexOf('=');
      const flag = eq < 0 ? word : word.slice(0, eq);
      if (valueOptions.has(flag)) {
        const value = eq < 0 ? words[++i] : word.slice(eq + 1);
        onValue?.(flag, value);
      }
    } else {
      // A value-taking flag can also appear last in a short option group.
      for (let j = 1; j < word.length; j++) {
        const flag = `-${word[j]}`;
        if (!valueOptions.has(flag)) continue;
        const value = j === word.length - 1 ? words[++i] : word.slice(j + 1);
        onValue?.(flag, value);
        break;
      }
    }
  }
  return i;
}

function classifySimpleCommand(words, depth, mode, work) {
  if (depth > MAX_DEPTH) throw new ScanLimit('the command exceeded the supported shell nesting depth');
  charge(work, words.length + 1);
  if (mode === 'ps') {
    const f = powerShellForms(words, depth, work);
    if (!f.words) return f.hit;
    words = flattenArrays(f.words);
  }
  let i = 0;
  const assigned = [];
  // Leading `VAR=value` assignments, wrappers like sudo, and `env [-opts] [VAR=value]`.
  for (;;) {
    if (i >= words.length) return null;
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { assigned.push(w.slice(0, w.indexOf('='))); i++; continue; }
    if (PREFIX_WORDS.has(w)) { i++; continue; }
    const prog = programName(w);
    if (prog === 'env' || prog === 'xargs') {
      let splitString;
      i = wrappedCommand(words, i + 1, prog === 'env' ? ENV_VALUE_OPTS : XARGS_VALUE_OPTS, (flag, value) => {
        if (flag === '-S' || flag === '--split-string') splitString = value;
        if (prog === 'env' && (flag === '-C' || flag === '--chdir')) work.dirChanges++;
      });
      if (splitString) {
        const ctx = scanContext(work);
        const [args] = splitCommands(splitString, depth + 1, ctx);
        if (args) return classifySimpleCommand([...args, ...words.slice(i)], depth + 1, 'bash', work);
      }
      continue;
    }
    if (prog === 'command' || prog === 'exec') {
      i++;
      for (; i < words.length && words[i].startsWith('-'); i++) {
        if (words[i] === '--') { i++; break; }
        if (prog === 'command' && /^-[pvV]*[vV]/.test(words[i])) return null;
        if (prog === 'exec' && /^-[cl]*a$/.test(words[i])) i++;
      }
      continue;
    }
    break;
  }
  const prog = programName(words[i]);
  const rest = words.slice(i + 1);

  // A directory change: a push later in the same command may run somewhere else (decide checks it).
  if (DIR_COMMANDS.has(prog)) { work.dirChanges++; return null; }
  if (prog === 'wsl') {
    let j = 0;
    while (j < rest.length && rest[j].startsWith('-')) {
      if (['--', '-e', '--exec'].includes(rest[j])) { j++; break; }
      const flag = rest[j];
      if (!WSL_VALUE_OPTS.has(flag.split('=')[0])) return null;
      j += flag.includes('=') ? 1 : 2;
    }
    return classifySimpleCommand(rest.slice(j), depth + 1, 'bash', work);
  }
  if (prog === 'eval' && mode === 'bash') {
    const script = rest.slice(rest[0] === '--' ? 1 : 0).join(' ');
    return scanCommand(script, depth + 1, 'bash', work);
  }
  if (prog === 'cmd' && mode === 'bash') {
    const k = rest.findIndex((arg) => /^\/[ck]/i.test(arg));
    if (k === -1) return null;
    return scanCommand([rest[k].slice(2), ...rest.slice(k + 1)].join(' ').trimStart(), depth + 1, 'bash', work);
  }
  if (prog === 'git') {
    const j = skipOptions(rest, 0, GIT_VALUE_OPTS);
    if (j < rest.length && /[$@`]/.test(rest[j])) work.dynamicGit = true;
    if (rest[j] !== 'push') return classifyGitAlias(rest, j, words.slice(0, i), depth, work);
    const globalArgs = rest.slice(0, j);
    if (assigned.some((name) => !SAFE_PUSH_ENV.test(name)) || globalArgs.some((a) => a.startsWith('--config-env'))) work.pushEnv = true;
    work.pushes.push({ globalArgs, args: rest.slice(j + 1) });
    return 'git push';
  }
  if (prog === 'gh') {
    let j = skipOptions(rest, 0, GH_VALUE_OPTS);
    if (rest[j] === 'api') return classifyGhApi(rest.slice(j + 1), work);
    // A subcommand the hook can't read (a variable or substitution), or one that isn't gh's own (an
    // alias or extension may stand for `api`): its arguments are read as gh api's too, so a branch or
    // file write, or a review or merge, in them still counts (final security check 5 on #979).
    // Read opaquely (final security check 6 on #979): the alias may supply the method, the body and the
    // start of the endpoint, so the method counts as unread, every word is tried as the endpoint, any
    // branch or file address is unread (refused under every login), the words after a later literal
    // `api` are read the same way, and the whole command goes to the text check. gh matches its own
    // command names with case kept, so `gh API` is not gh's `api`.
    if (j < rest.length && (/[$@`]/.test(rest[j]) || !GH_COMMANDS.has(rest[j]))) {
      if (work) work.apiDynamicWrite = true;
      let hit = classifyGhApi(rest.slice(j + 1), work, true);
      for (let k = j + 1; !hit && k < rest.length; k++) {
        if (rest[k] === 'api') hit = classifyGhApi(rest.slice(k + 1), work, true);
      }
      if (hit) return hit;
      // Whatever else it holds, the alias or extension's own text (its method, endpoint and body, a
      // branch or file address, a `gh pr merge`) can't be read here, so the call is refused under every
      // login (review run 8 on #979, issues #1053 and #1038). Refused, not allowed: stricter than before.
      if (work) work.opaqueGh = String(rest[j]).replace(/[^\x20-\x7e]/g, '').slice(0, 60) || 'a word built by a substitution';
      return OPAQUE_GH_HIT;
    }
    // `gh extension exec <name>` runs an extension by name: as opaque as `gh <name>`.
    if (['extension', 'extensions', 'ext'].includes(rest[j]) && rest[skipOptions(rest, j + 1, GH_VALUE_OPTS)] === 'exec') {
      if (work) work.opaqueGh = `${rest[j]} exec`;
      return OPAQUE_GH_HIT;
    }
    if (rest[j] !== 'pr') return null;
    j = skipOptions(rest, j + 1, GH_VALUE_OPTS);
    if (rest[j] === 'create' || rest[j] === 'new') return 'gh pr create';
    if (rest[j] === 'ready') return 'gh pr ready';
    if (rest[j] === 'review') return 'gh pr review';
    if (rest[j] === 'merge') return 'gh pr merge';
    return null;
  }
  // `bash -c "git push"`, `pwsh -Command "gh pr create"`: check the script they run. PowerShell's
  // -Command takes every argument after it as the command (`pwsh -c git push origin x`), and the
  // script is read as PowerShell and, as before this parser existed, as Bash too: either finding counts.
  if (SHELLS.has(prog) || POWERSHELLS.has(prog)) {
    for (let k = 0; k < rest.length - 1; k++) {
      const flag = rest[k];
      const withArgs = POWERSHELLS.has(prog) && /^-(?:cwa|commandwithargs)$/i.test(flag);
      const isCmdFlag = SHELLS.has(prog)
        ? /^-[a-z]*c[a-z]*$/.test(flag)
        : withArgs || /^-(c|command|co|com|comm|comma|comman)$/i.test(flag);
      if (!isCmdFlag) continue;
      if (SHELLS.has(prog)) return scanCommand(rest[k + 1], depth + 1, 'bash', work);
      const script = normalizePowerShellLineEndings(withArgs ? rest[k + 1] : rest.slice(k + 1).join(' '));
      const psHit = scanCommand(script, depth + 1, 'ps', work);
      if (ALWAYS_BLOCKED.has(psHit)) return psHit;
      return pickHit([psHit, scanCommand(script, depth + 1, 'bash', work)].filter(Boolean));
    }
  }
  return null;
}

// Plain text scan, used only when the parser met an unclosed quote, `$(` or backtick, a heredoc
// delimiter that never appears, or a `${...}` holding a quote (bracedExpansionHoldsQuote); for Bash
// it also reads the text with line continuations joined and backslashes and quotes dropped: it may
// over-match, but never misses these spellings. A false hit on a login-dependent spelling (`git push`,
// `gh pr create`, `gh pr ready`) costs one `gh` call and blocks only under ABlueAI. A false hit on a
// review or merge spelling (`gh pr review`, `gh pr merge`, a `gh api` write to /reviews or /merge) blocks
// under EVERY login, with no `gh` call: a deliberate fail-closed trade-off for text the parser could not
// read, for example `git push && echo 'don't use gh pr merge`.
// Every guarded spelling the raw scan finds, in no particular order.
function rawScanAll(command, work) {
  charge(work, command.length);
  const hits = [];
  for (const segment of command.split(/[\r\n;&|]/)) {
    for (const match of segment.matchAll(/\b(gh|git)(?:\.exe)?["']?[ \t]+/gi)) {
      const start = match.index + match[0].length;
      charge(work, segment.length - start + 1);
      const args = segment.slice(start);
      if (match[1].toLowerCase() === 'git') {
        if (/\bpush\b/i.test(args)) {
          const before = work.pushes.length;
          const [rawWords] = splitCommands(args, 0, scanContext(work));
          if (rawWords) classifySimpleCommand(['git', ...rawWords], 0, 'bash', work);
          if (work.pushes.length === before) work.unreadPush = true;
          hits.push('git push');
        }
        continue;
      }
      for (const pr of args.matchAll(/\bpr\s+(create|new|ready|review|merge)\b/gi)) {
        const sub = pr[1].toLowerCase();
        hits.push(`gh pr ${sub === 'new' ? 'create' : sub}`);
      }
      const api = /\bapi\s+/i.exec(args);
      if (api) {
        const [apiArgs] = splitCommands(args.slice(api.index + api[0].length), 0, scanContext(work));
        const hit = apiArgs && classifyGhApi(apiArgs, work);
        if (hit) hits.push(hit);
      }
    }
  }
  return hits;
}
// Several guarded commands can share one Bash call (`git push && gh pr merge 5`). A review or merge
// command wins over a login-dependent one, so an allowed `git push` under an agent login can never
// let a merge or review in the same call through; otherwise the first hit is returned.
// A gh alias or extension is refused under every login through work.opaqueGh, so any other hit names the
// command first (a word-scan hit keeps its note).
function pickHit(hits) {
  return hits.find((h) => ALWAYS_BLOCKED.has(h)) || hits.find((h) => h !== OPAQUE_GH_HIT) || hits[0] || null;
}
function rawScan(command) {
  return pickHit(rawScanAll(command, scanWork()));
}

// ---------------------------------------------------------------------------------------------
// The PowerShell word scan (Blue, 2026-11-24: "Yes, run 8 fail-closed")
//
// PowerShell can run a command from more places than a splitter can follow (after a keyword other
// than `return`, `throw` or `exit`, from an array, a variable or a string handed to Invoke-Expression, past a line
// ending the splitter reads differently). So a PowerShell script that names a guarded command's words
// anywhere, in any order and any case, gets the login check: quoted or not, in an array, a comment, a
// here-string or a script block, across lines or behind backticks. The scan doesn't try to work out
// what the script runs. Under ABlueAI that blocks; under any other login gh answers and the script
// runs. Its hits are named apart (PS_WORDS_NOTE), so even a review or merge command's words only get
// the login check; a review or merge command the splitter itself finds is still blocked under every
// login without asking gh.
//
// A word is a run of letters, digits, `_`, `.` and `-`, lower-cased, with trailing dots and `.exe`
// dropped (paths split at `\`, `/` and `:`, so `C:\x\gh.exe` holds `gh`). The text is read twice, so
// that neither escapes nor quotes can split or join a word unseen: (1) every backtick escape (and
// `` `u{...} ``) is a break, so `"x`ngh"` holds `gh`; (2) `` `u{...} `` is decoded and backticks,
// quotes, `^` and `\` are removed, so ``g`it``, `g''it`, `g^it` (cmd) and `g\it` (bash) are `git`.
// Every pattern is a single character class or a fixed escape, so the scan is linear in the text.
const PS_WORDS_NOTE = ' (its words appear in the PowerShell script)';
const PS_WORD = /[A-Za-z0-9_.-]+/g;
const PS_ESCAPE = /`(?:u\{[0-9A-Fa-f]{1,6}\}|[^])/g;
const PS_UNICODE_ESCAPE = /`u\{([0-9A-Fa-f]{1,6})\}/g;
const PS_JOINERS = /[`'"‘’‚‛“”„^\\]/g;
const GRAPHQL_REVIEW_MERGE_WORDS = GRAPHQL_MUTATIONS.map((name) => name.toLowerCase());
// Lower-cased, trailing dots and then `.exe` dropped. The dots are dropped by a loop, not a regex: an
// anchored `\.+$` retries from every dot and took seconds on a long run of them (review run 8).
function psWordName(token) {
  let end = token.length;
  while (end > 0 && token[end - 1] === '.') end--;
  return token.slice(0, end).toLowerCase().replace(/\.exe$/, '');
}
function psWords(text) {
  const words = new Set();
  const add = (t) => { for (const m of t.matchAll(PS_WORD)) words.add(psWordName(m[0])); };
  add(text.replace(PS_ESCAPE, ' '));
  // PowerShell drops a backtick inside a bare word (`git-pu\`sh`), so the words are also read without them.
  add(text.replace(/`/g, ''));
  add(text.replace(PS_UNICODE_ESCAPE, (m, hex) => {
    const n = parseInt(hex, 16);
    return n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  }).replace(PS_JOINERS, ''));
  return words;
}
// The guarded commands whose words a PowerShell script names, each with PS_WORDS_NOTE.
function psWordScan(text) {
  const w = psWords(text);
  const hits = [];
  // `git-push` is git's own push program (Git for Windows ships it under libexec\git-core).
  if ((w.has('git') && w.has('push')) || w.has('git-push')) hits.push('git push');
  if (w.has('gh') && w.has('pr')) {
    if (w.has('create') || w.has('new')) hits.push('gh pr create');
    if (w.has('ready')) hits.push('gh pr ready');
    if (w.has('review')) hits.push('gh pr review');
    if (w.has('merge')) hits.push('gh pr merge');
  }
  // `gh api` writes (a POST or PUT, or a body flag, including attached forms such as `-XPOST` and
  // `-fevent=x`) to a review or merge endpoint or with a review or merge mutation; a plain read is left alone.
  if (w.has('gh') && w.has('api')) {
    const write = [...w].some((x) => x === 'post' || x === 'put' || /^-(?:f|xpost$|xput$)|^--(?:field|raw-field|input)$/.test(x));
    const mutation = GRAPHQL_REVIEW_MERGE_WORDS.filter((m) => w.has(m));
    if (write && (w.has('reviews') || mutation.some((m) => m.includes('review')))) hits.push('gh api review');
    if (write && (w.has('merge') || w.has('merges') || w.has('auto_merge') || mutation.some((m) => !m.includes('review')))) hits.push('gh api merge');
    // A branch or file address with any write word (DELETE and PATCH too): the login check.
    const anyWrite = write || w.has('delete') || w.has('patch') || [...w].some((x) => /^-(?:xdelete|xpatch)$/.test(x));
    if (anyWrite && ['refs', 'contents', 'branches', 'merge-upstream'].some((x) => w.has(x))) hits.push('gh api push');
  }
  return hits.map((h) => h + PS_WORDS_NOTE);
}

// The guarded command in a command line (a review or merge command first, else the first
// login-dependent one), or null. `mode` is 'bash' (the Bash tool) or 'ps' (the PowerShell tool).
// Never touches the network; when decide() sets the alias lookup, it may start a local
// `git config --get`, which refuses a network path named on the command (readGitAlias).
function scanCommand(command, depth, mode, work) {
  if (typeof command !== 'string') return null;
  if (depth > MAX_DEPTH) throw new ScanLimit('the command exceeded the supported shell nesting depth');
  const script = mode === 'ps' ? normalizePowerShellLineEndings(command) : command;
  // The alias names a `git config` (or GIT_CONFIG_* assignment) in this tool call defines (issue #337).
  if (depth === 0 && !work.aliasNames) work.aliasNames = scriptAliasNames(script);
  const ctx = scanContext(work);
  // Every script scanned, a nested `bash -c` or `eval` text included (issue #840).
  if (mode !== 'ps') {
    charge(work, script.length);
    // Bash drops a backslash-newline before it reads `${`, so the walk also reads the joined text;
    // the text as given is read too, since joining can hide an escaped backslash's own `${`.
    if (bracedExpansionHoldsQuote(script) || bracedExpansionHoldsQuote(script.replace(/\\\r?\n/g, ''))) ctx.unbalanced = true;
  }
  const hits = [];
  const split = mode === 'ps' ? splitPowerShell : splitCommands;
  for (const words of split(script, depth, ctx)) {
    const hit = classifySimpleCommand(words, work.depths.get(words), mode, work);
    if (hit) hits.push(hit);
    if (ALWAYS_BLOCKED.has(hit)) return hit;
    // A command substitution inside a word stays in it as a `$()` or two-backtick marker, which reads as
    // unread in a push's or an endpoint's arguments. Bash expands an empty one to nothing, so the same words
    // are classified again with the markers taken out (`"gh$(true)" pr merge 5` runs `gh pr merge 5`), and
    // both results count.
    if (mode === 'bash' && words.some((w) => typeof w === 'string' && (w.includes('$()') || w.includes('``')))) {
      const bare = words.map((w) => (typeof w === 'string' ? w.split('$()').join('').split('``').join('') : w));
      const again = classifySimpleCommand(bare, work.depths.get(words), mode, work);
      if (again) hits.push(again);
      if (ALWAYS_BLOCKED.has(again)) return again;
    }
  }
  // When the parser met an unclosed quote (or a `${...}` holding one) the text scan also runs, even if the parse found a
  // login-dependent command, because a review or merge command may be hiding behind the quote.
  // For PowerShell, a backtick line continuation is joined first (`git `<newline>`push`).
  if (ctx.unbalanced) {
    for (const hit of rawScanAll(mode === 'ps' ? script.replace(/`\n/g, ' ') : script, work)) hits.push(hit);
    // Bash also joins a line continuation and drops the backslashes and quotes inside a word
    // (`g\h`, `g""h`, `gi''t`, `mer\<newline>ge`), so the text is scanned once more without them.
    if (mode !== 'ps') {
      const joined = script.replace(/\\\r?\n/g, '').replace(/[\\'"]/g, '');
      if (joined !== script) for (const hit of rawScanAll(joined, work)) hits.push(hit);
    }
  }
  // PowerShell, fail-closed: the words of a guarded command anywhere in the script (psWordScan) get the
  // login check, after every hit above, so a review or merge command found above still wins.
  if (mode === 'ps') {
    charge(work, 2 * script.length);
    const words = psWordScan(script);
    if (words.includes('git push' + PS_WORDS_NOTE)) work.wordScanPush = true;
    if (words.includes('gh api push' + PS_WORDS_NOTE)) work.wordScanApiPush = true;
    hits.push(...words);
  }
  return pickHit(hits);
}

function findGuardedCommand(command, depth = 0, mode = 'bash') {
  try {
    return scanCommand(command, depth, mode, scanWork());
  } catch (err) {
    if (err instanceof ScanLimit) return 'command scan limit';
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Login check

// Finds gh in PATH's absolute entries only. A bare `gh` would make Windows look in the current
// directory first, so a gh.exe planted in a checkout could run; this never looks there.
function resolveProgram(program, env) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const name = process.platform === 'win32' ? `${program}.exe` : program;
  for (const entry of String((key && env[key]) || '').split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1'); // Windows allows "C:\Program Files\..." entries
    if (!dir || !path.isAbsolute(dir)) continue;
    const full = path.join(dir, name);
    try {
      if (fs.statSync(full).isFile()) return full;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
  }
  return null;
}

function resolveGh(env = process.env) {
  return resolveProgram('gh', env);
}

function runCheck(executable, args, work, cwd, maxMs = GH_TIMEOUT_MS) {
  charge(work);
  const timeout = Math.max(1, Math.min(maxMs, Math.floor(work.deadline - performance.now())));
  try {
    return execFileSync(executable, args, {
      cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      timeout, killSignal: 'SIGKILL', maxBuffer: MAX_INPUT_BYTES,
    });
  } catch (err) {
    if (err && typeof err === 'object') err.timeoutMs = timeout;
    throw err;
  }
}

const timedOut = (err) => Boolean(err && (err.code === 'ETIMEDOUT' || err.signal === 'SIGKILL'));
const seconds = (ms) => `${Math.round((ms ?? GH_TIMEOUT_MS) / 100) / 10} seconds`;

// One line of a subprocess's stderr, safe to show: token-like strings and URL credentials masked,
// non-printing characters replaced, at most 120 characters.
function stderrLine(text) {
  const line = String(text || '').split(/\r?\n/).find((l) => l.trim()) || '';
  return line
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '[token]')
    .replace(/(:\/\/)[^\s/@]+@/g, '$1[credentials]@')
    .replace(/[^\x20-\x7e]/g, '?')
    .trim()
    .slice(0, 120);
}

// The PushRefusal for a failed check: a PushRefusal raised inside is kept as it is; anything else names
// the operation and what went wrong (timeout, exit status or error code, and stderr's first line).
function checkFailure(what, operation, err) {
  if (err instanceof PushRefusal) return err;
  let cause;
  if (timedOut(err)) cause = `timed out after ${seconds(err.timeoutMs)}`;
  else if (err instanceof SyntaxError) cause = 'unreadable response';
  else if (typeof err?.status === 'number') cause = `exit ${err.status}`;
  else if (typeof err?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)) cause = err.code;
  else cause = 'failed';
  const detail = stderrLine(err?.stderr);
  return new PushRefusal(`${what} (${operation}: ${cause}${detail ? `: ${detail}` : ''})`);
}

// Returns { login } or { error } (never throws). Runs gh with the session's own environment.
// A configured git alias: { value }, { none: true } when it isn't set, or { error }. Runs
// `git [-C dir] [--git-dir x] [--work-tree x] config --get alias.NAME` in `cwd`, a local read, through
// runCheck so it counts against the work budget (a ScanLimit is rethrown; nothing else throws).
function readGitAlias(name, gitOpts = [], cwd = undefined, work = scanWork(), env = process.env) {
  const git = resolveProgram('git', env);
  if (!git) return { error: 'git is not installed or not on PATH' };
  const args = [];
  for (let k = 0; k < gitOpts.length; k++) {
    const o = gitOpts[k];
    if (o === '-C' || o === '--git-dir' || o === '--work-tree') {
      if (typeof gitOpts[k + 1] === 'string') args.push(o, gitOpts[k + 1]);
      k++;
    } else if (/^--(?:git-dir|work-tree)=/.test(o)) {
      args.push(o);
    }
  }
  // The hook runs before the command is approved: it never opens a network path the command names
  // (`\\host\share`, `//host/x`); such an alias can't be read.
  const values = args.filter((a) => !a.startsWith('-') || /=/.test(a)).map((a) => (a.startsWith('--') ? a.slice(a.indexOf('=') + 1) : a));
  if (values.some((v) => /^[\\/]{2}/.test(v))) return { error: 'the command names a network path' };
  try {
    const out = runCheck(git, [...args, 'config', '--get', `alias.${name}`], work, cwd, GIT_ALIAS_TIMEOUT_MS);
    return { value: String(out).replace(/\r?\n$/, '') };
  } catch (err) {
    if (err instanceof ScanLimit) throw err;
    if (err && err.status === 1) return { none: true }; // `git config --get`: exit 1 means not set
    if (timedOut(err)) return { error: `git config timed out after ${seconds(err.timeoutMs)}` };
    return { error: (err && (err.code || (typeof err.status === 'number' && `exit ${err.status}`))) || 'unknown error' };
  }
}

function readGhLogin(work = scanWork()) {
  try {
    const gh = resolveGh();
    if (!gh) return { error: 'gh is not installed or not on PATH' };
    const out = runCheck(gh, ['api', 'user', '--jq', '.login'], work);
    const login = String(out).trim();
    if (!/^[A-Za-z0-9-]{1,39}(?:\[bot\])?$/.test(login)) return { error: 'gh returned no login' };
    return { login };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { error: 'gh is not installed or not on PATH' };
    if (err instanceof ScanLimit) throw err;
    if (timedOut(err)) {
      charge(work);
      return { error: `gh did not answer within ${seconds(err.timeoutMs)}` };
    }
    // An App installation token has no user: GET /user answers 403 "Resource not accessible by
    // integration". That is a known case (the token can't be ABlueAI's), not an unknown error.
    const detail = err && err.stderr ? String(err.stderr) : '';
    if (/resource not accessible by integration/i.test(detail)) {
      return { appToken: true, error: 'a GitHub App installation token has no user login' };
    }
    const status = err && typeof err.status === 'number' ? ` (exit ${err.status})` : '';
    return { error: `gh could not read the login${status}; it may not be logged in or offline` };
  }
}

function readOpenPulls(repo, work, cwd) {
  const gh = resolveGh();
  if (!gh) throw new PushRefusal('gh is not installed or not on PATH');
  try {
    const raw = runCheck(gh, ['api', '--hostname', 'github.com', '--paginate',
      `repos/${repo}/pulls?state=open&per_page=100`, '--jq',
      'map({user: {login: .user.login}, head: {ref: .head.ref, repo: {full_name: .head.repo.full_name}}, base: {ref: .base.ref, repo: {full_name: .base.repo.full_name}}}) | @json'], work, cwd);
    charge(work, raw.length);
    const pages = raw.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    if (pages.some((page) => !Array.isArray(page))) throw new PushRefusal('GitHub returned an unreadable pull request list');
    return pages.flat();
  } catch (err) {
    if (err instanceof ScanLimit) throw err;
    throw checkFailure('GitHub could not verify the open pull requests for the destination repository', 'gh api pulls', err);
  }
}

function readGit(args, work, cwd) {
  const git = resolveProgram('git', process.env);
  if (!git) throw new PushRefusal('git is not installed or not on PATH');
  const operation = `git ${args.find((a) => ['config', 'symbolic-ref', 'remote'].includes(a)) || 'call'}`;
  try {
    return runCheck(git, args, work, cwd);
  } catch (err) {
    if (err instanceof ScanLimit) throw err;
    // `symbolic-ref --quiet` exits 1, silently, when HEAD is detached: no branch, not a failure.
    if (operation === 'git symbolic-ref' && err?.status === 1 && !String(err.stderr || '').trim()) return '';
    throw checkFailure('Git could not verify the push destination', operation, err);
  }
}

// A command that starts with a plain directory change (`cd <dir> &&`, `Set-Location <dir>;`), the
// only directory change the hook follows. A path with a variable, a glob, `~user` or anything else
// the hook can't read doesn't match, and decide refuses the push.
const LEADING_CD = {
  bash: /^\s*(?:cd|pushd|chdir)[ \t]+(?:--[ \t]+)?([^\s;&|()<>$`'"\\*?[\]{}#]+|'[^'\n]*'|"(?:[^"\n$`\\]|\\(?![\\"$`\n]))*")[ \t]*(?:&&|;|\r?\n)/,
  ps: /^\s*(?:cd|chdir|sl|set-location|pushd|push-location)[ \t]+(?:-(?:path|literalpath|lp|pspath)(?::|[ \t]+))?([^\s;&|(){}<>$`'"@,*?[\]#]+|'[^'\n*?[\]]*'|"[^"\n$`*?[\]]*")[ \t]*(?:&&|;|\r?\n)/i,
};
const DIR_REFUSAL = 'it follows a directory change the guard could not follow; start the command with `cd <dir> &&` and no other directory change, or use `git -C <dir> push`';

// The directory a push runs in: the session's, or the one the command's leading directory changes
// lead to. Throws a PushRefusal when the command changes directory in any other way, or to a path
// that isn't an existing directory.
function pushDirectory(command, mode, cwd, work) {
  if (!work.dirChanges) return cwd;
  let dir = cwd || process.cwd();
  let rest = command;
  let followed = 0;
  for (let m = LEADING_CD[mode].exec(rest); m; m = LEADING_CD[mode].exec(rest)) {
    let target = m[1];
    const quoted = /^['"]/.test(target);
    if (quoted) target = target.slice(1, -1);
    if (!target) throw new PushRefusal(DIR_REFUSAL);
    if (/^~(?:$|[\\/])/.test(target) && (mode === 'ps' || !quoted)) target = path.join(os.homedir(), target.slice(1));
    else if (target.startsWith('~') && !quoted) throw new PushRefusal(DIR_REFUSAL);
    if (mode === 'bash' && process.platform === 'win32' && /^\/[a-zA-Z](?:\/|$)/.test(target)) {
      target = `${target[1]}:\\${target.slice(3)}`; // Git Bash's /c/... path
    }
    if (mode === 'bash' && process.env.CDPATH && !/^(?:\.{0,2}[\\/]|\.{1,2}$|[a-zA-Z]:)/.test(target) && !path.isAbsolute(target)) {
      throw new PushRefusal(DIR_REFUSAL); // CDPATH could send `cd` elsewhere
    }
    dir = path.resolve(dir, target);
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch { /* refused below */ }
    if (!isDir) throw new PushRefusal(DIR_REFUSAL);
    followed++;
    rest = rest.slice(m[0].length);
  }
  if (followed !== work.dirChanges) throw new PushRefusal(DIR_REFUSAL);
  return dir;
}

const UNREAD_PUSH = 'the command names git push in a form the guard cannot read (a variable, a string, a comment or text it could not parse), so its destination cannot be checked. If it pushes, run the push as a plain `git push ...` command; if it does not, reword it so the words git and push do not both appear (in PowerShell, a commit message included)';

// An environment assignment anywhere in the command that could change which repository, config or
// remote git reads (`export GIT_DIR=...`, `$env:GIT_CONFIG_GLOBAL = ...`, `set HOME=...`).
const PUSH_ENV_TEXT = /(?:^|[^A-Za-z0-9_$])(?:GIT_(?:DIR|WORK_TREE|CONFIG\w*|NAMESPACE|COMMON_DIR|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|EXEC_PATH)|XDG_CONFIG_HOME|HOME|USERPROFILE)['"]?\s*[=,]|env:(?:GIT_|XDG_CONFIG_HOME|HOME|USERPROFILE)/i;

// The tools whose commands are checked, and the shell each one runs them in. Both tools carry the
// script in tool_input.command (https://code.claude.com/docs/en/hooks, read 2026-11-23).
const TOOL_MODES = { Bash: 'bash', PowerShell: 'ps' };

// The verdict for one hook input. `getLogin` is injectable for tests.
// Returns { exitCode: 0 | 2, stderr?: string, systemMessage?: string, checked: boolean }.
// PowerShell forms that run text or a program the parser can't read as a plain git call: Invoke-Expression
// and its aliases, Invoke-Command, Start-Process, a job, a nested shell, the call or dot-source operator on
// a string, variable, expression or array, a script block object, an encoded command, or git's own
// git-push program. A word-scan push next to any of them is refused, even beside a readable push. The test
// runs on the raw command text, strings and comments included: blanking them would let a subexpression
// inside a string (or a quoting trick) hide one. Names count only as whole words, so `Start-Sleep` or
// `check.sh` don't match; a word such as `PowerShell` in a commit message next to "git push" does, and that
// command is refused with advice to reword (fail-closed by design).
const PS_DYNAMIC_NAMES =
  /(?<![\w.\-$])(?:iex|invoke-expression|invoke-command|icm|start-process|saps|start|start-job|sajb|pwsh|powershell|cmd|bash|sh|wsl)(?:\.exe)?(?![\w.\-\/\\])/i;
// (A script block run in place, `& { ... }`, is left out: the parser reads its commands.)
const PS_CALL_OPERATOR = /(?:^|[\s;|{(`])[&.]\s*["'$(@\u2018-\u201e]/;
const PS_OTHER_DYNAMIC = /\[scriptblock\]|\.(?:invokescript|addscript)\s*\(|(?<![\w-])-enc(?:odedcommand)?(?![\w-])|git-push(?:\.exe)?(?![\w.\-])/i;

// The text is also read with PowerShell's backtick escapes removed and with block comments turned into a
// space, as PowerShell reads a command name (`i\`ex`) or the gap after `&` (`&<# #>$g`). Each extra copy
// can only add a match. Returns the matched word or form, or null.
function runsTextOrProgram(command) {
  const unticked = command.replace(/`/g, '');
  const variants = [command, unticked, withoutBlockComments(command), withoutBlockComments(unticked)];
  for (const text of variants) {
    for (const re of [PS_DYNAMIC_NAMES, PS_CALL_OPERATOR, PS_OTHER_DYNAMIC]) {
      const m = re.exec(text);
      if (m) return m[0].trim().slice(0, 40) || 'the call operator';
    }
  }
  return null;
}

// Each `<# ... #>` becomes a space, in one pass (linear in the text; an unclosed `<#` keeps the rest).
function withoutBlockComments(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<#', at);
    if (open === -1) break;
    const close = text.indexOf('#>', open + 2);
    if (close === -1) break;
    out += text.slice(at, open) + ' ';
    at = close + 2;
  }
  return out + text.slice(at);
}

// Its own message: the push may be an ordinary one, so it names what matched and the way out.
function runAsTextRefusal(match) {
  return `the same PowerShell command contains "${match}", which can run text or a program, so a push in it is ` +
    'in a form the guard cannot read. Run the push on its own, as a plain `git push <remote> <branch>` in a ' +
    'separate tool call (put a commit whose message names such a word in an earlier call, or reword it)';
}

const WORD_SCAN_API_NOTICE =
  'Account guard: this PowerShell command names a gh api write to a branch or file address that the guard could ' +
  'not read, so its branch was not checked. If it writes one, write it as a plain `gh api` call with the endpoint ' +
  'and branch spelled out so the guard can check it; writes to main are refused.';

const WORD_SCAN_PUSH_NOTICE =
  'Account guard: this PowerShell command contains the words "git" and "push" but no push the guard could ' +
  'read, so no push destination was checked. If it pushes, write the push as a plain `git push <remote> <branch>` ' +
  'so the guard can check it.';

function decide(input, getLogin = readGhLogin, sources = {}, work = scanWork()) {
  const toolName = input && input.tool_name;
  // The hook runs only for the Bash and PowerShell tools (settings.json's matcher), so input without a
  // tool name is unreadable and refused (issue #85); any other named tool isn't this guard's to check.
  if (typeof toolName !== 'string' || !toolName.trim()) {
    return { exitCode: 2, checked: false, stderr: `${BLOCK_PREFIX} couldn't read the hook input (no tool name).` };
  }
  if (!Object.hasOwn(TOOL_MODES, toolName)) return { exitCode: 0, checked: false };
  const command = input.tool_input?.command;
  const mode = TOOL_MODES[toolName];
  if (typeof command !== 'string') {
    return { exitCode: 2, checked: false, stderr: `${BLOCK_PREFIX} couldn't read the ${toolName} tool's command (expected tool_input.command to be a string).` };
  }

  let checked = false;
  try {
    // The git-alias lookup reads the session's folder (the hook input's cwd); without a usable one it
    // answers with an error, so an alias there can't be read and is treated as an unread push.
    const aliasCwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) && fs.existsSync(input.cwd) ? input.cwd : null;
    const readAlias = sources.gitAlias ?? ((name, gitOpts, dir) => readGitAlias(name, gitOpts, dir, work));
    work.aliasLookup = aliasCwd ? (name, gitOpts) => readAlias(name, gitOpts, aliasCwd) : () => ({ error: 'the hook input has no usable cwd' });
    work.aliasBudget = GIT_ALIAS_LOOKUPS;
    work.aliasCache = new Map();
    let hit = scanCommand(command, 0, mode, work);
    // A gh api write whose endpoint is a variable, in a command that names a branch or file address: unread.
    if (work.apiDynamicWrite && (API_BRANCH_TEXT.test(command) || API_BRANCH_TEXT.test(command.replace(/["'\\`]/g, '')))) {
      work.apiPushes.push({ branch: '', route: 'an endpoint held in a variable' });
      if (!hit || !ALWAYS_BLOCKED.has(hit)) hit = hit || 'gh api push';
    }
    if (!hit) return { exitCode: 0, checked: false };

    // Review and merge commands are blocked under any login, without calling gh.
    if (ALWAYS_BLOCKED.has(hit)) {
      return { exitCode: 2, checked: false, stderr: `${NEVER_MESSAGE}\n(Command matched: ${hit}.)` };
    }

    checked = true;
    const result = getLogin(work);
    charge(work);
    const login = typeof result?.login === 'string' ? result.login : null;
    if (login?.toLowerCase() === BLOCKED_LOGIN.toLowerCase()) {
      return { exitCode: 2, checked, stderr: `${BLOCK_MESSAGE}\n(Command matched: ${hit}.)` };
    }
    // A gh alias or extension (a subcommand that isn't gh's own, or one held in a variable): its own text
    // can't be read, so the call is refused under every login.
    if (work.opaqueGh || hit === OPAQUE_GH_HIT) {
      return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} gh command refused because "${work.opaqueGh || 'a word'}" is not one of gh's own commands (or is held in a variable), so the alias or extension it may run, and any branch, file, review or merge it writes, can't be read. Run the gh command it stands for, spelled out.` };
    }
    // A gh api write to a branch or file address is a push: main is refused under every login, and so
    // is one whose branch the hook can't read (a variable, a placeholder, a --input body or a file field).
    for (const write of work.apiPushes) {
      if (write.branch === '') {
        return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} gh api write refused because the address or branch it writes to can't be read (${write.route}); spell the endpoint and the branch out in the command itself, with no variable or substitution.` };
      }
      if (write.branch !== false && write.branch.toLowerCase() === 'main') {
        return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} gh api write refused because writes to main are blocked, as pushes to main are (${write.route}).` };
      }
    }
    // A branch write named by the PowerShell word scan: refused next to a form that runs text or a program
    // even when the command also holds a readable write (as a word-scan push is); found by the word scan
    // alone, otherwise allowed with a notice below.
    const wordScanApiOnly = work.wordScanApiPush && !work.apiPushes.length;
    const apiRunsText = work.wordScanApiPush ? runsTextOrProgram(command) : null;
    if (apiRunsText) {
      return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} gh api write refused because the same PowerShell command contains "${apiRunsText}", which can run text or a program, so a branch write in it can't be read. Run the gh api call on its own, with its endpoint and branch spelled out.` };
    }
    // A push the scan saw but couldn't read (found only by the text scan, or next to a git call whose
    // subcommand is a variable) can't have its destination checked: refused visibly.
    if (work.unreadPush || (work.wordScanPush && work.dynamicGit)) {
      throw new PushRefusal(UNREAD_PUSH);
    }
    // A git alias whose value couldn't be read may be a push to anywhere (issue #337).
    if (work.unreadAlias) {
      throw new PushRefusal(`the command runs a git alias whose value could not be read (${work.unreadAlias}), so its destination cannot be checked; run the command the alias stands for directly`);
    }
    // The PowerShell word scan alone (the words "git" and "push" anywhere, with no push the parser could
    // read) also matches honest commands such as `git stash push` or a commit message that mentions a
    // push, so under a login other than the blocked one it allows with a visible notice rather than
    // refusing every such command (the login block above is unchanged).
    // Next to a form that runs text or a program, the words may be a push the parser can't read, so the
    // command is refused even when it also holds a readable push.
    const runsText = work.wordScanPush ? runsTextOrProgram(command) : null;
    if (runsText) throw new PushRefusal(runAsTextRefusal(runsText));
    if (work.wordScanPush && !work.pushes.length) {
      return { exitCode: 0, checked, systemMessage: WORD_SCAN_PUSH_NOTICE };
    }
    if (work.pushes.length) {
      if (work.pushEnv || PUSH_ENV_TEXT.test(command)) {
        throw new PushRefusal('the command sets environment variables that change what git reads; run the push without them');
      }
      const sessionCwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : undefined;
      const cwd = pushDirectory(command, mode, sessionCwd, work);
      for (const push of work.pushes) push.cwd = cwd;
      checkPushes(work.pushes, {
        login,
        git: sources.git ?? ((args, dir) => readGit(args, work, dir)),
        openPulls: sources.openPulls ?? ((repo) => readOpenPulls(repo, work, sessionCwd)),
        charge: (size) => charge(work, size),
      });
      charge(work);
    }
    if (wordScanApiOnly && !work.pushes.length) {
      return { exitCode: 0, checked, systemMessage: WORD_SCAN_API_NOTICE };
    }
    if (result?.appToken === true) {
      return {
        exitCode: 0, checked,
        systemMessage: `Account guard: this session uses a GitHub App installation token (no user login, so not ${BLOCKED_LOGIN}); \`${hit}\` allowed.`,
      };
    }
    if (login) return { exitCode: 0, checked };
    const why = result?.error || 'unknown error';
    return {
      exitCode: 0, checked,
      systemMessage: `Account guard: couldn't check the GitHub login before \`${hit}\` (${why}); allowed.`,
    };
  } catch (err) {
    if (err instanceof ScanLimit) return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} ${err.message}. Use a shorter or simpler command.` };
    if (err instanceof PushRefusal) return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} git push refused because ${err.message}.` };
    return { exitCode: 2, checked, stderr: `${BLOCK_PREFIX} internal error while checking the tool command${causeSuffix(err)}.` };
  }
}

// Only the error's class name and code: its message could hold a path or part of the command.
function causeSuffix(err) {
  const cause = [err?.name, err?.code].filter((x) => typeof x === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(x)).join(', ');
  return cause ? ` (${cause})` : '';
}

// Turns the raw hook input into a verdict (issue #85): input that isn't JSON is refused, and so is an
// error thrown by decideFn, so no path through here lets a shell call go ahead without one.
function verdictFor(raw, work, decideFn = decide) {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return { exitCode: 2, stderr: `${BLOCK_PREFIX} couldn't read the hook input (expected JSON on stdin).` };
  }
  try {
    return decideFn(input, readGhLogin, {}, work);
  } catch (err) {
    return { exitCode: 2, stderr: `${BLOCK_PREFIX} internal error while checking the tool command${causeSuffix(err)}.` };
  }
}

function readStdin(work) {
  return new Promise((resolve, reject) => {
    let data = '';
    let bytes = 0;
    const finish = (error) => {
      clearTimeout(timer);
      if (error) process.stdin.destroy();
      if (error) reject(error);
      else resolve(data);
    };
    const timer = setTimeout(() => finish(new ScanLimit('the hook reached its work budget while reading input')),
      Math.max(1, work.deadline - performance.now()));
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_INPUT_BYTES) finish(new ScanLimit('the hook input exceeded its size budget'));
      else data += chunk;
    });
    process.stdin.on('end', () => finish());
    process.stdin.on('error', finish);
  });
}

async function main() {
  let verdict;
  const work = scanWork();
  try {
    verdict = verdictFor(await readStdin(work), work);
  } catch (err) {
    // A stream error or the input budget, kept apart from input that isn't JSON (verdictFor).
    const reason = err instanceof ScanLimit ? err.message : `the hook could not read its input${causeSuffix(err)}`;
    verdict = { exitCode: 2, stderr: `${BLOCK_PREFIX} ${reason}.` };
  }
  if (verdict.systemMessage) {
    process.stdout.write(JSON.stringify({ systemMessage: verdict.systemMessage }) + '\n');
    process.stderr.write(verdict.systemMessage + '\n');
  }
  if (verdict.stderr) process.stderr.write(verdict.stderr + '\n');
  process.exitCode = verdict.exitCode;
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${BLOCK_PREFIX} internal error while checking the shell call${causeSuffix(err)}.\n`);
    process.exitCode = 2;
  });
}

module.exports = {
  splitCommands, splitPowerShell, findGuardedCommand, bracedExpansionHoldsQuote, rawScan, psWordScan, resolveGh, decide, verdictFor, readGhLogin, readGitAlias,
  GIT_COMMANDS, GIT_ALIAS_NOTE,
  BLOCKED_LOGIN, BLOCK_MESSAGE, NEVER_MESSAGE, ALWAYS_BLOCKED, PS_WORDS_NOTE,
};
