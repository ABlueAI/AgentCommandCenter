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
//     - HR-1: GitHub MCP merge, auto-merge and review-write tools (any tool whose name has "review"
//       after a create, submit, add, update, delete or dismiss verb, apart from asking Copilot for
//       one) are refused (the Bash forms are already refused by .claude/settings.json and
//       account-guard.js). A GitHub MCP tool whose verb isn't a read (get_, list_, search_, read_)
//       counts as a write.
//     - HR-3: a GitHub write (push, PR, ready, comment, PR text, labels and other writes through
//       `gh`, `gh api` or a GitHub MCP tool) under the ABlueAI login is refused, and so is one whose
//       login can't be named (a GitHub App installation token, a login not shaped like one) and one
//       that sets gh's token or config for itself (GH_TOKEN, GITHUB_TOKEN, GH_CONFIG_DIR, GH_HOST
//       and the enterprise forms), whose login the gate can't check.
//     - HR-4: after a tool reply, or a reply to the gate's own GitHub calls, that reports a 403 or
//       429 rate limit or abuse detection, every later GitHub write in the session is refused. The
//       hourly count (24 pushes, 120 writes) has no program guard here: Blue took it out of R6 on
//       2026-12-11 (PR #676) for an exact count built in issue #681; until then each session counts
//       as AGENTS.md "Count before writing" says. A shell call's reply counts only in GitHub's own
//       shapes at the start of a line (gh's "gh: ... (HTTP 403)", go-gh's "HTTP 403: ...", or a
//       whole JSON error body; a GitHub MCP tool's error counts on any line), so rule text quoted
//       in a reply or a grep hit never sets the stop; a rate-limit reply from `git push` itself
//       isn't one of those shapes and isn't read.
//     - HR-5 and HR-7: GitHub text going out is refused if it holds a token pattern or Codex's
//       handle: comment and PR bodies and titles, label names and descriptions, release notes,
//       GraphQL queries and fields (a body from stdin, /dev/stdin included, is read from the whole
//       command, heredoc included), commit messages and the branch name being pushed. The whole
//       command is also checked, so text that the parsed words lose (inside `$(...)`, or after a
//       PowerShell escape such as `n, which is decoded first) is still seen. Text it can't read is
//       refused: an inline value holding "$", a command substitution other than a lone heredoc `cat`,
//       an unquoted heredoc whose body holds "$", a backtick or a backslash (bash changes those), a
//       heredoc `cat` whose body holds a line bash would take as its delimiter, any bash call with
//       a heredoc and a carriage return, an unquoted heredoc and a line ending in "\", a delimiter
//       word holding "$", a backtick or "(", or both a double quote and a backslash, or an unclosed
//       parse, and a
//       GraphQL query made by a substitution. Substitutions are found by account-guard's own
//       splitter, which knows quotes, comments and heredocs, in the call and in each nested
//       shell's own text, at every level (`bash -c '...'`). Lines added to files
//       are checked for token patterns only (AGENTS.md lets repo files keep the handle); a match in
//       a test file is a notice, since tests hold token-shaped fixtures. A comment body carrying the
//       Codex-lane sentence "Act only on this comment." passes the handle check with a notice.
//     - HR-8: starting Firefox with a profile named Mako is refused, directly or through
//       Start-Process, start, Invoke-Expression or eval.
//     - HR-9 and AB-3: GitHub text with a line that starts "READY TO MERGE" (after list, quote,
//       bold or emoji marks), or a TLDR line "Ready to merge: READY TO MERGE" or "...: yes", about a
//       PR is refused (on every guarded action but a push, marking a PR ready included)
//       unless that PR's latest head has every check run finished and passing, an "Independent
//       review (Opus)" comment by an agent login since the head commit, Codex's pass (a 👍 by
//       chatgpt-codex-connector[bot] since the head commit) or the TLDR's D-091 line ("Claude's
//       review alone (D-091"), and an author other than ABlueAI. The PR is read in the repository
//       the write goes to: its -R or API route, else the session's GH_REPO, else the `origin` of
//       the directory it runs in; a claim whose command sets GH_REPO itself is refused.
//
// Fail closed: input it can't read, a missing session id, a register it can't parse (only an edit
// to the register alone then passes, so it can be fixed), a body it can't read (a folder, a device,
// a network path, a path built from a variable, a file the same call writes with a redirect or a
// copy, move or write command it runs, grouped, wrapped or nested ones included, a destination
// that is a folder, or may be one after a change of directory, counting as the folder it goes into), a
// push or commit whose directory it can't place or that is a network path, a push ref that starts
// with "-" (it would reach the gate's own git calls as an option), a command with an unclosed quote
// or bracket that names gh or git, gh or git run through eval, Invoke-Expression, Start-Process or
// `env -S`, or an error while deciding on a guarded action exits 2 with the reason (Claude Code
// blocks the call and shows stderr). Exit 0 allows, and a passing notice goes to the agent as
// additionalContext. settings.json sets onFailure: "block", so a hook that can't start also blocks.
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
// Wrappers `bash -c` (and `-lc` and other flag groups holding c), `sh -c`, `pwsh -Command` (and its
// prefixes, `-CommandWithArgs` too), `powershell -Command` and `cmd /c` are unwrapped; leading
// variable assignments (`X=1`, `X+=1`, `A[k]=1`, PowerShell `$r = `, `$r += `), `env`, `xargs`, `nice`,
// `timeout`, `stdbuf`, `time`, `command`, `exec`, `coproc` and loop or conditional words (`do`,
// `then`, `else` and so on) are skipped.
// Commands bash builds or reads at run time (rework run 13, found by running generated commands
// through bash with stub gh and git programs and through the gate; app/rule-gate.test.js "rework
// run 13 classes") are refused as unreadable: a program name, a gh group or verb or a git
// subcommand made at run time (a variable, a substitution, a pattern, a brace list or ANSI-C
// quotes) when the words after it read as a GitHub write; a whole command made at run time (`$c`,
// `$(...)`, backticks, PowerShell `& $c`); a program the gate doesn't list whose later words hold
// gh, git, a shell, eval or iex that reads as a write (`setsid gh ...`, `sudo -u u gh ...`, `find
// -exec`), or a run-time name followed by words that do; the text a program runs as shell text
// (`trap`, `alias`, `su -c`, `script -c`, `watch`, `flock`, `parallel` and the like), read as a
// command; interpreter code (`node -e`, `python3 -c`, `perl -e`, awk's and sed's program) that holds
// a literal gh or git write; a shell, pwsh or cmd that reads its commands from stdin; `source` or
// `.` on stdin or a process substitution; `make -f -`; xargs filling in a gh or git command's words
// or a shell's text; a command substitution inside the quoted text a shell, eval or iex runs; a
// `case` inside a command substitution whose arms' commands read as a write, or whose arms hold
// what can move a pattern's or the case's end for the parser (a nested case, a quote, a comment, a
// backslash, a substitution); and a program word that bash splits into the program and its first
// words (an unquoted substitution in it, a positional parameter, or a variable the same call sets),
// as the program or among the words of a launcher (`setsid`, `sudo`, `chrt`, `flock` and the like;
// review run 13), and also a special parameter (`$_`), a variable bash sets itself (`$REPLY`,
// `${MAPFILE[0]}`, `$BASH_REMATCH`, `$OPTARG`), an expansion whose operator text holds a space or
// an expansion (`${C:-gh pr}`, `${C/x/gh pr}`), a list of variable names (`${!g*}`), and for the
// program word a brace list or a pattern, which can make more than one word; that check comes
// before the program's own, whatever its last path part reads as. Under another program, a gh group
// counts only when one of gh's own verbs for it follows (a verb made at run time counts too, in
// `run`, `release` and `cache` only with what gh's writes there need after it), and a shell that
// xargs runs keeps xargs's words unknown (review run 14). `sudo`, `doas`, `setsid` and `ionice` are
// read past with their options. Also refused (found after run 13 the same way): a name made to run
// gh or git (`alias g=gh`, `hash -p`, a gh or git alias set in the call, a git alias that runs
// shell text), a program or script the same call writes, words that read as a gh write or a push
// under another program name (a copy or link of gh), interpreter code attached to its option
// (`python3 -c"..."`), and a variable that makes a shell run a file or text (BASH_ENV, ENV,
// PROMPT_COMMAND, the prompts). After run 14: gh's command is read the way gh reads it (an option
// before the group or the verb takes the next word); a first word that isn't one of gh's commands
// (an alias or an extension), `gh extension exec` and `gh copilot` are refused, `gh agent-task`
// counts as a write, and gh's verb aliases (`issue new`) are read as their verbs; git's
// `--config-env` and `--attr-source` take the next word, and a git alias set from a variable, made
// at run time or set through GIT_CONFIG_* in the call is refused.
// After run 15: xargs may finish only a gh read whose group and verb are shown, or a git subcommand
// that takes no command or push from later words; the text a program runs (trap, `su -c`, `flock
// -c`, `script -c`, watch, tmux and the like) is refused when the shell makes it; under any program
// the gate doesn't know only prints, a word that reads as a GitHub write when run as a command
// counts (`tmux new -d '...'`, `npx -c`, `ssh host '...'`); bash-like shells (rbash, mksh, ash and
// the like) are read as bash, and the others (fish, tcsh, nu and the like) are refused when their
// text names gh or git or can build a command; `at`, `batch`, `tmux send-keys` and `screen -X` are
// refused; BASH_ENV, PROMPT_COMMAND and the prompts are refused when any command sets them (`printf
// -v PS4`, `read`, `declare -n`, `${PS4:=...}`); a program the same call writes is refused with or
// without a path, gh and git included; gh's command words are read at any place among another
// program's words; a git alias set in the call is read as the command it names, `git config`
// setting an alias is refused, and so is a subcommand that isn't one of git's own (an alias set
// before the call, or a `git-<name>` program); the text git runs for `rebase --exec`, `bisect run`,
// `submodule foreach`, `difftool -x`, `filter-branch`, `--upload-pack` and the like is read;
// `git-push` and the other dashed names are read as git; `subtree push`, `send-pack`, `http-push`,
// the remote helpers, `--exec-path=` and GIT_EXEC_PATH are refused; a shell's text is read after
// any options before or after `-c` (`bash -c -e '...'`, `bash -Cc`, `fish -ic`); IFS, PS4 and the
// other variables bash sets count as run-time words (`gh${IFS}pr`); a file curl or wget writes
// counts as a program the call writes; a wrapper's options are read the way getopt reads them
// (`env -vS`, `xargs -0I {}`), and the text `env -S` splits is refused when it names gh or git
// anywhere or holds an escape, an expansion or a quote; and a program word with a blank that reads
// as a write (`sudo -s '...'`) is refused; a subscript holding a command that reads as a write
// (`a='x[$(...)]'`, which bash's arithmetic runs) is refused wherever it is, and so is `${a@P}`;
// the command compgen's or complete's `-C` or mapfile's `-C` runs is read like trap's; and a shell
// whose script is stdin or another open file (`bash /dev/stdin`, `/dev/fd/3`) reads stdin. In
// PowerShell, the call operator on an expression (`& (Get-Command gh) ...`) is read with the words
// after it, and .NET's process start and `| iex` with no text are refused. An option's value after
// "=" is read as a command (`ssh -o ProxyCommand=...`); and an option that names a program to run
// (`rg --pre`) is refused when the program names gh or git, is made at run time or is written by
// the call. After run 16: zsh's `-O` is read as a flag (only bash's takes a value); a git alias set
// in the call and named like a git command (`credential-osxkeychain`) is refused; a prompt set by a
// builtin after `if`, `while`, `!` or `{` is refused; and `trap '' INT` passes. After run 17: a
// shell other than bash given `-O` is refused (`sh` may be bash, where `-O` takes a value, or zsh,
// where it doesn't); a shell's script counts as stdin when its path, made whole, leads to stdin or
// an open file (`/dev//stdin`, `../../dev/stdin`, `/proc/self/fd/../fd/0`), or when the path is
// made at run time (`"$S"`); a builtin that sets a prompt is read wherever it stands (`function f
// { read PS4`), and a setter given a name made at run time (`printf -v "$X"`) or a nameref
// (`declare -n`) is refused; in PowerShell, the call operator is read after any operator (`$r=&
// (...)`), and .NET's process start in known spellings (`New-Object Diagnostics.Process`,
// `.StartInfo`, `::Start(`) and WMI's `Win32_Process` are refused. The checks for git settings and
// environment variables set in the call (`core.editor`, `GIT_EDITOR`) were taken out after run 17:
// they are a known gap again (below). After the extra run (run 18): a relative script path is read
// from the folder the call moved to; a name only a device has (`stdin`, `fd/0`, `0`) counts
// wherever the call is, since the folder can move in ways the gate doesn't follow (`eval cd /dev`);
// a link to a device counts as the device; `source`, `.` and `make -f` read their file the same
// way, and make's MAKEFILES, and MAKEFLAGS beyond flags that read no file, count like BASH_ENV; a
// shell under another program (`find -exec bash {}`) whose script leads to stdin is refused; read's
// and mapfile's option clusters are read the way getopt reads them (`read -pi NAME`); and in
// PowerShell, reflection, COM and Visual Basic process starts are refused, and so is gh's or git's
// name given as a value (`$f = 'gh'`, `(Get-Command gh)`) in a call that holds a GitHub write's
// words, whichever way the call would start it. After an independent security review of 9cd8928:
// a relative body file, a push or commit, or a gh call that takes its repository from the folder
// is refused when the call moves the folder in any way but one plain leading `cd <path> &&` (a
// variable or pattern, `env -C`, `sudo -D`, a move inside eval, a function, a subshell, a loop or
// a condition, an option, `source`, a PowerShell script, autocd or CDPATH set in the call), since
// the gate would read the folder it last saw, which may not be the one the command runs in. Every
// move anywhere in the call counts, also one written after the write (a loop runs it again, a
// function runs later; review run 20). A body file is read the way the command opens it: through
// the file system, so `link/..` goes to the link target's parent (on Windows, `..` is resolved by
// text, as Windows does), and on Windows only `X:\` and `\\` count as a full path.
//
// Known gaps (it guards honest sessions, like account-guard.js; not a security boundary): the gate's
// own state in .mako-rule-gate/ can be written by a shell command; a GitHub write from a script
// file, an npm script, a file `source` reads (one the same call writes is refused), interpreter code
// read from stdin (a here-document or a pipe), or interpreter code that builds the command (`'g'+'h'`);
// a command, or a program and its first words, held in a variable set before the call (the
// session's environment) or made at run time under a program that runs another and isn't listed as
// a launcher or as running text (issue #683); a word with no blank that a program the gate doesn't
// list runs as shell text; a value bash's arithmetic reads whose subscript command is put together
// at run time from pieces (the literal `x[$(...)]` is refused);
// `pwsh -EncodedCommand` and a body piped into stdin (both refused, since they can't be read);
// `curl` to api.github.com; settings, environment variables and hooks that make gh or git run
// another program (a pager, an editor, a browser, `core.sshCommand`, `core.hooksPath`, a git `-c`
// setting, a config file or hook the call writes), set before the call or in it; PowerShell code
// that builds gh's or git's name, or a .NET type, COM or WMI class name, from pieces, or starts
// a process through an API the gate doesn't name; a git extension the gate lists that pushes
// (`git lfs push` sends large files, not commits); short options
// with the value attached (`-b"x"`); PowerShell array splats (`gh @a`); a rate-limit reply from
// `git push` itself; GH_REPO set where the gate can't see it (a file the shell sources); a CDPATH
// set before the call (the session's environment), which a leading `cd <name>` follows. Each of
// the gate's own gh and git calls has a 15-second limit, but the calls for one decision have no
// overall limit.
// The MCP login is checked through gh's login, which may differ from the MCP server's token.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const register = require('./rule-register.js');

const BLOCKED_LOGIN = 'ablueai';
const AGENT_LOGINS = new Set(['ablueagent', 'mako-agents[bot]']);
const APP_TOKEN = Symbol('app-installation-token');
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
// A READY TO MERGE claim: a line that starts with it (after markdown marks and any emoji, ✅ too),
// or the TLDR's "Ready to merge:" line saying READY TO MERGE or yes (the template's form).
const READY_LEAD = String.raw`^[\s>*_\x60#\-:|]*(?:\p{Extended_Pictographic}️?[\s*_]*)*`;
const READY_CLAIM = new RegExp(`${READY_LEAD}READY TO MERGE\\b`, 'mu');
const READY_LABEL = new RegExp(`${READY_LEAD}ready to merge[\\s*_]*:[\\s*_]*(?:READY TO MERGE|yes)\\b`, 'miu');
const isReadyClaim = (t) => typeof t === 'string' && (READY_CLAIM.test(t) || READY_LABEL.test(t));
// account-guard.js's check of what `gh api user --jq .login` printed.
const LOGIN_FORMAT = /^[A-Za-z0-9-]{1,39}(?:\[bot\])?$/;
// Names that read stdin (or a device) instead of a file: read as `-`, never opened by the gate.
const STDIN_NAMES = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0', 'con', 'conin$']);
// A network path (`\\host\share`, `//host/x`, `\\?\UNC\...`): the hook runs before the command is
// approved, so it never opens one the command names (account-guard.js does the same).
const isNetworkPath = (p) => /^[\\/]{2}/.test(String(p || ''));
// A shell assignment before a command: `X=1`, `X+=1`, `A[k]=1` or `A[k]+=1`. Bash runs the command
// after any of them, even when the subscript isn't valid (rework run 12).
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*(\[.*\])?\+?=/;
// A word without spaces that names a variable, in any spelling that sets or clears it (`X=`, `X+=`,
// `export X`, `read X`, `printf -v X`, `unset X`, `env -u X`, `$env:X`, `${env:X}`, `Env:X`, `'X'`
// in a .NET call): the gate can't tell the value gh will use (rework run 12). Text with spaces,
// such as an inline body, isn't counted.
const namesVar = (names) => {
  const re = new RegExp(`(?<![A-Za-z0-9_])(${names})(?![A-Za-z0-9_])`, 'i');
  return { test: (w) => !/\s/.test(w) && re.test(w) };
};
// Variables that make gh write as another account than the one the gate looked up, and GH_REPO.
const GH_ENV = namesVar('GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GH_CONFIG_DIR|GH_HOST');
const GH_REPO_SET = namesVar('GH_REPO');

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
  // stdin by name (`/dev/stdin` and the like) is read as `-`: the gate's own stdin is the hook input.
  if (STDIN_NAMES.has(String(file).toLowerCase())) { ctx.stdinBody = true; return ''; }
  if (/[$%`]/.test(file)) refuse(`the body file ${file} is named through a variable, which the gate can't read before the command runs. Name the file directly.`);
  if (isNetworkPath(file) || isNetworkPath(ctx.dir)) refuse(`the body file ${file} is on a network path, and the gate never opens one before a command is approved. Copy it to a local file first.`);
  const base = path.basename(file);
  // A redirect straight into the file, or a command the shell runs (parsed, so "Move" in a title
  // isn't one, and a copy inside `( )`, after `then` or under `timeout` is) that writes it
  // (pr-reviewer, rework runs 2 and 3).
  const redirect = new RegExp(`(>>?|\\btee\\b(\\s+-a)?)\\s*['"]?[^\\s'"]*${escapeRe(base)}['"]?(?=\\s|$|[;&|)])`, 'i');
  if (redirect.test(ctx.command) || writesFile(ctx, base)) {
    refuse(`this command writes ${file} and posts it in the same call, so the gate would read the old text. Write the body file in an earlier call, then post it.`);
  }
  // After a folder move the gate can't follow exactly, a relative name may be another file than
  // the one the gate reads (an independent security review of 9cd8928, HIGH).
  if (!fullPath(file)) ROOT_MOVES.relBody = true;
  if (!fullPath(file) && folderUnsure(ctx)) {
    refuse(`the body file ${file} is named relative to a folder this call moves in a way the gate can't follow exactly, so the gate can't be sure which file is sent. Name the body file by its full path.`);
  }
  const full = path.resolve(ctx.dir, file);
  // The command opens the name through the file system, which follows a link before `..` (run
  // 20); path.resolve would drop `link/..` by text. Windows resolves `..` by text itself.
  let open = full;
  if (process.platform !== 'win32') {
    let real = null; try { real = fs.realpathSync(ctx.dir); } catch { /* no such folder: stat below says so */ }
    open = String(file).startsWith('/') ? String(file) : real ? `${real}/${file}` : full;
  }
  if (isNetworkPath(full)) refuse(`the body file ${file} is on a network path, and the gate never opens one before a command is approved. Copy it to a local file first.`);
  let st;
  try { st = fs.statSync(open); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') refuse(`the body file ${file} doesn't exist yet. Write it in an earlier call, then post it.`);
    throw err;
  }
  // A device, pipe or folder can't be read ahead of the command without changing what it sends.
  if (!st.isFile()) refuse(`the body file ${file} is not a plain file (a device, pipe or folder), so the gate can't read it before the command runs. Write the body to a file first.`);
  return fs.readFileSync(open, 'utf8');
}

const fieldValue = (v, ctx, isTyped) => (isTyped && typeof v === 'string' && v.startsWith('@') ? readBodyFile(v.slice(1), ctx) : v);

// ---------------------------------------------------------------------------------------------
// Classifying a tool call into hits: { action, target, text[], pr, repo, dir, ... }

const API_VALUE = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input',
  '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview', '--hostname']);
