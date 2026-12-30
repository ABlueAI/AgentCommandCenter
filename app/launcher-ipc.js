'use strict';
// P12 launcher IPC boundary (pure). Owns open-vscode / open-terminal request handling so the pipeline
//   trusted-sender gate -> directory authorization -> deterministic exe resolution -> shell-free spawn
// is unit-testable in plain node (launcher-ipc.test.js) — including the security-critical property that
// an UNTRUSTED sender OR an UNAUTHORIZED directory OR an unresolvable executable spawns ZERO child
// processes. main.js injects the real gate, authorizer, resolvers, spawner, and logger — the same
// late-binding pattern as clipboard-ipc / library-ipc / followup-ipc. Every refusal carries a bounded
// reason CONSTANT only, never the offending path, so a refusal log line can't become an injection sink.
// The answer is { ok: true }, or { ok: false, reason } with folder: true when the folder check refused
// (issue #1277), so the page can say why. A program that fails after it was started only reaches Logs.
const { openVscodeSpec, openTerminalSpec, checkTerminalDir } = require('./launchers');

function createLauncherIpc(deps) {
  const assessSender = deps && deps.assessSender;       // (event) => { ok, reason? }
  const authorize = deps && deps.authorize;             // (rawDir) => { ok, dir?, reason? }
  const resolveVscode = deps && deps.resolveVscode;     // () => { ok, exe?, reason? }
  const resolveTerminal = deps && deps.resolveTerminal; // () => { ok, exe?, reason? }
  const launch = deps && deps.launch;                   // (cmd, args, onError) => void
  const logRefusal = (deps && deps.logRefusal) || (() => {});
  for (const [name, fn] of [
    ['assessSender', assessSender], ['authorize', authorize],
    ['resolveVscode', resolveVscode], ['resolveTerminal', resolveTerminal], ['launch', launch],
  ]) {
    if (typeof fn !== 'function') throw new Error(`launcher-ipc: ${name} must be a function.`);
  }

  function refuse(kind, reason, more) { logRefusal(`${kind} refused: ${reason}`); return { ok: false, reason, ...more }; }

  function handleOpenVscode(event, rawDir) {
    const g = assessSender(event);
    if (!g.ok) return refuse('Open in VS Code', g.reason);
    const a = authorize(rawDir);
    if (!a.ok) return refuse('Open in VS Code', a.reason, { folder: true });
    const exe = resolveVscode();
    if (!exe.ok) return refuse('Open in VS Code', exe.reason);
    const s = openVscodeSpec(exe.exe, a.dir);
    launch(s.cmd, s.args, (err) => refuse('Open in VS Code', `spawn-failed (${(err && err.code) || 'error'})`));
    return { ok: true };
  }

  function handleOpenTerminal(event, rawDir) {
    const g = assessSender(event);
    if (!g.ok) return refuse('Open Terminal', g.reason);
    const a = authorize(rawDir);
    if (!a.ok) return refuse('Open Terminal', a.reason, { folder: true });
    // #281 L7: Open Terminal also refuses shell-significant characters in the authorized folder,
    // naming the character's code point (from a fixed list, never the path).
    const t = checkTerminalDir(a.dir);
    if (!t.ok) return refuse('Open Terminal', t.reason);
    const exe = resolveTerminal();
    if (!exe.ok) return refuse('Open Terminal', exe.reason);
    const s = openTerminalSpec(exe.exe, a.dir);
    launch(s.cmd, s.args, (err) => refuse('Open Terminal', `spawn-failed (${(err && err.code) || 'error'})`));
    return { ok: true };
  }

  return { handleOpenVscode, handleOpenTerminal };
}

const api = { createLauncherIpc };
if (typeof module === 'object' && module.exports) module.exports = api;
