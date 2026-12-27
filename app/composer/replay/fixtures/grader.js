'use strict';
// S85 fixture grader: stands in for Codex grading the cards blind, so CI runs the replay end to end
// with no model. It reads { blind_id, task: { prompt, answer }, card } on stdin and writes
// { split_ok, briefs_ok, model_ok } on stdout, judged from the fixture answer key
// ("lanes=N; models=a,b"; lanes=0 means a no-lanes answer is right, graded with null briefs and model).
//
// Modes: --fail-on <text> exits 1 when the task prompt contains <text> (a grader that broke on one
// card); --fail-while <file> does the same with the text the file holds, while the file is there (a
// passing failure: the same command works once it's gone); --bad-answer writes a grade that
// doesn't fit the schema.

const fs = require('node:fs');
const args = process.argv.slice(2);
const failWhile = args.includes('--fail-while') ? args[args.indexOf('--fail-while') + 1] : null;
const failOn = args.includes('--fail-on') ? args[args.indexOf('--fail-on') + 1]
  : (failWhile && fs.existsSync(failWhile) ? fs.readFileSync(failWhile, 'utf8').trim() : null);

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  // Blind: the grader is given nothing that says which run, planted or calibration card this is.
  const keys = Object.keys(input).sort().join(',');
  if (keys !== 'blind_id,card,task,v') { process.stderr.write(`fixture grader: not blind (${keys})\n`); process.exit(3); }
  if (failOn && input.task.prompt.includes(failOn)) { process.stderr.write('fixture grader: told to fail\n'); process.exit(1); }
  if (args.includes('--bad-answer')) { process.stdout.write(JSON.stringify({ split_ok: 'yes' })); return; }
  const want = Number((/lanes=(\d+)/.exec(input.task.answer) || [])[1]);
  const models = ((/models=([^;]+)/.exec(input.task.answer) || [])[1] || '').split(',');
  if (input.card.kind === 'no_lanes') {
    process.stdout.write(JSON.stringify({ split_ok: want === 0, briefs_ok: null, model_ok: null }));
    return;
  }
  const lanes = input.card.lanes;
  process.stdout.write(JSON.stringify({
    split_ok: lanes.length === want,
    briefs_ok: lanes.every((l) => l.context.length >= 20 && l.check.length >= 10),
    model_ok: lanes.every((l) => models.includes(l.model)),
  }));
});
