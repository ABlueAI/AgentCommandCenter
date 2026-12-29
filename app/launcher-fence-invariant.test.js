'use strict';
// Run: node app/launcher-fence-invariant.test.js
//
// P12 SOURCE-INVARIANT PROOF. The P12 launcher-hardening branch changes ONLY the launcher path. The
// credential/fence-critical regions of app/main.js must be byte-for-byte identical to the reviewed
// base (a6bba64b2adef827e07592f7c54a81ccfcfcc86a). This asserts that by sha256 over byte-exact string
// slices of the CURRENT app/main.js:
//   * the fenced-role cwd gate (FENCED_ROLES containment before a PTY spawns),
//   * the ptyEnv block (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB + the video-scout GEMINI_API_KEY injection),
//   * the ENTIRE pty-start IPC handler.
// Anchors are CONTENT strings (not line numbers), so unrelated edits above/below do not move them. If
// a future edit perturbs any region, this fails loudly — the same anti-regression posture as the
// fence's own tests. The pinned hashes were captured from main.js at the reviewed base.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildPtyEnv } = require('./pty-env');

// LINE-ENDING NORMALIZATION — READ THIS BEFORE RE-PINNING ANYTHING BELOW.
//
// These anchors hash a REGION OF SOURCE, so they only mean anything if the same commit always yields
// the same characters. It did not. `.gitattributes` sets `* text=auto` and this machine has
// `core.autocrlf=true`, so main.js is stored LF and checked out CRLF — but a builder whose editor
// appends NEW lines with a bare LF into an already-CRLF working file leaves a MIXED-ending file that
// still commits to the identical blob. That is exactly what happened here: the previous pins were
// measured on such a mixed working tree, and a CLEAN CHECKOUT OF THE VERY SAME COMMIT produced a
// `pty-start handler` region 35 characters longer — failing this suite for a region that had not
// changed by a single character. A tripwire that fires on checkout state rather than on content is
// worse than no tripwire: it trains the next reader to re-pin without looking.
//
// So the source is NORMALIZED TO LF before slicing and hashing. The pins below are now reproducible
// from the committed object itself — `git show <sha>:app/main.js` — on any machine and under any
// autocrlf setting, rather than from one particular working tree.
//
// UNIT CHANGE, ONE TIME: the historical counts in the comment block below were measured in CRLF units
// and are NOT comparable to the LF units used from here on. Each guarded region was verified
// byte-identical to the previous branch tip at the moment these values were rebased.
// UNIT CORRECTION, REVISION 7: every numeric region length in this file is JavaScript String.length —
// UTF-16 code units — not bytes. Earlier history saying a numeric count was "bytes" is mislabeled.
// The accompanying SHA-256 is over the region's UTF-8 bytes and remains the byte-identity proof.
const rawSrc = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const src = rawSrc.split('\r\n').join('\n');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function slice(startAnchor, endAnchor) {
  const i = src.indexOf(startAnchor);
  const j = i < 0 ? -1 : src.indexOf(endAnchor, i);
  if (i < 0 || j < 0) return null;
  return src.slice(i, j);
}
function sha(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }

// ANCHOR GUARD. Two regions below are built with a bare `indexOf`. When an anchor literal moves,
// `indexOf` returns -1 and `src.slice(-1, ...)` yields '', which does NOT make the whole suite pass
// silently — the two POSITIVE assertions over those regions both evaluate `-1 > -1` / `-1 !== -1`
// and FAIL. Exactly one assertion degrades quietly: the negative `!/\.\.\.process\.env\b/` test,
// which is vacuously true on an empty string. `mustFind` is here for that narrow reason — it turns a
// confusing indirect failure into a precise immediate one and closes that single vacuous negative.
function mustFind(haystack, needle, label) {
  const i = haystack.indexOf(needle);
  if (i === -1) throw new Error(`anchor missing (${label}): ${JSON.stringify(needle)} — update the anchor, do not delete the assertion`);
  return i;
}

