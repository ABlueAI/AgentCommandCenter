'use strict';

// S80 (docs/COMPOSER-V1.md V14 item 3, issue #1255): a worker may start the read-only reviewers on its
// own PR, and no other helper. Nothing calls this yet: a worker's launch has no Agent tool until
// laneReceiptPart in main.js passes its role definition through here (after #917).
//
//   withReviewers(definition, names)
//     definition  a builder worker's checked role definition (role-definition-resolver.js)
//     names       the reviewers this worker may start: those whose file in the worker's folder is still
//                 the one on `main` (lane-subagents.js reviewersIn, #1116). None: the definition comes
//                 back as it was, and the worker starts no helper.
//     Answers the definition with those reviewers defined, the Agent tool added for them only, and the
//     deny rules below in its settings. Everything else in it is kept. Anything it can't read, or that
//     already gives or denies the worker a helper, throws, so a launch refuses visibly.
//
// The builder Blue starts himself never goes through here, so his has no Agent tool, as today.
//
// What each part does, seen on Claude Code 2.1.358 with app/e2e/real-claude-reviewers.js, to be run again
// on a newer Claude Code:
//   1. `Agent(name, ...)` in the role's tools: only these kinds can start. Claude Code's own helpers
//      and any agent the project brings are "not found". (Deny rules alone let a project's agent by.)
//   2. the reviewers are defined here, on the launch line, which wins over the project's files. So a
//      file changed at any time can't give one another tool or model; and with read tools only, a
//      reviewer starts no helper of its own (V3 "one level"). The file gives only the words to review by,
//      which the reviewer reads: all five are too long for a launch line.
//   3. deny rules: a call that picks its own model, effort or isolation is refused. Without them a
//      reviewer started on Haiku, which the model rule forbids.
//   4. EFFORT_ENV, blank, in the worker's own --settings: set on the PC or in the project, it would put
//      the reviewers and the worker at its level and make the `effort` deny rule miss. Blank, the worker
//      keeps the effort of its launch and the reviewers theirs.
//   5. `modelOverrides` and `availableModels` in the same settings: in a project's settings file, each
//      moved the reviewers to Haiku, their full model name or not. The worker's own model, picked by
//      the launch, is not this module's (issue #1261).

const { encodeRoleArg } = require('../role-definition-resolver');
// The Opus the model rule names, in full: an environment setting on the PC or in the project can make
// the short name "opus" mean Haiku.
const { MODEL } = require('./composer-pane');

const ROLE = 'builder';
const REVIEWERS = Object.freeze(['pr-reviewer', 'pr-test-analyzer', 'security-reviewer', 'silent-failure-hunter', 'typescript-reviewer']);
const OWN_CHOICES = Object.freeze(['model', 'effort', 'isolation']);
const AGENT_DENY_RULES = Object.freeze(OWN_CHOICES.map((p) => `Agent(${p}:*)`));
const READ_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
const EFFORT = 'high';
const EFFORT_ENV = 'CLAUDE_CODE_EFFORT_LEVEL';
// Only the short names in availableModels: with a full Opus name beside it, "opus" allows that one only,
// and a worker started on `opus` quietly moved from Opus 5.6 to 5.5 (2.1.358).
const MODEL_SETTINGS = Object.freeze({ modelOverrides: { [MODEL]: MODEL }, availableModels: ['sonnet', 'opus'] });
const MAX_LAUNCH_TEXT = 24000; // main.js appsOffDefinition's limit for the two texts together

const namesHelpers = (t) => /^(Agent|Task)\b/.test(t);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function fail(why) { throw new TypeError(`lane reviewers: ${why}`); }

