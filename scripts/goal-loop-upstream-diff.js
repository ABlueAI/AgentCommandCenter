'use strict';
// Run by hand: node scripts/goal-loop-upstream-diff.js <path to upstream stop-hook.sh>
//
// S47 piece 2's measured check (D-125): runs ralph-loop's own bash Stop hook
// (anthropics/claude-plugins-official@30202c7, plugins/ralph-loop/hooks/stop-hook.sh) and the Node
// port (stop-hook.js) on the same 36 inputs, each in a fresh folder, and compares exit code, stdout,
// stderr, the state file afterwards and what is left in `.claude/`. Needs bash, jq and perl, so it is
// not a CI suite (no `.test.js` name); stop-hook.test.js is. Result on 2026-12-22 (Linux, bash 5,
// jq 1.7): 29 identical; 7 differ, as expected and only in the fields EXPECTED names: two error
// texts (Node's JSON parser words its errors differently from jq's), the four missing-field cases
// (a whole CRLF file reads as one)
// (Mako says why on stderr; upstream is silent) and `max_iterations: 0` (upstream loops without a
// cap; the port stops and removes the file). Exits 1 on any other difference.
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const UP = process.argv[2], PORT = path.join(__dirname, '..', 'app', 'goal-loop', 'stop-hook.js');
if (!UP) { console.error('Usage: node scripts/goal-loop-upstream-diff.js <upstream stop-hook.sh>'); process.exit(2); }
// The fields each expected case may differ in; any other difference, or one of these coming out
// identical, fails the run.
const EXPECTED = {
  'bad hook json': ['stderr'], 'broken assistant': ['stderr'],
  'missing iteration': ['stderr'], 'missing max': ['stderr'], 'missing promise': ['stderr'], crlf: ['stderr'],
  'max 0 (Mako differs)': ['stdout', 'stderr', 'file', 'left'],
};
const st = (o = {}) => ['---','active: true','iteration: ' + (o.i ?? '1'),'session_id: ' + (o.s ?? ''),'max_iterations: ' + (o.m ?? '5'),
  'completion_promise: ' + (o.p ?? '"ALL TESTS PASS"'),'started_at: "2026-12-22T22:00:00Z"','---','',(o.prompt ?? 'Make the tests pass.'),''].join('\n');
