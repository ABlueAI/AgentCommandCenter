'use strict';

// S80 (docs/COMPOSER-V1.md V14 item 3, issue #1255): a worker may start the read-only reviewers on its
// own PR, and no other helper. Nothing calls this yet: a worker's launch has no Agent tool until
// laneReceiptPart in main.js passes its role definition through here (after #917).
//
//   withReviewers(definition, names)
//     definition  a builder worker's checked role definition (role-definition-resolver.js)
//     names       the reviewers this worker may start: those whose file in the worker's folder is still
//                 the read-only one on `main` (lane-subagents.js reviewersIn, #1116). None: the
//                 definition comes back as it was, and the worker starts no helper.
//     Answers the definition with the Agent tool added for those names only, and in its settings the
//     deny rules and the one-level limit below. Everything else in it is kept. Anything it can't read
//     throws, so a launch refuses visibly instead of starting with a wider grant.
//
// The builder Blue starts himself never goes through here, so his has no Agent tool, as today.
//
// What each part does, seen on Claude Code 2.1.358 with app/e2e/real-claude-reviewers.js, to be run again
// on a newer Claude Code:
//   1. `Agent(name, ...)` in the role's tools: only these kinds can start. Claude Code's own helpers
//      and any agent the project brings are "not found". (Deny rules alone let a project's agent by.)
//   2. deny rules: a call that picks its own model, effort or isolation is refused. Without them a
//      reviewer started on Haiku, which the model rule forbids.
//   3. the spawn depth: a helper starts no helper (V3 "one level"). In the worker's own --settings,
//      because a plain environment variable loses to a settings file on the PC or in the project (#1255).
//      Without it, a reviewer file that lost its tool list could start helpers of its own.

const { encodeRoleArg } = require('../role-definition-resolver');

const ROLE = 'builder';
const REVIEWERS = Object.freeze(['pr-reviewer', 'pr-test-analyzer', 'security-reviewer', 'silent-failure-hunter', 'typescript-reviewer']);
const OWN_CHOICES = Object.freeze(['model', 'effort', 'isolation']);
const AGENT_DENY_RULES = Object.freeze(OWN_CHOICES.map((p) => `Agent(${p}:*)`));
const DEPTH_ENV = 'CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH';
const DEPTH = '1'; // "0" counts as not set
const MAX_LAUNCH_TEXT = 24000; // main.js appsOffDefinition's limit for the two texts together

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

function withReviewers(definition, names) {
  if (!isPlainObject(definition) || definition.ok !== true) fail('a checked role definition is needed');
  const wanted = names instanceof Set || Array.isArray(names) ? [...names] : fail('the reviewers must be a list of names');
  if (wanted.some((n) => !REVIEWERS.includes(n))) fail('only the read-only reviewers may be named');
  if (!wanted.length) return definition;

  const agents = decodeRoleArg(definition.roleArg);
  if (!isPlainObject(agents) || Object.keys(agents).join() !== ROLE) fail(`only the ${ROLE} role starts reviewers`);
  const role = agents[ROLE];
  if (!isPlainObject(role) || !Array.isArray(role.tools) || !role.tools.length || role.tools.some((t) => typeof t !== 'string')) fail('the role has no tool list');
  // A role that already names a delegation tool would keep its wider grant beside this one.
  if (role.tools.some((t) => /^(Agent|Task)\b/.test(t))) fail('the role already names a tool that starts helpers');
  role.tools.push(`Agent(${REVIEWERS.filter((n) => wanted.includes(n)).join(', ')})`);

  if (definition.settings !== undefined && definition.settings !== null && !isPlainObject(definition.settings)) fail('the launch settings must be a plain object');
  const settings = JSON.parse(JSON.stringify(definition.settings || {}));
  if (settings.permissions === undefined) settings.permissions = {};
  if (!isPlainObject(settings.permissions)) fail('the launch settings\' permissions must be a plain object');
  const { deny = [] } = settings.permissions;
  if (!Array.isArray(deny)) fail('the launch settings\' deny rules must be a list');
  settings.permissions.deny = [...new Set([...deny, ...AGENT_DENY_RULES])];
  if (settings.env === undefined) settings.env = {};
  if (!isPlainObject(settings.env)) fail('the launch settings\' env must be a plain object');
  if (Object.keys(settings.env).some((k) => k.toUpperCase() === DEPTH_ENV)) fail(`the launch settings already set ${DEPTH_ENV}`);
  settings.env[DEPTH_ENV] = DEPTH;

  const roleArg = encodeRoleArg(agents);
  const settingsArg = encodeRoleArg(settings);
  if (roleArg.length + settingsArg.length > MAX_LAUNCH_TEXT) fail('the role and its settings are too long for a launch');
  return { ...definition, roleArg, settings, settingsArg, tools: role.tools.slice() };
}

module.exports = { withReviewers, decodeRoleArg, ROLE, REVIEWERS, OWN_CHOICES, AGENT_DENY_RULES, DEPTH_ENV, DEPTH };