// ---------------------------------------------------------------------------------------------
// RE-PINNED for Experiment A (pane-status PROTOTYPE), and deliberately not silently.
//
// This tripwire is designed to fail when pty-start changes, so that a human decides whether the
// change is legitimate. Experiment A changes it, because the ONLY way to hand the hook reporter its
// pipe name and pane token is that pane's process environment — the alternatives (argv, a file, a
// persistent user variable, terminal output) are all forbidden by the work order, and rightly.
//
// What changed in REVISION 1, exactly:
//   * `ptyEnv block`      213 -> 236 bytes. ONE added spread: `...paneStatusEnv`, which is `{}` for
//                         every pane unless the prototype gate is set AND that pane is the single
//                         enrolled Claude pane.
//   * `pty-start handler` 8714 -> 9289 bytes. The same spread, its comment, and the one line that
//                         computes `paneStatusEnv`.
//
// RE-PINNED AGAIN for REVISION 2, after a Full-class VERDICT: FAIL. Exactly one region moved again:
//   * `pty-start handler` 9289 -> 9913 bytes. The ONLY change is in the `pty.spawn` FAILURE path: it
//                         now calls `paneStatus.releasePane(id)` (plus its comment). `envForPane`
//                         enrols the pane and mints its token BEFORE the spawn is attempted, so a
//                         failed spawn used to strand the single Experiment A slot — under classic
//                         layout the renderer never cleans it up, and every later Claude pane
//                         silently got no status until the app restarted. Enrolment is taken in main,
//                         so it is handed back in main.
//   * `ptyEnv block`      236 bytes — UNCHANGED from revision 1. The environment handed to a PTY was
//                         not touched by revision 2 at all.
//
// What did NOT change across EITHER revision, and is the reason these re-pins are safe to accept:
//   * `fenced-role cwd gate` — byte-for-byte IDENTICAL, same length, same hash as the reviewed base.
//     The credential/fence containment logic has never been touched.
//   * `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'` is still set on every PTY, unchanged and unweakened.
//     Asserted separately below so it cannot be lost in a future re-pin.
//
// RE-PINNED AGAIN for the MAIN-OWNED TURN ADMISSION BUDGET (Blue's turn-accounting OUTCOME B).
// Blue's authorization, verbatim: I SELECT TURN-ACCOUNTING OUTCOME B. THE FOURTH TURN REMAINS
// UNEXPLAINED. NO LIVE PANE-STATUS PROVIDER SESSION IS AUTHORIZED UNTIL THE MAIN-OWNED ADMISSION
// BUDGET IS REVIEWED AND LANDED.
//
// This tripwire fired, which is exactly what it is for. The change is legitimate and is the point of
// the work order: bounding paid turns REQUIRES touching the PTY boundary, because that boundary is
// where a paid prompt becomes a real cost. Two regions moved:
//
//   * `ptyEnv block`      236 -> 271 bytes. ONE substitution, +35 bytes:
//         ...process.env
//     became
//         ...admissionConfig.stripAdmissionEnv(process.env)
//     `stripAdmissionEnv` returns a COPY of the parent environment with every key in
//     ADMISSION_ENV_KEYS removed, so the run id and allowance that bound a pane's paid turns are not
//     present in that pane's environment. Nothing else in the block moved: the scrub, the video-scout
//     key scoping, and the pane-status spread are byte-identical. The key list is asserted complete by
//     admission-budget-config.test.js, which fails if an ENV_* constant is added without being added
//     to the scrub list.
//
//     WHAT THAT DOES NOT MEAN — the earlier wording here drew a false analogy to
//     `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` and implied the pane therefore cannot reach the cost control.
//     It can. Removing those keys prevents their inheritance into the pane environment and nothing
//     more: it does not hide Electron `userData`, it creates no filesystem isolation, `APPDATA` and
//     `USERPROFILE` are still in the child environment, and the ledger filename is a literal in
//     readable repository source. A PTY child runs as the same Windows user as main and has the same
//     access to that file. The admission ledger is an ACCIDENTAL-SPEND control over Blue Helm's input
//     paths, not a boundary against a malicious or compromised same-user process. See the
//     threat-boundary header in app/admission-budget.js.
//
//   * `pty-start handler` 9913 -> 12443 bytes. Three additions, no deletions and no reordering:
//       1. the seven-line comment above `const ptyEnv` explaining the scrub, plus the +35 above;
//       2. a pane-claim block after a successful spawn — the run binds to the FIRST eligible pane,
//          because renderer pane ids are minted at runtime and cannot be known when the plan is
//          parsed at startup. The binding is persisted immutably, so a second pane is refused rather
//          than re-pointed; a refused claim leaves the pane completely ordinary;
//       3. `p.onExit` grew from a one-liner to a block that also calls `admissionBudget.notePaneExit`
//          and `admissionIpc.forgetPane`, so a dead pane's unused allowance is VOIDED rather than
//          left claimable by another pane.
//
// What did NOT change, and is the reason this re-pin is safe to accept:
//   * `fenced-role cwd gate` — byte-for-byte IDENTICAL again: 1354 bytes, sha ae9dce92…, the same
//     value as the ORIGINAL reviewed base. The credential/fence containment logic has still never
//     been touched by any of these three re-pins.
//   * `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'` is still set on every PTY, unchanged and unweakened
//     (asserted separately below).
//   * The spawn itself, its arguments, the cwd resolution, and the video-scout validation path are
//     all unmoved.
//
// Prior hashes, retained so every reviewed base stays reproducible:
//   ptyEnv block      213  b83cd467dc52406d7c402d89864f39f3bc71639516987ff2768902de273c0820  (base)
//   ptyEnv block      236  cd1007432e476ed49e99383c44b18dabcc817b085f078327b9dd1b61eefb7415  (rev 1/2)
//   pty-start handler 8714 21c9ab2fc8be096a2be0ec0609070ac74c2d94a5fc6125c2b16e2b3f3e45e421  (base)
//   pty-start handler 9289 abe919c44da95b76df1cc5b4547aad5ccba83a24c4c3ab1d0f77f2e6454d4d53  (rev 1)
//   pty-start handler 9913 67cb161c6dea42ca9b8be3bc87f783e264a7cab8d73607cdd0d79747fbba8c73  (rev 2)
//
// NOT RE-PINNED for the QUICK LINKS INTEGRATION REBASE — and that is the finding, not an omission.
//
// The admission branch was rebased from a2121ca3 onto main 5bbe3635 ("Merge Quick Links Release 1.0").
// A rebase can silently drop a side, so all three regions were recomputed INDEPENDENTLY from the raw
// bytes of four separate revisions rather than inferred from the fact that this file still passes:
//
//   revision                                  fenced-role gate      ptyEnv block      pty-start handler
//   a6bba64b  original reviewed base          1354 / ae9dce92…      213 / b83cd467…    8714 / 21c9ab2f…
//   5bbe3635  main, Quick Links landed        1354 / ae9dce92…      236 / cd100743…    9913 / 67cb161c…
//   5f8cb59d  admission, pre-rebase           1354 / ae9dce92…      271 / 2a399a98…   12443 / b5fe654e…
//   (this)    admission, post-rebase          1354 / ae9dce92…      271 / 2a399a98…   12443 / b5fe654e…
//
// Two things are proven by that table, and neither was taken on trust:
//   1. Quick Links did not touch this boundary. At 5bbe3635 the ptyEnv block and the pty-start handler
//      still carry the EXACT revision-2 values (236 / cd100743… and 9913 / 67cb161c…) that predate the
//      admission work entirely. The claim "Quick Links did not modify pty-start" is therefore measured,
//      not assumed from the merge's file list.
//   2. The rebase composed rather than replaced. Post-rebase, both moved regions equal the pre-rebase
//      admission values byte-for-byte, so the admission delta survived the rebase intact and no Quick
//      Links content was displaced from inside these regions.
//
//   * `fenced-role cwd gate` — 1354 bytes, sha ae9dce92…, IDENTICAL at all four points above, which
//     now includes both the Quick Links merge and this rebase. The credential/fence containment logic
//     has never been touched by any revision, by either feature, or by the integration between them.
//
// RE-PINNED (fourth time) for the ADMISSION LEDGER THREAT-BOUNDARY CORRECTION.
// Blue's authorization, verbatim:
//   I ACCEPT THE ADMISSION LEDGER AS AN ACCIDENTAL-SPEND CONTROL, NOT A SECURITY BOUNDARY AGAINST A
//   MALICIOUS OR COMPROMISED SAME-USER PANE. CORRECT THE FALSE PROVIDER-INACCESSIBILITY CLAIMS,
//   REMOVE THE UNREACHABLE ROLLBACK GUARD, AND RETURN FOR FULL REVIEW.
//
// EXACTLY ONE REGION MOVED, AND THE CHANGE IS COMMENT-ONLY:
//   * `pty-start handler` 12443 -> 13170 bytes. The comment above `const ptyEnv` was corrected: it
//     used to say the child "must not be able to read, and therefore must not be able to reason about
//     or rewrite" its own budget configuration, which overstated what stripping environment keys
//     achieves. The replacement states plainly that the strip removes the run-id and allowance keys
//     from the inherited pane environment and nothing more — no `userData` concealment, no filesystem
//     isolation, and no
//     implication that `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` prevents a same-user process from reaching
//     the ledger.
//
// NO EXECUTABLE STATEMENT IN THIS REGION CHANGED. That is the load-bearing claim of this re-pin, and
// it is independently checkable two ways:
//   1. `ptyEnv block` is STILL 271 / 2a399a98… — byte-identical to the previous pin. The environment
//      actually handed to a PTY was not touched at all, because the corrected text sits ABOVE the
//      `const ptyEnv = {` anchor and therefore outside that region while remaining inside the wider
//      pty-start region.
//   2. `fenced-role cwd gate` is STILL 1354 / ae9dce92… — the same value as the ORIGINAL reviewed
//      base, now across four re-pins, two features and one rebase.
// The +727 bytes are the net comment delta. Every content assertion below still passes unchanged.
//
// Prior hash for the region that moved, retained:
//   pty-start handler 12443 b5fe654e0d638de756079e7a0d67fa1fbba134f40f9d99a189091df9f1c7a945  (rev 3)
//
// RE-PINNED (fifth time) for the PROTECTIVE ADMISSION STATE-MACHINE CORRECTION.
// The fenced-role gate and ptyEnv executable block remain byte-identical. The wider pty-start handler
// intentionally changes admission composition: the pure launch policy now distinguishes absent from
// invalid configuration, selects only eligible Claude panes, refuses launch-time prompts, durably
// claims before spawn, and closes/voids a claimed run when spawn fails. Generic/admitted PTY bytes now
// converge in admission-pty-boundary.js, outside this region, behind a private main-local capability.
// Prior threat-correction hash retained:
//   pty-start handler 13170 eb3c26968e6c447f15b4e5ccbe2c999912d189213ed006615efc25938738dfe0  (rev 4)
//
// RE-PINNED (eighth time) for P1 FENCED-ROLE ENVIRONMENT CONTAINMENT. The one PTY environment
// literal moved into the pure, dynamically tested buildPtyEnv module. main now computes the standing
// fenced-role predicate, passes process.env as INPUT rather than spreading it, and hands the returned
// ptyEnv to the same single pty.spawn sink. The wider handler is shorter because stale prototype and
// setx-residue commentary was replaced by the precise P1 boundary and explicit-injection ordering.
//
// What did NOT change:
//   * `fenced-role cwd gate` remains 1326 / 9a1255f1... byte-for-byte identical.
//   * pane-status enrollment still occurs before environment construction, and the exact returned
//     paneStatusEnv is passed as builder input; the builder copies only the two exact transport keys
//     whose values are strings.
//   * the spawn executable, argv, cwd, failure cleanup, and one pty.spawn sink remain in place.
//
// Previous production pins retained:
//   ptyEnv block      265   b0bc588013e85de54042a0f19f30d187d8fcd22c2fec5f4e9596ad3527e1b77d
//   pty-start handler 14993 03eab4cd2bd2fd44c182ad3901b5735696c76fbf4a9345ebb49f1db161c7a30b
//
// REVISION 1, authorized by Blue after the first app gate: the executable statements and ptyEnv
// block remain byte-identical. The handler comment restores the admission ledger's required positive
// threat-boundary statements (inherited-key effect, APPDATA/USERPROFILE visibility, and
// ACCIDENTAL-SPEND classification) after admission-budget.test.js correctly rejected their omission.
// Pre-revision P1 handler pin retained: 12808 /
// 658100cfb25734f0efb9d87997efd249fcaa0576f69e354c3b2440afc4802814.
//
// RE-PINNED (ninth time) for P1 REVISION 6 COMMENT ACCURACY. Before main.js was edited, the handoff
// pre-registered that the 1326-code-unit cwd gate and 229-code-unit executable ptyEnv block MUST remain exact,
// while the full handler MUST move because it includes the inaccurate comment. The old pin then
// failed exactly that way: gate and block passed; only the handler reported 13484 !== 13205 and a
// changed hash. The main.js-only R6 artifact is the independent evidence: it contains only comment
// lines correcting construction order and the two-key/string-value pane-status boundary. No
// executable statement changed. The immutable pins remeasured exactly as predicted:
//   fenced-role cwd gate 1326 / 9a1255f1e81e0a9e4e289ab15380707dd6bcc1d410ffd16f44adddb99b16f8c6
//   ptyEnv block         229 / 18cf42b434ee922ee61194d9316150c0b766591e063d0b0545f6aebc8d85cb54
// Previous handler pin retained:
//   pty-start handler 13205 / 14d3ae60ed6ea32e4231fdef7d0979e160207b0580466f53178a4b9f86098486
//
// RE-PINNED (tenth time) for P1 REVISION 7 COMMENT ACCURACY. The existing tripwire was run before
// this pin changed: the 1326-code-unit cwd gate and 229-code-unit executable ptyEnv block passed;
// only the handler failed at 13566 !== 13484 plus its changed hash. A dedicated main.js-only diff
// from f4f0814 is required to prove the handler delta changes comment lines only. The comment now
// states the printable-ASCII unfenced-name boundary, derived reservation union, and ordering-
// independent argument; it retires the exact-pre-P1 and duplicate-order claims.
// Previous handler pin retained:
//   pty-start handler 13484 / ab6f6cd37752029c52d4a89fb99331a319f8b032a011b297d78d22beeafea161
// ---------------------------------------------------------------------------------------------

