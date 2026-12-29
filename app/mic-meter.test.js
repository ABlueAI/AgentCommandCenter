'use strict';
// Run: node app/mic-meter.test.js
// S18 (docs/DESIGN-BRIEF-1.1.md 4.1 item 3): the brain tab's voice meter. First the meter's rules
// with stand-ins, then real Electron: the real dictation module, stage and styles with Chromium's
// fake microphone (mic-meter-harness.js), 3.5 s of silence and then a made-up voice.

const { spawnSync } = require('child_process');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const OWN = 'Hold Ctrl Space to talk. The mic is off until you do.';
function node(cls) {
  return {
    className: cls, text: '', kids: [], style: {}, attrs: {},
    ownerDocument: { createElement: () => node('') },
    get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); },
    set textContent(v) { this.text = v; this.kids = []; },
    replaceChildren(...k) { this.text = ''; this.kids = k; },
    appendChild(k) { this.kids.push(k); return k; },
    setAttribute(k, v) { this.attrs[k] = v; },
  };
}

async function rules() {
  const M = await import('./renderer/mic-meter.js');
  const { NEAR_SILENT_RMS, analyzePcm } = await import('./renderer/stt-audio-quality.js');
  const pcm = (level) => new Float32Array(16000).fill(level);
  assert(analyzePcm(pcm(NEAR_SILENT_RMS * 0.9)).quality === 'near silent' && analyzePcm(pcm(NEAR_SILENT_RMS * 1.1)).quality === 'good',
    'the meter and the finished recording use one limit for "nearly silent"');
  assert(M.barOf(0) === 0 && M.barOf(NaN) === 0 && M.barOf(1) === 1 && M.barOf(0.02) > 0.4 && M.barOf(0.02) < 0.7, 'the bar is empty for silence, full for loud, about half for quiet speech');
  assert(Math.abs(M.rmsOf(Float32Array.from([0.5, -0.5])) - 0.5) < 1e-6 && M.rmsOf(new Float32Array(0)) === 0, 'loudness is measured from both sides of the wave');

  // One meter with its clock, sound and audio context in the test's hands.
  function rig({ reduced = false, broken = false, state = 'running', noLine = false, closeFails = false, sourceFails = false, resumeFails = false } = {}) {
    const r = { line: node('mk-stage-voice'), t: 0, level: 0, next: null, opened: 0, closed: 0, resumed: 0, played: 0, errors: [], lost: [] };
    r.line.textContent = OWN;
    r.ctx = {
      state, destination: {},
      createAnalyser: () => ({ fftSize: 0, connect: () => { r.played++; }, getFloatTimeDomainData: (a) => a.fill(r.level) }),
      createMediaStreamSource: () => { if (sourceFails) throw new Error('no track'); return { connect: (to) => { if (to === r.ctx.destination) r.played++; } }; },
      resume: async () => { r.resumed++; if (resumeFails) throw new Error('resume refused'); },
      close: async () => { r.closed++; if (closeFails) throw new Error('close refused'); },
    };
    r.meter = M.createMicMeter({
      findLine: () => (noLine ? null : r.line),
      createContext: () => { r.opened++; if (broken) throw new Error('no audio device'); return r.ctx; },
      requestFrame: (cb) => { r.next = cb; return 1; },
      cancelFrame: () => { r.next = null; },
      now: () => r.t, reducedMotion: () => reduced, onError: (e) => r.errors.push(e), onLost: (e) => r.lost.push(e),
    });
    r.run = (ms) => { for (const end = r.t + ms; r.t < end;) { r.t += 16; if (r.next) r.next(); } };
    r.words = () => r.line.kids[0].textContent;
    r.bar = () => (r.line.kids[1] ? Number(/scaleX\((.*)\)/.exec(r.line.kids[1].kids[0].style.transform)[1]) : null);
    return r;
  }

  const a = rig();
  assert(a.meter.start({}) === '' && a.words() === M.WORDS.on, 'recording: the line says the mic is on, not off');
  a.run(1900);
  assert(a.words() === M.WORDS.on, 'a short pause before the first word is no warning');
  a.run(300);
  assert(a.words() === M.WORDS.quiet, 'nothing heard for 2 seconds: it says so while Blue can still act');
  a.level = 0.5; a.run(145); a.level = 0; a.run(200);
  assert(a.words() === M.WORDS.quiet, 'a 60 ms knock (145 ms as the meter sees it) is not a voice: the warning stays');
  a.level = 0.05; a.run(400);
  assert(a.words() === M.WORDS.heard && a.bar() > 0.5, 'a voice: the words change and the bar rises');
  a.level = 0; a.run(60);
  assert(a.bar() > 0 && a.bar() < 0.8, 'the bar sinks, it does not drop');
  a.run(5000);
  assert(a.words() === M.WORDS.heard && a.bar() < 0.01, 'a long pause after words is no warning, and the bar is empty');
  a.t += 20000; a.run(100);
  assert(a.words() === M.WORDS.heard, 'time with the window hidden does not count toward the long silence either');
  a.run(6000);
  assert(a.words() === M.WORDS.silent, '10 seconds of silence after words: it no longer says it hears him (a mic muted halfway)');
  a.level = 0.5; a.run(145); a.level = 0; a.run(200);
  assert(a.words() === M.WORDS.silent, 'a knock does not bring "hears you" back');
  a.level = 0.05; a.run(400);
  assert(a.words() === M.WORDS.heard, 'his next words do');
  a.meter.stop(); await 0; await 0;
  assert(a.line.textContent === OWN && a.next === null && a.closed === 1, 'stop: the line has its own words back, nothing keeps running');
  a.meter.stop(); await 0; await 0;
  assert(a.closed === 1 && a.played === 0, 'a second stop does nothing, and the mic was never played aloud');

  for (const [times, words] of [[0.9, 'quiet'], [1.1, 'heard']]) {
    const s = rig();
    s.level = NEAR_SILENT_RMS * times;
    s.meter.start({}); s.run(2300);
    assert(s.words() === M.WORDS[words], `a level ${times} times the recording's own limit: "${M.WORDS[words]}"`);
  }

  const k = rig();
  k.meter.start({}); k.run(300); k.t += 8000; k.run(300);
  assert(k.words() === M.WORDS.on, 'time with the window hidden, when it could not listen, does not count as silence');

  const l = rig();
  l.meter.start({}); l.run(100); l.level = 0.05; l.line.offsetParent = null; l.run(400);
  assert(l.bar() === 0 && l.words() === M.WORDS.heard, 'on another tab: it listens on, but moves no bar');
  l.line.offsetParent = {}; l.run(100);
  assert(l.bar() > 0.5 && l.line.kids[0].attrs['aria-live'] === 'polite', 'back on the tab the bar moves; a screen reader is told the words');

  const b = rig();
  b.meter.start({}); b.meter.start({}); await 0; await 0;
  assert(b.opened === 2 && b.closed === 1, 'a second start closes the first');
  b.meter.stop();
  assert(b.line.textContent === OWN, 'and the line still gets its own words back');

  const c = rig({ reduced: true });
  c.meter.start({}); c.level = 0.05; c.run(400);
  assert(c.bar() === null && c.words() === M.WORDS.heard, 'reduced motion: words only, no moving bar');

  const d = rig({ broken: true });
  assert(d.meter.start({}) === 'no audio device' && d.words() === M.WORDS.on && d.line.kids.length === 1, 'the level can\'t be read: the reason is given, the line still says the mic is on, without a dead bar');
  d.meter.stop();
  assert(d.line.textContent === OWN, 'and stop still puts the words back');

  const e = rig({ state: 'suspended' });
  e.meter.start({}); e.run(1500);
  assert(e.resumed === 1 && e.words() === M.WORDS.on, 'sound not running yet: no claim that nothing is heard');
  e.ctx.state = 'running'; e.run(1000);
  assert(e.words() === M.WORDS.on, 'and the 2 seconds count from when it listens');

  e.ctx.state = 'interrupted'; e.run(2300);
  assert(e.bar() === null && e.words() === M.WORDS.on && e.lost.join() === 'the sound is interrupted' && e.next === null, 'sound that stays stopped: no dead bar, and the reason is named once');
  const h = rig({ state: 'suspended', resumeFails: true });
  h.meter.start({}); await new Promise((r) => setTimeout(r, 0));
  assert(h.bar() === null && h.lost.join() === 'resume refused', 'sound that may not start: the same');
  const i = rig({ state: 'suspended', resumeFails: true });
  i.meter.start({}); i.meter.stop(); await new Promise((r) => setTimeout(r, 0));
  assert(i.lost.length === 0 && i.line.textContent === OWN, 'a refusal after the stop changes nothing');
  const j = rig({ sourceFails: true });
  assert(j.meter.start({}) === 'no track' && j.line.kids.length === 1, 'a stream that can\'t be read: the reason, no bar');
  j.meter.stop(); await 0; await 0;
  assert(j.closed === 1, 'and the context it opened is closed');

  const f = rig({ noLine: true });
  assert(f.meter.start({}) === '' && f.opened === 0, 'the old layout has no stage: nothing is opened');
  const g = rig({ closeFails: true });
  g.meter.start({}); g.meter.stop(); await new Promise((r) => setTimeout(r, 0));
  assert(g.errors.join() === 'close refused', 'a failed close is named');
  return M;
}

