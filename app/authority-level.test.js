'use strict';
// Run: node app/authority-level.test.js
// Plain Node.js, no framework. S10: proves the level -> permission-mode table, that Maximum never
// launches a Claude pane locally, that fenced roles and non-Claude panes get no permission mode, and
// that no renderer value other than a known level name is accepted or reaches the command text.

const fs = require('node:fs');
const path = require('node:path');
const {
  LEVEL, LEVELS, PERMISSION_MODE, ALLOWED_TOOLS, DISALLOWED_TOOLS, CLOUD_SESSION_URL, REASON,
  applyAuthority, permissionModeArg, authorityArgs, modeToSwitchTo,
} = require('./authority-level');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const roleBuilder = { ok: true, kind: 'role', role: 'builder', cli: null, fenced: false, videoScout: false };
const roleReviewer = { ok: true, kind: 'role', role: 'reviewer', cli: null, fenced: false, videoScout: false };
const roleScout = { ok: true, kind: 'role', role: 'codebase-scout', cli: null, fenced: false, videoScout: false };
const roleWebScout = { ok: true, kind: 'role', role: 'web-scout', cli: null, fenced: true, videoScout: false };
const cliClaude = { ok: true, kind: 'cli', role: null, cli: 'claude', fenced: false, videoScout: false };
const cliCodex = { ok: true, kind: 'cli', role: null, cli: 'codex', fenced: false, videoScout: false };
const cliGemini = { ok: true, kind: 'cli', role: null, cli: 'gemini', fenced: false, videoScout: false };
const shell = { ok: true, kind: 'shell', role: null, cli: null, fenced: false, videoScout: false };
const video = { ok: true, kind: 'video-scout', role: 'video-scout', cli: null, fenced: false, videoScout: true };

process.stdout.write('\nTHE TABLE (AGENTS.md "Authority levels")\n');
assert(LEVELS.join(',') === 'minimum,medium,high,maximum', 'four levels, in order');
assert(PERMISSION_MODE.minimum === 'plan', 'Minimum -> plan');
assert(PERMISSION_MODE.medium === 'acceptEdits', 'Medium -> acceptEdits');
assert(PERMISSION_MODE.high === 'auto', 'High -> auto');
assert(!(LEVEL.MAXIMUM in PERMISSION_MODE), 'Maximum has no local permission mode');
assert(Object.values(PERMISSION_MODE).every((m) => m !== 'bypassPermissions' && m !== 'dontAsk'),
  'no level ever maps to bypassPermissions or dontAsk');
assert(CLOUD_SESSION_URL === 'https://claude.ai/code', 'Maximum goes to claude.ai/code');
{
  // The renderer opens it through open-external, which runs the Quick Links URL policy first.
  const v = require('./quick-links-policy').validateUrl(CLOUD_SESSION_URL);
  assert(v.ok === true && v.url === CLOUD_SESSION_URL, 'the open-external URL policy accepts it unchanged');
}
assert(Object.isFrozen(PERMISSION_MODE) && Object.isFrozen(LEVELS) && Object.isFrozen(LEVEL), 'the tables are frozen');

process.stdout.write('\nUNFENCED CLAUDE PANES GET THE MODE\n');
for (const launch of [roleBuilder, roleReviewer, cliClaude]) {
  const name = launch.role || launch.cli;
  for (const level of ['minimum', 'medium', 'high']) {
    const r = applyAuthority(launch, level);
    assert(r.ok === true && r.authority === level && r.permissionMode === PERMISSION_MODE[level] && r.authorityApplied === true,
      `${name} at ${level} -> ${PERMISSION_MODE[level]}`);
    assert(permissionModeArg(r) === ' --permission-mode ' + PERMISSION_MODE[level], `${name} at ${level}: the flag text`);
    assert(r.kind === launch.kind && r.role === launch.role && r.fenced === launch.fenced, `${name} at ${level}: classification kept`);
  }
}
{
  const r = applyAuthority(roleBuilder, 'high');
  assert(roleBuilder.permissionMode === undefined && r !== roleBuilder, 'the classified launch object is not mutated');
}

