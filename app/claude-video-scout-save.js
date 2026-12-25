'use strict';

// Item 3e (2026-12-25): save a finished Claude Video Scout run as a Video Scout run, so the
// Library lists it beside the Gemini runs. main owns the run root and the run ID; the run's facts
// (URL, title, start time, outcome, report or reason) go to scripts/save-claude-video-scout-run.ps1
// as one JSON object on stdin, never on the command line, and that script writes them through the
// shared manifest schema and atomic writers (route 'claude'). The script answers with one JSON
// object; its refusal reasons are bounded constants, turned into plain words here.

const SAVE_TIMEOUT_MS = 30000;
const SAVE_MAX_BUFFER = 64 * 1024;

const REASONS = Object.freeze({
  'invalid-run-id': 'the run ID Mako made was refused.',
  'no-input': 'the run reached the save script without its details.',
  'input-not-utf8': 'the run details were not valid UTF-8 text.',
  'input-too-large': 'the report is too large to save.',
  'report-too-large': 'the report is larger than the Library reads (4 MiB).',
  'invalid-input': 'the run details were not in the expected form.',
  'invalid-url': 'the video link was missing.',
  'invalid-started-at': 'the run start time was not in the expected form.',
  'invalid-title': 'the video title was not text.',
  'invalid-outcome': 'the run had no outcome Mako can record.',
  'completed-without-report': 'the finished run had no report text.',
  'completed-with-reason': 'the finished run also carried a failure reason.',
  'error-without-reason': 'the failed run had no reason to record.',
  'error-with-report': 'the failed run also carried a report.',
  'manifest-write-failed': 'Mako could not write the run record in the Video Scout folder.',
  'report-write-failed': 'Mako could not write the report file; the run is listed as failed.',
  'run-dir-exists': 'a run with the same ID is already in the Video Scout folder; nothing was overwritten.',
  'run-dir-failed': 'Mako could not create the run folder in the Video Scout folder.',
  'outcome-write-failed': 'the report file was written, but recording the run as finished failed; the Library lists it as incomplete.',
  'internal-error': 'the save script failed unexpectedly.',
});

function reasonText(reason) {
  return Object.prototype.hasOwnProperty.call(REASONS, reason) ? REASONS[reason] : 'the save script gave an unknown answer.';
}

function createClaudeVideoRunSaver({ execFile, powershellPath, scriptPath, runRoot, timeoutMs = SAVE_TIMEOUT_MS }) {
  return function saveRun(record) {
    const payload = JSON.stringify({
      url: record.url, title: record.title ?? null, startedAt: record.startedAt,
      outcome: record.outcome, report: record.report ?? null, reason: record.reason ?? null,
    });
    return new Promise((resolve) => {
      let child;
      try {
        child = execFile(powershellPath(), [
          '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
          '-RunRoot', runRoot, '-RunId', String(record.runId),
        ], { timeout: timeoutMs, maxBuffer: SAVE_MAX_BUFFER, windowsHide: true, encoding: 'buffer' }, (error, stdout) => {
          const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout || '');
          let parsed = null;
          try { parsed = JSON.parse(text); } catch { /* answered below */ }
          if (parsed && parsed.ok === true && !error) return resolve({ ok: true, runId: parsed.runId });
          if (parsed && parsed.ok === false) return resolve({ ok: false, error: reasonText(parsed.reason) });
          if (error && error.killed) return resolve({ ok: false, error: `the save script did not finish within ${Math.round(timeoutMs / 1000)} seconds.` });
          if (error && error.code === 'ENOENT') return resolve({ ok: false, error: 'Windows PowerShell could not be started.' });
          if (error && Number.isInteger(error.code)) return resolve({ ok: false, error: `the save script exited with code ${error.code} and gave no answer.` });
          return resolve({ ok: false, error: 'the save script gave no answer.' });
        });
      } catch (err) {
        resolve({ ok: false, error: `Windows PowerShell could not be started (${err && err.message ? err.message : 'unknown error'}).` });
        return;
      }
      if (!child || !child.stdin) {
        resolve({ ok: false, error: 'the save script had no input to read from.' });
        return;
      }
      // A write error (the script exited early) is answered by the exit callback above.
      child.stdin.on('error', () => {});
      child.stdin.end(payload, 'utf8');
    });
  };
}

module.exports = { createClaudeVideoRunSaver, reasonText, REASONS, SAVE_TIMEOUT_MS };
