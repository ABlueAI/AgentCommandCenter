'use strict';
// Plain-node test: node agent-remove-fresh.test.js
// Remove's one question to GitHub (issue #817, item 2). The answers below have the fields GitHub's
// "pull requests associated with a commit" answer has; no network is used.
const fs = require('fs');
const path = require('path');
const F = require('./agent-remove-fresh');
let failed = 0;
const assert = (ok, name) => { process.stdout.write(`${ok ? 'ok' : 'FAIL'} - ${name}\n`); if (!ok) failed += 1; };
const same = (a, b, name) => assert(JSON.stringify(a) === JSON.stringify(b), `${name} (got ${JSON.stringify(a)})`);

const SHA = 'a'.repeat(40);
const REPO = { owner: 'ABlueAI', name: 'AgentCommandCenter' };
const pr = (over = {}, head = {}) => Object.assign({
  number: 1036, title: 'A PR', state: 'closed', draft: false, merged_at: '2026-12-28T22:44:42Z',
  head: Object.assign({ ref: 'claude/x', sha: SHA, repo: { full_name: 'ABlueAI/AgentCommandCenter' } }, head),
}, over);
const reply = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k] || null },
  json: async () => { if (body === undefined) throw new Error('not JSON'); return body; }, text: async () => JSON.stringify(body || ''),
});
const asker = (answer, calls = []) => F.createMergedCommitAsker({ fetch: async (url, opts) => { calls.push({ url, opts }); return typeof answer === 'function' ? answer() : answer; }, now: () => 0 });

(async () => {
  const calls = [];
  same(await asker(reply(200, [pr()]), calls).ask(REPO, SHA), { ok: true, merged: true }, 'a merged PR that ends at this commit: merged');
  assert(calls.length === 1 && calls[0].url === `https://api.github.com/repos/ABlueAI/AgentCommandCenter/commits/${SHA}/pulls?per_page=100`
    && !Object.keys(calls[0].opts.headers).some((h) => /authorization/i.test(h)) && calls[0].opts.signal instanceof AbortSignal,
  'one request, about this commit only, with no token and with a time limit');

  const no = { ok: true, merged: false };
  same(await asker(reply(200, [])).ask(REPO, SHA), no, 'no PR: not merged');
  same(await asker(reply(200, [pr({ state: 'open', merged_at: null })])).ask(REPO, SHA), no, 'an open PR: not merged');
  same(await asker(reply(200, [pr({ merged_at: null })])).ask(REPO, SHA), no, 'a PR closed without merging: not merged');
  same(await asker(reply(200, [pr({}, { sha: 'b'.repeat(40) })])).ask(REPO, SHA), no, 'a merged PR that ends at another commit: not taken');
  same(await asker(reply(200, [pr({}, { repo: { full_name: 'someone/AgentCommandCenter' } })])).ask(REPO, SHA), no, 'a fork\'s PR: not taken');
  same(await asker(reply(200, [pr({}, { repo: null })])).ask(REPO, SHA), no, 'a deleted fork\'s PR: not taken');
  same(await asker(reply(200, [null, 7, {}, { head: null }])).ask(REPO, SHA), no, 'entries that are not PRs: not taken');
  same(await asker(reply(422, { message: 'No commit found' })).ask(REPO, SHA), no, 'a commit GitHub does not have: not merged');

  same(await asker(reply(404, {})).ask(REPO, SHA), { ok: false, error: 'http-error' }, 'a repository GitHub won\'t show: no answer');
  same(await asker(reply(403, {}, { 'x-ratelimit-remaining': '0' })).ask(REPO, SHA), { ok: false, error: 'rate-limited' }, 'the hourly limit: no answer');
  same(await asker(reply(200, undefined)).ask(REPO, SHA), { ok: false, error: 'bad-response' }, 'not JSON: no answer');
  same(await asker(() => { throw new Error('offline'); }).ask(REPO, SHA), { ok: false, error: 'network-error' }, 'no network: no answer');
  same(await F.createMergedCommitAsker({}).ask(REPO, SHA), { ok: false, error: 'internal-error' }, 'no fetch: no answer');
  const none = [];
  same(await asker(reply(200, [pr()]), none).ask(null, SHA), { ok: false, error: 'not-github' }, 'not a github.com repository: not asked');
  same(await asker(reply(200, [pr()]), none).ask(REPO, `${SHA}/../x`), { ok: false, error: 'internal-error' }, 'not a commit id: not asked');
  assert(none.length === 0, 'and no request was sent for either');

  let t = 0; const many = [];
  const limited = F.createMergedCommitAsker({ fetch: async () => { many.push(t); return reply(200, []); }, now: () => t });
  for (let i = 0; i < F.ASK_LIMIT; i += 1) await limited.ask(REPO, SHA);
  same(await limited.ask(REPO, SHA), { ok: false, error: 'ask-limit' }, 'past the hour\'s limit: not asked');
  assert(many.length === F.ASK_LIMIT, 'the limit is on requests really sent');
  t = 60 * 60 * 1000;
  same(await limited.ask(REPO, SHA), no, 'an hour later it asks again');

  assert(!/20 minutes/.test(F.askText(no)) && /asked GitHub just now/.test(F.askText(no)), 'an answer says GitHub was asked');
  for (const error of ['rate-limited', 'network-error', 'http-error', 'bad-response', 'not-github', 'origin-unreadable', 'ask-limit']) {
    assert(/20 minutes old/.test(F.askText({ ok: false, error })) && !/an error in Mako/.test(F.askText({ ok: false, error })), `${error} has its own words, and the list's age is said`);
  }
  assert(/an error in Mako/.test(F.askText(undefined)), 'anything else is said to be an error in Mako');

  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(/askMerged: \(sha\) => askMergedCommit\(repo\.dir, sha\),/.test(main), 'main gives Remove this question, for the agent\'s own repository');
  const fn = main.slice(main.indexOf('async function askMergedCommit('), main.indexOf('async function removeRecordedAgentChecked('));
  assert(/env: gitHardening\.gitEnv\(process\.env\)/.test(fn) && /tlog\(`remove-agent: asked GitHub/.test(fn), 'the origin is read with hardened git, and the answer goes to Logs');
  if (failed) { process.stdout.write(`${failed} failed\n`); process.exit(1); }
  process.stdout.write('agent-remove-fresh: all passed\n');
})().catch((e) => { process.stdout.write(`FAIL - ${e && e.stack}\n`); process.exit(1); });
