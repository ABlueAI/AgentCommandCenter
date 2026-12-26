'use strict';

const { randomUUID } = require('node:crypto');
const { cleanVideoScoutPaneText } = require('../scripts/lib/clean-video-scout-pane-text');
const {
  analyzeVideo, ScoutError, MAX_TRANSCRIPT_CHARS, CONFIRM_TIMEOUT_MS, CANCELLED, ESTIMATE_CANCELLED, errorLabel,
} = require('./claude-video-scout');
const { normalizeAnalysisFocus, analysisFocusRejectionMessage } = require('./renderer/analysis-focus');
const { normalizeClaudeVideoSettings } = require('./renderer/claude-video-settings');

const MIN_TRANSCRIPTION_TIMEOUT_MS = 15 * 60 * 1000;
const PANE_ID = /^pty[1-9]\d{0,11}$/;

// Ask the renderer for something (a local Whisper transcript, or the user's answer to the
// estimate) and wait. Only one request is pending at a time; cancelling the run rejects it.
function askRenderer(job, kind, payload, timeoutMs, timeoutMessage, send) {
  return new Promise((resolve, reject) => {
    const signal = job.controller.signal;
    if (signal.aborted) {
      reject(new ScoutError(CANCELLED));
      return;
    }
    const finish = (err, value) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      job.pending = null;
      if (err) reject(err);
      else resolve(value);
    };
    const abort = () => finish(new ScoutError(CANCELLED));
    const timer = setTimeout(() => finish(new ScoutError(timeoutMessage)), timeoutMs);
    job.pending = { kind, finish };
    signal.addEventListener('abort', abort, { once: true });
    try {
      send(payload);
    } catch {
      finish(new ScoutError(kind === 'transcript'
        ? 'Mako could not send the audio to local Whisper.'
        : 'Mako could not show the estimate in the Video Scout pane.'));
    }
  });
}

// Whisper in the renderer can run slower than real time on the WASM backend.
function videoTranscriptTimeoutMs(durationSeconds) {
  return Math.max(MIN_TRANSCRIPTION_TIMEOUT_MS, Math.ceil(durationSeconds * 3000));
}

