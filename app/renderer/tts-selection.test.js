// Run: node app/renderer/tts-selection.test.js
const {
  createSelectionMemory,
  installMouseTrackingSelectionFallback,
  pointerToBufferCell,
  resolveDragSelection,
  resolveSpeakAction,
} = require('./tts-selection.js');

let passed = 0;
let failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  PASS ${label}\n`); passed++; }
  else { process.stderr.write(`  FAIL ${label}\n`); failed++; }
}

{
  const action = resolveSpeakAction({ selectionAtPointerDown: 'Selected Builder response.', selectionAtClick: '', paneId: 'term-7', role: 'builder' });
  assert(action.ok, 'uses the selection captured before speaker-button interaction');
  assert(action.text === 'Selected Builder response.', 'preserves the selected text for TTS');
  assert(/pane=term-7 role=builder chars=26/.test(action.log), 'logs pane, role, and character count');
  assert(!action.log.includes(action.text), 'never logs selected terminal content');
}

{
  const memory = createSelectionMemory();
  assert(memory.remember('Agent output retained before focus changes.') === 43,
    'remembers a non-empty agent-pane selection when xterm reports it');
  assert(memory.remember('   ') === 43,
    'an empty selection-change event cannot erase the last usable selection');
  const action = resolveSpeakAction({
    selectionAtPointerDown: '', selectionAtClick: '', selectionRemembered: memory.peek(),
    paneId: 'term-9', role: 'builder',
  });
  assert(action.ok && action.text === 'Agent output retained before focus changes.',
    'uses remembered text after the agent TUI clears its live selection');
  assert(/selection=remembered/.test(action.log),
    'diagnostic identifies remembered selection without logging its text');
  assert(!action.log.includes(action.text), 'remembered agent text never enters Logs');
  memory.clear();
  assert(memory.peek() === '', 'memory clears after the Speak attempt');
}

{
  const action = resolveSpeakAction({
    selectionAtPointerDown: 'Newest selection.',
    selectionAtClick: '',
    selectionRemembered: 'Older selection.',
    paneId: 'term-10', role: 'reviewer',
  });
  assert(action.text === 'Newest selection.' && /selection=current/.test(action.log),
    'a current selection always wins over remembered text');
}

{
  const first = createSelectionMemory();
  const second = createSelectionMemory();
  first.remember('Builder one text.');
  second.remember('Builder two text.');
  first.clear();
  assert(first.peek() === '' && second.peek() === 'Builder two text.',
    'selection memory is pane-local rather than shared across agents');
}

{
  const action = resolveSpeakAction({ selectionAtPointerDown: '', selectionAtClick: 'Still selected at click time.', paneId: 'term-2', role: 'reviewer' });
  assert(action.ok && action.text === 'Still selected at click time.', 'uses click-time selection when no snapshot exists');
}

{
  const action = resolveSpeakAction({ selectionAtPointerDown: '   ', selectionAtClick: '', paneId: 'term-4', role: 'web-scout' });
  assert(!action.ok, 'refuses honestly when neither capture contains text');
  assert(/selection missing/.test(action.log), 'missing-selection refusal is visible in Logs');
}

{
  const rect = { left: 10, top: 20, width: 800, height: 400 };
  assert(JSON.stringify(pointerToBufferCell({ clientX: 410, clientY: 220 }, rect, 80, 20, 100))
    === JSON.stringify({ column: 40, row: 110 }),
  'maps a pointer into the visible xterm grid plus its scrollback offset');
  assert(JSON.stringify(pointerToBufferCell({ clientX: -100, clientY: 9999 }, rect, 80, 20, 5))
    === JSON.stringify({ column: 0, row: 24 }),
  'clamps a drag released outside the terminal to the nearest visible cell');
}

{
  const forward = resolveDragSelection({ column: 5, row: 2 }, { column: 12, row: 3 }, 80);
  assert(forward.column === 5 && forward.row === 2 && forward.length === 88,
    'turns a forward multi-row drag into xterm select() coordinates');
  const reverse = resolveDragSelection({ column: 12, row: 3 }, { column: 5, row: 2 }, 80);
  assert(JSON.stringify(reverse) === JSON.stringify(forward), 'reverse drags select the same range');
  assert(resolveDragSelection({ column: 5, row: 2 }, { column: 5, row: 2 }, 80) === null,
    'a same-cell click is not converted into a selection');
}

{
  const elementHandlers = {};
  const documentHandlers = {};
  const doc = {
    addEventListener: (type, fn) => { documentHandlers[type] = fn; },
    removeEventListener: (type, fn) => { if (documentHandlers[type] === fn) delete documentHandlers[type]; },
  };
  const element = {
    ownerDocument: doc,
    addEventListener: (type, fn) => { elementHandlers[type] = fn; },
    removeEventListener: (type, fn) => { if (elementHandlers[type] === fn) delete elementHandlers[type]; },
  };
  const selections = [];
  let selection = '';
  let blankMarked = false; // a marking whose text the program has redrawn away
  let cleared = 0;
  let remembered = '';
  let capturedChars = -1;
  const term = {
    cols: 80,
    rows: 20,
    modes: { mouseTrackingMode: 'any' },
    buffer: { active: { viewportY: 30 } },
    element: { querySelector: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }) }) },
    clearSelection: () => { cleared++; selection = ''; },
    getSelection: () => selection,
    hasSelection: () => selection !== '' || blankMarked,
    select: (column, row, length) => { selections.push({ column, row, length }); selection = 'Agent text selected by fallback.'; },
  };
  const bridge = installMouseTrackingSelectionFallback({
    term,
    element,
    remember: (text) => { remembered = text; },
    onCapture: (charCount) => { capturedChars = charCount; },
  });
  elementHandlers.mousedown({ button: 0, shiftKey: false, clientX: 100, clientY: 100 });
  documentHandlers.mouseup({ clientX: 300, clientY: 140 });
  assert(cleared === 1 && selections.length === 1, 'mouse-mode drag uses xterm select() after the TUI consumed the gesture');
  assert(selections[0].row === 35 && selections[0].column === 10 && selections[0].length === 181,
    'the fallback selects the intended absolute buffer range');
  assert(remembered === selection, 'fallback selection is handed directly to pane-local TTS memory');
  assert(capturedChars === selection.length, 'capture diagnostics receive only a character count');

  const before = selections.length;
  elementHandlers.mousedown({ button: 0, shiftKey: false, clientX: 100, clientY: 100 });
  documentHandlers.mouseup({ clientX: 101, clientY: 101 });
  assert(selections.length === before, 'normal same-cell clicks remain available to the agent TUI');

  term.modes.mouseTrackingMode = 'none';
  elementHandlers.mousedown({ button: 0, shiftKey: false, clientX: 100, clientY: 100 });
  documentHandlers.mouseup({ clientX: 300, clientY: 140 });
  assert(selections.length === before, 'PowerShell/non-mouse terminals keep xterm native selection behavior');

  // S74: while text is selected, a hover and a right press stay in Mako; everything else goes on.
  const stopped = (type, event) => { let n = 0; elementHandlers[type]({ type, stopPropagation: () => { n++; }, preventDefault() {}, ...event }); return n; };
  selection = 'kept';
  assert(stopped('mousemove', { buttons: 0 }) === 0 && stopped('mousedown', { button: 2 }) === 0, 'a program that has not taken the mouse: nothing is held back');
  term.modes.mouseTrackingMode = 'any';
  assert(stopped('mousemove', { buttons: 0 }) === 1 && stopped('mousedown', { button: 2 }) === 1, 'with text selected a hover and a right press are held back');
  assert(selection === 'kept', 'and the selection is still there');
  assert(stopped('mousemove', { buttons: 1 }) === 0 && stopped('mousedown', { button: 0, clientX: 0, clientY: 0 }) === 0, 'a drag and a left press go on');
  selection = ''; blankMarked = true;
  assert(stopped('mousemove', { buttons: 0 }) === 1 && stopped('mousedown', { button: 2 }) === 1, 'also when the marked cells have become blank');
  blankMarked = false;
  assert(stopped('mousemove', { buttons: 0 }) === 0 && stopped('mousedown', { button: 2 }) === 0, 'with nothing selected both go on');

  // xterm clears the selection right after the release; it is taken again, unless the pane is gone.
  const drag = () => {
    elementHandlers.mousedown({ button: 0, shiftKey: false, clientX: 100, clientY: 100 });
    documentHandlers.mouseup({ clientX: 300, clientY: 140 });
    selection = '';
  };
  const timers = [];
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => { timers.push(fn); };
  try {
    drag();
    let n = selections.length;
    timers.pop()();
    assert(selections.length === n + 1 && selection !== '', 'a plain drag takes its selection again after the report');

    const realSelect = term.select;
    term.select = () => { selection = '  \r\n  '; };
    const clears = cleared, told = capturedChars = -1;
    drag();
    assert(cleared === clears + 2 && capturedChars === told && timers.length === 0, 'a drag over blank cells leaves no marking and captures nothing');
    term.select = realSelect;

    drag();
    n = selections.length;
    bridge.dispose();
    timers.pop()();
    assert(selections.length === n, 'a pane closed right after a drag selects nothing more');
  } finally { globalThis.setTimeout = realTimeout; }
  assert(!elementHandlers.mousedown && !elementHandlers.mousemove && !documentHandlers.mouseup, 'the per-pane mouse bridge disposes its listeners');
}

// S31 item 7: 🔊 reads the pane's last selection again after the speed menu took focus.
{
  const memory = createSelectionMemory();
  memory.remember('read this aloud');
  // First click: the live selection is gone (focus moved), the memory supplies it.
  const first = resolveSpeakAction({ selectionAtPointerDown: '', selectionAtClick: '', selectionRemembered: memory.peek(), paneId: 'p', role: 'builder' });
  // The speed menu changes; nothing in the pane is clicked. Second click:
  const second = resolveSpeakAction({ selectionAtPointerDown: '', selectionAtClick: '', selectionRemembered: memory.peek(), paneId: 'p', role: 'builder' });
  assert(first.ok && second.ok && second.text === 'read this aloud', 'a second 🔊 click reads the same remembered selection');
  const fs = require('fs');
  const path = require('path');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const click = app.slice(app.indexOf('speakBtn.onclick'), app.indexOf('window.ccTTS.speak(action.text);'));
  assert(click.length > 0 && click.indexOf('speakSelectionMemory.clear()') === -1, 'the 🔊 click no longer clears the remembered selection');
  assert(/termBody\.addEventListener\('pointerdown', \(\) => speakSelectionMemory\.clear\(\), true\)/.test(app),
    'a pointerdown in the terminal (a new selection) still clears it');
}

process.stdout.write(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
