'use strict';
// Run: node app/renderer/pause-phrase.test.js
// S81 (docs/COMPOSER-V1.md V10): what counts as "pause all" and "resume all", and what a phrase that
// does not work says. The real page, with real keys and dictation, is app/pause-phrase-app.test.js.

const { phraseIn, createPausePhrase } = require('./pause-phrase');

let passed = 0, failed = 0;
const eq = (a, b, label) => {
  if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed += 1; }
};

for (const t of ['pause all', 'Pause all.', '  PAUSE ALL \n', 'Pause All. ']) eq(phraseIn(t), 'pause', `${JSON.stringify(t)} pauses`);
for (const t of ['resume all', ' Resume all. ']) eq(phraseIn(t), 'resume', `${JSON.stringify(t)} resumes`);
for (const t of ['', null, 'pause', 'pause all lanes', 'please pause all', 'pause all..', 'pause all!', '"pause all"', 'pause\nall', 'pauseall', 'pause all\nresume all', 'unpause all']) {
  eq(phraseIn(t), null, `${JSON.stringify(t)} is an ordinary message`);
}

function rig(over) {
  const node = () => ({ listeners: {}, value: '', attrs: {}, textContent: '', hidden: false, children: [],
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); },
    addEventListener(type, fn, capture) { this.listeners[type] = { fn, capture: capture === true }; } });
  const form = node();
  const input = node();
  input.ownerDocument = { createElement: node };
  const o = { since: null, held: false, sets: [], logs: [], notes: [] };
  const p = createPausePhrase({ form, input,
    state: () => ({ since: o.since, held: o.held }),
    setPaused: (on) => { o.sets.push(on); o.since = on ? 'T' : null; o.held = on; },
    pausedText: (s) => `Paused since ${s}.`, log: (l) => o.logs.push(l), notify: (t, ms) => o.notes.push([t, ms]), ...(over && over(o)) });
  const send = (target, type, extra) => {
    const e = { key: 'Enter', isTrusted: true, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
    target.listeners[type].fn(e);
    return e;
  };
  return { o, p, form, input, line: form.children[0], enter: (x) => send(input, 'keydown', x), submit: (x) => send(form, 'submit', x) };
}

{
  const r = rig();
  r.input.value = 'pause all';
  const e = r.enter();
  eq([r.o.sets, r.input.value, e.stopped && e.prevented, r.line.hidden], [[true], '', true, true], 'Enter pauses, empties the box, and says nothing of its own');
  r.input.value = 'Pause all';
  r.enter();
  eq([r.o.sets.length, r.input.value, r.line.textContent], [1, '', 'Nothing changed. Paused since T.'], 'a second one changes nothing and says since when it is paused');
  r.input.value = 'resume all';
  r.submit();
  eq([r.o.sets, r.form.listeners.submit.capture], [[true, false], true], 'Send works too, and is taken before the Composer\'s own handler');
  r.input.value = 'resume all';
  r.enter();
  eq([r.o.sets.length, r.line.textContent], [2, 'Nothing changed. Nothing is paused.'], 'resume with nothing paused says so');
}
{
  const r = rig();
  r.input.value = 'pause all lanes on Mako';
  eq([r.enter().stopped, r.submit().stopped, r.p.dictated(), r.o.sets], [false, false, false, []], 'a longer message goes its usual way');
  r.input.value = 'pause all';
  for (const k of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey', 'isComposing', 'repeat']) eq(r.enter({ [k]: true }).stopped, false, `Enter with ${k} is not the phrase's Enter`);
  eq([r.enter({ key: 'a' }).stopped, r.o.sets], [false, []], 'nor is any other key');
  const forged = [r.enter({ isTrusted: false }), r.submit({ isTrusted: false })];
  eq([r.o.sets, r.o.logs.filter((l) => /not-blue/.test(l)).length, forged.every((e) => e.stopped), r.input.value], [[], 2, true, 'pause all'], 'a key press or Send that page code made is refused, logged, and goes nowhere');
  eq([r.p.dictated(), r.o.sets, r.input.value, /"pause all" said/.test(r.o.logs.at(-1))], [true, [true], '', true], 'said into the box, it acts at once');
}
for (const [label, over, why] of [
  ['Pause all is not connected', () => ({ state: () => null }), /not ready in this window/],
  ['the shell throws', () => ({ setPaused: () => { throw new TypeError('secret words'); } }), /met a fault/],
  ['nothing changed', () => ({ setPaused: () => {} }), /Mako is not paused/],
  ['the banner came on but new panes are not held back', (o) => ({ setPaused: () => { o.since = 'T'; } }), /Mako is not paused/],
]) {
  const r = rig(over);
  r.input.value = 'pause all';
  r.enter();
  eq([r.input.value, r.line.hidden, /^"pause all" did not work: /.test(r.line.textContent) && why.test(r.line.textContent), r.o.notes, r.o.logs.some((l) => l.includes('"pause all"')), /secret/.test(r.o.logs.join(''))],
    ['pause all', false, true, [[r.line.textContent, 0]], true, false], `${label}: named beside the box, in the notice and in Logs, and the words stay`);
}

process.stdout.write(`\npause-phrase: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