// encodeRoleArg's text back to its object. It is encoded again to compare: a text this can't read back
// exactly is refused, never passed on changed.
function decodeRoleArg(arg) {
  if (typeof arg !== 'string' || !arg) fail('the role definition has no --agents text');
  let value;
  try { value = JSON.parse(arg.replace(/(\\+)"/g, (_, b) => `${b.slice(0, (b.length - 1) / 2)}"`)); } catch { fail('the --agents text can\'t be read'); }
  if (encodeRoleArg(value) !== arg) fail('the --agents text can\'t be read back exactly');
  return value;
}

function reviewer(name) {
  const file = `.claude/agents/${name}.md`;
  return {
    description: `Mako's read-only ${name}. Give it only a description and a prompt; a call that sets model, effort or isolation is refused.`,
    prompt: `You are ${name}. Read ${file} in this project first and work by it: it is your role. If you can't read it, answer only "NOT REVIEWED: ${file} can't be read".`,
    tools: [...READ_TOOLS],
    model: MODEL,
    effort: EFFORT,
    // As in the files themselves: pr-reviewer checks a PR against CLAUDE.md and AGENTS.md, so it loads
    // them; the other four carry what they need of them (plan row R3).
    ...(name === 'pr-reviewer' ? {} : { omitClaudeMd: true }),
  };
}

function withReviewers(definition, names) {
  if (!isPlainObject(definition) || definition.ok !== true) fail('a checked role definition is needed');
  const wanted = names instanceof Set || Array.isArray(names) ? [...names] : fail('the reviewers must be a list of names');
  if (wanted.some((n) => !REVIEWERS.includes(n))) fail('only the read-only reviewers may be named');

  const agents = decodeRoleArg(definition.roleArg);
  if (!isPlainObject(agents) || Object.keys(agents).join() !== ROLE) fail(`only the ${ROLE} role starts reviewers`);
  const role = agents[ROLE];
  if (!isPlainObject(role) || !Array.isArray(role.tools) || !role.tools.length || role.tools.some((t) => typeof t !== 'string')) fail('the role has no tool list');
  // A role that already names a delegation tool would keep its wider grant beside this one.
  if (role.tools.some((t) => namesHelpers(t) || /^(Workflow|Skill)\b/.test(t))) fail('the role already names a tool that starts helpers');
  if (!wanted.length) return definition;
  if (role.disallowedTools !== undefined && (!Array.isArray(role.disallowedTools) || role.disallowedTools.some(namesHelpers))) fail('the role already denies the tool that starts reviewers');
  const given = REVIEWERS.filter((n) => wanted.includes(n));
  role.tools.push(`Agent(${given.join(', ')})`);
  for (const n of given) agents[n] = reviewer(n);

  if (definition.settings !== undefined && definition.settings !== null && !isPlainObject(definition.settings)) fail('the launch settings must be a plain object');
  const settings = JSON.parse(JSON.stringify(definition.settings || {}));
  if (settings.permissions === undefined) settings.permissions = {};
  if (!isPlainObject(settings.permissions)) fail('the launch settings\' permissions must be a plain object');
  const { deny = [] } = settings.permissions;
  if (!Array.isArray(deny)) fail('the launch settings\' deny rules must be a list');
  if (deny.some(namesHelpers)) fail('the launch settings already deny the tool that starts reviewers');
  settings.permissions.deny = [...new Set([...deny, ...AGENT_DENY_RULES])];

  if (settings.env === undefined) settings.env = {};
  if (!isPlainObject(settings.env)) fail('the launch settings\' env must be a plain object');
  if (Object.keys(settings.env).some((k) => k.toUpperCase() === EFFORT_ENV)) fail(`the launch settings already set ${EFFORT_ENV}`);
  settings.env[EFFORT_ENV] = '';
  for (const key of Object.keys(MODEL_SETTINGS)) {
    if (settings[key] !== undefined) fail(`the launch settings already set ${key}`);
    settings[key] = JSON.parse(JSON.stringify(MODEL_SETTINGS[key]));
  }

  const roleArg = encodeRoleArg(agents);
  const settingsArg = encodeRoleArg(settings);
  if (roleArg.length + settingsArg.length > MAX_LAUNCH_TEXT) fail('the role and its settings are too long for a launch');
  return { ...definition, roleArg, settings, settingsArg, tools: role.tools.slice() };
}

module.exports = { withReviewers, decodeRoleArg, ROLE, REVIEWERS, OWN_CHOICES, AGENT_DENY_RULES, READ_TOOLS, MODEL, EFFORT };
