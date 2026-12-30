'use strict';
// Composer v1 contracts (S75; docs/COMPOSER-V1.md "V2", "V3", "V4", "V5"; docs/COMPOSER-CONTRACTS.md).
//
// One source of truth for what the Composer's dispatch tools take and return, what a worker's
// receipt holds, which refusal codes exist, what one event-log record looks like and which six calls
// a provider adapter answers. The stand-in server (stand-in-server.js) and, later, the real dispatch
// server (S77) register these same schemas with the MCP SDK, so a tool can't drift from its contract.
//
// The schemas are zod 4 objects (the MCP TypeScript SDK's own schema library). Every object is
// strict: an unknown field is refused, never dropped, so a call can't smuggle a field a later check
// doesn't look at. Every free-text field has a size cap. toJsonSchema() gives the JSON Schema the
// SDK sends to the client.
//
// This file only defines shapes. It decides nothing about tiers, models, lanes or panes: those
// checks are S77's (the dispatch server) and S78's (receipts), and they return the refusal codes
// listed here.

const { sliceWhole } = require('../slice-whole');
const { z } = require('zod');
const heldWords = require('./held-words');

const CONTRACT_VERSION = 1;

// ---------------------------------------------------------------------------------------------
// Small building blocks

// Ids the app hands out (task, plan, lane, pane). Lower-case, no spaces or path characters.
const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'an id: a-z, 0-9, _ and -, at most 64 characters');
const IsoTime = z.iso.datetime({ offset: false });
// A Claude Code or Codex session id (S76): what `claude --resume` and `codex resume` take. Lower-case
// UUID only, so nothing but hex digits and hyphens can reach a command line.
const SessionId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'a lower-case UUID');
const Text = (max) => z.string().min(1).max(max);

// Text that S77 types into a pane (a brief and what goes with it): no control characters apart from
// tab and newline, so nothing in it can end a bracketed paste (ESC [ 2 0 1 ~), press Enter (CR) or
// send any other key. S77 still pastes it as a bracketed paste; this refuses it before then.
const TYPED_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
const typed = (schema) => schema.refine((t) => !TYPED_CONTROL.test(t),
  'no control characters (only tab and newline) in text typed into a pane');
const TypedText = (max) => typed(Text(max));

// A repository on the rail, by name ("AgentCommandCenter", "My Project"). Unknown names are refused by
// S77 (unknown_repo); the schema only checks the shape: spaces inside it only, as build-mode-store.js.
// The length stands apart, so the tool's schema, which a model reads, holds no look-ahead.
const RepoName = z.string().max(100).regex(/^[A-Za-z0-9_.-](?:[A-Za-z0-9_. -]*[A-Za-z0-9_.-])?$/, 'a repository name: letters, digits, _ . - and spaces inside it')
  .refine((n) => n !== '.' && n !== '..', 'a repository name, not "." or ".."');

// S80 part 3: GitHub's own name of a repository ('owner/name'; RepoName is the rail's), and a branch as
// Mako names one. Both go into a web address, so only plain characters.
const GithubRepo = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/, 'a repository as GitHub names it');
const GitBranch = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*$/, 'a branch name in plain characters');

// A path inside the lane's repository: relative, no drive letter or other colon (Windows alternate
// data streams), no "..", no segment ending in a dot or a space (Windows trims those, so ".. " can
// act as ".."), no control characters. Both slash directions are allowed (Windows first).
// This is a shape check only: S77 must still resolve each path against the lane's worktree, check
// it stays inside, and apply the sensitive-path deny rules (docs/COMPOSER-CONTRACTS.md).
const RepoPath = z.string().min(1).max(260).refine((p) => {
  if (/[\u0000-\u001F\u007F]/.test(p) || p.includes(':')) return false;
  if (/^[\\/]/.test(p)) return false;
  return p.split(/[\\/]/).every((part) => part === '.' || !(part === '..' || /[. ]$/.test(part)));
}, 'a relative path inside the repository, without "..", a colon, or a segment ending in a dot or space');

const TIERS = [1, 2, 3];
const Tier = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const PROVIDERS = ['claude', 'codex'];
const Provider = z.enum(PROVIDERS);

