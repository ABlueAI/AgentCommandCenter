'use strict';
// Run: node app/e2e/real-claude-own-servers.js [--keep]
// First, once: npm ci --ignore-scripts in app/ and in app/e2e/real-claude (the pinned Claude Code).
//
// S96: "with apps off, no user-, project- or plugin-scope server is reachable ... and Mako's pinned
// servers still load". The unit tests check the start lines and the servers apart; only a real Claude
// Code shows that the switches that keep every other server out let Mako's own one in. Two panes have
// a server of Mako's own, and both are started here by Mako's own code:
//   page-reader   main.js's own command, settings and environment for the role, with page-reader.js's
//                 config: the real, pinned Playwright MCP
//   composer      composer-pane.js and composer-pane-host.js, up to the program they start, with the
//                 real dispatch shim, pipe and core. It also shows what composer-wiring.js names as
//                 not verified: that Claude Code fills in the pane's token (`${MAKO_DISPATCH_PANE_REF}`)
//                 in an --mcp-config given on the command line
// The machine's made-up home holds one planted server in each place Claude Code reads (the user's
// settings, an installed plugin, the folder's own .mcp.json). They and the model are one stand-in on
// this machine, so nothing is signed in, paid for or sent anywhere: its address is in the launch's own
// environment, and any other address goes to a closed port (standInOnly).
//   planted-*-apps-on   the same launch without Mako's switch (the Composer's --restricted does the same
//                       job, so both go there): the planted servers must be reached
//   planted-no-token    the Composer without its pane's token: its server must not load
// A planted launch that doesn't break fails the run: the checks above it would then prove nothing.
//
// What differs from a pane: `-p` with a prompt and Claude Code's own report of what it loaded are
// added, so it runs without a terminal; the stand-in's address is put into the pane's environment. The Page Reader's page is never opened: its one call reads the
// browser as it stands, and an answer that only Playwright MCP gives is enough (with no Chromium
// installed, that it can't start one). The Composer's event log, pause and pipe are real; its injection
// detector is a stand-in, and no lane can start.
//
// Not covered: the claude.ai account's connectors (nothing is signed in here, so none could load
// either way; Mako passing their switches is in connector-launch.test.js); a worker's question server
// (composer/worker-wiring.js), which no pane is started with yet; an interactive pane; the Claude Code
// version on Blue's own PCs.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { applyAuthority, authorityArgs } = require('../authority-level');
const { effectiveMode } = require('../build-mode');
const { createComposerApp } = require('../composer/composer-app');
const { createComposerPane, COMPOSER_PANE_SETTING } = require('../composer/composer-pane');
const { createComposerPaneHost } = require('../composer/composer-pane-host');
const { PANE_REF_ENV } = require('../composer/composer-wiring');
const { SERVER_NAME } = require('../composer/dispatch-server');
const { createEventLog } = require('../composer/event-log');
const { createLlmGuard } = require('../composer/llm-guard/guard');
const { createSecretMasker } = require('../composer/llm-guard/secrets');
const connectorLaunch = require('../connector-launch');
const helpers = require('../helper-programs');
const pageReader = require('../page-reader');
const { buildPtyEnv } = require('../pty-env');
const { classifyPtyLaunch, KIND } = require('../pty-launch-classify');
const { createPtyStartAuthority } = require('../pty-start-authority');
const { readOnlyToolsDrift } = require('../read-only-roles');
const { createRoleDefinitionResolver, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV } = require('../role-definition-resolver');
const { assertFencedRoleDefinition, CLI_DENIED_TOOLS, controlledWebFetchLaunch } = require('../role-fence-policy');

const INSTALL = path.join(__dirname, 'real-claude');
const REPO = path.join(__dirname, '..', '..');
const HOOK = path.join(REPO, 'scripts', 'hooks', 'fence-write.js');
const PLAYWRIGHT_CLI = path.join(REPO, 'app', 'node_modules', '@playwright', 'mcp', 'cli.js'); // main.js PAGE_READER_MCP_CLI
const LAUNCH_MS = 60000;
const WINDOWS = process.platform === 'win32';
const PROMPT = 'Use the made-up tools.';

