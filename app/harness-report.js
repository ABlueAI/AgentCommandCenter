'use strict';
// Reads the JSON report an Electron test harness writes to stdout (issue #765, AGR-1 of
// docs/history/AUDIT-app-gate-reliability.md).
//
// A harness writes one pretty-printed JSON document and exits. If a second failure path fires
// before the process is gone (render-process-gone, then the pending loadFile rejecting), a second
// document follows. The old parse took the text from the first '{' to the last '}', so with two
// documents the slice was not JSON and the test printed a parser complaint instead of the failure
// the harness had named. This reads each whole top-level JSON object in order instead, so the
// first report (the failure that happened first) is kept and any later one is still visible.

// Returns the end index (exclusive) of the balanced JSON object starting at text[start] === '{',
// or -1 when the text ends first. Braces inside JSON strings don't count.
function objectEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// A candidate report is a '{' at the start of the text or of a line: both harnesses write their
// report with JSON.stringify(payload, null, 2), so its own '{' starts a line and every nested one
// is indented. Starting only there means a report cut short (stdout truncated by a timeout or
// maxBuffer) is never replaced by one of its nested objects, and the scan stays linear-ish.
function nextCandidate(s, from) {
  let i = s.indexOf('{', from);
  while (i > 0 && s[i - 1] !== '\n') i = s.indexOf('{', i + 1);
  return i;
}

// Finds every top-level JSON object in the text that parses, in order. A candidate that doesn't
// parse (a log line such as "{ braces }", or an unclosed report) is skipped for the next
// line-start '{'. Returns { reports, error }: error says why nothing was found, else null.
function parseHarnessReports(text) {
  const s = String(text == null ? '' : text);
  const reports = [];
  let lastError = null;
  let i = nextCandidate(s, 0);
  while (i >= 0) {
    const end = objectEnd(s, i);
    if (end < 0) {
      // An unclosed '{' in a log line must not hide a whole report after it.
      lastError = lastError || `an object starting at position ${i} never closes`;
      i = nextCandidate(s, i + 1);
      continue;
    }
    let parsed;
    let ok = false;
    try {
      parsed = JSON.parse(s.slice(i, end));
      ok = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
    } catch (e) {
      lastError = lastError || (e && e.message) || String(e);
    }
    i = nextCandidate(s, ok ? end : i + 1);
    if (ok) reports.push(parsed);
  }
  return { reports, error: reports.length ? null : (lastError || (s.trim() ? 'no JSON object in the output' : 'no output')) };
}

// One line naming a report's stage and error, for a test's failure message.
function describeReport(report) {
  if (!report || typeof report !== 'object') return String(report);
  const stage = report.stage !== undefined ? report.stage : '(no stage)';
  const error = report.error !== undefined ? report.error : (report.fatal !== undefined ? report.fatal : '(no error)');
  return `ok=${JSON.stringify(report.ok)} stage=${JSON.stringify(stage)} error=${JSON.stringify(error)}`;
}

// Issue #790: a harness writes at most one report (its emit() is single-shot), and a later one it
// drops goes to stderr as this one line, so the tests can show it even when a first report exists.
const LATER_REPORT_PREFIX = '[harness] later report not written:';

function laterReportLine(payload) {
  const stage = payload && typeof payload === 'object' ? payload.stage : undefined;
  // The app harness puts its failure in `fatal: { scenario, error }`, not in `error`, so fall
  // back to it as describeReport does (review run 1 on #806).
  const error = payload && typeof payload === 'object'
    ? (payload.error !== undefined ? payload.error : payload.fatal)
    : undefined;
  return `${LATER_REPORT_PREFIX} stage=${JSON.stringify(stage === undefined ? null : stage)} error=${JSON.stringify(error === undefined ? null : error)}`;
}

// Every dropped-report line in a harness's stderr, in order (trailing \r trimmed for Windows).
function laterReportLines(stderr) {
  return String(stderr == null ? '' : stderr)
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.startsWith(LATER_REPORT_PREFIX));
}

module.exports = { parseHarnessReports, describeReport, objectEnd, laterReportLine, laterReportLines, LATER_REPORT_PREFIX };
