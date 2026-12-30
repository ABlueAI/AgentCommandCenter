'use strict';
// Run: node app/saved-keys-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures of a failed run, for a run by hand.
//
// S74: the Gemini key and the ABlueAgent token typed into the running app: stored encrypted, kept over
// a restart, given to the right panes only, changed and cleared (e2e/saved-keys.js says what is done,
// and what is not covered). Every key here is made up in the run.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems, leaks } = require('./e2e/saved-keys.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('saved-keys-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}
// This machine's own must not stand in for Mako's.
for (const k of Object.keys(process.env)) if (/^(GEMINI_API_KEY|GH_TOKEN|GITHUB_TOKEN)$/i.test(k)) delete process.env[k];

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); failed++; }
}
async function run(planted) {
  const S = {};
  const r = await runScenario(scenario(S, planted), { artifactsDir: process.env.MAKO_E2E_ARTIFACTS || null, keep: false });
  assert(!r.error && !r.skipped && r.checks.length > 0 && r.checks.every((c) => c.ok), `${planted ? 'planted' : 'real'}: the run went through`,
    r.error || r.skipped || r.checks.filter((c) => !c.ok));
  return S;
}

// The search itself, on a small folder: each form in a file of its own, one of them nested, and a clean one.
function searchWorks() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  try {
    const made = 'made-up-secret-0123456789';
    fs.mkdirSync(path.join(dir, 'in'));
    fs.writeFileSync(path.join(dir, 'in', 'text'), `x${made}x`);
    fs.writeFileSync(path.join(dir, 'wide'), Buffer.from(`x${made}x`, 'utf16le'));
    const starts = ['', '1', '22'].flatMap((lead) => ['', '1', '22'].map((tail) => [`base64-${lead}-${tail}`, lead + made + tail]));
    for (const [name, text] of starts) fs.writeFileSync(path.join(dir, name), Buffer.from(text).toString('base64'));
    fs.writeFileSync(path.join(dir, 'clean'), made.slice(0, 20));
    const { files, found } = leaks(dir, { made });
    assert(files === 12 && JSON.stringify(found.sort()) === JSON.stringify([...starts.map(([n]) => n), path.join('in', 'text'), 'wide'].map((n) => `${n}: made`).sort()),
      'the search finds a secret as text, as 16-bit text and as base64 wherever it starts, and only there', { files, found });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function main() {
  searchWorks();
  const S = await run(false);
  const found = problems(S);
  const judged = [];
  for (const [name, label] of [
    ['banners-at-first-start', 'a new Mako asks for the Gemini key and the agent token'],
    ['short-token-not-refused', 'a token cut short is refused in the banner, and nothing is written'],
    ['not-shown-as-stored', 'once saved, both show as stored and the banners go'],
    ['agent-pane-without-token', 'an agent pane opened right away has the token, as GH_TOKEN'],
    ['gemini-key-in-agent-pane', 'and doesn\'t have the Gemini key'],
    ['shell-pane-has-a-secret', 'a + Shell pane has neither'],
    ['lost-at-restart', 'after a restart both are still stored'],
    ['token-lost-at-restart', 'after a restart an agent pane has the token, and only that'],
    ['video-scout-key', 'Video Scout\'s pane has the Gemini key, and only that'],
    ['changed-token-not-used', 'after Change, the next agent pane has the new token and not the old one'],
    ['clear-not-shown', 'after Clear, both banners are back'],
    ['cleared-token-still-used', 'after Clear, the next agent pane has no token'],
    ['cleared-key-still-used', 'after Clear, Video Scout starts nothing and asks for the key'],
    ['back-after-clear', 'after another restart both are still gone'],
    ['cleared-but-kept-on-disk', 'after Clear, secure.json holds neither'],
    ['readable-on-disk', 'with Mako closed, no file of its profile holds a key or token that can be read'],
    ['nothing-was-searched', 'and there were files to search'],
    ['shown-in-logs', 'neither Logs nor what the main program prints shows one'],
    ['logs-not-read', 'and both were really read'],
    ['not-in-secure-json', 'once saved, secure.json holds both'],
    ['video-scout-run-not-in-the-profile', 'Video Scout\'s run stayed inside the profile'],
    ['page-error', 'no uncaught error in the page'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = problems(P);
  assert(JSON.stringify(noticed) === JSON.stringify(['gemini-key-in-agent-pane', 'shell-pane-has-a-secret', 'readable-on-disk', 'shown-in-logs']),
    'planted: a key saved without encryption, left in Mako\'s environment and printed is noticed, and nothing else is', { noticed, P });

  process.stdout.write(`\nsaved-keys-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
