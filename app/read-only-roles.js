'use strict';
// #524: the read-only roles' deployed tool lists.
//
// Reviewer and Codebase Scout are unfenced and read-only: their agent files in `agent-roles/`
// have granted only Read, Grep and Glob since they were added, which is why the renderer marks
// them `readOnly` (and why #518, open, would skip their High launch notice). A pane, though,
// loads the deployed copy in `%USERPROFILE%\.claude\agents\` (copied there by
// `scripts/sync-roles.ps1`), and only fenced roles had a policy check at launch. So main
// compares the deployed copy's `tools:` list with the expected one each time such a pane starts:
//   - a copy that grants any other tool REFUSES the launch: at Medium and High the pane's
//     --allowedTools would pre-approve an edit tool it gained, while it is shown as read-only;
//   - a list that isn't an array also refuses (defensive: the resolver already refuses a file
//     with no tools, so this only guards a future caller);
//   - a copy that only lacks one of the three starts, with a line in Logs (fewer tools is safe).
// Either way the line names the role and the fix.
//
const READ_ONLY_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
const READ_ONLY_ROLES = Object.freeze(['reviewer', 'codebase-scout']);
const MAX_NAMED = 8;
const SAFE_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const FIX = 'Run scripts/sync-roles.ps1 to redeploy the role files.';
// The bounded refusal reason pty-start returns for a refused launch.
const REFUSAL_REASON = 'role-tools-not-read-only';

function shown(tools) {
  const names = [];
  let other = 0;
  for (const tool of tools) {
    const name = typeof tool === 'string' && SAFE_TOOL_NAME.test(tool) ? tool : null;
    if (name === null) other++;
    else if (!names.includes(name)) names.push(name);
  }
  const listed = names.slice(0, MAX_NAMED);
  other += names.length - listed.length;
  if (other) listed.push(other === 1 ? '1 other entry' : other + ' other entries');
  return listed.join(', ');
}

// Returns null when the role isn't read-only or its deployed tools are exactly the expected ones;
// otherwise { refuse, reason, line }: whether to refuse the launch (with the bounded reason), and
// the one line to show in Logs.
function readOnlyToolsDrift(role, tools) {
  if (!READ_ONLY_ROLES.includes(role)) return null;
  const head = `role tools differ [${role}]: `;
  if (!Array.isArray(tools)) {
    const line = head + `Mako couldn't read the deployed ${role} file's tools, so it didn't start the pane. ${FIX}`;
    return { refuse: true, reason: REFUSAL_REASON, line };
  }
  const extra = tools.filter((t) => !READ_ONLY_TOOLS.includes(t));
  const missing = READ_ONLY_TOOLS.filter((t) => !tools.includes(t));
  if (!extra.length && !missing.length) return null;
  const parts = [];
  if (extra.length) parts.push(`grants ${shown(extra)} beyond ${READ_ONLY_TOOLS.join(', ')}`);
  if (missing.length) parts.push(`lacks ${missing.join(', ')}`);
  const line = head + `the deployed ${role} file ${parts.join(' and ')}; `
    + (extra.length ? 'Mako didn\'t start this read-only pane. ' : 'the pane started. ') + FIX;
  return extra.length ? { refuse: true, reason: REFUSAL_REASON, line } : { refuse: false, line };
}

module.exports = { READ_ONLY_TOOLS, READ_ONLY_ROLES, REFUSAL_REASON, readOnlyToolsDrift };
