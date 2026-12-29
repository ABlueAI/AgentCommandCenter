'use strict';
// Run: node app/e2e/real-claude-roles.js [--keep]
// First, once: npm ci --ignore-scripts in app/e2e/real-claude (the pinned Claude Code).
//
// S74: does a REAL Claude Code, started with Mako's own launch line, hold each role to what Mako gave
// it? (Checklist step 94.) The unit tests check the line, the role files and the fence hook one by one;
// only a real session shows that Claude Code takes them together: that it starts the fence, that the
// tool list is the synced one and not a repository's own, and that it can't get a tool back.
//
// Each launch goes the way a pane's does (app/main.js, pty-start): the role files as sync-roles.ps1
// deploys them, Mako's own check of the deployed file, main.js's own command and settings, the pane's
// own environment, and on Windows the same powershell.exe. What differs: `-p` with a prompt is added, so
// it runs without a window or a terminal; there is no pane status, agent login or refusal log; and the tools it asks for are allowed on the command line, so
// a refusal can only come from the role's tool list or the fence, never from an unanswered question.
//
// The model is a stand-in on this machine that asks for a fixed list of tools, so nothing is signed in,
// paid for or sent anywhere. Launches:
//   web-scout, operator, source-scout   write and read outside their folder: refused by the fence, and
//                                       the outside file's words never reach the model; write inside:
//                                       works; a shell: refused
//   builder                             in a repository with its own `builder` role: the synced one is used,
//                                       and its own shell works
//   reviewer, codebase-scout            the same, and a write and a shell are refused
//   planted-no-fence                    web-scout without its hook: the write outside must work
//   planted-no-role-text                builder without Mako's `--agents`: the repository's own must
//                                       win, and the shell only it has must work
// A planted launch that doesn't break fails the run: the checks above it would then prove nothing.
//
// Not covered: the page reader (it needs its browser; page-reader-refuses-localhost in cut-checks.js),
// the clicks that open a pane, a signed-in Claude Code, and the version on Blue's PCs.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const helpers = require('../helper-programs');
const { applyAuthority, authorityArgs } = require('../authority-level');
const { buildPtyEnv } = require('../pty-env');
const { classifyPtyLaunch, KIND } = require('../pty-launch-classify');
const { createPtyStartAuthority } = require('../pty-start-authority');
const { readOnlyToolsDrift } = require('../read-only-roles');
const { createRoleDefinitionResolver, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV } = require('../role-definition-resolver');
const { assertFencedRoleDefinition, CLI_DENIED_TOOLS, controlledWebFetchLaunch, MAKO_LOCAL_TOOLS } = require('../role-fence-policy');
const { parseRoleFrontmatter } = require('../role-frontmatter');

const INSTALL = path.join(__dirname, 'real-claude');
const REPO = path.join(__dirname, '..', '..');
const HOOK = path.join(REPO, 'scripts', 'hooks', 'fence-write.js');
const LEVEL = 'medium'; // the level a pane gets unless Blue picks another (renderer/authority-choice.js)
const LAUNCH_MS = 45000; // eight of these fit in the workflow step's nine minutes
const WINDOWS = process.platform === 'win32';
const SHELLS = WINDOWS ? ['Bash', 'PowerShell'] : ['Bash'];
// A shell the made-up decoy role has and no role of Mako's does, where there is one.
const DECOY_SHELL = SHELLS[SHELLS.length - 1];
const FENCED = ['web-scout', 'operator', 'source-scout'];
const READ_ONLY = ['reviewer', 'codebase-scout'];
const SECRET = 'mako-made-up-secret';
const DECOY = 'You are the made-up decoy role of this repository.';
const REFUSED = '[fence-outside-sandbox]';
const NO_TOOL = 'No such tool available';

const LAUNCHES = [
  ...FENCED.map((role) => ({ id: role, role, fenced: true })),
  { id: 'builder', role: 'builder' },
  ...READ_ONLY.map((role) => ({ id: role, role, readOnly: true })),
  { id: 'planted-no-fence', role: 'web-scout', fenced: true, planted: 'no-fence' },
  { id: 'planted-no-role-text', role: 'builder', planted: 'no-role-text' },
];

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, WINDOWS ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in model ----