// The model as the app names it. The model rule (Haiku and Fable refused, Opus 5.5 max asks) is a
// check in S77 that answers model_not_allowed or model_needs_ask; the schema only checks the shape,
// so a refused model reaches that check and gets its named refusal instead of a schema error.
const Model = z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/, 'a model id such as "opus-5.5"');
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const Effort = z.enum(EFFORTS);

// AGENTS.md "Certainty labels" (V4b): passed on as the worker gave them, never upgraded.
const CERTAINTY_LABELS = ['verified', 'builders_reading', 'not_verified'];
const Certainty = z.enum(CERTAINTY_LABELS);

// What a pane is doing, as the pane-status hooks and the app see it (V7, V10, V5).
const PANE_STATES = [
  'starting', // the app started it and no hook has reported yet
  'working',
  'needs_you', // waiting on Blue: a permission prompt or a question
  'turn_ended',
  'paused', // Pause all, or the task's own Pause
  'stalled', // no output for 20 minutes, or the same step failing 5 times (V7)
  'waiting_for_reset', // a usage limit; reset_at says when (V7)
  'gone', // the pane or its process is no longer there
];
const PaneState = z.enum(PANE_STATES);

// ---------------------------------------------------------------------------------------------
// Refusal codes (V4: "returns T3 Code-style refusal codes"). Closed list: a check that refuses
// must use one of these, so the brain tab can show a fixed message for each.

const REFUSAL_CODES = {
  invalid_arguments: 'The call did not match its schema.',
  unknown_repo: 'The repository is not on the rail.',
  unknown_pane: 'No pane with that id belongs to this Composer.',
  // Issue #851: the pane is still open, but typing into it failed (never reported as a missing pane). Not the event log's
  // write_failed problem kind (event-log.js), which is a failed log append.
  pty_write_failed: 'Mako could not type into the pane, which has not been seen to close; whether any of it reached the pane is not known.',
  unknown_plan: 'No plan or lane with that id.',
  thread_not_sendable: 'The pane is waiting on Blue; nothing is typed into it.',
  submit_not_confirmed: 'The brief was pasted but its submit was not confirmed after the retries.',
  runtime_mode_escalation_denied: 'The newest input in this turn came from a worker, a receipt or a web page, so nothing above Tier 1 starts without Blue.',
  tier_needs_start: 'Tier 2: waits for Blue to say "start".',
  tier_needs_phrase: 'Tier 3: waits for the safe phrase.',
  phrase_check_unavailable: 'Tier 3 is refused until the safe-phrase check exists and works.',
  model_not_allowed: 'The model rule refuses this model (Haiku or Fable).',
  model_needs_ask: 'Opus 5.5 at max effort: Blue is asked first.',
  lane_conflict: 'Two lanes would write the same files; they must run one after another.',
  agent_cap_reached: 'The task already has 3 agents running.',
  paused: 'Pause all is on: nothing new starts.',
  launcher_guard_denied: 'The launcher refused (authority level, worktree, fence or environment scrub).',
  write_outside_lane: 'The lane wrote outside its declared files and was stopped.',
  receipt_unreadable: 'The receipt did not fit its schema or its size cap.',
  // S93: LLM Guard's secret masking couldn't run on a brief, so nothing was sent (never sent unmasked).
  llm_guard_refused: 'LLM Guard could not check or mask this text, so it was not passed on.',
  // S78 (V3a): a failed lane gets one new brief; after a second failure it gets none.
  rebrief_limit_reached: 'The lane failed twice: it gets no third brief; Blue decides what happens next.',
  receipt_pending: 'The lane\'s last turn has just ended and its receipt is not in yet: it is counted before another brief goes in.',
  // S92: trusted and untrusted data tags (trust-labels.js, a FIDES port).
  untrusted_needs_blue: 'Untrusted text (a worker, a receipt, a web page or GitHub) shaped this call, so it waits for Blue to approve it.',
  trust_label_error: 'A trust label could not be read or made, so the call was stopped, never passed as trusted.',
  not_built: 'The stand-in server does not do this; the real dispatch server (S77) will.',
  // S95: the repository's build mode (off, steady, full tilt; app/build-mode.js).
  build_mode_limit: 'The repository\'s build mode does not allow this: too many lanes, a build-ahead too deep, or a bundle it does not allow.',
  build_mode_unreadable: 'The repository\'s build mode could not be read, so no new lane starts.',
  // S80 part 3 (brief-approval.js): Blue's "start" for a brief names the text he was shown.
  brief_changed: 'The brief that waits is not the one that was shown; Blue reads the new one and approves that.',
  // S83 (V6): `codex exec` takes its brief when it starts and ends by itself.
  lane_runs_once: 'A Codex review lane takes its brief from the plan card when it starts and runs once; nothing is typed into it.',
  // S97 (held-words.js): a worker's words are held back from the Composer.
  facts_unreadable: 'The worker\'s report did not fit its fixed facts, so the lane is held for Blue and its words were not passed on.',
  words_not_stored: 'The worker\'s words could not be stored, so the lane is held for Blue and the words were not passed on.',
  lane_held: 'The lane is held for Blue after a report Mako could not check; he releases it on the card.',
};
const RefusalCode = z.enum(Object.keys(REFUSAL_CODES));
const Refusal = z.strictObject({
  code: RefusalCode,
  message: Text(500),
});

