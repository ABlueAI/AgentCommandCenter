'use strict';

// S79: Windows Hello for a safe-phrase reset (docs/COMPOSER-V1.md "Forgot it").
//
// No new dependency: Windows' own consent API (Windows.Security.Credentials.UI.UserConsentVerifier,
// the PIN, face or fingerprint prompt) called from Windows PowerShell 5.1, which ships with Windows
// and can load Windows Runtime types. docs/decisions/OSS-windows-hello.md records the options and
// why no native add-on was taken (🤖 builder's default, D-090).
//
// Only an exact "result:Verified" line passes. Cancelled, failed, not available, a timeout, a
// non-zero exit, extra output or anything else is a refusal, with a short fixed reason.
//
// Not verified here (CI can't show the prompt): that the prompt comes to the front when a
// PowerShell child of Mako asks for it (Windows 11 may want the window-handle form,
// RequestVerificationForWindowAsync). BLUE-CHECKLIST.md step 111 checks the real prompt once.
//
// createHelloVerifier({ spawn, exe, platform, env, timeoutMs }) -> verifyHello(message)
//   spawn      child_process.spawn (helper-programs.js spawn in the app; a fake in tests)
//   exe()      optional: Windows PowerShell's path (helper-programs.js path('powershell'))
//   platform   process.platform
//   env        process.env (for SystemRoot)

const { sliceWhole } = require('../slice-whole');
const path = require('path');

const TIMEOUT_MS = 2 * 60 * 1000;
const MAX_OUTPUT = 4096;

// The message Windows shows is a fixed text from this file, never caller text.
const PROMPT_TEXT = 'Mako: confirm it is you to set a new safe phrase';

// A script error prints only the exception's type name (never its message, which can quote paths)
// and exits 3, so a broken script is told apart from a refused prompt.
const PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  "trap { [Console]::Out.WriteLine('error:' + $_.Exception.GetType().Name); exit 3 }",
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]',
  "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  'function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $null = $task.Wait(110000); if (-not $task.IsCompleted) { throw "timeout" }; return $task.Result }',
  '$avail = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])',
  "if ($avail -ne [Windows.Security.Credentials.UI.UserConsentVerifierAvailability]::Available) { [Console]::Out.WriteLine('unavailable:' + $avail); exit 0 }",
];
const SCRIPT = [
  ...PRELUDE,
  `$result = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('${PROMPT_TEXT}')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])`,
  "[Console]::Out.WriteLine('result:' + $result)",
].join('\n');
// The same script without the prompt: it loads the Windows Runtime types and asks only whether
// Windows Hello is available, printing "available" or "unavailable:<reason>". Windows CI runs it
// (safe-phrase.test.js), so a broken script is caught there, not first on Blue's PC.
const AVAILABILITY_SCRIPT = [...PRELUDE, "[Console]::Out.WriteLine('available')"].join('\n');

// -EncodedCommand takes UTF-16LE base64, so no quoting of the script can go wrong.
function encodedCommand(script) {
  return Buffer.from(script || SCRIPT, 'utf16le').toString('base64');
}

function powershellPath(env) {
  const root = env && (env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR);
  // Only a plain drive path is used; anything else falls back to the usual Windows folder.
  const base = typeof root === 'string' && /^[A-Za-z]:\\[^"<>|?*\r\n]*$/.test(root) ? root : 'C:\\Windows';
  return path.win32.join(base, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function helloArgs(script) {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(script)];
}

// The child's whole output -> { result, detail }.
function parseHelloOutput(stdout, exitCode) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (exitCode === 3 && lines.length === 1) {
    const e = /^error:([A-Za-z0-9_.]{1,60})$/.exec(lines[0]);
    if (e) return { result: 'failed', detail: `script error ${e[1]}` };
  }
  if (exitCode !== 0) return { result: 'failed', detail: `exit ${Number.isInteger(exitCode) ? exitCode : 'unknown'}` };
  if (lines.length !== 1) return { result: 'failed', detail: 'unexpected output' };
  const line = lines[0];
  if (line === 'result:Verified') return { result: 'verified' };
  if (line === 'result:Canceled') return { result: 'canceled' };
  let m = /^unavailable:([A-Za-z]{1,40})$/.exec(line);
  if (m) return { result: 'unavailable', detail: m[1] };
  m = /^result:([A-Za-z]{1,40})$/.exec(line);
  if (m) return { result: 'failed', detail: m[1] };
  return { result: 'failed', detail: 'unexpected output' };
}

function createHelloVerifier(deps) {
  const d = deps || {};
  const timeoutMs = Number.isInteger(d.timeoutMs) && d.timeoutMs > 0 ? d.timeoutMs : TIMEOUT_MS;
  return function verifyHello() {
    if (d.platform !== 'win32') return Promise.resolve({ result: 'unavailable', detail: 'not Windows' });
    if (typeof d.spawn !== 'function') return Promise.resolve({ result: 'failed', detail: 'no spawn' });
    return new Promise((resolve) => {
      let out = '';
      let done = false;
      let child;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
      try {
        // The app resolves Windows PowerShell through helper-programs.js (a checked local path);
        // without that, it is built from SystemRoot.
        const exe = typeof d.exe === 'function' ? d.exe() : powershellPath(d.env);
        // windowsHide false: the prompt is asked for by this console process, and a hidden one may
        // leave the prompt behind Mako's window (not verified; BLUE-CHECKLIST.md step 111 checks).
        child = d.spawn(exe, helloArgs(), { windowsHide: false, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch (e) {
        resolve({ result: 'failed', detail: e && typeof e.code === 'string' ? sliceWhole(e.code, 32) : 'spawn failed' });
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* the timeout is the answer either way */ }
        finish({ result: 'failed', detail: 'timed out' });
      }, timeoutMs);
      child.on('error', (e) => finish({ result: 'failed', detail: e && typeof e.code === 'string' ? sliceWhole(e.code, 32) : 'spawn failed' }));
      if (child.stdout) {
        child.stdout.on('data', (b) => {
          out += String(b);
          if (out.length > MAX_OUTPUT) { try { child.kill(); } catch { /* refused below */ } finish({ result: 'failed', detail: 'too much output' }); }
        });
      }
      child.on('close', (code) => finish(parseHelloOutput(out, code)));
    });
  };
}

module.exports = { createHelloVerifier, parseHelloOutput, helloArgs, powershellPath, SCRIPT, AVAILABILITY_SCRIPT, PROMPT_TEXT, TIMEOUT_MS };
