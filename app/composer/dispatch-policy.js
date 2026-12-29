'use strict';

// S77: the dispatch server's checks that need no pane, no clock and no I/O (docs/COMPOSER-V1.md
// "V3", "V4"). Each returns null when the call may go on, or { code, reason } naming the refusal
// (a code from contracts.js REFUSAL_CODES). The dispatch core (dispatch-server.js) runs them in the
// main process, before anything happens; nothing here starts, types or reads anything.
//
//   modelRule(lane, approvals)        Haiku and Fable refused; unknown models refused; Opus 5.5 at
//                                      max asks Blue first
//   tierGate(lane, ctx)               Tier 1 starts; Tier 2 waits for "start"; Tier 3 for the phrase
//   injectionGuard(tier, ctx)         a turn whose newest input came from a worker, a receipt or a
//                                      web page can't start or raise anything above Tier 1
//   laneCheck(lanes)                  no two lanes write the same file unless one waits for the other
//   runtimeLaneConflict(lane, running) a lane can't start while a running lane writes its files
//   agentCap(running)                 at most 3 agents at once per task
//   codexLane(lane)                   a Codex lane is the read-only review lane (S83): no files,
//                                      effort low, medium or high
//   sensitivePathTier(lane)           a lane declaring a sensitive path must be Tier 3
//   writeCheck(lane, file)            a worker's write: sensitive paths for Tier 1 and 2, and
//                                      anything outside the lane's declared files, stop the lane
//   workerDenyRules(tier)             the deny rules a worker's settings carry (S79's phrase-file
//                                      rules for every tier; sensitive paths for Tier 1 and 2)
//   workerCommandRules(lane)          S80 part 2c (g): the commands a worker never runs (merge, push
//                                      to main, force-push, reviews; every tier) and Tier 1 builds'
//                                      fixed list it runs without asking

const { sliceWhole } = require('../slice-whole');
const { REFUSAL_CODES } = require('./contracts');
const { PHRASE_DENY_RULES } = require('./safe-phrase');

const AGENT_CAP = 3; // docs/COMPOSER-V1.md "Fan-out": at most 3 agents at once per task

function refuse(code, reason) {
  if (!(code in REFUSAL_CODES)) throw new Error(`dispatch-policy: unknown refusal code ${code}`);
  return { code, reason: sliceWhole(String(reason || REFUSAL_CODES[code]), 300) };
}

// ---------------------------------------------------------------------------------------------
// The model rule (AGENTS.md "Who does what"; docs/COMPOSER-V1.md "What is already decided").
// An allowlist, so a model nobody has judged is refused rather than let through.

const CLAUDE_MODELS = /^(opus|sonnet)-5\.5$/;
const CODEX_MODELS = /^gpt-[0-9][a-z0-9.-]*$/;
const REFUSED_FAMILIES = /(^|[^a-z])(haiku|fable)([^a-z]|$)/;

