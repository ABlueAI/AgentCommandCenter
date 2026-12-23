'use strict';
// Reads the JSON report an Electron test harness writes to stdout (issue #765, AGR-1 of
// docs/AUDIT-app-gate-reliability.md).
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

// Finds every top-level JSON object in the text that parses, in order. A '{' that doesn't start
// a parseable object (a log line such as "{ braces }") is skipped, and the scan goes on from the
// next character. Returns { reports, error }: error says why nothing was found, else null.
function parseHarnessReports(text) {
  const s = String(text == null ? '' : text);
  const reports = [];
  let lastError = null;
  let i = s.indexOf('{');
  while (i >= 0) {
    const end = objectEnd(s, i);
    if (end < 0) {
      // An unclosed '{' in a log line must not hide a whole report after it.
      lastError = lastError || `an object starting at position ${i} never closes`;
      i = s.indexOf('{', i + 1);
      continue;
    }
    let parsed;
    let ok = false;
    try {
      parsed = JSON.parse(s.slice(i, end));
      ok = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
    } catch (e) {
      lastError = (e && e.message) || String(e);
    }
    if (ok) {
      reports.push(parsed);
      i = s.indexOf('{', end);
    } else {
      i = s.indexOf('{', i + 1);
    }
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

module.exports = { parseHarnessReports, describeReport, objectEnd };
