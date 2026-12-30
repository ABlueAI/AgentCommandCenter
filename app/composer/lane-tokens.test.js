'use strict';
// Run: node app/composer/lane-tokens.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): a lane's tokens from Claude Code's session record.
// Real files on disk, in the shape Claude Code 2.1.358 writes (fields copied from a real record, every
// word made up). A record that can't be read whole gives a reason and no number, never 0.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLaneTokens, REASONS } = require('./lane-tokens');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + (got === undefined ? '' : ' | got ' + JSON.stringify(got)) + '\n'); failed++; }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-tokens-'));
const SID = '183a2c66-5b56-49eb-a312-f13d2376b35d';
const OTHER = '283a2c66-5b56-49eb-a312-f13d2376b35d';
let n = 0;

const usage = (i, w, o, r) => ({ input_tokens: i, cache_creation_input_tokens: w, cache_read_input_tokens: r, output_tokens: o,
  output_tokens_details: { thinking_tokens: 1 }, service_tier: 'standard', cache_creation: { ephemeral_1h_input_tokens: w, ephemeral_5m_input_tokens: 0 } });
const reply = (id, u, o) => ({ parentUuid: null, isSidechain: false, type: 'assistant', requestId: `req_${id}`, sessionId: SID, version: '2.1.358',
  message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'made up' }], usage: u }, ...o });
const user = (text) => ({ type: 'user', sessionId: SID, message: { role: 'user', content: text } });
const lines = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

// files: { 'folder/name': text }, below a fresh projects folder.
function projects(files) {
  const dir = path.join(root, `case-${++n}`, 'projects');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const p = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return dir;
}
const read = (dir, o) => createLaneTokens({ projectsDir: dir, ...o }).read(SID);
const MAIN = `C--work-lane-1/${SID}.jsonl`;
const AGENTS = `C--work-lane-1/${SID}/subagents`;
const one = (text, o) => read(projects({ [MAIN]: text }), o);