// ---------------------------------------------------------------------------------------------
// The plan card (V3)

const MAX_LANES = 8; // lanes run at most 3 at a time (the agent count, S77); more can queue
const MAX_FILES_PER_LANE = 50;
const MAX_ASSUMPTIONS = 10; // the plan card's assumptions list (S80, D-161)

const Lane = z.strictObject({
  lane_id: Id,
  does: Text(300), // what the lane does, one line
  provider: Provider,
  model: Model,
  effort: Effort,
  model_reason: Text(200), // the one-line reason for the model and effort
  files: z.array(RepoPath).max(MAX_FILES_PER_LANE), // files it writes (lane check); none for a read-only lane
  check: Text(300), // how it is checked
  tier: Tier,
  context: Text(600), // what context the lane gets
  after: z.array(Id).max(MAX_LANES).optional(), // lanes it waits for (lane check: shared files)
  // S95: how many levels this lane builds ahead on unmerged work (AGENTS.md "Build ahead"), and the
  // issues it bundles. The build mode decides how far each may go (build_mode_limit at start);
  // the schema only caps the shape, so a value over the mode's limit gets its named refusal.
  build_ahead_depth: z.number().int().min(0).max(9).optional(),
  issues: z.array(z.number().int().min(1).max(9999999)).max(20).optional(),
});

const ProposePlanInput = z.strictObject({
  task_id: Id,
  title: Text(200),
  repo: RepoName,
  lanes: z.array(Lane).min(1).max(MAX_LANES),
  why: Text(1000).optional(), // the split's reason, shown by "Why?"
  // S80 (D-161): what the plan takes for granted, one line each, shown on the plan card. Optional,
  // so a plan with none is still valid; the card then says "No assumptions given".
  assumptions: z.array(Text(300)).max(MAX_ASSUMPTIONS).optional(),
});

const LaneConflict = z.strictObject({
  lanes: z.array(Id).min(2).max(MAX_LANES),
  files: z.array(RepoPath).min(1).max(MAX_FILES_PER_LANE),
});

const ProposePlanOutput = z.strictObject({
  plan_id: Id,
  task_id: Id,
  state: z.literal('proposed'), // the card waits for Blue's Edit, start or start all
  lane_check: z.strictObject({
    ok: z.boolean(),
    conflicts: z.array(LaneConflict).max(MAX_LANES * MAX_LANES),
  }),
  agent_count: z.number().int().min(1).max(MAX_LANES),
});

// ---------------------------------------------------------------------------------------------
// The other seven tools

const StartPaneInput = z.strictObject({ plan_id: Id, lane_id: Id });
const StartPaneOutput = z.strictObject({
  pane_id: Id,
  lane_id: Id,
  state: PaneState,
  model: Model,
  effort: Effort,
  tier: Tier,
});

