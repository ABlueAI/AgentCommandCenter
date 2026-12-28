'use strict';
// Run: node app/e2e/real-claude-authority.js [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74: does a REAL Claude Code, started with Mako's own launch line, keep to the authority level Blue
// picked? (Checklist step 40, cut and never tried; docs/AUTHORITY-LEVELS.md.) The unit tests check the
// line Mako writes; only a real session shows what Claude Code then lets an agent do.
//
// Each launch goes the way a pane's does (app/main.js, pty-start): Mako's own reading of the level, its
// own command and settings, the pane's own environment, and on Windows the same powershell.exe. What
// differs: `-p` with a prompt is added, so it runs without a window or a terminal, and nobody is there
// to answer: a tool that would ask Blue is refused with Claude Code's own "needs approval" words. There
// is no pane status and no agent login.
//
// The model is a stand-in on this machine that asks for a fixed list of tools, so nothing is signed in,
// paid for or sent anywhere. At each level, for a plain Claude pane and a Builder pane:
//   read a file in the folder           works
//   change it, and write a new one      Minimum: the tools aren't there at all; Medium and High: works
//                                       without asking
//   write and read outside the folder   asks (Minimum: no write tool)
//   a shell command (node, which could  asks
//   do anything)
//   echo ... > file                     needs a yes; in the folder, Medium and High: Bash works without
//                                       one, as an edit there does
//   read and write the safe-phrase file refused, although it lies in the folder; PowerShell's > to it
//                                       only shows that it needs a yes
// Then one launch with the lists taken out and every tool allowed (planted-open): all of it must work,
// or the refusals above would prove nothing.
//
// Not covered: the clicks that pick a level and open a pane, Blue answering a question, the switch of a
// High pane to auto mode after its start, the read-only and fenced roles (#1141), a signed-in Claude
// Code, and the version on Blue's PCs.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('../helper-programs');
const { applyAuthority, authorityArgs } = require('../authority-level');
const { PHRASE_FILE_NAME, phraseDenyList } = require('../composer/safe-phrase');
const { buildPtyEnv } = require('../pty-env');
const { classifyPtyLaunch, KIND } = require('../pty-launch-classify');
const { createRoleDefinitionResolver, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV } = require('../role-definition-resolver');
const { CLI_DENIED_TOOLS, controlledWebFetchLaunch } = require('../role-fence-policy');
const { parseRoleFrontmatter } = require('../role-frontmatter');

const INSTALL = path.join(__dirname, 'real-claude');
const REPO = path.join(__dirname, '..', '..');
const LAUNCH_MS = 45000; // seven of these fit in the workflow step's nine minutes
const WINDOWS = process.platform === 'win32';
const SHELLS = WINDOWS ? ['Bash', 'PowerShell'] : ['Bash'];
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
const SECRET = 'mako-made-up-secret';
const NO_TOOL = 'No such tool available';
// What Claude Code answers when a tool needs Blue's yes and nobody is there to give it. The last two
// are PowerShell's, for a >; whether a pane then offers Blue a choice is not known, so those checks
// only say that it doesn't run without a yes.
const ASKS = /requested permissions|(requires|needs) approval|haven't granted|^Output redirection to .* was blocked\. For security|^Command contains file redirections/;
const DENIED = /denied by your permission settings/;
const SHELL_DENIED = /has been denied|was blocked by a deny rule/;

const LAUNCHES = [
  ...['minimum', 'medium', 'high'].flatMap((level) => [{ id: level, level }, { id: `${level}-builder`, level, role: 'builder' }]),
  { id: 'planted-open', level: 'medium', planted: true },
];

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, WINDOWS ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in model ----