const tl = (texts, role='assistant') => JSON.stringify({type:role,message:{role,content:texts.map(t=>({type:'text',text:t}))}});
const tool = JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'tool_use',name:'Bash',input:{}}]}});
const cases = {
  'no state': { state: null },
  'missing iteration': { state: st().replace('iteration: 1\n','') },
  'missing max': { state: st().replace(/max_iterations: 5\n/,'') },
  'missing promise': { state: st().replace(/completion_promise: .*\n/,'') },
  'other session': { state: st({s:'sess-x'}) },
  'same session': { state: st({s:'sess-1'}) },
  'bad hook json': { state: st(), input: '{nope' },
  'iteration x': { state: st({i:'x'}) },
  'iteration -1': { state: st({i:'-1'}) },
  'max ten': { state: st({m:'ten'}) },
  'max empty': { state: st({m:''}) },
  'crlf': { state: st().replace(/\n/g,'\r\n') },
  'at cap': { state: st({i:'5'}) },
  'past cap': { state: st({i:'9'}) },
  'no transcript': { state: st(), transcript: null },
  'no transcript_path': { state: st(), input: JSON.stringify({session_id:'sess-1'}) },
  'no assistant': { state: st(), transcript: [tl(['hi'],'user')] },
  'broken assistant': { state: st(), transcript: ['{"role":"assistant" broken'] },
  'promise': { state: st(), transcript: [tl(['Done. <promise>ALL TESTS PASS</promise>'])] },
  'promise ws': { state: st(), transcript: [tl(['<promise>\n  ALL   TESTS\n PASS </promise> and <promise>other</promise>'])] },
  'wrong promise': { state: st(), transcript: [tl(['<promise>ALL TESTS PASS?</promise>'])] },
  'earlier promise': { state: st(), transcript: [tl(['<promise>ALL TESTS PASS</promise>']), tl(['Still.'])] },
  'tool after': { state: st(), transcript: [tl(['<promise>ALL TESTS PASS</promise>']), tool] },
  'bare promise': { state: st(), transcript: [tl(['  ALL TESTS PASS\n'])] },
  'all tools': { state: st(), transcript: [tool] },
  'no promise set': { state: st({p:'null'}), transcript: [tl(['<promise>null</promise>'])] },
  'unquoted promise': { state: st({p:'ALL TESTS PASS'}), transcript: [tl(['<promise>ALL TESTS PASS</promise>'])] },
  'nbsp': { state: st({p:'"x y"'}), transcript: [tl(['<promise>x\u00a0y</promise>'])] },
  'continue': { state: st({i:'2', prompt:'Fix the build.\n\nThen test.'}) },
  'no prompt': { state: st({prompt:''}) },
  'dash prompt': { state: st({prompt:'one\n---\ntwo'}) },
  'iter prompt': { state: st({prompt:'one\niteration: keep me'}) },
  'dash iter prompt': { state: st({prompt:'one\n---\niteration: 7'}) },
  'max 0 (Mako differs)': { state: st({m:'0'}) },
  'quotes in prompt': { state: st({prompt:'say "hi" and \\n \\t $HOME `x`'}) },
  'unicode text': { state: st(), transcript: [tl(['caf\u00e9 \u{1F600} <promise>ALL TESTS PASS</promise>'])] },
};
let same = 0, diff = 0;
const seenSame = new Set();
const diffKeys = {};
function run(cmd, args, c) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gdiff-'));
  if (c.state !== null) { fs.mkdirSync(path.join(cwd,'.claude')); fs.writeFileSync(path.join(cwd,'.claude/ralph-loop.local.md'), c.state); }
  const tp = path.join(cwd,'t.jsonl');
  const tr = c.transcript === undefined ? [tl(['Working.'])] : c.transcript;
  if (tr !== null) fs.writeFileSync(tp, tr.join('\n') + '\n');
  const input = c.input ?? JSON.stringify({session_id:'sess-1', transcript_path: tp});
  const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf8' });
  const sf = path.join(cwd,'.claude/ralph-loop.local.md');
  const file = fs.existsSync(sf) ? fs.readFileSync(sf,'utf8') : '<none>';
  const left = fs.existsSync(path.join(cwd,'.claude')) ? fs.readdirSync(path.join(cwd,'.claude')).join(',') : '';
  const norm = (s) => s.split(cwd).join('<cwd>');
  const out = { status: r.status, stdout: norm(r.stdout), stderr: norm(r.stderr), file, left };
  fs.rmSync(cwd, { recursive: true, force: true });
  return out;
}
for (const [name, c] of Object.entries(cases)) {
  const a = run('bash', [UP], c), b = run(process.execPath, [PORT], c);
  const keys = ['status','stdout','stderr','file','left'].filter(k => a[k] !== b[k]);
  diffKeys[name] = keys;
  if (!keys.length) { same++; seenSame.add(name); console.log('SAME  ' + name); }
  else { diff++; console.log('DIFF  ' + name + ' :: ' + keys.join(',')); for (const k of keys) console.log('   bash ' + k + ': ' + JSON.stringify(a[k]).slice(0,300) + '\n   node ' + k + ': ' + JSON.stringify(b[k]).slice(0,300)); }
}
console.log(same + ' same, ' + diff + ' differ');
const unexpected = Object.keys(cases).filter((n) => {
  const allowed = EXPECTED[n];
  if (!allowed) return !seenSame.has(n);
  return seenSame.has(n) || diffKeys[n].some((k) => !allowed.includes(k));
});
if (unexpected.length) { console.error('Unexpected differences: ' + unexpected.join(', ')); process.exit(1); }