(async () => {
  process.stdout.write('What is counted\n');
  {
    const r = await one(lines(user('go'), { type: 'last-prompt', x: 1 }, reply('msg_1', usage(2, 100, 30, 5000)), reply('msg_2', usage(3, 10, 5, 6000))));
    assert(r.ok && r.tokens === 150 && r.cached === 11000, 'new input, cache writes and output are added up; cache reads are kept apart', r);
    const twice = await one(lines(reply('msg_1', usage(2, 100, 1, 50)), reply('msg_1', usage(2, 100, 30, 50)), reply('msg_1', usage(2, 100, 30, 50))));
    assert(twice.ok && twice.tokens === 132 && twice.cached === 50, 'a reply written as several lines counts once, at its largest', twice);
    const quoted = await one(lines(user(JSON.stringify(reply('msg_9', usage(9, 9, 9, 9)))), reply('msg_1', usage(1, 0, 1, 0))));
    assert(quoted.ok && quoted.tokens === 2, 'a reply quoted inside a message is text, not a reply', quoted);
    const noCache = await one(lines(reply('msg_1', { input_tokens: 4, output_tokens: 6 }), reply('msg_2', { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: null, cache_read_input_tokens: null })));
    assert(noCache.ok && noCache.tokens === 12 && noCache.cached === 0, 'cache counts may be absent', noCache);
    const notice = await one(lines(reply('msg_1', usage(1, 1, 1, 1)), { type: 'assistant', message: { id: 'x', model: '<synthetic>', usage: {} } }));
    assert(notice.ok && notice.tokens === 3, 'Claude Code\'s own notice is no reply', notice);
    const open = await one(lines(reply('msg_1', usage(1, 1, 1, 1))) + JSON.stringify(reply('msg_2', usage(2, 2, 2, 2))));
    assert(open.ok && open.tokens === 9, 'a whole last line without a line end counts', open);
    const crlf = await one(lines(reply('msg_1', usage(1, 1, 1, 1)), user('x')).replace(/\n/g, '\r\n'));
    assert(crlf.ok && crlf.tokens === 3, 'Windows line ends are read', crlf);
  }

  process.stdout.write('\nSubagents, and the session\'s own files only\n');
  {
    const agent = lines(reply('msg_a', usage(10, 10, 10, 10), { isSidechain: true }), reply('msg_1', usage(1, 1, 1, 1)));
    const r = await read(projects({
      [MAIN]: lines(reply('msg_1', usage(1, 1, 1, 1))),
      [`${AGENTS}/agent-a1.jsonl`]: agent,
      [`${AGENTS}/workflows/wf_1/agent-b2.jsonl`]: lines(reply('msg_b', usage(100, 0, 0, 0))),
      [`${AGENTS}/agent-a1.meta.json`]: '{"not":"counted"}',
      [`${AGENTS}/notes.jsonl`]: 'not a record',
      [`C--work-lane-1/${SID}/tool-results/x.txt`]: 'x',
      [`C--work-lane-1/${OTHER}.jsonl`]: lines(reply('msg_o', usage(5000, 0, 0, 0))),
      [`C--work-lane-1/${OTHER}/subagents/agent-c3.jsonl`]: lines(reply('msg_c', usage(5000, 0, 0, 0))),
    }));
    assert(r.ok && r.tokens === 133 && r.cached === 11, 'subagents count, a reply copied into one counts once, another session does not count', r);
    const two = await read(projects({ [MAIN]: lines(reply('msg_1', usage(1, 0, 0, 0))), [`C--other/${SID}.jsonl`]: lines(reply('msg_1', usage(1, 0, 0, 0)), reply('msg_2', usage(5, 0, 0, 0))) }));
    assert(two.ok && two.tokens === 6, 'a session kept in two folders is added up without counting a reply twice', two);
    const dir = projects({ [MAIN]: lines(reply('msg_1', usage(1, 0, 0, 0))), 'elsewhere/agent-z.jsonl': lines(reply('msg_z', usage(900, 0, 0, 0))) });
    fs.mkdirSync(path.join(dir, 'C--work-lane-1', SID));
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, ...AGENTS.split('/')), 'junction');
    const linked = await read(dir);
    assert(linked.ok && linked.tokens === 1, 'a linked folder is not followed', linked);
  }

  process.stdout.write('\nNo number unless the whole record was read\n');
  {
    const good = lines(reply('msg_1', usage(1, 1, 1, 1)));
    const why = async (label, reason, p) => { const r = await p; assert(!r.ok && r.reason === reason && REASONS.includes(reason) && !('tokens' in r) && Object.keys(r).length === 2, `${label}: ${reason}`, r); };
    await why('no projects folder', 'no-record', read(path.join(root, 'missing')));
    await why('no file for the session', 'no-record', read(projects({ [`C--work-lane-1/${OTHER}.jsonl`]: good })));
    await why('no reply yet', 'no-usage', one(lines(user('go'))));
    await why('only zeros', 'no-usage', one(lines(reply('msg_1', usage(0, 0, 0, 0)))));
    await why('an empty file', 'no-usage', one(''));
    await why('a line cut off at the end', 'unreadable-line', one(good + '{"type":"assis'));
    await why('a line cut off in the middle', 'unreadable-line', one('{"type":"assistant","mess' + good));
    await why('a line that is no object', 'unreadable-line', one(good + '7\n'));
    await why('a reply without usage', 'unreadable-usage', one(good + lines(reply('msg_2', undefined))));
    await why('a reply without an id', 'unreadable-usage', one(good + lines(reply(undefined, usage(1, 1, 1, 1)))));
    for (const bad of [-1, 1.5, '12', null, undefined]) await why(`output_tokens ${JSON.stringify(bad)}`, 'unreadable-usage', one(good + lines(reply('msg_2', { ...usage(1, 1, 1, 1), output_tokens: bad }))));
    await why('a sum past a safe number', 'unreadable-usage', one(lines(reply('msg_1', usage(Number.MAX_SAFE_INTEGER, 0, 0, 0)), reply('msg_2', usage(9, 0, 0, 0)))));
    await why('a damaged subagent record', 'unreadable-line', read(projects({ [MAIN]: good, [`${AGENTS}/agent-a.jsonl`]: '{"typ' })));
    await why('too many bytes', 'too-large', one(good, { limits: { bytes: 10 } }));
    await why('one line too long', 'too-large', one(lines(user('x'.repeat(3 * 1024 * 1024))), { limits: { lineBytes: 1024 * 1024 } }));
    await why('too many files', 'too-many-files', read(projects({ [MAIN]: good, [`${AGENTS}/agent-a.jsonl`]: good }), { limits: { files: 1 } }));
    await why('folders too deep', 'too-many-files', read(projects({ [MAIN]: good, [`${AGENTS}/a/b/c/d/agent-a.jsonl`]: good })));
    let t = 0;
    await why('too slow', 'too-slow', one(good, { now: () => (t += 2000) }));
    const denied = { promises: { ...fs.promises, open: async () => { throw Object.assign(new Error('C:\\secret\\path'), { code: 'EACCES' }); } } };
    await why('a file that can\'t be opened (its message stays inside)', 'unreadable', one(good, { fs: denied }));
    for (const bad of [null, '', '..', `${SID}/..`, SID.toUpperCase(), 7]) await why(`session id ${JSON.stringify(bad)}`, 'bad-session-id', createLaneTokens({ projectsDir: root }).read(bad));
    for (const bad of [undefined, '', 'relative/projects']) { let e = null; try { createLaneTokens({ projectsDir: bad }); } catch (x) { e = x; } assert(e instanceof TypeError, `projectsDir ${JSON.stringify(bad)} is refused`); }
  }

  process.stdout.write('\nReal size\n');
  {
    // 40 MB in lines that cross the read's 1 MB pieces, with a character that takes several bytes.
    const rows = [];
    for (let i = 0; i < 400; i++) rows.push(user('é🦈'.repeat(16000 + i)), reply(`msg_${i}`, usage(1, 2, 3, 4)));
    const dir = projects({ [MAIN]: lines(...rows) });
    const size = fs.statSync(path.join(dir, ...MAIN.split('/'))).size;
    const t0 = performance.now();
    const r = await read(dir, { limits: { ms: 60000 } });
    const ms = Math.round(performance.now() - t0);
    assert(r.ok && r.tokens === 2400 && r.cached === 1600, `${Math.round(size / 1e6)} MB is read whole (${ms} ms here)`, r);
  }

  process.stdout.write('\nPlugged in\n');
  {
    const src = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
    const main = src('../main.js');
    assert(/createLaneTokens\(\{ projectsDir: [^\n]+\}\)\.read\(sessionId\)/.test(main) && /const composerApp = createComposerApp\(\{[\s\S]{0,3000}?\n {2}laneTokens,\n/.test(main), 'main.js hands the reader to the Composer');
    assert(/laneTokens: d\.laneTokens,/.test(src('composer-app.js')) && /adapterDeps\.laneTokens = d\.laneTokens/.test(src('composer-core.js')), 'and it is passed on to the Claude adapter');
  }

  fs.rmSync(root, { recursive: true, force: true });
  process.stdout.write(`\nlane-tokens: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})();
