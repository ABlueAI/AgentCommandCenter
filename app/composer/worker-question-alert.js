'use strict';

// S80 part 2c (d), docs/COMPOSER-V1.md V7 ("Blocked on Blue: ... a Windows toast and taskbar badge
// fire"): a worker's question reaches Blue while Mako is minimized. The pane-status hooks can't tell it:
// a worker waiting in "ask" is still "working" there.
//
// It draws nothing itself: it hands the ask broker's events (worker-server.js, through
// composer-app.js onWorkerQuestion) to Mako's one toast (pane-status-notifications.js, quiet hours
// included) and its one taskbar badge (needs-you-taskbar.js). Both hold while the worker waits, and go
// when Blue answers, the worker stops waiting or its pane closes. The question is the worker's text: it is
// never read here, so it can't reach a toast, the badge or Logs.
//
//   const alert = createWorkerQuestionAlert({ notifications, taskbar, log })
//   alert.observe(event)   never throws: a failed alert must not cost the worker its card
//   alert.trouble(paneId, kind)   a worker is stopped, held, stuck or the like, or no longer (kind null):
//                          worker-trouble.js decides when. Same toast, same badge, fixed words. It throws
//                          when either fails, so worker-trouble.js tries again

const QUESTION_KEY = 'question:'; // no pane id has a colon, so a question never replaces a pane's own toast
const TROUBLE_KEY = 'trouble:';

function createWorkerQuestionAlert({ notifications, taskbar, log }) {
  // Only the error's name goes to Logs: its message could quote the worker.
  const attempt = (what, run) => {
    try { run(); } catch (e) { try { log(`[composer] ${what} (${(e && e.name) || 'error'})`); } catch { /* nowhere left to say it */ } }
  };
  function observe(event) {
    if (!event || typeof event.question_id !== 'string' || typeof event.pane_id !== 'string') return;
    const waiting = event.type === 'worker_question';
    if (!waiting && event.type !== 'question_answered' && event.type !== 'question_expired') return;
    const failed = (where) => (waiting ? `a worker's question could not be shown ${where}; its card is on the brain tab` : `an ended worker's question could not be taken away ${where}`);
    attempt(failed('on the taskbar'), () => taskbar.observeQuestion(event.question_id, waiting ? event.pane_id : null));
    attempt(failed('as a Windows notification'), () => notifications.observe({ paneId: QUESTION_KEY + event.question_id, state: waiting ? 'question' : 'exited', reason: null }));
  }
  function trouble(paneId, kind) {
    const key = TROUBLE_KEY + paneId;
    try { taskbar.observeQuestion(key, kind === null ? null : paneId); } finally {
      notifications.observe({ paneId: key, state: kind === null ? 'exited' : `worker ${kind}`, reason: null });
    }
  }
  return { observe, trouble };
}

module.exports = { createWorkerQuestionAlert };
