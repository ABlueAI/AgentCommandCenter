'use strict';
// Run: node app/renderer/csp-violation-log.test.js
// A content security policy block reaches the Logs tab with its directive and the blocked
// origin (issue #269), once per pair, and app.js wires the listener.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { formatCspViolation, createCspViolationReporter } = require('./csp-violation-log.js');

let passed = 0;
let failed = 0;
function check(label, fn) {
  try { fn(); passed++; process.stdout.write(`  ✓ ${label}\n`); }
  catch (err) { failed++; process.stderr.write(`  ✗ FAIL: ${label}: ${err.message}\n`); }
}

check('a blocked fetch names the directive, the origin only and the fix', () => {
  const { line } = formatCspViolation({
    effectiveDirective: 'connect-src',
    blockedURI: 'https://new-cdn.example.net/model.onnx?X-Signature=secret',
  });
  assert.equal(line, '[csp] blocked connect-src to https://new-cdn.example.net (if this is a voice-model host, add it to the policy in renderer/index.html)\n');
  assert.ok(!line.includes('secret'), 'the query string never reaches the log');
});

check('falls back to violatedDirective, and keywords pass through', () => {
  const { line } = formatCspViolation({ violatedDirective: 'frame-src', blockedURI: 'inline' });
  assert.equal(line, '[csp] blocked frame-src to inline\n');
});

check('a missing event still gives a line, never throws', () => {
  assert.equal(formatCspViolation(undefined).line, '[csp] blocked unknown-directive to unknown\n');
});

check('control characters are removed', () => {
  const { line } = formatCspViolation({ effectiveDirective: 'connect-src\n\x1b[31m', blockedURI: 'eval' });
  assert.ok(!/[\x00-\x09\x0B-\x1F]/.test(line.slice(0, -1)));
});

check('each directive-and-origin pair is logged once', () => {
  const lines = [];
  const report = createCspViolationReporter((l) => lines.push(l));
  const ev = { effectiveDirective: 'connect-src', blockedURI: 'https://a.example/x' };
  assert.equal(report(ev), true);
  assert.equal(report({ ...ev, blockedURI: 'https://a.example/y' }), false);
  assert.equal(report({ effectiveDirective: 'connect-src', blockedURI: 'https://b.example/' }), true);
  assert.equal(lines.length, 2);
});

check('a reporter without a log function refuses', () => {
  assert.throws(() => createCspViolationReporter(), /needs a log function/);
});

check('app.js registers the listener and index.html loads the helper before app.js', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(app, /addEventListener\('securitypolicyviolation',\s*window\.ccCspViolationLog\.createCspViolationReporter\(/);
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const helper = html.indexOf('<script src="csp-violation-log.js"></script>');
  const appTag = html.indexOf('<script src="app.js"></script>');
  assert.ok(helper > 0 && appTag > helper, 'csp-violation-log.js loads before app.js');
});

process.stdout.write(`\ncsp-violation-log: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
