'use strict';
// Run: node app/harness-report.test.js
//
// Issue #765, AGR-1 of docs/AUDIT-app-gate-reliability.md: when a harness wrote two JSON reports,
// the Dockview tests sliced from the first '{' to the last '}', the slice wasn't JSON, and the
// failure the harness had named (render-process-gone, launch-failed) was thrown away for a parser
// complaint. These checks pin the reader that keeps it, and that both harness tests use it.

const fs = require('fs');
const path = require('path');
const { parseHarnessReports, describeReport, objectEnd } = require('./harness-report');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const pretty = (o) => JSON.stringify(o, null, 2) + '\n';
const FIRST = { ok: false, stage: 'render-process-gone', error: 'launch-failed', consoleMessages: [], requests: [], remoteRequestCount: 0 };
const SECOND = { ok: false, stage: 'loadFile', error: "ERR_FAILED (-2) loading 'file:///x/dockview-bootstrap-harness.html'", consoleMessages: [], requests: [], remoteRequestCount: 0 };
const TWO = pretty(FIRST) + pretty(SECOND);

// The parse the tests used before #765, kept here only to show the case it lost.
function oldSlice(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return (start >= 0 && end > start) ? JSON.parse(text.slice(start, end + 1)) : null;
}

process.stdout.write('\ntwo reports: the first, named failure is kept\n');
{
  let oldThrew = false;
  try { oldSlice(TWO); } catch { oldThrew = true; }
  assert(oldThrew, 'the old first-to-last-brace slice throws on two reports (the AGR-1 defect)');
  const { reports, error } = parseHarnessReports(TWO);
  assert(reports.length === 2, `both reports are read (saw ${reports.length})`);
  assert(reports[0].stage === 'render-process-gone' && reports[0].error === 'launch-failed',
    'the first report is the render-process-gone / launch-failed failure');
  assert(reports[1].stage === 'loadFile', 'the later loadFile report is still visible');
  assert(error === null, 'no parse error when a report was found');
  assert(/stage="render-process-gone"/.test(describeReport(reports[0])) && /launch-failed/.test(describeReport(reports[0])),
    'describeReport names the stage and the error');
}

process.stdout.write('\none report among log noise\n');
{
  const report = { ok: true, chain: { note: 'a } and a { inside a string', results: [{ a: 1 }] } };
  const text = 'Electron warning: { not json }\nunclosed { brace in a log line\n' + pretty(report) + 'trailing log }\n';
  const { reports } = parseHarnessReports(text);
  assert(reports.length === 1, `exactly one report is read (saw ${reports.length})`);
  assert(reports[0] && reports[0].ok === true && reports[0].chain.note === report.chain.note,
    'braces in log lines and inside strings don\'t break the report');
  const escaped = { ok: true, s: 'quote \\" and brace }' };
  const r2 = parseHarnessReports(pretty(escaped)).reports;
  assert(r2.length === 1 && r2[0].s === escaped.s, 'an escaped quote inside a string is handled');
}

process.stdout.write('\nno report: the reason is visible\n');
{
  const empty = parseHarnessReports('');
  assert(empty.reports.length === 0 && empty.error === 'no output', 'empty output says "no output"');
  const none = parseHarnessReports('just text\n');
  assert(none.reports.length === 0 && /no JSON object/.test(none.error), 'text without an object says so');
  const cut = parseHarnessReports('{\n  "ok": false,\n  "stage": "x"\n');
  assert(cut.reports.length === 0 && /never closes/.test(cut.error), 'a report cut short says it never closes');
  assert(parseHarnessReports(null).error === 'no output', 'null stdout is "no output"');
  assert(objectEnd('{"a":{"b":1}} x', 0) === 13, 'objectEnd finds the end of a nested object');
}

process.stdout.write('\nboth Dockview harness tests read reports this way, and the harness writes one\n');
{
  for (const file of ['dockview-bootstrap.test.js', 'dockview-app-integration.test.js']) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert(/require\('\.\/harness-report'\)/.test(src) && /parseHarnessReports\(run\.stdout\)/.test(src),
      `${file} reads the report with parseHarnessReports`);
    assert(!/lastIndexOf\('\}'\)/.test(src), `${file} no longer slices to the last '}'`);
  }
  for (const file of ['dockview-bootstrap-harness.js', 'dockview-app-harness.js']) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert(/function emit\(payload, code\) \{\s*if \(emitted\) return;\s*emitted = true;/.test(src),
      `${file}'s emit() writes at most one report`);
  }
}

process.stdout.write(`\nharness-report: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