const TEXT_FIELDS = new Set(['body', 'title', 'message', 'content', 'head', 'branch', 'commit_title', 'commit_message']);

function classifyGhApi(args, ctx) {
  let method = null; let body = false; let endpoint = null; let input = null;
  const entries = []; // every -f/-F field: { k, v, typed }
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
      entries.push({ k, v: String(value || '').slice(k.length + 1), typed: name === '-F' || name === '--field' });
    }
    if (name === '--input') { body = true; input = value; }
  }
  if (!endpoint) return null;
  const verb = method || (body ? 'POST' : 'GET');
  if (verb === 'GET' || verb === 'HEAD') return null;
  const route = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  const graphql = route === 'graphql';
  // Text fields (all fields of a GraphQL call, whose variables can carry any text); `inline` keeps
  // the ones written in the command itself, so one built from a variable or substitution is caught.
  const fields = {}; const text = []; const inline = []; let query;
  for (const { k, v, typed } of entries) {
    const fromFile = typed && v.startsWith('@');
    if (graphql && k === 'query') { query = fromFile ? readBodyFile(v.slice(1), ctx) : v; continue; }
    if (!graphql && !TEXT_FIELDS.has(k) && k !== 'draft') continue;
    const val = fieldValue(v, ctx, typed);
    fields[k] = val;
    if (graphql || TEXT_FIELDS.has(k)) { text.push(val); if (!fromFile) inline.push(v); }
  }
  if (input) {
    const raw = readBodyFile(input, ctx);
    if (raw) {
      try {
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj)) {
          if (graphql && k === 'query' && typeof v === 'string') query = v;
          else if (graphql && v && typeof v === 'object') text.push(JSON.stringify(v));
          else if (TEXT_FIELDS.has(k) && typeof v === 'string') text.push(v);
        }
        if (obj.draft === false) fields.draft = 'false';
      } catch { text.push(raw); }
    }
  }
  const m = /^repos\/([^/]+)\/([^/]+)\/(.*)$/.exec(route);
  const repo = m ? `${m[1]}/${m[2]}` : null;
  const rest = m ? m[3] : route;
  let r;
  // GraphQL is a write unless its query was read (inline, from a file or --input) and holds no
  // mutation; a write's query and variables are checked as GitHub text (typescript-reviewer, rework run 1).
  // A query made by a command substitution reads as empty here, so it can't count as a read: the
  // call is then a write the gate can't read, and is refused (found while writing the TLDR for
  // rework run 2: it passed every check, the login included).
  if (graphql) {
    const madeBySubst = (ctx.levels || [[ctx.command || '', ctx.mode]]).some(([c, m]) => substitutions(c, m).some((t) => !readableHeredocCat(t)));
    const readOnly = typeof query === 'string' && query.trim() !== '' && !madeBySubst && !ctx.stdinBody && !/\bmutation\b/i.test(query);
    if (readOnly) return null;
    return { action: 'write', text: [query || '', ...text], inline, repo: null,
      unreadable: madeBySubst ? 'the command holds a command substitution, so the gate can\'t tell whether it made the GraphQL query; write the query to a file and pass -F query=@<file>' : null };
  }
  if (rest === 'pulls' && verb === 'POST') return { action: 'pr-create', target: fields.head || null, text, inline, repo };
  if ((r = /^pulls\/(\d+)\/ccr\/ready_for_review$/.exec(rest))) return { action: 'pr-ready', target: r[1], pr: r[1], text, inline, repo };
  if ((r = /^(?:issues|pulls)\/(\d+)\/comments$/.exec(rest)) && verb === 'POST') return { action: 'comment', target: r[1], pr: r[1], text, inline, repo, posting: true };
  if (/^(?:issues|pulls)\/comments\/\d+$/.test(rest)) return { action: 'comment', target: 'edit', text, inline, repo, posting: true };
  if ((r = /^(?:pulls|issues)\/(\d+)$/.exec(rest)) && verb === 'PATCH') {
    if (fields.draft === 'false') return { action: 'pr-ready', target: r[1], pr: r[1], text, inline, repo };
    return { action: text.length || ctx.stdinBody ? 'comment' : 'write', target: r[1], pr: r[1], text, inline, repo };
  }
  if (rest === 'issues' && verb === 'POST') return { action: 'comment', target: 'new-issue', text, inline, repo };
  return { action: 'write', text, inline, repo };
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
  '--remove-reviewer', '--add-project', '--remove-project', '-q', '--jq', '--json', '--recover', '-s', '--state',
  '-c', '--comment', '--color', '-d', '--description', '-n', '--notes', '--notes-file']);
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
const GH_WRITE_GROUPS = new Set(['pr', 'issue', 'label', 'release', 'repo', 'workflow', 'run', 'secret', 'variable', 'gist', 'ruleset', 'cache', 'agent-task']);
// gh verbs that write, for reading a run-time name among another program's words.
// gh's verbs in each write group (gh 2.x, `new` and `ls` included), to tell gh's words from another
// program's that share a group's name (`npm run test`, `npm cache clean`; review run 14).
const GH_VERBS = {
  pr: ['checkout', 'co', 'checks', 'close', 'comment', 'create', 'new', 'diff', 'edit', 'list', 'ls', 'lock', 'merge', 'ready', 'reopen', 'revert', 'review',
    'status', 'unlock', 'update-branch', 'view'],
  issue: ['close', 'comment', 'create', 'new', 'delete', 'develop', 'edit', 'list', 'ls', 'lock', 'pin', 'reopen', 'status', 'transfer', 'unlock', 'unpin', 'view'],
  label: ['clone', 'create', 'delete', 'edit', 'list', 'ls'],
  release: ['create', 'new', 'delete', 'delete-asset', 'download', 'edit', 'list', 'ls', 'upload', 'view', 'verify', 'verify-asset'],
  repo: ['archive', 'autolink', 'clone', 'create', 'new', 'delete', 'deploy-key', 'edit', 'fork', 'gitignore', 'license', 'list', 'ls', 'rename',
    'set-default', 'sync', 'unarchive', 'view'],
  workflow: ['disable', 'enable', 'list', 'ls', 'run', 'view'],
  run: ['cancel', 'delete', 'download', 'list', 'ls', 'rerun', 'view', 'watch'],
  secret: ['delete', 'remove', 'list', 'ls', 'set'],
  variable: ['delete', 'remove', 'get', 'list', 'ls', 'set'],
  gist: ['clone', 'create', 'new', 'delete', 'edit', 'list', 'ls', 'rename', 'view'],
  ruleset: ['check', 'list', 'ls', 'view'],
  cache: ['delete', 'list', 'ls'],
  'agent-task': ['create', 'list', 'view'],
};
const GH_WRITE_VERBS = new Set(Object.values(GH_VERBS).flat().filter((v) => !GH_READ_VERBS.has(v) && !['get', 'check', 'gitignore', 'license', 'verify', 'verify-asset'].includes(v)));
// Whether words that start with a gh write group (options before it allowed) go on with one of that
// group's verbs, as gh's do; with `write`, one that writes. With `literal`, a verb made at run time
// doesn't count (a literal program name such as `node scripts/brain.js pack pr "$n"`); with `runIds`,
// a run id made at run time does (after a program name made at run time; review run 15).
function ghVerbFollows(words, write = false, opts = {}) {
  // The group and verb as gh reads them (an option takes the next word: ghNextWord), and, in case
  // that reading is wrong for an option, the first words that aren't options. `opts.from` is where
  // the words start; each word list is scanned once, so a long one stays linear.
  const sc = ghScan(words);
  const from = opts.from || 0;
  return [...new Set([sc.nextCmd[from], sc.nextPos[from]])].some((j) => {
    if (j >= sc.n) return false;
    const group = GH_COMMAND_ALIASES[words[j]] || words[j];
    if (!Object.prototype.hasOwnProperty.call(GH_VERBS, group)) return false;
    const p1 = sc.nextPos[j + 1];
    const at = [sc.nextCmd[j + 1], p1, p1 < sc.n ? sc.nextPos[p1 + 1] : sc.n].filter((k) => k < sc.n);
    // A verb made at run time could be any of them. Groups other programs also have (`uv run "$X"`,
    // `./release.sh release "$V"`, `npm cache "$X"`) count it only when what gh's write verbs need
    // follows: a run id for `run` (each of its writes needs one), any word for `release` and `cache`.
    const runTime = (k) => (group === 'run' ? sc.targetAfter[k + 1] || (!!opts.runIds && sc.runTimeAfter[k + 1])
      : ['release', 'cache'].includes(group) ? k + 1 < sc.n : true);
    return at.some((k) => {
      const v = words[k];
      return (!opts.literal && runTimeName(v) && runTime(k)) || (GH_VERBS[group].includes(v) && (!write || GH_WRITE_VERBS.has(v)));
    });
  });
}
// For each place in a word list: where gh's next command word is (ghNextWord), the next word that
// isn't an option, and whether a run id (or a word made at run time) comes later.
const GH_SCANS = new WeakMap();
function ghScan(words) {
  let sc = GH_SCANS.get(words);
  if (sc) return sc;
  const n = words.length;
  const nextCmd = new Array(n + 2).fill(n); const nextPos = new Array(n + 2).fill(n);
  const targetAfter = new Array(n + 2).fill(false); const runTimeAfter = new Array(n + 2).fill(false);
  for (let i = n - 1; i >= 0; i--) {
    const x = words[i]; const opt = x.startsWith('-');
    const takes = opt && x !== '--' && !x.includes('=') && (x.startsWith('--') ? !['--help', '--version'].includes(x) : x.length === 2 && x !== '-h');
    nextPos[i] = opt ? nextPos[i + 1] : i;
    nextCmd[i] = !opt ? i : (takes && i + 1 < n ? nextCmd[i + 2] : nextCmd[i + 1]);
    targetAfter[i] = GH_TARGET.test(x) || targetAfter[i + 1];
    runTimeAfter[i] = runTimeName(x) || runTimeAfter[i + 1];
  }
  sc = { n, nextCmd, nextPos, targetAfter, runTimeAfter };
  GH_SCANS.set(words, sc);
  return sc;
}
const GH_TARGET = /^(#?\d+|https?:\/\/\S*github\S*|--(repo|yes|failed|job|debug)(=.*)?|-R)$/;

// gh's own top-level commands and their aliases (gh 2.89, `gh <command> --help`). Any other first
// word runs a gh alias or an extension, which can run any gh command or shell text (`co`, gh's
// default alias, can be redefined, so it counts as one).
const GH_COMMANDS = new Set(['auth', 'browse', 'codespace', 'gist', 'issue', 'org', 'pr', 'project', 'release', 'repo', 'cache', 'run', 'workflow',
  'agent-task', 'alias', 'api', 'attestation', 'completion', 'config', 'copilot', 'extension', 'gpg-key', 'label', 'licenses', 'preview', 'ruleset',
  'search', 'secret', 'ssh-key', 'status', 'variable', 'help', 'version', 'actions', 'environment', 'accessibility', 'exit-codes', 'formatting',
  'mintty', 'reference', 'credits']);
// gh's verb aliases (gh 2.89, `gh <group> <verb> --help`): `gh issue new` is `gh issue create`.
const GH_VERB_ALIASES = { new: 'create', ls: 'list', co: 'checkout', remove: 'delete' };
const GH_COMMAND_ALIASES = { cs: 'codespace', 'agent-tasks': 'agent-task', agent: 'agent-task', agents: 'agent-task', at: 'attestation',
  extensions: 'extension', ext: 'extension', rs: 'ruleset', a11y: 'accessibility' };
// The next command word from `from`, the way cobra finds gh's command: an option is skipped, and
// one with no "=" (other than --help, -h and --version) takes the next word as its value, as cobra
// assumes for a flag it doesn't know at that level (`gh pr --body-file r.md comment 5` and `gh
// --body-file r.md pr comment 5` both run `pr comment`; verified with gh 2.89). The skipped options
// stay with the command's own arguments.
function ghNextWord(words, from) {
  const opts = []; let i = from;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    const takes = w !== '--' && !w.includes('=') && (w.startsWith('--') ? !['--help', '--version'].includes(w) : w.length === 2 && w !== '-h');
    opts.push(w);
    if (takes && i + 1 < words.length) { opts.push(words[i + 1]); i += 2; } else i++;
  }
  return { at: i, opts };
}