function modelRule(lane, approvals) {
  const model = String(lane && lane.model || '');
  if (REFUSED_FAMILIES.test(model)) return refuse('model_not_allowed', `${model}: Haiku and Fable are refused by the model rule`);
  const allowed = lane.provider === 'codex' ? CODEX_MODELS : CLAUDE_MODELS;
  if (!allowed.test(model)) return refuse('model_not_allowed', `${model} is not a model the model rule allows for ${lane.provider}`);
  if (/^opus-/.test(model) && lane.effort === 'max' && !(approvals && approvals.max === true)) {
    return refuse('model_needs_ask', `${model} at max effort: Blue is asked first`);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Tiers (A2). ctx: { approvals: { start: bool }, phraseGate: fn|undefined }.
// "start" is Blue's word, recorded by the app's own UI (never by a dispatch tool). The safe phrase
// is S79's: until it exists, Tier 3 is refused with phrase_check_unavailable.

function tierGate(lane, ctx) {
  const c = ctx || {};
  if (lane.tier === 1) return null;
  if (lane.tier === 2) {
    return c.approvals && c.approvals.start === true ? null : refuse('tier_needs_start', `lane ${lane.lane_id} is Tier 2: waits for Blue to say "start"`);
  }
  if (lane.tier === 3) {
    if (typeof c.phraseGate !== 'function') return refuse('phrase_check_unavailable', 'Tier 3 is refused until the safe-phrase check (S79) exists');
    let ok;
    try { ok = c.phraseGate(); } catch (e) { return refuse('phrase_check_unavailable', `the safe-phrase check failed: ${e && e.message ? e.message : String(e)}`); }
    if (ok === 'unavailable') return refuse('phrase_check_unavailable');
    // S79: a check that can't run names why (safeStorage unavailable, a hash that won't decrypt, is
    // missing or changed outside Mako).
    if (ok && typeof ok === 'object' && typeof ok.unavailable === 'string') return refuse('phrase_check_unavailable', `the safe-phrase check can't run: ${ok.unavailable}`);
    return ok === true ? null : refuse('tier_needs_phrase', `lane ${lane.lane_id} is Tier 3: waits for the safe phrase`);
  }
  return refuse('invalid_arguments', `unknown tier ${lane.tier}`);
}

// ---------------------------------------------------------------------------------------------
// The injection guard (re-scout item 5). ctx.tainted: the newest input in the Composer's turn came
// from a worker, a receipt or a web page. ctx.approvedSinceTaint: Blue approved this very action
// after that input arrived. Anything above Tier 1 then waits for Blue.

function injectionGuard(tier, ctx) {
  const c = ctx || {};
  if (tier <= 1) return null;
  if (c.tainted !== false && c.approvedSinceTaint !== true) {
    return refuse('runtime_mode_escalation_denied', `the newest input came from ${c.taintSource || 'an unknown source'}; Tier ${tier} waits for Blue`);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Paths. Compared case-insensitively with forward slashes and no "./" segments (Windows first:
// NTFS is case-insensitive, so "App/Main.js" and "app/main.js" are one file).

function normPath(p) {
  return String(p).replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.').join('/').toLowerCase();
}

// The sensitive paths (docs/COMPOSER-V1.md "Enforced, not just declared"; AGENTS.md "Sensitive
// areas"). One list, from which both the write check and the workers' deny rules are built.
//   SENSITIVE_DIRS   a folder name at any depth: anything under it
//   SENSITIVE_PREFIXES  a folder from the repository root: anything under it
//   SENSITIVE_FILES  a whole path from the repository root
//   SENSITIVE_NAMES  a file name anywhere: [regex for the check, deny-rule globs for Claude Code]
const SENSITIVE_DIRS = ['.github', '.claude', '.codex', '.git', '.husky', '.vscode', 'agent-roles', '.ssh', '.aws', '.azure', '.gnupg'];
const SENSITIVE_PREFIXES = [
  'app/composer/', // the dispatch server, its contracts, adapters, event log and restart gate
  'app/pane-status/', // the pane-status pipe and its hooks
];
const SENSITIVE_FILES = [
  // credentials and keys
  'app/main.js', 'app/preload.js', 'app/pty-env.js', 'app/agent-git-env.js', 'app/gemini-key-ipc.js',
  // process control and launch authority
  'app/process-tree.js', 'app/helper-programs.js', 'app/pty-start-authority.js', 'app/launchers.js',
  'app/launcher-authz.js', 'app/launcher-ipc.js', 'app/authority-level.js', 'app/role-fence-policy.js',
  // IPC and URL policy
  'app/trusted-ipc-sender.js', 'app/open-external-ipc.js', 'app/quick-links-policy.js', 'app/nav-guard.js',
  'app/media-permission-policy.js',
  // dependencies (the pin-and-scan rule) and install scripts
  'app/package.json', 'app/package-lock.json', 'package.json', 'package-lock.json',
];
const SENSITIVE_NAMES = [
  [/^(agents|claude|claude\.local)\.md$/, ['**/AGENTS.md', '**/CLAUDE.md', '**/CLAUDE.local.md']], // agent instructions, at any depth
  [/^\.mcp\.json$/, ['**/.mcp.json']],
  [/^\.env(\..*)?$/, ['**/.env', '**/.env.*']],
  [/\.(pem|key|pfx|p12|jks|keystore|ppk|kdbx)$/, ['**/*.pem', '**/*.key', '**/*.pfx', '**/*.p12', '**/*.jks', '**/*.keystore', '**/*.ppk', '**/*.kdbx']],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, ['**/id_rsa*', '**/id_dsa*', '**/id_ecdsa*', '**/id_ed25519*']],
  [/^(credentials|secrets?|tokens?)(\.[a-z0-9]+)?$/, ['**/credentials', '**/credentials.*', '**/secret', '**/secret.*', '**/secrets', '**/secrets.*', '**/token', '**/token.*', '**/tokens', '**/tokens.*']],
  [/^\.(npmrc|pypirc|netrc|git-credentials)$/, ['**/.npmrc', '**/.pypirc', '**/.netrc', '**/.git-credentials']],
];
// An NTFS 8.3 short name ("GITHUB~1") can name a sensitive folder under another spelling, so a
// segment that looks like one is treated as sensitive (not verified whether 8.3 names are on for
// Blue's volumes; refusing them costs nothing). Check-only: it has no deny rule, because Claude
// Code's glob syntax for "~ then a digit" is not verified; the write check (PreToolUse) covers it.
const SHORT_NAME = /~\d/;

function isSensitivePath(p) {
  const n = normPath(p);
  const parts = n.split('/');
  if (parts.some((s) => SHORT_NAME.test(s))) return true;
  if (parts.slice(0, -1).some((s) => SENSITIVE_DIRS.includes(s)) || SENSITIVE_DIRS.includes(parts[parts.length - 1])) return true;
  if (SENSITIVE_PREFIXES.some((d) => n.startsWith(d) || n === d.slice(0, -1))) return true;
  if (SENSITIVE_FILES.includes(n)) return true;
  const name = parts[parts.length - 1];
  return SENSITIVE_NAMES.some(([re]) => re.test(name));
}

function sensitivePathTier(lane) {
  if (lane.tier === 3) return null;
  const hit = (lane.files || []).find(isSensitivePath);
  return hit ? refuse('launcher_guard_denied', `${hit} is a sensitive path: only a Tier 3 lane may write it`) : null;
}

// ---------------------------------------------------------------------------------------------
// The lane check (V3): no two lanes write the same files unless one runs after the other.

function laneCheck(lanes) {
  const list = Array.isArray(lanes) ? lanes : [];
  const byId = new Map(list.map((l) => [l.lane_id, l]));
  // waitsFor(a, b): a waits (directly or through others) for b
  const waitsFor = (a, b, seen = new Set()) => {
    if (seen.has(a)) return false;
    seen.add(a);
    const l = byId.get(a);
    return !!l && (l.after || []).some((x) => x === b || waitsFor(x, b, seen));
  };
  const conflicts = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]; const b = list[j];
      if (waitsFor(a.lane_id, b.lane_id) || waitsFor(b.lane_id, a.lane_id)) continue;
      const bFiles = new Set((b.files || []).map(normPath));
      const shared = [...new Set((a.files || []).filter((f) => bFiles.has(normPath(f))))];
      if (shared.length) conflicts.push({ lanes: [a.lane_id, b.lane_id], files: shared.slice(0, 50) });
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

// Problems in the plan itself that make it unusable: duplicate lane ids, an "after" naming no lane
// or itself, or a cycle.
function planShape(lanes) {
  const ids = new Set();
  for (const l of lanes) {
    if (ids.has(l.lane_id)) return refuse('invalid_arguments', `lane id ${l.lane_id} is used twice`);
    ids.add(l.lane_id);
  }
  for (const l of lanes) {
    for (const a of l.after || []) {
      if (!ids.has(a) || a === l.lane_id) return refuse('invalid_arguments', `lane ${l.lane_id} waits for ${a}, which is not another lane in this plan`);
    }
  }
  const state = new Map();
  const byId = new Map(lanes.map((l) => [l.lane_id, l]));
  const visit = (id) => {
    if (state.get(id) === 'done') return false;
    if (state.get(id) === 'open') return true;
    state.set(id, 'open');
    const cyc = (byId.get(id).after || []).some(visit);
    state.set(id, 'done');
    return cyc;
  };
  if (lanes.some((l) => visit(l.lane_id))) return refuse('invalid_arguments', 'the lanes wait for each other in a cycle');
  return null;
}

// At start: a lane can't start while any running lane (any plan, same repo) writes one of its
// files, or while a lane it waits for hasn't finished.
function runtimeLaneConflict(lane, running, unfinishedAfter) {
  if (unfinishedAfter && unfinishedAfter.length) {
    return refuse('lane_conflict', `lane ${lane.lane_id} waits for ${unfinishedAfter.join(', ')} to finish`);
  }
  const mine = new Set((lane.files || []).map(normPath));
  for (const r of running || []) {
    const shared = (r.files || []).filter((f) => mine.has(normPath(f)));
    if (shared.length) return refuse('lane_conflict', `lane ${r.lane_id} is running and writes ${shared.slice(0, 3).join(', ')}`);
  }
  return null;
}

// S83 (V6): in v1 a Codex lane is the read-only review lane. It declares no files (its sandbox is
// read-only and its receipt must list none), and its effort is one Codex takes (low, medium, high).
const CODEX_LANE_EFFORTS = ['low', 'medium', 'high'];
function codexLane(lane) {
  if (!lane || lane.provider !== 'codex') return null;
  if ((lane.files || []).length > 0) return refuse('invalid_arguments', `lane ${lane.lane_id} is a Codex review lane, which is read-only: it declares no files`);
  if (!CODEX_LANE_EFFORTS.includes(lane.effort)) return refuse('invalid_arguments', `lane ${lane.lane_id} is a Codex review lane: its effort is ${CODEX_LANE_EFFORTS.join(', ')}, not ${lane.effort}`);
  return null;
}

function agentCap(runningInTask) {
  return runningInTask >= AGENT_CAP ? refuse('agent_cap_reached', `the task already has ${runningInTask} agents running (at most ${AGENT_CAP})`) : null;
}

// A worker's write (reported by its PreToolUse hook). Sensitive paths are refused for Tier 1 and 2
// whatever the lane declared; any write outside the declared files stops the lane.
function writeCheck(lane, file) {
  const n = normPath(file);
  if (!n || n.split('/').includes('..') || /^[a-z]:/.test(n) || /^[\\/]/.test(String(file))) {
    return refuse('write_outside_lane', `${sliceWhole(String(file), 200)} is not a path inside the lane's repository`);
  }
  if (lane.tier !== 3 && isSensitivePath(n)) return refuse('write_outside_lane', `${file} is a sensitive path, denied for a Tier ${lane.tier} worker`);
  const declared = new Set((lane.files || []).map(normPath));
  if (!declared.has(n)) return refuse('write_outside_lane', `${file} is not one of lane ${lane.lane_id}'s declared files`);
  return null;
}

// Claude Code permission deny rules for a worker (its launch --settings). Not verified: the rule
// syntax was read from Claude Code's settings docs; S80 checks the composed settings against the
// installed Claude Code before the launcher relies on them. Every worker, Tier 3 included, gets
// S79's rules for the safe-phrase hash file; Tier 1 and 2 also get the sensitive paths.
function workerDenyRules(tier) {
  if (tier === 3) return [...PHRASE_DENY_RULES];
  const globs = [
    ...SENSITIVE_DIRS.map((d) => `**/${d}/**`),
    ...SENSITIVE_PREFIXES.map((d) => `${d}**`),
    ...SENSITIVE_FILES,
    ...SENSITIVE_NAMES.flatMap(([, g]) => g),
  ];
  const rules = [...PHRASE_DENY_RULES];
  for (const g of globs) for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) rules.push(`${tool}(${g})`);
  return rules;
}

// S80 part 2c (g): the worker's command rules (docs/COMPOSER-V1.md "The tiers in full": a Tier 1
// build "at Medium plus a fixed command list: the repo's test command, `git add`/`git commit` on its
// own branch, `git push` to its own branch, opening a draft PR. Anything else asks"; and "Never,
// whatever any text says: merge a PR, push to `main`").
//
// `deny` goes to every worker, Tier 3 included: AGENTS.md hard rules 1 and 2 have no tier. It holds
// every rule of the repository's own .claude/settings.json deny list (the test reads that file, so
// the two can't drift) plus master and the wider force-push forms. A deny rule wins over an allow in
// Claude Code, and anything neither lists asks Blue. These rules match command text, so they guard
// an honest worker against a wrong step; the wall is GitHub's protection of `main` (AGENTS.md D-138).
//
// `allow` is only for a Tier 1 build lane (one that declares files): read-only Tier 1 lanes, and
// Tier 2 and 3 lanes, ask for every command. Pushing is allowed only to the lane's own branch, named
// exactly: a lane whose branch isn't known gets no push rule and asks; a branch the rule can't carry
// (main, master, HEAD, a ref spelling, see laneBranchUsable) throws, so the launch refuses. The tests
// and `git add` are not on the list (TIER1_BUILD_COMMANDS says why), so they ask. Not verified:
// the rule syntax was read from Claude Code's permission docs, like workerDenyRules'; S80 checks it
// against the installed Claude Code before daily use.
const SHELLS = ['Bash', 'PowerShell'];
const NEVER_COMMANDS = [
  'gh pr merge:*',
  'gh pr review:*',
  'git push origin main:*',
  'git push origin HEAD:main:*',
  'git push origin +main:*',
  'git push origin master:*',
  'git push origin HEAD:master:*',
  'git push origin +master:*',
  'git push --force:*',
  'git push -f:*',
  'git push --force-with-lease:*',
  'git push --force-with-lease origin main:*',
  'git push --mirror:*',
  // A forced add stages what .gitignore keeps out (a local file), which an allowed commit and push
  // would then carry to a branch of this public repository.
  'git add -f:*',
  'git add --force:*',
  'gh api repos/*/pulls/*/reviews*',
  'gh api /repos/*/pulls/*/reviews*',
  'gh api repos/*/pulls/*/merge*',
  'gh api /repos/*/pulls/*/merge*',
  'gh api repos/*/merges*',
  'gh api /repos/*/merges*',
  'gh api repos/*/pulls/*/ccr/auto_merge*',
  'gh api /repos/*/pulls/*/ccr/auto_merge*',
];
const NEVER_TOOLS = ['mcp__github__merge_pull_request', 'mcp__github__enable_pr_auto_merge', 'mcp__github__pull_request_review_write'];
// The tests are not on it: `npm test` runs every *.test.js file, so a test the lane wrote is code
// the lane runs, and running it without asking would let that code do what the deny list refuses.
// `git add` is not on it either: a forced add has more spellings than its leading flag (`git add . -f`,
// `git add -A --force`), and a `git add:*` rule would allow them all, so staging asks. The deny rules
// above still refuse the leading-flag forms outright.
const TIER1_BUILD_COMMANDS = ['git commit:*', 'gh pr create --draft:*'];
// A branch name the push rule can carry: git's own name rules narrowed to plain characters, so no
// space, colon, star or quote can widen the rule, and never a default branch: no part of it may be
// main, master or HEAD, and it may not be spelled as a ref (refs/... or heads/...), which git reads
// as that ref (`git push origin refs/heads/main` pushes to main).
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const NOT_OWN_BRANCH = new Set(['main', 'master', 'head']);
const REF_SPELLING = /^(refs|heads)\//i;

function laneBranchUsable(branch) {
  return typeof branch === 'string' && BRANCH.test(branch) && !branch.includes('..') && !branch.includes('//')
    && !branch.endsWith('/') && !branch.endsWith('.') && !branch.endsWith('.lock') && !REF_SPELLING.test(branch)
    && !branch.split('/').some((part) => NOT_OWN_BRANCH.has(part.toLowerCase()));
}

function workerCommandRules(lane) {
  const l = lane || {};
  if (l.tier !== 1 && l.tier !== 2 && l.tier !== 3) throw new TypeError('workerCommandRules: the lane needs a tier of 1, 2 or 3');
  if (l.branch !== undefined && l.branch !== null && !laneBranchUsable(l.branch)) {
    throw new TypeError(`workerCommandRules: the lane's branch ${sliceWhole(JSON.stringify(String(l.branch)), 120)} is not one a push rule can name`);
  }
  const deny = [...NEVER_TOOLS];
  for (const shell of SHELLS) for (const c of NEVER_COMMANDS) deny.push(`${shell}(${c})`);
  const allow = [];
  if (l.tier === 1 && Array.isArray(l.files) && l.files.length > 0) {
    const cmds = [...TIER1_BUILD_COMMANDS];
    if (typeof l.branch === 'string') cmds.push(`git push origin ${l.branch}`, `git push -u origin ${l.branch}`);
    for (const shell of SHELLS) for (const c of cmds) allow.push(`${shell}(${c})`);
  }
  return { allow, deny };
}

module.exports = {
  AGENT_CAP,
  modelRule,
  tierGate,
  injectionGuard,
  normPath,
  isSensitivePath,
  sensitivePathTier,
  codexLane,
  CODEX_LANE_EFFORTS,
  laneCheck,
  planShape,
  runtimeLaneConflict,
  agentCap,
  writeCheck,
  workerDenyRules,
  workerCommandRules,
  laneBranchUsable,
  SENSITIVE_DIRS,
  SENSITIVE_PREFIXES,
  SENSITIVE_FILES,
  SENSITIVE_NAMES,
};