// Region definitions: start/end anchors, expected UTF-16 code-unit length, and UTF-8 SHA-256.
const REGIONS = [
  {
    name: 'fenced-role cwd gate',
    // RE-PINNED (fence completion). The start anchor is now the CLASSIFIED verdict rather than the
    // renderer-field predicate, and the two refusal strings became bounded reason CONSTANTS: the
    // previous messages interpolated declaredCwd / resolvedCwd / resolvedRoot into the Logs tab and
    // the renderer error channel, which cannot coexist with a payload-free refusal. The CONTAINMENT
    // LOGIC is unchanged — same realpath resolution, same win32 case fold, same
    // startsWith(root + path.sep) prefix rule, still ordered BEFORE the USERPROFILE fallback.
    // Previous pin retained: 1326 / 9a1255f1e81e0a9e4e289ab15380707dd6bcc1d410ffd16f44adddb99b16f8c6
    //
    // RE-PINNED (fence boundary correction, L1; pre-registered as MUST move). The only executable
    // addition is `fencedCwd = resolvedCwd;` after the declaration is accepted, plus its comment, so the
    // process launches from the same canonical path the definition was resolved from. The containment
    // logic itself is unchanged. The `let fencedCwd = null;` declaration sits just ABOVE this region's
    // start anchor. Behaviourally proven by the junction case in pty-start-authority-main.test.js.
    // Previous pin retained: 1896 / ba003038c21fb4c802fa0d86c0d65dd1e12774f24e57fe6568d15182c36d8de0
    // Launch checks authorize scoped directories and resolve the deployed role before spawning.
    // Previous pin retained: 2183 / 080893bcf88208575975d6cea67703c646b944e9495e625cf82d71520d7b93dc
    // Branch pin: 1834 / bb0ce888...; main's #262 pin over `if (launch.fenced) {`: 1839 / 567c1649...
    // Re-pinned after merging main (#325) on 2026-12-03: main's fenced containment (strict realpath,
    // inside the outputs root) is kept, and this PR adds the prepared-sandbox check, the exact deployed
    // role definition, the role-folder rule and the opening-prompt allowlist; other folders go through
    // main's resolvePtyWorkingDirectory. Region: this PR's start anchor to the S09 comment.
    // Re-pinned for issue #341 (defence in depth): the opening-prompt check now calls the shared
    // isSafeOpeningPrompt (opening-prompt.js, the same allowlist and the same reason), and a
    // prepared sandbox is spent by consumePreparedOutputDir right after the authorizer accepts it, so
    // it launches once (pty-start-authority-main.test.js, "#341"). Containment is unchanged.
    // Previous pin retained: 3265 / c2e6bcc1e6b2e0258ed26f843f9ccaed409ab7d79f93c828ed6cbd016d3906f0
    // Re-pinned for issue #528: the prepared-sandbox bookkeeping moved to prepared-sandboxes.js
    // (preparedSandboxes.consume replaces consumePreparedOutputDir, same rule), and a sandbox this
    // role already spent is refused as `sandbox-already-used` instead of `not-authorized`; any other
    // role still gets `not-authorized` (pty-start-authority-main.test.js, "#528"). Containment and
    // the order of the checks are unchanged.
    // Previous pin retained: 3643 / 6f7ad0e06bd87f5a1d130c3c92f8d405618eb99708536ae016b871d2792a726e
    // Re-pinned for the fence and Page Reader hardening (#687, Codex review): right after the sandbox
    // is spent, a Page Reader pane takes the MCP config page-reader-prepare wrote for that sandbox alone
    // (takePageReaderLaunchConfig) and is refused as `page-reader-config-missing` without one. Only
    // those five lines and the `let pageReaderConfig = null;` declaration (inside this region) are
    // added; containment and the order of the checks are unchanged (the wiring assertions below pin
    // them).
    // Previous pin retained: 4065 / bc28e7afffac1fe065495117b06ddd234e265d53fc53d0defe2e0bc8cacbedc0
    start: "const refuse = (reason) => refuseLaunch('Pane launch', reason);",
    end: '// S09: a resume request',
    utf16Length: 4391,
    sha: '207c7661ec4cfb9bee8a9b029ebf212ca33cf5af94515bf8c089ae37a2681e5a',
  },
  {
    name: 'ptyEnv block',
    // RE-PINNED (fence completion). The anchor was the THIRD copy of the renderer-field predicate and
    // is now the single classified verdict. buildPtyEnv's ARGUMENTS and every P1 environment
    // semantic are unchanged; the behavioural assertions below prove that independently of this hash.
    // Previous pin retained: 229 / 18cf42b434ee922ee61194d9316150c0b766591e063d0b0545f6aebc8d85cb54
    //
    // RE-PINNED (controlled WebFetch grant, run -d case 6; Blue-approved cap path 11). Exactly ONE
    // added line, +33 code units: `    webFetchMode: webFetch.mode,` as a new buildPtyEnv argument.
    // `webFetch` is controlledWebFetchLaunch()'s main-owned result (see the handler note below); the
    // builder emits it only for a fenced pane and only as `https://example.com` or `disabled`, and
    // reserves its name for every pane. Every other argument, the scrub and P1 are byte-identical.
    // Previous pin retained: 184 / f64b6bd93abb18dced7c8d114d3ea82b98349d317878aa84dd04c25f17f7bb7b
    //
    // RE-PINNED (S06, local agents push as ABlueAgent). Added: `const agentPane = isAgentPane(launch);`
    // after `const fencedRole`, and two buildPtyEnv arguments, `agentGit: agentPane,` and
    // `agentGitToken,`. isAgentPane is false for every fenced role and for Video Scout, and buildPtyEnv
    // itself refuses the identity for either (pty-env.test.js and agent-git-env.test.js prove it).
    // Every other argument, the scrub and P1 are byte-identical.
    // Previous pin retained: 217 / 8227036cb1ce84d0c32fd38ff4999c6db71a9625dc6beba26b9a85dd6bec5f08
    // The role launcher passes its checked definition to the env builder.
    // Page-reader navigation adds one buildPtyEnv argument with the app validator's path for the
    // classified fenced page-reader role. page-reader.test.js checks the deployed hook and its launch.
    // Re-pinned after merging main: main's page-reader pin (421) plus the role-definition line (+32).
    // Previous pins: 302 / fc8deeab...; branch 334 / def093a0...; main 421 / 0341bc5c...
    start: 'const fencedRole = launch.fenced;',
    // Re-pinned for S80 part 2, step 4b (#839, a lane pane's receipt), 453 -> 487 code units: one
    // buildPtyEnv argument, `laneReceipt: laneReceipt.env,`, which is undefined for every pane but a
    // Composer lane's. buildPtyEnv emits MAKO_RECEIPT_FILE only for an unfenced, non-Video-Scout,
    // non-apps pane and only as a path receipt-hook.isReceiptFile accepts (pty-env.test.js).
    // Previous pin retained: 453 / ef7d4bf80686b6cb4e08a968ca6536b97a6bc18131840790a27c011b26afa40d
    // Re-pinned for S80 part 2b, step 3c (#917, a lane worker's write token), 487 -> 544 code units:
    // one buildPtyEnv argument, `laneWriter: laneWriter ? laneWriter.env : undefined,`, undefined for
    // every pane but a Composer lane's. buildPtyEnv emits MAKO_WRITE_PIPE and MAKO_WRITE_REF only for
    // an unfenced, non-Video-Scout, non-apps pane, both or neither, and reserves both names for every
    // pane (pty-env.test.js).
    // Previous pin retained: 487 / ca27e148b51f01df947075ce3437d3c7db374ff318591c84686a4efd3ff92036
    // Re-pinned for S80 part 2b, step 4 (#917, a lane worker's ask token), 544 -> 598 code units: one
    // buildPtyEnv argument, `laneAsker: laneAsker ? laneAsker.env : undefined,`, undefined for every
    // pane but a Composer lane's. buildPtyEnv emits MAKO_ASK_PANE_REF only for that lane's unfenced,
    // non-Video-Scout, non-apps, non-Composer pane, as a 64-hex token, and reserves the name for
    // every pane (pty-env.test.js).
    // Previous pin retained: 544 / 38a0c2c5779df53f94854ff94864ae7cf8ef08509ff64dd73b6009a1c5422d1a
    end: 'let p;',
    utf16Length: 598,
    sha: '52705dca68f1de1dc3069ca29342df3d1d706325b018eb709a7ba7b2d02cd2b2',
  },
  {
    name: 'pty-start handler',
    // RE-PINNED (fence completion). The handler now runs the main-owned launch authority as its
    // FIRST statement — trusted sender, then classification — before any log, filesystem read,
    // pane-status enrolment, admission claim, command construction or spawn. The IPC event parameter
    // is consequently `e` rather than `_e`, which moves this region's own start anchor.
    // Previous pin retained: 13566 / da784a2e5c6be38e4daecc0e7fdfaf1f404aacfa5aac2cd01c8f6c2e2235fad9
    start: "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {",
    end: "ipcMain.on('pty-write'",
    // RE-PINNED when Experiment A was retired and production pane status landed. The handler now
    // enrolls the pane through the production controller instead of the prototype's envForPane().
    //
    // RE-PINNED AGAIN (seventh time) for the PANE-STATUS PRODUCTION CORRECTION. Exactly one thing
    // changed inside this region: `p.onExit` now calls `paneStatus.notePaneExit(id)`, so a pane whose
    // PROCESS ended publishes `exited` and has its token revoked immediately, instead of displaying a
    // stale `working` for up to 120 seconds behind a still-valid token. Work Order 1 § F.7 specified
    // that and the previous build dropped it silently. The accompanying comment records why the
    // video-scout run-ID mapping is deliberately NOT touched on the same path.
    //
    // Previous pins, retained so the earlier reviewed bases stay reproducible:
    //   len 13287 / sha 3ad6db301a3fa0e101195f439012ee42ca25ba6b31040b10d0196d23b7141bb3  (CRLF units)
    //   len 13864 / sha 1b6929a2e691c2e418ab529a80411e26f58a1d32a6f08b2ceb1b085e3db96274  (LF units)
    //
    // RE-PINNED (fence boundary correction, L1; pre-registered as MUST move). Three changes inside
    // this region: `let fencedCwd = null;` before the fenced gate, the gate change pinned above, and
    // the spawn cwd selection `fencedCwd !== null ? fencedCwd : <unchanged opts.cwd/USERPROFILE rule>`.
    // The ptyEnv block is byte-identical (184 / f64b6bd9…). M2 and the M1 allowlist live OUTSIDE this
    // region (classifier and policy modules), and so does the L2 probe (above the handler).
    // Previous pin retained: 14805 / cbe2f345015245108e84656014f9e66c6a3c1eb187c866a1255ce2e9ae649376
    //
    // RE-PINNED (controlled WebFetch grant, run -d case 6; Blue-approved cap path 11). The grant must
    // depend on whether THIS pane is the admission-controlled one, which is known only after
    // prepareAdmissionPaneLaunch claims it. Changes inside this region, 15225 -> 15987 code units:
    //   1. the non-video `else { const run = buildAgentCommand(opts, launch); ... }` branch was removed
    //      from before the claim, leaving the video-scout `if` closed on its own;
    //   2. after `admissionPaneClaimed = ...`, a commented `const webFetch = controlledWebFetchLaunch({
    //      fenced, role, controlled })` built from the classified verdict and the claim's own result
    //      only, followed by `if (!launch.videoScout) { buildAgentCommand(opts, launch, webFetch) ... }`
    //      — the same command construction, moved (that branch contains no refusal, so no refusal
    //      changes order);
    //   3. the ptyEnv block's one added `webFetchMode` argument (pinned above) and the matching words
    //      in the comment above `const fencedRole`.
    // The fenced-role cwd gate is byte-identical (2183 / 080893bc…). The sender gate, classification,
    // admission claim and refusal paths, spawn sink, cwd selection and failure cleanup are unchanged.
    // Previous pin retained: 15225 / 128aecaefc5fe7a9332d5fb3ff6e281c6f7bf69ded8ceed153421895de94f1d5
    //
    // RE-PINNED (S06, local agents push as ABlueAgent), 15987 -> 16623 code units. Changes inside this
    // region: the ptyEnv block's agent-git lines (pinned above); `agent-git=<ABlueAgent|no-token|n/a>`
    // appended to the `env built` log line (a constant, never the token); and one visible main-error
    // notice per run when an agent pane starts without the token. The sender gate, classification,
    // fenced-role cwd gate, admission claim, spawn sink and failure cleanup are unchanged.
    // Previous pin retained: 15987 / b47bba25ac869e5b9acf87d7bd6158f799df4a8f9cd2df5d8365ae7e07dc3d2c
    //
    // RE-PINNED (S08, session memory 1), 16623 -> 17354 code units. Changes inside this region, all
    // additions: `const claudeSessionId = <role or claude CLI pane> ? crypto.randomUUID() : null;` just
    // before the command is built, passed as buildAgentCommand's fourth argument (a main-minted UUID,
    // re-checked as one before it is spliced in); a `recordStart` block after `ptys.set(id, p)`, so
    // only a spawned pane is recorded, through the throw-proof `sessionMemoryCall`; and one
    // `stopPaneSession(id, EXITED, claudeSessionId)` call in `p.onExit`, which closes only this launch's
    // own session. The
    // sender gate, classification, fenced-role cwd gate, admission claim, WebFetch decision, ptyEnv
    // block, spawn sink and failure cleanup are unchanged. The S08 assertions at the end of this file
    // pin the new wiring.
    // Previous pin retained: 16623 / b0f27ef86d23317389cca04e57810dba1534a468f3bac9d1187311ccc7871ebc
    //
    // RE-PINNED (S09, session memory 2: Resume or Start fresh), 17354 -> 18861 code units. Changes
    // inside this region: right after the spawn cwd is chosen, and before the admission claim, a
    // `sessionResume.checkResume({...})` call whose refusal is a visible `Resume refused [<reason>]`
    // line and `{ ok:false }` with nothing spawned; `claudeSessionId` takes the checked
    // `resumeSessionId` (main's own copy from session memory) before falling back to the S08 mint;
    // buildAgentCommand gets a fifth argument, `resumeSessionId !== null`; and after the spawn a
    // resumed session calls `recordResume` instead of `recordStart`, plus one bounded log line, and is
    // kept in paneSessions even if its record couldn't be reopened (so it still counts as running). The
    // sender gate, classification, fenced-role cwd gate, admission claim, WebFetch decision, ptyEnv
    // block, spawn sink and failure cleanup are unchanged. The S09 assertions at the end of this file
    // pin the new wiring.
    // Previous pin retained: 17354 / 1ed564dea4af33f5dbe7afcb47b0d0cb2178ff1fb289a60b2e37a3d078581b2d
    // Launcher input and role source checks run before the admission claim and spawn.
    // Page-reader navigation adds the argument pinned above and rewords the env comment.
    // Previous pins: 18861 / 790e4fa2...; branch 16824 / a3e67026...; main 18721 / 3376aed5...
    // Branch pin after merging #331: 16964 / d40b506a...; main's #325 pin: 18369 / b1ff8254...
    // Re-pinned after merging main (#325, #323) on 2026-12-03: main's pane-ID reservation, its input
    // checks, cwd resolution, shell -NoProfile start, refusal paths and exit guard, plus this PR's
    // launch-folder, role-definition and opening-prompt checks (the region above).
    // Re-pinned for PR #419 (X video posts, Blue 2026-12-05: "Add it in 1.1"): the one change in this
    // region is the invalid-video-URL Logs text, "(YouTube/Vimeo)" -> "(YouTube, Vimeo or X)".
    // Previous pin retained: 18705 / 473d10b267be261da8f29acc1f7ca5961c70172b4891ad8bde6da1231412fd8f
    // Re-pinned for issue #341: the fenced-gate changes pinned above, and buildAgentCommand's call is
    // wrapped so a builder refusal hands back the admission claim (closeAfterFailedSpawn) and refuses
    // visibly instead of throwing out of the handler (opening-prompt.test.js checks the wiring).
    // Previous pin retained: 18711 / bc1869068294ab6d1b71e8ba4249ed73e22852b4a1d82d0fbdb64dadd2c15afe
    // Review run 1 of #497: a builder bug's refusal keeps the error's name and message as one bounded
    // Logs detail. Branch pin before it: 19535 / 013404279c6738e78a30f751a97825f617d7b6e555cd3000cfe52f87aa664c2a
    // Re-pinned for issues #528 and #510 together (the `main` merge after #530), 19832 -> 20708 code units (#528's 20254 plus #510's 454).
    // #528 (merged in #530): only the fenced-gate change pinned above. #510: the success return becomes
    // `{ ok: true, id, switchMode }`, where `switchMode = modeToSwitchTo(launch)` (app/authority-level.js:
    // 'auto' only for an unfenced Claude pane at High that is not a read-only role, else null), plus its
    // comment and one bounded log line naming that mode. Only the reply to the renderer changes for #510:
    // the sender gate, classification, admission claim, command, ptyEnv block, spawn sink, failure
    // cleanup and exit path are unchanged, and the env scrub stays on (asserted below).
    // authority-launch-paths.test.js pins the new wiring.
    // Previous pin retained: 19832 / ac56703f92a0ae6adb15a3b79109cf6f623946efb02388936f8a85728ea53cd8
    // Re-pinned for issue #596 item 2 (comment accuracy only), 20708 -> 20780 code units: the #510
    // comment above `switchMode` now adds that the pane is neither a read-only role nor Video Scout, as
    // modeToSwitchTo already checks. Measured before the pin changed: this handler failed at
    // 20780 !== 20708 plus its hash, every other region passed, and the handler with its `//` comment
    // lines removed is identical to main b9e8f66's.
    // Previous pin retained: 20708 / 0ecf01bcd690cdd34d6c2c2d5c6bf0722e53fd8ddad4f1e79e44cb80293aab62
    // Re-pinned for the fence and Page Reader hardening (#687, Codex review), 20780 -> 21124 code
    // units: the fenced-role cwd gate change above, the `let pageReaderConfig = null;` declaration, and
    // buildAgentCommand's new last argument, `pageReaderConfig`. Nothing else in the handler changed.
    // Previous pin retained: 20780 / 998e29a20205f52e30c693232c47ea8678117aeeb45f1b8340362b5698a77165
    // Re-pinned for "Closing Mako with several agents open can crash it" (node-pty 1.2.0-beta.19),
    // 21124 -> 21740 code units: onData sets `paneHasPrinted`, and onExit takes `exit` and, for a pane
    // that never printed, logs paneExitBeforeOutputLine (app/pane-exit-note.js) and sends it on
    // main-error, because beta.19 ends a failed ConPTY start as an exit where beta.12 threw to
    // uncaughtException. That line comes after the explicit-close guard; the sender gate,
    // classification, admission claim, command, ptyEnv block, spawn sink and failure cleanup are
    // unchanged (app/pane-exit-note.test.js pins the new wiring).
    // Previous pin retained: 21124 / 58f4ebe5feb6f7a5f2bb1c271bae97a66cf86e2cef71010ab5a4fef4e6ed4ae1
    // Re-pinned for S80 part 2, step 3b (#839, a Composer lane's pane), 21740 -> 22820 code units.
    // The handler's body moved, unchanged, into `function startPtyPane(e, opts, id, lane)`, and the
    // `ipcMain.handle('pty-start', ...)` dispatcher (this region's new start anchor, so the hash covers
    // it) first checks the sender with launcherGate, refusing with the gate's own reason as the launch
    // authority did (ipc-gate-coverage.test.js reads it), then sends a call with no fourth argument to
    // startPtyPane with `lane` null, exactly as before, and a call naming
    // a lane request to app/composer/lane-pty-start.js, which checks the sender, claims the request
    // once, builds the opts in main and calls startPtyPane with them. Inside the body, two additions:
    // after the resume check, `laneSessionId` (the lane's adapter-minted UUID, only for a role pane)
    // with a `lane-session-running` refusal for one already running, and `|| laneSessionId` in the
    // claudeSessionId choice ahead of the S08 mint. The sender gate, classification, fenced-role cwd
    // gate, resume check, admission claim, WebFetch decision, command, ptyEnv block, spawn sink, failure
    // cleanup and exit path are unchanged; app/composer/lane-pty-start.test.js pins the new wiring.
    // Previous pin retained: 21740 / c6b85279fcf12c6f1cfabcb5b801335c901b242fee01befb098c1705f95412ea
    // Previous pin retained: 22820 / dd443864b8bae8bec94b89b04290c7b1c407353c66febd1eb553c635f9ba1bec (#839 before main's S96 merge)
    // Re-pinned for S96 (connected apps off at every launch), 21740 -> 21945 code units: one comment
    // line and two statements just before the admission claim, `definition = appsOffDefinition(launch,
    // definition);` and its visible refusal. appsOffDefinition (outside this region) merges the
    // apps-off switches into the launch's one --settings (app/connector-launch.js). Nothing else in
    // the handler changed; the S96 assertions at the end of this file pin the new wiring.
    // Previous pin retained: 21740 / c6b85279fcf12c6f1cfabcb5b801335c901b242fee01befb098c1705f95412ea (main after #815; S96's 205 code units added on top)
    // Previous pin retained: 21945 / 59253cc8183abc4eea3d4941d08a0d59ad5a2b094c5c64c2a80ad344f5477842 (main after #750)
    // Re-pinned for #839's merge of main after #750 (S96), 22820 -> 23025 code units: both changes
    // above together and nothing else. The handler is #839's startPtyPane with S96's two statements
    // (`definition = appsOffDefinition(launch, definition);` and its visible refusal) just before the
    // admission claim, so a Composer lane's pane gets the apps-off settings like any other launch.
    // Previous pin retained: 23025 / 512a097d892a09d7b45aad684448eeae8bc8fe1852b6afc996d448faff157af3 (#839 after main's S96 merge)
    // Re-pinned for S80 part 2, step 4b (#839, a lane pane's receipt), 23025 -> 23320 code units:
    // just before S96's appsOffDefinition, one comment line and three statements, `const laneReceipt =
    // laneReceiptPart(lane, launch, id, definition);`, its visible refusal, and `definition =
    // laneReceipt.definition;`, plus the ptyEnv block's one new argument above. laneReceiptPart
    // (outside this region) returns the definition unchanged for every pane with no lane, so an
    // ordinary pane's launch is as before; for a lane's role pane it adds the receipt Stop hook to the
    // one --settings, which appsOffDefinition then merges with the apps-off switches. Nothing else in
    // the handler changed; app/composer/lane-receipt.test.js pins the new wiring.
    // Previous pin retained: 23320 / f973bcf59d65cc3206c643845e6f32528127c25bd2053bb139bc3e04c2f1162e
    // Re-pinned for S80 part 2b, step 3c (#917, a lane worker's write token), 23320 -> 24290 code
    // units, all additions: after the command is built, `const laneWriter = lane ?
    // composerApp.openLaneWriter(id) : null;` with a visible `lane-writer-refused` refusal that first
    // hands back the admission claim (closeAfterFailedSpawn, as a builder refusal does); the ptyEnv
    // block's one new argument above; and `if (laneWriter) composerApp.closeLaneWriter(id);` in the
    // failed-spawn path and in p.onExit, each with a comment line. `lane` is null for every pane but
    // a Composer lane's, so an ordinary pane's launch is as before. The sender gate, classification,
    // admission claim, command, spawn sink and the rest of the failure cleanup and exit path are
    // unchanged; app/composer/lane-receipt.test.js pins the new wiring.
    // Previous pin retained: 24290 / 8f2f70047ed8cd0330d8ba66e96c1c6956edd5a60aaea904a057e8cae99432b7
    // Re-pinned for S80 part 2b, step 4 (#917, a lane worker's ask token), 24290 -> 25141 code units,
    // all additions: right after the write token, `const laneAsker = lane ?
    // composerApp.openLaneAsker(id) : null;` with a visible `lane-asker-refused` refusal that first
    // revokes the write token and hands back the admission claim; the ptyEnv block's one new argument
    // above; and `if (laneAsker) composerApp.closeLaneAsker(id);` in the failed-spawn path and in
    // p.onExit, next to the write token's. `lane` is null for every pane but a Composer lane's, so an
    // ordinary pane's launch is as before; app/composer/lane-receipt.test.js pins the new wiring.
    utf16Length: 25141,
    sha: '24928560ac10cbc8e4aa563a714b13510a9d892c66e3bb93160ab8278d03f7ba',
  },
];