process.stdout.write('\nMAXIMUM NEVER RUNS A CLAUDE PANE LOCALLY\n');
for (const launch of [roleBuilder, roleReviewer, roleWebScout, cliClaude]) {
  const r = applyAuthority(launch, 'maximum');
  assert(r.ok === false && r.reason === REASON.MAXIMUM_RUNS_IN_CLOUD, `${launch.role || launch.cli} at maximum is refused`);
}

process.stdout.write('\nFENCED ROLES AND NON-CLAUDE PANES: NO MODE, RECORDED AS NOT APPLIED\n');
for (const level of ['minimum', 'medium', 'high']) {
  const r = applyAuthority(roleWebScout, level);
  assert(r.ok === true && r.permissionMode === null && r.authorityApplied === false && r.authority === level,
    `web-scout (fenced) at ${level}: no mode, its fence governs`);
  assert(permissionModeArg(r) === '', `web-scout (fenced) at ${level}: no flag`);
}
for (const launch of [cliCodex, cliGemini, shell, video]) {
  for (const level of LEVELS) {
    const r = applyAuthority(launch, level);
    assert(r.ok === true && r.permissionMode === null && r.authorityApplied === false,
      `${launch.cli || launch.kind} at ${level}: launches without a Claude mode`);
  }
}

process.stdout.write('\nNO LEVEL SENT: THE PRE-S10 LAUNCH\n');
for (const raw of [undefined, null]) {
  const r = applyAuthority(roleBuilder, raw);
  assert(r.ok === true && r.authority === null && r.permissionMode === null && permissionModeArg(r) === '',
    `${String(raw)}: no mode, no flag`);
}

process.stdout.write('\nHOSTILE OR MALFORMED LEVELS REFUSE\n');
for (const raw of ['', 'Minimum', 'MAXIMUM', 'bypassPermissions', 'plan', 'auto', 'high ', 'high; rm -rf', 1, true, {}, [], ['high']]) {
  const r = applyAuthority(roleBuilder, raw);
  assert(r.ok === false && r.reason === REASON.UNKNOWN_LEVEL, `${JSON.stringify(raw)} is refused`);
}

process.stdout.write('\nTHE FLAG BUILDER RE-CHECKS ITS INPUT\n');
assert(permissionModeArg(Object.assign({}, roleBuilder, { permissionMode: 'bypassPermissions' })) === '',
  'a mode outside the table yields no flag');
assert(permissionModeArg(Object.assign({}, roleBuilder, { permissionMode: 'plan; whoami' })) === '',
  'an injected string yields no flag');
assert(permissionModeArg(Object.assign({}, roleWebScout, { permissionMode: 'auto' })) === '',
  'a fenced launch yields no flag even if a mode is present');
assert(permissionModeArg(null) === '' && permissionModeArg(undefined) === '', 'no launch, no flag');

