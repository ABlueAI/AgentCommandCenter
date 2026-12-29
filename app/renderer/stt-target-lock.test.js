// Run: node app/renderer/stt-target-lock.test.js
//
// Plain Node.js — no test framework (matches pty-parser.test.js). Exit 0 = all pass.
// Proves the destination-pane lock contract: a finalized transcript is delivered to the
// pane locked at recording start, or refused visibly — and the decision layer can never
// leak the transcript because it only ever receives a character count.

const { resolveTranscriptDelivery, MESSAGE_BOX, typeInto } = require('./stt-target-lock.js');

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function section(name) { process.stdout.write(`\n${name}\n`); }

// ══════════════════════════════════════════════════════════════════════════════
section('Delivery goes to the LOCKED pane when it still exists');
// ══════════════════════════════════════════════════════════════════════════════

{
  const secretTranscript = 'the launch code is swordfish';
  const action = resolveTranscriptDelivery({ targetId: 't7', paneExists: true, charCount: secretTranscript.length });
  assert(action.deliver === true, 'an existing locked pane receives the transcript');
  assert(action.log.includes('t7'), 'the log names the locked pane id');
  assert(action.log.includes(`${secretTranscript.length} chars`), 'the log carries the character count');
  assert(!action.log.includes('swordfish'), 'the log CANNOT contain transcript text (the function never receives it)');
}

// ══════════════════════════════════════════════════════════════════════════════
section('Refusals are visible, never a silent redirect');
// ══════════════════════════════════════════════════════════════════════════════

{
  const noTarget = resolveTranscriptDelivery({ targetId: null, paneExists: false, charCount: 12 });
  assert(noTarget.deliver === false, 'no locked target -> no delivery');
  assert(/refusing/.test(noTarget.log) && /12-char/.test(noTarget.log),
    'the no-target refusal is visible and carries only the char count');

  const closed = resolveTranscriptDelivery({ targetId: 't3', paneExists: false, charCount: 40 });
  assert(closed.deliver === false, 'a closed locked pane -> no delivery ANYWHERE else');
  assert(closed.log.includes('t3') && /closed before/.test(closed.log) && /refusing/.test(closed.log),
    'the closed-pane refusal names the pane and refuses explicitly');
  assert(/different pane/.test(closed.log), 'the refusal states the transcript is NOT rerouted to another pane');
}

// ══════════════════════════════════════════════════════════════════════════════
section('S81: the message box as the destination');
// ══════════════════════════════════════════════════════════════════════════════

{
  const ok = resolveTranscriptDelivery({ targetId: MESSAGE_BOX, paneExists: true, charCount: 5 });
  assert(ok.deliver && /delivered to the message box \(5 chars\)/.test(ok.log), 'the log says the message box, not a pane');
  const gone = resolveTranscriptDelivery({ targetId: MESSAGE_BOX, paneExists: false, charCount: 5 });
  assert(!gone.deliver && /the message box closed before/.test(gone.log), 'a missing box is refused, never rerouted');
  const type = (value, start, end, text) => {
    let events = 0;
    const box = {
      value, selectionStart: start, selectionEnd: end,
      setRangeText(t, a, b) { this.value = this.value.slice(0, a) + t + this.value.slice(b); },
      dispatchEvent(e) { if (e.type === 'input') events++; },
      ownerDocument: { defaultView: { Event: class { constructor(t) { this.type = t; } } } },
    };
    typeInto(box, text);
    return [box.value, events];
  };
  const is = (got, want, label) => assert(JSON.stringify(got) === JSON.stringify(want), `${label} (got ${JSON.stringify(got)})`);
  is(type('', 0, 0, 'one two'), ['one two ', 1], 'an empty box gets the words and one input event');
  is(type('Start', 5, 5, 'S19'), ['Start S19 ', 1], 'a space is added after a word');
  is(type('ab cd', 2, 2, 'x'), ['ab x cd', 1], 'in the middle, at the cursor, with single spaces');
  is(type('keep this', 0, 4, 'and'), ['keep and this', 1], 'selected text is kept; the words go after it');
  // With the cursor in the box the browser's own typing is used; when it refuses, the words are set.
  const typed = (takes) => {
    const calls = [];
    const box = {
      value: 'keep this', selectionStart: 0, selectionEnd: 4,
      setSelectionRange(a, b) { calls.push(['select', a, b]); },
      setRangeText(t, a, b) { calls.push(['set', t, a, b]); },
      dispatchEvent() {}, blur() { calls.push('blur'); }, focus() { calls.push('focus'); },
    };
    box.ownerDocument = { activeElement: box, execCommand(...a) { calls.push(a); return takes; }, defaultView: { Event: class {} } };
    typeInto(box, 'and');
    return calls;
  };
  is(typed(true), [['select', 4, 4], ['insertText', false, ' and'], 'blur', 'focus'], 'the cursor is put after the selection, the words are typed once, and the box scrolls to them');
  is(typed(false), [['select', 4, 4], ['insertText', false, ' and'], ['set', ' and', 4, 4]], 'refused typing falls back to setting them');
}

// ══════════════════════════════════════════════════════════════════════════════
section('Char count is defensive');
// ══════════════════════════════════════════════════════════════════════════════

{
  const nan = resolveTranscriptDelivery({ targetId: 't1', paneExists: true, charCount: NaN });
  assert(/0 chars/.test(nan.log), 'a non-finite char count degrades to 0, never NaN in Logs');
  const neg = resolveTranscriptDelivery({ targetId: 't1', paneExists: true, charCount: -5 });
  assert(/0 chars/.test(neg.log), 'a negative char count clamps to 0');
}

// ══════════════════════════════════════════════════════════════════════════════
process.stdout.write(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
