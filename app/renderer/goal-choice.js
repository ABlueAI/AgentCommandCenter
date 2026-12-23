((global) => {
  'use strict';
  // S47 piece 2, part 2: the New Agent dialog's "Run as a goal loop" choice (docs/GOAL-LOOP.md).
  //
  // Shown for the Plain choice with Claude only. It turns the three fields into the `goal` object
  // pty-start takes ({ prompt, doneCondition, maxIterations }), or a reason to show Blue, so a typo
  // is said in the dialog and never silently dropped. Main checks every field again (app/goal-loop/
  // goal-launch.js) and has the last word; these checks only mirror its rules so the reason is clear:
  //   - the prompt: not starting with "iteration: " (goal-state.js); a letter or digit first, then letters, digits, spaces and . , / ! ? _ : ( ) ' -
  //     (the opening-prompt rule, app/opening-prompt.js), at most 4096 characters;
  //   - the done-condition: optional, one line, no double quote, "<" or ">", single spaces;
  //   - the cap: a whole number from 1 to 200, required (a goal loop never runs without one).
  //
  // IIFE, like the other renderer modules: classic <script> files share one global scope.

  const MAX_CAP = 200;
  const MAX_PROMPT = 4096;
  const MAX_DONE = 200;
  const PROMPT_RE = /^[A-Za-z0-9][A-Za-z0-9 .,/!?_:()'-]*$/;

  /**
   * readGoal({ enabled, prompt, doneCondition, cap }) -> { ok:true, goal } | { ok:true, goal:null } | { ok:false, error }
   * `goal: null` when the choice is off. Field values are the raw input strings.
   */
  function readGoal({ enabled, prompt, doneCondition, cap }) {
    if (!enabled) return { ok: true, goal: null };
    const p = typeof prompt === 'string' ? prompt.trim() : '';
    if (!p) return { ok: false, error: 'A goal loop needs a prompt: what the agent works on each round.', field: 'prompt' };
    if (p.length > MAX_PROMPT || !PROMPT_RE.test(p)) {
      return { ok: false, error: "The goal's prompt must start with a letter or digit and use only letters, digits, spaces and . , / ! ? _ : ( ) ' - (one line).", field: 'prompt' };
    }
    // goal-state.js's rule: the hook's `sed` rewrites a line starting with "iteration: ".
    if (/^iteration: /.test(p)) return { ok: false, error: 'The goal\'s prompt must not start with "iteration: ".', field: 'prompt' };
    const d = typeof doneCondition === 'string' ? doneCondition.trim().replace(/ +/g, ' ') : '';
    if (d.length > MAX_DONE || /["<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(d) || d === 'null') {
      return { ok: false, error: 'The done-condition must be one line of at most 200 characters, with no double quote, "<" or ">".', field: 'done' };
    }
    const c = typeof cap === 'string' ? cap.trim() : String(cap);
    if (!/^[0-9]{1,3}$/.test(c) || Number(c) < 1 || Number(c) > MAX_CAP) {
      return { ok: false, error: 'The goal loop needs a cap: a whole number of rounds from 1 to ' + MAX_CAP + '.', field: 'cap' };
    }
    return { ok: true, goal: { prompt: p, doneCondition: d, maxIterations: Number(c) } };
  }

  // Shown only where a goal is allowed: the Plain choice with Claude (main refuses it anywhere else).
  function goalAllowed(role, cli) { return role === 'plain' && cli === 'claude'; }

  const api = { MAX_CAP, readGoal, goalAllowed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccGoalChoice = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