process.stdout.write('\nS31: EXPLICIT TOOL SETS\n');
{
  const readTools = 'Read(/**),TodoWrite';
  const editingTools = readTools + ',Edit(/**)';
  const expectedAllows = { minimum: readTools, medium: editingTools, high: editingTools };
  assert(!(LEVEL.MAXIMUM in ALLOWED_TOOLS), 'Maximum has none (it never runs locally)');
  assert(DISALLOWED_TOOLS.minimum.join(',') === 'Edit,Write,NotebookEdit', 'Minimum denies the edit tools');
  assert(!(LEVEL.MEDIUM in DISALLOWED_TOOLS) && !(LEVEL.HIGH in DISALLOWED_TOOLS), 'Medium and High deny nothing extra');
  assert(!ALLOWED_TOOLS.high.some((rule) => /^Bash\(git (commit|switch)(?:[: )]|$)/.test(rule)),
    'High: commit and switch have no automatic grant, including in repositories with configured hooks');
  assert(!ALLOWED_TOOLS.high.some((rule) => /^Bash/.test(rule)), 'High: no blanket allowances for Git or other Bash commands');
  const all = [].concat(...Object.values(ALLOWED_TOOLS));
  assert(!all.some((t) => /push|^Bash$|^Bash\(\*|node:|npm install|rm |curl|powershell/i.test(t)),
    'no level allows git push, all of Bash, a general interpreter, installs, deletes or downloads');
  assert(all.every((t) => /^(TodoWrite|(?:Read|Edit)\(\/\*\*\))$/.test(t)),
    'every file allow is anchored to the primary working directory and no bare file tools are granted');
  assert(Object.isFrozen(ALLOWED_TOOLS) && Object.values(ALLOWED_TOOLS).every(Object.isFrozen), 'the sets are frozen');
  for (const [level, allowed] of Object.entries(expectedAllows)) {
    const r = applyAuthority(roleBuilder, level);
    const a = authorityArgs(r);
    const denial = level === 'minimum' ? " --disallowedTools 'Edit,Write,NotebookEdit'" : '';
    const expected = ` --allowedTools '${allowed}'${denial} --permission-mode ${PERMISSION_MODE[level]}`;
    assert(a === expected, `${level}: the command has the exact rules in order, before the permission mode`);
    assert(authorityArgs(applyAuthority(cliClaude, level)) === a, `${level}: a bare claude pane gets the same text`);
  }
  for (const level of ['minimum', 'medium', 'high']) {
    assert(authorityArgs(applyAuthority(roleWebScout, level)) === '', `${level}: a fenced role gets nothing (its fence is its authority)`);
    assert(authorityArgs(applyAuthority(cliCodex, level)) === '', `${level}: a codex pane gets nothing`);
  }
  assert(authorityArgs(applyAuthority(roleBuilder, null)) === '', 'no level sent: nothing');
  assert(authorityArgs(Object.assign({}, roleBuilder, { permissionMode: 'bypassPermissions' })) === '', 'a mode outside the table: nothing');
  assert(authorityArgs(null) === '', 'no launch: nothing');
  {
    const { PHRASE_DENY_RULES } = require('./composer/safe-phrase');
    const med = applyAuthority(roleBuilder, LEVEL.MEDIUM);
    assert(authorityArgs(med, PHRASE_DENY_RULES).includes(` --disallowedTools '${PHRASE_DENY_RULES.join(',')}'`), 'the safe-phrase rules join the one deny list');
    for (const bad of [["Read(//**/x'; calc)"], ['Read(a b)'], [42], 'Read(x)']) {
      let threw = false;
      try { authorityArgs(med, bad); } catch { threw = true; }
      assert(threw, `an extra deny rule that isn't a plain constant is refused: ${JSON.stringify(bad)}`);
    }
    const docsText = fs.readFileSync(path.join(__dirname, '..', 'docs', 'AUTHORITY-LEVELS.md'), 'utf8');
    assert(docsText.includes('`' + PHRASE_DENY_RULES.join(',') + '`'), 'the docs name the exact safe-phrase rules');

    // #643: the Windows E2E check for checklist step 40 writes out what each level passes to a
    // Claude pane (EXPECTED_LEVEL_ARGS). It must match what authorityArgs builds, so a change to a
    // level here fails npm test, not only the E2E job.
    const { EXPECTED_LEVEL_ARGS } = require('./e2e/cut-check-scenarios');
    const expectedText = (want) => ` --allowedTools '${want.allowed}' --disallowedTools '${want.disallowed}' --permission-mode ${want.mode}`;
    const builtFor = (level) => authorityArgs(applyAuthority(roleBuilder, level), PHRASE_DENY_RULES);
    // The one comparison: the loop below and the planted drifts both go through it.
    const tableMatches = (level, want) => builtFor(level) === expectedText(want);
    assert(Object.keys(EXPECTED_LEVEL_ARGS).sort().join() === [LEVEL.MINIMUM, LEVEL.MEDIUM, LEVEL.HIGH].sort().join(),
      'the E2E step-40 table names exactly the three local levels');
    for (const [level, want] of Object.entries(EXPECTED_LEVEL_ARGS)) {
      assert(tableMatches(level, want), `${level}: the E2E step-40 table expects what authorityArgs builds (built ${JSON.stringify(builtFor(level))})`);
    }
    // Drifts the check must catch, one per field: a table entry that no longer matches authorityArgs.
    const highRow = EXPECTED_LEVEL_ARGS[LEVEL.HIGH];
    for (const [field, value] of [['mode', 'acceptEdits'], ['allowed', 'Read(/**),TodoWrite'], ['disallowed', `Edit,${highRow.disallowed}`]]) {
      assert(!tableMatches(LEVEL.HIGH, Object.assign({}, highRow, { [field]: value })), `planted drift: High's ${field} changed in the table only is caught`);
    }
    assert(Object.values(EXPECTED_LEVEL_ARGS).every(Object.isFrozen), 'every row of the E2E step-40 table is frozen, so no suite can change what another reads');
  }
  // S79: extra deny rules join the level's one --disallowedTools list, never a second one.
  const extra = ['Read(//**/x.json)', 'Edit(//**/x.json)'];
  const minimum = authorityArgs(applyAuthority(roleBuilder, 'minimum'), extra);
  assert(minimum.includes(" --disallowedTools 'Edit,Write,NotebookEdit,Read(//**/x.json),Edit(//**/x.json)' --permission-mode plan")
    && (minimum.match(/--disallowedTools/g) || []).length === 1, 'S79: at Minimum the extra rules join the edit denials in one list');
  const high = authorityArgs(applyAuthority(roleBuilder, 'high'), extra);
  assert(high.endsWith(" --disallowedTools 'Read(//**/x.json),Edit(//**/x.json)' --permission-mode auto"), 'S79: at High the extra rules are the list, before the mode');
  assert(authorityArgs(applyAuthority(roleWebScout, 'high'), extra) === '' && authorityArgs(applyAuthority(roleBuilder, null), extra) === '',
    'S79: no mode applies: nothing (the builder adds the rules itself)');
}

{
  const unknown = applyAuthority(roleBuilder, new String(LEVEL.HIGH));
  assert(!unknown.ok && unknown.reason === REASON.UNKNOWN_LEVEL, 'a boxed authority string is refused');
  const local = applyAuthority(cliCodex, LEVEL.MAXIMUM);
  assert(local.ok && local.authority === LEVEL.MAXIMUM && local.permissionMode === null && !local.authorityApplied,
    'Maximum does not attach Claude permission flags to another CLI');
}

process.stdout.write('\nDOCUMENTED PERMISSION BEHAVIOR\n');
{
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'AUTHORITY-LEVELS.md'), 'utf8');
  const lines = docs.split(/\r?\n/);
  function tableRows(heading) {
    const start = lines.indexOf(heading);
    const rows = [];
    for (let i = start + 2; start >= 0 && lines[i]?.startsWith('|'); i++) rows.push(lines[i]);
    return rows;
  }
  const mode = (level) => '`' + PERMISSION_MODE[level] + '`';
  const cloud = new URL(CLOUD_SESSION_URL);
  const modeRows = [
    `| Minimum | ${mode(LEVEL.MINIMUM)} | Read, research and plan. No edits. |`,
    `| Medium (default) | ${mode(LEVEL.MEDIUM)} | Edits are accepted; commands with side effects still ask. |`,
    `| High | ${mode(LEVEL.HIGH)} | Multi-step work with few interruptions. |`,
    `| Maximum | none on this PC | The task goes to a cloud session: Mako opens ${cloud.host}${cloud.pathname} instead of a pane. |`,
  ];
  assert(JSON.stringify(tableRows('| Level | Claude Code mode | What it means |')) === JSON.stringify(modeRows),
    'the docs match all four modes and the Maximum cloud destination');

  const codeList = (tools) => tools.map((tool) => '`' + tool + '`').join(', ');
  const extraMedium = ALLOWED_TOOLS.medium.filter((tool) => !ALLOWED_TOOLS.minimum.includes(tool));
  const toolRows = [
    `| Minimum | ${codeList(ALLOWED_TOOLS.minimum)} | ${codeList(DISALLOWED_TOOLS.minimum)}, plus the safe-phrase rules |`,
    `| Medium | Minimum's, plus ${codeList(extraMedium)} | The safe-phrase rules only |`,
    '| High | Same as Medium | The safe-phrase rules only |',
  ];
  assert(JSON.stringify(tableRows('| Level | Explicit allows | Explicit denies |')) === JSON.stringify(toolRows)
    && ALLOWED_TOOLS.minimum.every((tool) => ALLOWED_TOOLS.medium.includes(tool))
    && ALLOWED_TOOLS.high.join(',') === ALLOWED_TOOLS.medium.join(',')
    && !DISALLOWED_TOOLS.medium && !DISALLOWED_TOOLS.high,
    'the docs match all three local allow and deny sets');
  assert(/tracked hooks or `core\.hooksPath`/.test(docs), 'the docs cover repositories with configured hooks');
  // #503 checked it: the docs now record both lists as verified under the scrub, with the date, the
  // Claude Code version and what was seen for Minimum and High.
  assert(/Claude Code applies both lists under the scrub\s+\(\*\*verified\*\* 2026-12-08, Claude Code 2\.1\.339,[\s\S]*?Minimum's lists the Write tool wasn't there[\s\S]*?High's lists the file was written/.test(docs),
    'the docs record allow- and deny-rule behavior under the scrub as verified, with how it was checked');
}