function createClaudeVideoScoutIpc({
  trustedSenderGate, validateVideoUrl, baseEnv, killTree, verifyPolicy, log, analyze = analyzeVideo, logCause = console.error,
  transcriptTimeoutMs = videoTranscriptTimeoutMs, confirmTimeoutMs = CONFIRM_TIMEOUT_MS,
  // Item 3e: saves a run that reached Claude as a Video Scout run, so the Library lists it.
  // saveRun(record) resolves { ok: true } or { ok: false, error }; null keeps runs in the pane only.
  saveRun = null, newRunId = null, now = () => new Date(),
}) {
  let active = null;

  function run(event, req) {
    if (!trustedSenderGate.assess(event).ok || typeof req?.id !== 'string' || !PANE_ID.test(req.id)) {
      return { ok: false, error: 'Claude Video Scout refused this window or pane.' };
    }
    if (typeof req !== 'object' || Array.isArray(req)
        || Object.keys(req).some((key) => !['id', 'url', 'focus', 'settings'].includes(key))) {
      return { ok: false, error: 'Invalid launch request for Claude Video Scout.' };
    }
    if (active) return { ok: false, error: 'A Claude Video Scout run is already in progress.' };
    const url = validateVideoUrl(req.url);
    const parsed = url ? new URL(url) : null;
    if (!parsed || parsed.username || parsed.password || parsed.port) {
      return { ok: false, error: 'Video could not be read: use a YouTube, Vimeo or X video link.' };
    }
    const focus = normalizeAnalysisFocus(req.focus);
    if (!focus.ok) return { ok: false, error: analysisFocusRejectionMessage(focus.reason) };
    const settings = normalizeClaudeVideoSettings(req.settings);
    if (!settings.ok) return { ok: false, error: settings.error };

    const job = {
      id: req.id, token: randomUUID(), controller: new AbortController(), pending: null,
      startedAt: now().toISOString(), title: null, sent: false,
    };
    active = job;
    const send = (data) => {
      event.sender.send('claude-video-scout-event', { id: job.id, token: job.token, ...data });
    };
    job.done = Promise.resolve().then(() => analyze({
      url: parsed.href, focus: focus.provided ? focus.value : '', settings: settings.settings,
      baseEnv, killTree, verifyPolicy, log, signal: job.controller.signal,
      progress: (status) => send({ status }),
      transcribe: (pcm, { durationSeconds }) => askRenderer(job, 'transcript', { pcm: new Uint8Array(pcm) },
        transcriptTimeoutMs(durationSeconds), 'Local Whisper transcription timed out.', send),
      confirm: (estimate) => askRenderer(job, 'confirm', { estimate }, confirmTimeoutMs,
        'No answer to the estimate within 30 minutes. Nothing was sent to Claude.', send)
        .then((answer) => { if (answer === true) job.sent = true; return answer; }),
      info: ({ title } = {}) => { if (typeof title === 'string') job.title = title; },
    })).then((report) => {
      const clean = cleanVideoScoutPaneText(report);
      if (!clean.trim()) throw new ScoutError('Claude Code did not return readable analysis text.');
      return { ok: true, report: clean };
    }).catch((error) => {
      const reason = error instanceof ScoutError ? error.message
        : `Claude Video Scout failed to start (${errorLabel(error)}).`;
      // The user's own cancel is not an error; everything else goes to the Logs tab.
      if (reason !== CANCELLED && reason !== ESTIMATE_CANCELLED) log(reason);
      // An unexpected error keeps its original for the developer console, never for the UI.
      const cause = error instanceof ScoutError ? error.cause : error;
      if (cause) logCause('[claude-video-scout] unexpected error:', cause);
      const partial = typeof error?.partial === 'string' ? cleanVideoScoutPaneText(error.partial) : '';
      return partial.trim() ? { ok: false, error: reason, partial } : { ok: false, error: reason };
    }).then((result) => save(job, parsed.href, result))
      .finally(() => { active = null; });
    return job.done;
  }

  // Item 3e: only a run that reached Claude (the estimate was accepted) is saved; one stopped
  // before that sent nothing and cost nothing, as the Gemini route records no run before its call.
  async function save(job, url, result) {
    if (!saveRun || !job.sent) return result;
    // A run the window's closing or reloading stopped (shutdown below) has no pane to show its parts.
    const partsNote = job.windowGone
      ? ' Its finished parts were lost: Mako\'s window closed or reloaded before they could be shown.'
      : ' The finished parts were shown in the Video Scout pane, not saved.';
    let saved;
    try {
      // Built inside the try: a run ID that can't be made is a failed save, never a lost report.
      const record = {
        runId: newRunId(), url, title: job.title, startedAt: job.startedAt,
        outcome: result.ok ? 'completed' : 'error',
        report: result.ok ? result.report : null,
        reason: result.ok ? null : result.partial ? `${result.error}${partsNote}` : result.error,
      };
      saved = await saveRun(record);
    } catch (err) {
      saved = { ok: false, error: `Mako could not start the Library save (${errorLabel(err)}).` };
    }
    if (!saved || saved.ok !== true) {
      const why = typeof saved?.error === 'string' && saved.error ? saved.error : 'the save gave no answer.';
      log(`Claude Video Scout: the run was not saved to the Library: ${why}`);
      return { ...result, saved: { ok: false, error: why } };
    }
    return { ...result, saved: { ok: true } };
  }

  function pendingFor(event, req, kind) {
    return trustedSenderGate.assess(event).ok && active?.pending?.kind === kind &&
      req?.id === active.id && req.token === active.token;
  }

  function transcript(event, req) {
    if (!pendingFor(event, req, 'transcript')) {
      return { ok: false, error: 'The Claude Video Scout transcription request is no longer active.' };
    }
    const error = req.error === 'unavailable'
      ? 'Mako’s local Whisper module is unavailable. Restart Mako and check that Dictate loads.'
      : req.error === 'busy'
        ? 'Local Whisper is busy. Finish dictation or wait for the previous transcription, then retry.'
        : !req.error && typeof req.text === 'string' && req.text.length > MAX_TRANSCRIPT_CHARS
          ? `Local Whisper's transcript is longer than ${MAX_TRANSCRIPT_CHARS.toLocaleString('en-US')} characters. Lower the longest-video setting or analyse a shorter video.`
          : 'Local Whisper could not transcribe the video audio.';
    if (req.error || typeof req.text !== 'string' || req.text.length > MAX_TRANSCRIPT_CHARS) {
      active.pending.finish(new ScoutError(error));
      return { ok: false, error };
    }
    active.pending.finish(null, req.text);
    return { ok: true };
  }

  function confirm(event, req) {
    if (!pendingFor(event, req, 'confirm') || typeof req.proceed !== 'boolean') {
      return { ok: false, error: 'The Claude Video Scout estimate is no longer waiting for an answer.' };
    }
    active.pending.finish(null, req.proceed);
    return { ok: true };
  }

  function cancel(event, id) {
    const sender = trustedSenderGate.assess(event);
    if (!sender.ok) {
      log(`claude-video-scout-cancel refused: ${sender.reason}`);
      return;
    }
    if (!active || active.id !== id) return;
    active.controller.abort();
  }

  // Called when the window closes, reloads or Mako quits. A run past the estimate is still saved
  // as an error (its Claude usage was spent), so quitting waits for that save, at most the
  // saver's timeout (30 seconds, app/claude-video-scout-save.js).
  function shutdown() {
    if (!active) return null;
    active.windowGone = true;
    active.controller.abort();
    return active.done;
  }

  return { run, transcript, confirm, cancel, shutdown };
}

module.exports = { createClaudeVideoScoutIpc };