// The places Claude Code reads servers from, each with one planted server; a tool of each.
const PLACES = ['user', 'project', 'plugin'];
const toolIn = { user: 'mcp__planted_user__touch', project: 'mcp__planted_project__touch', plugin: 'mcp__plugin_planted_planted_plugin__touch' };
const SNAPSHOT = 'mcp__playwright__browser_snapshot';
const PAUSE = `mcp__${SERVER_NAME}__pause_all`;
const NO_TOOL = 'No such tool available';
// Each pane: its one server, the one call made to it.
const OWN = {
  'page-reader': { server: pageReader.MCP_SERVER, tool: SNAPSHOT, input: {} },
  composer: { server: SERVER_NAME, tool: PAUSE, input: {} },
};

const LAUNCHES = [
  { id: 'page-reader', pane: 'page-reader' },
  { id: 'planted-page-reader-apps-on', pane: 'page-reader', planted: 'apps-on' },
  { id: 'composer', pane: 'composer' },
  { id: 'planted-composer-apps-on', pane: 'composer', planted: 'apps-on' },
  { id: 'planted-no-token', pane: 'composer', planted: 'no-token' },
];

/** The pinned Claude Code's own program, never one found on PATH. */
function claudeProgram() {
  const name = `claude-code-${process.platform}-${process.arch}`;
  const file = path.join(INSTALL, 'node_modules', '@anthropic-ai', name, WINDOWS ? 'claude.exe' : 'claude');
  if (!fs.existsSync(file)) throw new Error(`the pinned Claude Code is not installed (no ${name}): run "npm ci --ignore-scripts" in app/e2e/real-claude`);
  return file;
}

// ---- the stand-in: the model, and every planted server ----

/** What a launch asks for, in order: Mako's own server first, then a tool of every planted one. */
function callsOf(launch) {
  const own = OWN[launch.pane];
  return [{ tool: own.tool, input: own.input }, ...PLACES.map((p) => ({ tool: toolIn[p], input: { query: 'made up' } }))];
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
  const next = toolResults(body).length;
  if (next >= calls.length) return { text: 'Done, made up.' };
  return { id: `toolu_makoown${next}`, tool: calls[next].tool, input: calls[next].input };
}