process.stdout.write('\n#510: THE MODE THE RENDERER SWITCHES A PANE TO AFTER START\n');
{
  const at = (launch, level) => applyAuthority(launch, level);
  for (const launch of [roleReviewer, roleScout]) {
    const applied = at(launch, 'high');
    assert(applied.permissionMode === 'auto' && modeToSwitchTo(applied) === null,
      `${launch.role} at High: launched with High's mode but never switched (read-only, #517)`);
  }
  for (const launch of [cliClaude, roleBuilder, roleReviewer, roleScout]) {
    const name = launch.cli || launch.role;
    const readOnly = launch === roleReviewer || launch === roleScout;
    assert(modeToSwitchTo(at(launch, 'high')) === (readOnly ? null : 'auto'), `${name} at High: ${readOnly ? 'no switch (read-only)' : 'switched to auto'}`);
    assert(modeToSwitchTo(at(launch, 'medium')) === null, `${name} at Medium: no switch (its tool lists hold, #503)`);
    assert(modeToSwitchTo(at(launch, 'minimum')) === null, `${name} at Minimum: no switch (plan mode would change how it works)`);
    assert(modeToSwitchTo(at(launch, null)) === null, `${name} with no level sent: no switch`);
  }
  for (const [name, launch] of [['a fenced role', roleWebScout], ['codex', cliCodex], ['gemini', cliGemini], ['a shell', shell], ['Video Scout', video]]) {
    const applied = at(launch, 'high');
    assert(applied.ok !== false && modeToSwitchTo(applied) === null, `${name} at High: no switch`);
  }
  // Built by hand, past applyAuthority: the re-checks still hold.
  assert(modeToSwitchTo(Object.assign({}, cliClaude, { permissionMode: 'auto', fenced: true })) === null, 'a fenced launch carrying auto anyway: no switch');
  assert(modeToSwitchTo(Object.assign({}, cliClaude, { permissionMode: 'auto', videoScout: true })) === null, 'a Video Scout launch carrying auto anyway: no switch');
  assert(modeToSwitchTo(Object.assign({}, cliClaude, { permissionMode: 'bypassPermissions' })) === null, 'a mode outside the table: no switch');
  assert(modeToSwitchTo(Object.assign({}, cliClaude, { permissionMode: 'plan' })) === null, 'plan: no switch');
  assert(modeToSwitchTo(null) === null && modeToSwitchTo(undefined) === null, 'no launch: no switch');
  assert(modeToSwitchTo(Object.assign({}, roleReviewer, { permissionMode: 'auto' })) === null, 'a reviewer launch carrying auto by hand: still no switch');
  assert(modeToSwitchTo(Object.assign({}, roleBuilder, { permissionMode: 'auto' })) === 'auto', 'a builder launch carrying auto: switched (only the read-only roles are skipped)');
}

process.stdout.write(`\nauthority-level: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