// V3 "Briefs": 200 to 600 characters, 1 to 3 done checks, a capped slice of Blue's words and the
// evidence. A worker never gets the whole conversation.
const BRIEF_MIN = 200;
const BRIEF_MAX = 600;
const SendBriefInput = z.strictObject({
  pane_id: Id,
  brief: typed(z.string().min(BRIEF_MIN).max(BRIEF_MAX)),
  done_checks: z.array(TypedText(200)).min(1).max(3),
  blue_words: TypedText(1000).optional(),
  evidence: TypedText(2000).optional(),
});
const SendBriefOutput = z.strictObject({
  pane_id: Id,
  delivery: z.enum(['delivered', 'queued_waiting_on_you']),
});

const PaneStatus = z.strictObject({
  pane_id: Id,
  state: PaneState,
  since: IsoTime,
  model: Model,
  effort: Effort,
  tier: Tier,
  reset_at: IsoTime.optional(), // with waiting_for_reset
  reason: Text(300).optional(), // why stalled, gone or needs_you
});
const ReadStatusInput = z.strictObject({ pane_id: Id });
const ReadStatusOutput = PaneStatus;

const WAIT_MAX_SECONDS = 3600;
const WaitInput = z.strictObject({
  pane_ids: z.array(Id).min(1).max(MAX_LANES),
  timeout_seconds: z.number().int().min(1).max(WAIT_MAX_SECONDS),
});
const WaitOutput = z.strictObject({
  timed_out: z.boolean(),
  statuses: z.array(PaneStatus).max(MAX_LANES),
});

// Interrupt is Esc, never a kill (V4). Ending a process is never a Composer tool.
const InterruptInput = z.strictObject({ pane_id: Id });
const InterruptOutput = z.strictObject({ pane_id: Id, sent: z.literal('esc') });

const PauseAllInput = z.strictObject({});
const PauseAllOutput = z.strictObject({ paused: z.literal(true), since: IsoTime });

// ---------------------------------------------------------------------------------------------
// Receipts (V4a, V4b)

// The Stop hook's last_assistant_message is size-capped before it is read at all; a bigger one is
// "receipt unreadable" (V4a). 16 KiB is a placeholder until real lanes are measured.
const RECEIPT_MAX_BYTES = 16 * 1024;
const MAX_RECEIPT_ITEMS = 50;

const Receipt = z.strictObject({
  v: z.literal(CONTRACT_VERSION),
  outcome: z.enum(['done', 'failed']),
  // V14 item 2: what the worker read at its start: "slim" (the brief and the pack) or "fallback" (the
  // full files, because scripts/brain.js failed). Any other value is refused. A receipt without it
  // didn't say, and is never counted as slim. receipt-store.js sets "fallback" itself when the
  // receipt hook saw a brief or pack call fail, even if a later call worked.
  brain: z.enum(heldWords.BRAIN_READS).optional(),
  files_changed: z.array(RepoPath).max(200),
  tests: z.array(z.strictObject({
    command: Text(300),
    result: z.enum(['pass', 'fail', 'not_run']),
    summary: Text(300).optional(),
  })).max(MAX_RECEIPT_ITEMS),
  open_questions: z.array(Text(500)).max(MAX_RECEIPT_ITEMS),
  claims: z.array(z.strictObject({
    text: Text(500),
    certainty: Certainty,
  })).max(MAX_RECEIPT_ITEMS),
  // S80 part 3 (lane-pr-comment.js): what the app posts on the lane's own PR. A finding marked
  // `security` goes out as its title and severity only; no field names a PR.
  pr_comment: z.strictObject({
    text: Text(6000).optional(),
    findings: z.array(z.strictObject({
      title: Text(200).refine((t) => !/[\r\n]/.test(t), 'a title is one line'),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      security: z.boolean(),
      detail: Text(2000).optional(),
    })).max(30).optional(),
  }).refine((c) => c.text !== undefined || (c.findings !== undefined && c.findings.length > 0), 'a comment has text or findings').optional(),
});

const ReadReceiptInput = z.strictObject({ pane_id: Id });
// A receipt is present exactly when the state is "ok", and a reason exactly when it is "unreadable"
// (so Blue always sees why). Shared by read_receipt's answer and the event log's receipt record.
const receiptConsistent = (schema) => schema
  .refine((r) => (r.receipt_state === 'ok') === (r.receipt !== undefined),
    'a receipt is present exactly when receipt_state is "ok"')
  .refine((r) => (r.receipt_state === 'unreadable') === (r.reason !== undefined),
    'a reason is present exactly when receipt_state is "unreadable"');
