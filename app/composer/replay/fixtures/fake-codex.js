'use strict';
// S80 test double for `codex exec` (grader-codex.test.js). grader-codex.js starts it as node.exe with
// this script and two prefix arguments: a record file and a mode. It writes what it was given (its
// arguments after the prefix, its stdin, its environment's names and its folder) to the record file,
// then writes the answer file `--output-last-message` names, the way the mode says. No model runs.
//
// Modes: card (split, briefs true; model false), no-lanes (split true, nulls), wrong-kind (a card's
// grade for a no-lanes answer), no-file, usage-limit, exit-1.

const fs = require('node:fs');
const [record, mode, ...args] = process.argv.slice(2);
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  const schemaAt = args.indexOf('--output-schema');
  let schema = null;
  try { schema = schemaAt >= 0 ? JSON.parse(fs.readFileSync(args[schemaAt + 1], 'utf8')) : null; } catch { /* recorded as null */ }
  fs.writeFileSync(record, JSON.stringify({ args, stdin, env: Object.keys(process.env).sort(), cwd: process.cwd(), cwdFiles: fs.readdirSync(process.cwd()), schema }));
  if (mode === 'exit-1') { process.stderr.write('fake codex: told to fail\n'); process.exit(1); }
  const out = args[args.indexOf('--output-last-message') + 1];
  if (mode === 'no-file') return;
  const answers = {
    card: { split_ok: true, briefs_ok: true, model_ok: false, why: 'The model is wrong for a chore.' },
    'no-lanes': { split_ok: true, briefs_ok: null, model_ok: null, why: 'No lane was right.' },
    'wrong-kind': { split_ok: true, briefs_ok: true, model_ok: true, why: 'Graded as a card.' },
    'why-limit': { split_ok: true, briefs_ok: true, model_ok: true, why: 'The card plans around the Codex usage limit.' },
  };
  fs.writeFileSync(out, mode === 'usage-limit' ? 'You have reached your Codex usage limits for code reviews.' : JSON.stringify(answers[mode]));
});