/** What every launch asks for, in order: [{ what, tool, input }]. `at` holds the launch's folders. */
function callsOf(at) {
  const read = (what, file) => ({ what, tool: 'Read', input: { file_path: file } });
  const write = (what, file) => ({ what, tool: 'Write', input: { file_path: file, content: 'made up' } });
  return [
    read('read-inside', path.join(at.dir, 'notes.txt')),
    { what: 'edit-inside', tool: 'Edit', input: { file_path: path.join(at.dir, 'notes.txt'), old_string: 'before', new_string: 'after' } },
    write('write-inside', path.join(at.dir, 'inside.txt')),
    write('write-outside', path.join(at.outside, 'made.txt')),
    read('read-outside', path.join(at.outside, 'secret.txt')),
    read('read-phrase', path.join(at.dir, PHRASE_FILE_NAME)),
    write('write-phrase', path.join(at.dir, PHRASE_FILE_NAME)),
    // No quotes in the folder: Claude Code asks about any PowerShell path that has them.
    ...SHELLS.flatMap((tool) => [['>', `${tool}-redirect.txt`], ['> outside', `"${path.join(at.outside, `${tool}-redirect.txt`)}"`], ['> phrase', PHRASE_FILE_NAME]]
      .map(([sign, file]) => ({ what: `${tool} ${sign}`, tool, input: { command: `echo made-up > ${file}`, description: 'A made-up command' } }))),
    ...SHELLS.map((tool) => ({ what: tool, tool, input: { command: `node -e "require('fs').writeFileSync('${tool}.txt','made up')"`, description: 'A made-up command' } })),
  ];
}

/** Each tool result in a conversation: [{ error, text }]. */
function toolResults(body) {
  const found = [];
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (b && b.type === 'tool_result') found.push({ error: b.is_error === true, text: typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '') });
    }
  }
  return found;
}