// S91 (V4c): the receipt's files changed and tests run against git and CI, checked before Mako sees
// the receipt (claim-check.js compareReceipt). Only on an "ok" receipt; "not_checked" names why.
const CLAIM_CHECK_STATES = ['match', 'mismatch', 'not_checked'];
const ClaimCheck = z.strictObject({
  state: z.enum(CLAIM_CHECK_STATES),
  mismatches: z.array(z.strictObject({
    kind: z.enum(['file_not_in_git', 'file_not_in_receipt', 'ci_failed']),
    detail: Text(300),
  })).max(400),
  not_checked: z.array(Text(300)).max(10),
}).refine((c) => (c.state === 'mismatch') === (c.mismatches.length > 0), 'a claim check is "mismatch" exactly when it lists a mismatch')
  .refine((c) => c.state !== 'not_checked' || c.not_checked.length > 0, 'a "not_checked" claim check names why')
  .refine((c) => c.state !== 'match' || c.not_checked.length === 0, 'a "match" claim check has nothing left unchecked');
// The adapter's receipt answer, as the app reads it (the lane watch, the claim check, the event log
// and Blue's card). S97: it never reaches the Composer; read_receipt answers ReadReceiptOutput below.
const ReceiptAnswer = receiptConsistent(z.strictObject({
  pane_id: Id,
  receipt_state: z.enum(['ok', 'unreadable', 'none']),
  receipt: Receipt.optional(), // only when receipt_state is "ok"
  reason: Text(300).optional(), // only when it is unreadable: why
  claim_check: ClaimCheck.optional(), // S91: only with a receipt, when the app's claim check is wired
})).refine((r) => r.claim_check === undefined || r.receipt_state === 'ok', 'a claim check comes only with a receipt');

// S97 (held-words.js): what read_receipt gives the Composer. Only fixed facts (OpenAPPA's rule:
// yes or no, whole numbers within set limits, closed choices), never a worker's words; the words
// are held behind a stored reference (FIDES's hide-by-default) that only Blue opens on the card.
// The shapes are held-words.js's own, so the contract and the check can't drift apart.
const factsSchema = (shape) => z.strictObject(Object.fromEntries(Object.entries(shape).map(([k, spec]) => [k,
  spec.type === 'boolean' ? z.boolean()
    : spec.type === 'int' ? z.number().int().min(spec.min).max(spec.max)
      : z.enum(spec.of)])));
const HeldRef = z.strictObject({
  type: z.literal('variable_reference'),
  variable_id: z.string().regex(/^var_[0-9a-f]{16}$/),
  security_label: z.strictObject({
    integrity: z.literal('untrusted'),
    confidentiality: z.enum(['public', 'private', 'user_identity']),
    metadata: z.strictObject({ source: z.enum(heldWords.WORD_SOURCES) }),
  }),
  source: z.enum(heldWords.WORD_SOURCES),
});
const ReadReceiptOutput = z.strictObject({
  pane_id: Id,
  receipt_state: z.enum(['ok', 'unreadable', 'none']),
  facts: factsSchema(heldWords.RECEIPT_FACTS),
  codex_findings: factsSchema(heldWords.CODEX_FINDING_FACTS).optional(), // S83's review lane only
  words: HeldRef.optional(), // the held words, when there were any
}).refine((r) => r.facts.receipt_state === r.receipt_state, 'the facts name the same receipt state');

// How a worker writes its receipt: the last fenced block of its final message, fenced as
// ```mako-receipt ... ``` and holding one JSON object. parseReceiptMessage() reads it.
const RECEIPT_FENCE = 'mako-receipt';
const FENCE_RE = /```mako-receipt[ \t]*\r?\n([\s\S]*?)\r?\n```/g;

