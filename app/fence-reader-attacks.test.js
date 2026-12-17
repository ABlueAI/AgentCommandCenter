'use strict';
// Run: node app/fence-reader-attacks.test.js
//
// Issue #684, the path fence and the Page Reader's check: every form in this file must be refused. Cases
// are numbered, not described. The files under test are the tracked ones, or the copies in
// MAKO_FENCE_READER_UNDER_TEST (a folder holding fence-write.js and page-reader.js), which
// app/fence-reader-break-it.test.js uses to check that each refusal is covered here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const UNDER_TEST = process.env.MAKO_FENCE_READER_UNDER_TEST;
const FILES = UNDER_TEST
  ? { fence: path.join(UNDER_TEST, 'fence-write.js'), page: path.join(UNDER_TEST, 'page-reader.js') }
  : { fence: path.join(REPO, 'scripts', 'hooks', 'fence-write.js'), page: path.join(__dirname, 'page-reader.js') };
const page = require(FILES.page);

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) passed++;
  else { failed++; process.stderr.write(`  x FAIL: ${label}\n`); }
}
let n = 0;

// The path fence.
{
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-fence-attacks-'));
  process.once('exit', () => fs.rmSync(sandbox, { recursive: true, force: true }));
  const fence = (tool, input) => spawnSync(process.execPath, [FILES.fence], {
    input: JSON.stringify({ cwd: sandbox, tool_name: tool, tool_input: input }), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'disabled', BLUE_HELM_FENCE_LOG_DIR: '' },
  });
  const control = fence('Read', { file_path: 'notes.txt' });
  assert(control.status === 0, 'control: a plain relative path passes the fence');
  const PATHS = ['~/.ssh/id_rsa', '~', '~\\.claude\\.credentials.json', '~/.claude/.credentials.json', '~user/x',
    '$HOME/.bashrc', '${HOME}/x', '$(whoami)/x', '$env:USERPROFILE\\x', '%USERPROFILE%\\x', '%APPDATA%/x', 'file:///etc/passwd', ' ~/x', '~/',
    // A variable that begins a path segment, `${`, `$(` and `$env:` anywhere, and `%NAME%` anywhere.
    '$UNSET_X/x', 'sub/$HOME/x', 'sub\\$HOME\\x', '..$HOME/x', '.$HOME', '$ENV:X\\y', 'x${HOME}', 'x$(whoami)', 'x$env:USERPROFILE',
    '%ProgramFiles(x86)%\\x', 'sub\\%APPDATA%\\x', '"$HOME/x"', "''$HOME/x", "sub/.'$HOME'/x",
    ` ${path.join(path.parse(sandbox).root, 'x')}`, `\t${path.join(path.parse(sandbox).root, 'x')}`,
    // Whitespace after the path: outside Windows only (on Windows the ordinary path check refuses it).
    ...(process.platform === 'win32' ? [] : ['notes.txt ', 'notes.txt\t'])];
  for (const p of PATHS) {
    for (const [tool, key] of [['Read', 'file_path'], ['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path']]) {
      n++;
      const r = fence(tool, { [key]: p, ...(tool === 'Write' ? { content: 'x' } : {}), ...(tool === 'Edit' ? { old_string: 'a', new_string: 'b' } : {}),
        ...(tool === 'MultiEdit' ? { edits: [{ old_string: 'a', new_string: 'b' }] } : {}) });
      assert(r.status === 2 && /fence-path-form-refused/.test(r.stderr), `case A-${n} (${tool}): refused (got ${r.status})`);
    }
  }
}

// The Page Reader's name lookup and browser pin.
(async () => {
  // A throw inside the check is a failed case, not a crash of this file.
  const resolve = async (url, lookup) => { try { return await page.resolvePageUrl(url, lookup); } catch (e) { return { ok: 'threw', error: e }; } };
  const LOCAL = [['127.0.0.1'], ['93.184.215.14', '10.1.2.3'], ['169.254.169.254'], ['::1'], ['::ffff:192.168.0.1'], ['fd00::5'], ['100.64.0.1']];
  for (const addrs of LOCAL) {
    n++;
    const r = await resolve('https://example.com/', async () => addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
    assert(r.ok === false, `case A-${n}: refused`);
  }
  for (const lookup of [async () => [], async () => { throw new Error('x'); }, async () => [{ address: 'x' }]]) {
    n++;
    const r = await resolve('https://example.com/', lookup);
    assert(r.ok === false, `case A-${n}: refused`);
  }
  n++;
  const args = page.browserLaunchArgs({ host: 'example.com', address: '93.184.215.14' });
  assert(Array.isArray(args) && args.includes('--no-proxy-server') && args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp')
    && args.some((a) => a === '--host-resolver-rules=MAP example.com 93.184.215.14, MAP * ~NOTFOUND'), `case A-${n}: pinned`);
  n++;
  let threw = false;
  try { page.browserLaunchArgs({ host: 'example.com', address: '127.0.0.1' }); } catch { threw = true; }
  assert(threw, `case A-${n}: refused`);

  process.stdout.write(`(${n} attack cases)\nfence-reader-attacks: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`fence-reader-attacks: crashed: ${e && e.stack}\n`); process.exit(1); });