for (const r of REGIONS) {
  const seg = slice(r.start, r.end);
  if (seg === null) { assert(false, `region present: ${r.name}`); continue; }
  assert(seg.length === r.utf16Length,
    `${r.name}: UTF-16 code-unit length unchanged (${seg.length} === ${r.utf16Length})`);
  assert(sha(seg) === r.sha, `${r.name}: sha256 byte-for-byte unchanged from reviewed base`);
}

// CONTENT assertions that survive any future re-pin. The pure builder is exercised here rather than
// matching comments that merely mention the intended behavior.
{
  const ordinary = buildPtyEnv({ baseEnv: {}, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  assert(ordinary.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1',
    'the production builder sets CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 on every PTY');
  const video = buildPtyEnv({
    baseEnv: { GEMINI_API_KEY: 'ambient' }, fencedRole: false, videoScout: true,
    geminiKey: 'explicit', paneStatusEnv: {},
  });
  assert(video.GEMINI_API_KEY === 'explicit',
    'the production builder gives Video Scout the explicit main-issued key, not ambient residue');
  const fenced = buildPtyEnv({
    baseEnv: { GEMINI_API_KEY: 'ambient' }, fencedRole: true, videoScout: false, paneStatusEnv: {},
  });
  assert(!Object.prototype.hasOwnProperty.call(fenced, 'GEMINI_API_KEY'),
    'the production builder gives a fenced non-Video-Scout pane no Gemini key');
}
assert(src.indexOf('const ptyEnv = buildPtyEnv({') !== -1,
  'main.js obtains the real ptyEnv from the production builder');
// The pane-status addition must remain a no-op-by-default spread, not an unconditional injection.
// Production form: the controller ENROLLS the pane and returns { ok, env }; a refusal yields {} and the
// pane launches with no status environment at all. Previous prototype form, retained for provenance:
//   const paneStatusEnv = paneStatus.envForPane(opts);
assert(src.indexOf('const paneStatusEnrollment = paneStatus.enrollPane(id);') !== -1,
  'the pane is enrolled through the production controller');
assert(src.indexOf('const paneStatusEnv = paneStatusEnrollment.ok ? paneStatusEnrollment.env : {};') !== -1,
  'and a refused enrolment contributes an EMPTY env rather than blocking the spawn');
assert(!/BLUE_HELM_PANE_STATUS_PANE_REF\s*:/.test(src),
  'main.js never writes a literal pane-status token into ptyEnv (the store mints it)');
// Revision 2 content assertions — the reason THIS re-pin happened, pinned as behaviour so the next
// re-pin cannot quietly drop them along with the hash.
{
  const failTail = src.slice(mustFind(src, 'pty-start: pty.spawn FAILED', 'spawn-failure block'));
  const failBlock = failTail.slice(0, mustFind(failTail, "return refusePty('pty-start', 'spawn-failed')", 'spawn-failure block end'));
  assert(failBlock.indexOf('paneStatus.releasePane(id)') !== -1,
    'a failed pty.spawn releases the pane-status enrolment in main\'s own failure path');
}
// Production form: the version is DISCOVERED by an injected resolver that runs the application's own
// command-resolution path, and the gate is exact-match and fail-closed. Never a hard-coded version.
// Previous prototype form, retained for provenance:  paneStatus.setObservedVersion(
assert(/resolveVersion:\s*\(\)\s*=>/.test(src),
  'main.js injects a version RESOLVER into the pane-status controller');
// CORRECTED (advisory review, finding 3). The previous assertion here pinned
// `AGENT_CMD.claude, ['--version']` — an execFile from Electron main — and called that "the SAME
// executable a pane launches". It was not: main resolves against main's PATH, while the pane resolves
// inside a PowerShell that loads the user's profile. The assertion was therefore pinning the defect in
// place and would have blocked the fix. It is replaced by a STRICTLY STRONGER one: the resolver must
// go through the pane-equivalent PowerShell path, and the direct-exec form must be gone.
assert(/createClaudeVersionResolver\(\{/.test(src),
  'and it discovers the version through the pane-equivalent PowerShell resolver');
assert(/commandName:\s*AGENT_CMD\.claude/.test(src),
  'resolving the same bare command name a pane launches, never a hard-coded path');
assert(src.indexOf("AGENT_CMD.claude, ['--version']") === -1,
  'NEGATIVE CONTROL: main.js no longer execs the bare command directly from the Electron process');
assert(!/supportedVersions\s*:\s*\[/.test(src),
  'main.js does not hard-code a supported-version list — that lives in pane-status-version.js');
assert(!/createPaneStatusPrototype\(\{[\s\S]{0,400}?observedVersion/.test(src),
  'and never hard-codes observedVersion at construction');

// TURN ADMISSION BUDGET content assertions — the reason THIS re-pin happened, pinned as behaviour so
// the next re-pin cannot quietly drop them along with the hash. A hash says something moved; these say
// whether the cost control is still wired.
assert(src.indexOf('baseEnv: process.env,') !== -1,
  'main.js passes process.env only as builder input, never as a spread at the sink');
{
  const envStart = mustFind(src, 'const fencedRole = launch.fenced;', 'ptyEnv block');
  const envBlock = src.slice(envStart, src.indexOf('let p;', envStart));
  assert(!/\.\.\.process\.env\b/.test(envBlock),
    'the main.js ptyEnv block never spreads raw process.env');
  assert(envBlock.indexOf('baseEnv: process.env,') > envBlock.indexOf('const ptyEnv = buildPtyEnv({'),
    'process.env is passed inside the bounded buildPtyEnv call');
  assert(envBlock.length > 0, 'the ptyEnv region actually resolved (mustFind guards the anchor)');
}
assert(/prepareAdmissionPaneLaunch\(\{/.test(src),
  'pty-start delegates pre-spawn eligible-pane claiming to the protective launch policy');
assert(/admissionBudget\.notePaneExit\(id\)/.test(src),
  'a pane exit voids the remaining allowance rather than leaving it claimable');
assert(!/admissionBudget\.(setAllowance|reset|refund|grant|certify)\b/.test(src),
  'main.js never calls a mutation that could restore or extend an allowance (none exists)');

// FENCE BOUNDARY CORRECTION (L1) content assertions — pinned as wiring so a future re-pin cannot drop
// them with the hash. The fenced branch records the canonical cwd it resolved from, and the spawn cwd
// uses it for fenced launches; other launches require their own directory authorization. #330: a fenced
// folder must also be a sandbox prepared for that role, and every role pane gets its exact deployed
// definition after its folder is approved.
{
  const gateStart = mustFind(src, 'if (launch.fenced) {', 'fenced gate');
  const gate = src.slice(gateStart, mustFind(src, '// Never spawn into a missing directory', 'fenced gate end'));
  const assignAt = gate.indexOf('fencedCwd = resolvedCwd;');
  const fencedDefinitionAt = gate.indexOf('definition = ptyStartAuthority.authorizeRole({ role: launch.role }, true);');
  const sandboxAt = gate.indexOf('const sandbox = launcherAuthorizer.authorize(declaredCwd, { sandboxRole: launch.role });');
  assert(assignAt !== -1 && fencedDefinitionAt !== -1 && assignAt > fencedDefinitionAt,
    'L1: the fenced branch records resolvedCwd only AFTER the deployed definition was accepted');
  assert(sandboxAt !== -1 && sandboxAt > gate.indexOf("return fenceRefuse('fenced-cwd-outside-outputs-sandbox');")
    // #528: every refusal from the authorizer still refuses; only its reason may become
    // `sandbox-already-used`, for the role that spent the sandbox.
    && gate.includes("if (!sandbox.ok) {\n      const spent = sandbox.reason === 'not-authorized' && preparedSandboxes.wasSpent(resolvedCwd, launch.role);\n      return refuse(spent ? 'sandbox-already-used' : sandbox.reason);\n    }")
    && gate.includes("if (!equalLaunchPaths(sandbox.dir, resolvedCwd)) return refuse('not-authorized');")
    && fencedDefinitionAt > sandboxAt,
    'a fenced folder inside the outputs root must also be a sandbox prepared for its role, before its definition is read');
  assert(src.includes("const workingDir = fencedCwd !== null ? { ok: true, dir: fencedCwd }\n    : resolvePtyWorkingDirectory(opts.cwd, launch)")
    && src.includes('const cwd = workingDir.dir;'),
    'L1: fenced launches spawn from the canonical cwd; other launches resolve an authorized directory');
  const tail = src.slice(mustFind(src, '// Never spawn into a missing directory', 'cwd selection'),
    mustFind(src, '// S09: a resume request', 'cwd selection end'));
  assert(tail.indexOf("return refuse('role-folder-missing');") !== -1
    && tail.indexOf("return refuse('role-folder-missing');") < tail.indexOf('resolvePtyWorkingDirectory(opts.cwd, launch)'),
    'a role pane with no folder is refused before any home-folder default');
  assert(tail.indexOf('definition = ptyStartAuthority.authorizeRole({ role: launch.role }, false);')
    > tail.indexOf('const cwd = workingDir.dir;'),
    'an unfenced role definition is resolved after its folder is authorized');
}

// PAGE READER per-launch config (#687, Codex review) — pinned as wiring so a future re-pin cannot drop
// it with the hash. The config is taken only after the sandbox is spent, only by the page-reader role, a
// missing one refuses, and the builder gets it as its last argument rather than a shared path.
{
  const hStart = mustFind(src, "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {", 'pty-start handler');
  const handler = src.slice(hStart, mustFind(src, "ipcMain.on('pty-write'", 'pty-start handler end'));
  const consumeAt = handler.indexOf("if (!preparedSandboxes.consume(sandbox.dir, launch.role)) return refuse('not-authorized');");
  const takeAt = handler.indexOf("if (launch.role === pageReaderMod.ROLE) {\n      pageReaderConfig = takePageReaderLaunchConfig(sandbox.dir);\n      if (!pageReaderConfig) return refuse('page-reader-config-missing');\n    }");
  assert(consumeAt !== -1 && takeAt > consumeAt && takeAt < handler.indexOf('definition = ptyStartAuthority.authorizeRole('),
    'Page Reader: the per-launch config is taken after the sandbox is spent, before the role definition, and a missing one refuses');
  assert((handler.match(/takePageReaderLaunchConfig\(/g) || []).length === 1 && !/opts\.pageReader/.test(handler),
    'Page Reader: the handler takes the config once and never from the renderer');
  const builder = src.slice(mustFind(src, 'function buildAgentCommand(', 'buildAgentCommand'),
    mustFind(src, '// Video-scout: download a video', 'buildAgentCommand end'));
  assert(builder.indexOf('pageReaderMod.pageReaderCliArgs(pageReaderConfig)') !== -1 && !/pageReaderMcpConfigPath/.test(src),
    'Page Reader: the builder uses the per-launch config; no shared config path is left in main');
}

// CONTROLLED WEBFETCH content assertions — pinned as wiring so a future re-pin cannot drop them with the
// hash. The grant is decided only after the admission claim, only from main-owned values, and the
// command is built exactly once, after that decision.
{
  const hStart = mustFind(src, "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {", 'pty-start handler');
  const handler = src.slice(hStart, mustFind(src, "ipcMain.on('pty-write'", 'pty-start handler end'));
  const claimAt = handler.indexOf('admissionPaneClaimed = admissionLaunch.controlled === true;');
  const decideAt = handler.indexOf('const webFetch = controlledWebFetchLaunch({');
  const buildAt = handler.indexOf('buildAgentCommand(opts, launch, webFetch, claudeSessionId, resumeSessionId !== null, definition, pageReaderConfig)');
  assert(claimAt !== -1 && decideAt > claimAt && buildAt > decideAt,
    'WebFetch: the claim, then the grant decision, then the command — in that order');
  assert((handler.match(/buildAgentCommand\(/g) || []).length === 1,
    'WebFetch: the handler builds the command exactly once (no pre-claim copy survives)');
  const decide = handler.slice(decideAt, handler.indexOf('});', decideAt));
  assert(decide.indexOf('fenced: launch.fenced === true,') !== -1
    && decide.indexOf('role: launch.kind === LAUNCH_KIND.ROLE ? launch.role : null,') !== -1
    && decide.indexOf('controlled: admissionLaunch.controlled === true,') !== -1
    && decide.indexOf('opts.') === -1,
    'WebFetch: the decision reads only the classified verdict and the claim result, never opts');
}

// S08 SESSION MEMORY content assertions — pinned as wiring so a future re-pin cannot drop them with
// the hash. The session ID is minted in main, after the WebFetch decision, only for Claude panes; it is
// recorded only after a successful spawn; and the command builder accepts only a UUID.
{
  const hStart = mustFind(src, "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {", 'pty-start handler');
  const handler = src.slice(hStart, mustFind(src, "ipcMain.on('pty-write'", 'pty-start handler end'));
  const mintAt = handler.indexOf('const claudeSessionId = resumeSessionId || laneSessionId\n    || ((launch.kind === LAUNCH_KIND.ROLE || (launch.kind === LAUNCH_KIND.CLI && launch.cli === \'claude\'))\n      ? crypto.randomUUID() : null);');
  assert(mintAt !== -1 && mintAt > handler.indexOf('const webFetch = controlledWebFetchLaunch({')
    && mintAt < handler.indexOf('buildAgentCommand(opts, launch, webFetch, claudeSessionId, resumeSessionId !== null, definition, pageReaderConfig)'),
    'S08: the session ID is main-minted (crypto.randomUUID) for role and claude CLI panes, before the command');
  assert((handler.match(/opts\.sessionId|opts\[/g) || []).length === 0,
    'S08: the handler never reads a session ID (or any computed field) from the renderer');
  const startAt = handler.indexOf('sessionMemory().recordStart({');
  assert(startAt !== -1 && startAt > handler.indexOf("tlog('pty-start: pty.spawn END ok');"),
    'S08: a session is recorded only after a successful spawn');
  const builder = src.slice(mustFind(src, 'function buildAgentCommand(', 'buildAgentCommand'),
    mustFind(src, '// Video-scout: download a video', 'buildAgentCommand end'));
  assert(builder.indexOf("const sessionArg = sessionMemoryMod.isSessionId(sessionId)\n    ? (resume === true ? ' --resume ' : ' --session-id ') + sessionId : '';") !== -1,
    'S08/S09: buildAgentCommand splices --session-id (or, for a strict true `resume`, --resume) only for a value that passes the UUID check');
  // S09: the resume check runs after the spawn cwd is chosen and before the admission claim, a refusal
  // returns before anything else, and only main's checked copy of the ID can reach the command.
  const checkAt = handler.indexOf('const resumeCheck = sessionResume.checkResume({');
  assert(checkAt !== -1 && checkAt > handler.indexOf('const cwd = workingDir.dir;')
    && checkAt < handler.indexOf('const admissionLaunch = prepareAdmissionPaneLaunch({'),
    'S09: the resume check runs after the spawn cwd is chosen and before the admission claim');
  const refuseAt = handler.indexOf('if (!resumeCheck.ok) {');
  assert(refuseAt > checkAt && handler.indexOf("return { ok: false, error: resumeCheck.reason };", refuseAt) !== -1
    && handler.indexOf("return { ok: false, error: resumeCheck.reason };", refuseAt) < handler.indexOf('const admissionLaunch = prepareAdmissionPaneLaunch({'),
    'S09: a refused resume returns a refusal before the admission claim (no silent fresh start)');
  assert(handler.indexOf('const resumeSessionId = resumeCheck.sessionId;') > refuseAt
    && (handler.match(/opts\.resumeSessionId/g) || []).length === 3
    && handler.indexOf('requested: opts.resumeSessionId,') !== -1,
    'S09: the renderer value is only compared (checkResume\'s `requested`); the ID used is checkResume\'s');
  const resumeAt = handler.indexOf('sessionMemory().recordResume({ sessionId: claudeSessionId, paneId: id })');
  assert(resumeAt !== -1 && resumeAt > handler.indexOf("tlog('pty-start: pty.spawn END ok');"),
    'S09: a resumed record is reopened only after a successful spawn');
  assert(handler.indexOf('if (rec.ok || resumeSessionId) paneSessions.set(id, claudeSessionId);') > resumeAt,
    'S09: a resumed session counts as running even if its record could not be reopened');
  assert(handler.indexOf('if (claudeSessionId) stopPaneSession(id, sessionMemoryMod.STOP_REASON.EXITED, claudeSessionId);') > handler.indexOf('p.onExit((exit) => {') && handler.indexOf('p.onExit((exit) => {') !== -1,
    'S08: the process exit closes only the session this launch started, as `exited`');
  // The three call sites outside pty-start. Each runs AFTER its kill, so recording can never block one.
  const kill = src.slice(mustFind(src, "ipcMain.on('pty-kill'", 'pty-kill'), src.indexOf('\n});', src.indexOf("ipcMain.on('pty-kill'")));
  const retireAt = mustFind(src, 'function retirePtyPane(', 'retire helper');
  const retire = src.slice(retireAt, mustFind(src, "ipcMain.on('pty-kill'", 'retire helper end'));
  const closeAt = retire.indexOf('stopPaneSession(id, stopReason);');
  assert(kill.includes('retirePtyPane(id, sessionMemoryMod.STOP_REASON.CLOSED);')
    && retire.includes('processTree.killTree(p.pid') && closeAt > retire.indexOf('processTree.killTree(p.pid'),
    'S08: pty-kill closes the record as `closed`, after the tree kill is started');
  const shut = src.slice(mustFind(src, 'function killPaneTreesOnShutdown() {', 'shutdown kill'), src.indexOf('\n}', src.indexOf('function killPaneTreesOnShutdown() {')));
  const madeAt = shut.indexOf('sessionMemoryCall(() => sessionMemory().closeOpen(sessionMemoryMod.STOP_REASON.MAKO_CLOSED));');
  assert(madeAt !== -1 && madeAt > shut.indexOf('processTree.killTreesSync('),
    'S08: shutdown closes open records as `mako-closed`, after the synchronous tree kill');
  const readyAt = mustFind(src, 'app.whenReady().then(() => {', 'whenReady');
  const ready = src.slice(readyAt, src.indexOf('createMediaPermissionHandlers(', readyAt));
  assert(ready.indexOf('sessionMemoryCall(() => sessionMemory().closeOpen(sessionMemoryMod.STOP_REASON.UNKNOWN));') !== -1,
    'S08: at startup, records left open are closed as `unknown`');
  const call = src.slice(mustFind(src, 'function sessionMemoryCall(fn) {', 'sessionMemoryCall'), src.indexOf('\n}', src.indexOf('function sessionMemoryCall(fn) {')));
  assert(call.indexOf('try {') !== -1 && call.indexOf('catch (e)') !== -1,
    'S08: every session-memory call is wrapped, so a throw never reaches a kill or a launch');
}

// S10 AUTHORITY wiring. The level is resolved inside the classify step the pty-start authority runs
// first (so a refused level spawns nothing), and the command reads the permission mode only through
// permissionModeArg, which re-checks it against the main-owned table and the fence verdict.
{
  const cStart = mustFind(src, 'const ptyStartAuthority = createPtyStartAuthority({', 'pty-start authority construction');
  const construction = src.slice(cStart, mustFind(src, 'resolveDefinition: (req) =>', 'resolveDefinition'));
  const classifyAt = construction.indexOf('classifyPtyLaunch(opts, {');
  const applyAt = construction.indexOf('applyAuthority(launch, opts.authority)');
  assert(classifyAt !== -1 && applyAt > classifyAt
    && construction.indexOf('if (!launch || launch.ok !== true) return launch;') > classifyAt,
  'S10: classify runs first, and the level is applied only to an accepted classification');
  const bStart = mustFind(src, 'function buildAgentCommand(', 'buildAgentCommand');
  const builder = src.slice(bStart, mustFind(src, '// Video-scout: download a video', 'buildAgentCommand end'));
  // S79: each call also passes the safe-phrase deny rules, which join the level's one deny list.
  assert((builder.match(/authorityArgs\(launch, safePhraseMod\.PHRASE_DENY_RULES\)/g) || []).length === 2 && !/authorityArgs\(launch\)/.test(builder) && !/permissionModeArg\(launch\)/.test(builder),
    'S10/S31: buildAgentCommand adds the mode and tool lists only through authorityArgs (role and bare claude)');
  assert(!/\.authority\b/.test(builder) && !/\.permissionMode\b/.test(builder),
    'S10: buildAgentCommand never reads the renderer level or a raw mode field');
  const promptAt = builder.indexOf('cmd += openingPromptArg(initialPrompt);');
  assert(builder.indexOf('const authority = authorityArgs(launch, safePhraseMod.PHRASE_DENY_RULES);') !== -1 && builder.indexOf('cmd += authority;') !== -1 && builder.indexOf('cmd += authority;') < promptAt,
    'S10/S31: in a role command the mode and tool lists come before the opening prompt');
}

// S96 APPS OFF wiring. Exactly one apps-off call, after the role definition is final and before the
// admission claim, the command and the environment; a refusal returns before anything is claimed.
{
  const hStart = mustFind(src, "ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {", 'pty-start handler');
  const handler = src.slice(hStart, mustFind(src, "ipcMain.on('pty-write'", 'pty-start handler end'));
  const offAt = handler.indexOf('definition = appsOffDefinition(launch, definition);');
  assert((handler.match(/appsOffDefinition\(/g) || []).length === 1 && offAt !== -1
    && offAt > handler.indexOf('definition = ptyStartAuthority.authorizeRole({ role: launch.role }, false);')
    && offAt < handler.indexOf('const admissionLaunch = prepareAdmissionPaneLaunch({')
    && offAt < handler.indexOf('buildAgentCommand(opts, launch')
    && offAt < handler.indexOf('const ptyEnv = buildPtyEnv({'),
  'S96: one appsOffDefinition call, after the role definition and before the claim, command and environment');
  assert(handler.indexOf('if (!definition.ok) return refuse(definition.reason);', offAt) === offAt + 'definition = appsOffDefinition(launch, definition);'.length + 3,
    'S96: an apps-off refusal returns at once, visibly');
}

process.stdout.write(`\nlauncher-fence-invariant: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
