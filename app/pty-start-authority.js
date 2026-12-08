'use strict';
// `pty-start` LAUNCH AUTHORITY (pure orchestrator).
//
// Mirrors the canonical P12 pipeline in launcher-ipc.js — trusted sender, then main-owned
// authorization, then the side effect — for the one privileged surface that never had it. Before
// this, `pty-start` received the IPC event as `_e` and never used it.
//
// TWO PHASES, AND THE ORDER IS THE POINT:
//   assess()              — sender trust, then main-owned classification. Runs as the FIRST
//                           statement of the handler, before any log, filesystem read, pane-status
//                           enrolment, admission claim, command construction, or spawn.
//   authorizeRole()       — read the deployed role and, for fenced panes, check its fence policy;
//                           for an unfenced read-only role, report a tool list that differs and
//                           refuse one that grants more (#524).
//                           Main calls it after authorizing the launch directory.
//
// Main owns the directory checks. This module owns role resolution and the resulting refusal.
//
// Pure: every dependency is injected. No Electron, filesystem, process, or spawning.

function createPtyStartAuthority(deps) {
  const d = deps || {};
  const assessSender = d.assessSender;
  const classify = d.classify;
  const resolveDefinition = d.resolveDefinition;
  const assertPolicy = d.assertPolicy;
  const checkRoleTools = d.checkRoleTools;
  const logRefusal = d.logRefusal;
  for (const pair of [
    ['assessSender', assessSender], ['classify', classify],
    ['resolveDefinition', resolveDefinition], ['assertPolicy', assertPolicy],
    ['checkRoleTools', checkRoleTools], ['logRefusal', logRefusal],
  ]) {
    if (typeof pair[1] !== 'function') {
      throw new Error('pty-start-authority: ' + pair[0] + ' must be a function.');
    }
  }

  // Every refusal carries a bounded reason CONSTANT. Never a path, a prompt, a credential, an
  // environment value, or any other renderer-supplied payload.
  function refuse(stage, reason) {
    logRefusal('pty-start refused [' + stage + ']: ' + reason);
    return { ok: false, reason: reason, stage: stage };
  }

  function assess(event, opts) {
    const gate = assessSender(event);
    if (!gate || gate.ok !== true) return refuse('sender', (gate && gate.reason) || 'untrusted-sender');
    const launch = classify(opts);
    if (!launch || launch.ok !== true) return refuse('classify', (launch && launch.reason) || 'classify-malformed-opts');
    return { ok: true, launch: launch };
  }

  function authorizeRole(req, fenced) {
    const found = resolveDefinition(req);
    if (!found || found.ok !== true) return refuse('resolve', (found && found.reason) || 'resolve-bad-input');
    if (!fenced) {
      if (found.settingsArg) return refuse('resolve', 'resolve-unexpected-role-hooks');
      // #524: a read-only role whose deployed tools differ gets one visible line on the same Logs
      // channel, and a copy that grants more (or can't be read) refuses: the pane would otherwise
      // get that tool under the launch's authority flags while shown as read-only.
      const drift = checkRoleTools(req.role, found.tools);
      if (drift) {
        logRefusal(drift.line);
        if (drift.refuse) return refuse('role-tools', drift.reason);
      }
      return found;
    }
    const policy = assertPolicy({ role: req.role, text: found.text });
    if (!policy || policy.ok !== true) return refuse('policy', (policy && policy.reason) || 'fence-policy-declaration-unparseable');
    if (found.settingsArg && !found.singlePreToolUse) return refuse('policy', 'resolve-unexpected-role-hooks');
    return { ...found, definitionPath: found.path, hookPath: policy.hookPath };
  }

  return { assess, authorizeRole, authorizeFencedRole: (req) => authorizeRole(req, true) };
}

module.exports = { createPtyStartAuthority };