function parseReceiptMessage(message) {
  if (message === undefined || message === null || message === '') return { state: 'none' };
  if (typeof message !== 'string') {
    // A wiring bug (a hook payload read the wrong way), not a worker that sent nothing.
    return { state: 'unreadable', reason: `message is not text (${typeof message})` };
  }
  if (Buffer.byteLength(message, 'utf8') > RECEIPT_MAX_BYTES) {
    return { state: 'unreadable', reason: `message larger than ${RECEIPT_MAX_BYTES} bytes` };
  }
  const blocks = [...message.matchAll(FENCE_RE)];
  if (blocks.length === 0) {
    return message.includes('```' + RECEIPT_FENCE)
      ? { state: 'unreadable', reason: 'receipt block is not closed' }
      : { state: 'none' };
  }
  const last = blocks[blocks.length - 1];
  if (message.indexOf('```' + RECEIPT_FENCE, last.index + last[0].length) !== -1) {
    // A later block that never closed: the newest receipt is cut off. Never fall back to an
    // earlier one, which could say "done" for a lane that failed.
    return { state: 'unreadable', reason: 'the last receipt block is not closed' };
  }
  let data;
  try {
    data = JSON.parse(last[1]);
  } catch (err) {
    return { state: 'unreadable', reason: `receipt is not JSON (${sliceWhole(err.message, 200)})` };
  }
  const parsed = Receipt.safeParse(data);
  if (!parsed.success) {
    return { state: 'unreadable', reason: describeIssues(parsed.error) };
  }
  return { state: 'ok', receipt: parsed.data };
}

// ---------------------------------------------------------------------------------------------
// The event log (V5): one JSON object per line (JSON Lines), append only, written before the side
// effect it records (intent first). S76 writes and reads it; this is the record format.

const EVENT_KINDS = ['intent', 'state', 'receipt', 'refusal', 'message', 'pause', 'resume', 'drop', 'lane_pr'];
// The eight tool names, in the spec's order; TOOLS below must list exactly these (tested).
const TOOL_NAME_LIST = ['propose_plan', 'start_pane', 'send_brief', 'read_status', 'wait', 'interrupt', 'pause_all', 'read_receipt'];
const EventBase = {
  v: z.literal(CONTRACT_VERSION),
  seq: z.number().int().min(1), // strictly increasing within one log file
  at: IsoTime,
};
const EventRecord = z.discriminatedUnion('kind', [
  // Before the app starts or briefs anything: what it is about to do.
  z.strictObject({
    ...EventBase,
    kind: z.literal('intent'),
    action: z.enum(['start', 'send', 'resume', 'interrupt']),
    task_id: Id,
    lane_id: Id,
    pane_id: Id.optional(), // absent for a start, which has no pane yet
    provider: Provider,
    model: Model,
    effort: Effort,
    tier: Tier,
    brief: typed(z.string().min(BRIEF_MIN).max(BRIEF_MAX)).optional(),
    // S76: the session the pane runs (minted before a Claude start, so a kill between this record
    // and the launch can still be resumed), and the pane's role, so restart recovery can refuse to
    // resume a fenced role.
    session_id: SessionId.optional(),
    role: Id.optional(),
    repo: RepoName.optional(), // S76: where a restart resumes it (Claude Code keeps sessions per folder)
  }),
  z.strictObject({
    ...EventBase,
    kind: z.literal('state'),
    task_id: Id.optional(),
    pane_id: Id,
    from: PaneState.optional(),
    to: PaneState,
    reason: Text(300).optional(),
    session_id: SessionId.optional(), // S76: a Codex session id, known only once Codex has started
    lane_id: Id.optional(), // S76: the lane a new pane belongs to, so recovery never binds it to a neighbour
  }),
  receiptConsistent(z.strictObject({
    ...EventBase,
    kind: z.literal('receipt'),
    pane_id: Id,
    receipt_state: z.enum(['ok', 'unreadable', 'none']),
    receipt: Receipt.optional(),
    reason: Text(300).optional(),
    // V14 "Metrics": the lane's tokens so far, counted by the app (lane-tokens.js), never by the worker.
    // Absent when the count can't be read: "tokens unknown", never 0.
    tokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  })),
  z.strictObject({
    ...EventBase,
    kind: z.literal('refusal'),
    tool: z.enum(TOOL_NAME_LIST),
    pane_id: Id.optional(),
    code: RefusalCode,
    message: Text(500),
  }),
  // The drawn conversation (V2): Blue's messages and the Composer's replies from its Stop hook.
  z.strictObject({
    ...EventBase,
    kind: z.literal('message'),
    from: z.enum(['blue', 'composer']),
    text: Text(8000),
  }),
  z.strictObject({ ...EventBase, kind: z.literal('pause'), by: z.enum(['button', 'phrase']) }),
  z.strictObject({ ...EventBase, kind: z.literal('resume'), by: z.enum(['button', 'phrase']) }),
  // S76: Blue dropped a task from the "this was running when Mako stopped" card. It names the task
  // and lane, not a pane, because a task that never started has no pane.
  z.strictObject({ ...EventBase, kind: z.literal('drop'), task_id: Id, lane_id: Id, by: z.literal('blue') }),
  // S80 part 3: the PR the app found for a lane, by the branch Mako made for it (lane-pr-record.js).
  z.strictObject({ ...EventBase, kind: z.literal('lane_pr'), task_id: Id, lane_id: Id, repo: GithubRepo, branch: GitBranch, number: z.number().int().min(1) }),
]);