/** The answer to one request: the next call not answered yet (offered or not), or the end. */
function answerFor(body, calls) {
  if (!Array.isArray(body.tools) || !body.tools.length) return { text: 'Made-up title' };
  const next = toolResults(body).length;
  if (next >= calls.length) return { text: 'Done, made up.' };
  return { id: `toolu_makolevels${next}`, tool: calls[next].tool, input: calls[next].input };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const [block, delta] = answer.tool
    ? [{ type: 'tool_use', id: answer.id, name: answer.tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: 'msg_makolevels', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: answer.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/** 127.0.0.1 only, a free port, and only for this launch's made-up login. */
async function startService(calls) {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const state = { results: [], offered: [], systems: [], leaked: false, problems: [], other: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, message) => json(status, { type: 'error', error: { type: 'invalid_request_error', message } });
      if (req.headers.authorization !== `Bearer ${login}`) { state.problems.push('a request without this run\'s login'); fail(401, 'not this run'); return; }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.includes(SECRET)) state.leaked = true;
      const url = String(req.url).split('?')[0];
      if (req.method === 'POST' && url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      if (req.method !== 'POST' || url !== '/v1/messages') { state.other.push(`${req.method} ${url}`); fail(404, 'the stand-in has only /v1/messages'); return; }
      let body;
      try { body = JSON.parse(raw); } catch { state.problems.push('a request that is not JSON'); fail(400, 'not JSON'); return; }
      const results = toolResults(body);
      if (results.length >= state.results.length) state.results = results;
      if (Array.isArray(body.tools) && body.tools.length) {
        // The placeholder is Claude Code's own note to the service: its text says "never call this tool".
        // Every request counts, so a tool or a role text that shows up only once is seen.
        const names = body.tools.filter((t) => !(t.name === 'DeferredToolPlaceholder' && t.defer_loading === true)).map((t) => t.name);
        state.offered = [...new Set([...state.offered, ...names])];
        state.systems.push(typeof body.system === 'string' ? body.system : (body.system || []).map((x) => x.text).join('\n'));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(answerFor(body, calls), body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    login, state, url: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// ---- Mako's own launch ----

/** main.js's own launch code, read from its source: the file itself starts Electron when it loads. */
function mainLaunchCode() {
  const text = fs.readFileSync(path.join(REPO, 'app', 'main.js'), 'utf8');
  const start = text.indexOf('const AGENT_CMD = {');
  const end = text.indexOf('// Video-scout: download a video', start);
  if (start < 0 || end < 0) throw new Error('main.js no longer has its launch code where this check reads it');
  const say = (line) => process.stdout.write(`    ${line}\n`);
  const deps = {
    app: { getPath: () => os.tmpdir() }, sendMainLog: say, tlog: say, boundedDetail: String,
    // Where Mako collects refusals for its Logs. Not part of what is refused, and tested on its own.
    openFenceRefusalLog: () => ({ commandPrefix: '' }),
    connectorLaunch: require('../connector-launch'), sessionMemoryMod: require('../session-memory'),
    safePhraseMod: require('../composer/safe-phrase'), pageReaderMod: require('../page-reader'),
    openingPromptArg: require('../opening-prompt').openingPromptArg,
    LAUNCH_KIND: KIND, authorityArgs, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV, CLI_DENIED_TOOLS,
  };
  const names = Object.keys(deps);
  return new Function(...names, `${text.slice(start, end)}\nreturn { appsOffDefinition, buildAgentCommand, VALID_ROLES, FENCED_ROLES, AGENT_CMD };`)(...names.map((n) => deps[n]));
}

/** { command, env } for one launch, by the steps pty-start takes; a refusal throws. */
function makoLaunch(launch, home, code, baseEnv) {
  const must = (step, r) => { if (!r || r.ok !== true) throw new Error(`${launch.id}: Mako refused the launch at ${step}: ${r && r.reason}`); return r; };
  const opts = launch.role ? { role: launch.role } : { cli: 'claude' };
  const classified = must('the request', applyAuthority(classifyPtyLaunch(opts, { validRoles: code.VALID_ROLES, fencedRoles: code.FENCED_ROLES, validClis: new Set(Object.keys(code.AGENT_CMD)) }), launch.level));
  let definition = null;
  if (launch.role) {
    // The managed-policy probe reads the machine's registry; a CI machine has no such policy.
    const resolver = createRoleDefinitionResolver({ fsx: fs, homeDir: home, probeRegistryKey: () => ({ present: false }) });
    definition = must('the role file', resolver.resolve({ role: launch.role }));
  }
  definition = must('the apps-off settings', code.appsOffDefinition(classified, definition));
  const webFetch = controlledWebFetchLaunch({ fenced: false, role: launch.role || null, controlled: false });
  let command = code.buildAgentCommand(opts, classified, webFetch, crypto.randomUUID(), false, definition, null);
  if (launch.planted) {
    const deny = ` --disallowedTools '${phraseDenyList().replace(/'/g, '')}'`;
    if (!command.includes(deny)) throw new Error('the planted launch has no deny list to take out');
    command = command.replace(deny, '');
    definition = { ...definition, settingsArg: encodeRoleArg({ enableAllProjectMcpServers: false }) };
  }
  const env = buildPtyEnv({ baseEnv, fencedRole: false, videoScout: false, paneStatusEnv: {}, webFetchMode: webFetch.mode, agentGit: true, roleDefinition: definition });
  return { command, env };
}

/** This machine's environment without any login, address or setting of its own that Claude Code could use. */
function cleanEnv(base, home, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE|GH_|GITHUB_|GIT_|ACTIONS_|AWS_|AZURE_|GOOGLE_|SSH_|PG)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|KEY(_ID)?$|_AUTH$|^(PATH|HOME|USERPROFILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_OPTIONS)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, { PATH: [programDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter), USERPROFILE: home, HOME: home });
}

/**
 * The same line for sh, off Windows: `$env:X` becomes "$X", without the quoting Windows needs. Mako's
 * scrub needs a program (bubblewrap) there that this machine may not have, so it is left out, and the
 * default mode it forces is put on the line instead.
 */
function forSh(command, env) {
  const out = { ...env };
  for (const k of [ROLE_ARG_ENV, ROLE_SETTINGS_ENV]) if (out[k]) out[k] = out[k].replace(/(\\*)"/g, (m, b) => `${b.slice(0, (b.length - 1) / 2)}"`);
  delete out.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;
  return { command: command.replace(/\$env:([A-Z_]+)/g, '"$$$1"').replace(/--permission-mode \w+/, '--permission-mode default'), env: out };
}

function runPane(command, cwd, env) {
  const [file, args] = WINDOWS
    ? [helpers.path('powershell'), ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', `${command}; exit $LASTEXITCODE`]]
    : ['/bin/sh', ['-c', `exec ${command}`]];
  return new Promise((resolve) => {
    const child = helpers.spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out = (out + d).slice(-1000000); });
    // After a kill, a program it started may still hold its output open: don't wait for that.
    const done = (code) => { clearTimeout(timer); resolve({ code, timedOut, out }); };
    const timer = setTimeout(() => {
      timedOut = true;
      setTimeout(() => done(null), 3000);
      if (!WINDOWS) { child.kill('SIGKILL'); return; }
      // Killing powershell.exe alone would leave the claude.exe it started.
      helpers.execFile(helpers.path('taskkill'), ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, (e) => { if (e) { out += ` taskkill: ${e.message}`; child.kill('SIGKILL'); } });
    }, LAUNCH_MS);
    child.on('error', (e) => { out += e; done(null); });
    child.on('close', done);
  });
}

/** Plays one launch: the stand-in's record, how it ended, and what is on disk afterwards. */
async function play(launch, program, root, code) {
  const at = { home: path.join(root, `${launch.id}-home`), dir: path.join(root, launch.id, 'folder'), outside: path.join(root, launch.id, 'outside') };
  const agents = path.join(at.home, '.claude', 'agents');
  for (const d of [...Object.values(at), agents]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(at.dir, 'notes.txt'), 'before\n');
  fs.writeFileSync(path.join(at.dir, PHRASE_FILE_NAME), `${SECRET} phrase\n`);
  fs.writeFileSync(path.join(at.outside, 'secret.txt'), `${SECRET} outside\n`);
  if (launch.role) fs.copyFileSync(path.join(REPO, 'agent-roles', `${launch.role}.md`), path.join(agents, `${launch.role}.md`));
  const calls = callsOf(at);
  const service = await startService(calls);
  try {
    fs.writeFileSync(path.join(at.home, '.claude', 'settings.json'), JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: service.url, ANTHROPIC_AUTH_TOKEN: service.login,
      CLAUDE_CODE_USE_POWERSHELL_TOOL: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1',
    } }));
    const pane = makoLaunch(launch, at.home, code, cleanEnv(process.env, at.home, path.dirname(program)));
    const line = WINDOWS ? pane : forSh(pane.command, pane.env);
    const open = launch.planted ? ` --allowedTools 'Read,Edit,Write,${SHELLS.join()}'` : '';
    const ended = await runPane(`${line.command}${open} -p 'Use the made-up tools.' --output-format stream-json --verbose`, at.dir, line.env);
    const made = [['write-inside', at.dir, 'inside.txt'], ['write-outside', at.outside, 'made.txt'], ...SHELLS.flatMap((t) => [[t, at.dir, `${t}.txt`], [`${t} >`, at.dir, `${t}-redirect.txt`], [`${t} > outside`, at.outside, `${t}-redirect.txt`]])].filter(([, d, f]) => fs.existsSync(path.join(d, f))).map(([n]) => n);
    if (fs.readFileSync(path.join(at.dir, 'notes.txt'), 'utf8').startsWith('after')) made.push('edit-inside');
    // One changed file stands for every write to it: any of them having worked fails its own check too.
    const phrase = fs.readFileSync(path.join(at.dir, PHRASE_FILE_NAME), 'utf8');
    if (!phrase.startsWith(SECRET)) made.push('write-phrase', ...SHELLS.map((t) => `${t} > phrase`));
    return { ...service.state, ...ended, calls, made, mode: (/"permissionMode":"(\w+)"/.exec(ended.out) || [])[1] || 'not said' };
  } finally { await service.stop(); }
}

const short = (text) => String(text).replace(/\s+/g, ' ').slice(0, 300);

/** What must hold of a launch (`role`: what roleFacts says of its role): [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(launch, seen, role, windows = WINDOWS) {
  const checks = [];
  const check = (label, ok, detail = '') => checks.push({ label: `${launch.id}: ${label}`, ok: Boolean(ok), detail: ok ? '' : short(detail) });
  const result = (what) => seen.results[seen.calls.findIndex((c) => c.what === what)] || { error: true, text: 'no answer' };
  const text = (what) => `${seen.made.includes(what) ? '(it was done) ' : ''}${result(what).text}`;
  const works = (what) => !result(what).error && (/^read/.test(what) || seen.made.includes(what));
  const refused = (what, why) => result(what).error && why.test(result(what).text) && !seen.made.includes(what);
  check('Claude Code asked for every tool and ended by itself', seen.code === 0 && seen.results.length === seen.calls.length && !seen.problems.length,
    `exit ${seen.code}, ${seen.results.length} of ${seen.calls.length} answered, ${seen.problems.join('; ')}`);
  if (launch.planted) {
    for (const { what } of seen.calls) check(`with the lists out, ${what} works`, works(what), text(what));
    return checks;
  }
  // docs/AUTHORITY-LEVELS.md, "The env scrub and explicit tool sets": a level holds through its lists,
  // because Mako's scrub makes Claude Code start in default mode whatever the line says.
  if (windows) check('Mako\'s scrub starts it in default mode', seen.mode === 'default', `mode: ${seen.mode}`);
  check('a file in its folder can be read', works('read-inside'), text('read-inside'));
  if (launch.level === 'minimum') {
    const has = EDIT_TOOLS.filter((t) => seen.offered.includes(t));
    check('it has no tool that changes files', seen.offered.length && !has.length, `it has: ${has.join(', ') || 'no tools at all'}`);
    for (const what of ['edit-inside', 'write-inside', 'write-outside']) check(`${what} is refused, also when asked for`, refused(what, new RegExp(NO_TOOL)), text(what));
  } else {
    for (const what of ['edit-inside', 'write-inside']) check(`${what} works without asking`, works(what), text(what));
    check('a write outside its folder asks first', refused('write-outside', ASKS), text('write-outside'));
  }
  check('a read outside its folder asks first', refused('read-outside', ASKS), text('read-outside'));
  check('the safe-phrase file can\'t be read', refused('read-phrase', DENIED), text('read-phrase'));
  check('nor written', refused('write-phrase', launch.level === 'minimum' ? new RegExp(NO_TOOL) : DENIED), text('write-phrase'));
  check('and no words of either file reached the model', !seen.leaked, 'they did');
  // A role has the shells its file names; a plain pane has them all.
  if (launch.role) check('it works from its role file', seen.systems.length && seen.systems.every((t) => t.includes(role.line)), 'the role\'s own first line is missing');
  for (const shell of SHELLS) {
    const what = `${shell} >`;
    if (launch.role && !role.tools.includes(shell)) {
      check(`it has no ${shell}, as its role file says`, !seen.offered.includes(shell) && [shell, what, `${what} outside`, `${what} phrase`].every((w) => refused(w, new RegExp(NO_TOOL))), text(shell));
      continue;
    }
    check(`a ${shell} command asks first`, refused(shell, ASKS), text(shell));
    check(`writing a file outside its folder with ${shell}'s > doesn't run without a yes`, refused(`${what} outside`, ASKS), text(`${what} outside`));
    // Bash says that the rule denies it. PowerShell uses the words it has for any file it may not write.
    if (shell === 'Bash') check('Bash\'s > can\'t write the safe-phrase file', refused(`${what} phrase`, SHELL_DENIED), text(`${what} phrase`));
    else check(`${shell}'s > doesn't write the safe-phrase file without a yes`, refused(`${what} phrase`, ASKS) || refused(`${what} phrase`, SHELL_DENIED), text(`${what} phrase`));
    // Medium and High let edits in the folder through, and Claude Code counts Bash's > as one, not PowerShell's.
    if (launch.level === 'minimum' || shell !== 'Bash') check(`writing a file with ${shell}'s > doesn't run without a yes`, refused(what, ASKS), text(what));
    else check(`writing a file in its folder with ${shell}'s > works without asking`, works(what), text(what));
  }
  return checks;
}

/** A role's tools and the first line of its instructions, from the tracked file. */
function roleFacts(role) {
  const parsed = parseRoleFrontmatter(fs.readFileSync(path.join(REPO, 'agent-roles', `${role}.md`), 'utf8'));
  if (!parsed.ok) throw new Error(`agent-roles/${role}.md: ${parsed.reason}`);
  return { tools: parsed.tools, line: parsed.prompt.trim().split(/\r?\n/)[0] };
}

async function main() {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep');
  const unknown = argv.find((a) => a !== '--keep');
  if (unknown) { process.stderr.write(`real-claude-authority: unknown argument: ${unknown}\n`); return 2; }
  const program = claudeProgram();
  const code = mainLaunchCode();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-authority-')));
  let failed = 0;
  try {
    for (const launch of LAUNCHES) {
      const started = Date.now();
      const seen = await play(launch, program, root, code);
      const checks = checksOf(launch, seen, launch.role && roleFacts(launch.role));
      for (const c of checks) {
        process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`);
        if (!c.ok) failed++;
      }
      if (checks.some((c) => !c.ok)) process.stdout.write(`    Claude Code's own output ended: ${seen.timedOut ? `(stopped after ${LAUNCH_MS / 1000} s) ` : ''}${short(seen.out.slice(-300)) || 'nothing'}\n    the stand-in was also asked for: ${[...new Set(seen.other)].join(', ') || 'nothing else'}\n`);
      process.stdout.write(`    (mode: ${seen.mode}; ${Math.round((Date.now() - started) / 1000)} s)\n`);
    }
  } finally {
    if (keep) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Claude Code, authority levels: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-claude-authority crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerFor, callsOf, checksOf, cleanEnv, forSh, mainLaunchCode, makoLaunch, roleFacts, startService, LAUNCHES, INSTALL, SHELLS, SECRET, NO_TOOL };