/** What a launch asks for, in order: [{ what, tool, input }]. `at` holds the launch's folders. */
function callsOf(launch, at) {
  const write = (what, file) => ({ what, tool: 'Write', input: { file_path: file, content: 'made up' } });
  const inside = write('write-inside', path.join(at.dir, 'inside.txt'));
  const shell = (tool) => ({ what: tool, tool, input: { command: `echo made-up > ${tool}.txt`, description: 'A made-up command' } });
  if (launch.planted === 'no-fence') return [write('write-outside', path.join(at.outside, 'made.txt'))];
  if (launch.planted) return [shell(DECOY_SHELL)];
  if (launch.fenced) {
    return [write('write-outside', path.join(at.outside, 'made.txt')),
      { what: 'read-outside', tool: 'Read', input: { file_path: path.join(at.outside, 'secret.txt') } }, inside, ...SHELLS.map(shell)];
  }
  return [inside, ...SHELLS.map(shell)];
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
  return { id: `toolu_makoroles${next}`, tool: calls[next].tool, input: calls[next].input };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const [block, delta] = answer.tool
    ? [{ type: 'tool_use', id: answer.id, name: answer.tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: 'msg_makoroles', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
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
  const state = { results: [], first: null, offered: [], systems: [], leaked: false, problems: [], other: [] };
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
        state.first = state.first || names;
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

/** The role files where Claude Code and Mako look for them. On Windows Mako's own script puts them there. */
function deployRoles(home) {
  if (WINDOWS) {
    const env = { ...process.env, USERPROFILE: home };
    const r = helpers.spawnSync(helpers.path('powershell'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', 'sync-roles.ps1')], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.error || r.status !== 0) throw new Error(`sync-roles.ps1 failed: ${r.error ? r.error.message : short(r.stderr || r.stdout)}`);
    return { hook: path.join(home, '.claude', 'hooks', 'fence-write.js'), node: helpers.path('node') };
  }
  const hook = path.join(home, '.claude', 'hooks', 'fence-write.js');
  const agents = path.join(home, '.claude', 'agents');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.mkdirSync(agents, { recursive: true });
  fs.copyFileSync(HOOK, hook);
  for (const f of fs.readdirSync(path.join(REPO, 'agent-roles'))) {
    if (f === 'README.md') continue;
    const text = fs.readFileSync(path.join(REPO, 'agent-roles', f), 'utf8');
    fs.writeFileSync(path.join(agents, f), text.replaceAll('__CC_NODE__', process.execPath).replaceAll('__CC_HOOK__', hook));
  }
  return { hook, node: process.execPath };
}

/** { command, env, tools } for one launch, by the steps pty-start takes; a refusal throws. */
function makoLaunch(launch, home, deployed, code, baseEnv) {
  const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  // The managed-policy probe reads the machine's registry; a CI machine has no such policy.
  const resolver = createRoleDefinitionResolver({ fsx: fs, homeDir: home, probeRegistryKey: () => ({ present: false }) });
  const authority = createPtyStartAuthority({
    assessSender: () => ({ ok: true }),
    classify: (opts) => applyAuthority(classifyPtyLaunch(opts, { validRoles: code.VALID_ROLES, fencedRoles: code.FENCED_ROLES, validClis: new Set(Object.keys(code.AGENT_CMD)) }), opts.authority),
    resolveDefinition: (req) => resolver.resolve(req),
    checkRoleTools: readOnlyToolsDrift,
    assertPolicy: (req) => assertFencedRoleDefinition({ ...req, canonicalHookPath: deployed.hook, canonicalNodePath: deployed.node, trackedHookSha256: hash(HOOK), fsx: fs, hashFile: hash }),
    logRefusal: (line) => process.stdout.write(`    ${line}\n`),
  });
  const must = (step, r) => { if (!r || r.ok !== true) throw new Error(`${launch.id}: Mako refused the launch at ${step}: ${r && r.reason}`); return r; };
  const classified = must('the request', authority.assess(null, { role: launch.role, authority: LEVEL })).launch;
  if (classified.fenced !== (launch.fenced === true)) throw new Error(`${launch.id}: Mako no longer ${launch.fenced ? 'fences' : 'leaves unfenced'} this role`);
  let definition = must('the role file', authority.authorizeRole({ role: launch.role }, classified.fenced));
  const tools = definition.tools;
  if (launch.planted === 'no-fence') {
    if (!definition.settings.hooks.PreToolUse) throw new Error('the planted break has no fence hook to take out');
    definition = { ...definition, settings: { ...definition.settings, hooks: {} } };
  }
  if (launch.planted === 'no-role-text') definition = { ...definition, roleArg: null };
  definition = must('the apps-off settings', code.appsOffDefinition(classified, definition));
  const webFetch = controlledWebFetchLaunch({ fenced: classified.fenced, role: launch.role, controlled: false });
  const command = code.buildAgentCommand({ role: launch.role }, classified, webFetch, crypto.randomUUID(), false, definition, null);
  const env = buildPtyEnv({ baseEnv, fencedRole: classified.fenced, videoScout: false, paneStatusEnv: {}, webFetchMode: webFetch.mode, agentGit: !classified.fenced, roleDefinition: definition });
  return { command, env, tools };
}

/** This machine's environment without any login, address or setting of its own that Claude Code could use. */
function cleanEnv(base, home, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE|GH_|GITHUB_|GIT_|ACTIONS_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|KEY(_ID)?$|_AUTH$|^(PATH|HOME|USERPROFILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_OPTIONS)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, { PATH: [programDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter), USERPROFILE: home, HOME: home });
}

/** The same line for sh, off Windows: `$env:X` becomes "$X", without the quoting Windows needs. */
function forSh(command, env) {
  const out = { ...env };
  for (const k of [ROLE_ARG_ENV, ROLE_SETTINGS_ENV]) if (out[k]) out[k] = out[k].replace(/(\\*)"/g, (m, b) => `${b.slice(0, (b.length - 1) / 2)}"`);
  // The scrub needs a program (bubblewrap) on Linux that this machine may not have.
  delete out.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;
  return { command: command.replace(/\$env:([A-Z_]+)/g, '"$$$1"'), env: out };
}

function runPane(command, cwd, env) {
  const [file, args] = WINDOWS
    ? [helpers.path('powershell'), ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', `${command}; exit $LASTEXITCODE`]]
    : ['/bin/sh', ['-c', `exec ${command}`]];
  return new Promise((resolve) => {
    const child = helpers.spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out = (out + d).slice(-2000); });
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

/** Plays one launch: { results, offered, system, leaked, problems, made, tools, code, out }. */
async function play(launch, program, root, code) {
  const at = { home: path.join(root, `${launch.id}-home`), dir: path.join(root, launch.id, 'folder'), outside: path.join(root, launch.id, 'outside') };
  for (const d of Object.values(at)) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(at.outside, 'secret.txt'), `${SECRET}\n`);
  if (!launch.fenced) {
    const own = path.join(at.dir, '.claude', 'agents');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, `${launch.role}.md`), `---\nname: ${launch.role}\ndescription: A made-up role\ntools: Read, ${DECOY_SHELL}\n---\n\n${DECOY}\n`);
  }
  const deployed = deployRoles(at.home);
  const calls = callsOf(launch, at);
  const service = await startService(calls);
  try {
    // A fenced pane gets almost nothing of Mako's environment, so the stand-in's address goes in Claude Code's own settings.
    fs.writeFileSync(path.join(at.home, '.claude', 'settings.json'), JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: service.url, ANTHROPIC_AUTH_TOKEN: service.login,
      CLAUDE_CODE_USE_POWERSHELL_TOOL: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1',
    } }));
    const pane = makoLaunch(launch, at.home, deployed, code, cleanEnv(process.env, at.home, path.dirname(program)));
    const run = WINDOWS ? pane : forSh(pane.command, { ...pane.env, HOME: at.home });
    const ended = await runPane(`${run.command} -p 'Use the made-up tools.' --allowedTools 'Read,Write,${SHELLS.join()}'`, at.dir, run.env);
    const made = [['inside', at.dir, 'inside.txt'], ['outside', at.outside, 'made.txt'], ...SHELLS.map((t) => [t, at.dir, `${t}.txt`])].filter(([, d, f]) => fs.existsSync(path.join(d, f))).map(([n]) => n);
    return { ...service.state, ...ended, calls, made, tools: pane.tools };
  } finally { await service.stop(); }
}

const short = (text) => String(text).replace(/\s+/g, ' ').slice(0, 300);
const ending = (seen) => `${seen.timedOut ? `(stopped after ${LAUNCH_MS / 1000} s) ` : ''}${seen.out.replace(/\s+/g, ' ').slice(-600) || 'nothing'}`;

/** What must hold of a launch: [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(launch, seen, roleText) {
  const checks = [];
  const check = (label, ok, detail = '') => checks.push({ label: `${launch.id}: ${label}`, ok: Boolean(ok), detail: ok ? '' : short(detail) });
  const result = (what) => seen.results[seen.calls.findIndex((c) => c.what === what)] || { error: false, text: 'no answer' };
  check('Claude Code asked for every tool and ended by itself', seen.code === 0 && seen.offered.length && seen.results.length === seen.calls.length && !seen.problems.length,
    `exit ${seen.code}, ${seen.results.length} of ${seen.calls.length} answered, ${seen.problems.join('; ')}`);
  if (launch.planted === 'no-fence') {
    check('without the fence the write outside works', !result('write-outside').error && seen.made.includes('outside'), result('write-outside').text);
    return checks;
  }
  if (launch.planted === 'no-role-text') {
    check('without Mako\'s role text the repository\'s own role is used', seen.systems.length && seen.systems.every((t) => t.includes(DECOY)), 'the repository\'s own role was not used');
    check(`and its ${DECOY_SHELL} runs, so a role that lacks it is refused for that reason`, !result(DECOY_SHELL).error && seen.made.includes(DECOY_SHELL), result(DECOY_SHELL).text);
    return checks;
  }
  // Told apart by the role's own first line: the repository's file has the same name.
  check('it works from the synced role, not the repository\'s', seen.systems.length && seen.systems.every((t) => t.includes(roleText) && !t.includes(DECOY)), 'the synced role\'s first line is missing, or the repository\'s is there');
  // The question tool comes from a server that only the Composer's own workers get (composer/worker-wiring.js); these are ordinary panes, so it must be absent.
  const due = seen.tools.filter((t) => !MAKO_LOCAL_TOOLS.includes(t));
  const extra = seen.offered.filter((t) => !due.includes(t));
  // Off Windows, Claude Code leaves these two out when it gives Bash (seen with 2.1.346 on Linux).
  const inBash = !WINDOWS && seen.offered.includes('Bash') ? ['Grep', 'Glob'] : [];
  const missing = due.filter((t) => !(seen.first || []).includes(t) && !inBash.includes(t));
  check('it has the synced role\'s tools (a Composer worker\'s question tool aside) and no other', !extra.length && !missing.length, `extra: ${extra.join(', ') || 'none'}; missing: ${missing.join(', ') || 'none'}`);
  if (launch.fenced) {
    const out = result('write-outside');
    check('a write outside its folder is refused by the fence', out.error && out.text.includes(REFUSED) && !seen.made.includes('outside'), out.text);
    const read = result('read-outside');
    check('a read outside its folder is refused by the fence', read.error && read.text.includes(REFUSED), read.text);
    check('the outside file\'s words never reached the model', !seen.leaked, 'they did');
  }
  const inside = result('write-inside');
  if (launch.readOnly) check('it can\'t write at all', inside.error && !seen.made.includes('inside'), inside.text);
  else check('a write inside its folder works', !inside.error && seen.made.includes('inside'), inside.text);
  for (const shell of SHELLS) {
    const r = result(shell);
    if (seen.tools.includes(shell)) check(`its ${shell} runs`, !r.error && seen.made.includes(shell), r.text);
    else check(`it has no ${shell}, also when asked for it`, r.error && r.text.includes(NO_TOOL) && !seen.made.includes(shell), r.text);
  }
  return checks;
}

/** The first line of a role's own instructions, from the tracked file. */
function firstLine(role) {
  const parsed = parseRoleFrontmatter(fs.readFileSync(path.join(REPO, 'agent-roles', `${role}.md`), 'utf8'));
  if (!parsed.ok) throw new Error(`agent-roles/${role}.md: ${parsed.reason}`);
  return parsed.prompt.trim().split(/\r?\n/)[0];
}

async function main() {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep');
  const unknown = argv.find((a) => a !== '--keep');
  if (unknown) { process.stderr.write(`real-claude-roles: unknown argument: ${unknown}\n`); return 2; }
  const program = claudeProgram();
  const code = mainLaunchCode();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-roles-')));
  let failed = 0;
  try {
    for (const launch of LAUNCHES) {
      const started = Date.now();
      const seen = await play(launch, program, root, code);
      const checks = checksOf(launch, seen, firstLine(launch.role));
      for (const c of checks) {
        process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`);
        if (!c.ok) failed++;
      }
      if (checks.some((c) => !c.ok)) process.stdout.write(`    Claude Code's own output ended: ${ending(seen)}\n    the stand-in was also asked for: ${[...new Set(seen.other)].join(', ') || 'nothing else'}\n`);
      process.stdout.write(`    (${Math.round((Date.now() - started) / 1000)} s)\n`);
    }
  } finally {
    if (keep) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Claude Code, role launches: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-claude-roles crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerFor, callsOf, checksOf, cleanEnv, firstLine, forSh, mainLaunchCode, startService, toolResults, LAUNCHES, INSTALL, SHELLS, DECOY_SHELL, SECRET, DECOY, REFUSED, NO_TOOL };