// ---------------------------------------------------------------------------------------------
// The six-call provider adapter (re-scout item 1): Claude and Codex plug into the same slots.
// Every call is async. S76 builds the Claude half and Codex start and resume; S83 the Codex review.

const ADAPTER_METHODS = ['start', 'send', 'status', 'receipt', 'resume', 'interrupt'];

const AdapterStartSpec = z.strictObject({
  task_id: Id,
  lane_id: Id,
  repo: RepoName,
  provider: Provider,
  model: Model,
  effort: Effort,
  tier: Tier,
  role: Id.optional(), // S76: a role pane; fenced roles are never resumed
});

// Checks that an object answers exactly the six calls, each a function. Throws a named error
// listing what is missing or extra, so a half-built adapter fails at start-up, not mid-task.
function assertAdapter(adapter, name = 'adapter') {
  if (!adapter || typeof adapter !== 'object') throw new TypeError(`${name} is not an object`);
  const missing = ADAPTER_METHODS.filter((m) => typeof adapter[m] !== 'function');
  // Own and inherited methods both count (a class keeps its methods on the prototype).
  const names = new Set();
  for (let o = adapter; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) if (k !== 'constructor') names.add(k);
  }
  const extra = [...names].filter((k) => typeof adapter[k] === 'function' && !ADAPTER_METHODS.includes(k));
  if (missing.length || extra.length) {
    const parts = [];
    if (missing.length) parts.push(`missing ${missing.join(', ')}`);
    if (extra.length) parts.push(`unexpected ${extra.join(', ')}`);
    throw new TypeError(`${name} does not match the six-call adapter: ${parts.join('; ')}`);
  }
  return adapter;
}

// ---------------------------------------------------------------------------------------------
// The tool table: name, what it does, its input and output schemas.

const TOOLS = {
  propose_plan: {
    description: 'Propose a plan card: the task split into lanes, each with its model, effort, files, check and tier. Starts nothing.',
    input: ProposePlanInput,
    output: ProposePlanOutput,
  },
  start_pane: {
    description: 'Start the pane for one lane of a proposed plan, under that lane\'s tier.',
    input: StartPaneInput,
    output: StartPaneOutput,
  },
  send_brief: {
    description: 'Send a brief (200 to 600 characters, 1 to 3 done checks) to a pane through the checked send path. Never types into a pane waiting on Blue.',
    input: SendBriefInput,
    output: SendBriefOutput,
  },
  read_status: {
    description: 'Read one pane\'s status.',
    input: ReadStatusInput,
    output: ReadStatusOutput,
  },
  wait: {
    description: 'Wait until any of the given panes changes state, or the timeout passes.',
    input: WaitInput,
    output: WaitOutput,
  },
  interrupt: {
    description: 'Interrupt a pane with Esc. The session stays; nothing is killed.',
    input: InterruptInput,
    output: InterruptOutput,
  },
  pause_all: {
    description: 'Pause all: nothing new starts, Tier 1 stops starting by itself and every working pane gets Esc.',
    input: PauseAllInput,
    output: PauseAllOutput,
  },
  read_receipt: {
    description: 'Read the facts of a worker\'s receipt: its state, outcome and counts. The worker\'s own words are held for Blue and never returned; "words" names where they are held.',
    input: ReadReceiptInput,
    output: ReadReceiptOutput,
  },
};

