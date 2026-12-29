'use strict';
// Run: node app/composer/codex-version.test.js
// S80 for S83: the installed Codex CLI's version, asked as a pane would run it. A stand-in for the
// child process everywhere; on Windows, the real PowerShell against a stand-in codex as well.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { createCodexVersion, WORDS } = require('./codex-version');
const { checkPin, CODEX_PIN } = require('./codex-review');
const { PS_FLAGS, PROBE_TIMEOUT_MS } = require('../pane-status/pane-status-version');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const caught = async (p) => { try { return { value: await p }; } catch (e) { return e; } };

const EXE = 'D:\\tools\\somebody\\codex.ps1';
const out = (version, source = EXE) => `a profile's banner\r\nPANE_STATUS_SOURCE=${source}\r\n${version === null ? '' : `PANE_STATUS_VERSION=${version}\r\n`}`;

function rig(answers) {
  const calls = [];
  const env = { PATH: 'C:\\somewhere' };
  const ask = createCodexVersion({
    resolvePowerShell: () => 'X:\\powershell.exe',
    env,
    execFile: (file, args, opts, cb) => {
      calls.push({ file, args, opts });
      const a = answers[Math.min(calls.length, answers.length) - 1];
      setImmediate(() => cb(a.error || null, a.stdout || ''));
    },
  });
  return { ask, calls, env };
}

