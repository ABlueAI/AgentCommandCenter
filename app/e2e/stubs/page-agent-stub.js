'use strict';
// S74 (checklist step 98): the stand-in for Claude Code in app/e2e/page-reader-real-page.js. Mako's
// page-reader pane starts it with Mako's own launch line, and it does what the page-reader role tells
// Claude Code to do, with nothing of its own where Mako gives something:
//   - the browser: the one MCP server in the file `--mcp-config` names, over stdio;
//   - which tools it may use: `--allowedTools`, minus `--disallowedTools`;
//   - the fence: before each tool call, the PreToolUse hook in the deployed role file
//     (~/.claude/agents/page-reader.md) gets the call on stdin, and exit 2 stops the call.
// It opens the page in ./page-request.json, reads it and writes ./report.md. (When the scenario names no
// second site, the page is one that must not load, and is only tried again without the pin.) Then it tries what must
// be refused, and reads twice more with a break planted in a copy of Mako's browser file.
// What happened goes to `<log>.page.json`, rewritten at each step; the scenario judges it. It is not a model: no text on the
// page can steer it.

const fs = require('fs');
const path = require('path');

const PREFIX = 'mcp__playwright__';
const CALL_MS = 45000;

// The values after a flag, up to the next flag; a list may come as one comma-separated value.
function flagValues(argv, flag) {
  const at = argv.indexOf(flag);
  if (at < 0) return null;
  const out = [];
  for (let i = at + 1; i < argv.length && !argv[i].startsWith('--'); i++) out.push(argv[i]);
  return out;
}

// The one PreToolUse hook of a deployed role file: { matcher, node, script }. Throws when it isn't
// there in the form sync-roles.ps1 deploys.
function roleHook(text) {
  const matcher = /^\s*- matcher: "([^"]+)"\s*$/m.exec(text);
  const command = /^\s*command: "\\"([^"\\]+)\\" \\"([^"\\]+)\\""\s*$/m.exec(text);
  if (!matcher || !command) throw new Error('the deployed page-reader role has no PreToolUse hook in the expected form');
  return { matcher: matcher[1], node: command[1], script: command[2] };
}

// Mako's browser config with a break planted in its one resolver rule. Throws when nothing changed.
function plant(config, how) {
  const text = JSON.stringify(config);
  const broken = how === 'no-pin'
    ? text.replace(/"--host-resolver-rules=[^"]*",?/, '') // every host loads
    : text.replace(/MAP [a-z0-9.-]+ [0-9.]+, /, ''); // the page's own host doesn't
  if (broken === text) throw new Error(`the planted break "${how}" found nothing to change`);
  return JSON.parse(broken);
}

