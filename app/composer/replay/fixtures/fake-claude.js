'use strict';
// S80 test double for Claude Code in print mode (planner-claude.test.js). planner-claude.js starts it
// as node.exe with this script and two prefix arguments: a record file and a mode. It writes what it
// was given (its arguments after the prefix, its stdin, its environment's names, its folder, and the
// role and settings files it was pointed at) to
// the record file, then answers the way the mode says. No model runs.
//
// Modes: card, no-lanes, forced-default, error-result, no-structured, garbage, exit-1.

const fs = require('node:fs');
const [record, mode, ...args] = process.argv.slice(2);
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  const fileAfter = (flag) => { const i = args.indexOf(flag); try { return i >= 0 ? fs.readFileSync(args[i + 1], 'utf8') : null; } catch { return null; } };
  fs.writeFileSync(record, JSON.stringify({ args, stdin, env: Object.keys(process.env).sort(), cwd: process.cwd(),
    role: fileAfter('--append-system-prompt-file'), settings: fileAfter('--settings'), scrub: process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB }));
  if (mode === 'exit-1') { process.stderr.write('fake claude: told to fail\n'); process.exit(1); }
  // 2.1.358 warns and exits 0; noise after it must not hide the warning.
  if (mode === 'forced-default') process.stderr.write(`Permission mode forced to default\n${'noise\n'.repeat(400)}`);
  if (mode === 'garbage') { process.stdout.write('not json'); return; }
  const taskId = (/task_id "([^"]+)"/.exec(stdin) || [])[1] || 'unknown';
  const answers = {
    card: { task_id: taskId, title: 'Fake card', repo: 'AgentCommandCenter', lanes: [{
      lane_id: 'lane-1', does: 'A read-only study of the named files.', provider: 'claude', model: 'opus-5.6',
      effort: 'high', model_reason: 'Planning work: the model rule.', files: [], check: 'A short note with sources.',
      tier: 1, context: 'The task text and the files it names.' }] },
    'no-lanes': { kind: 'no_lanes', task_id: taskId, reply: 'Answered from STATUS.md: nothing to start.' },
  };
  const result = { type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 2, duration_ms: 5,
    total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, permission_denials: [] };
  if (mode === 'error-result') Object.assign(result, { subtype: 'error_max_turns', is_error: true, result: 'stopped' });
  else if (mode !== 'no-structured') result.structured_output = { answer: answers[mode === 'forced-default' ? 'card' : mode] };
  process.stdout.write(JSON.stringify(result));
});