function classifyGh(words, ctx) {
  const g = ghNextWord(words, 1);
  const group = GH_COMMAND_ALIASES[words[g.at]] || words[g.at];
  // An option before the group or verb whose name is made at run time can take a word or not.
  const unsureOpt = (o) => o.some((x) => x.startsWith('-') && !x.includes('=') && /[$`]/.test(x));
  // An api route is read by classifyGhApi, with any option before `api`.
  if (group === 'api') {
    if (unsureOpt(g.opts)) return { action: 'opaque', reason: 'an option before gh\'s command is made when the shell runs it' };
    return classifyGhApi([...g.opts, ...words.slice(g.at + 1)], ctx);
  }
  const v = ghNextWord(words, g.at + 1);
  const verb = GH_VERB_ALIASES[words[v.at]] || words[v.at];
  const madeAtRunTime = { action: 'opaque', reason: 'gh\'s command is made when the shell runs it (a substitution, a variable or a pattern)' };
  // A group or verb made when the shell runs it (`gh $(echo pr) comment`) can be any command (rework 13).
  if (typeof group === 'string' && runTimeName(group)) return madeAtRunTime;
  // A first word that isn't one of gh's commands runs a gh alias or an extension.
  if (typeof group === 'string' && !GH_COMMANDS.has(group)) return { action: 'opaque', notGhCommand: true, reason: `\`gh ${group}\` isn't one of gh's own commands, so it runs a gh alias or an extension, which can run any gh command or shell text` };
  if (typeof verb === 'string' && runTimeName(verb)) return madeAtRunTime;
  if (unsureOpt([...g.opts, ...v.opts])) return { action: 'opaque', reason: 'an option before gh\'s command is made when the shell runs it' };
  // `gh alias set` and `gh alias import` make a name that runs any gh command or shell text, and
  // `gh extension exec` runs an extension; `gh copilot` runs another agent, which can run commands.
  if (group === 'alias' && ['set', 'import'].includes(verb)) return { action: 'opaque', reason: 'a gh alias can run any gh command or shell text' };
  if (group === 'extension' && verb === 'exec') return { action: 'opaque', reason: '`gh extension exec` runs an extension, which can run any gh command or shell text' };
  if (group === 'copilot') return { action: 'opaque', reason: '`gh copilot` runs another agent, which can run commands' };
  const args = [...g.opts, ...v.opts, ...words.slice(v.at + 1)];
  const pos = firstPositional(args);
  const repoOpt = optionValues(args, ['-R', '--repo'])[0] || null;
  // Text options by group: `-F` is a body file only for pr and issue (in `gh workflow run` it is a
  // field), `-c` is a close comment there and a colour in `gh label`, and releases take notes.
  const inlineOpts = { pr: ['-b', '--body', '-t', '--title', '-c', '--comment', '-l', '--label', '--add-label'],
    issue: ['-b', '--body', '-t', '--title', '-c', '--comment', '-l', '--label', '--add-label'],
    release: ['-n', '--notes', '-t', '--title'], label: ['-d', '--description'] }[group] || [];
  const fileOpts = { pr: ['-F', '--body-file'], issue: ['-F', '--body-file'], release: ['-F', '--notes-file'], 'agent-task': ['-F', '--from-file'] }[group] || [];
  // A label's name and an agent task's description are words of their own (every word that isn't
  // an option is read for an agent task, option values included).
  const inline = [...optionValues(args, inlineOpts), ...(group === 'label' && pos ? [pos] : []), ...(group === 'agent-task' ? args.filter((a) => !a.startsWith('-')) : [])];
  const textOf = () => [...inline, ...optionValues(args, fileOpts).map((f) => readBodyFile(f, ctx))];
  if (group === 'pr' && (verb === 'create' || verb === 'new')) return { action: 'pr-create', target: optionValues(args, ['-H', '--head'])[0] || null, text: textOf(), inline, repo: repoOpt };
  if (group === 'pr' && verb === 'ready') {
    if (args.includes('--undo')) return { action: 'write', text: [], repo: repoOpt };
    return { action: 'pr-ready', target: pos, pr: pos, text: [], repo: repoOpt };
  }
  if ((group === 'pr' || group === 'issue') && verb === 'comment') return { action: 'comment', target: pos, pr: pos, text: textOf(), inline, repo: repoOpt, posting: true };
  if ((group === 'pr' || group === 'issue') && (verb === 'edit' || verb === 'create')) return { action: 'comment', target: pos || verb, pr: pos, text: textOf(), inline, repo: repoOpt };
  if (GH_WRITE_GROUPS.has(group) && verb && !GH_READ_VERBS.has(verb)) return { action: 'write', text: textOf(), inline, repo: repoOpt };
  return null;
}

// git's global options that take the next word as their value (git 2.43; `--config-env` and
// `--attr-source` verified, `--super-prefix` for older versions).
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--attr-source', '--super-prefix']);
// A git setting made outside the words gate reads: through the environment in the call, or from a
// variable (`--config-env`). Either can make an alias that runs shell text.
const GIT_ENV_CONFIG = /\bGIT_CONFIG_(PARAMETERS|COUNT|KEY_\w+|VALUE_\w+)\b/;
// git's own commands (git 2.43's `git --list-cmds=main,nohelpers`, those added up to 2.52, and the
// helpers and extensions that push nothing). Any other subcommand runs an alias or a `git-<name>`
// program, which can run any git command or shell text (review run 15).
const GIT_COMMANDS = new Set(('add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap '
  + 'check-ref-format checkout write-tree checkout-index cherry cherry-pick clean clone column commit commit-graph commit-tree config count-objects '
  + 'credential credential-cache worktree credential-store daemon describe diagnose diff diff-files diff-index diff-tree difftool whatchanged '
  + 'fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects version gc '
  + 'get-tar-commit-id grep hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers '
  + 'log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours '
  + 'merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv '
  + 'name-rev notes pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase '
  + 'receive-pack reflog remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace request-pull rerere reset '
  + 'restore rev-list rev-parse revert rm send-pack verify-tag shell shortlog show show-branch show-index show-ref sparse-checkout stage stash '
  + 'status stripspace submodule verify-pack subtree switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info '
  + 'upload-archive verify-commit upload-pack var replay refs backfill last-modified repo gui citool send-email p4 svn cvsimport cvsserver '
  + 'cvsexportcommit archimport web--browse lfs filter-repo credential-manager credential-manager-core credential-wincred credential-osxkeychain '
  + 'credential-libsecret update-git-for-windows').split(' '));
// `git-push` and the like run as the git command they name.
const gitDashed = (p) => /^git-./.test(p) && GIT_COMMANDS.has(p.slice(4));
// git's subcommand as git reads it: past its global options and their values.
function gitSubAt(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += GIT_VALUE.has(words[i]) ? 2 : 1;
  return { at: i, sub: words[i] };
}
// git options whose value git runs as a shell command (git 2.43's documentation).
const GIT_TEXT_OPTS = {
  rebase: ['-x', '--exec'], difftool: ['-x', '--extcmd'],
  'filter-branch': ['--setup', '--env-filter', '--tree-filter', '--index-filter', '--parent-filter', '--msg-filter', '--commit-filter', '--tag-name-filter'],
  fetch: ['--upload-pack'], pull: ['--upload-pack'], clone: ['-u', '--upload-pack'], 'ls-remote': ['-u', '--upload-pack', '--exec'],
  archive: ['--exec'], 'fetch-pack': ['--upload-pack', '--exec'], push: ['--receive-pack', '--exec'], grep: ['-O', '--open-files-in-pager'],
  'send-email': ['--sendmail-cmd', '--to-cmd', '--cc-cmd', '--header-cmd', '--smtp-server'], instaweb: ['-d', '--httpd'],
};
// gh verbs that only read, and git subcommands that take neither a command nor a push from words
// added after them: what xargs may finish (review run 15).
const GH_XARGS_READS = new Set(['list', 'ls', 'view', 'status', 'diff', 'checks', 'watch']);
const GIT_XARGS_OK = new Set(['add', 'rm', 'mv', 'log', 'show', 'diff', 'status', 'ls-files', 'ls-tree', 'blame', 'annotate', 'checkout', 'restore',
  'switch', 'rev-parse', 'rev-list', 'cat-file', 'hash-object', 'show-ref', 'branch', 'tag', 'stash', 'reset', 'clean', 'check-ignore', 'check-attr',
  'describe', 'name-rev', 'for-each-ref', 'merge-base', 'update-index', 'apply', 'shortlog']);
const PUSH_VALUE = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec']);
function classifyGit(words, ctx) {
  let i = 1; let dir = ctx.dir; let absDir = false; const aliases = new Map();
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') {
      if (isNetworkPath(words[i + 1])) ctx.networkDir = true;
      else dir = path.resolve(dir, words[i + 1] || '.');
      if (fullPath(words[i + 1] || '') && !/[$%`*?[{]/.test(words[i + 1])) absDir = true;
    }
    if (words[i] === '--git-dir' || words[i] === '--work-tree' || /^--(git-dir|work-tree)=/.test(words[i])) ctx.unplaced = true;
    // `git -c alias.x='!...'` runs shell text as a git command; so can an alias whose value is
    // made at run time, or one set from a variable with `--config-env`.
    if (words[i] === '-c' && /^alias\.[^=]*=(\s*!|.*[$`]|$)/i.test(words[i + 1] || '')) return { action: 'opaque', reason: 'a git alias that starts with "!" runs shell text' };
    if (/^--config-env(=|$)/.test(words[i]) && /alias\./i.test(words[i].includes('=') ? words[i] : words[i + 1] || '')) return { action: 'opaque', reason: 'a git alias set from a variable can run shell text' };
    // `--exec-path=<dir>` makes git run its helper programs (git-remote-https, git-subtree) from there.
    if (/^--exec-path=/.test(words[i])) return { action: 'opaque', reason: '`git --exec-path=<dir>` makes git run its helper programs from another folder' };
    const def = words[i] === '-c' && /^alias\.([^=]+)=([\s\S]*)$/i.exec(words[i + 1] || '');
    // An alias named like a git command runs when that command's program isn't installed
    // (`credential-osxkeychain`, `filter-repo`); no honest call needs one (review run 16).
    if (def && GIT_COMMANDS.has(def[1].toLowerCase())) return { action: 'opaque', reason: `a git alias in the call takes the name of a git command (\`${def[1]}\`), which git runs when that command isn't installed` };
    if (def) aliases.set(def[1].toLowerCase(), def[2]);
    i += GIT_VALUE.has(words[i]) ? 2 : 1;
  }
  const sub = words[i];
  if (GIT_ENV_CONFIG.test(ROOT_TEXT) || GIT_ENV_CONFIG.test(ctx.command || '')) return { action: 'opaque', reason: 'git settings set through the environment (GIT_CONFIG_*) can make an alias that runs shell text' };
  if (/\bGIT_EXEC_PATH\b/.test(ROOT_TEXT) || /\bGIT_EXEC_PATH\b/.test(ctx.command || '')) return { action: 'opaque', reason: 'GIT_EXEC_PATH makes git run its helper programs from another folder' };
  // A subcommand made when the shell runs it (`git $(echo push) ...`) can be a push (rework 13).
  if (typeof sub === 'string' && runTimeName(sub)) return { action: 'opaque', reason: 'git\'s subcommand is made when the shell runs it (a substitution, a variable or a pattern)' };
  // An alias this call sets (`git -c alias.p=push p`) runs the git command it names, global options
  // included; git's own commands can't be redefined (review run 15).
  if (typeof sub === 'string' && !GIT_COMMANDS.has(sub) && aliases.has(sub.toLowerCase())) {
    const value = aliases.get(sub.toLowerCase());
    const n = (ctx.gitAlias || 0) + 1;
    if (n > 8 || /['"\\]/.test(value)) return { action: 'opaque', reason: 'a git alias set in this call that the gate can\'t expand' };
    ctx.gitAlias = n;
    try { return classifyGit(['git', ...words.slice(1, i), ...value.trim().split(/\s+/).filter(Boolean), ...words.slice(i + 1)], ctx); } finally { ctx.gitAlias = n - 1; }
  }
  // Any other subcommand runs an alias set before the call or a `git-<name>` program, either of which
  // can push or run shell text (review run 15).
  if (typeof sub === 'string' && !GIT_COMMANDS.has(sub)) {
    return { action: 'opaque', notGitCommand: true, reason: `\`${sub}\` isn't one of git's own commands: an alias or a \`git-${sub}\` program can push or run shell text` };
  }
  const args = words.slice(i + 1);
  // `git config` setting an alias (any value, `set`, `--add`, a section renamed to `alias`), or a key
  // made at run time with a value: a name made that way can run a push or shell text (review run 15).
  if (sub === 'config') {
    const reads = args.some((a) => /^(--get(-all|-regexp|-urlmatch)?|--list|-l|--unset(-all)?|--remove-section|get|list|unset|remove-section)$/.test(a));
    const pos = []; for (let j = 0; j < args.length; j++) { if (/^(-f|--file|--blob|--type|--default|--comment)$/.test(args[j])) { j++; continue; } if (!args[j].startsWith('-')) pos.push(args[j]); }
    const keyAt = pos[0] === 'set' ? 1 : 0;
    const key = pos[keyAt];
    const rename = args.some((a) => /^(--)?rename-section$/.test(a)) && pos.some((a) => /^alias$/i.test(a));
    if (rename || (!reads && pos.length > keyAt + 1 && typeof key === 'string' && (/^alias\./i.test(key) || runTimeName(key)))) {
      return { action: 'opaque', reason: '`git config` sets a git alias (or a setting named at run time), which can make a name run a push or shell text' };
    }
  }
  // Commands that push, or read push commands, without `git push`.
  if (sub === 'send-pack' || sub === 'http-push' || /^remote-/.test(sub || '') || (sub === 'subtree' && args.includes('push'))) {
    return { action: 'opaque', reason: `\`git ${sub}${sub === 'subtree' ? ' push' : ''}\` pushes, or reads push commands, without \`git push\`: run \`git push\` itself` };
  }
  // Text git runs as a shell command: an option's value (`rebase --exec`, `fetch --upload-pack`,
  // `grep -O`), or the command `bisect run` and `submodule foreach` run (review run 15).
  const texts = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    for (const o of GIT_TEXT_OPTS[sub] || []) {
      if (o.startsWith('--')) {
        if (a === o) texts.push(args[j + 1]);
        else if (a.startsWith(`${o}=`)) texts.push(a.slice(o.length + 1));
      } else if (/^-[A-Za-z]/.test(a) && !a.startsWith('--')) {
        // A short option, alone or bundled (`-ix cmd`, `-xcmd`): its value is the rest of the word,
        // or the next word.
        const k = a.indexOf(o[1], 1);
        if (k > 0 && /^[A-Za-z]*$/.test(a.slice(1, k))) texts.push(a.slice(k + 1) || (o === '-O' ? undefined : args[j + 1]));
      }
    }
  }
  let runs = null;
  if (sub === 'bisect' && args[0] === 'run') runs = args.slice(1);
  if (sub === 'submodule' && args.includes('foreach')) runs = args.slice(args.indexOf('foreach') + 1).filter((a, k, all) => !(/^(--recursive|--)$/.test(a) && all.slice(0, k).every((b) => /^(--recursive|--)$/.test(b))));
  if (runs) texts.push(runs[0]);
  const gdepth = (ctx.levels || []).length;
  const argvHits = () => { const r = commandHits(runs, { ...ctx, viaXargs: null }, gdepth + 1, true); return !!r.hit || r.nested.length > 0; };
  let textHit = false;
  try { textHit = texts.some((t) => t !== undefined && textRuns(t, ctx, gdepth)) || (!!runs && runs.length > 0 && argvHits()); } catch { textHit = true; }
  if (textHit) return { action: 'opaque', reason: `\`git ${sub}\` runs a command that reads as a GitHub write, or that the shell makes when it runs` };
  const where = { dir, networkDir: !!ctx.networkDir };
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
    // A ref that starts with `-` would reach the gate's own git calls as an option (`+--output=<file>`
    // makes `git log` empty that file before the command is approved): refused before any git call
    // (security-reviewer and typescript-reviewer, rework run 1, CRITICAL).
    const badRef = [src, dst].some((ref) => typeof ref === 'string' && ref.startsWith('-'));
    return { action: 'push', ...where, src, dst, badRef, absDir, unplaced: ctx.unplaced || ctx.dirChanges > 1 || src === null || (!absDir && folderUnsure(ctx)) };
  }
  if (sub === 'commit') return { action: 'commit', ...where, absDir, text: optionValues(args, ['-m', '--message']), unplaced: ctx.unplaced || ctx.dirChanges > 1 || (!absDir && folderUnsure(ctx)) };
  return null;
}

