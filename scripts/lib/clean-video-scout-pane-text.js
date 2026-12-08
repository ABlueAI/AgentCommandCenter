'use strict';

// Strip terminal strings before individual controls so OSC link destinations and other
// invisible payloads never become part of the visible report. Keep tabs and line breaks.
function cleanVideoScoutPaneText(text) {
  return text
    .replace(/(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c|(?=[\x1b\x80-\x9f]|$))/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g, '')
    .replace(/\r(?!\n)/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\p{Bidi_Control}/gu, '');
}

module.exports = { cleanVideoScoutPaneText };
