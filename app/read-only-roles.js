'use strict';
// #524: the read-only roles' deployed tool lists.
//
// Reviewer and Codebase Scout are unfenced and read-only: their agent files in `agent-roles/`
// grant only Read, Grep and Glob, which is why the renderer shows them no High launch notice
// (#518). A pane, though, loads the deployed copy in `%USERPROFILE%\.claude\agents\` (copied
// there by `scripts/sync-roles.ps1`), and only fenced roles get a policy check at launch. So main
// compares the deployed copy's `tools:` list with the expected one each time such a pane starts,
// and puts a visible line in Logs when they differ. The pane still starts: a stale copy that
// grants more makes Claude Code ask more often, not less (default mode), so no guard is weakened;
// the line only says the pane isn't the read-only one it looks like, and how to fix it.
//
// Pure: no filesystem, no Electron. The line names only the role (from main's own list) and tool
// names that pass a strict pattern; anything else in the file is never echoed.

const READ_ONLY_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
const READ_ONLY_ROLES = Object.freeze(['reviewer', 'codebase-scout']);
const MAX_NAMED = 8;
const SAFE_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const FIX = 'Run scripts/sync-roles.ps1 to redeploy the role files.';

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
// otherwise the one line to show in Logs.
function readOnlyToolsDrift(role, tools) {
  if (!READ_ONLY_ROLES.includes(role)) return null;
  const head = `role tools differ [${role}]: `;
  if (!Array.isArray(tools)) {
    return head + `Mako couldn't read the deployed ${role} file's tools, so this pane may not be read-only. ${FIX}`;
  }
  const extra = tools.filter((t) => !READ_ONLY_TOOLS.includes(t));
  const missing = READ_ONLY_TOOLS.filter((t) => !tools.includes(t));
  if (!extra.length && !missing.length) return null;
  const parts = [];
  if (extra.length) parts.push(`grants ${shown(extra)} beyond ${READ_ONLY_TOOLS.join(', ')}, so this pane is not read-only`);
  if (missing.length) parts.push(`lacks ${missing.join(', ')}`);
  return head + `the deployed ${role} file ${parts.join(' and ')}. ${FIX}`;
}

module.exports = { READ_ONLY_TOOLS, READ_ONLY_ROLES, readOnlyToolsDrift };
