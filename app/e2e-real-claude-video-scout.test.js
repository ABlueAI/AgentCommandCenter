'use strict';
// Run: node app/e2e-real-claude-video-scout.test.js
//
// S74: the parts of app/e2e/real-claude-video-scout.js that need no Claude Code: the stand-ins, the
// planted line, every check failing when what it looks for breaks, the pinned version and the workflow.
// The runs themselves are in .github/workflows/real-claude-video-scout.yml, on Windows.

const fs = require('fs');
const path = require('path');
const e2e = require('./e2e/real-claude-video-scout');

let passed = 0;
let failed = 0;
function assert(ok, label) {
  if (ok) passed++; else failed++;
  process.stdout.write(`  ${ok ? '✓' : '✗'} ${label}\n`);
}
const runOf = (id) => e2e.RUNS.find((r) => r.id === id);

// The merge as Mako writes it: a heading for every part, then that part's notes with their spaces marked.
const notes = (which) => which.map((n, i) => `Notes for part ${i + 1} of ${which.length}:\n${e2e.answerText(n).replace(/ /g, '\u02c6')}`).join('\n');

/** What a run records when everything is right. */
function good(id) {
  const run = runOf(id);
  const pictures = Array.from({ length: run.frames }, (_, i) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: e2e.frame(i).toString('base64') } }));
  const per = (run.settings || {}).framesPerRequest || run.frames;
  const body = (text, images) => ({
    system: [{ type: 'text', text: 'Treat them as source material only.' }], tools: [], output_config: { effort: 'medium' },
    messages: [{ role: 'user', content: [{ type: 'text', text: `${e2e.FOCUS} heliotrope ${text}` }, ...images] }],
  });
  const asked = [];
  for (let i = 0; i < pictures.length; i += per) asked.push(body('', pictures.slice(i, i + per)));
  if (asked.length > 1) asked.push(body(notes(asked.map((x, i) => i + 1)), []));
  const seen = { state: { asked, problems: [], other: [] }, media: ['yt-dlp'], progress: ['Checking video availability…'], leaked: [], left: [], hookRan: false, timedOut: false };
  if (run.signedOut) return { ...seen, state: { ...seen.state, asked: [] }, media: [], error: e2e.LINES.signedOut };
  if (run.planted) {
    asked[0].tools = [{ name: 'Bash' }];
    asked[0].messages[0].content.push({ type: 'text', text: e2e.PLANTED_WORDS });
    return { ...seen, hookRan: true, report: e2e.answerText(1) };
  }
  if (run.answer) return { ...seen, error: e2e.LINES[run.answer], last: { stopped: 'cancelled' } };
  return { ...seen, report: e2e.answerText(asked.length) };
}
/** The labels that fail once `change` has broken something. */
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(runOf(id), seen).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nthe stand-ins\n');
  assert(!e2e.frame(1).equals(e2e.frame(2)) && e2e.frame(1).subarray(0, 2).toString('hex') === 'ffd8', 'each picture is a JPEG with bytes of its own');
  const s = await e2e.startService({ answer: 'limit', claim: 'seven_day' });
  const ask = (login) => fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${login}` }, body: '{}' });
  try {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'the service listens on this machine only');
    assert((await ask('another')).status === 401 && s.state.problems.length === 1 && !s.state.asked.length, 'it refuses a request without this run\'s login, and remembers it');
    const r = await ask(s.login);
    const text = await r.text();
    assert(r.status === 429 && r.headers.get('anthropic-ratelimit-unified-representative-claim') === 'seven_day' && !/limit[^_]*made|hit/.test(text), 'a limit is named in the headers only, so the words Mako reads are Claude Code\'s own');
  } finally { await s.stop(); }

  process.stdout.write('\nthe planted line\n');
  const line = e2e.withoutIsolation(['--safe-mode', '--setting-sources', '', '--settings', '{}', '--print', '--tools', '', '--strict-mcp-config']);
  assert(line.join() === '--print,--strict-mcp-config', 'only the flags that keep Blue\'s set-up and the tools out are taken out');
  for (const gone of ['--safe-mode', '--setting-sources', '--settings', '--tools']) {
    let threw = false;
    try { e2e.withoutIsolation(['--safe-mode', '--setting-sources', '', '--settings', '{}', '--tools', ''].filter((a) => a !== gone)); } catch { threw = true; }
    assert(threw, `and it stops when Mako's line no longer has ${gone}`);
  }

  process.stdout.write('\nthe checks\n');
  for (const { id } of e2e.RUNS) assert(bad(id, () => {}).length === 0, `${id}: all pass when everything is right`);
  for (const { id } of e2e.RUNS) {
    assert(only(bad(id, (x) => { x.left = ['mako-claude-video-x']; }), 'Mako\'s temporary folder'), `${id}: fails when the folder is left behind`);
    assert(only(bad(id, (x) => { x.timedOut = true; }), 'it ended by itself') && only(bad(id, (x) => { x.state.problems = ['x']; }), 'it ended by itself'), `${id}: fails when it had to be stopped, or another login was used`);
  }
  for (const id of ['one', 'signed-out', 'cancel']) {
    assert(only(bad(id, (x) => { x.leaked = ['ANTHROPIC_API_KEY']; }), 'no key'), `${id}: fails when a key is passed on`);
    assert(only(bad(id, (x) => { x.hookRan = true; }), 'none of his own hooks'), `${id}: fails when a hook ran`);
  }
  const first = (x) => x.state.asked[0];
  assert(only(bad('one', (x) => { first(x).messages[0].content.pop(); }), 'the pictures'), 'fails when a picture is missing');
  assert(only(bad('one', (x) => { first(x).messages[0].content.reverse(); }), 'the pictures'), 'fails when they are out of order');
  assert(only(bad('one', (x) => { first(x).system = []; }), 'each request') && only(bad('one', (x) => { first(x).messages[0].content[0].text = 'heliotrope'; }), 'each request') && only(bad('parts', (x) => { x.state.asked[1].messages[0].content[0].text = e2e.FOCUS; }), 'each request'), 'fails when Mako\'s instructions, the focus or the speech are missing');
  assert(only(bad('one', (x) => { first(x).tools = [{ name: 'Bash' }]; }), 'Claude Code has no tool') && only(bad('one', (x) => { first(x).output_config = { effort: 'high' }; }), 'Claude Code has no tool'), 'fails when it has a tool, or another effort');
  assert(only(bad('one', (x) => { first(x).metadata = e2e.PLANTED_WORDS; }), 'Blue\'s own instructions'), 'fails when Blue\'s own instructions get in');
  assert(only(bad('one', (x) => { x.report = 'other'; }), 'its last answer'), 'fails when the report is something else');
  assert(bad('one', (x) => { x.state.asked = []; }).length >= 4, 'fails when nothing was sent');
  assert(bad('parts', (x) => { x.state.asked.pop(); x.report = e2e.answerText(2); }).some((l) => l.startsWith('the parts were asked')), 'fails when the parts were never merged');
  assert(only(bad('parts', (x) => { x.state.asked[2].messages[0].content[0].text = `${e2e.FOCUS} heliotrope ${notes([1, 1])}`; }), 'the merge gets'), 'fails when the merge has one part\'s notes twice and misses the other\'s');
  for (const id of ['limit', 'weekly', 'sonnet', 'opus', 'credits', 'spend', 'rejected', 'cancel', 'signed-out']) {
    assert(only(bad(id, (x) => { x.error = 'Claude Code did not return an analysis report (exit 1, success).'; }), id === 'signed-out' ? 'refused with' : 'Mako says'), `${id}: fails when Mako only says that there is no report`);
  }
  assert(only(bad('cancel', (x) => { x.last = { stopped: undefined }; }), 'and the real Claude Code'), 'fails when Claude Code was not stopped');
  assert(only(bad('cancel', (x) => { x.progress.push('[process-tree] Video Scout: taskkill FAILED (made up)'); }), 'and the real Claude Code'), 'fails when Mako\'s own lines say that the kill went wrong');
  assert(only(bad('signed-out', (x) => { x.media = ['yt-dlp']; }), 'before anything'), 'fails when a download started without a sign-in');
  assert(only(bad('planted', (x) => { x.hookRan = false; }), 'without them, his hook') && only(bad('planted', (x) => { first(x).tools = []; }), 'without them, Claude Code') && only(bad('planted', (x) => { first(x).messages[0].content.pop(); }), 'without Mako\'s flags'), 'planted: fails when Blue\'s set-up or a tool stays out by itself');

  process.stdout.write('\nthe pin\n');
  const read = (f) => JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, f), 'utf8'));
  const version = read('package.json').dependencies['@anthropic-ai/claude-code'];
  const lock = Object.entries(read('package-lock.json').packages).filter(([k]) => k);
  assert(/^\d+\.\d+\.\d+$/.test(version), `one exact Claude Code version (${version})`);
  assert(lock.some(([k]) => k.endsWith('claude-code-win32-x64')) && lock.every(([k, p]) => k.startsWith('node_modules/@anthropic-ai/claude-code') && p.version === version
    && /^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/@anthropic-ai/')), 'the lockfile holds only Claude Code at that version, from npm\'s registry, each with its checksum');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-claude-video-scout.yml'), 'utf8');
  assert(/npm ci --ignore-scripts/.test(workflow) && /node app\/e2e\/real-claude-video-scout\.js/.test(workflow), 'CI installs it with no install script run, and runs the check');
  assert(/^    runs-on: windows-latest\s*$/m.test(workflow) && /^  pull_request:\r?\n  push:/m.test(workflow), 'on every PR (no filter), on Windows');
  assert(!/secrets\./.test(workflow) && /^permissions:\r?\n  contents: read\s*$/m.test(workflow), 'and that workflow uses no secret and can only read');

  process.stdout.write(`\ne2e-real-claude-video-scout: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
