'use strict';

// Issue #737: the model a Claude pane starts on. The launcher's picker keeps its short names
// (VALID_MODELS in main.js), but Claude Code now reads the short names `opus` and `sonnet` as its
// newest models (2.1.355 started claude-opus-5-6 and claude-sonnet-5-6 for them, issue #737), and
// AGENTS.md's model rule names Opus 5.5 and Sonnet 5.5. So those two are passed as full model IDs,
// which start exactly the model named. `haiku` and `fable` stay short names: the rule names no
// version for them (never Haiku unless Blue asks, never Fable), so nothing here pins one.
// Every value is a main-owned constant of lower-case letters, digits and hyphens, safe to splice
// into the PowerShell -Command string; no renderer text reaches it.
const MODEL_IDS = Object.freeze({
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
});

// The --model value for a picker name the caller has already checked against VALID_MODELS.
function modelArg(name) {
  if (typeof name !== 'string' || !/^[a-z]+$/.test(name)) throw new Error('claude-model-ids: not a picker model name');
  return Object.prototype.hasOwnProperty.call(MODEL_IDS, name) ? MODEL_IDS[name] : name;
}

module.exports = { MODEL_IDS, modelArg };
