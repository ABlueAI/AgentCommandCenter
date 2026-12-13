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
//      top, the PowerShell word scan: where the parser can't vouch for the script (text it couldn't
//      close, a form that runs text or a program, an unusual line break), a script that names a
//      guarded command's words anywhere, in any order or case, is refused or gets the login check,
//      fail-closed; see psWordScan), for
//        commands that require the login check: `gh pr create` (and its alias
//          `gh pr new`), `gh pr ready` and `git push`;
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
//   4. A review or merge command (above) exits 2 with its own message, whatever the login. So do,
//      under every login and without calling gh: a change to repository settings, rulesets, branch
//      protection, secrets, variables, deploy keys or workflows (`gh repo edit` and its kin, and a
//      `gh api` write to those routes or to the repository itself); a branch or file write that
//      isn't a `git push` (a `gh api` write to `git/refs`, `contents/`, `merge-upstream` or
//      `update-branch`, a GraphQL ref or commit mutation, `gh pr update-branch`, `git send-pack`,
//      `git http-push`, `git subtree push`); and printing a GitHub token or credential (`gh auth
//      token` and its kin, git's credential helpers, a GitHub token variable read by name, and git told
//      to stop hiding credentials in its traces).
//   5. Pushes to main, force, deletion and bulk pushes, and pushes to branches used by another
//      author's open PR in the destination repository exit 2. Unverifiable push checks also exit 2,
//      under every login (account-guard-push.js), and so does a push the hook can't read: one found
//      only by the text scan, a git call whose subcommand is a variable, a push whose arguments hold
//      an expansion, or a PowerShell word-scan push next to a form that runs text or a program;
//      a push after a directory change other than a leading `cd <dir> &&` (or `Set-Location <dir>;`
//      or `cd..;`), which the hook follows; and a push whose command sets environment variables that
//      change what git reads (GIT_DIR, GIT_CONFIG_*, HOME and so on). A destination is checked under
//      every name git could give it (`heads/main`, `@`, a remote.<name>.push or push.default=upstream
//      mapping). Redirections (`> file`, `2>&1`) are never read as push arguments.
//   6. Fail closed on a form it can't read: a command whose program or gh/git subcommand is a
//      variable, a substitution, an alias, a glob or another expansion, a script given to a shell or
//      interpreter as a variable or from a pipe (a wrapper such as `timeout` keeps the pipe), an
//      unknown gh command (an alias or extension), an alias whose definition the hook can't read
//      (a computed or piped name, aliases loaded from a file), a git setting on the command other
//      than a short list of plain ones (`-c user.name=...`, `-c color.ui=never`), a git setting,
//      settings file or variable set in the same call that could run a program (a pager, an editor, a
//      credential helper and their kin), a command line git or another program runs (`git rebase -x`,
//      `git submodule foreach`, `npx -c`, an argument with spaces) that names a guarded command, a
//      program it can't read or a variable, a shell or interpreter reading its input (`bash -s`,
//      `python -i`, `/dev/stdin`, `-File -`), a `cmd` line with text cmd rewrites, a PowerShell item
//      or location path whose start it can't read, a web request that writes to an address or through options the hook can't read, and
//      the PowerShell forms that run text or build programs, exit 2 under every login with a message
//      that names the plain form to use (`unreadable: <why>`). A command that only prints or searches
//      for the words is data and passes.
//   7. One work budget covers input, nested parsing and subprocess checks. Exhaustion or an internal
//      error exits 2 with a reason on stderr.
//   8. Every shell call gets a verdict (issue #85): hook input that isn't JSON, has no tool name, or
//      has no string command for the Bash or PowerShell tool exits 2, and so does an error thrown
//      while deciding (verdictFor) or anywhere else in the process: main sets exit code 2 before it
//      reads anything and lowers it only for an allowing verdict, and an uncaught exception, a
//      rejected promise or a closed output stream exits 2.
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
// login): the remaining ones are listed privately for Blue, not here. Broadly: what a script, npm
// script or other program the command starts does once running; a git alias the lookup doesn't
// read (see the git-alias notes below); state kept between tool calls (git settings written to a
// repository's config, a shell's own state); `gh api` reached through a credential the hook can't see
// (`gh -R x api` is guarded: gh's own options before `api` or `pr` are read, issue #271); and tools
// other than Bash and PowerShell (GitHub MCP tools: .claude/settings.json denies the ones whose
// names were checked; every Bash deny rule there has a PowerShell counterpart, issue #219). A
// process running as Blue's Windows user can still use his stored logins, which is why he removes
// them after checklist step 35 (BLUE-CHECKLIST.md step 49). Review and merge calls are guarded only
// as far as this hook sees them. See docs/SETUP-GUARDRAILS.md for GitHub-side approval and merge
// controls.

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
    depths: new WeakMap(), pipelineInputs: new WeakMap(), pushes: [],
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

// Settings, branch writes outside `git push`, and printing gh's token: refused under every login.
const SETTINGS_HIT = 'repository settings';
const REF_WRITE_HIT = 'branch write outside git push';
const TOKEN_HIT = 'gh auth token';
// A command the guard can't read as plain text where it could run gh, git or a GitHub call: the hit is
// `unreadable: <why>`, refused under every login with the plain form to use.
const UNREADABLE = 'unreadable';

// Commands blocked under any login. Everything else the guard finds is blocked only under ABlueAI.
const ALWAYS_BLOCKED = new Set(['gh pr review', 'gh pr merge', 'gh api review', 'gh api merge', SETTINGS_HIT, REF_WRITE_HIT, TOKEN_HIT]);
const alwaysBlocked = (hit) => typeof hit === 'string' && (ALWAYS_BLOCKED.has(hit) || hit.startsWith(`${UNREADABLE}:`));

const SETTINGS_MESSAGE = [
  "Blocked by Mako's account guard (.claude/hooks/account-guard.js): agent sessions never change repository settings, rulesets,",
  'branch protection, access, secrets or automation (AGENTS.md hard rule 2; Blue owns them). Reading them with a GET is fine',
  '(`gh api repos/{owner}/{repo}/rulesets`). To propose a change, say so in the PR. Do not retry or work around this.',
].join('\n');
const REF_WRITE_MESSAGE = [
  "Blocked by Mako's account guard (.claude/hooks/account-guard.js): branches move only through a plain `git push <remote> <branch>`,",
  "which the guard checks. Ref writes through the API, file commits through the contents API, PR branch updates and git's",
  'lower-level push programs are refused under every login. Push your own branch with `git push origin <branch>`.',
].join('\n');
const TOKEN_MESSAGE = [
  "Blocked by Mako's account guard (.claude/hooks/account-guard.js): agent sessions don't print a GitHub token or credential",
  '(from gh or git), because a call made with it outside gh reaches GitHub where the guard cannot read it. Use gh itself',
  '(`gh api ...`, `gh pr ...`).',
].join('\n');
function unreadableMessage(why) {
  return [
    `Blocked by Mako's account guard (.claude/hooks/account-guard.js): the command is in a form the guard cannot read (${why}),`,
    "so it can't tell whether it runs gh, git or a GitHub call. Write the program and its subcommands out literally,",
    'for example `gh pr view 5` or `git push origin <branch>`: no variables, substitutions, aliases, expansions or text run',
    'through another shell or interpreter in those words. This applies under every login.',
  ].join('\n');
}
// The message for a hit refused under every login.
function alwaysMessage(hit) {
  if (hit === SETTINGS_HIT) return `${SETTINGS_MESSAGE}\n(Command matched: ${hit}.)`;
  if (hit === REF_WRITE_HIT) return `${REF_WRITE_MESSAGE}\n(Command matched: ${hit}.)`;
  if (hit === TOKEN_HIT) return `${TOKEN_MESSAGE}\n(Command matched: ${hit}.)`;
  if (hit.startsWith(`${UNREADABLE}:`)) return unreadableMessage(hit.slice(UNREADABLE.length + 1).trim());
  return `${NEVER_MESSAGE}\n(Command matched: ${hit}.)`;
}