function harness(...flags) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [path.join(__dirname, 'mic-meter-harness.js'), ...flags];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
  let report = null;
  try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
  if (report && report.ok) return report;
  assert(false, `the harness ran to the end (${report ? report.fatal : `exit ${run.status}, signal ${run.signal}`})`);
  process.stderr.write(`${JSON.stringify(report && report.consoleErrors)}\n${String(run.stderr || '').split('\n').slice(-20).join('\n')}\n`);
  return null;
}

function real(M) {
  const report = harness();
  if (report) {
    const o = report.out;
    const quiet = o.seen.filter((s) => s.words === M.WORDS.quiet);
    const heard = o.seen.filter((s) => s.words === M.WORDS.heard);
    // What the line showed, change by change, for a failure's log.
    const trace = o.seen.filter((s, i) => i === 0 || s.words !== o.seen[i - 1].words).map((s) => `${Math.round(s.at)} ms "${s.words}"`).join(', ');
    process.stdout.write(`  the line over ${Math.round(o.seen[o.seen.length - 1].at)} ms: ${trace}\n`);
    assert(report.consoleErrors.length === 0, `real app parts: no console errors (${JSON.stringify(report.consoleErrors)})`);
    assert(o.before.words === OWN && o.before.bar === null, 'before: the real stage\'s line says the mic is off');
    assert(o.statuses.includes('recording') && o.seen[0].words === M.WORDS.on, 'recording: it says the mic is on');
    assert(o.seen.every((s) => typeof s.bar === 'number'), 'and a bar is drawn beside the words');
    assert(quiet.length > 0 && quiet[0].at >= 1900 && quiet.filter((s) => s.at < 3000).every((s) => s.bar < 0.05), `silence: it says it hears nothing (after ${quiet.length ? Math.round(quiet[0].at) : '-'} ms), the bar is empty`);
    assert(heard.length > 0 && heard[0].at > quiet[0]?.at && Math.max(...heard.map((s) => s.bar)) > 0.5, `then the voice: it hears it and the drawn bar rises (to ${Math.max(0, ...heard.map((s) => s.bar)).toFixed(2)})`);
    assert(o.atStop.words === OWN && o.after.words === OWN && o.after.bar === null, 'stop: the line says the mic is off at once, also while the words are worked out');
    assert(o.contexts.length > 0 && o.contexts.every((s) => s === 'closed'), `every audio context is closed (${o.contexts.join(', ')})`);
  }
  const still = harness('--reduced');
  if (still) assert(still.out.seen.every((s) => s.bar === null) && still.out.seen.some((s) => s.words === M.WORDS.heard), 'with Windows\' reduced motion: the words change and no bar is drawn');
}

rules().then(real).catch((e) => { assert(false, `unexpected: ${e.stack}`); }).then(() => {
  process.stdout.write(`\nmic-meter: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
});