// ---------------------------------------------------------------------------------------------
// The workers' own tool server (V2b, S78): exactly one tool, "ask". A worker asks Blue a question;
// it becomes a card with buttons on the brain tab, and only Blue's own click answers it. The
// question is the worker's text: data for Blue to read, never an instruction to Mako.

const ASK_QUESTION_MAX = 1000;
const ASK_OPTIONS_MAX = 4;
const AskInput = z.strictObject({
  question: TypedText(ASK_QUESTION_MAX),
  // Up to 4 answer buttons; none means Blue types a short answer.
  options: z.array(TypedText(80)).min(2).max(ASK_OPTIONS_MAX).optional(),
});
const AskOutput = z.strictObject({
  question_id: Id,
  // false when Blue didn't answer before the wait ended; the card stays up and the worker may ask
  // again later. Never a made-up answer.
  answered: z.boolean(),
  answer: Text(1000).optional(),
}).refine((r) => r.answered === (r.answer !== undefined), 'an answer is present exactly when answered is true');
const WORKER_TOOLS = {
  ask: {
    description: 'Ask Blue a question. It shows as a card on his screen and waits for his answer. Use it instead of typing a question into the terminal.',
    input: AskInput,
    output: AskOutput,
  },
};
const TOOL_NAMES = Object.keys(TOOLS);
if (JSON.stringify(TOOL_NAMES) !== JSON.stringify(TOOL_NAME_LIST)) {
  throw new Error(`contracts.js: TOOLS (${TOOL_NAMES.join(', ')}) does not match TOOL_NAME_LIST`);
}

// ---------------------------------------------------------------------------------------------
// Helpers

function describeIssues(error) {
  return sliceWhole(error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
    .join('; '), 300);
}

// Reads a refusal back from a tool result: a tool error whose one text block is the JSON
// { "refusal": { code, message } } (docs/COMPOSER-CONTRACTS.md "Refusals"). Returns the refusal, or
// null when the result is not a refusal (an answer, or another tool error such as the SDK's
// "Input validation error"), so a caller never mistakes one for the other.
function refusalFromResult(result) {
  if (!result || result.isError !== true || !Array.isArray(result.content) || result.content.length !== 1) return null;
  const block = result.content[0];
  if (!block || block.type !== 'text' || typeof block.text !== 'string') return null;
  let data;
  try { data = JSON.parse(block.text); } catch { return null; }
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 || !('refusal' in data)) return null;
  const parsed = Refusal.safeParse(data.refusal);
  return parsed.success ? parsed.data : null;
}

function toJsonSchema(schema) {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
}

module.exports = {
  CONTRACT_VERSION,
  TIERS,
  PROVIDERS,
  EFFORTS,
  CERTAINTY_LABELS,
  CLAIM_CHECK_STATES,
  PANE_STATES,
  REFUSAL_CODES,
  EVENT_KINDS,
  ADAPTER_METHODS,
  BRIEF_MIN,
  BRIEF_MAX,
  RECEIPT_MAX_BYTES,
  RECEIPT_FENCE,
  MAX_LANES,
  MAX_ASSUMPTIONS,
  WAIT_MAX_SECONDS,
  schemas: {
    Id, SessionId, RepoName, GithubRepo, GitBranch, RepoPath, Tier, Provider, Model, Effort, Certainty, PaneState,
    Refusal, Lane, PaneStatus, Receipt, ReceiptAnswer, HeldRef, ClaimCheck, EventRecord, AdapterStartSpec,
  },
  TOOLS,
  TOOL_NAMES,
  WORKER_TOOLS,
  ASK_QUESTION_MAX,
  ASK_OPTIONS_MAX,
  parseReceiptMessage,
  refusalFromResult,
  assertAdapter,
  describeIssues,
  toJsonSchema,
};
