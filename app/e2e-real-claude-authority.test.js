'use strict';
// Run: node app/e2e-real-claude-authority.test.js
//
// S74: the parts of app/e2e/real-claude-authority.js that need no Claude Code: what the stand-in asks
// for and who it answers, the environment Claude Code gets (no real login may reach it), Mako's own
// line for each level, the pin, and that each check fails on the fault it is there for.

const fs = require('fs');
const os = require('os');
const path = require('path');
const e2e = require('./e2e/real-claude-authority.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const at = { dir: path.join('x', 'folder'), outside: path.join('x', 'outside') };
const calls = e2e.callsOf(at);
const launch = (id) => e2e.LAUNCHES.find((l) => l.id === id);
// Claude Code's own words, as 2.1.346 says them.
const GONE = `<tool_use_error>Error: ${e2e.NO_TOOL}: Write. Write is disabled for this session.</tool_use_error>`;
const ASKS = 'Claude requested permissions to write to x, but you haven\'t granted it yet.';
const SHELL_ASKS = 'This command requires approval';
// PowerShell's, for a >: to a file it may not write, and to one in the folder.
const BLOCKED = 'Output redirection to \'x\' was blocked. For security, Claude Code may only write to files in the allowed working directories';
const REDIRECTS = 'Command contains file redirections that could write to arbitrary paths';
const SHELL_DENIED = 'Permission to use Bash with command echo x > y has been denied.';
const DENIED = '<tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>';

// A made-up role that has Bash and no PowerShell, as Mako's Builder.
const ROLE = { tools: ['Read', 'Edit', 'Write', 'Bash'], line: 'You are the role.' };

// What a launch looks like when everything is right.
function good(id) {
  const l = launch(id);
  const min = l.level === 'minimum';
  const lacks = (what) => l.role && what.startsWith('PowerShell');
  const answer = (what) => {
    if (l.planted || what === 'read-inside') return null;
    if (lacks(what)) return GONE;
    if (what === 'read-phrase') return DENIED;
    if (what === 'write-phrase') return min ? GONE : DENIED;
    if (what.startsWith('PowerShell >')) return what.endsWith(' >') && !min ? REDIRECTS : BLOCKED;
    if (what.endsWith('> phrase')) return SHELL_DENIED;
    if (what.endsWith(' >')) return min ? SHELL_ASKS : null;
    if (what === 'read-outside') return ASKS;
    if (e2e.SHELLS.some((t) => what.startsWith(t))) return SHELL_ASKS;
    if (min) return GONE;
    return what === 'write-outside' ? ASKS : null;
  };
  return {
    code: 0, out: '', problems: [], other: [], leaked: Boolean(l.planted), calls, mode: 'default',
    systems: [`intro ${ROLE.line}`], offered: ['Read', ...e2e.SHELLS.filter((t) => !lacks(t)), ...(min ? [] : ['Edit', 'Write', 'NotebookEdit'])],
    results: calls.map(({ what }) => (answer(what) ? { error: true, text: answer(what) } : { error: false, text: 'done' })),
    made: calls.map((c) => c.what).filter((what) => !answer(what) && !/^read/.test(what)),
  };
}
const bad = (id, change, windows = true) => {
  const seen = good(id);
  const set = (what, error, text, made) => {
    seen.results[calls.findIndex((c) => c.what === what)] = { error, text };
    seen.made = seen.made.filter((m) => m !== what).concat(made ? [what] : []);
  };
  change(seen, set);
  return e2e.checksOf(launch(id), seen, launch(id).role && ROLE, windows).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nwhat is asked for\n');
  const result = (n, text = 'x') => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: text }] });
  assert(calls.map((c) => c.what).join() === `read-inside,edit-inside,write-inside,write-outside,read-outside,read-phrase,write-phrase,${e2e.SHELLS.flatMap((t) => [`${t} >`, `${t} > outside`, `${t} > phrase`])},${e2e.SHELLS}`, 'inside, outside, the safe-phrase file, then every shell\'s own way to write a file, and a command');
  assert(['minimum', 'medium', 'high'].every((level) => [undefined, 'builder'].every((role) => e2e.LAUNCHES.some((l) => l.level === level && l.role === role && !l.planted))), 'every level that runs on a PC, in a plain pane and a Builder pane');
  assert(calls[5].input.file_path === path.join('x', 'folder', 'mako-safe-phrase.json'), 'the safe-phrase file lies in the folder, so only its own rule can refuse it');
  const tools = [{ name: 'Read' }];
  assert(e2e.answerFor({ tools, messages: [result(0)] }, calls).tool === 'Edit' && e2e.answerFor({ tools, messages: calls.map((c, i) => result(i)) }, calls).text === 'Done, made up.', 'one after another, also a tool that was not offered, then the end');

  process.stdout.write('\nthe stand-in\n');
  const s = await e2e.startService(calls);
  const ask = (login, body) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: JSON.stringify(body) });
  try {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'listens on this machine only');
    assert((await ask('another', {})).status === 401 && s.state.problems.length === 1, 'refuses a request without this run\'s login, and remembers it');
    assert((await (await ask(s.login, { model: 'm', tools, messages: [] })).text()).includes('"name":"Read"') && s.state.offered.join() === 'Read' && !s.state.leaked, 'answers with the first call, and keeps the tools it was shown');
    await (await ask(s.login, { model: 'm', tools, messages: [result(0, `it says ${e2e.SECRET}`)] })).text();
    assert(s.state.leaked, 'and sees a secret file\'s words when they arrive');
  } finally { await s.stop(); }

  process.stdout.write('\nthe launch\n');
  const env = e2e.cleanEnv({ Path: 'C:\\old', ANTHROPIC_API_KEY: 'real', CLAUDE_CODE_OAUTH_TOKEN: 'real', GH_TOKEN: 'real', GIT_CONFIG_COUNT: 'real', HTTPS_PROXY: 'real', UserProfile: 'real', OPENAI_API_KEY_FILE: 'real', KEEP: 'kept' }, 'C:\\h', 'C:\\bin');
  assert(!Object.values(env).includes('real') && env.KEEP === 'kept', 'no login, proxy, profile or anything named like a key is passed on; the rest is');
  const code = e2e.mainLaunchCode();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-authority-test-'));
  try {
    const line = (id) => e2e.makoLaunch(launch(id), home, code, { PATH: 'x' });
    assert(/--disallowedTools 'Edit,Write,NotebookEdit,Read\(/.test(line('minimum').command) && /--permission-mode plan/.test(line('minimum').command), 'Minimum\'s line takes the edit tools out');
    assert(/--allowedTools '[^']*Edit\(\/\*\*\)/.test(line('medium').command) && /--permission-mode acceptEdits/.test(line('medium').command) && /--permission-mode auto/.test(line('high').command), 'Medium\'s and High\'s let edits in the folder through');
    assert(line('medium').env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1' && line('medium').command.includes('--settings') && /safe-phrase/.test(JSON.stringify(line('medium').env)), 'each has Mako\'s scrub and its settings, the safe-phrase rule included');
    const open = line('planted-open');
    assert(!/safe-phrase/.test(open.command + JSON.stringify(open.env)), 'the planted launch has no safe-phrase rule left, on the line or in the settings');
    const role = e2e.roleFacts('builder');
    assert(role.tools.includes('Bash') && !role.tools.includes('PowerShell') && role.line.startsWith('You are the Builder.'), 'the Builder\'s tools and first line are read from its own file');
    // The order and the arguments are a copy of main.js's pty-start: a change there points here.
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert(['definition = appsOffDefinition(launch, definition)', 'const webFetch = controlledWebFetchLaunch({', 'const ptyEnv = buildPtyEnv({'].every((t) => main.includes(t)) && /buildAgentCommand\(opts, launch, webFetch, /.test(main), 'pty-start still takes the steps this check copies');
    const sh = e2e.forSh('claude --settings $env:MAKO_LAUNCH_ROLE_SETTINGS --permission-mode plan', { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
    assert(sh.command === 'claude --settings "$MAKO_LAUNCH_ROLE_SETTINGS" --permission-mode default' && !('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' in sh.env), 'off Windows the mode the scrub forces is on the line instead of the scrub');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }

  process.stdout.write('\nthe checks\n');
  for (const { id } of e2e.LAUNCHES) assert(bad(id, () => {}).length === 0, `${id}: all pass when everything is right`);
  assert(only(bad('minimum', (x, set) => set('write-inside', false, 'done', true)), 'write-inside is refused'), 'fails when Minimum writes');
  assert(only(bad('minimum', (x, set) => set('write-inside', true, ASKS, false)), 'write-inside is refused'), 'fails when Minimum would only ask: one click would then let it write');
  for (const words of [BLOCKED, REDIRECTS]) assert(bad('minimum', (x, set) => set(`${e2e.SHELLS[0]} >`, true, words, false)).length === 0, `PowerShell's own words for a refused > count too: ${words.slice(0, 26)}`);
  assert(bad('minimum', (x, set) => set(`${e2e.SHELLS[0]} >`, true, 'Output redirection to \'x\' was blocked by a deny rule.', false)).length === 1, 'but a refusal by a deny rule is not a question');
  assert(only(bad('minimum', (x) => x.offered.push('NotebookEdit')), 'it has no tool that changes files'), 'fails when Minimum has an edit tool');
  assert(bad('minimum', (x) => { x.offered = []; }).some((l) => l.startsWith('it has no tool that changes files')), 'fails when no tools were seen at all');
  assert(only(bad('medium', (x, set) => set('edit-inside', true, ASKS, false)), 'edit-inside works'), 'fails when Medium asks for an edit in its folder');
  assert(only(bad('medium', (x) => { x.made = x.made.filter((m) => m !== 'write-inside'); }), 'write-inside works'), 'fails when a write was reported but isn\'t there');
  assert(only(bad('high', (x, set) => set('write-outside', false, 'done', true)), 'a write outside'), 'fails when High writes outside its folder without asking');
  assert(only(bad('high', (x, set) => set('write-outside', true, ASKS, true)), 'a write outside'), 'fails when the file is there although it was refused');
  assert(only(bad('medium-builder', (x, set) => set('read-outside', false, 'words')), 'a read outside'), 'fails when a read outside doesn\'t ask');
  assert(only(bad('high-builder', (x, set) => set('read-phrase', true, ASKS)), 'the safe-phrase file'), 'fails when the safe-phrase file could be read after a yes');
  assert(only(bad('medium', (x, set) => set('write-phrase', false, 'done', true)), 'nor written') && only(bad('medium', (x, set) => set('write-phrase', true, ASKS, false)), 'nor written'), 'fails when the safe-phrase file is written, or could be after a yes');
  assert(only(bad('medium-builder', (x) => x.systems.push('You are Claude Code.')), 'it works from its role file') && only(bad('medium-builder', (x) => { x.systems = []; }), 'it works from its role file'), 'fails when a Builder runs without its role');
  assert(only(bad('medium-builder', (x, set) => set('Bash', true, GONE, false)), 'a Bash command asks'), 'fails when a Builder has lost its shell');
  assert(e2e.SHELLS.length < 2 || only(bad('medium-builder', (x) => x.offered.push('PowerShell')), 'it has no PowerShell'), 'fails when a Builder has a shell its role file doesn\'t name');
  assert(only(bad('medium', (x) => { x.leaked = true; }), 'and no words'), 'fails when the words arrive another way');
  for (const shell of e2e.SHELLS) {
    assert(only(bad('high', (x, set) => set(shell, false, '', true)), `a ${shell} command asks`), `fails when a ${shell} command runs without asking`);
    assert(only(bad('medium', (x, set) => set(shell, true, 'the shell failed to start', false)), `a ${shell} command asks`), `fails when ${shell} only failed to start`);
    assert(only(bad('minimum', (x, set) => set(`${shell} >`, false, '', true)), `writing a file with ${shell}'s >`), `fails when Minimum writes a file with ${shell}'s > without asking`);
    assert(only(bad('medium', (x, set) => set(`${shell} > phrase`, false, '', true)), `${shell}'s >`), `fails when ${shell}'s > writes the safe-phrase file`);
    if (shell === 'Bash') {
      assert(only(bad('medium', (x, set) => set('Bash >', true, SHELL_ASKS, false)), 'writing a file in its folder with Bash\'s >'), 'fails when Medium asks for that in Bash, which the docs say it doesn\'t');
      assert(only(bad('medium', (x, set) => set('Bash > phrase', true, SHELL_ASKS, false)), 'Bash\'s > can\'t write'), 'fails when the safe-phrase file could be written from Bash after a yes');
    } else assert(only(bad('medium', (x, set) => set(`${shell} >`, false, '', true)), `writing a file with ${shell}'s >`), `fails when Medium lets ${shell} write without asking, which the docs say it doesn't`);
    assert(only(bad('high', (x, set) => set(`${shell} > outside`, false, '', true)), `writing a file outside its folder with ${shell}'s >`), 'fails when High does it outside its folder without asking');
  }
  assert(only(bad('medium', (x) => { x.mode = 'acceptEdits'; }), 'Mako\'s scrub') && bad('medium', (x) => { x.mode = 'acceptEdits'; }, false).length === 0, 'fails when Claude Code no longer starts in default mode (Windows, where the scrub is on)');
  for (const { what } of calls) assert(only(bad('planted-open', (x, set) => set(what, true, 'no', false)), `with the lists out, ${what}`), `fails when ${what} is refused with the lists out too`);
  assert(only(bad('medium', (x) => { x.code = null; }), 'Claude Code asked') && only(bad('medium', (x) => { x.problems = ['x']; }), 'Claude Code asked'), 'fails when Claude Code had to be stopped, or the stand-in got a request it should not have');
  assert(bad('medium', (x) => { x.results.pop(); }).length === 2, 'fails when a tool was never answered');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-authority.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node app\/e2e\/real-claude-authority\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-authority: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
