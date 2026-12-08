'use strict';

// Issue #341: the one rule for a pane's opening prompt, shared by pty-start's check and the command
// builder that splices the prompt into the PowerShell -Command string as one double-quoted argument.
// Before this module the builder trusted its caller: the allowlist lived only in pty-start, so a
// later caller of buildAgentCommand (or a reordered check) could splice `"`, `$`, `;` or a backtick
// into the command. Now the builder applies the same rule itself and refuses visibly.
//
// Only plain characters pass: a letter or digit first, then letters, digits, spaces and . , / ! ? _ : ( ) ' -.
// None of them ends a double-quoted PowerShell string or expands inside one.
const OPENING_PROMPT_RE = /^[A-Za-z0-9][A-Za-z0-9 .,/!?_:()'-]*$/;
const MAX_OPENING_PROMPT = 4096;
const INVALID_OPENING_PROMPT = 'invalid-opening-prompt';

// True for no prompt (undefined or ''), or a string of plain characters within the length cap.
function isSafeOpeningPrompt(value) {
  if (value === undefined || value === '') return true;
  return typeof value === 'string' && value.length <= MAX_OPENING_PROMPT && OPENING_PROMPT_RE.test(value);
}

// The command-line piece for a prompt: '' for none, ` "<prompt>"` for a safe one. Anything else throws
// an Error whose message is INVALID_OPENING_PROMPT, so the caller refuses the launch instead of
// starting a pane without the prompt or with a different command.
function openingPromptArg(value) {
  if (!isSafeOpeningPrompt(value)) throw new Error(INVALID_OPENING_PROMPT);
  return value ? ' "' + value + '"' : '';
}

module.exports = { OPENING_PROMPT_RE, MAX_OPENING_PROMPT, INVALID_OPENING_PROMPT, isSafeOpeningPrompt, openingPromptArg };