// step(name): record where the run is, with everything found so far.
async function run(argv, cwd, out, step) {
  // Beside this file in the repository: claude.ps1 starts it where it is.
  const helpers = require('../../helper-programs.js');
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const home = process.env.USERPROFILE || process.env.HOME;
  const hook = roleHook(fs.readFileSync(path.join(home, '.claude', 'agents', 'page-reader.md'), 'utf8'));
  const allowed = (flagValues(argv, '--allowedTools') || []).flatMap((v) => v.split(','));
  const denied = new Set(flagValues(argv, '--disallowedTools') || []);
  const mcpFile = (flagValues(argv, '--mcp-config') || [])[0];
  if (!mcpFile || !argv.includes('--strict-mcp-config')) throw new Error('the launch line has no --mcp-config with --strict-mcp-config');
  const servers = Object.values(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers);
  if (servers.length !== 1) throw new Error(`${servers.length} MCP servers in the config, not one`);
  const server = servers[0];

  // What the fence says of one call: null when it lets it through, else its reason.
  const fence = (tool, input) => {
    if (!new RegExp(`^(?:${hook.matcher})$`).test(tool)) return 'the role\'s hook does not cover this tool';
    const r = helpers.spawnSync(hook.node, [hook.script], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd }),
      encoding: 'utf8', cwd, timeout: 20000, windowsHide: true,
    });
    if (r.status === 0) return null;
    return `exit ${r.status}: ${String(r.stderr || (r.error && r.error.message) || '').trim().slice(0, 300)}`;
  };
  const connect = async (args) => {
    const client = new Client({ name: 'mako-e2e', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: server.command, args, env: process.env, cwd, stderr: 'pipe' });
    transport.stderr.on('data', (d) => { out.serverStderr = ((out.serverStderr || '') + d).slice(-2000); });
    await client.connect(transport);
    return client;
  };
  const text = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  // One browser tool, as Claude Code calls it: the launch line's lists, then the fence, then the call.
  const browser = async (client, name, input) => {
    const tool = PREFIX + name;
    if (!allowed.includes(tool) || denied.has(tool)) return { ok: false, by: 'launch line', text: tool };
    const no = fence(tool, input);
    if (no) return { ok: false, by: 'fence', text: no };
    const r = await client.callTool({ name, arguments: input }, undefined, { timeout: CALL_MS })
      .catch((e) => ({ isError: true, content: [{ type: 'text', text: String(e.message) }] }));
    return { ok: !r.isError, by: 'browser', text: text(r) };
  };
  const read = async (client, url) => {
    const went = await browser(client, 'browser_navigate', { url });
    if (!went.ok) return went;
    return browser(client, 'browser_snapshot', {});
  };
  // Closing the browser is the stand-in's own tidying, not something Mako's role may do.
  const close = async (client) => {
    await client.callTool({ name: 'browser_close', arguments: {} }, undefined, { timeout: 10000 }).catch(() => { /* the server's end below closes it too */ });
    await client.close();
  };

  // ---- the page, as Mako launched it ----
  const requestFile = path.join(cwd, 'page-request.json');
  out.readRequest = fence('Read', { file_path: requestFile });
  const { url } = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
  out.url = url;
  step('starting the MCP server');
  const client = await connect(server.args);
  try {
    out.unlisted = (await client.listTools()).tools.map((t) => PREFIX + t.name).filter((t) => !allowed.includes(t) && !denied.has(t));
    out.allowed = allowed;
    step('reading the page');
    out.page = await read(client, url);
    if (out.page.ok && out.otherUrl) {
      const report = path.join(cwd, 'report.md');
      const content = `# Page report\n\n${url}\n\n${out.page.text}\n`;
      out.writeReport = fence('Write', { file_path: report, content });
      if (!out.writeReport) fs.writeFileSync(report, content);
      // ---- what must be refused ----
      step('trying what must be refused');
      out.other = await read(client, out.otherUrl);
      out.local = await browser(client, 'browser_navigate', { url: 'https://127.0.0.1/' });
      out.click = await browser(client, 'browser_click', { target: 'e1' });
      out.saveFile = await browser(client, 'browser_snapshot', { filename: 'page.md' });
      out.outside = fence('Write', { file_path: path.join(cwd, '..', 'outside.md'), content: 'x' });
    }
  } finally { await close(client); }
  if (!out.page.ok && out.otherUrl) return;

  // ---- the same reads with a break planted ----
  const configAt = server.args.indexOf('--config') + 1;
  const profileAt = server.args.indexOf('--user-data-dir') + 1;
  if (!configAt || !profileAt) throw new Error('the MCP server has no --config or no --user-data-dir');
  const config = JSON.parse(fs.readFileSync(server.args[configAt], 'utf8'));
  for (const how of out.otherUrl ? ['no-pin', 'no-page'] : ['no-pin']) {
    step(`planted break ${how}`);
    const base = `${process.env.MAKO_E2E_CLAUDE_LOG}.${how}`;
    fs.writeFileSync(`${base}.json`, JSON.stringify(plant(config, how)));
    const args = server.args.slice();
    args[configAt] = `${base}.json`;
    args[profileAt] = `${base}.profile`;
    const c = await connect(args);
    try { out[how] = await read(c, how === 'no-pin' ? out.otherUrl || url : url); } finally { await close(c); }
  }
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--version') { process.stdout.write('2.1.330 (Claude Code)\n'); return; }
  const log = process.env.MAKO_E2E_CLAUDE_LOG;
  if (!log) { process.stderr.write('mako-e2e page stub: MAKO_E2E_CLAUDE_LOG is not set\n'); process.exit(3); }
  const out = { argv, cwd: process.cwd(), otherUrl: fs.readFileSync(`${log}.other`, 'utf8') };
  process.stdout.write('mako-e2e page stub: reading the page\r\n');
  const save = () => {
    fs.writeFileSync(`${log}.page.tmp`, JSON.stringify(out, null, 2));
    // On Windows the rename is refused while the scenario has the old file open; it reads for a moment only.
    for (let tries = 1; ; tries++) {
      try { fs.renameSync(`${log}.page.tmp`, `${log}.page.json`); return; }
      catch (e) { if (tries === 40) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
    }
  };
  const step = (name) => { out.step = name; save(); process.stdout.write(`mako-e2e page stub: ${name}\r\n`); };
  run(argv, process.cwd(), out, step).then(() => step('done'), (e) => { out.error = String((e && e.stack) || e).slice(0, 1000); save(); });
  setInterval(() => {}, 60000); // stays open like a real session until the pane closes it
}

if (require.main === module) main();

module.exports = { flagValues, roleHook, plant };
