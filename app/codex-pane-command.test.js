'use strict';
// Run: node app/codex-pane-command.test.js
//
// The PowerShell line of a Codex pane (connector-launch.js, CODEX_PANE_COMMAND), run in PowerShell with a
// stand-in `codex` that lists `--no-daemon` in its help, one that doesn't (0.142.3 exits on the option),
// one whose help can't be read, and none at all. A real Codex is app/e2e/real-codex-pane.js.
// Windows PowerShell, as Blue's panes use; elsewhere `pwsh` when it is installed, else SKIPPED.

const fs = require('fs');
const os = require('os');
const path = require('path');
const helpers = require('./helper-programs.js');
const { CODEX_PANE_COMMAND } = require('./connector-launch.js');

const windows = process.platform === 'win32';
let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label} (${String(detail).slice(0, 400)})\n`); failed++; }
}

function findPowerShell() {
  if (windows) return helpers.path('powershell');
  return (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, 'pwsh')).find((f) => fs.existsSync(f)) || null;
}

const STUB = `'use strict';
const args = process.argv.slice(2);
if (args[0] !== '--help') { console.log('RUN ' + JSON.stringify(args)); process.exit(0); }
const kind = process.env.MAKO_TEST_CODEX;
if (kind === 'broken') { console.error('no help today'); process.exit(3); }
console.log('Options:\\n  -c, --config <key=value>\\n          Set a value\\n      --no-alt-screen\\n          Not the same as --no-daemon');
if (kind === 'new') console.log('      --no-daemon\\n          Run without the shared background server');
`;

const shell = findPowerShell();
if (!shell) {
  process.stdout.write('codex-pane-command: SKIPPED (no PowerShell on this machine; CI runs it on Windows)\n');
  process.exit(0);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-codex-line-'));
try {
  const bin = path.join(root, 'bin');
  const empty = path.join(root, 'empty');
  fs.mkdirSync(bin); fs.mkdirSync(empty);
  fs.writeFileSync(path.join(bin, 'stub.js'), STUB);
  if (windows) fs.writeFileSync(path.join(bin, 'codex.cmd'), `@"${process.execPath}" "%~dp0stub.js" %*\r\n`);
  else { fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${bin}/stub.js" "$@"\n`); fs.chmodSync(path.join(bin, 'codex'), 0o755); }
  const run = (dir, kind) => {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^path$/i.test(k)) env[k] = v;
    const system = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
    const r = helpers.spawnSync(shell, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', CODEX_PANE_COMMAND],
      { env: { ...env, PATH: `${dir}${path.delimiter}${system}`, MAKO_TEST_CODEX: kind }, encoding: 'utf8', timeout: 60000 });
    if (r.error) throw r.error;
    return `${r.stdout}\n${r.stderr}`;
  };
  const args = (out) => (/^RUN (.*?)\s*$/m.exec(out) || [])[1];
  const PLAIN = '["--config","features.apps=false"]';
  const NOTE = 'Mako: codex --help could not be read';

  let out = run(bin, 'new');
  assert(args(out) === '["--config","features.apps=false","--no-daemon"]' && !out.includes(NOTE), 'a Codex that knows --no-daemon gets it, after apps off', out);
  out = run(bin, 'old');
  assert(args(out) === PLAIN && !out.includes(NOTE), 'one that only mentions it in a sentence doesn\'t, and nothing is said', out);
  out = run(bin, 'broken');
  assert(args(out) === PLAIN && out.includes(NOTE), 'one whose help can\'t be read starts with apps off, and the pane says so', out);
  out = run(empty, 'none');
  assert(args(out) === undefined && /codex/.test(out) && /not recognized/.test(out) && !out.includes(NOTE), 'with no Codex installed, PowerShell\'s own error shows', out);
} finally { fs.rmSync(root, { recursive: true, force: true }); }

process.stdout.write(`\ncodex-pane-command: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
