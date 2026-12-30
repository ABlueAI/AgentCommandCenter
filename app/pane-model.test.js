'use strict';
// Run: node app/pane-model.test.js
// S18: the model of each Claude pane, read from real files in the shape of Claude Code's own records.
const fs = require('fs');
const os = require('os');
const path = require('path');
const fsp = require('fs/promises');
const { createPaneModels, claudeProjectsDirs, modelLabel, FIRST_TAIL, MAX_READ, SEARCH_EVERY_MS } = require('./pane-model');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pane-model-'));
const A = '11111111-2222-4333-8444-555555555555';
const B = '99999999-2222-4333-8444-555555555555';
const reply = (model, effort, extra) => `${JSON.stringify({ type: 'assistant', isSidechain: false, message: { id: 'm', role: 'assistant', model, content: [{ type: 'text', text: 'SECRET WORDS é' }] }, effort, ...(extra || {}) })}\n`;
const tool = (n) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: `"assistant" ${'x'.repeat(n)}` } })}\n`;

(async () => {
  const projectsDir = path.join(root, 'projects');
  const file = path.join(projectsDir, 'D--Workspace-Repo', `${A}.jsonl`);
  let clock = 1000;
  let panes = [['pty1', A]];
  let trusted = true;
  let fault = null;
  let faultAt = null; // a folder whose lookups fail, instead of the pane's own file
  const logs = [];
  const reads = [];
  const spy = { ...fsp,
    stat: (p) => (fault && (faultAt ? p.startsWith(faultAt) : p === file) ? Promise.reject(Object.assign(new Error(`no ${p}`), { code: fault })) : fsp.stat(p)),
    open: async (p, m) => { const fh = await fsp.open(p, m); return { read: (b, o, l, at) => { reads.push(l); return fh.read(b, o, l, at); }, close: () => fh.close() }; },
  };
  const models = createPaneModels({ projectsDirs: [path.join(root, 'none'), projectsDir], panes: () => panes, assessSender: () => (trusted ? { ok: true } : { ok: false, reason: 'not-main-frame' }), logRefusal: (l) => logs.push(l), now: () => clock, fsp: spy });
  const read = async () => (await models.handleRead({})).panes;

  process.stdout.write('\nnames\n');
  eq(['claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-fable-5-2', 'claude-opus-5-6[1m]', 'claude-sonnet-5', 'claude-3-5-sonnet-20241022'].map(modelLabel),
    ['Opus 5.6', 'Haiku 4.5', 'Fable 5.2', 'Opus 5.6', 'Sonnet 5', '3-5-sonnet'], 'short names');
  eq(['<synthetic>', '', null, 'a b', '<img src=x>', `claude-${'x'.repeat(100)}`].map(modelLabel), ['', '', '', '', '', ''], 'no name is made from anything else');

  process.stdout.write('\nreading\n');
  eq(await read(), {}, "no projects folder yet: the pane is left out, and that is no fault");
  eq(logs, [], 'nothing is logged for it');
  fs.mkdirSync(path.join(projectsDir, 'other'), { recursive: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, tool(10));
  eq(await read(), {}, 'within 15 seconds the folders are not searched again');
  clock += SEARCH_EVERY_MS;
  eq(await read(), {}, 'a record with no reply yet: left out');
  fs.appendFileSync(file, reply('claude-opus-5-6', 'high'));
  eq(await read(), { pty1: { label: 'Opus 5.6', effort: 'high' } }, 'the first reply names the model and effort');
  assert(!JSON.stringify(await read()).includes('SECRET') && !JSON.stringify(await read()).includes(A), 'no word of the conversation and no session id leaves');
  reads.length = 0;
  await read();
  eq(reads.length, 0, 'an unchanged record is not read again');
  fs.appendFileSync(file, reply('claude-haiku-4-5', 'low', { isSidechain: true }) + reply('<synthetic>', 'low') + '{"type":"assistant", broken\n');
  eq((await read()).pty1.label, 'Opus 5.6', "a helper's reply, Claude Code's own notice and a broken line change nothing");
  const next = reply('claude-sonnet-5-6', 'medium');
  fs.appendFileSync(file, next.slice(0, 60));
  eq((await read()).pty1.label, 'Opus 5.6', 'half a line waits');
  fs.appendFileSync(file, next.slice(60));
  eq((await read()).pty1, { label: 'Sonnet 5.6', effort: 'medium' }, 'once whole, the changed model shows');
  fs.appendFileSync(file, reply('claude-sonnet-5-6', 'ultra; rm'));
  eq((await read()).pty1, { label: 'Sonnet 5.6', effort: '' }, 'an effort word not on the list is dropped');

  fs.appendFileSync(file, reply('claude-sonnet-5-6', 'high'));
  reads.length = 0;
  const both = await Promise.all([models.handleRead({}), models.handleRead({})]);
  eq([both[0].panes.pty1.effort, both[1].panes.pty1.effort, reads.length], ['high', 'high', 1], 'two askers at once share one read');
  fs.appendFileSync(file, reply(undefined, 'high'));
  eq((await read()).pty1, { unreadable: true }, 'a reply that names no model (a changed record): unknown, not the old one');
  await read();
  eq(logs, ["[brain] the model of a pane could not be read from Claude Code's session record (unknown-form)"], 'said once in Logs');
  logs.length = 0;
  fs.appendFileSync(file, reply('claude-sonnet-5-6', ''));
  eq((await read()).pty1.label, 'Sonnet 5.6', 'the next readable reply counts again');

  process.stdout.write('\nlarge records\n');
  const big = path.join(projectsDir, 'other', `${B}.jsonl`);
  fs.writeFileSync(big, tool(MAX_READ) + reply('claude-opus-5-6', 'max') + tool(FIRST_TAIL * 2));
  panes = [['pty1', A], ['pty2', B]];
  reads.length = 0;
  eq((await read()).pty2, { label: 'Opus 5.6', effort: 'max' }, 'a reply behind a large tool result is found');
  assert(Math.max(...reads) <= MAX_READ && reads.length === 2, `the end first, then at most 4 MB (${reads})`);
  fs.appendFileSync(big, reply('claude-fable-5-2', 'high'));
  reads.length = 0;
  eq((await read()).pty2.label, 'Fable 5.2', 'the next read');
  assert(reads.length === 1 && reads[0] < 1000, `reads only what is new (${reads})`);
  fs.appendFileSync(big, tool(MAX_READ + 10));
  logs.length = 0;
  eq([(await read()).pty2, (await read()).pty2], [{ unreadable: true }, { unreadable: true }], 'more than 4 MB of other lines, part of it not looked at: unknown, since a reply may be in there');
  eq(logs, ["[brain] the model of a pane could not be read from Claude Code's session record (part-not-read)"], 'said once in Logs');
  fs.appendFileSync(big, reply('claude-sonnet-5-6', 'low'));
  eq((await read()).pty2.label, 'Sonnet 5.6', 'the next reply names it again');
  logs.length = 0;
  fs.writeFileSync(big, reply('claude-opus-5-5', 'high'));
  eq((await read()).pty2.label, 'Opus 5.5', 'a record written anew is read anew');

  process.stdout.write('\nfaults\n');
  fault = 'EBUSY';
  eq((await read()).pty1.label, 'Sonnet 5.6', 'a file Windows holds for a moment keeps what is known');
  await read();
  eq(logs, ["[brain] the model of a pane could not be read from Claude Code's session record (EBUSY)"], 'one Logs line for the run of failures, with no path');
  eq((await read()).pty1, { unreadable: true }, 'after three failures in a row the old name is no longer shown');
  panes = [];
  await read();
  panes = [['pty9', A]];
  clock += SEARCH_EVERY_MS;
  logs.length = 0;
  const seen = [await read(), await read()];
  clock += SEARCH_EVERY_MS;
  seen.push(await read());
  eq(seen, [1, 2, 3].map(() => ({ pty9: { unreadable: true } })), 'never found because the search fails: unreadable each time, between searches too');
  eq(logs.length, 1, 'with one Logs line');
  faultAt = path.join(projectsDir, 'AAA');
  fs.mkdirSync(faultAt);
  clock += SEARCH_EVERY_MS;
  eq((await read()).pty9.label, 'Sonnet 5.6', "another project's folder that can't be read doesn't hide the record");
  panes = [];
  await read();
  panes = [['pty9', A]];
  fault = null;
  clock += SEARCH_EVERY_MS;
  eq((await read()).pty9.label, 'Sonnet 5.6', 'and read once it can be');
  fs.unlinkSync(file);
  eq((await read()).pty9.label, 'Sonnet 5.6', 'a deleted record keeps what is known');
  panes = [['pty1', '..\\..\\secret'], [7, B]];
  eq(await read(), {}, 'a session id or pane id of another shape is never made into a path');
  trusted = false;
  logs.length = 0;
  eq(await models.handleRead({}), { ok: false, reason: 'untrusted-sender' }, 'another page is refused');
  await models.handleRead({});
  eq(logs, ['[brain] REFUSED: pane-models (not-main-frame)'], 'and that is logged once');

  process.stdout.write('\nthe words on the brain tab\n');
  const { modelWords, hoverLine } = require('./renderer/brain-stage');
  eq([{ label: 'Opus 5.6', effort: 'high' }, { label: 'Opus 5.6', effort: '' }, { label: 'Opus 5.6', effort: 'huge' }, { unreadable: true }].map(modelWords),
    ['Opus 5.6 high', 'Opus 5.6', 'Opus 5.6', 'Model unknown (see Logs)'], 'the name, with its effort when known');
  eq([undefined, null, {}, 'Opus', { label: 7 }, { label: '  ' }].map(modelWords), ['', '', '', '', '', ''], 'nothing known: no words');
  const task = { title: 'Fix login', word: 'Needs you', waitingMin: 6, prompt: { question: 'Adapter or port?' } };
  eq(hoverLine({ ...task, model: 'Opus 5.6 high' }), 'Fix login · needs you · waiting 6 min · Opus 5.6 high · asks Adapter or port?', 'the hover line names it before the question');
  eq(hoverLine(task), 'Fix login · needs you · waiting 6 min · asks Adapter or port?', 'and is as before without one');

  process.stdout.write("\nClaude Code's folder\n");
  eq(claudeProjectsDirs({ env: {}, home: path.resolve('/h') }), [path.resolve('/h/.claude/projects')], "Blue's own folder");
  eq(claudeProjectsDirs({ env: { USERPROFILE: path.resolve('/u') }, home: path.resolve('/h') }), [path.resolve('/u/.claude/projects')], 'USERPROFILE first');
  eq(claudeProjectsDirs({ env: { CLAUDE_CONFIG_DIR: path.resolve('/c'), USERPROFILE: path.resolve('/u') }, home: path.resolve('/h') }), [path.resolve('/c/projects'), path.resolve('/u/.claude/projects')], "CLAUDE_CONFIG_DIR, and Blue's own folder for fenced panes");
})().catch((e) => { failed++; process.stderr.write(`  ✗ FAIL: ${e && e.stack}\n`); }).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  process.stdout.write(`\npane-model: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
