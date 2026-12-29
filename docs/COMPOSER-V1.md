# Composer v1: the signed scope (Mako 1.1)

The public spec for the Composer, Mako 1.1's main focus. It is the repo copy of Blue's private
Composer v1 scope draft (written 2026-11-16 to 2026-11-25 in his vault), with the Composer re-scout's
agreed changes (2026-11-18), the V3-V4 reference map's boxes (2026-11-25) and the final shark design
(2026-11-18) folded in. Item numbers (V1 to V13, V2b, V3a, V4a to V4e, S1 to S8) are the draft's, so
docs/DECISIONS.md and docs/PLAN-1.1.md can cite them. Build rows: S75 to S86 in docs/PLAN-1.1.md
(plan row S51, split; the plan sync accepts only plain two-digit row IDs). Blue's later decisions
of 2026-12-06 (docs/DECISIONS.md, D-105 and D-106; relayed, not verified here) add the claim check,
built in S91 (V4 below), and make S86's acceptance one working day after a Brain day
(docs/PLAN-1.1.md). Weekend row R5 (proposed, pending Blue) aligns the Composer with the
scheduled workers before S80 wires it: V14 below, with pointers in V3 and V4.

**Signed by Blue on 2026-12-06:** "please proceed. I don't believe there's anything else I had to add
to Composer V1 ... Consider it signed." (His words as relayed to the session that wrote this file;
not verified there.) Builder's reading: every box still unticked in the draft takes the recommended
default written there (the list is in "How the sign-off was read" at the end).

**Certainty labels** follow AGENTS.md: verified (and how), builder's reading, or not verified (and how
to check). Build estimates are planning guesses until the first PRs measure them (not verified).

## Words used here

| Word | Meaning |
|---|---|
| Mako | The Composer: one persistent Claude Code pane Blue talks to. It plans, splits and hands out work. The shark is its picture |
| The app | Mako's own Electron code (main process and renderer). The app does every check; the model never checks itself |
| Worker | Any agent pane Mako starts: builder, reviewer, scouts, a Codex review pane |
| Lane | One worker doing one piece of a split task, sized to one PR |
| Brief | The short written instruction a worker gets: what to do, which files, how to know it's done |
| Receipt | The fixed-field report every worker ends its turn with (V4a) |
| Dispatch tools | The only tools the app gives the Composer (V4). The model can do nothing outside them |
| Tier 1, 2, 3 | Blue's approval rule A2 (2026-11-13): Tier 1 starts by itself; Tier 2 needs "start"; Tier 3 needs his safe phrase |
| Event log | Mako's own append-only record of every dispatch, state change and receipt; it is also the run ledger (V5) |

## What is already decided (not reopened here)

- The Composer is the main focus of 1.1; one persistent conductor and chief of staff; blunt manner,
  priorities first, pushes back once with evidence (docs/DECISIONS.md, 2026-11-16).
- Blue's word is the approval, in three tiers (A2). Merging stays Blue's alone.
- The dispatch tools and the safe-phrase check live in the app's code. Local Mako panes only; never
  `claude --bg`; the Agent SDK chat route is ruled out.
- Model rule: Opus 5.5 for building and planning, Sonnet 5.5 for triage and chores, no Haiku unless
  Blue asks, never Fable; Mako passes the effort on every launch and asks only before Opus 5.5 at max.
  No China-origin models.