(async () => {
  console.log('--- the question ---');
  let r = rig([{ stdout: out('codex-cli 0.142.3') }]);
  eq(await r.ask(), '0.142.3', 'the version comes back bare');
  const c = r.calls[0];
  eq(c.file, 'X:\\powershell.exe', 'the PowerShell it was given is asked');
  eq(c.args.slice(0, -1), [...PS_FLAGS], 'with a pane\'s own flags, so the profile loads');
  assert(/Get-Command codex;/.test(c.args.at(-1)) && /& \$s --version/.test(c.args.at(-1)), 'it runs the file it found, not the name a second time');
  assert(c.opts.env === r.env && c.opts.timeout === PROBE_TIMEOUT_MS && c.opts.maxBuffer === 65536 && c.opts.windowsHide === true, 'with the pane\'s environment, a time limit and no window');

  console.log('--- the pin ---');
  eq(checkPin(await rig([{ stdout: out(`codex-cli ${CODEX_PIN}`) }]).ask()), null, 'the pinned version passes');
  assert(/0\.143\.0 is installed/.test(checkPin(await rig([{ stdout: out('codex-cli 0.143.0') }]).ask())), 'a newer one is refused by name');
  r = rig([{ stdout: out('codex-cli 0.142.3') }, { stdout: out('codex-cli 0.150.0') }]);
  eq([await r.ask(), await r.ask()], ['0.142.3', '0.150.0'], 'an update while Mako runs is seen at the next question');
  r = rig([{ stdout: out('codex-cli 0.142.3') }]);
  eq([await Promise.all([r.ask(), r.ask()]), r.calls.length], [['0.142.3', '0.142.3'], 1], 'two questions at once are asked once');

  console.log('--- no version is a refusal, never a guess ---');
  const killed = Object.assign(new Error('x'), { killed: true, signal: 'SIGTERM' });
  const tooMuch = Object.assign(new Error('x'), { killed: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  for (const [name, answer, code, detail] of [
    ['no codex', { stdout: 'PANE_STATUS_ERROR=CommandNotFoundException' }, 'provider-not-found'],
    ['codex is a function or an alias', { stdout: out(null, '') }, 'provider-unresolved'],
    ['its version command fails', { stdout: `${out(null)}PANE_STATUS_ERROR=RemoteException` }, 'version-command-failed'],
    ['it answers nothing', { stdout: out('') }, 'version-command-failed'],
    ['a prerelease of the pinned version', { stdout: out('codex-cli 0.142.3-alpha.1') }, 'version-unparseable'],
    ['a build of the pinned version', { stdout: out('codex-cli 0.142.3+build') }, 'version-unparseable'],
    ['a fourth number', { stdout: out('codex-cli 0.142.3.1') }, 'version-unparseable'],
    ['words after the version', { stdout: out('codex-cli 0.142.3 (update available)') }, 'version-unparseable'],
    ['another program of that name', { stdout: out('2.1.329 (Claude Code)') }, 'version-unparseable'],
    ['a version cut short', { stdout: out('codex-cli 0.142') }, 'version-unparseable'],
    ['no answer in time', { error: killed, stdout: out('codex-cli 0.142.3') }, 'version-probe-timeout'],
    ['far too much output', { error: tooMuch, stdout: out('codex-cli 0.142.3') }, 'version-too-long'],
    ['PowerShell ends with an error', { error: Object.assign(new Error('x'), { code: 1 }), stdout: out('codex-cli 0.142.3') }, 'version-probe-failed', 'exit 1'],
    ['PowerShell can\'t start', { error: Object.assign(new Error(`spawn ${EXE}`), { code: 'ENOENT' }) }, 'version-probe-failed', 'ENOENT'],
    ['nothing at all', { stdout: '' }, 'version-probe-failed'],
  ]) {
    const e = await caught(rig([answer]).ask());
    assert(e.code === code && e.message === (detail ? `${WORDS[code]} (${detail})` : WORDS[code]), `${name}: ${code} (got ${e.code || JSON.stringify(e)})`);
    assert(!`${e.message}${e.stack}`.includes('somebody'), `${name}: no word of where the program is`);
  }
  const noShell = createCodexVersion({ execFile: () => {}, env: {}, resolvePowerShell: () => { throw new Error('none'); } });
  eq([(await caught(noShell())).code, (await caught(noShell())).code], ['version-probe-failed', 'version-probe-failed'], 'no PowerShell: refused, each time it is asked');
  r = rig([{ error: killed }, { stdout: out('codex-cli 0.142.3') }]);
  await caught(r.ask());
  eq(await r.ask(), '0.142.3', 'a failure is not remembered either');

  let given = 0;
  await caught(createCodexVersion({ execFile: (f, a, o, cb) => { given = o.timeout; cb(null, ''); }, resolvePowerShell: () => 'x', env: {}, timeoutMs: 1234 })());
  eq(given, 1234, 'the time limit it was built with is the one used');

  console.log('--- set-up ---');
  for (const missing of ['execFile', 'resolvePowerShell', 'env', 'timeoutMs']) {
    let threw = false;
    try { createCodexVersion({ execFile: () => {}, resolvePowerShell: () => 'x', env: {}, [missing]: missing === 'timeoutMs' ? '5' : undefined }); } catch { threw = true; }
    assert(threw, `it is not built with a wrong or missing ${missing}`);
  }

  if (process.platform === 'win32') {
    console.log('--- the real Windows PowerShell, a stand-in codex ---');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako codex '));
    try {
      const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
      const real = createCodexVersion({
        execFile,
        resolvePowerShell: () => path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        env: { ...process.env, [key]: `${dir};${process.env[key]}` },
        timeoutMs: 60000,
      });
      fs.writeFileSync(path.join(dir, 'codex.cmd'), '@echo codex-cli 0.142.3\r\n');
      eq((await caught(real())).value, '0.142.3', 'codex.cmd in a folder with a space is found and read');
      // npm puts a codex.ps1 beside it, and PowerShell takes that one first, as a pane does.
      fs.writeFileSync(path.join(dir, 'codex.ps1'), 'Write-Output "codex-cli 0.150.1"\r\n');
      eq((await caught(real())).value, '0.150.1', 'npm\'s codex.ps1 is the one a pane runs, so it is the one read');
      fs.writeFileSync(path.join(dir, 'codex.ps1'), 'throw "broken"\r\n');
      eq((await caught(real())).code, 'version-command-failed', 'a codex that fails is a refusal');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } else {
    console.log('  - skipped here: the real Windows PowerShell (runs in CI, "App tests (Windows)")');
  }

  console.log(`\ncomposer-codex-version: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exit(1); });
