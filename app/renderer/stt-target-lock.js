// Destination-pane lock for dictation: the transcript goes to the pane where recording
// STARTED, or nowhere — never to whichever pane happens to be focused when transcription
// finishes. Pure decision + log-line builder, dual global/CJS (same pattern as
// audio-module-health.js) so app.js uses it as a classic script and Node can unit-test it.
//
// S81 (docs/COMPOSER-V1.md V2, "Talk (hold Ctrl Space) or type in the box"): the destination can
// also be the brain tab's message box, when its cursor is in the box as recording starts. The lock
// is the same: those words go to the box or nowhere, never to an agent.
//
// PRIVACY BY CONSTRUCTION: resolveTranscriptDelivery never receives the transcript text — only its
// character count — so it cannot leak dictated words into Logs. typeInto does get the words: it
// puts them in the box, returns nothing and logs nothing.
(function exposeSttTargetLock(global) {
  // The target id that means the message box. No pane id can equal it (main issues pty<number>).
  const MESSAGE_BOX = 'message-box';
  const targetWords = (targetId) => (targetId === MESSAGE_BOX ? 'the message box' : `pane ${targetId}`);

  // Put dictated words in a text box at its cursor. Selected text is kept: the words go after it.
  // With the cursor in the box they go in as typing does, so Ctrl Z takes them out again. Without it
  // (Blue clicked elsewhere meanwhile) they are set directly, with the input event typing sends.
  // Either way the newest words are scrolled into view: a browser does that only for real key
  // presses and when a box takes the cursor, so the box gives it up and takes it back at once.
  function typeInto(box, text) {
    const at = Number.isInteger(box.selectionEnd) ? box.selectionEnd : box.value.length;
    const before = box.value.slice(0, at);
    const after = box.value.slice(at);
    const words = `${before && !/\s$/.test(before) ? ' ' : ''}${text}${/^\s/.test(after) ? '' : ' '}`;
    const doc = box.ownerDocument;
    if (doc.activeElement === box) {
      box.setSelectionRange(at, at);
      if (doc.execCommand('insertText', false, words)) { box.blur(); box.focus(); return; }
    }
    box.setRangeText(words, at, at, 'end');
    if (!after) box.scrollTop = box.scrollHeight;
    box.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
  }

  function resolveTranscriptDelivery({ targetId, paneExists, charCount }) {
    const count = Number.isFinite(charCount) ? Math.max(0, Math.floor(charCount)) : 0;
    if (!targetId) {
      return {
        deliver: false,
        log: `[stt] no dictation target pane was locked — refusing to deliver the ${count}-char transcript.\n`,
      };
    }
    if (!paneExists) {
      return {
        deliver: false,
        log: `[stt] target ${targetWords(targetId)} closed before the transcript arrived — refusing to deliver the ${count}-char transcript to a different pane.\n`,
      };
    }
    return {
      deliver: true,
      log: `[stt] transcript delivered to ${targetWords(targetId)} (${count} chars).\n`,
    };
  }

  const api = { resolveTranscriptDelivery, MESSAGE_BOX, targetWords, typeInto };
  global.ccSttTargetLock = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