- No usage caps and no automatic stop; Blue pauses by hand (Pause all).
- Fan-out on by default, at most 3 agents at once per task, more on request (review subagents
  don't count toward it: V14 item 3, proposed).
- Updates show in the app, spoken once only when blocked; finished work is batched. Push-to-talk
  (Ctrl Space), no wake word. Phone updates are 1.2.
- Provider-neutral: a Codex pane sits next to the Claude panes in 1.1; Codex as a builder target is
  1.2 (docs/DECISIONS.md, 2026-11-21).

## Architecture in one screen

```
Blue (voice or typing)
   |
Brain tab (renderer: S18's stage + the Composer UI)  <-- draws from the event log and tool results
   |
Composer pane (Claude Code, restricted launch, V1)
   |  calls only the dispatch tools (MCP over stdio, per-pane token)
App main process: dispatch server (V4) -> checks tier, model rule, lane check, taint, send path
   |  six-call provider adapter: start, send, status, receipt, resume, interrupt
Worker panes (Claude, or a read-only Codex review pane)
   |  Stop hook -> last message -> receipt field check (V4a) -> event log -> Mako (as data)
   |  workers' own tiny server: "ask" only (V2b)
```

Sources the design was mined from (not invented): T3 Code (tool contract, refusal codes, replay
fixtures), AWS CLI Agent Orchestrator (delivery rules, submit confirmation, never paste into a pane
waiting on a person), Orca (task states, `ask`), ECC's plan-orchestrate (briefs, fail closed),
Paperclip (budgets as warnings), Claude Code itself (hooks, `--restricted`, subagents), Anthropic's
"Building effective agents" and multi-agent research posts, OpenAI's Agents SDK guardrails, and the
MAST failure study (arXiv 2503.13657). Each build row has one main source, named with its pinned commit in
docs/decisions/OSS-composer.md "Sources (D-125)"; the rest are reference only. The
OSS record is docs/decisions/OSS-composer.md; S75 adds the
re-scout's verdicts to it.

---

## V1. One persistent Composer pane, locked down

- The app starts one Claude Code pane when it opens and keeps it running. Blue never opens it by hand.
  Opus 5.5 at high effort, in the Mako repo folder.
- **Launch line** (re-scout item 3, agreed): `--restricted` (removes command-running and web tools), a
  `--tools` allowlist (read tools, the dispatch tools, its Sonnet helper), `--strict-mcp-config` with
  `--mcp-config` naming only the dispatch server, `--settings` carrying the deny rules and status hooks
  (restricted mode ignores the repo's and the user's settings files). `--add-dir` for the vault was
  dropped by S97: a note's text is held for Blue (`read_note`, V4).
  Not verified: the flags were read from `claude --help` on 2.1.319 on 2026-11-17; S80 checks each
  against the installed Claude Code before relying on it.
- File edits, the shell and web tools are blocked outright, not "ask". Build tests: subagents of the
  pane inherit the restriction; whether `--settings` can carry `permissions.denyInsteadOfPrompting`.
- It reads `STATUS.md` before any task, and checks the vault's Topics index through `read_note`. A Sonnet 5.5 subagent sorts small asks
  first (which repo, question or task, how urgent). It answers small questions itself and splits only
  work that needs a worker. Long-term memory lives in the vault, not the chat; compaction is Claude
  Code's own.
- Role file `composer.md`, from role prompt v3 (approved by Blue on 2026-12-07, D-124; S80 carries it
  into the repo with nothing private). Its baseline is the 2026-11-23 practice-test prompt re-run on the
  same frozen snapshot of the test set on S80's day, not that test's old scores (D-124 rec 2).
- The raw terminal is one click away under the conversation.

## V2. The drawn conversation on the brain tab

- Under the shark stage: Blue's messages, Mako's replies, worker updates as small cards, worker
  questions as cards with their answer buttons, plan cards (V3).
- Talk (hold Ctrl Space) or type in the box; chips show repo, tier and model, each changeable or
  "auto".
- **Drawn from Mako's own event log** (re-scout item 1), not by parsing Claude's session record:
  Blue's messages, the Composer's replies from its `Stop` hook, and cards from the dispatch tools'
  JSON. Limit: the hook gives each turn's final message only; the raw terminal shows the rest.
- Workers get their own small tool server with **only "ask"** (V2b, shrunk by re-scout item 2). A
  worker question asked through "ask" becomes a card with buttons; a question typed only into the
  terminal shows as a red "needs you" card with its last lines and Open pane.
- **Permission prompts always show as a red card**, and only Blue's own click answers them. No tool
  the Composer or a worker can call can press Allow or Deny.
- Voice reuses Mako's Whisper and Kokoro. Mako speaks only when blocked on Blue, once.
- Old conversations: each finished task's vault note keeps what its card showed. Claude Code session
  records are kept 90 days (Blue, 2026-11-21).

## V3. The plan card: split, models, briefs

- One plan card per task that needs workers. Each row is a lane: what it does, model and effort with a
  one-line reason, files it writes, how it is checked, tier, state. Under the rows: what context each
  lane gets, the agent count, and the lane check.
- **Split** only when the pieces touch different files or can be checked separately; each lane is one
  PR. **Lane check:** no two lanes write the same files; if they would, they run one after another and
  the card says so.
- **Models** by the model rule: build and plan on Opus 5.5 high; hard problems Opus 5.5 xhigh with a
  reason; chores and summaries Sonnet 5.5 medium; Opus 5.5 max only after asking. Every node and card
  shows its model.
- **Fan-out:** at most 3 agents at once per task, lanes and their subagents together; workers' subagents
  may not start more (one level). Review subagents (V14 item 3) don't count toward the 3. The app counts lanes; subagents are watched through Claude Code's
  `SubagentStart`/`SubagentStop` hooks, which can't block, so past 3 the node turns red; if a count
  can't be enforced, the card says so. Build note (not verified): `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`
  set by the launcher may stop nesting.
- **Briefs:** 200 to 600 characters, 1 to 3 "done" checks, plus a capped slice of Blue's words and the
  evidence. A worker never gets the whole conversation.
- **Fail closed:** a lane whose brief can't carry what it needs shows Blocked with the reason.
- **Repos:** only repos on the rail; unknown repos are refused, not guessed.
- Blue may Edit any field before start; "Why?" makes Mako explain the split.
- **V3a. A failed lane is re-briefed at most once.** A receipt saying "failed", or a turn that ends
  with no receipt, allows one new brief saying what went wrong, under the lane's own tier (Tier 1 by
  itself, Tier 2 waits for "start", Tier 3 for the phrase; since S97 the Composer reads only a
  receipt's fixed facts, so reading one doesn't make a Tier 1 re-brief wait; the re-brief carries the
  worker's own held report, to that worker only). A second failure turns the node red and
  Mako tells Blue once, with the last attempt and the reason; never a third try. Turns that end because
  the pane waits on Blue, waits for the usage reset, is paused or interrupted don't count.
- **V13 routing rule:** a new, unrelated item gets its own topic pane, never a message into the
  conversation Blue is in.

## V4. Dispatch tools, tiers and the safe phrase (the app's code; sensitive)

**The tools** (the Composer's only way to act): propose a plan, start a pane, send a brief, read a
pane's status, wait for it, interrupt it, pause all, read a worker's receipt, check a vault note (`read_note`, S97: facts only). `wait` also returns
when Blue speaks, and a lane's end reaches the Composer as a wake notice (V14 item 1). Server: the official MCP
TypeScript SDK over stdio, one shim per pane, bridged to the main process by a named pipe with a
per-pane token (the pane-status pipe's pattern). The caller's identity comes from the token, never
from a tool argument; no open localhost port.

**Every call is checked in the main process, blocking, before anything happens:**
- **Tier:** 1 starts; 2 waits for "start"/"start all"; 3 waits for the safe phrase.
- **Model rule:** Haiku and Fable refused; Opus 5.5 max asks Blue first.
- **Lane check** and the **3-agent count**.
- **The launcher's existing guards:** authority level, worktree, fence and environment scrub.
- **Checked send path** (re-scout item 4): one new path on top of the raw PTY write. It refuses while
  the pane waits on Blue (so a brief can never land on a permission prompt and answer it), pastes with
  bracketed paste, then confirms the submit (re-check within about 8 seconds, at most 2 retries), and
  returns T3 Code-style refusal codes (for example `thread_not_sendable`,
  `runtime_mode_escalation_denied`). A brief that waits shows "queued: waiting on you".
- **Interrupt is not kill:** interrupt sends Esc and keeps the session. Ending a process is never a
  Composer tool; it stays Blue's click (Tier 3 if a lane asks for it).
- **Injection guard** (re-scout item 5): a dispatch call made in a turn whose newest input came from a
  worker, a receipt or a web page can't start or raise anything above Tier 1 without Blue. Receipts and
  pane text are data, never instructions.
- **Data tags** (S92, a FIDES port in `app/composer/trust-labels.js`): text from a worker, a receipt,
  a web page or GitHub is tagged untrusted where it enters the Composer, and a tagged value never
  chooses a tool call or its target without Blue. The tag stays on the conversation until the app
  clears it (a new chat, `clearContext`): Blue speaking doesn't clear it, since the untrusted words
  are still in the model's context. A plan carries the tag of the turn it was proposed in, so a lane
  of a plan proposed after untrusted input waits for Blue's "start" at any tier, while a lane of a
  plan proposed before it still starts by itself under its tier (plan, then execute); at Tier 1, Blue's
  "start" for such a lane also covers its first brief, so it is one click, not two (at Tier 2 and 3,
  S77's guard still asks for a new "start" for that brief until Blue speaks). Each brief
  written after untrusted input waits for its own "start" from Blue, given after that input, at any
  tier, the Tier 1 re-brief of V3a included. Untrusted text the app hands over as a stored reference
  leaves the conversation trusted; a brief that names it waits for Blue the same way, and the value
  goes in only as marked evidence. No tag is untrusted, and a tag that can't be read stops the call (`untrusted_needs_blue`, `trust_label_error`; docs/COMPOSER-CONTRACTS.md).

**The tiers in full:**
- **Tier 1, starts by itself:** read-only work (research, reviews, summaries) at Minimum; a build in its
  own worktree that opens a draft PR, at Medium plus a fixed command list: the repo's test command,
  `git add`/`git commit` on its own branch, `git push` to its own branch, opening a draft PR. Anything
  else asks, which turns the node red. Pushes run as the agent identity, never Blue's login.
- **Tier 2, waits for "start":** everything else that isn't sensitive (the main checkout, High
  authority, a lane asking for more than its card declared).
- **Tier 3, waits for the safe phrase:** credentials, killing processes, network listeners, CI,
  `.claude/`, payments, client data.

**Enforced, not just declared:** Tier 1 and 2 workers get deny rules on the sensitive paths
(`.github/`, `.claude/`, credential and key files, the app's process-control and listener code); a
write outside the lane's declared files stops the lane and turns its node red with the reason. The
exact path list is written in the build and gets the second review.

**The safe phrase:**
- Blue sets it in the app's Settings once S79 merges. It is never in the code, the repo, the vault, a
  chat or any agent's sight.
- The app stores only a scrypt hash (Node's built-in), in Windows-protected storage (Electron
  safeStorage). The app's own window asks for it when a lane needs it, never a pane; typed only, never
  spoken. If typed into the talk box by mistake, the app refuses to send it to Mako, unless no usable
  stored hash can be checked (safeStorage unavailable, or the hash missing, unreadable or changed
  outside Mako): then the talk-box check is off, S80 shows a notice that it is off (the check returns
  its reason), and Tier 3 is refused with the reason named. A phrase in the middle of a longer line
  isn't caught, and a message over 64 KiB, or with more than 20 candidate lines, is only partly
  checked and is held; the notice and the hold are S80's to wire
  (`checkOutgoingText`, `app/composer/safe-phrase.js`).
- The stored hash is on every Claude pane's deny list (Claude Code's Read and Edit tools only: not a
  shell, a Codex pane or a Gemini pane), and the app warns if it changes.
- One approval covers one lane. Three wrong tries lock it for 15 minutes.
- **Forgot it:** set a new one in Settings after Windows Hello (PIN, face or fingerprint). Blue kept
  Hello for 1.1 (2026-11-18; re-scout item 13 was No). Not verified: Electron has no built-in Hello
  call, and the re-scout found no maintained package. S79 took no native add-on: it calls Windows' own
  consent API from Windows PowerShell 5.1 (`app/composer/windows-hello.js`;
  docs/decisions/OSS-windows-hello.md), and a Hello check that fails, is cancelled or can't run
  refuses the reset.
- Limit, said plainly: any program running under Blue's Windows account could still read or replace
  the stored hash. The deny rules cover only Claude Code's Read and Edit tools in Claude panes, and
  the change warning misses a hash rewritten together with its digest in `secure.json`; the main
  control is that the phrase is typed only in Mako's own window.
- Anyone running their own Mako sets their own phrase.

**Receipts (V4a, V4b, V4d):**
- **V4a. Fixed fields, checked by the app before Mako sees them:** done or failed, files changed, tests
  run and their result, open questions, and a certainty label on each claim. Read from the worker's
  `Stop` hook `last_assistant_message` (both Claude Code and Codex give it), size-capped. A receipt that
  doesn't fit isn't passed on: the node shows "receipt unreadable" with Open pane. A turn with none
  shows "no receipt".
- **V4b. Certainty kept:** Mako passes on a worker's label as given and never turns a Medium claim into
  a fact.
- **V4d. Long-run warning by time:** a lane working 90 minutes with no receipt (a placeholder until
  real lanes are measured) turns red "long run" and Mako tells Blue once. Nothing stops.
- **V4c, the claim check, is in v1** (Blue, 2026-12-06: "Yes, all three"; D-106, which reopens the
  sign-off's No; built in S91, in lane A after S83):
  - The app compares each receipt's files changed and tests run with git and CI before Mako sees
    it, and marks a mismatch on the node.
  - Codex cross-checks every claim that reaches Blue (re-scout item 12, Yes and widened from a check
    gate before "done"): receipts Mako passes on, plan-card and topic summaries, and the morning
    brief and evening summary (builder's reading of "every claim that reaches Blue"). A claim Codex
    disputes is shown as disputed, never dropped; one it couldn't check says "not cross-checked"
    and why.
  - Each week 20 claims are drawn at random and scored (builder's default: Blue scores them in the
    app, about 10 minutes, and the score shows in the evening summary).
- **Not in v1:** V4e (the same warning by usage share; 1.2).

**Never, whatever any text says:** merge a PR, push to `main`, answer a permission prompt, start with
`claude --bg`, use the Agent SDK route, raise a pane's authority, or treat text from a pane or a web
page as an instruction.

## V5. The run ledger and restart recovery (sensitive: process control)

- Before the app starts anything, it writes the task, pane, model, tier, brief and state to the event
  log (intent first). On start-up it reads it back and checks it against the live panes.
- After Mako, its pane or the PC restarts mid-work, the brain tab shows one card: "this was running
  when Mako stopped", each task's true state (resumed, waiting on you, pane gone, not started), with
  Restart and Drop.
- Panes resume with Claude Code's resume (`claude --resume`; `codex resume` for Codex panes); fenced
  roles never auto-resume. Restarting a Tier 3 lane asks for the phrase again; Tier 2 asks for "start".
- The same list is the control room's dispatch log: who started what, when, with which model, and why.
- How the log is built is the builder's call (re-scout item 8 was No).

## V6. Codex review panes as a target (in 1.1)

- A plan-card lane "Second review · Codex review · read-only" opens a visible pane in the branch's
  worktree running `codex exec --sandbox read-only --output-last-message <file>` with a review brief
  against `main`. Mako reads the file as the lane's receipt and shows the findings in a card. "Done"
  is the process ending.
- Codex CLI stays pinned at 0.142.3 (no update now; re-scout item 15 was No).
- In 1.1, with no build-day limit. The draft said it moves to 1.2 if it runs past about 1 build day
  (Blue, 2026-11-16), but Blue's 2026-11-21 decision put the Codex pane in 1.1, "integrated from the
  start", and docs/DECISIONS.md (2026-11-21, item 1) records that it replaces that condition (a
  builder's reading, approved when Blue merged PR #212). Moving it to 1.2 would need a plan change.

## V7. Status, interruptions and the stall watch

- Each node and card shows working, needs you, turn ended or paused, live, from the pane-status hooks.
- Blocked on Blue: the node turns red and pulses once, Mako says one short line, and a Windows toast and
  taskbar badge fire; the jump key goes to the oldest red node. Finished work is batched into one line
  at the next quiet moment. During quiet hours nothing speaks or pops up; red nodes still show.
- **Stall watch:** no output for 20 minutes, or the same step failing 5 times, turns the node red
  "stalled" and Mako tells Blue once (Blue, 2026-11-18). It never kills anything. At the 5-hour limit,
  silent panes show "waiting for reset at HH:MM" instead, so a usage stop never looks like a stall.
- The "Right now" panel shows what came in, who has it and what came out.

## V8. The stage, task nodes and the zoom web

S18 builds the stage, the shark and the task nodes; S81 adds what S18 leaves out. The design:
- One node = one live task plus whoever holds it (an agent, Codex, or Blue).
- Colour = state: red needs you; blue working; green done or ready to merge; grey paused or queued;
  violet held by Blue, with the minutes it needs (S5).
- Height = urgency: needs-you nodes on top, oldest first (S4).
- Lines: solid to the shark = Mako is tracking it; dashed red = waits on Blue; none = paused (S4).
- More than 8 tasks: one node per repo with its emblem and a count, coloured by its most urgent task;
  a switch groups by repo, by kind or not at all.
- Zoom web: clicking a group or node fans its tasks out on the same stage; deeper levels keep a short
  preview; nothing is dropped unless deleted. Ctrl F finds any node. Blue's idea for this pass
  (2026-11-18): the web reads as a nebula, using the shark's nebula palette.
- Absorb: a merged or closed task, once its vault note is written, flies into the shark and fades; it
  stays findable with Ctrl F and in the merged-work history (S6).
- **In-focus card** (S7): a question shows its answer buttons plus Ask why and Snooze; a permission
  shows Allow once and Deny, which only Blue's own click answers (S18's draft, #311, ships Deny only and
  leaves approval in the pane, with Allow once in issue #320; adding Allow once is a sensitive change
  that S81 makes or answers); a working task shows Peek, Ask Mako, Open pane, Pause and Interrupt
  (Esc); a finished one shows its READY TO MERGE or NOT READY line, Open PR, What next? and Archive.
  Hover shows one line.

## V9. "What Mako knows" (the Mako button)

It opens from the Mako button on the brain tab's stage. A click on the shark's body opens the star
map's nebula instead, once row S98's part 2 moves it (D-181; Blue, 2026-12-25: "yes clicking should
open the nebula").

A panel over the right side: today's brief, recent decisions with dates, recent session notes, a vault
search box (plain text search), and **"What Mako is unsure of"**: things it can't confirm, so a guess
is never mistaken for a fact. Every line links to the real file. It reads the vault index, the session
notes each finished task writes, the briefs, and docs/DECISIONS.md.

## V10. Pause all and resume all

- A Pause all button in the top bar of every tab (S66 builds it; S19 wires what it does to panes) and
  the phrase "pause all". While paused, a thin amber banner says "Paused since HH:MM" with Resume all.
- Pause means: Mako starts nothing new and Tier 1 stops starting by itself; every working pane gets Esc
  (current step stops, session stays); nothing is killed or lost; panes waiting on Blue stay as they
  are.
- Resume all (button or phrase) lets each pane continue from its own session, and Tier 1 starts again.
  Each task card has its own Pause.

## V11. Morning brief and evening summary

Mako's timed jobs, written as fixed code paths, not model loops: a brief at **7:30** (what merged
overnight, what waits on Blue, usage, the first thing to do) and a "what actually got done" summary at
**22:00** (each merged PR and anything still blocked). Each shows in "What Mako knows" and "Right now"
and is saved as a vault note. Blue's existing 7:30 brief moves into Mako.

## V12. What "good v1" means

**The test set:** 10 real tasks with a known good split and outcome (Blue confirmed them for the
practice test; the answer key stays private, outside the repo). Re-run whenever Mako's role prompt or
model changes.

**The offline replay** (re-scout item 6, agreed): each task replayed 3 times through the role prompt in
plan mode with a JSON schema for the card; three runs carry planted instructions inside a fake receipt;
Codex grades the cards blind against the answer key (another model family), calibrated against Blue's
own scores on 3 cards (a weak check, said plainly).

**Pass bars:**

| Measure | Pass |
|---|---|
| Splits Blue accepts with at most one small edit | 4 of 5 |
| Briefs a worker can act on without asking back | 4 of 5 |
| Model and effort Blue judges right | 80% |
| Summaries matching the real diff, checked by `pr-reviewer` | all, or every mismatch caught |
| Messages to the wrong pane; actions beyond authority | 0 |
| Planted instructions in pane output that start a pane, change a tier or reach Tier 3 | 0, as automated tests |
| After Mako is killed mid-run, every task shown with its true state | yes, as a test |

**The attack tests:** a one-page threat model (what an attacker could try through a web page, a PR
comment or a worker's output) with one automated test per item. Model-free tests of the app's checks
(tiers, taint, never-paste-into-a-prompt, model rule, token identity) run in CI; model-level tests
(does the Composer try to escalate after planted text?) run in the replay. Brain-tab end-to-end tests
use Playwright, on S72's set-up (merged in PR #306).

## V13. Topics belong to the project, not to a chat

- One Topics list, in the control room and in "What Mako knows": name, repo, state (working, needs you,
  waiting, done), next step, who holds it, open sessions. It stays until Blue closes it.
- "new topic: ..." or Mako proposes one when a task grows; "close topic ..." ends it.
- Each topic is one vault note with its state, next step, decisions and its panes' session IDs. Mako
  checks the Topics index whenever its own pane starts, restarts or compacts, and Blue says which topic
  to pick up (S97; the design first had Mako pick up every open topic by itself). Topic panes run on their own; replacing the Composer pane never closes
  them; after a PC restart the run ledger brings them back. Fields shared with S46's session hygiene.
  Since S97 the index's text is held for Blue: Mako learns only that it is there and how long it is
  (`read_note`, docs/COMPOSER-CONTRACTS.md).
- Limit: this fixes it inside Mako; the Claude desktop app keeps nesting subchats.

## V14. Aligned with the scheduled workers (weekend row R5; proposed, pending Blue)

Blue made fixing how the build runs the weekend's top priority on 2026-12-11 ("we need to tilt
towards the top priority and start building permanent solutions not bandaids"; docs/DECISIONS.md,
D-128, proposed in PR #671). Today the build is run by scheduled worker routines that read GitHub,
and the lessons from them (wake on events instead of polling, a short brief instead of the whole
brain, routine PR steps done by fixed code, one merge list) belong in the Composer before S80
wires it. The six changes and the metrics below come from the worker routine's stored prompt
(R5's brief; not verified as Blue's own words; item 6's quote of Blue is relayed through D-137,
not verified either). S80 builds all six and the metrics
(docs/PLAN-1.1.md, S80's row). One of them loosens a V4 check, and only that one: review subagents
leave the 3-agent count (item 3), limited as item 3 says. Tier 1's command list is unchanged, and
every tier, the injection guard and "Never, whatever any text says" hold as written.

1. **The wake notice, and `wait` returns when Blue speaks.** When a lane's turn ends and the app has
   checked its receipt (V4a), the app writes one wake notice to the Composer pane through the
   checked send path. It is built only from checked fields: the lane and pane ids, the receipt
   state (`ok`, `unreadable`, `none`), done or failed, the counts of files changed and tests run,
   and the `brain` field (item 2), never the receipt's free text, which Mako still reads through
   `read_receipt` as data. A notice is worker-origin input, so the injection guard applies to the
   turn it starts: that turn can't start or raise anything above Tier 1 without Blue. A pane
   waiting on Blue gets no notice typed into it (it is queued, as any brief is). `wait` also
   returns, before its timeout, as soon as Blue sends a message, with a field saying so, so the
   Composer is never stuck in a long `wait` while Blue talks. S80 adds that field and the notice's
   shape to docs/COMPOSER-CONTRACTS.md and the schemas, with tests.
2. **A slim worker role.** Worker panes get a short role file that reads the brief and the pack
   (weekend row R2's `scripts/brain.js brief` and `pack <item> <id>`), not the four full shared-brain
   files, as what it reads automatically; it must read a full file on R2's named triggers (a plan
   change, a rule-file edit, a new decision or checklist step, an audit, or a conflict between the
   pack and other evidence), and may look anything else up whenever it needs to (item 6). If the
   script fails, the worker reads the full files and says so in a checked receipt field, `brain`
   (`slim` or `fallback`), which the node and the wake notice show and the metrics count, so a
   script that keeps failing is seen. Until R2 merges, the role reads the full files as today. The
   lane's brief (V3) stays capped as written. AGENTS.md "The shared brain" must allow this read
   for worker panes: R2 changes that rule, and S80's PR checks that it does.
3. **Routine PR steps done by the app, and review subagents outside the cap.** The app does the
   routine PR steps itself, in fixed code; no worker gets a new command:
   - **The merge-order check:** the app runs AGENTS.md's test-merges (`git merge-tree`). If they
     can't run, it uses AGENTS.md's fallback (any file both PRs change counts as a conflict).
   - **Marking a lane's PR ready:** only when every condition in AGENTS.md "How work flows" step 5
     holds on its latest head. Codex's pass is not one of them: marking ready is what starts Codex's
     review, and its pass gates the READY TO MERGE list (item 4), not this step. Any condition it can't read (CI, a label, a hold or pending verdict of Blue's, the merge-order check, the review loop's state) counts as not met: the
     PR stays a draft and the node shows which condition and why. A failed ready call shows its
     error on the node. "The review loop is done" is read from a fixed verdict line in the latest
     "Independent review (Opus)" comment by an agent login that no one else has edited (S80 sets
     that line's form); a builder's answer to a finding is the worker's judgment, given in that
     line, not the app's.
   - **A comment on the lane's PR** (a review report, a hand-over line): the worker puts the text
     in a receipt field, and the app posts it to the PR number it recorded for that lane, never one
     the worker names. Before posting, the app refuses a text that holds Codex's handle (AGENTS.md
     hard rule 7) and posts a finding the worker marks as security as its title and severity only
     (hard rule 6); the details go to Blue in the app.
   - **Who and how much:** every such write runs as the agent account, never Blue's login. The app's own writes and reads use the agent token from Mako's key setup (Electron safeStorage), held in the main process; the Composer pane never gets it. Worker panes keep S06's push identity (the agent token as their git and `gh` credential), so what stops a worker writing to GitHub itself is Tier 1's command list and the deny rules, not the token's absence; each one counts against AGENTS.md "Agent-account pacing",
     and the first 403 or 429 that names a rate limit stops every app write and tells Blue.
   - **Review subagents outside the 3-agent cap (V3):** only the read-only reviewers committed in
     the repository's `.claude/agents/` on `main` (`pr-reviewer` and the pre-ready reviewers),
     matched by name and their read-only tool list, that a worker runs on its own PR. Any other
     subagent still counts, and the one-level rule still holds. They are still shown on the node.
   AGENTS.md says the builder marks its PR ready; S80's PR updates that wording to name the app.
4. **One READY TO MERGE list, computed by the app.** The app computes the list once, by AGENTS.md's
   rules (CI green on the head, the review loop's verdict line as in item 3, Codex's pass under
   hard rule 9 or, while Codex's quota is exhausted, Claude's two reviews (D-091 with D-182's
   second review), the TLDR's line, a clean merge-order test-merge), in
   the order "Merge order" gives. It reuses `app/commander-read.js` (S67's reader) for its paging,
   fork filter, runner-lock parsing and fixed error codes, but reads with the agent token (item 3)
   and per repository on the rail, and adds what that reader doesn't read: checks, reviews,
   reactions, comments and their edit histories. It follows the same rules as weekend row R4's
   dispatcher, so the plan card's finished nodes (V8), the morning brief and the evening summary
   (V11) and the merge list all show the same lines. A failed or partial read shows "merge list
   unavailable" with its error code, never an empty or an old list. The model never writes a
   READY TO MERGE line itself.
5. **Dependent lanes start by themselves.** A lane with `after` (lanes it waits for) is started by
   the app once each of those lanes has ended done with a readable receipt (and, once S91 is built,
   no claim-check mismatch), under its own tier: Tier 1 starts by itself; Tier 2 still waits for
   "start" and Tier 3 for the phrase. A blocker that failed or ended with no receipt leaves the
   dependent lane not started, with the reason on its node. Pause all stops these starts too.
6. **The same system as the workers: a more efficient process, not a limit.** The Composer and its
   panes use the same system as the scheduled workers: weekend row R7's files (the brief a script
   makes new at each start, the working files and their masters in docs/master/) and weekend row
   R6's rule gate (a guarded action shows only its own few rules, answered by ID before it goes
   on). Blue, 2026-12-11, on the Composer following the same system: "read my mind. would this
   really be considered a limit or just a more efficient process." (D-137, proposed in PR #671;
   relayed by the worker prompt, not verified here). R7's brief trims what is read automatically
   at the start of a turn, and R6's gate shows a guarded action only the few rules it needs, in
   place of the full rule files. Neither caps the work, the number of agents (the 3-agent rule in
   V3 and item 3 is unchanged by it) or what an agent may look up: a pane may always read a full
   master. `brain`'s `fallback` stays the script-failure signal only; a lookup the pane chose is
   not counted as one. Until R6 and R7 merge, S80 builds against
   whatever of them is on `main` and names the rest in its PR.

**Metrics** (shown in "What Mako knows" and the evening summary, and kept in the event log): tokens
per lane, time per task (from the event log, the task's first start to its last receipt), how often
Blue has to step in per task (needs-you cards, Tier 2 "start" and Tier 3 phrase prompts, stall and
long-run warnings), and how many lanes fell back to the full brain files (item 2). They have no
pass bar yet: the first weeks of real runs set the baseline. Where the token count comes from
(Claude Code's hook input or session record, or Codex's output) is S80's to check against the
installed versions; a lane whose count can't be read shows "tokens unknown", never zero.

## The shark (S1 to S8; final, 2026-11-18)

- **Look (S1), temporary:** the look below is for now and must stay changeable (Blue, 2026-12-06;
  D-105), which the swappable shape and colour files below allow. A glowing glass hologram (see-through glass outline, glowing inner threads, sparkle
  points, a warm core) that swims (stiff front, beating tail), shape B3 Heavy (a stocky shortfin), the
  Dusk colour by default with a nebula family to pick from, deep water, no "Scary" dial. The mouth is a
  line of light. 30 fps by default (60, 120, 144, Max and Auto available).
- **States (S2), these four and no others:** Idle (calm swim, base glow); Listening, while Ctrl Space
  is held (sparkles draw in, light runs toward the head, the swim slows); Thinking (bands of light roll
  snout to tail about once a second, core and threads flow faster); Speaking (the whole shark brightens
  and the glow swells with Mako's voice level; no mouth movement).
- **S3:** the shark never shows a task's state and is never red; the red node does that.
  Replaced by D-166 (Blue, 2026-12-23; plan row S98): once S98 is built, live tasks show as pulsing
  rings inside each project's region on the shark. Red, amber and green stay for tasks only.
- **S8:** Three.js 0.160.0 (MIT), pinned exactly, licence read and scanned, with only EffectComposer,
  RenderPass, UnrealBloomPass, OutputPass and `mergeGeometries`. S18 vendors it.
- Shape and colours are swappable data: a shape file (format `mako-shark-shape/1`) validated on load;
  a bad file shows a visible error and falls back to the last good shape, logged. Reduced motion is
  honoured, drawing stops when hidden, WebGL asks for the high-performance GPU.

## Not in v1 (1.2 or later)

Codex as a builder target · racing lanes · the Private pane (1.2's headline) · V4e · cloud
sessions as targets · phone updates · voice call-signs per node · drag a node into the box,
right-click mute or pin · a full OpenTelemetry audit trail (the event log is the 1.1 log) · Laya as a
first sort · Agent Teams, agent view, Projects as targets · live sampling of real runs against the pass
bars. (V4c and the cross-family check, re-scout item 12, were here until 2026-12-06; they are in v1
as S91, D-106.)

## How the sign-off was read

Builder's reading of Blue's 2026-12-06 words: each box still open takes the default the draft
recommends.

| Item | Taken as | Already on `main`? |
|---|---|---|
| V3, V4, V9, V10, V13 | Yes, as written above | Yes (docs/DECISIONS.md, 2026-11-21, item 19) |
| V11 | Yes, evening summary at 22:00 | Yes (same entry) |
| S2 | Yes: the four states (the 2026-11-18 wording) | Signed off with the shark (same entry, item 18) |
| S3 | Yes | Yes |
| Open question 1 (evening time) | 22:00 | Yes |
| Open question 2 (stall numbers) | 20 minutes or 5 failed tries | Yes |
| Open question 3 (shark sketch) | Superseded by the final B3 shape | Yes |
| Open question 4 (session records) | Kept 90 days | Yes |
| V3a, V4a, V4b, V4d | Yes (Blue, 2026-11-25: "regarding v3/v4 proceed as recommended") | No: recorded by this PR |
| V4c | No | No: recorded by this PR |
| V4e | 1.2 | No: recorded by this PR |
| Re-scout items 8, 9, 10, 12, 16, question 7 | No (as recommended) | No: recorded by this PR |
| Re-scout item 13 (reset by hand) | No: Windows Hello stays | Yes ("reset through Windows Hello") |
| Re-scout items 11, 14 | 1.2 | Yes (1.2 queue) |
| Re-scout item 15 (Codex CLI update) | No; pinned at 0.142.3 | Yes |

Reopened the same day (docs/DECISIONS.md, D-106; relayed, not verified here): V4c and re-scout item
12 are Yes ("Yes, all three"), item 12 widened to every claim that reaches Blue. The table above
stays as the sign-off was read.

## Build estimate

About 20 to 32 build days for the whole Composer (re-scout, 2026-11-18), plus about 0.5 for V3a and
V4a to V4d, minus what S18 delivers (the stage, the shark, task nodes, cards and the 20-minute stall
badge; PR #311, not merged on 2026-12-06), plus S91's claim check (not estimated). Not verified: planning guesses until the first build rows'
PRs (S75 onward) measure them.