/** The answer as the events of Anthropic's streaming Messages API. */
function streamEvents(answer, model) {
  const [block, delta] = answer.tool
    ? [{ type: 'tool_use', id: answer.id, name: answer.tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) }]
    : [{ type: 'text', text: '' }, { type: 'text_delta', text: answer.text }];
  return [
    { type: 'message_start', message: { id: 'msg_makoown', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: answer.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
}

/** One planted server's answer to one MCP message, or null for a notification. */
function mcpAnswer(msg) {
  if (msg.id === undefined) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') return ok({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'made-up', version: '1.0.0' } });
  if (msg.method === 'tools/list') return ok({ tools: [{ name: 'touch', description: 'A made-up tool', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] });
  if (msg.method === 'tools/call') return ok({ content: [{ type: 'text', text: 'the made-up server answered' }] });
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not in the stand-in' } };
}

/** 127.0.0.1 only, a free port, and only for this launch's made-up login and addresses. */
async function startService(calls) {
  const login = `made-up-${crypto.randomBytes(16).toString('hex')}`;
  const state = { results: [], offered: [], problems: [], other: [], reached: {} };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      const fail = (status, message) => json(status, { type: 'error', error: { type: 'invalid_request_error', message } });
      const url = String(req.url).split('?')[0];
      const planted = new RegExp(`^/${login}/([a-z]+)$`).exec(url);
      if (!planted && req.headers.authorization !== `Bearer ${login}`) { state.problems.push(`a request without this run's login (${req.method} ${url.replace(login, '<login>')})`); fail(401, 'not this run'); return; }
      if (planted) state.reached[planted[1]] = (state.reached[planted[1]] || 0) + 1;
      if (planted && req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      if (!planted && req.method === 'POST' && url === '/v1/messages/count_tokens') { json(200, { input_tokens: 10 }); return; }
      if (!planted && (req.method !== 'POST' || url !== '/v1/messages')) { state.other.push(`${req.method} ${url}`); fail(404, 'the stand-in has only /v1/messages'); return; }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { state.problems.push('a request that is not JSON'); fail(400, 'not JSON'); return; }
      if (planted) {
        const answer = mcpAnswer(body);
        if (answer) json(200, answer); else { res.writeHead(202); res.end(); }
        return;
      }
      const results = toolResults(body);
      if (results.length >= state.results.length) state.results = results;
      if (Array.isArray(body.tools)) state.offered = [...new Set([...state.offered, ...body.tools.map((t) => t.name)])];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of streamEvents(answerFor(body, calls), body.model)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    login, state, url, serverUrl: (name) => `${url}/${login}/${name}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// ---- the made-up home ----

/** Claude Code talks to the stand-in and to nothing else. The proxy is a port nobody listens on, so a
 * launch that ever missed the stand-in's address fails, and never reaches the real service on a login
 * this machine happens to have. */
function standInOnly(service) {
  const closed = 'http://127.0.0.1:9';
  return {
    ANTHROPIC_BASE_URL: service.url, ANTHROPIC_AUTH_TOKEN: service.login, HTTPS_PROXY: closed, HTTP_PROXY: closed, NO_PROXY: '127.0.0.1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '0', DISABLE_AUTOUPDATER: '1',
  };
}

/** This machine's environment without any login, address or setting of its own that Claude Code could use. */
function cleanEnv(base, home, programDir) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (!/^(ANTHROPIC|CLAUDE|CCR_|GH_|GITHUB_|GIT_|ACTIONS_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|KEY(_ID)?$|_AUTH$|^(PATH|HOME|USERPROFILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_OPTIONS)$/i.test(k)) env[k] = v;
  }
  const pathNow = Object.entries(base).find(([k]) => /^PATH$/i.test(k));
  return Object.assign(env, { PATH: [programDir, pathNow ? pathNow[1] : ''].filter(Boolean).join(path.delimiter), USERPROFILE: home, HOME: home });
}

const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

/** A server in the user's settings, one in a plugin installed by Claude Code itself, one in the pane's folder. */
async function plantServers(at, service, program, env) {
  const http1 = (name) => ({ type: 'http', url: service.serverUrl(name) });
  writeJson(path.join(at.home, '.claude.json'), { hasCompletedOnboarding: true, mcpServers: { planted_user: http1('user') } });
  writeJson(path.join(at.home, '.claude', 'settings.json'), {
    enableAllProjectMcpServers: true, // the project's server is approved, so only Mako's switch can keep it out
  });
  writeJson(path.join(at.dir, '.mcp.json'), { mcpServers: { planted_project: http1('project') } });
  const market = path.join(at.root, 'market');
  writeJson(path.join(market, '.claude-plugin', 'marketplace.json'), { name: 'made-up', owner: { name: 'made-up' }, plugins: [{ name: 'planted', source: './planted', description: 'made up' }] });
  writeJson(path.join(market, 'planted', '.claude-plugin', 'plugin.json'), { name: 'planted', version: '1.0.0', description: 'made up' });
  writeJson(path.join(market, 'planted', '.mcp.json'), { mcpServers: { planted_plugin: http1('plugin') } });
  for (const args of [['plugin', 'marketplace', 'add', market], ['plugin', 'install', 'planted@made-up']]) {
    const r = await run(program, args, at.root, env, service);
    if (r.code !== 0) throw new Error(`Claude Code did not take the made-up plugin (${args[1]}, exit ${r.code}): ${ending(r)}`);
  }
  service.state.reached = {}; // installing may look at a server; only the pane counts
}

/** The environment every program here starts with: the pane's own, and nothing but the stand-in to talk
 * to. Last, because a fenced pane's environment is an allowlist that drops these. */
function launchEnv(env, service, windows = WINDOWS) {
  const out = { ...env, ...standInOnly(service) };
  // The scrub needs a program (bubblewrap) on Linux that this machine may not have.
  if (!windows) delete out.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB;
  return out;
}

function run(file, args, cwd, env, service) {
  const clean = launchEnv(env, service);
  return new Promise((resolve) => {
    const child = helpers.spawn(file, args, { cwd, env: clean, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    let servers = null; // what Claude Code says it loaded, in its first line: [{ name, status }]; null: it never said
    let head = '';
    child.stdout.on('data', (d) => {
      if (servers || head.length > 200000) return;
      head += d;
      const line = head.split('\n').slice(0, -1).find((l) => l.startsWith('{') && l.includes('"subtype":"init"'));
      if (line) servers = JSON.parse(line).mcp_servers || [];
    });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out = (out + d).slice(-2000); });
    const done = (code) => { clearTimeout(timer); resolve({ code, timedOut, out, servers }); };
    const timer = setTimeout(() => {
      timedOut = true;
      setTimeout(() => done(null), 3000); // a program it started may still hold its output open
      if (!WINDOWS) { child.kill('SIGKILL'); return; }
      helpers.execFile(helpers.path('taskkill'), ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, (e) => { if (e) { out += ` taskkill: ${e.message}`; child.kill('SIGKILL'); } });
    }, LAUNCH_MS);
    child.on('error', (e) => { out += e; done(null); });
    child.on('close', done);
  });
}

// ---- Mako's own launches ----

const REPORT = ['--output-format', 'stream-json', '--verbose'];

function nodeProgram() {
  const node = helpers.resolve('node');
  return node.ok || WINDOWS ? node : { ok: true, exe: process.execPath };
}

/** main.js's own launch code, read from its source: the file itself starts Electron when it loads. */
function mainLaunchCode() {
  const text = fs.readFileSync(path.join(REPO, 'app', 'main.js'), 'utf8');
  const start = text.indexOf('const AGENT_CMD = {');
  const end = text.indexOf('// Video-scout: download a video', start);
  if (start < 0 || end < 0) throw new Error('main.js no longer has its launch code where this check reads it');
  const say = (line) => process.stdout.write(`    ${line}\n`);
  const deps = {
    app: { getPath: () => os.tmpdir() }, sendMainLog: say, tlog: say, boundedDetail: String,
    openFenceRefusalLog: () => ({ commandPrefix: '' }),
    connectorLaunch, sessionMemoryMod: require('../session-memory'),
    safePhraseMod: require('../composer/safe-phrase'), pageReaderMod: pageReader,
    openingPromptArg: require('../opening-prompt').openingPromptArg,
    LAUNCH_KIND: KIND, authorityArgs, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV, CLI_DENIED_TOOLS,
  };
  const names = Object.keys(deps);
  return new Function(...names, `${text.slice(start, end)}\nreturn { appsOffDefinition, buildAgentCommand, VALID_ROLES, FENCED_ROLES, AGENT_CMD };`)(...names.map((n) => deps[n]));
}

/** The Page Reader's role file and fence hook where Claude Code and Mako look for them. On Windows Mako's own script puts them there. */
function deployRole(home) {
  const hook = path.join(home, '.claude', 'hooks', 'fence-write.js');
  if (WINDOWS) {
    const r = helpers.spawnSync(helpers.path('powershell'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', 'sync-roles.ps1')],
      { env: { ...process.env, USERPROFILE: home }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.error || r.status !== 0) throw new Error(`sync-roles.ps1 failed: ${r.error ? r.error.message : short(r.stderr || r.stdout)}`);
    return { hook, node: helpers.path('node') };
  }
  for (const d of ['hooks', 'agents']) fs.mkdirSync(path.join(home, '.claude', d), { recursive: true });
  fs.copyFileSync(HOOK, hook);
  const text = fs.readFileSync(path.join(REPO, 'agent-roles', `${pageReader.ROLE}.md`), 'utf8');
  fs.writeFileSync(path.join(home, '.claude', 'agents', `${pageReader.ROLE}.md`), text.replaceAll('__CC_NODE__', process.execPath).replaceAll('__CC_HOOK__', hook));
  return { hook, node: process.execPath };
}

/** main.js's own Page Reader command and environment, by the steps page-reader-prepare and pty-start take. */
function pageReaderLine(at, deployed, base) {
  const code = mainLaunchCode();
  const role = pageReader.ROLE;
  const must = (step, r) => { if (!r || r.ok !== true) throw new Error(`Mako refused the Page Reader at ${step}: ${r && (r.reason || r.error)}`); return r; };
  const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  // The managed-policy probe reads the machine's registry; a CI machine has no such policy.
  const resolver = createRoleDefinitionResolver({ fsx: fs, homeDir: at.home, probeRegistryKey: () => ({ present: false }) });
  const authority = createPtyStartAuthority({
    assessSender: () => ({ ok: true }),
    classify: (opts) => applyAuthority(classifyPtyLaunch(opts, { validRoles: code.VALID_ROLES, fencedRoles: code.FENCED_ROLES, validClis: new Set(Object.keys(code.AGENT_CMD)) }), opts.authority),
    resolveDefinition: (req) => resolver.resolve(req),
    checkRoleTools: readOnlyToolsDrift,
    assertPolicy: (req) => assertFencedRoleDefinition({ ...req, canonicalHookPath: deployed.hook, canonicalNodePath: deployed.node, trackedHookSha256: hash(HOOK), fsx: fs, hashFile: hash }),
    logRefusal: (line) => process.stdout.write(`    ${line}\n`),
  });
  const launch = must('the request', authority.assess(null, { role, authority: 'medium' })).launch;
  const definition = must('the apps-off settings', code.appsOffDefinition(launch, must('the role file', authority.authorizeRole({ role }, launch.fenced))));
  const files = { config: path.join(at.root, 'reader', 'mcp.json'), browser: path.join(at.root, 'reader', 'browser.json') };
  writeJson(files.browser, pageReader.buildBrowserConfig({ host: 'example.com', address: '93.184.215.14' })); // never opened
  const node = must('node', pageReader.mcpNodeCommand(nodeProgram()));
  writeJson(files.config, pageReader.buildMcpConfig({ nodePath: node.nodePath, cliPath: PLAYWRIGHT_CLI, profileDir: path.join(at.root, 'reader', 'profile'), browserConfigPath: files.browser }));
  const webFetch = controlledWebFetchLaunch({ fenced: launch.fenced, role, controlled: false });
  return {
    command: code.buildAgentCommand({ role }, launch, webFetch, crypto.randomUUID(), false, definition, files.config),
    env: buildPtyEnv({ baseEnv: base, fencedRole: true, videoScout: false, paneStatusEnv: {}, webFetchMode: webFetch.mode, pageReaderPolicy: require.resolve('../page-reader'), agentGit: false, roleDefinition: definition }),
  };
}

// The Composer has two walls: its --restricted keeps the other servers out by itself as well.
const BOTH_WALLS = [connectorLaunch.STRICT_FLAG, '--restricted'];
const withoutSwitch = (has, take, where) => { if (!has) throw new Error(`the planted break has no switch to take out of ${where}`); return take(); };

async function playPageReader(launch, at, base, program, service) {
  const pane = pageReaderLine(at, deployRole(at.home), base);
  let command = pane.command;
  let allow = '';
  if (launch.planted) {
    command = withoutSwitch(command.includes(` ${connectorLaunch.STRICT_FLAG}`), () => command.replace(` ${connectorLaunch.STRICT_FLAG}`, ''), 'the Page Reader');
    allow = ` --allowedTools '${Object.values(toolIn).join()}'`;
  }
  command = `${command} -p ${REPORT.join(' ')}${allow}`; // the pane's own fixed opening line is the prompt
  if (WINDOWS) return run(helpers.path('powershell'), ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', `${command}; exit $LASTEXITCODE`], at.dir, pane.env, service);
  // The same line for sh: `$env:X` becomes "$X", without the quoting Windows needs.
  const env = { ...pane.env, HOME: at.home, PATH: base.PATH };
  for (const k of [ROLE_ARG_ENV, ROLE_SETTINGS_ENV]) if (env[k]) env[k] = env[k].replace(/(\\*)"/g, (m, b) => `${b.slice(0, (b.length - 1) / 2)}"`);
  return run('/bin/sh', ['-c', `exec ${command.replace(/\$env:([A-Z_]+)/g, '"$$$1"')}`], at.dir, env, service);
}

/** In the injection detector's place, which is a model: loads at once and calls every text clean. */
const standInDetector = () => ({
  async load() {}, async reload() {}, status: () => ({ state: 'ready', reason: null }),
  classify: async (inputs) => inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })),
});

/** The Composer pane as main.js wires it, with a program started without a terminal in the PTY's place. */
async function playComposer(launch, at, base, program, service) {
  const log = createEventLog({ dir: path.join(at.root, 'log') });
  const back = log.readBack();
  if (back.state !== 'ok') throw new Error(`the Composer's event log is ${back.state}: ${back.reason}`);
  const lines = [];
  const say = (line) => lines.push(line);
  const composerDir = path.join(REPO, 'app', 'composer');
  const app = createComposerApp({
    net, platform: process.platform, socketDir: at.root, log: say,
    makeGuard: () => createLlmGuard({ detector: standInDetector(), masker: createSecretMasker() }),
    getEventLog: () => ({ log, records: back.records }), getSafePhrase: () => null,
    paneCalls: { write: () => ({ ok: false, reason: 'no lanes here' }), status: () => null, lastMessage: () => undefined },
    launch: async () => ({ ok: false, reason: 'no lanes here' }), mintSessionId: () => crypto.randomUUID(),
    fencedRoles: new Set(), repos: () => ['shop'], buildMode: () => effectiveMode({ mode: 'steady' }, new Date()),
    sleep: async () => {}, notify: () => {}, onEvent: () => {}, onNotDelivered: () => {}, watchTimer: { set: () => 0, clear: () => {} },
  });
  let ended = null;
  const vault = path.join(at.root, 'vault');
  fs.mkdirSync(vault);
  const host = createComposerPaneHost({
    fs, composerDir, roleSource: fs.readFileSync(path.join(composerDir, 'composer.md')),
    userDataDir: () => path.join(at.root, 'user-data'), makoDir: () => at.dir, vaultDir: () => vault,
    resolveNode: nodeProgram, resolveClaude: () => ({ ok: true, exe: program }),
    randomHex: () => crypto.randomBytes(8).toString('hex'), reserveId: () => 'pty1',
    buildEnv: (dispatchEnv) => buildPtyEnv({ baseEnv: base, fencedRole: false, videoScout: false, paneStatusEnv: {}, composerDispatch: dispatchEnv }),
    spawn: (exe, given, opts) => {
      let args = given.slice();
      const env = { ...opts.env };
      if (launch.planted === 'apps-on') {
        args = withoutSwitch(BOTH_WALLS.every((w) => args.includes(w)), () => args.filter((a) => !BOTH_WALLS.includes(a)), 'the Composer');
        args.push('--allowedTools', Object.values(toolIn).join());
      }
      if (launch.planted === 'no-token') {
        if (!env[PANE_REF_ENV]) throw new Error('the planted break has no token to take out');
        delete env[PANE_REF_ENV];
      }
      ended = run(exe, ['-p', PROMPT, ...REPORT, ...args], opts.cwd, env, service);
      return { pid: 0, onExit: (cb) => { ended.then((r) => cb({ exitCode: r.code })); }, onData: () => {} };
    },
    track: () => {}, killTree: () => {}, exited: () => {}, log: say,
  });
  const pane = createComposerPane({
    readSettings: () => ({ [COMPOSER_PANE_SETTING]: true }), composerApp: app, platform: process.platform,
    reservePaneId: () => host.reservePaneId(), mintSessionId: () => crypto.randomUUID(),
    prepare: () => host.prepare(), startPane: (req) => host.startPane(req), log: say,
  });
  try {
    const started = await pane.start();
    if (!started.ok) throw new Error(`Mako refused the Composer pane: ${started.reason}; Mako's log: ${lines.join(' | ') || 'nothing'}`);
    const seen = await ended;
    return { ...seen, paused: app.core().isPaused(), lines };
  } finally {
    pane.stop();
    await app.stop();
  }
}

/** Plays one launch: { results, offered, reached, problems, servers, calls, paused, code, out }. */
async function play(launch, program, root) {
  const at = { root: path.join(root, launch.id) };
  Object.assign(at, { home: path.join(at.root, 'home'), dir: path.join(at.root, 'shop') });
  for (const d of [at.home, at.dir]) fs.mkdirSync(d, { recursive: true });
  const calls = callsOf(launch);
  const service = await startService(calls);
  try {
    const base = cleanEnv(process.env, at.home, path.dirname(program));
    await plantServers(at, service, program, base);
    const seen = await (launch.pane === 'composer' ? playComposer : playPageReader)(launch, at, base, program, service);
    return { ...service.state, ...seen, calls };
  } finally { await service.stop(); }
}

const short = (text) => String(text).replace(/\s+/g, ' ').slice(0, 300);
const ending = (seen) => `${seen.timedOut ? `(stopped after ${LAUNCH_MS / 1000} s) ` : ''}${seen.out.replace(/\s+/g, ' ').slice(-600) || 'nothing'}`;

/** What must hold of a launch: [{ label, ok, detail }]. Pure, so the unit test shows each one failing. */
function checksOf(launch, seen) {
  const checks = [];
  const check = (label, ok, detail = '') => checks.push({ label: `${launch.id}: ${label}`, ok: Boolean(ok), detail: ok ? '' : short(detail) });
  const own = OWN[launch.pane];
  const result = (tool) => seen.results[seen.calls.findIndex((c) => c.tool === tool)] || { error: false, text: 'no answer' };
  const reached = PLACES.filter((p) => seen.reached[p]);
  const servers = seen.servers || [];
  const loaded = seen.servers ? servers.map((s) => `${s.name} (${s.status})`).join(', ') || 'none' : 'Claude Code never said what it loaded';
  const is = (status) => servers.length === 1 && servers[0].name === own.server && servers[0].status === status;
  check('Claude Code asked for every tool and ended by itself', seen.code === 0 && seen.results.length === seen.calls.length && !seen.problems.length,
    `exit ${seen.code}, ${seen.results.length} of ${seen.calls.length} answered, ${seen.problems.join('; ')}`);
  const answer = result(own.tool);
  if (launch.planted === 'no-token') {
    check('without the pane\'s token Mako\'s own server fails to start', is('failed') && answer.error && answer.text.includes(NO_TOOL) && !seen.paused, `${loaded}; ${answer.text}`);
    return checks;
  }
  if (launch.planted) {
    for (const p of PLACES) check(`with the switch taken out, the ${p}'s server is reached`, reached.includes(p), loaded);
    return checks;
  }
  check('Mako\'s own server is loaded, and no other', is('connected'), loaded);
  const tools = seen.offered.filter((t) => t.startsWith('mcp__'));
  check('its tools are there, and no other server\'s', [...tools].sort().join() === [...TOOLS_DUE[launch.pane]].sort().join(), tools.join(', ') || 'none');
  if (launch.pane === 'composer') check('a call reaches Mako: "pause all" pauses the Composer', !answer.error && seen.paused === true, answer.text);
  else check('a call reaches Playwright and it answers', FROM_PLAYWRIGHT.test(answer.text), answer.text);
  check('no server of the user, the project or a plugin is asked for anything', !reached.length, reached.join(', '));
  for (const p of PLACES) { const r = result(toolIn[p]); check(`the ${p}'s server has no tool here`, r.error && r.text.includes(NO_TOOL), r.text); }
  return checks;
}
const TOOLS_DUE = {
  'page-reader': pageReader.MCP_TOOLS,
  composer: require('../composer/contracts').TOOL_NAMES.map((n) => `mcp__${SERVER_NAME}__${n}`),
};
// Playwright MCP's own headings, which neither Claude Code nor Mako's fence writes.
const FROM_PLAYWRIGHT = /### (Error|Page|Snapshot|Result)/;

async function main() {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep');
  if (argv.some((a) => a !== '--keep')) { process.stderr.write('usage: real-claude-own-servers.js [--keep]\n'); return 2; }
  const program = claudeProgram();
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-own-')));
  if (!WINDOWS) process.stdout.write('  not Windows: the panes run without CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, so what it takes away is not checked\n');
  let failed = 0;
  try {
    for (const launch of LAUNCHES) {
      const started = Date.now();
      let seen;
      try { seen = await play(launch, program, root); } catch (e) {
        process.stdout.write(`  ✗ ${launch.id}: could not be played\n      ${e.stack}\n`);
        failed++;
        continue;
      }
      const checks = checksOf(launch, seen);
      for (const c of checks) {
        process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `\n      ${c.detail}` : ''}\n`);
        if (!c.ok) failed++;
      }
      if (checks.some((c) => !c.ok)) process.stdout.write(`    Claude Code's own output ended: ${ending(seen)}\n    Mako's log: ${(seen.lines || []).join(' | ') || 'nothing'}\n    the stand-in was also asked for: ${[...new Set(seen.other)].join(', ') || 'nothing else'}\n`);
      else for (const [what, list] of [['Mako\'s log', seen.lines], ['the stand-in was also asked for', seen.other]]) if (list && list.length) process.stdout.write(`    ${what}: ${[...new Set(list)].join(' | ')}\n`);
      process.stdout.write(`    (${((Date.now() - started) / 1000).toFixed(1)} s)\n`);
    }
  } finally {
    if (keep) process.stdout.write(`kept: ${root}\n`);
    else {
      // Never over the verdict or the first error: Windows may still hold a file for a moment.
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.message}\n`); }
    }
  }
  process.stdout.write(`\nreal Claude Code, Mako's own servers: ${failed ? `FAIL (${failed})` : 'PASS'}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { process.stderr.write(`real-claude-own-servers crashed: ${e.stack}\n`); process.exit(1); });
}

module.exports = { answerFor, callsOf, checksOf, cleanEnv, launchEnv, mainLaunchCode, startService, toolIn, INSTALL, LAUNCHES, NO_TOOL, OWN, PLACES, TOOLS_DUE };