// ---------------------------------------------------------------------------------------------
// Command matching

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);
// Words that run the next word as a command; skipped before looking at the program name.
const PREFIX_WORDS = new Set([
  'builtin', 'nohup', 'then', 'do', 'else', 'elif',
  'if', 'while', 'until', '!', '{', '}', 'coproc',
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
  // Not an alias: one of git's external commands (`git lfs`, a git-xyz program), which gets the same
  // settings allowlist as git's own commands.
  if (!alias) {
    const bad = gitUnsafeSetting(globalArgs);
    return bad ? unreadable(bad) : null;
  }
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
// The first setting git's options give that the allowlist doesn't take, as a refusal reason, or null.
function gitUnsafeSetting(globalArgs) {
  for (let k = 0; k < globalArgs.length; k++) {
    const o = globalArgs[k];
    const value = o === '-c' || o === '--config-env' ? String(globalArgs[k + 1] ?? '') : o.startsWith('--config-env=') ? o.slice(13) : null;
    if (value === null || /^alias\./i.test(value) || GIT_PLAIN_PROGRAM.test(value) || GIT_SAFE_KEY.test(value.split('=')[0])) continue;
    if (o === '-c' && /^[^=]*=$/.test(value)) continue;
    return `a git setting the guard does not allow on the command (${value.split('=')[0].slice(0, 40)}): set it in a separate step`;
  }
  return null;
}
// gh flags that take a separate value, before or after `pr`.
const GH_VALUE_OPTS = new Set(['-R', '--repo', '--hostname']);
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
        if (onBody) onBody(s.slice(bodyStart, pos), h);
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

// How a word was written, for the positions the guard must read literally (a program name, a gh or git
// subcommand, a push destination), as bits: none for plain text; WORD_QUOTED_EXPANSION for an expansion
// inside double quotes (`"$x"`, `"$(...)"`); WORD_EXPANSION for an unquoted one (`$x`, `${IFS}`, `$(...)`,
// backticks, `{a,b}`), which the shell may also split into several words; WORD_GLOB for an unquoted
// `*`, `?` or `[`, which the shell may replace with file names.
const WORD_LITERAL = 0;
const WORD_QUOTED_EXPANSION = 1;
const WORD_EXPANSION = 2;
const WORD_GLOB = 4;
// PowerShell only: the word starts with a quote, `$` or `@`, so a statement that begins with it is an
// expression, not a program call (unless `&` or `.` calls it).
const WORD_PS_EXPRESSION = 8;
// The character after `$` that starts a parameter expansion: a name, `{`, a digit or a special parameter.
const SHELL_PARAMETER = /^[A-Za-z_{0-9@*#?$!-]$/;

// Per tool call: each split command's word kinds, its standard input text when the call gives it
// (a heredoc or here-string; null when that text is itself expanded), and whether it reads a pipe or a
// redirected input.
function wordFacts(work) {
  if (!work.facts) work.facts = { kinds: new WeakMap(), stdin: new WeakMap(), piped: new WeakSet(), fed: new WeakSet() };
  return work.facts;
}

// The kind of words[k]: from the splitter when it made this array, else read from the text (a `$`,
// backtick, brace or glob character counts as an unquoted expansion, which fails closed).
function wordKind(words, k, work) {
  const kinds = work.facts && work.facts.kinds.get(words);
  if (kinds && kinds.length === words.length) return kinds[k] & ~WORD_PS_EXPRESSION;
  const w = String(words[k]);
  return (/[$`]|^@|\{[^}]*(?:,|\.\.)[^}]*\}/.test(w) ? WORD_EXPANSION : 0) | (/[*?[]/.test(w) ? WORD_GLOB : 0);
}

// At an unquoted `{` (index i): true when it opens a brace expansion (`{a,b}` or `{1..3}`) before the word ends.
function braceExpansion(s, i) {
  let depth = 0;
  let list = false;
  for (let j = i; j < s.length && !/[\s;&|()<>]/.test(s[j]); j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '{') depth++;
    else if (s[j] === '}') { if (--depth === 0) return list; }
    else if (depth === 1 && (s[j] === ',' || (s[j] === '.' && s[j + 1] === '.'))) list = true;
  }
  return false;
}

// Bash's `$'...'` (ANSI-C quoting), from the index just after the opening quote: { text, end }, where
// `end` is the index of the closing quote. Escapes as in the bash manual ("ANSI-C Quoting").
const ANSI_C_SIMPLE = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
function ansiCString(s, start, ctx) {
  let text = '';
  let j = start;
  const digits = (re, max, base) => {
    let k = j + 1;
    while (k < s.length && k - j - 1 < max && re.test(s[k])) k++;
    const code = k > j + 1 ? parseInt(s.slice(j + 1, k), base) : null;
    if (code !== null) j = k - 1;
    return code;
  };
  // Bash ends the string's value at a decoded zero character: the rest, up to the closing quote, is
  // read but dropped.
  let cut = false;
  const add = (t) => { if (!cut) text += t; };
  for (; j < s.length && s[j] !== "'"; j++) {
    if (s[j] !== '\\') { add(s[j]); continue; }
    const n = s[++j];
    if (n === undefined) break;
    if (Object.hasOwn(ANSI_C_SIMPLE, n)) { add(ANSI_C_SIMPLE[n]); continue; }
    let code = null;
    if (n === 'x') code = digits(/[0-9A-Fa-f]/, 2, 16);
    else if (n === 'u') code = digits(/[0-9A-Fa-f]/, 4, 16);
    else if (n === 'U') code = digits(/[0-9A-Fa-f]/, 8, 16);
    else if (/[0-7]/.test(n)) { j--; code = digits(/[0-7]/, 3, 8); }
    else if (n === 'c' && j + 1 < s.length) { const ch = s[++j]; code = ch === '?' ? 127 : ch.toUpperCase().charCodeAt(0) & 31; }
    if (code === 0) cut = true;
    else if (code !== null && code <= 0x10ffff) add(String.fromCodePoint(code));
    else add('\\' + n);
  }
  if (j >= s.length) ctx.unbalanced = true;
  return { text, end: Math.min(j, s.length) };
}

// Split a shell command line into simple commands (arrays of words). Quote-aware, so text inside
// quotes (a commit message, an echo) is never mistaken for a command; command substitutions
// (`$(...)`, backticks) are split out as commands of their own, since the shell runs them.
// ctx.unbalanced is set when a quote, `$(` or backtick never closes, or a heredoc delimiter never
// appears; the caller then falls back to a plain text scan, so a parsing gap can't hide a guarded
// command.
function splitCommands(input, depth = 0, ctx = scanContext()) {
  const commands = [];
  if (typeof input !== 'string') return commands;
  if (depth > MAX_DEPTH) { ctx.unbalanced = true; return commands; }
  charge(ctx.work, input.length + 1);
  const facts = wordFacts(ctx.work);
  let pending = []; // heredocs whose bodies start after the next newline
  let words = [];
  let word = null; // null = no word started
  // How each word was written (WORD_LITERAL, WORD_QUOTED_EXPANSION or WORD_EXPANSION), kept beside
  // `words` in facts.kinds, so a guarded position can tell a plain word from one the shell expands.
  let kinds = [];
  let kind = WORD_LITERAL;
  const mark = (k) => { kind |= k; };
  // The command reads a pipe (`... | bash`), or its standard input is redirected (`< f`, `<<EOF`, `<<<`).
  let piped = false;
  let fed = false;
  // A `>(...)` process substitution: the command it opens reads the outer command's output.
  let feedNext = false;
  // The next word is a redirection's target (`> out.log`, `2>&1`, `<<< "$x"`): a file name, a file
  // descriptor or data, never an argument of the command (a push's destination included). For `<<<`
  // its text is kept as the command's standard input.
  let dropNext = false;
  const endWord = () => {
    if (word === null) return;
    if (dropNext === 'herestring') facts.stdin.set(words, kind === WORD_LITERAL ? word + '\n' : null);
    if (dropNext) dropNext = false;
    else { words.push(word); kinds.push(kind); }
    word = null;
    kind = WORD_LITERAL;
  };
  const endCommand = (separator) => {
    endWord();
    dropNext = false;
    const had = words.length > 0;
    if (had) {
      ctx.work.depths.set(words, depth);
      facts.kinds.set(words, kinds);
      if (piped) facts.piped.add(words);
      if (fed) facts.fed.add(words);
      commands.push(words);
    }
    // A pipe still reaches the next command across an empty one: `|&` (its `&`), a line break
    // after `|`, or an opening `(` (`| (bash)`).
    piped = separator === '|' || (!had && piped) || (separator === '(' && feedNext);
    if (separator === '(') feedNext = false;
    fed = false;
    words = [];
    kinds = [];
  };
  // At a redirection operator (index at): a file descriptor number written right before it (`2>`) is
  // part of the operator. Returns the index of the operator's last character.
  const redirect = (at) => {
    if (word !== null && /^\d+$/.test(word)) { word = null; kind = WORD_LITERAL; }
    else endWord();
    let j = at;
    if (s[j] === '&') j++; // &> and &>>
    const op = s[j++];
    if (op === '>' && (s[j] === '>' || s[j] === '|' || s[j] === '&')) j++; // >> >| >&
    else if (op === '<' && (s[j] === '>' || s[j] === '&')) j++; // <> <&
    if (op === '<') fed = true;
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
    // ANSI-C quoting (`$'...'`): bash decodes its backslash escapes and the result is literal text.
    if (c === '$' && s[i + 1] === "'") {
      const q = ansiCString(s, i + 2, ctx);
      word = (word || '') + q.text;
      i = q.end;
      continue;
    }
    // Locale quoting (`$"..."`) is read as an ordinary double-quoted string.
    if (c === '$' && s[i + 1] === '"') { if (word === null) word = ''; continue; }
    if (c === '"') {
      let j = i + 1;
      let text = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        // Inside double quotes a backslash escapes only these (so `"C:\Program Files\..."` keeps
        // its backslashes, as bash does).
        if (s[j] === '\\' && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1])) { text += s[j + 1]; j++; continue; }
        if (s[j] === '$' && s[j + 1] === '(') {
          mark(WORD_QUOTED_EXPANSION);
          const close = matchParen(s, j + 2, ctx);
          sub(s.slice(j + 2, close));
          text += '$()';
          j = close;
          continue;
        }
        if (s[j] === '`') {
          mark(WORD_QUOTED_EXPANSION);
          const close = s.indexOf('`', j + 1);
          if (close === -1) ctx.unbalanced = true;
          const stop = close === -1 ? s.length : close;
          sub(s.slice(j + 1, stop));
          text += '``';
          j = stop;
          continue;
        }
        if (s[j] === '$' && SHELL_PARAMETER.test(s[j + 1] || '')) mark(WORD_QUOTED_EXPANSION);
        text += s[j];
      }
      if (j >= s.length) ctx.unbalanced = true;
      word = (word || '') + text;
      i = j;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      mark(WORD_EXPANSION);
      const close = matchParen(s, i + 2, ctx);
      sub(s.slice(i + 2, close));
      word = (word || '') + '$()';
      i = close;
      continue;
    }
    if (c === '`') {
      mark(WORD_EXPANSION);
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
      endCommand('\n');
      const p = skipHeredocBodies(s, i, pending, ctx, (body, h) => {
        // The body is the owning command's standard input (a heredoc with an unquoted delimiter is
        // expanded first, so its text is known only when it holds no expansion).
        const expands = !h.quoted && /[$`]/.test(body);
        facts.stdin.set(h.owner, expands ? null : body);
        if (!h.quoted) for (const text of bodySubstitutions(body, ctx)) sub(text);
      });
      pending = [];
      i = p - 1;
      continue;
    }
    if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>')) {
      if (c === '<' && s[i + 1] === '<') {
        if (s[i + 2] === '<') { endWord(); fed = true; dropNext = 'herestring'; i += 2; continue; } // here-string: its word is data
        const h = readHeredoc(s, i);
        if (h) { endWord(); fed = true; h.owner = words; pending.push(h); i = h.end - 1; continue; }
      }
      if (c !== '&' && s[i + 1] === '(') { // process substitution: `(` splits it out
        endWord();
        if (c === '<') fed = true;
        else feedNext = true;
        continue;
      }
      i = redirect(i);
      continue;
    }
    if (SEPARATORS.has(c)) {
      // `|` and `|&` pipe into the next command; `||` does not.
      const pipe = c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|';
      endCommand(pipe ? '|' : c);
      continue;
    }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    // An unquoted `$NAME`, `${...}` or special parameter, a brace expansion or a glob: the shell
    // rewrites this word before running it.
    if ((c === '$' && SHELL_PARAMETER.test(s[i + 1] || '')) || (c === '{' && braceExpansion(s, i))) mark(WORD_EXPANSION);
    if (c === '*' || c === '?' || c === '[') mark(WORD_GLOB);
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
// Whitespace PowerShell breaks words at besides space and tab (line ends are handled as line ends).
const PS_EXTRA_SPACE = /[\v\f\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;
// A group's source that is only plain quoted strings, comma-separated: `'gh'`, `"pr"`, `'pr','merge'`.
const PS_QUOTED_STRING = '(?:[\'‘’‚‛](?:[^\'‘’‚‛\\n]|[\'‘’‚‛]{2})*[\'‘’‚‛]|["“”„][^"“”„$`\\n]*["“”„])';
const PS_QUOTED_GROUP = new RegExp(`^[ \\t]*${PS_QUOTED_STRING}(?:[ \\t]*,[ \\t]*${PS_QUOTED_STRING})*[ \\t]*$`);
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
  // PowerShell also breaks words at vertical tab, form feed and every Unicode space separator
  // (no-break space, ideographic space and the rest).
  input = input.replace(PS_EXTRA_SPACE, ' ');
  let words = [];
  let word = null;
  // Each word's kind, as splitCommands records them: `'...'` and here-strings are literal; `$x` inside
  // a word or double quotes stays one word (WORD_QUOTED_EXPANSION); a word that is itself `$x`, `@x`
  // or a computed group may become several (WORD_EXPANSION).
  let kinds = [];
  let kind = WORD_LITERAL;
  const mark = (k) => { kind |= k; };
  const startWord = (k) => { if (word === null) mark(k); };
  let pipeInput = null;
  let startsWithLiteral = false;
  let dropNext = false; // the next word is a redirection's file (`> out.txt`, `2> $null`), not an argument
  // The command after a lone `&` is a call (`& $x`, `& (Get-Command gh)`), and one after a lone `|` reads a pipe.
  let callNext = false;
  let piped = false;
  const facts = wordFacts(ctx.work);
  if (!ctx.work.psCalls) ctx.work.psCalls = new WeakSet();
  const endWord = () => {
    if (word === null) return;
    if (dropNext) dropNext = false;
    else { words.push(word); kinds.push(kind); }
    word = null;
    kind = WORD_LITERAL;
  };
  const endCommand = (separator, lone = false) => {
    endWord();
    dropNext = false;
    if (words.length) {
      ctx.work.depths.set(words, depth);
      facts.kinds.set(words, kinds);
      if (pipeInput !== null) ctx.work.pipelineInputs.set(words, pipeInput);
      if (callNext) ctx.work.psCalls.add(words);
      if (piped) facts.piped.add(words);
      commands.push(words);
    }
    if (words.length || separator !== '\n') {
      callNext = separator === '&' && lone;
      piped = separator === '|' && lone;
    }
    if (separator === '|' && words.length === 1 && startsWithLiteral) pipeInput = words[0];
    else if (separator === '|' && words.length === 2 && /^write-output$/i.test(words[0])) pipeInput = words[1];
    else if (words.length || separator !== '\n') pipeInput = null;
    startsWithLiteral = false;
    words = [];
    kinds = [];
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
      startWord(WORD_PS_EXPRESSION);
      const end = psStringEnd(s, i, ctx);
      word = (word || '') + s.slice(i + 1, end).replace(/['‘’‚‛]{2}/g, "'");
      i = end;
      continue;
    }
    if (isOneOf(PS_DOUBLE, c)) {
      if (!words.length && word === null) startsWithLiteral = true;
      startWord(WORD_PS_EXPRESSION);
      const end = psStringEnd(s, i, ctx, sub);
      let value = s.slice(i + 1, end);
      if (/\$/.test(value)) mark(WORD_QUOTED_EXPANSION);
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
        startWord(WORD_PS_EXPRESSION);
        if (h.expandable && h.body.includes('$')) mark(WORD_QUOTED_EXPANSION);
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
      const single = innerCommands.length === 1 && innerCommands[0].length === 1;
      // A group whose source is only quoted text (`('gh')`, `@('pr','merge')`) is that text; anything
      // else (`(Get-Sub)`, an operator between strings) is a value the guard can't see.
      const literal = single && PS_QUOTED_GROUP.test(inner);
      const program = word === null && (!words.length || (words.length === 1 && words[0] === '.'));
      if (program && (callNext || words.length)) {
        // The program a call or dot-source runs: a plain value is read; anything else (`& (Get-Command gh)`)
        // is a computed program, kept as `$()` so the classifier refuses it.
        word = literal ? innerCommands[0][0] : '$()';
        mark(WORD_PS_EXPRESSION | (literal ? 0 : WORD_EXPANSION));
      } else if (word !== null || words.length) { // an argument: keep its value, or else its text, marked as computed
        if (!literal) mark(word === null ? WORD_EXPANSION | WORD_PS_EXPRESSION : WORD_QUOTED_EXPANSION);
        word = (word || '') + (single ? innerCommands[0][0] : `$(${inner})`);
      }
      i = close;
      continue;
    }
    if (c === '$' && s[i + 1] === '{') { // ${name} is a variable, not a script block
      mark(word === null ? WORD_EXPANSION | WORD_PS_EXPRESSION : WORD_QUOTED_EXPANSION);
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
      else if (words.length && !/^-[A-Za-z][^:]*$/.test(words[words.length - 1])) { word = words.pop() + PS_ARRAY_SEP; kind = kinds.pop(); }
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
    if (PS_SEPARATORS.has(c)) { endCommand(c, s[i + 1] !== c && s[i - 1] !== c); continue; }
    if (c === ' ' || c === '\t') {
      if (word === '--%') { // stop-parsing token: the rest of the line goes to the program as is
        endWord();
        let end = i;
        while (end < s.length && s[end] !== '\n' && s[end] !== '|') end++;
        for (const w of s.slice(i, end).split(/\s+/)) if (w) { words.push(w.replace(/"/g, '')); kinds.push(WORD_LITERAL); }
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
    // A variable (`$x`, `$env:X`) or splat (`@x`): a whole word that is one may become several
    // arguments (an array); inside a word it is text. A bare `*`, `?` or `[` is a wildcard.
    if ((c === '$' && /[A-Za-z0-9_:?^$]/.test(s[i + 1] || '')) || (c === '@' && word === null && /[A-Za-z_]/.test(s[i + 1] || ''))) {
      mark(word === null ? WORD_EXPANSION | WORD_PS_EXPRESSION : WORD_QUOTED_EXPANSION);
    }
    if (c === '*' || c === '?' || c === '[') mark(WORD_GLOB);
    if (c === '[' && word === null) mark(WORD_PS_EXPRESSION); // a type (`[IO.File]::...`) starts an expression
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
  const recorded = wordFacts(work).kinds.get(words);
  const fallback = (k) => wordKind(w, k, {});
  // An assignment's attached value (`$x=$(...)`, `$x='a'`) is an expression when it starts like one.
  const kinds = w.map((_, k) => (attached && k === 0
    ? fallback(0) | (/^[$@('"‘’‚‛“”„]/.test(attached) ? WORD_PS_EXPRESSION : 0)
    : recorded && recorded.length === words.length ? recorded[i + k - (attached ? 1 : 0)] : fallback(k)));
  if (!w.length) return { words: w, kinds };
  const prog = programName(w[0]);
  const rest = w.slice(1);
  if (prog === 'invoke-expression' || prog === 'iex') {
    const script = expressionScript(rest, work.pipelineInputs.get(words));
    if (!script) return { hit: wordFacts(work).piped.has(words) ? unreadable('Invoke-Expression on text from a pipe') : null };
    if (/[$@]/.test(script)) return { hit: unreadable('Invoke-Expression on a variable or computed text') };
    return { hit: scanCommand(script, depth + 1, 'ps', work) };
  }
  if (prog === 'start-process' || prog === 'saps' || prog === 'start') {
    const sp = startProcessWords(rest);
    if (sp && /[$@`]/.test(sp[0])) return { hit: unreadable('Start-Process with a program given as a variable or computed value') };
    return { hit: sp ? classifySimpleCommand(sp, depth + 1, 'ps', work) : null };
  }
  if (/^(?:invoke-command|icm|start-job|sajb|start-threadjob)$/.test(prog)) {
    // A literal `{ ... }` block is split out and checked; a block or script given any other way is not readable.
    const k = rest.findIndex((a) => /^-(?:scriptblock|sb|filepath|fp|file)(?::|$)/i.test(a));
    if ((k !== -1 && (rest[k].includes(':') || rest[k + 1] !== undefined)) || /^[$(@]/.test(rest[0] || '')) {
      return { hit: unreadable(`${prog} with a script block or script file the guard cannot read`) };
    }
    return { hit: null };
  }
  if (/^(?:set-alias|new-alias|sal|nal)$/.test(prog)) {
    // Any computed word (`$n`, `('g'+'')`, a splat) could be the alias's name.
    if (kinds.some((kd, k) => k > 0 && (kd & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)))) {
      return { hit: unreadable('an alias definition with a variable or computed value') };
    }
    let name;
    let value;
    let unknown = false;
    const positional = [];
    for (let k = 0; k < rest.length; k++) {
      const p = /^-([A-Za-z]+)(?::(.*))?$/.exec(rest[k]);
      if (!p) { positional.push(rest[k]); continue; }
      const param = p[1].toLowerCase();
      const takes = (full) => full.startsWith(param);
      if (takes('name') || takes('value')) {
        const v = p[2] !== undefined ? p[2] : rest[++k];
        if (param[0] === 'n') name = v; else value = v;
      } else if (['scope', 'option', 'description'].some(takes)) {
        if (p[2] === undefined) k++; // its value
      } else if (!['force', 'passthru', 'whatif', 'confirm'].some(takes)) {
        unknown = true; // a parameter the guard doesn't know: it can't tell names from values
      }
    }
    if (!work.psAliases) work.psAliases = new Map();
    // A parameter the guard doesn't know: it can't tell the name from the value.
    if (unknown) return { hit: unreadable('an alias definition with a parameter the guard does not know') };
    name ??= positional.shift();
    value ??= positional.shift();
    // A name from a pipe, a variable or an expression could be any program's: refused, since the
    // guard couldn't tell which later word runs through it.
    if (typeof name !== 'string' || !name || /[$@`(){}]/.test(name)) {
      return { hit: unreadable('an alias definition whose name the guard cannot read') };
    }
    work.psAliases.set(programName(name), typeof value === 'string' && !/[$@`(){}]/.test(value) ? value : null);
    return { hit: null };
  }
  // Aliases loaded from a file can't be read.
  if (prog === 'import-alias' || prog === 'ipal') return { hit: unreadable('aliases loaded from a file') };
  if (prog === 'cmd') return { hit: cmdCommand(flattenArrays(rest), depth, work, words) };
  return { words: w, kinds };
}

// `cmd /c ...` (also `/k`, `/r`, and Git Bash's `//c`): the command line it runs, read as Bash. Text
// cmd itself rewrites (`^`, `%name%`, `!name!`), arguments with no such switch, and cmd reading its
// commands from a pipe or a file are refused.
function cmdCommand(rest, depth, work, source) {
  const k = rest.findIndex((a) => /^\/\/?[ckr]/i.test(a));
  if (k === -1) {
    if (rest.every((a) => /^\/\/?[^\s/]/.test(a))) {
      const facts = wordFacts(work);
      // With only switches (`cmd`, `cmd /q`), cmd reads its commands from its input.
      if (facts.fed.has(source) || facts.stdin.has(source) || callHasPipe(work)) {
        return unreadable('`cmd` reading commands from a pipe or a file');
      }
      return null;
    }
    return unreadable('`cmd` with arguments the guard cannot read (write `cmd /c <command>`)');
  }
  if (/^\/\/?k/i.test(rest[k])) {
    const facts = wordFacts(work);
    if (facts.fed.has(source) || facts.stdin.has(source) || callHasPipe(work)) return unreadable('`cmd /k` reading commands from a pipe or a file');
  }
  const script = [rest[k].replace(/^\/\/?[ckr]/i, ''), ...rest.slice(k + 1)].join(' ').trimStart();
  if (/[\^%!]/.test(script)) return unreadable('`cmd` text with `^`, `%` or `!`, which cmd rewrites');
  return script ? scanCommand(script, depth + 1, 'bash', work) : null;
}

// git settings and environment variables whose value git runs as a command (a pager, an editor, an
// ssh command, a credential helper, a diff or merge driver), or that load settings from a file. Given on
// the git command (`-c`, `--config-env`) or set in the same call, they could run anything, so they are
// refused. A plain one-word program (`GIT_PAGER=cat`, `GIT_EDITOR=true`) is fine.
const GIT_RUNS_KEY = /^(?:credential\b|core\.(?:sshcommand|fsmonitor|pager|editor|askpass|hookspath|gitproxy)$|pager\.|diff\.(?:external$|.*\.(?:textconv|command)$)|filter\.|merge\..*\.driver$|sequence\.editor$|gpg\.|uploadpack\.packobjectshook$|remote\..*\.(?:uploadpack|receivepack|vcs)$|include\.|includeif\.|difftool\.|mergetool\.|trailer\.|core\.alternaterefscommand$|submodule\..*\.update$|sendemail\.|browser\.|man\.|web\.browser$|protocol\.|remote\..*\.url$)/i;
// Settings that may be given on the git command itself (`git -c user.name=x`, `git clone -c ...`):
// any other key is refused unless its value is empty.
const GIT_SAFE_KEY = /^(?:user\.(?:name|email)|color\.[\w.-]+|advice\.\w+|init\.defaultbranch|core\.(?:autocrlf|quotepath|safecrlf|filemode|ignorecase|longpaths|eol|whitespace|abbrev|symlinks|precomposeunicode|checkstat|preloadindex|untrackedcache|fscache)|safe\.directory|(?:commit|tag)\.gpgsign|pull\.(?:rebase|ff)|merge\.(?:conflictstyle|ff|renamelimit)|diff\.(?:noprefix|renames|algorithm|colormoved|mnemonicprefix|relative|statgraphwidth|renamelimit)|log\.(?:showsignature|date|decorate|follow|abbrevcommit|mailmap)|format\.pretty|status\.(?:showuntrackedfiles|short|branch|relativepaths|renames)|push\.(?:default|autosetupremote|followtags)|fetch\.(?:prune|parallel)|rebase\.(?:autosquash|autostash|updaterefs)|rerere\.enabled|gc\.auto|maintenance\.auto|protocol\.version|http\.(?:version|postbuffer|sslverify|lowspeedlimit|lowspeedtime)|i18n\.\w+|column\.ui|branch\.sort|grep\.(?:linenumber|patterntype|extendedregexp)|blame\.\w+|feature\.\w+|index\.\w+|submodule\.recurse|pack\.threads|checkout\.workers|core\.compression)$/i;
// The variables whose value git (or the pager it starts) runs as a command. Set in the same call, any
// value but one plain word is refused, and so is a name set some other way (`export`, `read`, `+=`).
// The GIT_ names are matched in any case (Windows names are not case-sensitive); the short names
// only as written, or after `env:`, so ordinary words in a message don't count.
// The pager or editor settings set to a plain program that runs nothing else.
const GIT_PLAIN_PROGRAM = /^(?:core\.(?:pager|editor)|pager\.[\w-]+|sequence\.editor)=(?:cat|less|more|true|false|:|off|on|no|yes|0|1)$/i;
const GIT_RUNS_ENV_NAMES = /(\$\{?(?:env:)?|\benv:[\\/]?|\b)(GIT_(?:PAGER|EDITOR|SEQUENCE_EDITOR|SSH_COMMAND|SSH|ASKPASS|EXTERNAL_DIFF|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR)|PAGER|EDITOR|VISUAL|SSH_ASKPASS|LESSOPEN|LESSCLOSE)(?![\w])/gi;
function gitRunsEnv(text) {
  for (const m of text.matchAll(GIT_RUNS_ENV_NAMES)) {
    const name = m[2];
    const viaEnv = /env:/i.test(m[1]);
    if (!/^GIT_/i.test(name) && !viaEnv && name !== name.toUpperCase()) continue;
    const after = text.slice(m.index + m[0].length);
    // `${NAME:=value}` and `${NAME=value}` assign it.
    if (m[1].startsWith('${') && /^:?=/.test(after)) return true;
    // A quote before the name (`env 'NAME=a b' git ...`, `export "NAME=..."`): only a plain one-word
    // value closed by the same quote passes.
    const before = text[m.index - 1];
    if (!m[1] && (before === "'" || before === '"') && /^=/.test(after)) {
      if (!new RegExp(`^=[\\w./:-]*${before}(?=[\\s;&|)]|$)`).test(after)) return true;
      continue;
    }
    const isRead = m[1].startsWith('$');
    const assign = /^\}?['"]?[ \t]*(\+?)=(?!=)[ \t]*/.exec(after);
    if (assign) {
      if (assign[1]) return true;
      if (!/^(['"]?)(?:[\w./:-]|\\(?=[\w.]))*\1(?=[\s;&|)]|$)/.test(after.slice(assign[0].length))) return true;
      continue;
    }
    if (isRead) continue;
    // Named on its own in a statement that can set it (`export NAME`, `read NAME`, `Set-Item env:NAME`).
    // Under `set -a` every assignment is exported, so any mention outside a read may set it.
    if (/(?:^|[\s;&|(])set\s+(?:-\w*a\w*|-o\s+allexport)\b/.test(text)) return true;
    const statement = text.slice(0, m.index).split(/[;&|\n]/).pop();
    if (/^\s*(?:\w+=\S*\s+)*(?:(?:builtin|command)\s+)?(?:export|read|declare|typeset|local|readonly|mapfile|readarray|getopts|for|select|set-item|si|new-item|ni|set-content|sc|copy-item|cpi|rename-item|rni|move-item|mi|set-variable|sv|new-variable|nv)\b/i.test(statement)
      || /(?:^|\s)-v\s*$/.test(statement)) return true;
  }
  // A process variable set by a name the guard can't read could be any of these.
  if (/setenvironmentvariable\s*\(\s*(?!['"‘’“”][\w]+['"‘’“”]\s*,)/i.test(text)) return true;
  return /setenvironmentvariable\s*\(\s*['"‘’“”]?(?:GIT_(?:PAGER|EDITOR|SEQUENCE_EDITOR|SSH_COMMAND|SSH|ASKPASS|EXTERNAL_DIFF|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR)|PAGER|EDITOR|VISUAL|SSH_ASKPASS|LESSOPEN|LESSCLOSE)\b/i.test(text);
}
// A settings file written in the same call as a git command, or git pointed at other settings.
const GIT_FILE_NAMES = /(?:\.git[\\/]+(?:config|hooks|info[\\/]+attributes)|\.gitconfig|\.gitattributes|\.gitmodules|\bgit[\\/]+(?:config|attributes)|--git-dir|\bGIT_DIR\b|\bGIT_COMMON_DIR\b)/i;
const FILE_WRITES = /(?:>|\btee\b|\bcp\b|\bmv\b|\bcopy\b|\bmove\b|\bln\b|\binstall\b|\bdd\b|\bpatch\b|\bsed\s+(?:-\w+\s+)*-i|set-content|add-content|out-file|new-item|copy-item|move-item|\bsc\b|\bac\b|\bni\b|writealltext|writefile|appendfile|writelines|write_text|write_bytes|\bfopen\b|\bopen\s*\(|\.write\()/i;
const GIT_HOME_ENV = /(?:(?:^|[^\w$])(?:env:)?|\$env:)(?:HOME|XDG_CONFIG_HOME|GIT_DIR|GIT_COMMON_DIR|GIT_CEILING_DIRECTORIES|GIT_ATTR_SOURCE|GIT_ALLOW_PROTOCOL|GIT_PROTOCOL_FROM_USER)['"]?[ \t]*=(?!=)/i;
const GIT_RUNS_CONFIG_ENV = /GIT_CONFIG_(?:KEY_\d+|PARAMETERS)\b[^\n;&|]*?(?:credential|core\.(?:sshcommand|fsmonitor|pager|editor|askpass|hookspath|gitproxy)|pager\.|diff\.|filter\.|merge\.|sequence\.editor|gpg\.|uploadpack|receivepack|include|difftool\.|mergetool\.|trailer\.|alternaterefscommand|submodule\.|sendemail\.|browser\.|man\.|web\.|protocol\.)/i;
const GIT_CONFIG_FILE_ENV = /(?:^|[^\w])(?:env:)?(?:GIT_CONFIG_(?:GLOBAL|SYSTEM)|GIT_CONFIG|GIT_CONFIG_(?:KEY|VALUE)_\d+|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT)['"]?\s*=\s*(?:["']?[$`(@]|[^\s;&|]*(?:\$|`))|(?:^|[^\w])(?:env:)?GIT_CONFIG(?:_GLOBAL|_SYSTEM)?['"]?\s*=/;
// GIT_CONFIG_PARAMETERS holding any key but an alias, in either of git's forms (`'key'='value'` or
// `'key=value'`), or a value the guard can't read.
function gitParametersNotAlias(text) {
  for (const m of text.matchAll(/GIT_CONFIG_PARAMETERS['"]?[ \t]*=[ \t]*("[^"]*"|'[^']*'|\S*)/gi)) {
    const value = m[1].replace(/^"|"$/g, '');
    if (/[$`]/.test(value)) return true;
    const tokens = [...value.matchAll(/(=?)'([^']*)'/g)];
    if (!tokens.length && value.trim()) return true;
    for (const t of tokens) if (!t[1] && !/^alias\.[\w-]+(?:=|$)/i.test(t[2])) return true;
  }
  return false;
}
function gitRunsProgram(rest, j, work) {
  for (let k = 0; k < j; k++) {
    const value = rest[k] === '-c' || rest[k] === '--config-env' ? String(rest[k + 1] ?? '')
      : rest[k].startsWith('--config-env=') ? rest[k].slice(13) : null;
    // A setting given as a variable or substitution could be any setting.
    // A setting whose name is a variable or substitution could be any setting.
    if (value !== null && /[$`{*?[]|^@/.test(value.split('=')[0])) return 'a git setting whose name is a variable or substitution';
    // Only plain settings may be given on the command; an empty value (`-c credential.helper=`) only
    // clears one. `--config-env` takes its value from a variable, so only a plain key is read there.
    // A push's settings are read by the push check (account-guard-push.js), aliases by the alias reader,
    // and a subcommand that may be an alias is read again with these settings once resolved.
    const known = rest[j] !== 'push' && GIT_COMMANDS.has(rest[j]);
    if (value !== null && (!known || /^alias\./i.test(value)) && GIT_RUNS_KEY.test(value.split('=')[0]) && !/^[^=]*=$/.test(value)) return 'a git setting that runs a program, given on the command';
    if (value !== null && known && !/^alias\./i.test(value) && !GIT_PLAIN_PROGRAM.test(value) && !GIT_SAFE_KEY.test(value.split('=')[0]) && !(rest[k] === '-c' && /^[^=]*=$/.test(value))) return `a git setting the guard does not allow on the command (${value.split('=')[0].slice(0, 40)}): set it in a separate step`;
  }
  const text = work.text || '';
  if (gitRunsEnv(text) || GIT_RUNS_CONFIG_ENV.test(text)) return 'a git pager, editor or other command set in the same call';
  if (gitParametersNotAlias(text)) return 'git settings given as environment variables in the same call';
  if (/ext::/i.test(text)) return 'a git `ext::` address, which runs a command';
  const writes = text.replace(/\d?>&\d|\d?>>?[ \t]*(?:\/dev\/null|\$null|nul)\b/gi, '');
  if (GIT_FILE_NAMES.test(text) && FILE_WRITES.test(writes)) return 'a git settings file or folder written in the same call as a git command';
  if (rest[j] === 'push') return null;
  // GIT_CONFIG_KEY_n and GIT_CONFIG_PARAMETERS naming anything but an alias (aliases are read).
  if (/GIT_CONFIG_KEY_\d+['"]?[ \t]*=[ \t]*(?!['"]?alias\.)/i.test(text)) return 'git settings given as environment variables in the same call';
  if (GIT_HOME_ENV.test(text)) return 'git pointed at another home, settings or repository folder in the same call';
  // Settings loaded from another file, or a setting's key or value given as a variable, in the same call.
  if (rest[j] !== 'push' && GIT_CONFIG_FILE_ENV.test(text)) return 'git settings from another file, or given as a variable, in the same call';
  return null;
}

// git options and subcommands that take a command line and run it through a shell (`git rebase -x`,
// `git bisect run`, `git submodule foreach`, `git filter-branch --tree-filter`, `--upload-pack`), and
// `git config` setting a key whose value git runs: the command line is checked like any other, and one
// given as a variable or substitution is refused. `ext::` addresses run a command too, so they are refused.
const GIT_RUNS_OPTION = {
  rebase: ['-x', '--exec'], difftool: ['-x', '--extcmd'],
  'filter-branch': ['--env-filter', '--tree-filter', '--index-filter', '--parent-filter', '--msg-filter', '--commit-filter', '--tag-name-filter', '--setup'],
  fetch: ['--upload-pack'], pull: ['--upload-pack'], clone: ['-u', '--upload-pack'], 'ls-remote': ['-u', '--upload-pack', '--exec'],
  archive: ['--exec'], push: ['--receive-pack', '--exec'], 'send-pack': ['--receive-pack', '--exec'], 'fetch-pack': ['--upload-pack', '--exec'],
  grep: ['-O', '--open-files-in-pager'], 'send-email': ['--to-cmd', '--cc-cmd', '--sendmail-cmd', '--header-cmd', '--smtp-server'],
};
// Options whose value, when given, is attached (`git grep -Ocode`, `--open-files-in-pager=code`).
const GIT_OPTIONAL_VALUE = new Set(['-O', '--open-files-in-pager']);
function gitCommandLines(sub, args, argKind, depth, work) {
  const hits = [];
  const check = (value, kind) => {
    if (kind !== WORD_LITERAL) return unreadable(`a command line for \`git ${sub}\` given as a variable or substitution`);
    const hit = scanCommand(String(value ?? '').replace(/^\s*!/, ''), depth + 1, 'bash', work);
    if (hit) hits.push(hit);
    return alwaysBlocked(hit) ? hit : null;
  };
  if (args.some((a) => /ext::/i.test(a))) return unreadable('a git `ext::` address, which runs a command');
  const opts = Object.hasOwn(GIT_RUNS_OPTION, sub) ? GIT_RUNS_OPTION[sub] : [];
  // git takes a long option by any unambiguous start (`--exe` for `--exec`), and short options grouped
  // (`-qx cmd`): both are read as the option they can be.
  const longOpt = (flag) => flag.length >= 3 && opts.find((o) => o.startsWith('--') && o.startsWith(flag));
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--') break;
    let r = null;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const opt = longOpt(eq > 0 ? a.slice(0, eq) : a);
      if (!opt) continue;
      if (eq > 0) r = check(a.slice(eq + 1), argKind(k));
      else if (!GIT_OPTIONAL_VALUE.has(opt)) r = check(args[++k], argKind(k));
    } else if (/^-[A-Za-z]/.test(a)) {
      for (let c = 1; c < a.length; c++) {
        const opt = `-${a[c]}`;
        if (!opts.includes(opt)) continue;
        if (c + 1 < a.length) r = check(a.slice(c + 1), argKind(k));
        else if (!GIT_OPTIONAL_VALUE.has(opt)) r = check(args[++k], argKind(k));
        break;
      }
    }
    if (r) return r;
  }
  if (sub === 'clone') {
    for (let k = 0; k < args.length && args[k] !== '--'; k++) {
      const a = args[k];
      const eq = a.indexOf('=');
      const long = a.startsWith('--') && a.length >= 4 && '--config'.startsWith(eq > 0 ? a.slice(0, eq) : a);
      const c = !a.startsWith('--') && /^-[A-Za-z]/.test(a) ? a.indexOf('c') : -1;
      const value = long ? (eq > 0 ? a.slice(eq + 1) : String(args[k + 1] ?? ''))
        : c > 0 ? (c + 1 < a.length ? a.slice(c + 1) : String(args[k + 1] ?? '')) : null;
      if (value === null) continue;
      const key = value.split('=')[0];
      if (/[$`{*?[]|^@/.test(key)) return unreadable('a git setting whose name is a variable or substitution');
      if (!GIT_SAFE_KEY.test(key) && !/^[^=]*=$/.test(value)) return unreadable(`a git setting the guard does not allow on the command (${key.slice(0, 40)}): set it in a separate step`);
    }
  }
  if (sub === 'bisect' && args[0] === 'run') {
    if (args.slice(1).some((a, n) => argKind(n + 1) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return unreadable('a command for `git bisect run` given as a variable or substitution');
    const r = check(args.slice(1).map(shellQuote).join(' '), WORD_LITERAL);
    if (r) return r;
  }
  if (sub === 'submodule') {
    const f = args.indexOf('foreach');
    if (f !== -1) {
      const cmd = args.slice(f + 1).filter((a) => !/^(?:--recursive|-q|--quiet)$/.test(a));
      const start = f + 1 + args.slice(f + 1).findIndex((a) => !/^(?:--recursive|-q|--quiet)$/.test(a));
      if (cmd.some((a, n) => argKind(start + n) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return unreadable('a command for `git submodule foreach` given as a variable or substitution');
      const r = check(cmd.join(' '), WORD_LITERAL);
      if (r) return r;
    }
  }
  if (sub === 'config') {
    // `git config [--global] <key> <value>` and `git config set <key> <value>`.
    const plain = [];
    for (let k = 0; k < args.length; k++) {
      if (/^(?:-f|--file|--blob|--type|--default|--comment|--value)$/.test(args[k])) { k++; continue; }
      if (!args[k].startsWith('-')) plain.push(k);
    }
    const at = args[plain[0]] === 'set' ? 1 : 0;
    const key = args[plain[at]];
    if (key !== undefined && plain.length > at + 1) {
      if (argKind(plain[at]) !== WORD_LITERAL) return unreadable('a `git config` key given as a variable or substitution');
      if (GIT_RUNS_KEY.test(key)) {
        const r = check(args[plain[at + 1]], argKind(plain[at + 1]));
        if (r) return r;
      }
    }
  }
  return pickHit(hits);
}

function programName(word) {
  return path.basename(String(word).replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
}

// True when gh's words from..j can't be read: an option or its value that the shell may split or
// rewrite (a quoted `"$REPO"` value is one word and fine), or a subcommand (word j) that isn't plain text.
function plainOptions(rest, restKind, from, j) {
  for (let k = from; k <= j && k < rest.length; k++) {
    if (k === j ? restKind(k) !== WORD_LITERAL || /^[$@]/.test(rest[k]) : (restKind(k) & (WORD_EXPANSION | WORD_GLOB)) !== 0) return true;
  }
  return false;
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
// GraphQL mutations that change repository settings, rulesets or branch protection, or move a branch.
const GRAPHQL_SETTINGS = /\b(?:updateRepository|archiveRepository|unarchiveRepository|transferRepository|deleteRepository|(?:create|update|delete)BranchProtectionRule|(?:create|update|delete)RepositoryRuleset|(?:create|update|delete)Environment|updateRepositoryWebCommitSignoffSetting|addCollaborator|updateTeamsRepository|(?:create|delete|update)DeployKey)\b/;
const GRAPHQL_REF_WRITE = /\b(?:createRef|updateRef|updateRefs|deleteRef|createCommitOnBranch|revertPullRequest|updatePullRequestBranch)\b/;

// REST routes (after `repos/{owner}/{repo}`) whose writes change repository settings, rulesets, branch
// protection, access or automation. A write is any method other than GET or HEAD.
const SETTINGS_ROUTE = /^(?:branches\/.+\/(?:protection|rename)(?:\/|$)|rulesets(?:\/|$)|rules(?:\/|$)|collaborators(?:\/|$)|invitations(?:\/|$)|teams(?:\/|$)|hooks(?:\/|$)|keys(?:\/|$)|environments(?:\/|$)|transfer$|pages(?:\/|$)|topics$|vulnerability-alerts$|automated-security-fixes$|private-vulnerability-reporting$|tags\/protection(?:\/|$)|properties(?:\/|$)|autolinks(?:\/|$)|interaction-limits$|immutable-releases$|code-scanning\/default-setup$|secret-scanning(?:\/|$)|actions\/(?:permissions|secrets|variables|runners|runner-groups|oidc|cache\/usage-policy)(?:\/|$)|actions\/workflows\/[^/]+\/(?:enable|disable)$|dependabot\/secrets(?:\/|$)|codespaces\/secrets(?:\/|$)|security-advisories(?:\/|$)|lfs$|forks$)/;
// REST routes that move a branch or tag outside `git push`: ref writes, file commits, merges into a branch.
const REF_WRITE_ROUTE = /^(?:git\/refs(?:\/|$)|contents\/|merge-upstream$|pulls\/[^/]+\/update-branch$)/;

// The arguments after `gh api`: a guarded hit for a write to a review, merge, settings or branch route,
// an `unreadable:` hit when the call can't be read as plain text, else null. `kindOf(k)` is how
// args[k] was written (WORD_*). A GET with no body, and any other endpoint, is left alone.
function classifyGhApi(args, kindOf = () => WORD_LITERAL) {
  let method = null;
  let methodKind = WORD_LITERAL;
  let body = false;
  let endpoint = null;
  let endpointKind = WORD_LITERAL;
  let fromFile = false;
  let dynamicField = false;
  let splits = false;
  const value = (k) => {
    if (kindOf(k) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) dynamicField = true;
    if (/^[^=]*=@/.test(String(args[k]))) fromFile = true;
  };
  for (let i = 0; i < args.length; i++) {
    // An unquoted expansion can become any number of words, flags included.
    if (kindOf(i) & WORD_EXPANSION) splits = true;
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq === -1 ? a : a.slice(0, eq);
      if (name === '--method') { method = eq === -1 ? args[i + 1] : a.slice(eq + 1); methodKind = kindOf(eq === -1 ? i + 1 : i); }
      if (API_BODY_OPTS.has(name)) body = true;
      if (name === '--input') fromFile = true;
      if (eq === -1 && API_VALUE_OPTS.has(name)) { if (API_BODY_OPTS.has(name)) value(i + 1); i++; }
      else if (API_BODY_OPTS.has(name)) value(i);
    } else if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const flag = `-${a[j]}`;
        if (!API_VALUE_OPTS.has(flag)) continue;
        const attached = j + 1 < a.length;
        const k = attached ? i : i + 1;
        const v = attached ? a.slice(j + 1).replace(/^=/, '') : args[++i];
        if (flag === '-X') { method = v; methodKind = kindOf(k); }
        if (API_BODY_OPTS.has(flag)) { body = true; value(k); }
        break; // the first value-taking short flag consumes the rest of the group
      }
    } else if (endpoint === null) {
      endpoint = a;
      endpointKind = kindOf(i);
    }
  }
  if (methodKind !== WORD_LITERAL && method != null) return unreadable('the gh api method is a variable or substitution');
  if (endpoint === null) return splits ? unreadable('a gh api argument is an unquoted variable, substitution or expansion') : null;
  const verb = (method ? String(method) : body ? 'POST' : 'GET').toUpperCase();
  if (verb === 'GET' || verb === 'HEAD') return splits ? unreadable('a gh api argument is an unquoted variable, substitution or expansion') : null;
  const route = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').replace(/^api\/v3\//i, '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  // Reviews and merges are created by POST or PUT (a DELETE removes a pending review or turns auto-merge off).
  if (verb === 'POST' || verb === 'PUT') {
    if (/(^|\/)reviews(\/|$)/.test(route)) return 'gh api review';
    if (/(^|\/)pulls\/[^/]+\/merge$/.test(route) || /(^|\/)merges$/.test(route) || /(^|\/)ccr\/auto_merge$/.test(route)) return 'gh api merge';
  }
  if (endpointKind & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) return unreadable('a gh api write whose endpoint is a variable or substitution');
  // An unquoted expansion can become any number of words, flags included: only a plain read is left alone.
  if (splits) return unreadable('a gh api argument is an unquoted variable, substitution or expansion');
  if (route === 'graphql') {
    if (fromFile || dynamicField) return unreadable('a GraphQL write whose query comes from a file or a variable');
    const text = args.join(' ');
    const m = GRAPHQL_REVIEW_MERGE.exec(text);
    if (m) return /review/i.test(m[0]) ? 'gh api review' : 'gh api merge';
    if (GRAPHQL_SETTINGS.test(text)) return SETTINGS_HIT;
    if (GRAPHQL_REF_WRITE.test(text)) return REF_WRITE_HIT;
    return null;
  }
  if (/(^|\/)reviews(\/|$)/.test(route) || /(^|\/)pulls\/[^/]+\/merge$/.test(route) || /(^|\/)merges$/.test(route) || /(^|\/)ccr\/auto_merge$/.test(route)) return null;
  // `{owner}` and `{repo}` are gh's own placeholders for the current repository.
  // A repository by owner and name, or by its numeric id (`repositories/123/...`).
  const repo = /^(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+)(?:\/(.*))?$/.exec(route);
  if (repo) {
    const tail = repo[1] || '';
    if (tail === '' || SETTINGS_ROUTE.test(tail)) return SETTINGS_HIT;
    if (REF_WRITE_ROUTE.test(tail)) return REF_WRITE_HIT;
    return null;
  }
  // Organization and enterprise settings, and repositories moved or removed through them.
  if (/^(?:orgs|enterprises)\//.test(route)) return SETTINGS_HIT;
  return null;
}

// What a simple command does, if it's one we guard: 'git push', 'gh pr create', 'gh pr ready',
// 'gh pr review', 'gh pr merge', 'gh api review', 'gh api merge', SETTINGS_HIT, REF_WRITE_HIT,
// TOKEN_HIT, or an `unreadable: <why>` hit. `mode` is the shell that runs it: 'bash' (the Bash tool)
// or 'ps' (the PowerShell tool).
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

// gh's own top-level commands (gh 2.x `gh help`, its default aliases `co` and `at`, and the plural
// spellings it accepts). Any other first word is a gh alias or an extension, which the guard can't read.
const GH_COMMANDS = new Set(('accessibility a11y actions agent-task alias api at attestation auth browse cache co '
  + 'codespace codespaces completion config copilot credits cs extension extensions ext gist gists gpg-key help '
  + 'issue issues label labels licenses org orgs pr preview project projects release releases repo repos ruleset '
  + 'rulesets rs run runs search secret secrets ssh-key status variable variables version workflow workflows').split(' '));
// gh commands that change repository settings, access, secrets or automation.
const GH_SETTINGS = {
  repo: new Set(['edit', 'delete', 'rename', 'archive', 'unarchive', 'sync', 'deploy-key', 'autolink']),
  secret: new Set(['set', 'delete', 'remove']), variable: new Set(['set', 'delete', 'remove']),
  workflow: new Set(['enable', 'disable']), ruleset: new Set(['create', 'edit', 'delete', 'update']),
};
for (const [plural, one] of [['repos', 'repo'], ['secrets', 'secret'], ['variables', 'variable'], ['workflows', 'workflow'], ['rulesets', 'ruleset'], ['rs', 'ruleset']]) GH_SETTINGS[plural] = GH_SETTINGS[one];

// Programs that only read or print their arguments: a later word such as `gh` or `git` is data to them.
const DATA_COMMANDS = new Set(('echo printf grep egrep fgrep rg ag ack cat head tail less more wc sort uniq cut tr '
  + 'which where whereis type man help file stat ls dir test [ [[ basename dirname realpath readlink du tree diff cmp '
  + 'comm jq yq column nl fold fmt write-host write-output select-string sls get-content gc get-help get-command gcm '
  + 'findstr set-content add-content out-file tee mkdir touch rm rmdir cp mv ln chmod chown true false sleep date '
  + 'export unset local declare readonly typeset shift return exit break continue wait read').split(' '));
// Programs that run a later argument as a shell command line (`watch 'cmd'`, `script -c 'cmd'`, `trap 'cmd' EXIT`).
const STRING_RUNNERS = new Set(['watch', 'script', 'su', 'runuser', 'flock', 'parallel', 'trap', 'screen', 'tmux', 'xterm', 'sg']);
// Programs that run commands from their standard input when given no script (`echo cmd | bash`).
const STDIN_RUNNERS = new Set(['at', 'batch']);
// Interpreters whose inline code (`node -e`, `python -c`, `perl -e`, `awk '...'`) or standard input
// can start programs or reach GitHub. Code that does either is refused (inlineCodeRefusal).
const INTERPRETERS = new Set(['node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'python2', 'py', 'pythonw',
  'perl', 'ruby', 'php', 'awk', 'gawk', 'mawk', 'nawk', 'lua', 'tclsh', 'rscript', 'osascript', 'jshell']);
const CODE_STARTS_PROGRAMS = /child_process|\bexec(?:Sync|File|FileSync)?\s*\(|\bspawn(?:Sync)?\s*\(|\bfork\s*\(|subprocess|\bos\s*\.\s*(?:system|popen|exec|spawn|posix_spawn|startfile)|\bPopen\b|\bsystem\s*\(|\bpopen\s*\(|\bqx\b|Process\s*\.\s*Start|ProcessBuilder|Runtime\s*\.\s*getRuntime|shell_exec|passthru|proc_open|pcntl_exec|Deno\s*\.\s*(?:Command|run)|Bun\s*\.\s*spawn|\bpty\b|ctypes|__import__|importlib|getattr\s*\(|\beval\s*\(|\bFunction\s*\(|getBuiltinModule|process\s*\.\s*binding|createRequire|\bimport\s*\(|require\s*\(\s*[^'"`\s)]|require\s*\[|globalThis\s*\[|process\s*\[|(?<!\|)\|(?!\|)\s*["']|["']\s*\|\s*getline|api\.github\.com|do\s+shell\s+script/i;

const unreadable = (why) => `${UNREADABLE}: ${why}`;

// Why a program word that is not plain text can't be read, or null when it can: an expansion only
// in its folder part, of a variable the call doesn't set (`"$CLAUDE_PROJECT_DIR/scripts/x.sh"`), with a
// plain file name, is read by that name. Anything else (`$X`, `$(echo gh)`, `gh${IFS}pr`, `{gh,}`) is not.
function dynamicProgram(word, kind, mode, work) {
  const text = String(word);
  const cut = Math.max(text.lastIndexOf('/'), mode === 'ps' || process.platform === 'win32' ? text.lastIndexOf('\\') : -1);
  const base = text.slice(cut + 1);
  const why = 'the program name is a variable, substitution or expansion';
  if (cut === -1 || !base || /[$`{}*?[\]@()]/.test(base)) return why;
  if (mode === 'ps') return null; // PowerShell never splits a variable's value into more words
  if (kind & WORD_GLOB) return why;
  if (!(kind & WORD_EXPANSION)) return null; // only inside double quotes: one word, the file name plain
  // Unquoted: each expansion must be a variable from the hook's own environment, with no character
  // that would split or glob, that this call doesn't set.
  const folder = text.slice(0, cut);
  if (/[`]|\$\(/.test(folder)) return why;
  for (const m of folder.matchAll(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)|(.?))/g)) {
    const name = m[1] || m[2];
    if (!name || name === 'IFS') return why;
    const value = process.env[name];
    if (typeof value !== 'string' || /[\s*?[\]{}]/.test(value)) return why;
    if (new RegExp(`(?:^|[^A-Za-z0-9_])(?:${name}\\s*=|(?:read|for|declare|typeset|local|export|readonly|getopts|mapfile|readarray|printf\\s+-v)\\b[^;&|\\n]*\\b${name}\\b)`).test(work.text || '')) return why;
  }
  return null;
}

// Inline interpreter code that may start a program or reach GitHub, or code the guard can't read.
// Inline code that makes web requests and reads the environment could send GitHub's API a token
// from it, whatever address it builds, so the two together are refused.
const CODE_WEB = /\b(?:urllib\d?|http\.client|httplib\d?|requests|aiohttp|httpx|socket|fetch|XMLHttpRequest|axios|undici|got|https?\s*\.\s*(?:request|get)|net\/https?|Net::HTTP|LWP|HTTP::Tiny|HTTP::Request|IO::Socket|open-uri|URI\.open|Faraday|curl_\w+|fsockopen|stream_context_create|file_get_contents|Invoke-WebRequest|Invoke-RestMethod|WebClient|HttpClient)\b/i;
const CODE_ENV = /\b(?:environ|getenv|ENV\s*[\[.(]|process\s*\.\s*env|Deno\s*\.\s*env|Bun\s*\.\s*env|%ENV|\$ENV\b|\$_ENV|\$_SERVER|os\.Getenv|System\.getenv|\bprocess\b|\benv\b)/i;
function inlineCodeRefusal(prog, code, kind) {
  if (code === null || (kind & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return unreadable(`\`${prog}\` code that comes from a variable, a substitution or a pipe`);
  if (CODE_WEB.test(code) && CODE_ENV.test(code)) return unreadable(`\`${prog}\` code that reads the environment and makes web requests (write the request with gh or curl instead)`);
  if (CODE_STARTS_PROGRAMS.test(code) || (/^(?:perl|ruby|php)$/.test(prog) && (code.includes('`') || /%x[^\w\s]/.test(code)))
    || (/^(?:perl|ruby)$/.test(prog) && /\b(?:system|exec\w*|spawn|fork|open\w*|popen\w*|syscall|readpipe|IO\s*\.\s*popen|Open3|IPC|PTY|Kernel|Process|eval|send|public_send|__send__|instance_eval|class_eval|module_eval)\b/.test(code))
    || (prog === 'tclsh' && /\b(?:exec|open)\b/.test(code))) {
    return unreadable(`\`${prog}\` code that starts programs or calls GitHub directly`);
  }
  return null;
}

// A path that reads standard input: `-`, or anything under /dev or /proc (`/dev/stdin`, `/dev/fd/0`,
// `/proc/self/fd/0`).
const STDIN_PATH = /^(?:-|\/+(?:dev|proc)(?:\/|$))/;
// A call that only prints the program's version or help.
function infoOnly(prog, rest) {
  if (rest.length !== 1) return false;
  const w = rest[0];
  if (w === '--version' || w === '--help') return true;
  if (/^(?:node|nodejs|bun|deno|perl|ruby|php)$/.test(prog)) return w === '-v';
  if (/^(?:python[23]?|py|pythonw)$/.test(prog)) return w === '-V';
  if (POWERSHELLS.has(prog)) return /^-v(?:ersion)?$/i.test(w);
  return false;
}
// The modules an interpreter call loads from its command line, as { code, kind }.
function interpreterModules(prog, rest, kindOf) {
  const re = /^(?:perl)$/.test(prog) ? /^-[Mm](-?)([^]*)$/
    : prog === 'ruby' ? /^-r()([^]*)$/
      : /^(?:node|nodejs|bun|deno)$/.test(prog) ? /^(?:-r|--require|--import|--loader|--experimental-loader|--preload)()(?:=([^]*))?$/ : null;
  if (!re) return [];
  const out = [];
  for (let k = 0; k < rest.length; k++) {
    if (rest[k] === '--') break;
    const m = re.exec(rest[k]);
    if (!m) continue;
    if (m[2]) out.push({ code: m[2], kind: kindOf(k) });
    else { out.push({ code: rest[k + 1] ?? '', kind: kindOf(k + 1) }); k++; }
  }
  return out;
}

// Options that take the next word as their value, by interpreter.
const INTERP_VALUE_OPTS = {
  python: /^-[WXQ]$|^--check-hash-based-pycs$/,
  node: /^(?:-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--input-type|--inspect-port|--env-file|--title|--disable-warning)$/,
  perl: /^-[IiCdDlx]$/, ruby: /^-[IrCEFx]$/, php: /^-[cdz]$/,
};
// The index of the script file an interpreter call runs (its first plain word, skipping option values), or -1.
function interpreterScriptIndex(prog, rest) {
  const kind = /^(?:python[23]?|py|pythonw)$/.test(prog) ? 'python' : /^(?:node|nodejs|bun)$/.test(prog) ? 'node' : prog;
  const values = Object.hasOwn(INTERP_VALUE_OPTS, kind) ? INTERP_VALUE_OPTS[kind] : null;
  for (let k = 0; k < rest.length; k++) {
    if (rest[k] === '--') return prog === 'php' ? -1 : k + 1 < rest.length ? k + 1 : -1;
    if (!rest[k].startsWith('-')) return k;
    if (values && values.test(rest[k])) k++;
  }
  return -1;
}

// The inline code an interpreter call runs: { code, kind } (code null when it can't be read), or null
// when it runs a script file or nothing at all.
function interpreterCode(prog, rest, kindOf, stdin, readsPipe) {
  if (infoOnly(prog, rest)) return null;
  const flagged = (re) => {
    for (let k = 0; k < rest.length; k++) {
      const w = rest[k];
      if (w === '--') break;
      const m = re.exec(w);
      if (m) return m[1] ? { code: m[1], kind: kindOf(k) } : { code: rest[k + 1] ?? '', kind: kindOf(k + 1) };
      // Every word is read, not only the options before the first plain word: an option's value
      // (`python3 -W ignore -c ...`) would otherwise hide the code.
    }
    return undefined;
  };
  let found;
  if (/^(?:node|nodejs|bun)$/.test(prog)) found = flagged(/^(?:-e|--eval|-p|--print|-pe)(?:=([^]*))?$/);
  else if (prog === 'deno') found = rest[0] === 'eval' ? { code: rest[1] ?? '', kind: kindOf(1) } : undefined;
  else if (/^(?:python[23]?|py|pythonw)$/.test(prog)) found = flagged(/^-[A-Za-z]*c([^]+)?$/);
  else if (/^(?:perl|ruby)$/.test(prog)) found = flagged(/^-[A-Za-z]*[eE]([^]+)?$/);
  else if (prog === 'php') found = flagged(/^-r([^]+)?$/);
  else if (/^(?:lua|rscript|jshell)$/.test(prog)) found = flagged(/^(?:-e|--expr)([^]+)?$/);
  else if (prog === 'osascript') found = flagged(/^-e([^]+)?$/);
  else if (/^(?:awk|gawk|mawk|nawk)$/.test(prog)) {
    let k = 0;
    while (k < rest.length && rest[k].startsWith('-') && rest[k] !== '--') {
      if (/^-(?:f|-file)/.test(rest[k])) return null; // a program file
      k += /^-[Fv]$/.test(rest[k]) ? 2 : 1;
    }
    if (rest[k] === '--') k++;
    found = k < rest.length ? { code: rest[k], kind: kindOf(k) } : undefined;
  }
  // Interactive mode reads standard input after the inline code or script (`python3 -ic pass`,
  // `node -i`), and so do Python's own console and debugger modules (`python3 -m code`).
  const isPython = /^(?:python[23]?|py|pythonw)$/.test(prog);
  const scriptAt = interpreterScriptIndex(prog, rest);
  const opts = rest.slice(0, scriptAt === -1 ? rest.length : scriptAt);
  const interactive = (isPython && (opts.some((w) => /^-[A-Za-z]*i/.test(w) && !w.startsWith('--'))
      || rest.some((w, k) => /^-[A-Za-z]*m$/.test(w) && /^(?:code|pdb|idlelib|IPython|ptpython|bpython|asyncio)\b/.test(rest[k + 1] || ''))))
    || (/^(?:node|nodejs|bun|deno)$/.test(prog) && opts.some((w) => /^(?:-i|--interactive)$/.test(w))) || (/^(?:deno)$/.test(prog) && rest[0] === 'repl')
    || (prog === 'php' && opts.includes('-a'));
  if (interactive && (stdin !== undefined || readsPipe)) {
    if (typeof stdin === 'string') return { code: `${found ? found.code : ''}\n${stdin}`, kind: found ? found.kind : WORD_LITERAL };
    return { code: null, kind: WORD_LITERAL };
  }
  if (found) return found;
  // No inline code: a script file, or code on standard input (`python3 - <<EOF`, `cat x.js | node`).
  // php takes the words after `--` as arguments, so `php -- x` reads its code from standard input.
  const dashes = rest.indexOf('--');
  const script = prog === 'php' && dashes !== -1 && (scriptAt === -1 || scriptAt > dashes) ? undefined : scriptAt === -1 ? undefined : rest[scriptAt];
  if (script !== undefined && !STDIN_PATH.test(script)) return null;
  if (typeof stdin === 'string') return { code: stdin, kind: WORD_LITERAL };
  if (stdin === null || readsPipe) return { code: null, kind: WORD_LITERAL };
  return null;
}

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

// `curl`, `wget`, HTTPie and PowerShell's web cmdlets: a request to GitHub's API that writes. The guard
// reads GitHub writes only through gh, so these are refused (use `gh api`).
const WEB_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm']);
const GITHUB_API_URL = /(?:^|[/@.])api\.github\.com|github\.com\/api\/|\/api\/v3\/|\/api\/graphql/i;
// Why a request is refused, or null: a write to GitHub's API, or a write whose address (or, in
// PowerShell, whose whole request through a splat) the guard can't read.
function webWrite(prog, rest, restKind) {
  const text = rest.join(' ');
  const ps = /^(?:invoke-webrequest|iwr|invoke-restmethod|irm)$/.test(prog);
  if (ps && rest.some((w) => /^@\w/.test(w))) return `a ${prog} request given through a splat the guard cannot read`;
  if (prog === 'curl' && /(?:^|\s)(?:-[A-Za-z]*K|--config)(?:\s|=|$|\S)/.test(text)) return 'a curl request whose options come from a file';
  if (prog === 'wget' && /(?:^|\s)(?:-[A-Za-z]*[ie]|--input-file|--config|--execute)(?:\s|=|$|\S)/.test(text)) return 'a wget request whose addresses or options come from a file';
  let writes;
  if (prog === 'curl') {
    writes = /(?:^|\s)(?:-[A-Za-z]*X\s*|--request[\s=])(?!GET\b|HEAD\b)\S|(?:^|\s)(?:--data\S*|--json|--form\S*|--upload-file)(?:\s|=|$)|(?:^|\s)-[A-Za-z]*[dFT]/.test(text);
  } else if (prog === 'wget') {
    writes = /--method[\s=](?!GET\b|HEAD\b)|--(?:post|body)-(?:data|file)/i.test(text);
  } else if (ps) {
    writes = /(?:^|\s)-(?:me|cus)\w*(?:\s*:\s*|\s+)(?:['"]?(?!get\b|head\b)\w|[$@(])|(?:^|\s)-(?:b|infi|for)\w*(?=[\s:]|$)/i.test(text);
  } else {
    writes = /^(?:POST|PUT|PATCH|DELETE)$/i.test(rest.find((w) => !w.startsWith('-')) || '') || rest.some((w) => /^[^=:/]+:?=/.test(w));
  }
  if (!writes) return null;
  if (rest.some((w) => GITHUB_API_URL.test(w))) return `a write to GitHub's API through ${prog} (use \`gh api\`, which the guard reads)`;
  // A write to an address the guard can't read could be one to GitHub's API.
  const dynamic = rest.some((w, k) => !w.startsWith('-') && (/^[$@]/.test(w) || (restKind(k) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) !== 0));
  if (dynamic) return `a ${prog} write whose address or options are a variable or substitution (write the address out)`;
  // A curl write with no address on the command takes it from a settings file (`.curlrc`).
  if (prog === 'curl' && !rest.some((w) => /:\/\/|^(?:[\w-]+\.)+[A-Za-z]{2,}(?::\d+)?(?:\/|$)|^localhost(?::\d+)?(?:\/|$)/i.test(w))) {
    return 'a curl write with no address on the command (write the address out)';
  }
  return null;
}

function classifySimpleCommand(words, depth, mode, work, wrap = null) {
  if (depth > MAX_DEPTH) throw new ScanLimit('the command exceeded the supported shell nesting depth');
  charge(work, words.length + 1);
  const source = words;
  const facts = wordFacts(work);
  // PowerShell: a command started by the call operator (`& x`) or dot-source (`. x`). Without one, a
  // statement that starts with `$x` is an expression, not a program call.
  let call = mode !== 'ps';
  if (mode === 'ps') {
    call = (work.psCalls && work.psCalls.has(source)) || words[0] === '.';
    const f = powerShellForms(words, depth, work);
    if (!f.words) return f.hit;
    // Array elements (`'pr','merge'`) become words of their own, each with its array's kind.
    const flatKinds = [];
    words = f.words.flatMap((w, k) => {
      const parts = w.includes(PS_ARRAY_SEP) ? w.split(PS_ARRAY_SEP).filter(Boolean) : [w];
      for (let n = 0; n < parts.length; n++) flatKinds.push(f.kinds[k] & ~WORD_PS_EXPRESSION | (n === 0 ? f.kinds[k] & WORD_PS_EXPRESSION : 0));
      return parts;
    });
    facts.kinds.set(words, flatKinds);
  }
  const kindOf = (k) => wordKind(words, k, work);
  // xargs and find -exec add words the guard can't see: { replace } names the placeholder, if any.
  let appended = wrap;
  let i = 0;
  const assigned = [];
  // `env` with no command prints the whole environment, a GitHub token included.
  let envPrints = false;
  // Leading `VAR=value` assignments, wrappers like sudo, and `env [-opts] [VAR=value]`.
  for (;;) {
    if (i >= words.length) return envPrints ? TOKEN_HIT : null;
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { assigned.push(w.slice(0, w.indexOf('='))); i++; continue; }
    if (PREFIX_WORDS.has(w)) { i++; continue; }
    const prog = programName(w);
    if (prog === 'env' || prog === 'xargs') {
      let splitString;
      let replace = null;
      i = wrappedCommand(words, i + 1, prog === 'env' ? ENV_VALUE_OPTS : XARGS_VALUE_OPTS, (flag, value) => {
        if (flag === '-S' || flag === '--split-string') splitString = value;
        if (prog === 'env' && (flag === '-C' || flag === '--chdir')) work.dirChanges++;
        if (prog === 'xargs' && (flag === '-I' || flag === '--replace')) replace = value || '{}';
      });
      if (prog === 'xargs') appended = { replace };
      envPrints = prog === 'env' && !splitString;
      if (splitString) {
        const ctx = scanContext(work);
        const [args] = splitCommands(splitString, depth + 1, ctx);
        if (args) return classifySimpleCommand([...args, ...words.slice(i)], depth + 1, 'bash', work, appended);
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

  // The program word itself must be plain text (or a plain file name under a known folder).
  const progKind = kindOf(i);
  const recordedKinds = facts.kinds.get(words);
  const expression = mode === 'ps' && (recordedKinds && recordedKinds.length === words.length
    ? (recordedKinds[i] & WORD_PS_EXPRESSION) !== 0
    : /^[$@'"‘’‚‛“”„]/.test(words[i]));
  // A PowerShell statement that starts with a quoted string, `$x`, `@x`, a group, a number or an
  // operator (`!$x`, `-$x`, `++$i`) is an expression, not a call; any other first word
  // (`C:\Program?Files\...\gh.exe`, `D:\Tools\$env:USERNAME\gh.exe`) is a program PowerShell looks up.
  if (!call && !expression && !/^[!+\-]|^\d(?![^\\/]*[\\/])/.test(words[i])) call = true;
  if (progKind !== WORD_LITERAL && !(mode === 'bash' && /^\[\[?$/.test(words[i]))) {
    if (!call) return null;
    const why = dynamicProgram(words[i], progKind, mode, work);
    if (why) return unreadable(why);
  }
  if (appended && appended.replace && words[i].includes(appended.replace)) return unreadable('the program name comes from xargs or find input');

  // An alias this call defines is read through its value (`alias g='gh pr'` in Bash, `Set-Alias g gh`
  // in PowerShell).
  const aliases = mode === 'ps' ? work.psAliases : work.shellAliases;
  const aliasKey = mode === 'ps' ? programName(words[i]) : words[i];
  if (aliases && aliases.has(aliasKey)) {
    const value = aliases.get(aliasKey);
    if (value === null) return unreadable('an alias whose value the guard could not read');
    if (depth >= MAX_DEPTH) return unreadable('an alias loop, or nesting too deep');
    if (mode === 'ps') return classifySimpleCommand([value, ...words.slice(i + 1)], depth + 1, 'ps', work, appended);
    return scanCommand([value, ...words.slice(i + 1).map(shellQuote)].join(' '), depth + 1, 'bash', work);
  }

  let prog = programName(words[i]);
  let rest = words.slice(i + 1);
  const restKind = (k) => kindOf(i + 1 + k);

  if (mode === 'bash' && prog === 'alias') {
    if (!work.shellAliases) work.shellAliases = new Map();
    for (let k = 0; k < rest.length; k++) {
      const eq = rest[k].indexOf('=');
      const name = eq < 0 ? rest[k] : rest[k].slice(0, eq);
      // A name from a variable or substitution could be any program's.
      if (restKind(k) !== WORD_LITERAL && (eq <= 0 || /[$`*?[{]/.test(name))) return unreadable('an alias definition whose name the guard cannot read');
      if (eq <= 0) continue;
      work.shellAliases.set(name, restKind(k) === WORD_LITERAL ? rest[k].slice(eq + 1) : null);
    }
    return null;
  }

  // Commands that print the whole environment, a GitHub token included (`printenv`, `export -p`, a bare `set`).
  if (mode === 'bash' && (prog === 'printenv' || prog === 'export' || prog === 'declare' || prog === 'typeset')
    && rest.every((w) => w.startsWith('-')) && (prog !== 'declare' && prog !== 'typeset' || rest.length === 0 || rest.some((w) => /^-[A-Za-z]*[px]/.test(w)))) return TOKEN_HIT;
  if (mode === 'bash' && prog === 'set' && rest.length === 0) return TOKEN_HIT;
  if (mode === 'ps' && (PS_ITEM_WRITERS.has(prog) || PS_LOCATION.has(prog))) {
    const why = psPathUnreadable(prog, rest, restKind, work);
    if (why) return unreadable(why);
  }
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
  if ((prog === 'source' || prog === '.') && mode === 'bash') {
    // A script file is outside what the guard reads; text it can't see (`source <(...)`, `. /dev/stdin`) is refused.
    if (!rest.length || facts.fed.has(source) || facts.piped.has(source) || /^\/dev\/(?:stdin|fd\/)/.test(rest[0]) || (restKind(0) & WORD_EXPANSION)) {
      return unreadable('`source` of text the guard cannot read');
    }
    return null;
  }
  if (prog === 'cmd' && mode === 'bash') return cmdCommand(rest, depth, work, source);
  if (prog === 'find') {
    // `find ... -exec cmd {} ;` runs cmd with each file name in place of `{}`.
    let hits = [];
    for (let k = 0; k < rest.length; k++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(rest[k])) continue;
      let end = k + 1;
      while (end < rest.length && rest[end] !== ';' && rest[end] !== '+') end++;
      const hit = classifySimpleCommand(rest.slice(k + 1, end), depth + 1, mode, work, { replace: '{}' });
      if (hit) hits.push(hit);
      k = end;
    }
    return pickHit(hits);
  }

  // git's own programs (`git-push`, Git for Windows' libexec\git-core) are git subcommands.
  if (/^git-credential(?:-|$)/.test(prog)) return TOKEN_HIT;
  const gitProgram = /^git-([a-z][a-z-]*)$/.exec(prog);
  if (gitProgram && (GIT_COMMANDS.has(gitProgram[1]) || gitProgram[1] === 'subtree')) {
    return classifySimpleCommand(['git', gitProgram[1], ...rest], depth + 1, mode, work, appended);
  }
  if (prog === 'git') {
    const j = skipOptions(rest, 0, GIT_VALUE_OPTS);
    if (j >= rest.length) return appended ? unreadable('git with its subcommand from xargs or find input') : null;
    if (restKind(j) !== WORD_LITERAL || /[$@`]/.test(rest[j])) {
      work.dynamicGit = true;
      return unreadable('the git subcommand is a variable, substitution or expansion');
    }
    if (appended && appended.replace && rest[j].includes(appended.replace)) return unreadable('the git subcommand comes from xargs or find input');
    const runs = gitRunsProgram(rest, j, work);
    if (runs) return unreadable(runs);
    const sub = rest[j];
    if (sub === 'push' && rest.slice(j + 1).some((a) => /^--(?:receive-pack|exec)(?:=|$)|ext::/i.test(a))) {
      return unreadable('a `git push` with its own remote program or an `ext::` address');
    }
    if (sub !== 'push') {
      // Aliases this call defines with `-c alias.NAME` reach the command lines git runs.
      const saved = work.aliasNames;
      work.aliasNames = new Set([...(saved || []), ...definedAliasNames(rest.slice(0, j), [])]);
      let lines;
      try { lines = gitCommandLines(sub, rest.slice(j + 1), (k) => restKind(j + 1 + k), depth, work); } finally { work.aliasNames = saved; }
      if (lines) return lines;
    }
    // git's credential helpers print the stored GitHub credential.
    if (sub === 'credential' || sub.startsWith('credential-')) return TOKEN_HIT;
    // Pushes the push check doesn't read: git's lower-level push programs and subtree's push.
    if (sub === 'send-pack' || sub === 'http-push') return REF_WRITE_HIT;
    if (sub === 'subtree' && rest.slice(j + 1).includes('push')) return REF_WRITE_HIT;
    if (sub !== 'push') return classifyGitAlias(rest, j, words.slice(0, i), depth, work);
    const globalArgs = rest.slice(0, j);
    if (assigned.some((name) => !SAFE_PUSH_ENV.test(name)) || globalArgs.some((a) => a.startsWith('--config-env'))) work.pushEnv = true;
    // A push whose options or arguments the shell rewrites (or that xargs or find extends) can't have
    // its destination read.
    for (let k = 0; k < rest.length; k++) if (k !== j && (restKind(k) & WORD_EXPANSION)) work.unreadPush = true;
    if (appended) work.unreadPush = true;
    work.pushes.push({ globalArgs, args: rest.slice(j + 1) });
    return 'git push';
  }
  if (prog === 'gh') {
    let j = skipOptions(rest, 0, GH_VALUE_OPTS);
    if (plainOptions(rest, restKind, 0, j)) return unreadable('a gh option or subcommand is a variable, substitution or expansion');
    if (j >= rest.length) return appended ? unreadable('gh with its subcommand from xargs or find input') : null;
    const top = rest[j];
    if (appended && appended.replace && top.includes(appended.replace)) return unreadable('the gh subcommand comes from xargs or find input');
    if (!GH_COMMANDS.has(top)) return unreadable(`\`gh ${top}\` is not one of gh's own commands (it may be a gh alias or extension)`);
    if (top === 'alias' && /^(?:set|import|delete)$/.test(rest[j + 1] || '')) return unreadable('it changes gh aliases');
    if (top === 'auth' && /^(?:token|git-credential)$/.test(rest[j + 1] || '')) return TOKEN_HIT;
    if (top === 'auth' && rest[j + 1] === 'status' && rest.slice(j + 2).some((a) => /^(?:-t|--show-token)(?:=|$)|^-[a-z]*t/.test(a))) return TOKEN_HIT;
    if (top === 'api') return classifyGhApi(rest.slice(j + 1), (k) => restKind(j + 1 + k));
    const settings = GH_SETTINGS[top];
    if (settings) {
      const k = skipOptions(rest, j + 1, GH_VALUE_OPTS);
      if (k < rest.length && restKind(k) !== WORD_LITERAL) return unreadable('a gh subcommand is a variable, substitution or expansion');
      if (k < rest.length && settings.has(rest[k])) return SETTINGS_HIT;
      return null;
    }
    if (top !== 'pr') return null;
    const from = j + 1;
    j = skipOptions(rest, from, GH_VALUE_OPTS);
    if (plainOptions(rest, restKind, from, j)) return unreadable('a gh option or subcommand is a variable, substitution or expansion');
    if (j >= rest.length) return appended ? unreadable('gh pr with its subcommand from xargs or find input') : null;
    if (appended && appended.replace && rest[j].includes(appended.replace)) return unreadable('the gh pr subcommand comes from xargs or find input');
    if (rest[j] === 'create' || rest[j] === 'new') return 'gh pr create';
    if (rest[j] === 'ready') return 'gh pr ready';
    if (rest[j] === 'review') return 'gh pr review';
    if (rest[j] === 'merge') return 'gh pr merge';
    if (rest[j] === 'update-branch') return REF_WRITE_HIT;
    return null;
  }
  if (WEB_CLIENTS.has(prog)) {
    // A settings file for curl or wget chosen in the same call could add any option or address.
    if (/(?:^|[^\w])(?:env:)?(?:CURL_HOME|WGETRC|SYSTEM_WGETRC)['"]?\s*=/.test(work.text || '')) return unreadable(`a ${prog} settings file chosen in the same call`);
    const why = webWrite(prog, rest, restKind);
    if (why) return unreadable(why);
  }
  // `bash -c "git push"`, `pwsh -Command "gh pr create"`: check the script they run. PowerShell's
  // -Command takes every argument after it as the command (`pwsh -c git push origin x`), and the
  // script is read as PowerShell and, as before this parser existed, as Bash too: either finding counts.
  if (SHELLS.has(prog) || POWERSHELLS.has(prog)) {
    for (let k = 0; k < rest.length; k++) {
      const flag = rest[k];
      if (POWERSHELLS.has(prog) && /^-(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/i.test(flag)) return unreadable('an encoded PowerShell command');
      const withArgs = POWERSHELLS.has(prog) && /^-(?:cwa|commandwithargs)$/i.test(flag);
      const isCmdFlag = SHELLS.has(prog)
        ? /^-[a-z]*c[a-z]*$/.test(flag)
        : withArgs || /^-(c|command|co|com|comm|comma|comman)$/i.test(flag);
      if (!isCmdFlag) continue;
      if (k + 1 >= rest.length) break;
      if (restKind(k + 1) & WORD_EXPANSION) return unreadable('a shell script given as a variable or substitution');
      if (SHELLS.has(prog)) return scanCommand(rest[k + 1], depth + 1, 'bash', work);
      const script = normalizePowerShellLineEndings(withArgs ? rest[k + 1] : rest.slice(k + 1).join(' '));
      if (script.trim() === '-') return shellStdin(prog, source, depth, work);
      const psHit = scanCommand(script, depth + 1, 'ps', work);
      if (alwaysBlocked(psHit)) return psHit;
      // The Bash reading is a second look for commands; PowerShell syntax it misreads as an expansion
      // (a backtick, `$x`) is the PowerShell reading's to judge, so its `unreadable` verdicts don't count.
      const bashHit = scanCommand(script, depth + 1, 'bash', work);
      return pickHit([psHit, String(bashHit).startsWith(`${UNREADABLE}:`) ? null : bashHit].filter(Boolean));
    }
    // No -c: a script file (outside what the guard reads), or commands from standard input (`-`,
    // `/dev/stdin`, `/dev/fd/0`, `/proc/self/fd/0`, PowerShell's `-File -`).
    if (infoOnly(prog, rest)) return null;
    // `bash -s x`: commands from standard input, with x as an argument.
    let shellScript;
    if (SHELLS.has(prog)) {
      for (let k = 0; k < rest.length; k++) {
        const w = rest[k];
        if (w === '--') { shellScript = rest[k + 1]; break; }
        if (!/^[-+]/.test(w)) { shellScript = w; break; }
        if (/^-[A-Za-z]*s/.test(w)) return shellStdin(prog, source, depth, work);
        // Options that take the next word as their value.
        if (/^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/.test(w)) k++;
      }
    }
    const fileAt = POWERSHELLS.has(prog) ? rest.findIndex((w) => /^-f(?:ile)?$/i.test(w)) : -1;
    if (fileAt !== -1) return STDIN_PATH.test(rest[fileAt + 1] ?? '-') ? shellStdin(prog, source, depth, work) : null;
    const script = SHELLS.has(prog)
      ? shellScript
      : rest.find((w, k) => !w.startsWith('-') && !/^-(?:f|file|wd|workingdirectory|ex|executionpolicy|o|outputformat|in|inputformat|wi|windowstyle|config\w*|settings\w*)$/i.test(rest[k - 1] || ''));
    if (script !== undefined && !STDIN_PATH.test(script)) return null;
    return shellStdin(prog, source, depth, work);
  }
  if (STDIN_RUNNERS.has(prog)) return shellStdin(prog, source, depth, work);
  if (INTERPRETERS.has(prog)) {
    // Modules loaded on the command line (`perl -MIPC::Open2`, `ruby -ropen3`, `node -r child_process`)
    // are read like inline code.
    for (const m of interpreterModules(prog, rest, restKind)) {
      const r = inlineCodeRefusal(prog, m.code, m.kind);
      if (r) return r;
    }
    const readsInput = facts.stdin.has(source) || facts.piped.has(source) || facts.fed.has(source) || callHasPipe(work);
    if (/^(?:python[23]?|py|pythonw)$/.test(prog) && /\bPYTHONINSPECT['"]?\s*=/i.test(work.text || '') && readsInput) {
      return unreadable('`python` with PYTHONINSPECT, which reads code from its input');
    }
    const code = interpreterCode(prog, rest, restKind, facts.stdin.get(source), facts.piped.has(source) || facts.fed.has(source) || callHasPipe(work));
    return code ? inlineCodeRefusal(prog, code.code, code.kind) : null;
  }
  if (STRING_RUNNERS.has(prog)) {
    const hits = [];
    for (let k = 0; k < rest.length; k++) {
      if (!/\s/.test(rest[k]) && !(restKind(k) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) continue;
      if (restKind(k) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) return unreadable(`\`${prog}\` runs a command line given as a variable or substitution`);
      const hit = scanCommand(rest[k], depth + 1, 'bash', work);
      if (hit) hits.push(hit);
    }
    if (hits.length) return pickHit(hits);
  }
  // Programs known to run a command line given as an option value (`npx -c`, `npm exec -c`, `wmic ...
  // call create`): a variable there is refused, and what the line names is checked, text the guard
  // can't read included.
  for (const k of knownRunnerLines(prog, rest)) {
    if (restKind(k) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) return unreadable(`\`${prog}\` runs a command line given as a variable or substitution`);
    // On Windows npm runs these lines through cmd, which rewrites `^` and `%`.
    if (/[\^%]/.test(String(rest[k]))) return unreadable(`\`${prog}\` runs a command line with \`^\` or \`%\`, which cmd rewrites`);
    const hit = scanCommand(String(rest[k]).replace(/^--call=/, ''), depth + 1, 'bash', work);
    if (hit) return hit;
  }
  // A wrapper the guard knows (`timeout 60 bash`, `nice -n 5 git push`, `busybox sh -c ...`): the
  // program it starts is found by position, so a variable there is refused like any program word.
  const wrapper = Object.hasOwn(WRAPPERS, prog) ? WRAPPERS[prog] : null;
  if (wrapper) {
    const p = wrapperProgram(wrapper, rest);
    if (p < rest.length) return classifySimpleCommand(tailCommand(work, source, words, i + 1 + p), depth + 1, mode, work, appended);
    // `sudo -s` or `sudo -i` with no command is a shell reading its input.
    if ((prog === 'sudo' || prog === 'doas') && rest.some((w) => /^-[A-Za-z]*[si]/.test(w))) return shellStdin(prog, source, depth, work);
    return null;
  }
  // A wrapper the guard doesn't know (`npx gh ...`, `ssh host git push`): a later plain word that
  // names a program the guard reads is read as the command it starts. Either way the command keeps
  // what the call gives it: its pipe, its heredoc or here-string, and its redirected input.
  if (!DATA_COMMANDS.has(prog)) {
    const hits = [];
    for (let k = 0; k < rest.length; k++) {
      const kind = restKind(k);
      const word = String(rest[k]);
      // A variable or substitution followed later by a gh or git command word (`strace -f $G pr merge 5`,
      // `x $G -R o/r pr merge 5`) may be that program.
      if (kind & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) {
        if (variableProgramHit(rest.slice(k + 1).map(String), depth, mode, work)) {
          return unreadable('a program given as a variable or substitution after another program');
        }
        // A quoted line with a variable (`"$G pr merge 5"`) is read like any argument with spaces.
        if (!(kind & WORD_QUOTED_EXPANSION) || !/\s/.test(word)) continue;
        const hit = scanCommand(word, depth + 1, 'bash', work);
        if (hit && (!String(hit).startsWith(`${UNREADABLE}:`) || UNREADABLE_PROGRAM.test(String(hit)))) {
          if (alwaysBlocked(hit)) return hit;
          hits.push(hit);
        }
        continue;
      }
      if (kind === WORD_LITERAL && readsAsProgram(programName(word))) {
        return classifySimpleCommand(tailCommand(work, source, words, i + 1 + k), depth + 1, mode, work, appended);
      }
      // An argument with spaces may be a command line the program runs (`npx -c 'gh pr merge 5'`): what
      // it names is checked. Text the guard can't read there counts when it is where a program or a gh
      // or git command would be; `%` and `^` next to a command word (cmd's rewriting) can't be read.
      if (/\s/.test(word)) {
        const hit = scanCommand(word, depth + 1, 'bash', work);
        if (hit && (!String(hit).startsWith(`${UNREADABLE}:`) || UNREADABLE_PROGRAM.test(String(hit)))) {
          if (alwaysBlocked(hit)) return hit;
          hits.push(hit);
        } else if (cmdRewrittenProgram(word)) {
          hits.push(unreadable('a command line with `^` or `%`, which cmd rewrites'));
        }
      }
    }
    if (hits.length) return pickHit(hits);
  }
  return null;
}

// PowerShell cmdlets that write items or content, and those that change location. A path whose drive
// the guard can't read (a variable, a group, a computed string) could be the alias: or function: drive,
// which defines commands by any name, so it is refused; a path that starts with plain text, or with a
// folder variable PowerShell sets itself, is read by that start.
const PS_ITEM_WRITERS = new Set(['new-item', 'ni', 'set-item', 'si', 'copy-item', 'cpi', 'copy', 'cp', 'move-item', 'mi',
  'move', 'mv', 'rename-item', 'rni', 'ren', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'tee-object', 'tee',
  'set-itemproperty', 'sp', 'new-itemproperty']);
const PS_LOCATION = new Set(['set-location', 'sl', 'cd', 'chdir', 'push-location', 'pushd']);
const PS_PATH_NAMES = ['-path', '-literalpath', '-pspath', '-lp', '-destination', '-name', '-newname', '-filepath', '-fullname', '-target'];
// A path parameter by its full name or any start PowerShell accepts for it (`-Pat`, `-Li`, `-Dest`).
const PS_PATH_OPTS = { test: (w) => { const x = String(w).toLowerCase(); return x.length >= 3 && PS_PATH_NAMES.some((n) => n.startsWith(x)) || x === '-lp'; } };
const PS_SWITCHES = /^-(?:force|nonewline|passthru|recurse|whatif|confirm|noclobber|append|container|asbytestream|stackname|verbose|debug)$/i;
const PS_PLAIN_PATH = /^["'‘’‚‛“”„]?(?:\$(?:PSScriptRoot|PWD|HOME|env:(?:TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles|SystemRoot|CLAUDE_PROJECT_DIR))\b|[A-Za-z]:[\\/]|\.{1,2}[\\/]|[\w.-]+[\\/])/i;
const PS_WRITER_WORDS = /\b(?:new-item|ni|set-item|si|copy-item|cpi|copy|move-item|mi|move|rename-item|rni|ren|set-content|sc|add-content|ac|out-file|tee-object|set-itemproperty|sp|new-itemproperty)\b/i;
// Whether a PowerShell path's start can be read: plain text, a folder variable PowerShell sets, a
// variable the script never assigns (state from an earlier call) or assigns only such paths, or
// Join-Path from such a start. Never the alias: or function: drive, which the raw text check refuses.
function psPathOk(text, script, depth) {
  const t = String(text).trim();
  if (PS_PLAIN_PATH.test(t)) return true;
  if (/^(['"‘’‚‛“”„])[^'"‘’‚‛“”„$`+(){}:]*\1$/.test(t)) return true;
  if (depth > 2) return false;
  if (/^\$?\(?\s*new-temporaryfile\b/i.test(t)) return true;
  const join = /^\$?\(?\s*join-path\s+(?:-path\s+)?([^\s)]+)/i.exec(t);
  if (join) return psPathOk(join[1], script, depth + 1);
  const v = /^["“”„]?\$\{?(\w+)\}?(?=$|["“”„]$|[\\/])/.exec(t);
  // `$_` in a pipeline fed only by a plain file listing (`Get-ChildItem *.md | % { ... $_ }`).
  if (/^["“”„]?\$_(?:\.(?:fullname|path|pspath))?["“”„]?$/i.test(t)) {
    return /^\s*(?:get-childitem|gci|ls|dir|get-item|gi)\b[^$()|;\n]*\|/i.test(script) && (script.match(/\|/g) || []).length <= 3;
  }
  if (!v || /^(?:env|args|input|_)$/i.test(v[1])) return false;
  const name = v[1];
  // Assigned with a scope (`$script:p = ...`), in a list (`$p, $q = ...`) or through a variable cmdlet:
  // the guard doesn't follow these.
  if (new RegExp(`\\$\\{?(?:script|global|local|private|using|variable):${name}\\b|\\$[\\w:]+\\s*,\\s*(?:\\$[\\w:]+\\s*,\\s*)*\\$${name}\\b|\\$${name}\\s*,\\s*\\$|(?:get-variable|gv)\\b[^;\\n]*\\b${name}\\b`, 'i').test(script)) return false;
  const values = [...script.matchAll(new RegExp(`\\$\\{?${name}\\}?\\s*[+]?=(?!=)\\s*([^;\\n|]+)`, 'gi'))].map((m) => m[1].trim());
  if (new RegExp(`(?:set-variable|sv|new-variable|nv)\\b[^;\\n]*\\b${name}\\b|\\[ref\\]\\s*\\$${name}\\b|-(?:outvariable|ov|pipelinevariable|pv|errorvariable|ev)\\s*:?\\s*${name}\\b|foreach\\s*\\(\\s*\\$${name}\\b`, 'i').test(script)) return false;
  return values.every((value) => psPathOk(value, script, depth + 1));
}
function psPathUnreadable(prog, rest, restKind, work) {
  const paths = [];
  const positional = [];
  for (let k = 0; k < rest.length; k++) {
    const w = String(rest[k]);
    if (/^-[A-Za-z]/.test(w)) {
      const colon = w.indexOf(':');
      const name = colon === -1 ? w : w.slice(0, colon);
      if (PS_SWITCHES.test(name) && !PS_PATH_OPTS.test(name)) continue;
      if (colon !== -1) { if (PS_PATH_OPTS.test(name)) paths.push(-1 - k); continue; }
      if (PS_PATH_OPTS.test(name)) paths.push(k + 1);
      k++;
      continue;
    }
    positional.push(k);
  }
  const twoPaths = /^(?:copy-item|cpi|copy|cp|move-item|mi|move|mv|rename-item|rni|ren)$/.test(prog);
  paths.push(...positional.slice(0, twoPaths ? 2 : 1));
  for (const p of paths) {
    const k = p < 0 ? -1 - p : p;
    if (k >= rest.length) continue;
    const text = p < 0 ? String(rest[k]).slice(String(rest[k]).indexOf(':') + 1) : String(rest[k]);
    const plain = p < 0 ? !/[$@(`]/.test(text) : restKind(k) === WORD_LITERAL;
    if (plain || psPathOk(text, work.text || '', 0)) continue;
    if (PS_LOCATION.has(prog) && !PS_WRITER_WORDS.test(work.text || '')) return null;
    return `a PowerShell ${PS_LOCATION.has(prog) ? 'location' : 'item or content'} path the guard cannot read (write the path out, starting with a folder)`;
  }
  return null;
}

// The words of `rest` that a known runner takes as a command line, by index.
function knownRunnerLines(prog, rest) {
  const out = [];
  const callOpts = (from) => {
    for (let k = from; k < rest.length && rest[k] !== '--'; k++) {
      if (rest[k] === '-c' || rest[k] === '--call') { if (k + 1 < rest.length) out.push(k + 1); k++; }
      else if (rest[k].startsWith('--call=')) out.push(k);
    }
  };
  if (prog === 'npx' || prog === 'pnpx') callOpts(0);
  else if (/^(?:npm|pnpm|yarn|bun)$/.test(prog)) {
    const sub = rest.findIndex((w) => /^(?:exec|x|dlx)$/.test(w));
    if (sub !== -1) callOpts(sub + 1);
  } else if (prog === 'wmic') {
    const c = rest.findIndex((w) => /^create$/i.test(w));
    if (c !== -1) for (let k = c + 1; k < rest.length; k++) out.push(k);
  }
  return out;
}

// Programs that start other programs, with the options that take a value and how many plain words
// come before the program (`timeout`'s duration).
const WRAPPERS = {
  timeout: { values: ['-s', '--signal', '-k', '--kill-after'], before: 1 },
  nice: { values: ['-n', '--adjustment'], before: 0 },
  ionice: { values: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'], before: 0 },
  stdbuf: { values: ['-i', '--input', '-o', '--output', '-e', '--error'], before: 0 },
  setsid: { values: [], before: 0 },
  unbuffer: { values: [], before: 0 },
  chronic: { values: [], before: 0 },
  doas: { values: ['-u', '-C'], before: 0 },
  sudo: { values: ['-u', '--user', '-g', '--group', '-C', '--close-from', '-D', '--chdir', '-h', '--host', '-p', '--prompt',
    '-r', '--role', '-t', '--type', '-U', '--other-user', '-T', '--command-timeout', '-R', '--chroot'], before: 0 },
  time: { values: ['-f', '--format', '-o', '--output'], before: 0 },
  busybox: { values: [], before: 0 },
  // Tracers, sandboxes and launchers that run the program after their options.
  strace: { values: ['-e', '-o', '-p', '-s', '-u', '-E', '-a', '-b', '-I', '-O', '-P', '-S', '-X', '-U'], before: 0 },
  ltrace: { values: ['-e', '-o', '-p', '-s', '-u', '-a', '-n', '-l', '-L', '-x', '-F', '-A', '-D'], before: 0 },
  valgrind: { values: [], before: 0 },
  firejail: { values: [], before: 0 },
  chroot: { values: ['--userspec', '--groups'], before: 1 },
  unshare: { values: ['-S', '--setuid', '-G', '--setgid', '-R', '--root', '-w', '--wd', '--propagation', '--setgroups'], before: 0 },
  nsenter: { values: ['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-r', '--root', '-w', '--wd', '-N', '--net-socket'], before: 0 },
  taskset: { values: [], before: 1 },
  numactl: { values: ['-C', '--physcpubind', '-N', '--cpunodebind', '-m', '--membind', '-i', '--interleave', '-p', '--preferred'], before: 0 },
  setpriv: { values: ['--reuid', '--regid', '--ruid', '--rgid', '--euid', '--egid', '--groups', '--inh-caps', '--ambient-caps', '--bounding-set', '--securebits', '--selinux-label', '--apparmor-profile'], before: 0 },
  'systemd-run': { values: ['-p', '--property', '-u', '--unit', '-E', '--setenv', '--uid', '--gid', '--nice', '-M', '--machine', '--description', '--slice', '-H', '--host', '--working-directory', '-D', '--on-active', '--on-calendar'], before: 0 },
  'xvfb-run': { values: ['-n', '--server-num', '-s', '--server-args', '-f', '--auth-file', '-e', '--error-file', '-p', '--xauth-protocol', '-w', '--wait'], before: 0 },
  fakeroot: { values: ['-l', '--lib', '--faked', '-s', '-i', '-b'], before: 0 },
  eatmydata: { values: [], before: 0 },
  torsocks: { values: ['-u', '-p', '-a', '-P', '-d'], before: 0 },
  proxychains: { values: ['-f'], before: 0 },
  proxychains4: { values: ['-f'], before: 0 },
  faketime: { values: ['-m', '-p', '-f'], before: 1 },
  catchsegv: { values: [], before: 0 },
  'dbus-run-session': { values: ['--config-file', '--dbus-daemon'], before: 0 },
  cgexec: { values: ['-g'], before: 0 },
  'flatpak-spawn': { values: [], before: 0 },
  chrt: { values: ['-T', '-P', '-D'], before: 1 },
  prlimit: { values: ['-p', '--pid'], before: 0 },
};
function wrapperProgram(wrapper, rest) {
  let k = 0;
  while (k < rest.length && rest[k].startsWith('-') && rest[k] !== '-') {
    const w = rest[k];
    if (w === '--') { k++; break; }
    // A value-taking flag given last takes the next word (`-s KILL`, `-Eu root`); `-sKILL` and
    // `--signal=KILL` carry their value.
    let takesNext = false;
    if (w.startsWith('--')) takesNext = !w.includes('=') && wrapper.values.includes(w);
    else {
      for (let c = 1; c < w.length; c++) {
        if (!wrapper.values.includes(`-${w[c]}`)) continue;
        takesNext = c === w.length - 1;
        break;
      }
    }
    k += takesNext ? 2 : 1;
  }
  return k + wrapper.before;
}
// Words that follow `gh` or `git` in the commands the guard checks.
// Whether the first word of a line, with cmd's `^` escapes and `%NAME%` variables taken out, is empty
// or names a program the guard reads (`g^h`, `%G%`, `%G%.exe`).
function cmdRewrittenProgram(line) {
  // A token that could spell gh or git once cmd drops its marks, anywhere in the line.
  if (/(?:^|\s)(?:g\S*[\^%]\S*|\S*[\^%]\S*h)(?:\s|$)/i.test(line)) return true;
  // The first word of every command in the line (cmd starts one after `&`, `|` and `(`).
  for (const part of String(line).split(/[&|()\n]/)) {
    const first = /^\s*@?\s*(\S+)/.exec(part);
    if (!first || !/[\^%]/.test(first[1])) continue;
    const name = first[1].replace(/%[^%\s]*%/g, '').replace(/[\^"'@]/g, '');
    if (name === '' || /^\.\w+$/.test(name) || (/^[\w.\\/:-]+$/.test(name) && (readsAsProgram(programName(name)) || /%/.test(first[1]) && !/%/.test(name) && /[\\/]$/.test(name)))) return true;
  }
  return false;
}
// The unreadable verdicts that mean a program, or a gh or git command, could not be read.
const UNREADABLE_PROGRAM = /program|subcommand|alias|`cmd`|cmd rewrites|runs a command|command line|stdin|input|pipe|script/i;
// Whether the words after a variable (`strace -f $G pr merge 5`) would be a guarded gh or git command
// if the variable named gh or git. A git subcommand that isn't one of git's own is not looked up.
function variableProgramHit(tail, depth, mode, work) {
  // An unreadable verdict counts when the tail names a gh or git command and holds another variable
  // (`x $G pr $M 5`): its subcommand or method can't be read.
  const first = tail.find((w) => !w.startsWith('-'));
  const named = first !== undefined && (GH_COMMANDS.has(first) || GIT_COMMANDS.has(first)) && tail.some((w) => /[$`]/.test(w));
  const real = (hit) => hit && (named || !String(hit).startsWith(`${UNREADABLE}:`));
  if (real(classifySimpleCommand(['gh', ...tail], depth + 1, mode, work))) return true;
  const j = skipOptions(tail, 0, GIT_VALUE_OPTS);
  if (j < tail.length && (GIT_COMMANDS.has(tail[j]) || tail[j] === 'subtree') && real(classifySimpleCommand(['git', ...tail], depth + 1, mode, work))) return true;
  return false;
}
// Names the unknown-wrapper scan reads as the command they start.
function readsAsProgram(name) {
  return name === 'gh' || name === 'git' || /^git-[a-z]/.test(name) || name === 'eval' || name === 'env' || name === 'xargs'
    || SHELLS.has(name) || POWERSHELLS.has(name) || INTERPRETERS.has(name) || STDIN_RUNNERS.has(name)
    || STRING_RUNNERS.has(name) || WEB_CLIENTS.has(name) || Object.hasOwn(WRAPPERS, name);
}
// words[from..] as a command of its own that keeps what the splitter recorded for the whole call
// (source): word kinds, a pipe, a redirected input, a heredoc or here-string, PowerShell pipeline text.
function tailCommand(work, source, words, from) {
  const facts = wordFacts(work);
  const tail = words.slice(from);
  const kinds = facts.kinds.get(words);
  // The wrapped program is a call, never a PowerShell expression (`timeout 5 $G` runs $G).
  if (kinds && kinds.length === words.length) facts.kinds.set(tail, kinds.slice(from).map((k, n) => (n ? k : k & ~WORD_PS_EXPRESSION)));
  if (facts.piped.has(source)) facts.piped.add(tail);
  if (facts.fed.has(source)) facts.fed.add(tail);
  if (facts.stdin.has(source)) facts.stdin.set(tail, facts.stdin.get(source));
  if (work.pipelineInputs.has(source)) work.pipelineInputs.set(tail, work.pipelineInputs.get(source));
  return tail;
}

// A shell (or `at`) that reads its commands from standard input: the call's own heredoc or here-string
// text is checked as a script; a pipe, a redirected file or an expanded heredoc can't be read.
function callHasPipe(work) {
  return /(?<!\|)\|(?!\|)/.test(work.text || '');
}
function shellStdin(prog, source, depth, work) {
  const facts = wordFacts(work);
  const stdin = facts.stdin.get(source);
  const ps = POWERSHELLS.has(prog);
  if (typeof stdin === 'string') return scanCommand(stdin, depth + 1, ps ? 'ps' : 'bash', work);
  const pipeText = work.pipelineInputs.get(source);
  if (typeof pipeText === 'string') return scanCommand(pipeText, depth + 1, ps ? 'ps' : 'bash', work);
  // A pipe anywhere in the call counts: a shell later in a group (`... | (true; bash)`) reads it too.
  if (stdin === null || facts.piped.has(source) || facts.fed.has(source) || callHasPipe(work)) {
    return unreadable(`\`${prog}\` reading commands from a pipe, a file or text the guard can't read`);
  }
  return null;
}

// Plain text scan, used only when the parser met an unclosed quote, `$(` or backtick, or a heredoc
// delimiter that never appears: it may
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
        const hit = apiArgs && classifyGhApi(apiArgs);
        if (hit) hits.push(hit);
      }
    }
  }
  return hits;
}
// Several guarded commands can share one Bash call (`git push && gh pr merge 5`). A review or merge
// command wins over a login-dependent one, so an allowed `git push` under an agent login can never
// let a merge or review in the same call through; otherwise the first hit is returned.
function pickHit(hits) {
  return hits.find((h) => alwaysBlocked(h)) || hits[0] || null;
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
  }
  return hits.map((h) => h + PS_WORDS_NOTE);
}

// The guarded command in a command line (a review or merge command first, else the first
// login-dependent one), or null. `mode` is 'bash' (the Bash tool) or 'ps' (the PowerShell tool).
// Never touches the network; when decide() sets the alias lookup, it may start a local
// `git config --get`, which refuses a network path named on the command (readGitAlias).
// PowerShell's .NET reach, read as an allowlist: the script's code (its strings and comments blanked,
// the `$(...)` inside double-quoted strings kept) may name only the plain value and file types below,
// and may not call a static member except on one of them, call a member by a computed name, convert
// to a type by `-as`, or create an object of another type. Anything else could start a program
// outside any command the splitter reads, so it is refused (`unreadable`).
const PS_SAFE_TYPES = new Set(('string char bool boolean byte sbyte int int16 int32 int64 uint16 uint32 uint64 long ulong '
  + 'short ushort double float single decimal bigint numerics.biginteger datetime datetimeoffset timespan guid version '
  + 'uri regex text.regularexpressions.regex text.regularexpressions.regexoptions array hashtable ordered pscustomobject '
  + 'psobject object void switch xml math convert bitconverter io.file io.path io.directory io.fileinfo io.directoryinfo '
  + 'io.searchoption io.fileattributes text.encoding text.stringbuilder text.utf8encoding environment stringcomparison '
  + 'stringsplitoptions collections.arraylist collections.hashtable collections.generic.list collections.generic.dictionary '
  + 'collections.generic.hashset collections.generic.queue collections.generic.stack '
  + 'collections.specialized.ordereddictionary globalization.cultureinfo console net.servicepointmanager '
  + 'net.securityprotocoltype cmdletbinding parameter validateset validatenotnullorempty validatenotnull validatepattern '
  + 'validaterange validatecount validatelength allownull allowemptystring allowemptycollection outputtype '
  + 'supportswildcards alias intptr uintptr diagnostics.stopwatch diagnostics.fileversioninfo security.principal.windowsidentity '
  + 'security.principal.windowsprincipal security.principal.windowsbuiltinrole').split(' '));
function psSafeType(name) {
  const base = name.replace(/\s+/g, '').toLowerCase().replace(/^system\./, '').replace(/(?:\[[^\]]*\])+$/, '');
  return PS_SAFE_TYPES.has(base);
}
// The script with string and comment text replaced by spaces (quotes and line breaks kept), read in one
// pass. The `$(...)` inside double-quoted strings stays code, however deep. A string or comment that
// doesn't close runs to the end (PowerShell won't run such a script).
function psCodeText(s) {
  const out = [];
  const stack = [{ kind: 'code', parens: 0 }];
  const blank = (ch) => (ch === '\n' ? '\n' : ' ');
  let i = 0;
  while (i < s.length) {
    const top = stack[stack.length - 1];
    const c = s[i];
    if (top.kind === 'code') {
      if (c === '<' && s[i + 1] === '#') {
        const end = s.indexOf('#>', i + 2);
        const stop = end === -1 ? s.length : end + 2;
        for (let k = i; k < stop; k++) out.push(blank(s[k]));
        i = stop;
        continue;
      }
      if (c === '#' && (i === 0 || /[\s;({|&]/.test(s[i - 1]))) {
        const end = s.indexOf('\n', i);
        const stop = end === -1 ? s.length : end;
        for (let k = i; k < stop; k++) out.push(' ');
        i = stop;
        continue;
      }
      if (c === '`') { out.push(c); if (i + 1 < s.length) out.push(s[i + 1]); i += 2; continue; }
      if (c === '@' && /^[ \t]*\r?\n/.test(s.slice(i + 2, i + 4)) && (isOneOf(PS_SINGLE, s[i + 1]) || isOneOf(PS_DOUBLE, s[i + 1]))) {
        const single = isOneOf(PS_SINGLE, s[i + 1]);
        stack.push({ kind: single ? 'sqhere' : 'dqhere', quotes: single ? PS_SINGLE : PS_DOUBLE });
        out.push('@', s[i + 1]);
        i += 2;
        continue;
      }
      if (isOneOf(PS_SINGLE, c) || isOneOf(PS_DOUBLE, c)) {
        const single = isOneOf(PS_SINGLE, c);
        stack.push({ kind: single ? 'sq' : 'dq', quotes: single ? PS_SINGLE : PS_DOUBLE });
        out.push(c);
        i++;
        continue;
      }
      if (stack.length > 1) { // code inside a string's `$(...)`
        if (c === '(') top.parens++;
        else if (c === ')' && --top.parens === 0) { stack.pop(); out.push(c); i++; continue; }
      }
      out.push(c);
      i++;
      continue;
    }
    const here = top.kind === 'sqhere' || top.kind === 'dqhere';
    const expandable = top.kind === 'dq' || top.kind === 'dqhere';
    if (here) {
      if (c === '\n' && isOneOf(top.quotes, s[i + 1]) && s[i + 2] === '@') { stack.pop(); out.push('\n', s[i + 1], '@'); i += 3; continue; }
    } else if (isOneOf(top.quotes, c)) {
      if (isOneOf(top.quotes, s[i + 1])) { out.push(' ', ' '); i += 2; continue; }
      stack.pop();
      out.push(c);
      i++;
      continue;
    }
    if (expandable && c === '`') { out.push(' '); if (i + 1 < s.length) out.push(blank(s[i + 1])); i += 2; continue; }
    if (expandable && c === '$' && s[i + 1] === '(') { stack.push({ kind: 'code', parens: 1 }); out.push('$', '('); i += 2; continue; }
    out.push(blank(c));
    i++;
  }
  return out.join('');
}
// Why the script's .NET use can't be read, or null.
function psDotNetRefusal(script) {
  const code = psCodeText(script);
  // Type literals: `[Name]`, `[Name[]]`, `[Name[T]]`, or an attribute `[Name(...)]`, where a value or a
  // statement can start (not an index such as `$a[0]`).
  for (const m of code.matchAll(/(^|[\s(=,;|{!\]@+\-*\/%<>])\[[ \t]*([A-Za-z_][\w.`]*(?:\[[^\]\n]*\])*)[ \t]*(?=[\](])/g)) {
    if (!psSafeType(m[2].replace(/`/g, ''))) return `PowerShell that uses the .NET type [${m[2].slice(0, 40)}]`;
  }
  // A static member, allowed only right after one of those type literals (`[IO.File]::ReadAllText(...)`).
  for (const m of code.matchAll(/::/g)) {
    let j = m.index - 1;
    while (j >= 0 && (code[j] === ' ' || code[j] === '\t')) j--;
    if (code[j] !== ']') return 'PowerShell that calls a static member of a computed type';
    let depth = 0;
    let open = -1;
    for (let k = j; k >= 0 && j - k < 400; k--) {
      if (code[k] === ']') depth++;
      else if (code[k] === '[' && --depth === 0) { open = k; break; }
    }
    if (open === -1 || !psSafeType(code.slice(open + 1, j).trim())) return 'PowerShell that calls a static member of a type the guard does not allow';
  }
  // A member called or read by a computed name (`$p.$m()`, `$p."Start"()`, `$p.(...)`).
  if (/(?<=[\w)\]])\.[$'"‘’‚‛“”„(]/.test(code)) return 'PowerShell that uses a member by a computed name';
  // A conversion to a type by `-as` (other than to one of the plain types above).
  for (const m of code.matchAll(/-as\b[ \t]*(\[[ \t]*([A-Za-z_][\w.]*(?:\[[^\]\n]*\])*)[ \t]*\])?/gi)) {
    if (!m[1] || !psSafeType(m[2])) return 'PowerShell that converts to a type with -as';
  }
  // Objects of other types, and WMI classes, whose methods could start a program.
  for (const m of code.matchAll(/\bnew-object\b((?:[ \t]+-\w+(?::\S+)?)*)[ \t]+(?:-typename[ \t]+)?([^\s;|)}]*)/gi)) {
    if (/-com/i.test(m[1]) || !/^[A-Za-z_][\w.]*$/.test(m[2]) || !psSafeType(m[2])) return 'PowerShell that creates an object of a type the guard does not allow';
  }
  if (/\b(?:get-wmiobject|gwmi|get-cimclass|gcls)\b/i.test(code)) return 'PowerShell that reads WMI classes';
  // A drive for another provider (the alias: or function: provider under a new name).
  for (const m of script.matchAll(/\b(?:new-psdrive|ndr|mount)\b([^\n;|]*)/gi)) {
    if (!/-psp\w*[ \t:]+['"]?filesystem['"]?(?:\s|$)/i.test(m[1]) && !/^\s+\S+\s+['"]?filesystem['"]?(?:\s|$)/i.test(m[1])) return 'PowerShell that maps a drive for a provider other than the file system';
  }
  if (/\bexecutioncontext\b|\$\{?(?:host\s*\.\s*runspace)\b|\$\{?host\s*\.\s*(?:runspace|ui\s*\.\s*rawui\s*\.\s*\w+\s*\()/i.test(code)) return 'PowerShell that uses its own engine objects';
  if (/\.\s*(?:foreach|where)\s*\(\s*["'‘’‚‛“”„$]/i.test(script)) return 'PowerShell that calls a method by name through .ForEach or .Where';
  // ForEach-Object given a member name and arguments calls that method (`% InvokeScript 'x'`); a bare
  // property name (`% Name`) only reads it.
  // ForEach-Object takes a script block, or a plain property name that ends the statement (`% Name`);
  // anything else (a member name with arguments, a name given as a variable, -MemberName) calls a method.
  for (const m of script.matchAll(/(?:^|[|;{(\n])[ \t]*(foreach-object|%|foreach)(?=[ \t])([^\n]*)/gim)) {
    if (/^foreach$/i.test(m[1]) && !/\|[ \t]*$/.test(script.slice(0, m.index + m[0].indexOf(m[1])))) continue;
    const tail = m[2].trimStart();
    if (/^\{/.test(tail) || /^-(?:process|begin|end)\b[ \t:]*\{/i.test(tail)) continue;
    if (/^[A-Za-z_]\w*[ \t]*(?:$|[|;}\)#])/.test(tail)) continue;
    return 'PowerShell that calls a method by name through ForEach-Object';
  }
  if (/(?:^|[\s;|{(])(?:foreach-object|%)[ \t]+(?:-m\w*[ \t]*:?[ \t]*)?["'‘’‚‛“”„]?[A-Za-z_]\w*["'‘’‚‛“”„]?[ \t]+(?![|;}\)\r\n#]|$)/im.test(script)
    || /(?:^|[\s;|{(])(?:foreach-object\b|%(?=\s))[^|;\n]*\s-(?:argumentlist|args?)\b/i.test(script)) return 'PowerShell that calls a method by name through ForEach-Object';
  if (/\.\s*(?:getmethods?|getconstructors?|getmembers?|getproperty|getfield|assembly|generictypearguments|invokemember|createinstance|dynamicinvoke|createdelegate|makegenerictype)\b/i.test(code)) return 'PowerShell that uses .NET reflection';
  if (/(?:^|[\s;|{(])(?:foreach-object|%|foreach)\s+(?:-m\w*\s*:?\s*)?["'‘’‚‛“”„]?(?:invoke\w*|createinstance|start|addscript|dynamicinvoke)\b/i.test(script)) return 'PowerShell that calls a method by name through ForEach-Object';
  // The alias: and function: drives define commands by any name, in quotes too (`Set-Content 'alias:g' gh`).
  if (/\b(?:alias|function)\s*:(?!:)/i.test(script)) return 'PowerShell that uses the alias: or function: drive';
  return null;
}

// A GitHub token read from the environment by name, or git told to stop hiding credentials in its traces.
const TOKEN_ENV = /(?:\$\{?|\b(?:env|printenv|getenv|environ|GetEnvironmentVariable|ENV)\W{1,4}|\benviron\s*\.\s*get\s*\(\s*['"]?|\b(?:declare|typeset|readonly|local|export)(?:\s+-\w+)*\s+)(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\b|\bGIT_TRACE_REDACT['"]?\s*=\s*(?:['"]{2}|['"]?(?:0+|false|no|off)\b|(?=[\s;&|]|$))/i;

function scanCommand(command, depth, mode, work) {
  if (typeof command !== 'string') return null;
  if (depth > MAX_DEPTH) throw new ScanLimit('the command exceeded the supported shell nesting depth');
  const script = mode === 'ps' ? normalizePowerShellLineEndings(command) : command;
  // The alias names a `git config` (or GIT_CONFIG_* assignment) in this tool call defines (issue #337).
  if (depth === 0 && !work.aliasNames) work.aliasNames = scriptAliasNames(script);
  if (depth === 0 && work.text === undefined) work.text = script;
  if (depth === 0 && TOKEN_ENV.test(script)) return TOKEN_HIT;
  // An environment variable read by a name the guard can't read could be a GitHub token.
  if (depth === 0 && /getenvironmentvariable\s*\(\s*(?!['"‘’“”][\w]+['"‘’“”]\s*[,)])/i.test(script)) return TOKEN_HIT;
  // PowerShell forms that run text or a program in a way no splitter can follow.
  if (mode === 'ps') {
    const m = PS_RUN_ANYTHING.exec(script) || PS_RUN_ANYTHING.exec(withoutBlockComments(script.replace(/`/g, '')));
    if (m) return unreadable(`PowerShell that runs text or a program through "${m[0].trim().slice(0, 40)}"`);
    // The env: drive listed whole, or every variable read at once, prints a GitHub token too.
    if (/(?<![$\w])env:(?![\w{])|(?<![$\w])env:\w*[*?[]|getenvironmentvariables/i.test(script)) return TOKEN_HIT;
    const dotNet = psDotNetRefusal(script);
    if (dotNet) return unreadable(dotNet);
  }
  // Bash aliases set through the BASH_ALIASES array can't be read.
  if (mode === 'bash' && /\bBASH_ALIASES\b/.test(script)) return unreadable('aliases set through BASH_ALIASES');
  const ctx = scanContext(work);
  const hits = [];
  const split = mode === 'ps' ? splitPowerShell : splitCommands;
  for (const words of split(script, depth, ctx)) {
    const hit = classifySimpleCommand(words, work.depths.get(words), mode, work);
    if (hit) hits.push(hit);
    if (alwaysBlocked(hit)) return hit;
  }
  // When the parser met an unclosed quote the text scan also runs, even if the parse found a
  // login-dependent command, because a review or merge command may be hiding behind the quote.
  // For PowerShell, a backtick line continuation is joined first (`git `<newline>`push`).
  if (ctx.unbalanced) {
    for (const hit of rawScanAll(mode === 'ps' ? script.replace(/`\n/g, ' ') : script, work)) hits.push(hit);
  }
  // PowerShell, fail-closed: the words of a guarded command anywhere in the script (psWordScan) count
  // when the script could run them in a way the splitter did not read: it has text the splitter could not
  // close, or a form that runs text or a program (runsTextOrProgram). There, the words of a review, merge,
  // PR or settings command are refused under every login, and the words of a push get the login check
  // and are then refused (decide). In a script the splitter read in full with no such form, the words are
  // only data (a pattern, a message, a log line), so they don't count.
  if (mode === 'ps') {
    charge(work, 2 * script.length);
    const runsText = runsTextOrProgram(script);
    // Characters some PowerShell versions may read as a line break, which the splitter does not.
    const oddBreak = /[\u0085\u2028\u2029]/.test(script);
    if (ctx.unbalanced || runsText || oddBreak) {
      const words = psWordScan(script);
      if (words.includes('git push' + PS_WORDS_NOTE)) work.wordScanPush = true;
      // Words the splitter already read as that command are not counted twice.
      const parsed = new Set(hits);
      const other = words.filter((w) => !w.startsWith('git push') && !parsed.has(w.slice(0, -PS_WORDS_NOTE.length)));
      if (other.length && runsText) {
        return unreadable(`PowerShell that can run text or a program ("${runsText}") names the words of \`${other[0].replace(PS_WORDS_NOTE, '')}\``);
      }
      hits.push(...words);
    }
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
  // PowerShell's built-in shortcut functions `cd..` and `cd\` (the parent folder and the drive's root).
  psShortcut: /^\s*cd(\.\.|\\)[ \t]*(?:&&|;|\r?\n)/i,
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
  const nextCd = (text) => LEADING_CD[mode].exec(text) || (mode === 'ps' ? LEADING_CD.psShortcut.exec(text) : null);
  for (let m = nextCd(rest); m; m = nextCd(rest)) {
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
// Forms that run text or start a program outside any command the splitter reads, refused whatever the
// script names: .NET process starts, script block objects, runspaces, COM shells, compiled code, and
// aliases or functions defined through the alias: and function: drives.
const PS_RUN_ANYTHING = /\[\s*(?:system\.)?(?:diagnostics\.)?process\s*\]\s*::\s*start|processstartinfo|\[\s*(?:system\.management\.automation\.)?scriptblock\s*\]|\.invoke(?:returnasis|withcontext)?\s*\(|\.invokescript\s*\(|\.addscript\s*\(|\.addcommand\s*\(|invokecommand\s*\.|newscriptblock|wscript\.shell|shell\.application|\badd-type\b|\[\s*activator\s*\]|\b(?:set-item|si|new-item|ni|copy-item|cpi)\b[^;|\n]*\b(?:alias|function):|\$\{?(?:alias|function):|register-scheduledtask|\bschtasks\b|\b(?:invoke-cimmethod|icim|invoke-wmimethod|iwmi)\b|win32_process|\[\s*(?:system\.)?(?:diagnostics\.)?process\s*\]|new-object\b[^;|\n]*\bprocess\b|\.start\s*\(|\binteraction\s*\]\s*::|\[\s*(?:system\.)?reflection\.|\binvokemember\b|\bgetmethod\s*\(/i;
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
    const hit = scanCommand(command, 0, mode, work);
    if (!hit) return { exitCode: 0, checked: false };

    // Review and merge commands are blocked under any login, without calling gh.
    if (alwaysBlocked(hit)) return { exitCode: 2, checked: false, stderr: alwaysMessage(hit) };

    checked = true;
    const result = getLogin(work);
    charge(work);
    const login = typeof result?.login === 'string' ? result.login : null;
    if (login?.toLowerCase() === BLOCKED_LOGIN.toLowerCase()) {
      return { exitCode: 2, checked, stderr: `${BLOCK_MESSAGE}\n(Command matched: ${hit}.)` };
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
  // Refuse until a verdict allows: any path that ends before the last line below leaves exit code 2.
  process.exitCode = 2;
  // Self-test (app/guard-attacks.test.js): ending here, before any verdict, must leave the refusal.
  if (process.env.MAKO_ACCOUNT_GUARD_SELFTEST === 'early') return;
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
  process.exitCode = verdict.exitCode === 0 ? 0 : 2;
  // Self-tests for the crash paths below (the attack suite sets this; it can only turn a verdict into a refusal).
  const selfTest = process.env.MAKO_ACCOUNT_GUARD_SELFTEST;
  if (selfTest === 'throw') throw new Error('self-test');
  if (selfTest === 'uncaught') setImmediate(() => { throw new Error('self-test'); });
  if (selfTest === 'rejection') Promise.reject(new Error('self-test'));
}

// Any error outside main's own handling (a throw in a callback, a rejected promise, a closed output
// stream) refuses the call: exit 2 with a reason, never the default exit code 1, which Claude Code
// treats as a non-blocking hook error.
function crash(err) {
  try { process.stderr.write(`${BLOCK_PREFIX} internal error while checking the shell call${causeSuffix(err)}.\n`); } catch { /* still refuse */ }
  process.exit(2);
}

if (require.main === module) {
  process.exitCode = 2;
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  process.stdout.on('error', crash);
  main().catch(crash);
}

module.exports = {
  runsTextOrProgram,
  splitCommands, splitPowerShell, findGuardedCommand, rawScan, psWordScan, resolveGh, decide, verdictFor, readGhLogin, readGitAlias,
  GIT_COMMANDS, GIT_ALIAS_NOTE,
  BLOCKED_LOGIN, BLOCK_MESSAGE, NEVER_MESSAGE, ALWAYS_BLOCKED, PS_WORDS_NOTE,
  SETTINGS_HIT, REF_WRITE_HIT, TOKEN_HIT, UNREADABLE, alwaysBlocked, classifyGhApi,
};