// A body read from stdin: only a heredoc in the same command can be read. Its text is checked as it
// is and, if it parses as JSON, field by field (as --input <file> is). Piped or redirected stdin
// can't be read before the command runs, so it is refused.
function stdinTexts(command) {
  const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?:\n|$)/.exec(command);
  if (!m) refuse('this GitHub write reads its body from stdin through a pipe or a redirect, which the gate can\'t read before it runs. Write the body to a file and pass the file (--input <file>, --body-file <file> or -F body=@<file>).');
  const body = m[3];
  // Unquoted, bash expands "$" and backticks and joins a line ending in "\" to the next (rework run 5).
  if (m[1] === '' && /[$`\\]/.test(body)) refuse('this GitHub write reads its body from a heredoc whose delimiter is unquoted, and the body holds "$", a backtick or a backslash, which the shell changes after the gate reads it. Quote the delimiter (<<\'EOF\') or write the body to a file.');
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

// Where the splitter and bash could end a heredoc in different places, a command after it could
// be hidden from the gate. Four causes are known, and any bash call with one is refused, whatever
// it runs (a program name can be spelled so no text check finds it): a carriage return anywhere,
// which bash keeps in a delimiter line and the splitter drops; with an unquoted delimiter, a line
// ending in "\\", which bash joins to the next line before comparing; a delimiter word bash reads
// further than the splitter; and a delimiter word holding both a double quote and a backslash,
// which bash's quote removal turns into a different word than the splitter's (pr-reviewer, rework
// runs 6 to 9). Every `<<` is counted, inside quotes too, which only refuses more; a delimiter is
// unquoted, as for bash, when its word holds no quote or backslash.
//
// The delimiter word as bash reads it: up to the first blank or shell metacharacter outside quotes,
// so a quoted or escaped space doesn't end it. `end` is the index just past the word.
function delimiterWordAt(text, i) {
  let word = ''; let quote = null;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) { word += c; if (c === quote) quote = null; else if (quote === '"' && c === '\\' && i + 1 < text.length) word += text[++i]; continue; }
    if (/[\s;&|<>()]/.test(c)) break;
    if (c === '"' || c === "'") quote = c;
    else if (c === '\\' && i + 1 < text.length) { word += c + text[++i]; continue; }
    word += c;
  }
  return { word, end: i };
}
function heredocDoubt(command, mode) {
  if (mode === 'ps') return null;
  // Bash drops a backslash-newline before it reads a delimiter word, so the words are read from
  // the text without them (`<<\` then a newline then `EOF` is an unquoted EOF; rework run 8).
  const joined = command.replace(/\\\r?\n/g, '');
  const found = [...joined.matchAll(/(?<!<)<<(?!<)-?[ \t]*([^\s;&|<>()]*)/g)];
  if (!found.length) return null;
  const words = found.map((m) => m[1]);
  const read = found.map((m) => delimiterWordAt(joined, m.index + m[0].length - m[1].length));
  if (command.includes('\r')) return 'it has a heredoc and a carriage return, which bash keeps in a line and the gate\'s parser drops, so the two can end the heredoc in different places; write the command with plain line ends';
  // A third cause: bash reads `${...}`, `$(...)`, backticks and (with extglob on) `@(...)` in a delimiter
  // word as one word, spaces and all; the parser stops at the first space or bracket (rework run 8).
  // The whole word is checked, past a quoted or escaped space, as in `<<"a b"${x y}` (rework run 10).
  if (read.some((w) => /[$`]/.test(w.word) || joined[w.end] === '(')) return 'it has a heredoc whose delimiter word holds "$", a backtick or "(", which bash reads as one word with its spaces and the gate\'s parser doesn\'t; use a plain delimiter such as EOF';
  // A fourth: inside double quotes bash removes a backslash before another backslash, $, a backtick
  // or ", and the splitter copies the quoted text as it stands, so `<<"a\\b"` ends at `a\b` for
  // bash and at `a\\b` for the splitter (rework run 9).
  if (read.some((w) => w.word.includes('"') && w.word.includes('\\'))) return 'it has a heredoc whose delimiter word holds both a double quote and a backslash, which bash and the gate\'s parser read as different words; use a plain delimiter such as \'EOF\'';
  if (words.some((w) => !/['"\\]/.test(w)) && /\\\r?\n/.test(command)) return 'it has a heredoc with an unquoted delimiter and a line ending in "\\", which bash may join to the next line and so end the heredoc where the gate doesn\'t; quote the delimiter (<<\'EOF\') or drop the line break';
  return null;
}

// Words of every simple command in a shell call. Reuses account-guard.js's parsers; ctx.unbalanced
// is set when a quote, `$(`, backtick or heredoc never closes.
function commandWords(command, mode, sctx) {
  const guard = require('./account-guard.js');
  return (mode === 'ps' ? guard.splitPowerShell : guard.splitCommands)(command, 0, sctx);
}

// Command substitutions in a call's raw text: their inner texts. The splitter drops them from the
// word they sit in, so the gate can't see what text they make (typescript-reviewer, rework run 1).
// For bash they come from account-guard's own splitter, which knows quotes, comments and heredocs:
// each `$(...)` and backtick the shell runs, those in an unquoted heredoc body included, and none
// in a quoted heredoc body (pr-reviewer, rework runs 2 and 3). PowerShell (no heredocs): `$(...)`,
// `@(...)` and `(...)` given to an option, outside single quotes and escapes.
function substitutions(command, mode) {
  if (mode !== 'ps') {
    const guard = require('./account-guard.js');
    const found = []; const sctx = guard.scanContext();
    sctx.onSub = (text, depth) => { if (depth === 0) found.push(text); };
    guard.splitCommands(String(command), 0, sctx);
    if (sctx.unbalanced) found.push('an unclosed quote, substitution or heredoc');
    return found;
  }
  const s = String(command); const out = []; let sq = false; let dq = false;
  const closeParen = (from) => {
    let depth = 1;
    for (let j = from; j < s.length; j++) {
      if (s[j] === '(') depth++;
      else if (s[j] === ')' && --depth === 0) return j;
    }
    return s.length;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === (mode === 'ps' ? '`' : '\\') && !sq) { i++; continue; }
    if (c === '"' && !sq) { dq = !dq; continue; }
    if (c === "'" && !dq) { sq = !sq; continue; }
    if (sq) continue;
    if ((c === '$' || (mode === 'ps' && c === '@')) && s[i + 1] === '(') { const e = closeParen(i + 2); out.push(s.slice(i + 2, e)); i = e; continue; }
    if (mode !== 'ps' && c === '`') { const e = s.indexOf('`', i + 1); out.push(s.slice(i + 1, e === -1 ? s.length : e)); i = e === -1 ? s.length : e; continue; }
    if (mode === 'ps' && c === '(' && !dq && /(^|\s)-{1,2}[A-Za-z][\w-]*(\s+|:)$/.test(s.slice(0, i))) { const e = closeParen(i + 1); out.push(s.slice(i + 1, e)); i = e; }
  }
  return out;
}
// `$(cat <<'EOF' ... EOF)`: its text is in the command itself, which the gate checks as a whole.
// Only that exact shape counts: `cat`, the heredoc, its body and the delimiter line, and nothing
// else (no file argument, pipe or second command, which would send other text; pr-reviewer,
// rework run 4), and no body line that bash would take as the delimiter (rework run 5). With an
// unquoted delimiter bash expands `$` and backticks and joins lines ending in `\`, so then it is
// readable only when the body holds none of them (rework runs 2 and 5).
const HEREDOC_CAT = /^\s*cat[ \t]+<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1[ \t]*\n([\s\S]*?\n)?\t*\2[ \t]*\n?\s*$/;
function readableHeredocCat(t) {
  // The splitter ignores a carriage return at a line's end when it looks for the delimiter, and
  // bash doesn't, so the two can end the heredoc in different places (pr-reviewer, rework run 6).
  if (t.includes('\r')) return false;
  const m = HEREDOC_CAT.exec(t);
  if (!m) return false;
  const body = m[3] || '';
  // Bash ends the heredoc at the first line that is its delimiter, and runs what follows as
  // commands; a body line that reads as the delimiter (tabs and trailing blanks stripped, which
  // only refuses more) means the match ran past the real end (pr-reviewer, rework run 5).
  if (body.split('\n').some((l) => l.replace(/^\t+/, '').replace(/[ \t\r]+$/, '') === m[2])) return false;
  // Unquoted, bash also expands "$" and backticks and joins a line ending in "\" to the next,
  // which can make the delimiter or text the gate never read: none of the three may appear.
  return m[1] !== '' || !/[$`\\]/.test(body);
}

// PowerShell's escapes (`n, `t and so on) as the text GitHub receives, so a handle or READY TO
// MERGE after one is still at the start of a line (typescript-reviewer, rework run 1).
const psDecode = (s) => String(s).replace(/`([0abefnrtv]|.)/g, (m, c) => ({ 0: '', a: '', b: '', e: '', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' }[c] ?? c));

const DIR_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'rbash', 'mksh', 'lksh', 'ash', 'yash', 'posh', 'oksh', 'loksh', 'pdksh', 'ksh93', 'osh', 'bosh']);
// Shells whose language isn't bash's: their text counts when it names gh or git or holds anything
// that can make a command (review run 15).
const OTHER_SHELLS = new Set(['fish', 'tcsh', 'csh', 'nu', 'nushell', 'elvish', 'xonsh', 'ysh', 'ion', 'rc', 'es', 'murex', 'oil']);
const PWSH = new Set(['pwsh', 'powershell']);
// Words that run the next word as the command (account-guard.js's PREFIX_WORDS, plus PowerShell's
// statement keywords and the shell's grouping words).
const PREFIX_WORDS = new Set(['builtin', 'nohup', 'then', 'do', 'else', 'elif', 'if', 'while',
  'until', '!', '{', '}', '(', ')', '&', '.', 'return', 'throw', 'exit']);
// Wrappers with options before the command, and which of their options take a value.
const WRAPPERS = {
  env: ['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-a', '--argv0'],
  xargs: ['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '--arg-file', '--delimiter', '--eof', '--max-lines', '--max-args', '--max-procs', '--max-chars'],
  nice: ['-n', '--adjustment'], timeout: ['-s', '--signal', '-k', '--kill-after'], stdbuf: ['-i', '-o', '-e'],
  command: [], exec: ['-a'],
  // bash's `time -p` and GNU time's options (rework run 12).
  time: ['-f', '--format', '-o', '--output'],
  // sudo, doas, setsid and ionice with their options read past, so `sudo -E $c 5` shows its
  // program word (rework run 13).
  sudo: ['-u', '--user', '-g', '--group', '-C', '--close-from', '-D', '--chdir', '-h', '--host', '-p', '--prompt', '-r', '--role',
    '-t', '--type', '-T', '--command-timeout', '-U', '--other-user', '-R', '--chroot'],
  doas: ['-u', '-C'], setsid: [], ionice: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'],
};
// Programs that run text as a command, which the gate can't read word by word.
const RUNS_TEXT = new Set(['eval', 'iex', 'invoke-expression', 'start-process', 'saps', 'start', 'invoke-command', 'icm']);

// Every simple command in a call, each from its program on, nested shells (`bash -c`, `pwsh
// -Command`, `cmd /c`) and substitutions included: what the same-command writer check reads
// (pr-reviewer, rework run 3).
function simpleCommands(command, mode, depth = 0) {
  if (depth > 4) return [];
  const out = [];
  for (let words of commandWords(command, mode, require('./account-guard.js').scanContext())) {
    words = words.filter((x) => typeof x === 'string');
    if (mode === 'ps') words = psAssigned(words);
    const w = words.slice(commandStart(words, mode, {}));
    if (!w.length) continue;
    const p = programName(w[0]);
    let inner = null; let innerMode = 'bash';
    if (SHELLS.has(p)) { const c = shellCommandAt(w); if (c > 0) inner = w[c]; }
    else if (PWSH.has(p)) { const c = w.findIndex((x, k) => k > 0 && /^-(c|co|com|comm|comma|comman|command|cwa|commandwithargs)$/i.test(x)); if (c > 0) { inner = w.slice(c + 1).join(' '); innerMode = 'ps'; } }
    else if (p === 'cmd') { const c = w.findIndex((x) => /^\/[ck]$/i.test(x)); if (c > 0) inner = w.slice(c + 1).join(' '); }
    if (typeof inner === 'string') out.push(...simpleCommands(inner, innerMode, depth + 1));
    else out.push(w);
  }
  return out;
}

const COPIERS = new Set(['cp', 'mv', 'copy', 'move', 'copy-item', 'move-item', 'cpi', 'mi', 'install', 'ln', 'rsync']);
const WRITERS = new Set(['out-file', 'set-content', 'add-content', 'sc', 'ac', 'tee', 'dd', 'truncate']);
// A copy's destination option: GNU's -t/--target-directory, PowerShell's -Destination (or a prefix
// of it down to -Dest). Its value may follow it or be attached with "=" or ":".
const DEST_OPT = /^(-t|--target-directory|-dest(i(n(a(t(i(o(n)?)?)?)?)?)?)?)(?:[=:](.*))?$/i;
// Whether a command in this call writes the file named `base`: a copy or move whose destination is
// it, or is a folder a source of the same name goes into; an in-place sed or perl; or a writer
// (Out-File, Set-Content, tee, dd of=...) that names it.
function writesFile(ctx, base) {
  const cmds = ctx.simple || (ctx.simple = simpleCommands(ctx.command, ctx.mode));
  const name = (a) => path.basename(String(a || '').replace(/^-{0,2}[\w-]+[:=](?=.)/, '').replace(/\\/g, '/').replace(/\/+$/, '')).toLowerCase();
  const b = base.toLowerCase();
  const moved = ctx.dirChanges > 0 || ctx.unplaced || cmds.some((w) => DIR_COMMANDS.has(programName(w[0])));
  return cmds.some((w) => {
    const p = programName(w[0]); const args = w.slice(1);
    if (WRITERS.has(p)) return args.some((a) => name(a) === b);
    if (p === 'sed' || p === 'perl') return args.some((a) => /^-[a-z]*i/.test(a) || a.startsWith('--in-place')) && args.some((a) => name(a) === b);
    if (!COPIERS.has(p)) return false;
    const di = args.findIndex((a) => DEST_OPT.test(a));
    let dest; let folder = false;
    if (di >= 0) {
      const m = DEST_OPT.exec(args[di]);
      dest = m[m.length - 1] !== undefined ? m[m.length - 1] : args[di + 1];
      folder = /^(-t|--target-directory)$/i.test(m[1]);
    } else {
      const plain = args.filter((a) => !a.startsWith('-'));
      dest = plain[plain.length - 1];
    }
    folder = folder || /[\\/]$|^\.{1,2}$/.test(dest || '');
    // A destination spelled without a slash may still be a folder: look it up, but count it as one
    // whenever the call changes directory, or the name is a variable or a network path, or the
    // lookup fails other than "doesn't exist" (pr-reviewer, rework run 4).
    if (!folder && dest) {
      const full = path.resolve(ctx.dir, dest);
      if (moved || /[$%`]/.test(dest) || isNetworkPath(dest) || isNetworkPath(full)) folder = true;
      else {
        try { folder = fs.statSync(full).isDirectory(); } catch (err) { folder = err.code !== 'ENOENT'; }
      }
    }
    const sources = args.filter((a, k) => !a.startsWith('-') && a !== dest && k !== di);
    return name(dest) === b || (folder && sources.some((a) => name(a) === b));
  });
}

// A PowerShell statement that starts with a variable or a type (`$r`, `${r}`, `$a[0]`, `$a.b`,
// `[string]$r`) is an expression; when it assigns (`=`, `+=`, `-=`, `*=`, `/=`, `%=`, `??=`, spaced
// or attached), the command is what follows the operator, after any further assignments (`$x = $y =
// gh ...`) (rework run 12).
function psAssigned(words) {
  for (let n = 0; n < 8 && /^[$[]/.test(words[0] || ''); n++) {
    const k = words.findIndex((x) => x.includes('='));
    if (k < 0) return words;
    const rest = words[k].slice(words[k].indexOf('=') + 1);
    words = rest ? [rest, ...words.slice(k + 1)] : words.slice(k + 1);
  }
  return words;
}

// The index where a simple command's program starts, past assignments, keywords and wrappers.
function commandStart(words, mode, ctx) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (ASSIGN.test(w)) { i++; continue; }
    // `A[x y]=1`: the parser splits a subscript with a space into two words.
    if (/^[A-Za-z_]\w*\[[^\]]*$/.test(w)) {
      const end = words.findIndex((x, j) => j > i && x.includes(']'));
      if (end > i && /\]\+?=/.test(words[end])) { i = end + 1; continue; }
    }
    // `function NAME { ... }`: the body is read as commands.
    if (w === 'function') { i += 2; continue; }
    // `source`/`.` of stdin or a process substitution (which the splitter drops) runs text the gate
    // can't see (rework 13).
    if (w === 'source' || w === '.') ROOT_MOVES.unknown = true;
    if (mode !== 'ps' && (w === 'source' || w === '.')) {
      const f = words[i + 1] === '--' ? words[i + 2] : words[i + 1];
      if ((f === undefined && /<\(/.test(ctx.command || '')) || (f !== undefined && fdScript(f, ctx))) {
        ctx.readsStdin = `\`${w}\` runs commands from stdin, a process substitution, or a path that leads there or that this call makes`;
        return words.length;
      }
    }
    if (mode === 'ps' && (w === 'source' || w === '.') && ((words[i + 1] === undefined && /<\(/.test(ctx.command || '')) || STDIN_NAMES.has(String(words[i + 1]).toLowerCase()) || /^\/(dev|proc\/self)\/fd\/\d+$/.test(words[i + 1]))) {
      ctx.readsStdin = `\`${w}\` runs commands from stdin or a process substitution`;
      return words.length;
    }
    if ((w === 'source' || w === '.') && words[i + 1] && callWrites(ctx, path.basename(String(words[i + 1]).replace(/\\/g, '/')))) {
      ctx.readsStdin = `\`${w}\` runs \`${words[i + 1]}\`, which this call writes`;
      return words.length;
    }
    // `coproc NAME { ... }`: NAME names the coprocess when a compound command follows.
    if (w === 'coproc') { i += /^[{(]/.test(words[i + 2] || '') ? 2 : 1; continue; }
    if (PREFIX_WORDS.has(w.toLowerCase())) { i++; continue; }
    const p = programName(w);
    if (!Object.prototype.hasOwnProperty.call(WRAPPERS, p)) return i;
    if (p === 'xargs') ctx.viaXargs = { replace: null };
    i++;
    while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
      const o = words[i];
      if (o === '--') { i++; break; }
      if (p === 'command' && /^-[pvV]*[vV]/.test(o)) return words.length; // `command -v`: a lookup
      // The option that takes a value, and its value: a long option with or without `=`, or the
      // first such letter in a short group, its value the rest of the group or the next word, the
      // way getopt reads them (`env -vS '...'`, `env -uX -S'...'`, `xargs -0I {}`; review run 16).
      let flag = null; let value; let next = 1;
      if (o.startsWith('--')) {
        const eq = o.indexOf('=');
        const f = eq < 0 ? o : o.slice(0, eq);
        if (p === 'xargs' && f === '--replace') { flag = f; value = eq < 0 ? '{}' : o.slice(eq + 1); }
        else if (WRAPPERS[p].includes(f)) { flag = f; if (eq < 0) { value = words[i + 1]; next = 2; } else value = o.slice(eq + 1); }
      } else {
        for (let k = 1; k < o.length; k++) {
          // xargs's `-i[R]` takes only an attached value.
          if (p === 'xargs' && o[k] === 'i') { flag = '-i'; value = o.slice(k + 1) || '{}'; break; }
          if (!WRAPPERS[p].includes(`-${o[k]}`)) continue;
          flag = `-${o[k]}`;
          if (k === o.length - 1) { value = words[i + 1]; next = 2; } else value = o.slice(k + 1);
          break;
        }
      }
      if (p === 'xargs' && ['-I', '-i', '--replace'].includes(flag)) ctx.viaXargs = { replace: value === undefined ? '{}' : value };
      // `env -C` and `sudo -D` run the program in another folder (review run 18).
      if ((p === 'env' && ['-C', '--chdir'].includes(flag)) || (p === 'sudo' && ['-D', '--chdir'].includes(flag))) ctx.unplaced = true;
      if (p === 'env' && (flag === '-S' || flag === '--split-string')) { ctx.opaque = '`env -S`'; ctx.opaqueText = String(value || ''); }
      i += next;
    }
    if (p === 'timeout' && /^\d/.test(words[i] || '')) i++;
  }
  return i;
}

// The whole command being decided, for checks that need text outside the level they read.
let ROOT_TEXT = '';
// Every folder move the gate reads anywhere in the call so far, at any depth (eval's text, a
// function's or a subshell's included), the first one's depth and words, and whether the call
// runs a file that may move it without the gate seeing (`source`, a PowerShell script).
let ROOT_MOVES = { seen: 0, first: null, unknown: false, relBody: false };
// The one move the gate follows exactly: a plain `cd`, `chdir`, `sl` or `Set-Location` with one
// literal path, first in the call and run before what follows it (`&&`, `;` or a new line).
// The path is compared with the word the shell makes of it, so a spelling the shell changes (an
// escape, `\\` in double quotes) doesn't match and counts as a move the gate can't follow.
const LEADING_MOVE = /^\s*(?:cd|chdir|sl|set-location)\s+('[^'\s$`]+'|"[^"\s$`!]+"|[^\s;&|()<>'"$%`*?[\]{}~-][^\s;&|()<>'"$%`*?[\]{}]*)\s*(?:&&|;|\r?\n)/i;
// A full path: on Windows a drive and a separator, or `\\` (a path from a drive's root, `\x`,
// depends on the current drive); elsewhere a leading `/` (review run 20).
const fullPath = (p) => (process.platform === 'win32' ? /^([A-Za-z]:[\\/]|[\\/]{2})/ : /^\//).test(String(p));
// Whether the gate can't be sure which folder a command at this point runs in: a move to a
// variable or pattern, `env -C`, `sudo -D`, more than one move, or any move other than the
// leading one above (one inside eval, a function, a subshell, a condition, a pipeline or a
// wrapper, or with an option), `source`, a PowerShell script, autocd or CDPATH set in the call (one
// set before the call is a known gap, below). A relative body
// file, a push or commit, or a gh call that takes its repository from the folder is then
// refused, since the gate may read another folder than the one the command runs in (an
// independent security review of 9cd8928, HIGH).
function folderUnsure(ctx) {
  return ctx.unplaced || ctx.dirChanges > 1 || callFolderUnsure();
}
// The part that depends on the whole call. While the call is read it sees the moves so far;
// classify() asks it again once every move is known (review run 20).
function callFolderUnsure() {
  if (ROOT_MOVES.unknown || /\b(autocd|auto_cd|cdpath)\b/i.test(ROOT_TEXT)) return true;
  if (ROOT_MOVES.seen === 0) return false;
  if (ROOT_MOVES.seen > 1) return true;
  const f = ROOT_MOVES.first; const m = LEADING_MOVE.exec(ROOT_TEXT);
  return !(m && f.depth === 0 && f.args.length === 1 && m[1].replace(/^(['"])(.*)\1$/, '$2') === f.args[0]);
}
// Whether the call is one plain command, after at most the one leading move the gate follows.
// Nothing else in the call can then run before it and move the folder, whatever spelling it
// uses: no second command, line, loop, function, group, pipe, substitution or ANSI-C quoting
// (`$'...'`). A relative body file, a push or commit, and a gh call that takes its repository
// from the folder are checked only in such a call: the gate refuses by construction rather
// than recognise every way to move the folder (review run 20).
let ROOT_MODE = 'bash';
function plainCall() {
  if (callFolderUnsure()) return false;
  let rest = ROOT_TEXT;
  if (ROOT_MOVES.seen === 1) rest = rest.slice(LEADING_MOVE.exec(rest)[0].length);
  return !hasStructure(rest, ROOT_MODE === 'ps');
}
// Whether shell text holds anything but one simple command: an unquoted `;`, `|`, `&` (other
// than in a redirect like `2>&1`), a parenthesis or brace, a new line (other than an escaped
// one), a command substitution (also inside double quotes), bash's backtick or ANSI-C quoting,
// or a quote left open.
function hasStructure(s, ps) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]; const n = s[i + 1];
    if (q === "'") { if (c === "'") { if (ps && n === "'") i++; else q = null; } continue; }
    if (!ps && c === '\\') { i++; continue; }
    if (ps && c === '`') { i++; continue; }
    if (q === '"') {
      if (c === '"') { if (ps && n === '"') i++; else q = null; }
      else if ((c === '$' && (n === '(' || (ps && n === '{'))) || (!ps && c === '`')) return true;
      continue;
    }
    if (c === '$' && n === "'" && !ps) return true;
    if (c === "'" || c === '"') { q = c; continue; }
    if (';|(){}\n\r`'.includes(c)) return true;
    if (c === '&' && !(s[i - 1] === '>' || s[i - 1] === '<' || n === '>')) return true;
  }
  return q !== null;
}
function classifyShell(command, mode, cwd, depth = 0, ctx = null) {
  if (depth > 4) refuse('the command nests shells too deeply for the gate to read.');
  if (depth === 0 && !ctx) { ROOT_TEXT = String(command); ROOT_MODE = mode; ROOT_MOVES = { seen: 0, first: null, unknown: false, relBody: false }; }
  // A shell that xargs runs keeps xargs's flag for its own commands (review run 14).
  const inheritedXargs = (ctx && ctx.viaXargs) || null;
  ctx = ctx || { command, mode, dir: cwd, dirChanges: 0, unplaced: false };
  // Every shell level from the outer call down to this one: a substitution at any of them is run
  // by that level's shell, so the unreadable-text and GraphQL checks look at each (rework run 4).
  ctx.levels = [...(ctx.levels || []), [command, mode]];
  const levelsHere = ctx.levels;
  const hits = [];
  const sctx = require('./account-guard.js').scanContext();
  const all = commandWords(command, mode, sctx);
  // A command the parser can't close may hide a GitHub write; one that names gh or git is refused.
  // With a heredoc in it, the program's name can't be trusted to show (`g''h`), so any unclosed
  // parse is refused (rework run 8).
  if (sctx.unbalanced && (/\b(gh|git)\b/i.test(command) || (mode !== 'ps' && /(?<!<)<<(?!<)/.test(command)))) hits.push({ action: 'opaque', reason: 'an unclosed quote, `$(`, backtick or heredoc leaves it unreadable' });
  const unsure = heredocDoubt(command, mode);
  if (unsure) hits.push({ action: 'opaque', reason: unsure });
  if (mode === 'ps') {
    // PowerShell's call operator on an expression (`& (Get-Command gh) pr comment ...`, `& ('g' +
    // 'h') ...`): the parser makes the expression a command of its own, so the words after it are
    // read as gh's and as git's (found after run 15). The operator may follow any operator or none
    // (`$r=& (...)`, `,& (...)`; review run 17), but not a name, a value or another `&` (`$x.(...)`
    // reads a member, `&&` chains).
    const callRe = /(?<![\w$)\]}&.'"`])[&.]\s*\(/g; let m;
    while ((m = callRe.exec(command))) {
      let d = 0; let k = m.index + m[0].length - 1;
      for (; k < command.length; k++) { if (command[k] === '(') d++; else if (command[k] === ')' && --d === 0) break; }
      const restText = command.slice(k + 1).split(/[;|\n}]/)[0];
      let found = false;
      try {
        const rest = (commandWords(restText, 'ps', require('./account-guard.js').scanContext())[0] || []).filter((x) => typeof x === 'string');
        const gh = rest.length ? classifyGh(['gh', ...rest], { ...ctx }) : null;
        const git = rest.length ? classifyGit(['git', ...rest], { ...ctx }) : null;
        found = (!!gh && !gh.notGhCommand) || (!!git && !git.notGitCommand);
      } catch { found = true; }
      if (found) { hits.push({ action: 'opaque', reason: 'it runs a program a PowerShell expression makes (`& (...)`), and the words after it read as a gh or git command' }); break; }
    }
    // .NET's process start (`[Diagnostics.Process]::Start('gh', '...')`, ProcessStartInfo) runs a
    // program from text the gate can't read as a command, in known spellings: `New-Object
    // Diagnostics.Process`, `StartInfo`, a type held in a variable (`$t::Start(`), C#'s
    // `Process.Start(` given to Add-Type, and WMI's `Win32_Process` (review run 17). The static reads
    // (`[Diagnostics.Process]::GetCurrentProcess()` and the like) start nothing.
    // Reflection, COM and Visual Basic start one too (`.GetMethod('Start')`, `.Invoke(`,
    // `-ComObject`, `Interaction]::Shell`; review run 18), and a static read followed by reflection
    // isn't a read.
    const reflect = /\.\s*(GetMethod|GetMethods|InvokeMember|Invoke)\s*\(|\b(GetTypeFromProgID|GetTypeFromCLSID|CreateInstance)\b|-ComObject\b|Microsoft\.VisualBasic|Interaction\]\s*::\s*Shell/i;
    const netText = reflect.test(command) ? command : command.replace(/\[(System\.)?Diagnostics\.Process\]\s*::\s*(GetCurrentProcess|GetProcesses|GetProcessById|GetProcessesByName)\b/gi, '');
    if (reflect.test(command) || /\[[\w.]*Process\]\s*::\s*(Start|new)\b|ProcessStartInfo|Diagnostics\.Process\b|\bStartInfo\b|::\s*Start\s*\(|\bProcess\s*\.\s*Start\s*\(|Win32_Process/i.test(netText)) {
      hits.push({ action: 'opaque', reason: 'it starts a process or runs code through .NET, reflection, COM or WMI (`[Diagnostics.Process]::Start`, `.Invoke(`, `-ComObject`, `Win32_Process`), which runs text the gate can\'t read as a command' });
    }
    // gh's or git's name given as a value (`$f = 'gh'`, `(Get-Command gh).Source`) in a call whose
    // text also holds a GitHub write's words (`'pr comment 5'`, `push`): code can join them into a
    // command the gate can't read (`iex "$f $a"`, `& $f @a`, `Start-Process $f`, a script block,
    // .NET, COM), so it is refused whichever way it would start. A quoted name right after the call
    // operator (`& 'gh' pr view`) is the program of a command the gate reads (review run 18).
    if (ghAsValue(command)) {
      hits.push({ action: 'opaque', reason: 'it gives gh or git as a value (`$f = \'gh\'`, `(Get-Command gh)`) and holds a GitHub write\'s words, which code can join into a command the gate can\'t read' });
    }
  }
  // A `case` inside `$(...)`: its pattern's ")" can end the substitution early for the parser, not
  // for bash (rework 13).
  // Its arms' commands are read on their own (a pattern is cut off each arm), and the case counts
  // when one of them reads as a GitHub write, or when the arms can't be found.
  if (mode !== 'ps' && /\besac\b/.test(command) && substitutions(command, mode).some((t) => /\bcase\b/.test(t))
    && caseArmsWrite(command, cwd, depth)) hits.push({ action: 'opaque', reason: 'it has a `case` inside a command substitution, which the gate\'s parser can end early' });
  // bash's arithmetic reads a variable's value as an expression, and a subscript in it runs its
  // command substitution, though the value was quoted text (`a='x[$(...)]'; (( a ))`, `[[ $a -eq
  // 0 ]]`, `${s:a}`, `printf -v 'x[$(...)]'`). A subscript holding `$(`, a backtick that reads as a
  // GitHub write, or an escaped "$" (ANSI-C quotes), counts wherever it is (found after run 15).
  if (mode !== 'ps') {
    const re = /[A-Za-z_]\w*\[[^\]\n]*?(\$\(|`|\\x24|\\0?44|\\u0024|\\U00000024)/g; let m;
    while ((m = re.exec(command))) {
      const at = m.index + m[0].length - m[1].length;
      const close = command.indexOf(']', at);
      const inner = command.slice(at, close < 0 ? command.length : close);
      // `$((` is arithmetic, not a command.
      if (inner.startsWith('$((')) continue;
      let found = !/^(\$\(|`)$/.test(m[1]);
      // The command inside the substitution, read as a command.
      const body = inner.replace(/^(\$\(|`)/, '').replace(/(\)|`)\s*$/, '');
      if (!found) { try { found = LITERAL_WRITE.test(inner) || classifyShell(body, 'bash', cwd, depth + 1).length > 0; } catch { found = true; } }
      if (found) { hits.push({ action: 'opaque', reason: 'it holds a subscript with a command in it (`x[$(...)]`), which bash runs when its arithmetic reads the value' }); break; }
    }
  }
  // A command substitution inside double quotes leaves no word behind in the parser, so a text a
  // shell runs (`bash -c "..."`) can't be read whole when one is in it (rework 13).
  const quotedSub = /"(?:[^"\\]|\\[\s\S])*?(?:\$\(|`)/.test(command);
  for (let words of all) {
    words = words.filter((w) => typeof w === 'string');
    // `export GH_TOKEN=...` and PowerShell `$env:GH_TOKEN = ...` change gh's account for what follows.
    if (words.some((x) => GH_ENV.test(x))) ctx.ghEnv = true;
    // `GH_REPO=x gh`, `export GH_REPO=x`, `env GH_REPO=x gh` and `$env:GH_REPO = 'x'` change the
    // repository gh writes to for what follows (Codex, PR #676, eca8eb2), and `unset GH_REPO` clears it.
    if (words.some((x) => GH_REPO_SET.test(x))) ctx.ghRepoEnv = true;
    // PowerShell `$r = gh ...`: the command is what the variable is set to.
    if (mode === 'ps') words = psAssigned(words);
    // Variables that make a shell run a file or text: BASH_ENV, PROMPT_COMMAND and the prompts, and
    // ENV when the call runs a shell (review run 13).
    // Set any way bash sets a variable, not only `NAME=`: a builtin that sets the name it is given
    // (`printf -v PS4`, `read PS4`, `mapfile`, `declare -n R=PS4`, `for PS4 in`), or `${PS4:=...}`
    // (review run 15).
    // The setter is read wherever it stands among the words, after a grouping or prefix word (`if
    // read PS4`, `{ read PS4`, `! read`; review run 16) or a function's name (`function f { read
    // PS4`; review run 17).
    // make's MAKEFILES and MAKEFLAGS do the same for make when the call runs it
    // (`MAKEFILES=/dev/stdin make`; found after review run 18). MAKEFLAGS set to flags that read no
    // file (`-j8`, `-s`, `--no-print-directory`) passes.
    const MAKE_VARS = /(^|[^\w$])(MAKEFILES|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS)(?!\w)/;
    const SAFE_MAKEFLAGS = /^(\s*(-?[jkslnirRBwq]+\d*|--(jobs|load-average|max-load)(=\d+(\.\d+)?)?|--(no-print-directory|print-directory|silent|quiet|keep-going|always-make|no-builtin-rules|no-builtin-variables|ignore-errors|dry-run|just-print)))*\s*$/;
    const runsMake = /\bg?make\b/.test(ROOT_TEXT) || /\bg?make\b/.test(command);
    const makeVar = (x) => {
      const m = /^(MAKEFILES|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS)(\[.*\])?\+?=([\s\S]*)$/.exec(x);
      return runsMake && (m ? m[1] === 'MAKEFILES' || !SAFE_MAKEFLAGS.test(m[3]) : MAKE_VARS.test(x));
    };
    const guarded = (x) => /(^|[^\w$])(BASH_ENV|PROMPT_COMMAND|PS[0-4])(?!\w)/.test(x.replace(/^-v/, ''))
      || (/(^|[^\w$])ENV(?!\w)/.test(x.replace(/^-v/, '')) && /\b(ba|da|k|z)?sh\b/.test(ROOT_TEXT))
      || makeVar(x.replace(/^-v/, ''));
    if (mode !== 'ps' && (words.some((x, k) => SETTERS.test(x) && words.slice(k + 1).some(guarded))
      || words.some((x) => /\$\{(BASH_ENV|PROMPT_COMMAND|PS[0-4]|ENV):?=/.test(x) || (/\$\{(MAKEFILES|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS):?=/.test(x) && runsMake))
      || words.some((x) => /^(BASH_ENV|PROMPT_COMMAND|PS[0-4])(\[.*\])?\+?=/.test(x)
      || (/^ENV(\[.*\])?\+?=/.test(x) && /\b(ba|da|k|z)?sh\b/.test(command))
      || (/^(MAKEFILES|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS)(\[.*\])?\+?=/.test(x) && makeVar(x))))) {
      hits.push({ action: 'opaque', reason: 'it sets a variable (BASH_ENV, ENV, PROMPT_COMMAND, a prompt, or make\'s MAKEFILES or MAKEFLAGS) that makes a shell or make run a file or text' });
    }
    // A setter given a name made at run time (`printf -v "$X"`, `read "$X"`, `declare "$X=..."`) can
    // set any of them, and so can a nameref (`declare -n R`; review run 17).
    if (mode !== 'ps' && words.some((x, k) => SETTERS.test(x) && commandAt(words, k) && (setterNames(words, k).some(runTimeName)
      || (/^(declare|typeset|local)$/.test(x) && words.slice(k + 1).some((a) => /^-[a-zA-Z]*n/.test(a)))))) {
      hits.push({ action: 'opaque', reason: 'a builtin sets a variable whose name is made at run time, or a nameref, which can set any variable (a prompt included)' });
    }
    // `${a@P}` expands a value as a prompt, which runs its command substitutions (found after run 15).
    if (mode !== 'ps' && words.some((x) => /\$\{[^}]*@P\}/.test(x))) {
      hits.push({ action: 'opaque', reason: 'it expands a value as a prompt (`${NAME@P}`), which runs the commands in it' });
    }
    // xargs, where there is one, belongs to this simple command only (pr-reviewer, rework run 13).
    // The parser starts a new word list after a process substitution, so with one in the call the
    // words after it may still be xargs's.
    if (!/[<>]\(/.test(command)) ctx.viaXargs = inheritedXargs;
    ctx.quotedSub = quotedSub;
    const start = commandStart(words, mode, ctx);
    const w = words.slice(start);
    // PowerShell runs a command held in a variable only through `&` or `.`; `$c` alone prints it.
    ctx.curMode = mode;
    ctx.callOp = mode !== 'ps' || (start > 0 && ['&', '.'].includes(words[start - 1]));
    if (ctx.opaque) {
      // env -S splits its text itself: `\_` is a space and `${NAME}` a variable, so a gh or git
      // anywhere in it, or any escape, expansion or quote, counts (review run 16).
      const t = ctx.opaqueText || '';
      if (/\b(gh|git)\b/i.test(words.join(' ')) || /gh|git|[$`\\'"]/i.test(t) || (t && textRuns(t, ctx, depth + 1))) {
        hits.push({ action: 'opaque', reason: `${ctx.opaque} runs text the gate can't read word by word` });
      }
      ctx.opaque = null; ctx.opaqueText = null;
    }
    if (ctx.readsStdin) { hits.push({ action: 'opaque', reason: ctx.readsStdin }); ctx.readsStdin = null; }
    if (!w.length) continue;
    const prog = programName(w[0]);
    if (mode === 'ps' && /\.ps1$/i.test(String(w[0]))) ROOT_MOVES.unknown = true;
    if (DIR_COMMANDS.has(prog)) {
      ROOT_MOVES.seen++;
      if (!ROOT_MOVES.first) ROOT_MOVES.first = { depth, args: w.slice(1) };
      ctx.dirChanges++;
      // pushd and popd move through a stack, `cd -` goes back, and a bare name may be found through
      // CDPATH, so the gate can't be sure of the folder (review run 18).
      if (/^(pushd|popd|push-location|pop-location)$/.test(prog) || !w[1] || !/^([\\/.]|[A-Za-z]:)/.test(w[1]) || /^\.\.?[^\\/.]/.test(w[1])) ctx.dirUnsure = true;
      if (isNetworkPath(w[1])) { ctx.networkDir = true; ctx.unplaced = true; }
      else if (w[1] && !/[$%`*?[{]/.test(w[1]) && !/^(popd|pop-location)$/.test(prog)) ctx.dir = path.resolve(ctx.dir, w[1]);
      else ctx.unplaced = true;
      continue;
    }
    ctx.quotedSub = quotedSub;
    const { hit, nested } = commandHits(w, ctx, depth);
    hits.push(...nested);
    if (hit) {
      // gh reads the repository from the directory it runs in, like git push (Codex, PR #676).
      if (prog === 'gh' && !hit.dir) { hit.dir = ctx.dir; hit.ghDir = true; hit.dirUnknown = ctx.unplaced || folderUnsure(ctx); hit.networkDir = !!ctx.networkDir; }
      if (ctx.stdinBody && hit.text) { hit.text.push(...stdinTexts(command)); hit.stdinBody = true; ctx.stdinBody = false; }
      if (ctx.ghEnv) hit.ghEnv = true;
      if (ctx.ghRepoEnv) hit.ghRepoEnv = true;
      hit.shell = { raw: ctx.command, mode: ctx.mode, levels: levelsHere };
      hits.push(hit);
    }
  }
  ctx.levels = levelsHere.slice(0, -1);
  return hits;
}

// Whether the commands in a `case`'s arms read as a GitHub write: each arm's pattern (up to its
// ")") is cut off, and what follows up to ";;", ";&" or ";;&" is read as a command. No arm found,
// or one the gate can't read, counts as a write.
function caseArmsWrite(command, cwd, depth) {
  const arms = [];
  for (const m of String(command).matchAll(/\bcase\b[\s\S]*?\bin\b([\s\S]*?)\besac\b/g)) {
    const region = m[1];
    // The arms are read only when nothing in them can move where a pattern, an arm or the case ends
    // for the parser: another case (a nested one ends at the first esac), a quote, a backslash, a
    // comment, a backtick or a substitution; and only when esac stands where bash reads it, after
    // ";;", ";&", ";", "&" or a new line (pr-reviewer, rework run 13).
    if (/\bcase\b|["'\\#`]|\$\(/.test(region)) return true;
    if (region.trim() && !/(;;&|;;|;&|;|&|\n)\s*$/.test(region)) return true;
    for (const arm of region.split(/;;&|;;|;&/)) {
      const cmds = arm.replace(/^\s*\(?[^)]*\)/, '');
      if (cmds.trim()) arms.push(cmds);
    }
  }
  if (!arms.length) return true;
  const outer = { command, mode: 'bash', dir: cwd, dirChanges: 0, unplaced: false };
  return arms.some((t) => { try { return classifyShell(t, 'bash', cwd, depth + 1, { ...outer, levels: [[command, 'bash']] }).length > 0; } catch { return true; } });
}

// One simple command, from its program on: the hit it makes, and the hits of a shell it runs.
// `later` is set for a later word read as a program (`setsid gh ...`): a shell named there counts
// only with a text to run, since `apt-get install bash` names one without running it.
function commandHits(w, ctx, depth, later = false) {
  const prog = programName(w[0]);
  const nested = []; let hit = null;
  // The text a shell, eval or iex runs can't be read whole when this level has a command
  // substitution inside double quotes: the parser leaves no word where it was (rework 13).
  const quotedSubText = ctx.quotedSub ? { action: 'opaque', reason: `the text \`${w[0]}\` runs holds a command substitution inside quotes, which the shell fills in after the gate reads it` } : null;
  // xargs adds words from stdin, which the gate can't see, to a gh or git command (rework 13).
  if (ctx.viaXargs && (prog === 'gh' || prog === 'git' || gitDashed(prog))) {
    const ww = gitDashed(prog) ? ['git', prog.slice(4), ...w.slice(1)] : w;
    let shown; try { shown = prog === 'gh' ? classifyGh(ww, { ...ctx }) : classifyGit(ww, { ...ctx }); } catch { shown = true; }
    // Words xargs adds can finish a gh command whose verb isn't shown (`xargs gh pr`) or a git
    // command whose subcommand isn't (`xargs git -C .`), or add an option that runs a command:
    // only a gh read with its group and verb shown, or a git subcommand that takes neither a command
    // nor a push from later words, passes (review run 15).
    let ok;
    if (prog === 'gh') {
      const g = ghNextWord(ww, 1); const group = GH_COMMAND_ALIASES[ww[g.at]] || ww[g.at];
      const v = ghNextWord(ww, g.at + 1); const verb = GH_VERB_ALIASES[ww[v.at]] || ww[v.at];
      ok = typeof group === 'string' && GH_COMMANDS.has(group) && group !== 'api' && typeof verb === 'string' && GH_XARGS_READS.has(verb);
    } else ok = GIT_XARGS_OK.has(gitSubAt(ww).sub);
    if (shown || !ok || w.some((a) => ctx.viaXargs.replace && a.includes(ctx.viaXargs.replace))) {
      return { hit: { action: 'opaque', reason: `xargs adds words from stdin to \`${w[0]}\`, which the gate can't see` }, nested };
    }
  }
  // xargs -I fills its replace string in from stdin, so a shell's text that holds it is unknown.
  if (ctx.viaXargs && ctx.viaXargs.replace && RUNNERS.has(prog) && w.slice(1).some((a) => a.includes(ctx.viaXargs.replace))) {
    return { hit: { action: 'opaque', reason: `xargs fills in \`${w[0]}\`'s words from stdin, which the gate can't see` }, nested };
  }
  // A program word that bash splits after expanding it can hold the program and its first words
  // (`$(echo gh pr comment) 5`, `C='gh pr comment'; $C 5`), so the words after it don't show
  // what runs (pr-reviewer, rework run 13): an unquoted substitution in it, a positional
  // parameter, or a variable the same call sets or reads into. This comes before the program's own
  // check, since its last path part can read as any program (`${C/x/gh pr} comment 5` reads as
  // `gh`; review run 14). PowerShell doesn't split it.
  if (!later && ctx.curMode !== 'ps' && w.length > 1 && runTimeName(w[0])) {
    const why = splitWord(w[0], ctx, true);
    if (why) return { hit: { action: 'opaque', reason: `its program name (\`${w[0]}\`) ${why}, which can hold the program and its first words` }, nested };
  }
  // A program or script this call writes (`cp "$(command -v gh)" ./g; ./g ...`, `ln -s ... tea;
  // PATH=.:$PATH tea ...`, `... > x.sh; ./x.sh`), with or without a path, gh and git included (review
  // run 15). Only where the word stands as a command in the text: after a process substitution the
  // parser starts a new word list, so a file argument can land first.
  // In PowerShell a first word starting with `$` is a variable's value, never a program run.
  if (!later && w[0] && !(ctx.mode === 'ps' && w[0].startsWith('$')) && ranWritten(w[0], ctx)) return { hit: { action: 'opaque', reason: `it runs \`${w[0]}\`, which this call writes` }, nested };
  // An option that names a program to run (`rg --pre ./x.sh`, `tar --use-compress-program`): the
  // program counts like the command's own (found after run 15).
  if (!later) {
    for (let k = 1; k < w.length; k++) {
      const m = /^--(pre|use-compress-program|to-command|info-script|new-volume-script|rsh|rsync-path)(?:=([\s\S]*))?$/.exec(w[k]);
      const v = m && (m[2] !== undefined ? m[2] : w[k + 1]);
      if (typeof v === 'string' && (runTimeName(v) || /\b(gh|git)(\.exe)?\b/i.test(v) || callWrites(ctx, path.basename(v.replace(/\\/g, '/'))))) {
        return { hit: { action: 'opaque', reason: `\`${w[0]}\` runs \`${v}\` (its \`--${m[1]}\` program), which names gh or git, is made at run time or is written by this call` }, nested };
      }
    }
  }
  if (prog === 'gh') hit = classifyGh(w, ctx);
  else if (prog === 'git') hit = classifyGit(w, ctx);
  // `git-push`, `/usr/lib/git-core/git-push`: git's own commands under their dashed names.
  else if (gitDashed(prog)) hit = classifyGit(['git', prog.slice(4), ...w.slice(1)], ctx);
  else if (prog === 'firefox' || prog === 'firefox-esr') {
    const prof = optionValues(w, ['-P', '-p', '--profile', '-profile', '--P']);
    if (prof.some((p) => /mako/i.test(p))) hit = { action: 'firefox' };
  } else if (RUNS_TEXT.has(prog)) {
    // `Start-Process firefox -ArgumentList '-P','Mako'`, `iex "gh pr comment ..."`.
    // The text is also read as a command, so a gh write spelled so no text match finds it is
    // caught (rework 13).
    const text = w.slice(1).join(' ');
    // `... | iex` with no text of its own runs what the pipeline gives it (found after run 15).
    if (/^(iex|invoke-expression)$/.test(prog) && !text.trim()) return { hit: { action: 'opaque', reason: `\`${w[0]}\` with no text runs what the pipeline gives it` }, nested };
    let runs = false;
    try { runs = classifyShell(text, ctx.curMode === 'ps' || /^(iex|invoke-expression|invoke-command|icm)$/.test(prog) ? 'ps' : 'bash', ctx.dir, depth + 1).length > 0; } catch { runs = true; }
    if (/firefox/i.test(text) && /mako/i.test(text)) hit = { action: 'firefox' };
    else if (quotedSubText) hit = quotedSubText;
    else if (runs || /\b(gh|git)(\.exe)?\b/i.test(text)) hit = { action: 'opaque', reason: `\`${w[0]}\` runs text the gate can't read word by word` };
  } else if (SHELLS.has(prog)) {
    const c = shellCommandAt(w);
    if (shellOptionUnclear(w)) hit = { action: 'opaque', reason: `\`${w[0]}\` is given \`-O\`, which takes a value in bash and not in zsh, so the gate can't tell which word is its text` };
    else if (c > 0 && typeof w[c] === 'string') { hit = quotedSubText; nested.push(...classifyShell(w[c], 'bash', ctx.dir, depth + 1, ctx)); }
    else if (shellReadsStdin(w, ctx, !later)) hit = { action: 'opaque', reason: `\`${w[0]}\` reads its commands from stdin (a pipe, a redirect, a here-string or a here-document), or from a script path that leads there or that this call makes` };
    else if (!later) {
      const script = w.slice(1).find((a) => !a.startsWith('-') && !a.startsWith('+'));
      if (script && callWrites(ctx, path.basename(script.replace(/\\/g, '/')))) hit = { action: 'opaque', reason: `\`${w[0]}\` runs \`${script}\`, which this call writes` };
    }
  } else if (OTHER_SHELLS.has(prog)) {
    // fish, tcsh, nu and the like: the gate can't read their language, so their text counts when it
    // names gh or git or holds anything that can build a command (a substitution, a variable, a
    // quote, an escape, a brace or a pattern); without text they read stdin or run a script.
    const c = w.findIndex((a, k) => k > 0 && /^(-[a-zA-Z]*c[a-zA-Z]*|--command|--commands|-C|--init-command|-e)$/.test(a));
    const attached = w.find((a, k) => k > 0 && /^--(command|commands|init-command)=/.test(a));
    const text = attached ? attached.replace(/^--[\w-]+=/, '') : (c > 0 ? w.slice(c + 1).join(' ') : null);
    if (text !== null) {
      if (quotedSubText || /\b(gh|git)(\.exe)?\b|[$`(){}\\'"^!*?[\]%~]/.test(text)) hit = { action: 'opaque', reason: `\`${w[0]}\` runs text in a language the gate can't read, and it names gh or git or can build a command` };
    } else if (shellReadsStdin(w, ctx, !later)) hit = { action: 'opaque', reason: `\`${w[0]}\` reads its commands from stdin (a pipe, a redirect, a here-string or a here-document), or from a script path that leads there or that this call makes` };
    else if (!later) {
      const script = w.slice(1).find((a) => !a.startsWith('-') && !a.startsWith('+'));
      if (script && callWrites(ctx, path.basename(script.replace(/\\/g, '/')))) hit = { action: 'opaque', reason: `\`${w[0]}\` runs \`${script}\`, which this call writes` };
    }
  } else if (PWSH.has(prog)) {
    const enc = w.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
    if (enc > 0) hit = { action: 'opaque', reason: '`pwsh -EncodedCommand` can\'t be read' };
    const cwa = w.findIndex((a, k) => k > 0 && /^-(cwa|commandwithargs)$/i.test(a));
    const c = w.findIndex((a, k) => k > 0 && /^-(c|co|com|comm|comma|comman|command)$/i.test(a));
    if (cwa > 0 && typeof w[cwa + 1] === 'string') { hit = hit || quotedSubText; nested.push(...classifyShell(w[cwa + 1], 'ps', ctx.dir, depth + 1, ctx)); }
    else if (c > 0 && w.length > c + 1 && w[c + 1] !== '-') { hit = hit || quotedSubText; nested.push(...classifyShell(w.slice(c + 1).join(' '), 'ps', ctx.dir, depth + 1, ctx)); }
    else if (!later && enc < 0 && !w.some((a, k) => k > 0 && (/^-(f|fi|fil|file)$/i.test(a) || /\.ps1$/i.test(a)))) {
      hit = { action: 'opaque', reason: `\`${w[0]}\` reads its commands from stdin (a pipe, a redirect or \`-Command -\`)` };
    }
  } else if (prog === 'cmd') {
    const c = w.findIndex((a) => /^\/[ck]$/i.test(a));
    if (c > 0 && w.length > c + 1) { hit = quotedSubText; nested.push(...classifyShell(w.slice(c + 1).join(' '), 'bash', ctx.dir, depth + 1, ctx)); }
    else if (!later) hit = { action: 'opaque', reason: '`cmd` without /c reads its commands from stdin' };
  } else if (!INERT.has(prog)) {
    const why = hiddenWrite(w, ctx, depth, later);
    if (why) hit = { action: 'opaque', reason: why };
  }
  return { hit, nested };
}

// A program name the shell makes when it runs the command: a variable, a substitution (the splitter
// leaves `$()`, a pair of backticks or nothing in its place), ANSI-C quoting (left as `$...`), a
// pattern or a brace list (rework 13).
const runTimeName = (w) => w === '' || /[$`*?[{]/.test(w);
// Programs that run another program or text: what the gate reads in a later word.
const RUNNERS = new Set(['gh', 'git', 'firefox', 'firefox-esr', 'cmd', ...SHELLS, ...OTHER_SHELLS, ...PWSH, ...RUNS_TEXT]);
// Programs that never run their arguments, so a search for "git push" or an echo of a gh command
// isn't read as one.
const INERT = new Set(['echo', 'printf', 'write-output', 'write-host', 'write-verbose', 'test', '[', '[[', ':', 'true', 'false',
  'grep', 'egrep', 'fgrep', 'rg', 'select-string', 'sls', 'cat', 'head', 'tail', 'wc', 'jq', 'sleep', 'mkdir', 'touch', 'ls',
  // A loop's or a case's word list isn't run; the commands after `do` and `)` are read on their own.
  'for', 'select', 'case', 'foreach']);

// Words that make a gh or git command a write, for reading a command whose program is made at run
// time: `$g pr comment`, `$x push`. Without one, `"$NODE" "$script"` is left alone.
const GH_GIT_WORDS = new Set([...GH_WRITE_GROUPS, 'api', 'comment', 'create', 'ready', 'edit', 'merge', 'push', 'commit']);
// Interpreters, whose code arguments are read for a literal gh or git write.
const INTERPRETERS = new Set(['node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'py', 'perl', 'ruby', 'php', 'lua', 'awk', 'gawk', 'mawk', 'nawk', 'sed', 'osascript', 'rscript', 'tclsh']);
// A gh or git write written out in text: what a program that runs text, or an interpreter's code,
// is refused for.
// Options, with their values, may stand before gh's group (`gh -R o/r pr comment`), as gh reads them.
// (A value never starts with "-", so a run of options has one reading: no backtracking blow-up.)
const LITERAL_WRITE = /\bgh(\.exe)?\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*?(pr|issue|api|release|label|repo|workflow|run|secret|variable|gist|ruleset|cache|agent-task|agents?)\b|\bgit(\.exe)?\s+(\S+\s+)*?(push|send-pack|http-push|remote-(https?|ftps?|ext|fd))\b|\bgit-(push|send-pack|http-push|remote-(https?|ftps?|ext|fd))\b/i;
// Programs that take a command as a text argument and run it.
const TEXT_RUNNERS = new Set(['trap', 'alias', 'su', 'runuser', 'script', 'watch', 'flock', 'sudo', 'doas', 'sg', 'chroot', 'nsenter', 'unshare', 'parallel',
  'tmux', 'npx', 'npm', 'pnpm', 'nix-shell', 'capsh', 'nodemon', 'entr', 'concurrently', 'runas', 'compgen', 'complete', 'mapfile', 'readarray']);
// Where each of them takes the text it runs: index -> the text (an option's value, attached or not,
// or a word in the place the program reads its command from). tmux's subcommands that take a
// shell command or a tmux command all count (review run 15).
function runnerTextAt(prog, w) {
  const at = new Map();
  const after = (re, attachedRe) => {
    for (let k = 1; k < w.length; k++) {
      if (re.test(w[k]) && k + 1 < w.length) at.set(k + 1, w[k + 1]);
      const m = attachedRe && attachedRe.exec(w[k]);
      if (m) at.set(k, m[1]);
    }
  };
  const positional = (valueOpts = []) => {
    const out = [];
    for (let k = 1; k < w.length; k++) {
      if (valueOpts.includes(w[k])) { k++; continue; }
      if (!w[k].startsWith('-') || w[k] === '-') out.push(k);
    }
    return out;
  };
  const all = (ks) => ks.forEach((k) => at.set(k, w[k]));
  switch (prog) {
    case 'trap': { const p = positional(); if (p.length) at.set(p[0], w[p[0]]); break; }
    case 'su': case 'runuser': after(/^(-[a-zA-Z]*c|--command|--session-command)$/, /^(?:-[a-zA-Z]*c(?!$)|--(?:session-)?command=)([\s\S]*)$/); break;
    case 'script': case 'flock': case 'capsh': after(/^(-[a-zA-Z]*c|--command)$/, /^(?:-[a-zA-Z]*c(?!$)|--command=)([\s\S]*)$/); break;
    case 'npx': case 'npm': after(/^(-c|--call)$/, /^--call=([\s\S]*)$/); break;
    case 'pnpm': if (w.some((x) => /^(-c|--shell-mode)$/.test(x))) all(positional().filter((k) => k > w.indexOf('exec'))); break;
    case 'nix-shell': after(/^(--run|--command)$/); break;
    // bash's builtins that run a command they are given: compgen's and complete's `-C`, and
    // mapfile's callback (found after run 15).
    case 'compgen': case 'complete': case 'mapfile': case 'readarray': after(/^-[a-zA-Z]*C$/, /^-[a-zA-Z]*C(?!$)([\s\S]*)$/); break;
    case 'nodemon': after(/^(-x|--exec)$/, /^--exec=([\s\S]*)$/); break;
    case 'watch': all(positional(['-n', '--interval', '-q', '--equexit'])); break;
    case 'sg': all(positional().slice(1)); break;
    case 'entr': { const p = positional(); if (p.length) at.set(p[0], w[p[0]]); break; }
    case 'parallel': case 'concurrently': case 'runas': all(positional()); break;
    case 'sudo': case 'doas': if (w.some((x) => /^-[a-zA-Z]*[si]$|^--(shell|login)$/.test(x))) all(positional(WRAPPERS.sudo)); break;
    case 'tmux': {
      // tmux's own `-c` (before the subcommand) runs shell text; a subcommand's `-c` is a folder.
      const p = positional(['-L', '-S', '-f', '-T', '-c']);
      for (let k = 1; k < (p.length ? p[0] : w.length); k++) if (w[k] === '-c' && k + 1 < w.length) at.set(k + 1, w[k + 1]);
      all(p.slice(1).filter((k) => !['-t', '-c', '-n', '-s', '-e', '-F', '-x', '-y', '-T'].includes(w[k - 1])));
      break;
    }
    default: break;
  }
  return at;
}
// Whether the call writes the program `word` names and runs it as a command (with or without a path).
// Remembered per program word and level text: a long call of many simple commands stays linear.
let RAN_WRITTEN = { text: null, seen: new Map() };
function ranWritten(word, ctx) {
  if (RAN_WRITTEN.text !== ROOT_TEXT) RAN_WRITTEN = { text: ROOT_TEXT, seen: new Map() };
  const key = `${word}\0${ctx.command || ''}`;
  if (!RAN_WRITTEN.seen.has(key)) {
    const asCommand = new RegExp(`(^|[;&|(\\n]|\\b(then|do|else|time|exec|command|env|nice|nohup|sudo)\\s)\\s*([^\\s=]+=\\S*\\s+)*['"]?${escapeRe(word)}['"]?(\\s|$|[;&|)])`);
    const base = path.basename(word.replace(/\\/g, '/'));
    // curl's and wget's output file is written too (`curl -so tea URL`).
    const fetched = new RegExp(`\\b(curl|wget)(\\.exe)?\\b[^;&|\\n]*\\s(-[a-zA-Z]*[oO]|--output(-document)?)(=|\\s+)?['"]?(?:[^\\s'"]*[\\\\/])?${escapeRe(base)}['"]?(?=\\s|$|[;&|)])`, 'i');
    RAN_WRITTEN.seen.set(key, asCommand.test(ROOT_TEXT) && (callWrites(ctx, base) || fetched.test(ROOT_TEXT)));
  }
  return RAN_WRITTEN.seen.get(key);
}
// find's `-exec`/`-ok` words after a program that only reads (`find . -exec grep -l "git push" {} +`)
// are that program's arguments.
function inertExecArg(w, k) {
  for (let j = k - 1; j >= 1; j--) {
    if (/^-(exec|execdir|ok|okdir)$/.test(w[j - 1] || '') && INERT.has(programName(w[j]))) return true;
    if (w[j] === ';' || w[j] === '+') return false;
  }
  return false;
}

// Other command-line tools whose words can look like a gh write or a push (`glab issue create`,
// `docker push`), left alone by the shape check.
const OTHER_CLIS = new Set(['glab', 'tea', 'jira', 'lab', 'bb', 'az', 'gcloud', 'aws', 'kubectl', 'helm', 'docker', 'podman', 'buildah', 'skopeo',
  'crane', 'oras', 'hg', 'dvc', 'npm', 'pnpm', 'yarn', 'cargo', 'dotnet', 'nuget', 'gem', 'twine', 'poetry', 'conan', 'flyctl', 'heroku', 'git-lfs',
  'make', 'echo', 'printf']);
// Whether this call writes a file named `base`: a redirect into it, or a command that writes it.
function callWrites(ctx, base) {
  if (!base) return false;
  const redirect = new RegExp(`(>>?|\\btee\\b(\\s+-a)?)\\s*['"]?(?:[^\\s'"]*[\\\\/])?${escapeRe(base)}['"]?(?=\\s|$|[;&|)])`, 'i');
  try { return redirect.test(ROOT_TEXT) || redirect.test(ctx.command || '') || writesFile(ctx, base); } catch { return true; }
}
// Programs that run the command given after their options, other than the wrappers the gate reads
// past: a word in their arguments may be that command's program.
const LAUNCHERS = new Set(['setsid', 'chrt', 'ionice', 'taskset', 'flock', 'sudo', 'doas', 'su', 'runuser', 'sg', 'chroot', 'nsenter', 'unshare',
  'strace', 'ltrace', 'valgrind', 'systemd-run', 'fakeroot', 'firejail', 'bwrap', 'unbuffer', 'faketime', 'cgexec', 'busybox', 'proot', 'watch',
  'parallel', 'script', 'catchsegv', 'nohup', 'nice', 'timeout', 'stdbuf', 'env', 'command', 'exec', 'time', 'tmux', 'screen', 'entr',
  'xterm', 'mintty', 'konsole', 'gnome-terminal', 'x-terminal-emulator', 'alacritty', 'kitty', 'wt', 'ssh']);
// Why a word that bash splits after expanding it may hold a program and its first words, or null:
// an unquoted command substitution in it, a positional parameter, or a variable the call sets.
function splitWord(a, ctx, programWord = false) {
  if (/\$\(\)|``/.test(a)) return 'comes from a command substitution';
  if (/\$\{?([0-9@*#?!$-]|_(?!\w))/.test(a)) return 'is a positional or special parameter';
  // `${C:-gh pr}`, `${C/x/gh pr}`: an operator's text comes from the call, and with a space or an
  // expansion in it the value can be more than one word (the parser splits it at the space, so the
  // `}` is gone). `${!g*}` lists variable names. An operator on the variable alone (`${CC:-gcc}`,
  // `${X#v}`, `${!G}`) is read like a plain variable: refused when the call sets it, or when the words
  // after it read as a GitHub write (review run 14).
  if (/\$\{![A-Za-z_]\w*[*@]/.test(a)) return 'lists variable names, which can make more than one word';
  for (const m of a.matchAll(/\$\{[#!]?[A-Za-z_]\w*(\[[^\]]*\])?([^}\w\[][^}]*)?(\}|$)/g)) {
    if (m[2] && (m[3] !== '}' || /[\s$`'"\\]/.test(m[2]))) return 'is an expansion whose operator text, from the call, can make more than one word';
  }
  for (const m of a.matchAll(/\$\{?[!#]?([A-Za-z_]\w*)/g)) {
    if (BASH_SET.has(m[1]) || setInCall(m[1], ctx)) return 'is a variable this call sets';
  }
  // A brace list or a pattern makes as many words as it lists or matches (`{gh,pr}`, `[gp][hr]`).
  if (programWord && (/\{[^{}]*(,|\.\.)[^{}]*\}/.test(a) || /[*?]|\[[^\]]*\]/.test(a))) return 'is a brace list or a pattern';
  return null;
}
// Variables bash sets itself (`read` with no name, `mapfile`, `[[ =~ ]]`, `getopts`, `cd`, `:`'s `$_`).
// (`$PWD` is left out: a folder whose name holds the program and its first words is far-fetched, and
// `"$PWD/node_modules/.bin/x"` is common.)
const BASH_SET = new Set(['REPLY', 'MAPFILE', 'BASH_REMATCH', 'OPTARG', 'OPTIND', 'COPROC', 'BASH_ARGV', 'BASH_COMMAND', 'BASH_EXECUTION_STRING',
  'READLINE_LINE', 'COMP_LINE', 'COMP_WORDS', 'IFS', 'PS1', 'PS2', 'PS3', 'PS4', 'COMP_WORDBREAKS']);

// Whether a variable is set in the call being decided: its name appears as a word other than in an
// expansion (`C=...`, `read C`, `for C in`, `printf -v C`, `mapfile C`), at any shell level.
function setInCall(name, ctx) {
  const texts = [ROOT_TEXT, ...(ctx.levels || []).map(([c]) => c), ctx.command || ''];
  const re = new RegExp(`(^|[^$\\w{!#])${name}(?![\\w])`);
  return texts.some((t) => re.test(String(t)));
}

// Whether a text that a program runs as shell code counts: it holds a gh or git write written out,
// it reads as a GitHub write when run, or the shell makes it when it runs (a lone variable or
// substitution: `trap "$X" EXIT`; review run 15).
function textRuns(t, ctx, depth) {
  if (typeof t !== 'string') return false;
  if (t === '' || (!/\s/.test(t) && /[$`]/.test(t))) return true;
  if (LITERAL_WRITE.test(t)) return true;
  if (ctx.quotedSub) return true;
  try { return classifyShell(t, 'bash', ctx.dir, depth + 1).length > 0; } catch { return true; }
}

// Why a command whose program the gate doesn't know may still make a GitHub write, or null: its
// program name is made at run time and the rest reads as a gh or git write (`$g pr comment ...`,
// `{gh,} pr comment ...`); a later word is gh, git or a shell it runs (`setsid gh ...`, `sudo -u x
// gh ...`, `find . -exec bash -c ...`); or a later word is text it runs as a command (`trap '...'
// EXIT`, `su -c '...'`, `alias x='...'`), or that names gh or git. Unreadable text counts as a write
// only where it is run (rework 13).
function hiddenWrite(w, ctx, depth, later = false) {
  if (depth > 4) return 'it nests commands too deeply for the gate to read';
  // `g[h y] pr new`: bash reads a program word with an open `[` to its `]`, spaces included, and
  // the parser splits it (review run 14). Read it as one word.
  if (/^[^\]]*\[[^\]]*$/.test(w[0] || '')) {
    const end = w.findIndex((x, j) => j > 0 && x.includes(']'));
    if (end > 0) w = [w.slice(0, end + 1).join(' '), ...w.slice(end + 1)];
  }
  const writes = (fn) => { try { return !!fn(); } catch { return true; } };
  const prog = programName(w[0]);
  // A whole command made at run time (`$c`, `${L[0]}`, `sh -c {}` under xargs) can be anything.
  if (!later && ctx.callOp && w.length === 1 && /^(\$[A-Za-z_][\w:]*|\$\{[^}]*\}|\$[@*]|\$\(\)|``|)$/.test(w[0])) return `the whole command (\`${w[0] || '""'}\`) is made when the shell runs it`;
  // (A program word that bash splits is refused in commandHits, before this.)
  // A program word bash splits under a program that runs the command after it (`setsid $(echo gh
  // pr comment) 5`): any such word followed by more words counts, since the gate doesn't know which
  // is the program.
  if (!later && ctx.curMode !== 'ps' && LAUNCHERS.has(prog)) {
    const positional = w.map((x, k) => (k > 0 && !x.startsWith('-') ? k : -1)).filter((k) => k > 0).slice(0, 2);
    for (let k = 1; k < w.length - 1; k++) {
      const why = splitWord(w[k], ctx, positional.includes(k));
      if (why) return `\`${w[0]}\` runs a command whose program name (\`${w[k]}\`) ${why}, which can hold the program and its first words`;
    }
  }
  if (!later) {
    // `hash -p /path/to/gh g` makes a name run a program the gate can't see by that name.
    if (prog === 'hash' && w.some((x) => /^-[a-z]*p/.test(x))) return '`hash -p` makes a name run another program';
    // (A program or script this call writes is refused in commandHits, before this.)
    // Words that read as a gh write under another program name (a copy or link of gh, `hub`), or a
    // push under a program that isn't known to push something else. Any word may start gh's
    // command (`hub -R o/r pr comment`, `taskset 1 hub pr comment`); a verb made at run time counts
    // only in the command word's place as gh reads it (`./g pr "$V" 5`), or after a program name
    // made at run time, so `node scripts/brain.js pack pr "$n"` passes (review run 15).
    if (!OTHER_CLIS.has(prog)) {
      // The command word as gh would read it: the first word, after options and their values.
      const lead = [ghNextWord(w, 1).at, w.findIndex((x, j) => j > 0 && !x.startsWith('-'))];
      const literal = (j) => !runTimeName(w[0]) && !lead.includes(j);
      const ghShape = w.some((x, j) => j > 0 && GH_WRITE_GROUPS.has(GH_COMMAND_ALIASES[x] || x) && ghVerbFollows(w, true, { literal: literal(j), from: j }))
        || (lead.some((j) => w[j] === 'api')
          && w.some((x) => /^(-f|-F|--field|--raw-field|-X|--method|--input)$/.test(x)));
      if (ghShape || gitSubAt(w).sub === 'push') return `its words read as a ${ghShape ? 'gh' : 'git'} write under another program name (\`${w[0]}\`)`;
    }
  }
  // `at` and `batch` read the commands they run later from stdin or a file; `tmux send-keys` and
  // `screen -X stuff` type text into a terminal (review run 15).
  if ((prog === 'at' || prog === 'batch') && !w.slice(1).some((x) => /^-[a-zA-Z]*[lrdcV]/.test(x))) return `\`${w[0]}\` reads the commands it runs from stdin or a file`;
  if (prog === 'tmux' && w.some((x) => /^(send-keys|send|paste-buffer|pasteb|load-buffer|loadb|set-buffer|setb)$/.test(x))) return '`tmux` types text into a terminal, which the gate can\'t read';
  if (prog === 'screen' && w.some((x) => /^-[XQ]$/.test(x)) && !w.some((x) => /^(quit|kill|detach|hardcopy|windows|info|title|sessionname|select)$/.test(x))) return '`screen -X` runs a screen command, which can type text into a terminal';
  // `make -f -` reads its makefile, whose recipes are commands, from stdin.
  if (prog === 'make' && makeReadsStdin(w, ctx)) return '`make` reads its makefile, whose recipes are commands, from stdin or a path that leads there';
  // A program name made at run time (`$G pr comment 5`, `setsid $G pr comment 5`) counts when the
  // words after it read as a gh or git write. Under another program only a slice that names a
  // write group, verb or `push` counts, so `node x.js $VAR *.json` still passes.
  const runTimeWrite = (k) => {
    const rest = w.slice(k + 1);
    const named = rest.some((a) => GH_GIT_WORDS.has(a));
    if (k > 0 && !named) return false;
    // Under another program a later word is usually an argument (`npm --prefix "$DIR" run test`): a
    // gh group there counts only when one of its own verbs follows (review runs 13 and 14).
    const first = rest.find((x) => !x.startsWith('-'));
    const notGh = k > 0 && Object.prototype.hasOwnProperty.call(GH_VERBS, first) && !ghVerbFollows(rest, false, { runIds: true });
    const as = (p) => {
      if (p === 'gh' && notGh) return false;
      // Words whose first isn't one of gh's commands aren't read as gh here (`"$PY" x.py run 5`).
      try { const h = (p === 'gh' ? classifyGh : classifyGit)([p, ...rest], { ...ctx }); return !!h && !h.notGhCommand && !h.notGitCommand && (h.action !== 'opaque' || named); } catch { return named; }
    };
    return as('gh') || as('git');
  };
  const textAt = TEXT_RUNNERS.has(prog) ? runnerTextAt(prog, w) : new Map();
  // A program word with a blank that reads as a GitHub write: the text `sudo -s '...'` and the like
  // hand to a shell, which the wrapper skip leaves as the program word (review run 16).
  // Only a write it can read counts here: an unreadable word with a blank is a prose line's.
  if (/\s/.test(w[0] || '') && writes(() => classifyShell(w[0], ctx.curMode === 'ps' ? 'ps' : 'bash', ctx.dir, depth + 1).some((h) => h.action !== 'opaque'))) {
    return `its program word (\`${w[0]}\`) holds a command that reads as a GitHub write`;
  }
  if (!later && runTimeName(w[0]) && runTimeWrite(0)) return `its program name (\`${w[0] || '""'}\`) is made when the shell runs it (a variable, a substitution, a pattern or a brace list), and the rest reads as a GitHub write`;
  for (let k = 1; k < w.length; k++) {
    const a = w[k];
    const p = programName(a);
    if (runTimeName(a) && runTimeWrite(k)) return `\`${w[0]}\` may run \`${a || '""'}\`, a name made when the shell runs it, and the words after it read as a GitHub write`;
    const isGit = p === 'git' || gitDashed(p);
    if (RUNNERS.has(p) || isGit) {
      const slice = w.slice(k);
      // `find . -exec gh {} ...` fills `{}` in at run time.
      // (`{}` is always one word, so only a slice that names a write group, verb or `push` counts.)
      if ((p === 'gh' || isGit) && slice.some((x) => x.includes('{}')) && slice.some((x) => GH_GIT_WORDS.has(x))) return `\`${w[0]}\` runs \`${a}\` with words filled in at run time`;
      // gh or git as a later word may be another program's argument (`grep -l gh`), so for them an
      // unreadable result counts only when the slice names a write group, verb or `push`.
      const named = slice.some((x) => GH_GIT_WORDS.has(x));
      const counts = (h) => !!h && (h.action !== 'opaque' || named || (p !== 'gh' && !isGit));
      // xargs's flag stays: its words land on this command too (`xargs taskset 1 gh pr`; review run 15).
      if (writes(() => { const r = commandHits(slice, { ...ctx }, depth + 1, true); return counts(r.hit) || r.nested.some(counts); })) {
        return `\`${w[0]}\` runs \`${a}\`, and the gate only reads gh and git run directly or through the wrappers it knows`;
      }
    }
    // Text the program runs: an argument of a program that runs a command text (`trap '...' EXIT`,
    // `su -c '...'`, `alias x='...'`), or an interpreter's code (`node -e`, `python3 -c`, awk's and
    // sed's program). An interpreter's code isn't bash, so only a literal gh or git write in it is
    // read; anything else a script does is one of the known gaps.
    // Code attached to its option (`python3 -c"..."`, `node --eval=...`) arrives as one word.
    const interp = INTERPRETERS.has(prog) && (/^(-e|-c|--eval|-p|--print|-E|-r|--command)$/.test(w[k - 1] || '')
      || /^(-[ecEpr]|--(eval|print|command)=)\S*\s/.test(a)
      // awk's and sed's program is the first word that isn't an option or an option's value (`awk -v
      // n=3 '...'`, `sed -l 5 '...'`).
      || (/^(awk|gawk|mawk|nawk|sed)$/.test(prog) && w.slice(1, k).every((x, i) => x.startsWith('-') || /^-(v|F|l|-assign|-field-separator|-line-length)$/.test(w[i] || ''))));
    if (!interp && !TEXT_RUNNERS.has(prog)) {
      // Any program may run a word as shell text (`tmux new -d '...'`, `npx -c '...'`, `nix-shell
      // --run '...'`, `ssh host '...'`): a word with a blank that reads as a GitHub write when run
      // counts under every program the gate doesn't know only prints or reads, quote pieces and all
      // (`"g""h pr comment"`). Words that find's `-exec` gives a program that only reads are that
      // program's (review run 15 and the builder's checks after it).
      // An option's value after "=" counts too (`ssh -o ProxyCommand='...'`; found after run 15).
      const eqAt = /^-{0,2}[\w.-]+=/.exec(a);
      const texts = eqAt ? [a, a.slice(eqAt[0].length)] : [a];
      if (/\s/.test(a) && !inertExecArg(w, k) && texts.some((t) => writes(() => classifyShell(t, ctx.curMode === 'ps' ? 'ps' : 'bash', ctx.dir, depth + 1).length > 0))) {
        return `\`${w[0]}\` may run one of its words as a command, and it reads as a GitHub write`;
      }
      continue;
    }
    if (LITERAL_WRITE.test(a)) return `\`${w[0]}\` runs text that holds a gh or git write`;
    // The text a program runs, made when the shell runs it (`trap "$X" EXIT`, `su -c "$X"`, `flock
    // -c "$(...)"`), can be any command (review run 15).
    if (!interp && textAt.has(k)) {
      const t = textAt.get(k);
      // `trap '' INT` ignores a signal: an empty trap text runs nothing (review run 16).
      if ((t === '' && prog !== 'trap') || (!/\s/.test(t) && /[$`]/.test(t))) return `\`${w[0]}\` runs text that the shell makes when it runs (\`${t || '""'}\`), which can be any command`;
      if (t !== a && textRuns(t, ctx, depth)) return `\`${w[0]}\` runs text that reads as a GitHub write`;
    }
    // `alias g=gh`: the name runs what its value names.
    if (prog === 'alias' && /=/.test(a)) {
      const v = a.slice(a.indexOf('=') + 1).trim().split(/\s+/)[0] || '';
      if (RUNNERS.has(programName(v)) || runTimeName(v)) return `\`alias\` makes a name that runs \`${v || '""'}\``;
    }
    if (interp || !/\s/.test(a)) continue;
    if (ctx.quotedSub) return `\`${w[0]}\` runs text with a command substitution inside quotes, which the shell fills in after the gate reads it`;
    const texts = [a, a.replace(/^[A-Za-z_][A-Za-z0-9_-]*=/, '')];
    const run = (t) => { try { return classifyShell(t, ctx.curMode || 'bash', ctx.dir, depth + 1).length > 0; } catch { return true; } };
    if (texts.some(run)) return `\`${w[0]}\` runs text that reads as a GitHub write`;
  }
  return null;
}

// Whether make reads a makefile from stdin: `-f` given in any spelling (`-f -`, `-f/dev/stdin`,
// `--file=...`, a cluster), read from the folder `-C` names (review run 18).
function makeReadsStdin(w, ctx) {
  let dir = ctx.dir; let unsure = false; const files = [];
  const take = (opt, val) => {
    if (/^(f|file|makefile)$/.test(opt)) files.push(val === undefined ? '' : val);
    else if (/^(C|directory)$/.test(opt)) { if (val && !/[$`*?[{~]/.test(val)) dir = path.resolve(dir || '.', val); else unsure = true; }
  };
  for (let j = 1; j < w.length; j++) {
    const a = w[j];
    if (a === '--') break;
    if (a.startsWith('--')) {
      const m = /^--([\w-]+)(=([\s\S]*))?$/.exec(a);
      if (m && /^(file|makefile|directory|include-dir|old-file|assume-old|what-if|new-file|assume-new|eval)$/.test(m[1])) take(m[1], m[2] ? m[3] : w[++j]);
      continue;
    }
    if (/^-[a-zA-Z]/.test(a)) {
      for (let q = 1; q < a.length; q++) {
        if ('CfIoWE'.includes(a[q])) { take(a[q], q < a.length - 1 ? a.slice(q + 1) : w[++j]); break; }
      }
    }
  }
  return files.some((f) => fdScript(f, { ...ctx, dir, dirUnsure: ctx.dirUnsure || unsure }));
}

// PowerShell text that gives gh or git as a value and also holds a GitHub write's words (a gh group
// and one of its write verbs, `api`, or `push`), anywhere (review run 18).
function ghAsValue(command) {
  const text = command.replace(/(^|[;|{(\n]|&&|\|\|)(\s*)[&.]\s*(['"])[^'"\n]*\3/g, '$1$2');
  const named = /(['"])\s*(?:[^'"\n]*[\\/])?(gh|git)(\.exe)?\s*\1/i.test(text)
    || /[(=,]\s*(Get-Command|gcm|where(\.exe)?|Get-Item|gi|Get-ChildItem|gci|Resolve-Path|rvpa|Join-Path|Get-Alias|gal)\b[^;|\n)]*?(?<![\w.-])(gh|git)(\.exe)?(?![\w.-])/i.test(text);
  if (!named) return false;
  const t = text.toLowerCase().match(/[a-z][\w-]*/g) || [];
  return t.some((g, k) => g === 'api' || g === 'push'
    || (Object.prototype.hasOwnProperty.call(GH_VERBS, g) && t.slice(k + 1).some((v) => GH_WRITE_VERBS.has(v) && GH_VERBS[g].includes(v))));
}

// Builtins that set the variable they are given.
const SETTERS = /^(printf|read|mapfile|readarray|declare|typeset|local|export|readonly|getopts|let|for|select)$/;
// The options of read and mapfile that take a value. bash's getopt reads the value as the rest of
// the word, or as the next word when the option is the word's last letter (`read -pi NAME`: the
// prompt is `i`; review run 18). read's `-a` takes the array's name.
const SETTER_VALUE = { read: 'adinNptu', mapfile: 'dnOsuCc', readarray: 'dnOsuCc' };
// The names a setter builtin is given, as written (review run 17): `printf -v NAME`, the word after
// `for` or `select`, getopts's second word, each word of read and mapfile that isn't an option or
// an option's value, and the part before "=" of each word the declare builtins get.
function setterNames(words, k) {
  const b = words[k]; const args = words.slice(k + 1);
  if (b === 'for' || b === 'select') return args.slice(0, 1).filter((a) => !a.startsWith('('));
  if (b === 'let') return [];
  if (b === 'printf') return args.flatMap((a, i) => (a === '-v' ? [args[i + 1] || ''] : /^-v./.test(a) ? [a.slice(2)] : []));
  if (b === 'getopts') return args.filter((a) => !a.startsWith('-')).slice(1, 2);
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') continue;
    if (/^[-+]./.test(a)) {
      const opts = SETTER_VALUE[b] || '';
      for (let q = 1; q < a.length; q++) {
        if (!opts.includes(a[q])) continue;
        const v = q < a.length - 1 ? a.slice(q + 1) : args[++i];
        if (b === 'read' && a[q] === 'a' && v !== undefined) out.push(v);
        break;
      }
      continue;
    }
    out.push(/^(declare|typeset|local|export|readonly)$/.test(b) ? a.split('=')[0] : a);
  }
  return out;
}

// Whether word k stands where bash runs a command: first, or after an assignment, a grouping or
// prefix word, a case pattern, or `builtin`, `command`, `time` or `-p` (a function's body starts
// after its `{`).
function commandAt(words, k) {
  const p = words[k - 1];
  return k === 0 || ASSIGN.test(p) || PREFIX_WORDS.has(p) || /\)$/.test(p) || /^(builtin|command|time|-p|coproc|exec)$/.test(p);
}

// `-O` takes a value in bash and is a flag in zsh, and `sh` may be either (Git for Windows' `sh` is
// bash): for any shell but bash, an `O` among the options leaves the text unclear (review run 17).
function shellOptionUnclear(w) {
  if (/^r?bash$/.test(programName(w[0] || ''))) return false;
  for (let j = 1; j < w.length; j++) {
    const a = w[j];
    if (a === '--' || a === '-') return false;
    if (/^--(rcfile|init-file)$/.test(a)) { j++; continue; }
    if (a.startsWith('--')) continue;
    if (!/^[-+][a-zA-Z]+$/.test(a)) return false;
    if (a.includes('O')) return true;
    j += (a.slice(1).match(/o/g) || []).length;
  }
  return false;
}

// Where a bash-like shell's -c text is, or -1 without -c. bash reads every option first: each `o`
// and `O` in a cluster takes the next word, as do --rcfile and --init-file, and `--` or `-` ends
// them; the text is the first word after them (`bash -c -e '...'`, `bash -cO extglob '...'`, `sh -c
// -- '...'`, uppercase letters included: `bash -Cc '...'`; verified with bash 5.2, the builder's
// checks after review run 15).
function shellCommandAt(w) {
  // `-o` takes a value in every shell; `-O` only in bash (in zsh it is a flag; review run 16).
  const valueOpts = /^r?bash$/.test(programName(w[0] || '')) ? /[oO]/g : /o/g;
  let c = false; let j = 1;
  while (j < w.length) {
    const a = w[j];
    if (a === '--' || a === '-') { j++; break; }
    if (/^--(rcfile|init-file)$/.test(a)) { j += 2; continue; }
    if (a.startsWith('--')) { j++; continue; }
    if (/^[-+][a-zA-Z]+$/.test(a)) {
      if (a[0] === '-' && a.includes('c')) c = true;
      j += 1 + (a.slice(1).match(valueOpts) || []).length;
      continue;
    }
    break;
  }
  return c && j < w.length ? j : -1;
}

// Whether a bash-like shell without -c reads its commands from stdin: no script file named, -s, or
// a script that is stdin or another open file (`bash /dev/stdin`, `/dev/fd/3`, `/proc/self/fd/0`;
// found after run 15). The path is made whole first (`/dev//stdin`, `/dev/./fd/0` and
// `../../dev/stdin` lead there too), and a path this call makes (a substitution, a pattern, a
// variable it sets: `"$S"`, `/dev/std*`) may lead there (review run 17); a variable set before the
// call is the known gap for variables. A command substitution inside double quotes leaves only the
// text around it in the word (`"$(echo /dev)/stdin"` reads `/stdin`), so then the path must name a
// file that exists. A relative path is read from the folder the call moved to (`cd /dev && bash
// stdin`); a name only a device has counts wherever the call is, since the folder can move in ways
// the gate doesn't follow (`eval cd /dev`; `stdin`, `fd/0`, `0`, `tty`), and where the gate can't
// be sure of the folder (one made at run time, `env -C`, `sudo -D`, `pushd`, `cd -`, more than one
// move, CDPATH) so does any path with an `fd` or `pts` folder; so does a path whose folder or file
// is a link to a device (review run 18). A path with `{}` is one find or xargs fills in, and under
// find's `-execdir` the folder is the found file's. `source`, `.` and `make -f` read their file the
// same way.
function devicePath(p) {
  const s = path.posix.normalize(String(p).replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, ''));
  return /^\/+(dev|proc)(\/|$)/.test(s) || /(^|\/)dev\/(stdin|stdout|stderr|tty|fd|pts)(\/|$)/.test(s) || /(^|\/)proc\/[^/]+\/fd(\/|$)/.test(s);
}
function fdScript(a, ctx) {
  const word = String(a); ctx = ctx || {};
  if (word === '' || /`|\$\(|\{\}/.test(word) || splitWord(word, ctx, true)) return true;
  if (STDIN_NAMES.has(word.toLowerCase())) return true;
  if (ctx.quotedSub) {
    try { if (!fs.statSync(path.resolve(ctx.dir || '.', word)).isFile()) return true; } catch { return true; }
  }
  if (devicePath(word)) return true;
  const relative = !/^([\\/~]|[A-Za-z]:[\\/])/.test(word);
  const rel = path.posix.normalize(word.replace(/\\/g, '/')).replace(/\/+$/, '');
  if (relative && /(^|\/)(stdin|stdout|stderr|tty|\d+|con|conin\$)$|(^|\/)(fd|pts)(\/\d+)?$/i.test(rel)) return true;
  if (relative && (ctx.unplaced || ctx.dirUnsure || ctx.dirChanges > 1 || /(^|\s)-(execdir|okdir)(\s|$)/.test(ctx.command || ''))
    && /(^|\/)(fd|pts)(\/|$)/i.test(rel)) return true;
  const full = path.resolve(ctx.dir || '.', word);
  if (devicePath(full)) return true;
  try { if (devicePath(path.join(fs.realpathSync(path.dirname(full)), path.basename(full)))) return true; } catch { /* no such folder */ }
  try {
    let p = full;
    for (let n = 0; n < 8 && fs.lstatSync(p).isSymbolicLink(); n++) { p = path.resolve(path.dirname(p), fs.readlinkSync(p)); if (devicePath(p)) return true; }
  } catch { /* no such file */ }
  return false;
}
// Under another program (`find -exec bash {}`, `later`) the shell may be a word of that program's
// (`grep -l bash`), so there only a script or `-s` counts, not a missing script (review run 18).
function shellReadsStdin(w, ctx, noScript = true) {
  const valueOpts = /^r?bash$/.test(programName(w[0] || '')) ? /[oO]/g : /o/g;
  for (let j = 1; j < w.length; j++) {
    const a = w[j];
    if (a === '-s' || a === '-') return true;
    if (a === '--version' || a === '--help') return false;
    if (a === '--') return j + 1 >= w.length ? noScript : fdScript(w[j + 1], ctx);
    if (/^--(rcfile|init-file)$/.test(a)) { j++; continue; }
    if (a.startsWith('--')) continue;
    // Options in a cluster, each `o` (and bash's `O`) taking the next word (`bash -eo pipefail`).
    if (/^[-+][a-zA-Z]+$/.test(a)) { if (a[0] === '-' && a.includes('s')) return true; j += (a.slice(1).match(valueOpts) || []).length; continue; }
    if (/^[-+]/.test(a)) continue;
    return fdScript(a, ctx);
  }
  return noScript;
}

function classifyMcp(tool, input) {
  if (!/^mcp__/.test(tool) || !/github/i.test(tool)) return null;
  const op = tool.split('__').pop().toLowerCase();
  const text = ['body', 'title', 'message', 'commit_message', 'name', 'description'].map((k) => input[k]).filter((v) => typeof v === 'string');
  if (Array.isArray(input.labels)) text.push(...input.labels.filter((v) => typeof v === 'string'));
  const repo = input.owner && input.repo ? `${input.owner}/${input.repo}` : null;
  const pr = String(input.pullNumber || input.pull_number || input.issue_number || input.issueNumber || '') || null;
  // Merging, auto-merge and every review-writing tool are Blue's alone, whatever their exact name
  // (create_and_submit_pull_request_review included; requesting a Copilot review is not a review).
  if (/merge_pull_request|auto_merge|pull_request_review_write/.test(op)
    || (/review/.test(op) && /^(create|submit|add|update|delete|dismiss)/.test(op) && op !== 'request_copilot_review')) return { action: 'never' };
  if (op === 'create_pull_request') return { action: 'pr-create', target: input.head || null, text, repo };
  if (/comment/.test(op) && /^(add|create|update|reply)/.test(op)) return { action: 'comment', target: pr, pr, text, repo, posting: true };
  if (op === 'update_pull_request') {
    if (input.draft === false) return { action: 'pr-ready', target: pr, pr, text, repo };
    return { action: 'comment', target: pr, pr, text, repo };
  }
  if (/^(push_files|create_or_update_file|delete_file)$/.test(op)) {
    const files = Array.isArray(input.files) ? input.files : [];
    const added = [...files.map((f) => f && ({ file: f.path || '', line: f.content || '' })), { file: input.path || '', line: input.content || '' }].filter(Boolean);
    return { action: 'push', target: input.branch || null, text, added, repo, mcpPush: true };
  }
  // Anything else is a write unless its name reads as a read: an unknown name never means "skip"
  // (security-reviewer, rework run 1).
  if (/^(get|list|search|read)_|_read$/.test(op)) return null;
  return { action: 'write', text, repo };
}

// ---------------------------------------------------------------------------------------------
// Counting and PR facts from API JSON (pure, tested with fixtures)

const sameLogin = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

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

// What a failed login lookup means: an App installation token, a rate-limit reply (rethrown with its
// evidence, so decide() saves the session stop; PR #676, review run 6), or an error naming why.
function loginFailure(err) {
  const msg = String(err.stderr || err.message);
  if (/Resource not accessible by integration/i.test(msg)) return APP_TOKEN;
  if (gateCallRateLimited(err)) throw err;
  throw new Error(`could not read the GitHub login (${msg.split('\n')[0].slice(0, 160)})`);
}

function realFacts(cwd) {
  const api = (p) => JSON.parse(run('gh', ['api', p], cwd));
  return {
    login() {
      let login;
      try { login = run('gh', ['api', 'user', '--jq', '.login'], cwd).trim(); } catch (err) { return loginFailure(err); }
      // An empty or odd answer is not a login (account-guard.js checks the same; rework run 1).
      if (!LOGIN_FORMAT.test(login)) throw new Error(`could not read the GitHub login (gh printed ${JSON.stringify(login.slice(0, 60))})`);
      return login;
    },
    branch(dir = cwd) { return run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim(); },
    // A ref from a command never reaches git as an option: one starting with `-` is refused, and the
    // answer must be a commit hash (rework run 1, CRITICAL).
    head(dir = cwd, ref = 'HEAD') {
      if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error(`the ref ${JSON.stringify(ref)} can't be checked`);
      const sha = run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], dir).trim();
      if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`git did not name a commit for ${JSON.stringify(ref)}`);
      return sha;
    },
    // The repository whose `origin` is in `dir`: a call that changes into another repository
    // before writing is checked against that one (Codex, PR #676).
    repo(dir = cwd) {
      const url = run('git', ['remote', 'get-url', 'origin'], dir).trim().replace(/\.git$/, '');
      const m = /[/:]([^/:]+)\/([^/]+)$/.exec(url);
      if (!m) throw new Error(`could not read the repository from origin (${url})`);
      return `${m[1]}/${m[2]}`;
    },
    // GH_REPO as the session has it, which gh uses in place of the directory's repository.
    ghRepoEnv() { return process.env.GH_REPO || null; },
    // Every changed file in the worktree, not only the staged ones: the hook runs before the whole
    // command, so in `git add -A && git commit` nothing is staged yet when it looks.
    stagedFiles(dir = cwd) {
      return run('git', ['status', '--porcelain', '--untracked-files=all'], dir).split('\n')
        .filter(Boolean).flatMap((l) => l.slice(3).split(' -> ')).map((f) => f.replace(/^"|"$/g, ''));
    },
    // The commits a push would send: messages, and each added line with its file. `sha` is the
    // commit head() resolved, never a ref from the command (rework run 1, CRITICAL).
    pushedText(dir, sha) {
      if (!/^[0-9a-f]{40,64}$/.test(String(sha))) throw new Error(`pushedText needs a commit hash, not ${JSON.stringify(sha)}`);
      const range = [sha, '--not', '--remotes'];
      const messages = run('git', ['log', '--format=%B', ...range], dir);
      const diff = run('git', ['log', '-p', '--format=', '--no-color', ...range], dir);
      const added = []; let file = '';
      for (const l of diff.split('\n')) {
        if (l.startsWith('+++ ')) file = l.replace(/^\+\+\+ (b\/)?/, '');
        else if (l.startsWith('+')) added.push({ file, line: l.slice(1) });
      }
      return { messages, added };
    },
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
// runs in, never the hook's own folder (Codex, PR #676: a check read repository A for a write to B).
// A `gh api repos/{owner}/{repo}/...` route names no repository: gh fills the placeholders from
// the directory it runs in, so it is read from there too.
// GH_REPO ([HOST/]OWNER/REPO) takes the directory's place for gh, {owner}/{repo} included (`gh help
// environment`; Codex, PR #676, eca8eb2): one the command sets can't be read before it runs, so it
// is refused; one the session already has is the repository read.
function hitRepo(hit, env) {
  if (hit.repo && !/[{}]/.test(hit.repo)) return hit.repo;
  if (hit.ghRepoEnv) refuse('the gate can\'t tell which repository this GitHub write goes to: the command sets or names GH_REPO, which gh uses in place of the directory\'s repository. Name the repository with -R, or in the API route, instead.');
  const set = typeof env.facts.ghRepoEnv === 'function' ? env.facts.ghRepoEnv() : null;
  if (set) {
    const m = /^(?:([^/\s]+)\/)?([^/\s]+)\/([^/\s]+)$/.exec(String(set).trim());
    // A host other than github.com is another server, which the gate's reads can't reach (rework run 12).
    if (!m || (m[1] && m[1].toLowerCase() !== 'github.com')) refuse(`the gate can't tell which repository this GitHub write goes to: GH_REPO is set to ${JSON.stringify(String(set).slice(0, 60))}, which isn't OWNER/REPO on github.com. Name the repository with -R, or in the API route.`);
    return `${m[2]}/${m[3]}`;
  }
  if (hit.dirUnknown) refuse('the gate can\'t tell which repository this GitHub write goes to (a directory change to a variable path, or one it can\'t follow exactly, or other commands in the same call). Run it from the repository\'s own directory, or name the repository with -R.');
  return env.facts.repo(hit.dir);
}

function checkReadyClaim(hit, texts, env) {
  if (!texts.some(isReadyClaim)) return;
  const n = hit.pr;
  if (!n || !/^\d+$/.test(String(n))) refuse('HR-9: this text says READY TO MERGE, but the gate cannot tell which PR it is about, so it cannot check the passes. Name the PR number in the call (`gh pr comment <N> ...`, or the PR\'s own comments route); a PR being opened can\'t be READY TO MERGE yet.');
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

// The acknowledgement: every ID on its own line, "<ID>: <what you did>; evidence: <evidence>".
function checkAck(action, target, env, head = null, files = null) {
  const dir = sessionDir(env);
  const passedFile = path.join(dir, 'passed.json');
  let passed;
  try { passed = readJson(passedFile, {}); } catch (err) {
    throw new Error(`${err.message}; the gate's own state for this session is damaged, so start a new session or tell Blue`);
  }
  const key = ackKey(action, target);
  if (passed[key]) return null;
  let card;
  try { card = register.cardText(env.register(), action); } catch (err) {
    // A broken register must still be fixable: an edit to docs/RULE-REGISTER.md alone passes; every
    // other rule-file edit is refused until it is fixed (security-reviewer, rework run 1).
    const registerOnly = action === 'edit-rules' && Array.isArray(files) && files.length > 0
      && files.every((f) => String(f).toLowerCase() === register.REGISTER_PATH.split(path.sep).join('/').toLowerCase());
    if (registerOnly) {
      log(env, { event: 'pass-broken-register', action, reason: err.message });
      return `Rule gate: docs/RULE-REGISTER.md can't be parsed (${err.message}); this edit to it is let through so it can be fixed. Every other rule-file edit is refused until it parses.`;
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
    // Written to a temporary file and renamed over the old one, so two hook calls at once can lose
    // a pass (costing a re-ack) but never leave a half-written file (silent-failure-hunter, rework run 1).
    passed[key] = { at: new Date(env.now).toISOString(), head };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${passedFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(passed, null, 2));
    fs.renameSync(tmp, passedFile);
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

// Text a shell call sends that the gate can't read: an inline value with a variable, or one beside
// a command substitution other than `$(cat <<'EOF' ... EOF)` (whose text the raw command holds).
function unreadableText(hit) {
  if (hit.unreadable) return hit.unreadable;
  if (!hit.shell || !(hit.inline || []).length) return null;
  const v = hit.inline.find((x) => /\$/.test(String(x)));
  if (v !== undefined) return `a text value holds a "$" (${String(v).slice(0, 40)}), which the gate can't tell from a variable the shell fills in`;
  // Every shell level's own text: `bash -c '... "$(cat x)"'` holds its substitution in single
  // quotes as far as the outer call goes (found while fixing rework run 3; every level, run 4).
  const levels = hit.shell.levels || [[hit.shell.raw, hit.shell.mode]];
  if (levels.some(([raw, mode]) => substitutions(raw, mode).some((t) => !readableHeredocCat(t)))) return 'its text sits beside a command substitution or an unquoted heredoc, whose output the gate can\'t see before the command runs';
  return null;
}

function decideHit(hit, env, notices) {
  if (hit.action === 'never') refuse('HR-1: merging, auto-merge and PR reviews are Blue\'s alone (AGENTS.md "Never"). This tool is refused under every login.');
  if (hit.action === 'firefox') refuse('HR-8: agents never drive the Mako Firefox profile. Use your own browser (Playwright\'s Chromium in the cloud).');
  if (hit.action === 'opaque') refuse(`the gate can't read this command (${hit.reason || 'its text is encoded'}), so it can't tell whether it pushes, posts or edits rule files. Run gh or git directly, in plain text.`);
  if (hit.networkDir) refuse('the command runs git or gh in a network path (\\\\host\\share), and the gate never opens one before a command is approved. Work in a local folder.');
  if (hit.action === 'commit') {
    if (hit.unplaced) refuse('the gate can\'t tell which directory this commit runs in (a directory change to a variable path, more than one directory change, one it can\'t follow exactly, `source`, --git-dir or --work-tree), so it can\'t see which files it commits. Commit from the repository\'s own directory: `cd <dir> && git commit ...`.');
    if (!fs.existsSync(hit.dir)) refuse(`the commit runs in ${hit.dir}, which doesn't exist yet when the gate checks the command. Create the repository in an earlier call, then commit.`);
    const byGroup = new Map();
    for (const f of env.facts.stagedFiles(hit.dir).map((x) => x.replace(/\\/g, '/'))) {
      const g = fileGroup(f);
      if (g) byGroup.set(g, [...(byGroup.get(g) || []), f]);
    }
    for (const [g, files] of byGroup) { const n = checkAck(g, g, env, null, files); if (n) notices.push(n); }
    checkText(hit.text || [], notices);
    if (hit.notPlain && !hit.absDir) refuse(NOT_PLAIN('commit'));
    return;
  }
  if (/^edit-/.test(hit.action)) { const n = checkAck(hit.action, hit.action, env, null, hit.files); if (n) notices.push(n); return; }
  if (!GITHUB_WRITES.has(hit.action)) return;
  if (fs.existsSync(path.join(sessionDir(env), 'STOP-rate-limit'))) {
    refuse('HR-4: a GitHub reply in this session reported a rate limit or abuse detection. Stop every GitHub write and tell Blue ("NOT READY: GitHub rate limit"); never retry in a loop.');
  }
  if (hit.ghEnv) refuse('HR-3: this command sets or names GH_TOKEN, GITHUB_TOKEN, GH_CONFIG_DIR or GH_HOST, so gh may write as another account than the one the gate checked. Use the session\'s own gh login.');
  if (hit.badRef) refuse('a push ref that starts with "-" can\'t be checked (git would read it as an option). Push a branch by its name: `git push origin <branch>`.');
  const unread = unreadableText(hit);
  if (unread) refuse(`the gate can't read the text this GitHub write sends: ${unread}. Write the text to a file in an earlier call and pass the file (--body-file <file>, -F body=@<file> or --input <file>).`);
  if (env.login === undefined) env.login = env.facts.login();
  if (env.login === APP_TOKEN) refuse('HR-3: this session uses a GitHub App installation token, so the gate can\'t tell which account the write goes out as. Use the agent account\'s own login for GitHub writes.');
  if (typeof env.login !== 'string' || !LOGIN_FORMAT.test(env.login)) refuse('HR-3: the gate could not read a GitHub login for this session, so it can\'t tell which account the write goes out as.');
  if (sameLogin(env.login, BLOCKED_LOGIN)) refuse('HR-3: this session\'s GitHub login is ABlueAI. No PR work under it; hand the work to an ABlueAgent session.');
  let texts = [...(hit.text || [])];
  // A shell call's whole text is checked too (a push's is not GitHub text): it holds a heredoc body
  // inside `$(...)`, label names and PowerShell text after an escape, which the words lose.
  if (hit.shell && hit.action !== 'push') {
    texts.push(hit.shell.raw);
    if (hit.shell.raw.includes('`')) texts.push(psDecode(hit.shell.raw));
  }
  let head = null;
  if (hit.action === 'push') {
    if (hit.mcpPush) {
      checkAdded(hit.added || [], notices);
    } else {
      if (hit.unplaced) refuse('the gate can\'t tell which directory or commits this push sends (more than one directory change, a variable path, one it can\'t follow exactly, `source`, --git-dir, or an unusual refspec). Push the checked-out branch from its own directory: `cd <dir> && git push origin <branch>`.');
      const branch = env.facts.branch(hit.dir);
      head = env.facts.head(hit.dir, hit.src);
      const pushed = env.facts.pushedText(hit.dir, head);
      texts = [...texts, pushed.messages, branch, hit.dst || ''];
      checkAdded(pushed.added, notices);
      hit.target = hit.target || (hit.dst && hit.dst !== 'HEAD' ? hit.dst : branch);
    }
  }
  if (hit.action === 'pr-ready') head = env.facts.head(hit.dir || env.cwd);
  checkText(texts, notices, hit.action === 'comment' && hit.posting === true);
  if (hit.action !== 'push') checkReadyClaim(hit, texts, env);
  if (hit.action !== 'write') {
    let target = hit.target;
    if (hit.action === 'pr-create' && !target) target = env.facts.branch(hit.dir || env.cwd);
    const n = checkAck(hit.action, target, env, head); if (n) notices.push(n);
  }
  if (hit.notPlain && hit.relBody) refuse('a body file is named relative to the folder, and this call runs more than one command or moves the folder, so the gate can\'t be sure which folder gh opens it from. Name the body file by its full path, or post it in a call of its own (at most one `cd <path> &&` before it).');
  if (hit.notPlain && hit.action === 'push' && !hit.absDir && !hit.mcpPush) refuse(NOT_PLAIN('push'));
}
// A push or commit in a call that isn't plain (plainCall), refused at the end of its checks.
const NOT_PLAIN = (what) => `the gate can't be sure which folder this ${what} runs in: the call runs more than one command or moves the folder. Run it in a call of its own, at most one \`cd <path> &&\` before it, or name the repository's folder with \`git -C <full path>\`.`;

function classify(input, env) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (typeof ti.command !== 'string') refuse(`the ${tool} call has no command string.`);
    const hits = classifyShell(ti.command, tool === 'PowerShell' ? 'ps' : 'bash', env.cwd);
    // A move written after a write can run before it (a loop runs the write again, a function
    // is called later), so the folder is judged on every move in the call (review run 20).
    // Marked here, refused at the end of each hit's checks (decideHit), so a refusal with a more
    // specific reason (the login, GH_REPO, unreadable text, the handle) still comes first.
    if (!plainCall()) {
      for (const h of hits) {
        h.notPlain = true; h.relBody = ROOT_MOVES.relBody;
        if (h.ghDir) h.dirUnknown = true;
      }
    }
    return hits;
  }
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = ti.file_path || ti.notebook_path;
    if (typeof p !== 'string') refuse(`the ${tool} call has no file path.`);
    const rel = path.relative(env.projectDir, path.resolve(env.cwd, p)).split(path.sep).join('/');
    if (rel.toLowerCase().startsWith(STATE_DIR + '/') && !/\/ack-[^/]+\.md$/.test(rel)) refuse(`only ack files may be written in ${STATE_DIR}/; the gate keeps its own state there.`);
    const g = rel.startsWith('..') ? null : fileGroup(rel);
    return g ? [{ action: g, files: [rel] }] : [];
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
// The gate's own GitHub calls (login, PR facts) can get the rate-limit reply too: that stops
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
  // A failed call's error text can hold file contents (`git grep`, `git show` of this repo's own
  // rules), so there only gh's own error shape counts: "gh: ... (HTTP 403)" or an API error body
  // with "message" and "status": "403". stdout also carries text anyone can write (comment bodies
  // read with `gh api --jq`, commit messages from `git log`), so it counts only when every line in
  // it is gh's error shape: the API error body, gh's own error line (with 2>&1), or both, and
  // nothing else (rework run 1, PR #676). A real reply mixed with other output on stdout is left to
  // stderr and to PostToolUseFailure's error text, since gh exits non-zero on it.
  const lines = (t) => String(t || '').split('\n');
  const anyShape = RATE_LIMIT_LINE;
  // A failed shell call's error text: a line that starts with gh api's "gh: ... (HTTP 403)",
  // starts with go-gh's "HTTP 403: ..." (gh pr, gh issue; after an optional "<words> failed: "), or
  // is a whole API error body (silent-failure-hunter, rework run 1). Each must start its line, so a
  // grep hit ("path:line: ...") or a quote in printed text never counts (pr-reviewer, rework run
  // 2). An MCP tool's error is GitHub's answer, so there any line counts (the URL shape included).
  const ghLine = (l) => /^gh: .*\(HTTP (403|429)\)$/.test(l);
  const errorBody = (l) => {
    try {
      const o = JSON.parse(l);
      return !!o && typeof o === 'object' && typeof o.message === 'string' && /^(403|429)$/.test(String(o.status));
    } catch { return false; }
  };
  const failShape = (l) => RATE_LIMIT.test(l) && (/^gh: .*\(HTTP (403|429)\)/.test(l)
    || /^(?:[A-Za-z][\w -]* failed: )?HTTP (403|429): /.test(l) || errorBody(l.trim()));
  const onlyGhError = (t) => {
    const ls = lines(t).map((l) => l.trim()).filter(Boolean);
    return ls.length > 0 && ls.every((l) => ghLine(l) || errorBody(l)) && ls.some((l) => RATE_LIMIT.test(l));
  };
  let hitLine = lines(input.error).some(/^mcp__/.test(tool) ? anyShape : failShape);
  if (resp && typeof resp === 'object' && (typeof resp.stderr === 'string' || typeof resp.stdout === 'string')) {
    hitLine = hitLine || lines(resp.stderr).some(anyShape) || onlyGhError(resp.stdout);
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
  // systemMessage reaches the user only; additionalContext reaches the agent (verified in a cloud
  // session on 2026-12-12: a PreToolUse hook's additionalContext came back as "hook additional
  // context", its systemMessage did not), so a notice that asks the agent to act is seen by it.
  if (res.notices.length) {
    const msg = res.notices.join(' ');
    process.stdout.write(JSON.stringify({ systemMessage: msg, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg } }));
  }
}

if (require.main === module) main();

module.exports = {
  decide, postCheck, realFacts, loginFailure, classify, classifyShell, classifyGhApi, classifyMcp, fileGroup, checkText, ackKey, sessionDir,
  prFactsFrom, reviewedHeadDate, firstPositional, APP_TOKEN,
  HANDLE, SECRET_PATTERNS, READY_CLAIM, STATE_DIR, LANE_SENTENCE,
};
