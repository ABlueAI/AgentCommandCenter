'use strict';
// Run: node app/voice-glow.test.js
// S81 (COMPOSER-V1 S2): while Mako speaks, the shark's glow swells with the voice. Real Electron,
// the real voice module, playback, clock and renderer (voice-glow-harness.js); only the Kokoro model
// is a stand-in. The numbers behind the level are tested in renderer/voice-level.test.js.

const { spawnSync } = require('child_process');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const mean = (list) => list.reduce((a, b) => a + b, 0) / (list.length || 1);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'voice-glow-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
let report = null;
try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
if (!report || !report.ok) {
  assert(false, `the harness ran to the end (${report ? report.fatal : `exit ${run.status}, signal ${run.signal}`})`);
  process.stderr.write(`${JSON.stringify(report && report.consoleErrors)}\n${String(run.stderr || '').split('\n').slice(-20).join('\n')}\n`);
} else {
  const o = report.out;
  assert(report.consoleErrors.length === 0, `no console errors (${JSON.stringify(report.consoleErrors)})`);
  assert(!o.said.some((s) => s.startsWith('error')) && o.said.includes('speaking') && o.said[o.said.length - 1] === 'idle', `the voice played and ended (${o.said.join(', ')})`);
  for (const [r, sentences] of [[o.one, 1], [o.two, 2]]) {
    // Moments, in the sound's own time: the silent part's middle, and the loudest frames.
    const silent = r.frames.filter((f) => f.at > 1.45 && f.at < 2.05);
    const loud = [...r.frames].sort((a, b) => b.voice - a.voice).slice(0, Math.max(2, Math.floor(r.frames.length / 10)));
    const levels = r.frames.map((f) => f.voice);
    assert(r.sentences === sentences && r.rate === r.speed && r.frames.length >= 8, `${r.speed}x: ${sentences} sentence${sentences === 1 ? '' : 's'}, played at ${r.rate}x, seen over ${r.frames.length} frames`);
    assert(silent.length > 0 && silent.every((f) => f.voice < 0.1), `${r.speed}x: in the silent part the level is about 0 (${silent.map((f) => f.voice.toFixed(2)).join(', ')})`);
    assert(Math.max(...levels) > 0.5, `${r.speed}x: and it rises with the voice (to ${Math.max(...levels).toFixed(2)})`);
    if (r.speed === 1) {
      const dim = r.frames.filter((f) => f.at > 1.7 && f.at < 2.25);
      assert(dim.length > 0 && mean(loud.map((f) => f.bright)) > 1.05 * mean(dim.map((f) => f.bright)), `the drawn shark is brighter when the voice is loud (${mean(loud.map((f) => f.bright)).toFixed(1)}) than in the silence (${mean(dim.map((f) => f.bright)).toFixed(1)})`);
    }
    assert(r.after === 0, `${r.speed}x: the level is 0 once it has finished`);
  }
  const second = o.two.frames.filter((f) => f.n === 2).map((f) => f.voice);
  assert(Math.max(...second) > 0.5, `the second sentence has its own swell (to ${Math.max(...second).toFixed(2)})`);
  assert(o.before > 0.3 && o.drawn === 0 && o.stopped === 0, `Stop ends the swell with the next frame (from ${Number(o.before).toFixed(2)})`);
}
process.stdout.write(`\nvoice-glow: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
