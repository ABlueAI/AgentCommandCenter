'use strict';
// Run: node app/composer/app-github.test.js
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): the app's own GitHub calls, against a stand-in GitHub
// on this machine reached with the real fetch. No call leaves the machine.

const http = require('http');
const { createAppGithub, REASONS, API } = require('./app-github');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const REPO = 'ablueai/agentcommandcenter';
const NOW = Date.parse('2026-12-28T13:00:00Z');
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString().replace('.000Z', 'Z');

let nextId = 1;
const event = (min, type = 'IssueCommentEvent', login = 'ABlueAgent', payload = {}) => ({ id: String(nextId++), type, created_at: at(min), actor: { login }, payload });
const push = (min, login = 'ABlueAgent', type = 'push') => ({ timestamp: at(min), activity_type: type, actor: { login } });
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i));

(async () => {
  let answer = () => ({ status: 404 });
  let seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const a = answer(req.url, req);
      res.setHeader('Date', new Date(NOW).toUTCString()); // GitHub's clock, far from this PC's
      if (a.hang) return;
      if (a.breakOff) { res.writeHead(a.status, { 'Content-Length': '500' }); res.write('{"html'); setTimeout(() => res.destroy(), 20); return; }
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...(a.headers || {}) });
      res.end(a.raw !== undefined ? a.raw : JSON.stringify(a.body === undefined ? {} : a.body));
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const local = `http://127.0.0.1:${server.address().port}`;
  const asked = [];
  const make = (over = {}) => createAppGithub({
    token: () => TOKEN,
    repos: () => [REPO],
    fetchImpl: (url, o) => { asked.push(url); return fetch(url.replace(API, local), o); },
    ...over,
  });
  const caught = async (p) => { try { await p; return {}; } catch (e) { return e; } };
  const lists = (activity, ...pages) => (url) => {
    if (url.includes('/activity?')) return { status: 200, body: activity };
    const n = Number(/[?&]page=(\d+)/.exec(url)[1]);
    return pages[n - 1] ? { status: 200, body: pages[n - 1] } : { status: 422, body: { message: 'pagination is limited' } };
  };
  const count = async (...a) => { seen = []; answer = lists(...a); return make().countWrites(); };

  console.log('--- whose token it is ---');
  answer = (url) => (url === '/user' ? { status: 200, body: { login: 'ABlueAgent' } } : { status: 404 });
  eq(await make().login(), 'ABlueAgent', 'the login is GitHub\'s answer');
  eq(seen[0].headers.authorization, `Bearer ${TOKEN}`, 'the token goes as a bearer header');
  answer = () => ({ status: 200, body: {} });
  eq((await caught(make().login())).code, 'bad_answer', 'an answer without a login is refused');
  answer = () => ({ status: 200, raw: '<html>' });
  eq((await caught(make().login())).code, 'bad_answer', 'an answer that is not JSON is refused');

  console.log('--- the token ---');
  for (const [name, token] of [['none', () => null], ['of another shape', () => 'gho_1'], ['with a line break', () => `${TOKEN}\n`], ['that cannot be read', () => { throw new Error(`secret ${TOKEN}`); }]]) {
    seen = [];
    const e = await caught(make({ token }).login());
    assert(e.code === 'no_token' && seen.length === 0 && !`${e.message}${e.stack}`.includes(TOKEN), `a token ${name}: no call, and no word of it`);
  }
  let e = await caught(make({ fetchImpl: async (u, o) => { throw new TypeError(`bad header ${o.headers.Authorization}`); } }).login());
  assert(e.code === 'no_answer' && !`${e.message}${e.stack}${e.cause}`.includes(TOKEN), 'fetch\'s own words, which can quote the header, are dropped');
  eq(e.detail, 'unexpected', 'and a fault that isn\'t the network\'s is called unexpected');
  const shut = http.createServer();
  await new Promise((done) => { shut.listen(0, '127.0.0.1', done); });
  const { port } = shut.address();
  await new Promise((done) => { shut.close(done); });
  e = await caught(make({ fetchImpl: (u, o) => fetch(`http://127.0.0.1:${port}/`, o) }).login());
  assert(e.code === 'no_answer' && e.detail === 'ECONNREFUSED', `a refused connection is named (${e.detail})`);
  let n = 0;
  answer = () => ({ status: 200, body: { login: 'ABlueAgent' } });
  const again = make({ token: () => { n += 1; return TOKEN; } });
  await again.login(); await again.login();
  eq(n, 2, 'the token is read again for each call, so a cleared one stops at once');

  console.log('--- the hour\'s writes ---');
  eq(await count([push(5), push(20, 'ABlueAgent', 'branch_creation'), push(30, 'ABlueAI', 'pr_merge'), push(70)],
    [event(1), event(2, 'PullRequestEvent'), event(3, 'IssueCommentEvent', 'chatgpt-codex-connector[bot]'), event(4, 'IssueCommentEvent', 'mako-agents[bot]'), event(61)]),
  { count: 5, pushes: 2, complete: true, short: [] }, 'both agent logins count, others and older ones do not');
  // An hour back is reached by ten old events in a row, never by one.
  const old10 = (from = 61) => times(10, (i) => event(from + i));
  // The real shape of 2026-12-28: old pushes among the newest events.
  const oldPush = () => event(1080, 'PushEvent');
  const oldBranch = () => event(1700, 'CreateEvent', 'ABlueAgent', { ref_type: 'branch' });
  eq(await count([push(70)], [...times(98, () => event(10)), oldPush(), oldBranch()], [event(20), event(62)]),
    { count: 99, pushes: 0, complete: true, short: [] }, 'a day-old push on page one does not end the count: page two is read');
  eq(seen.map((x) => x.url), ['activity?time_period=day&per_page=100', 'events?per_page=100&page=1', 'events?per_page=100&page=2'].map((x) => `/repos/${REPO}/${x}`), 'the exact pages asked for');
  const oldTag = () => event(1080, 'CreateEvent', 'ABlueAgent', { ref_type: 'tag' });
  eq((await count([push(70)], [...times(99, () => event(10)), oldTag()], [event(20), event(62)])).count, 100, 'nor does a day-old tag at the end of page one');
  eq((await count([push(70)], [...times(50, () => event(10)), event(61), ...times(49, () => event(11))], [event(20), event(62)])).count, 100, 'nor one old event in the middle of it');
  eq(await count([...times(99, () => push(5)), push(70)], [event(61)]), { count: 99, pushes: 99, complete: true, short: [] }, 'a full page of pushes that reaches an hour back is whole');
  eq(await count([push(5), push(70)], [event(4, 'PushEvent'), event(5, 'CreateEvent', 'ABlueAgent', { ref_type: 'branch' }), event(6, 'CreateEvent', 'ABlueAgent', { ref_type: 'tag' }), event(61)]),
    { count: 2, pushes: 1, complete: true, short: [] }, 'a push in both listings counts once; a new tag still counts');
  // The other shape of that day: a label or a closed PR up to 27 minutes out of place.
  const label = (min) => event(min, 'IssuesEvent', 'ABlueAgent', { action: 'labeled' });
  eq(await count([push(70)], [...times(99, () => event(10)), label(61)], [...times(16, () => event(55)), ...old10()]),
    { count: 115, pushes: 0, complete: true, short: [] }, 'a label out of place at the end of page one does not end the count: the 16 writes on page two are in it');
  eq((await count([push(70)], [...times(91, () => event(10)), ...times(9, () => label(61))], [...times(16, () => event(55)), ...old10()])).count, 107, 'nor do nine in a row');
  eq(await count([push(70)], [...times(90, () => event(10)), ...old10()], [event(20)]), { count: 90, pushes: 0, complete: true, short: [] }, 'ten in a row do');
  eq(await count([push(70)], [...times(95, () => event(10)), ...times(5, () => event(61))], [...times(5, () => event(62)), ...times(95, () => event(20))], old10()),
    { count: 190, pushes: 0, complete: true, short: [] }, 'a run that a newer event breaks starts again, also over two pages');
  eq((await count([push(70)], [...times(95, () => event(10)), ...times(5, () => event(61))], [...times(5, () => event(62)), ...times(95, oldPush)], [event(20)])).count, 95, 'a run goes on over two pages, and old pushes in between neither add to it nor break it');
  const five = times(5, (i) => event(61 + i));
  eq((await count([push(70)], [...times(95, () => event(10)), ...five], [...five, ...times(95, oldPush)], [event(20)])).count, 96, 'the same five old events seen on two pages are five, not ten');
  eq((await count([push(70)], times(100, () => event(1)), times(100, () => event(2)), [...times(91, () => event(3)), ...times(9, () => event(61))])).complete, false, 'nine old events at the end of the last page GitHub gives: not complete');
  eq((await count([push(70)], times(100, () => event(1)), times(100, () => event(2)), [...times(90, () => event(3)), ...old10()])).complete, true, 'ten there: complete');
  const shared = event(10);
  eq(await count([push(70)], [...times(99, () => event(10)), shared], [shared, event(61)]),
    { count: 100, pushes: 0, complete: true, short: [] }, 'an event that moved to the next page counts once');
  eq(await count([push(70)], times(100, () => event(1)), times(100, () => event(2)), times(100, () => event(3))),
    { count: 300, pushes: 0, complete: false, short: [`${REPO} events`] }, 'three full pages inside the hour: not complete');
  eq(seen.length, 4, 'and the fourth page, which GitHub refuses, is not asked for');
  eq((await count([], [event(1), event(2)])).complete, false, 'events that run out before an hour back: not complete');
  eq((await count([], [event(1), oldPush()])).complete, true, 'a short listing, read whole, that holds an old push does reach back');
  answer = (url) => (url.includes('/activity?') ? { status: 200, body: [push(5)], headers: { Link: '<https://api.github.com/x>; rel="next"' } } : { status: 200, body: [event(61)] });
  eq((await make().countWrites()).short, [`${REPO} activity`], 'a short page that says another follows is not the whole listing');
  eq((await count([], times(100, () => event(1)), times(100, () => event(2)), [event(3), oldPush()])).complete, false, 'a short third page, where GitHub\'s cap may have ended the listing: an old push proves nothing');
  answer = (url) => (url.includes('/activity?') ? { status: 200, body: [] } : { status: 200, body: /[?&]page=1$/.test(url) ? [event(1), oldPush()] : [event(20), event(61)], headers: /[?&]page=1$/.test(url) ? { Link: '<https://api.github.com/x>; rel="next"' } : {} });
  eq(await make().countWrites(), { count: 2, pushes: 0, complete: true, short: [] }, 'a short page of events that says another follows is read on');
  eq((await count([], [])).complete, false, 'no events at all: not complete');
  eq(await count(times(100, () => push(5, 'ABlueAI')), [event(61)]), { count: 0, pushes: 0, complete: false, short: [`${REPO} activity`] }, 'a full page of pushes inside the hour: not complete');
  eq(await count([push(5)], [event(61)]), { count: 1, pushes: 1, complete: true, short: [] }, 'a day with one push is a whole listing');
  answer = (url) => lists([push(5), push(70)], [event(2), event(url.includes('/quiet/') ? 3 : 61)])(url);
  eq(await make({ repos: () => [REPO, 'ABlueAI/AgentCommandCenter', 'ablueai/other'] }).countWrites(), { count: 4, pushes: 2, complete: true, short: [] }, 'every repository is counted, the same one in other letters once');
  eq((await make({ repos: () => [REPO, 'quiet/one'] }).countWrites()).short, ['quiet/one events'], 'one repository that is not complete is named, and makes the whole count so');

  console.log('--- a count that can\'t be made is never a number ---');
  for (const [name, repos] of [['none', () => []], ['no list', () => null], ['a path in a name', () => ['a/../..']], ['a name of dots', () => ['a/..']], ['a query in a name', () => ['a/b?x=1']], ['a fault', () => { throw new Error('x'); }]]) {
    eq((await caught(make({ repos }).countWrites())).code, 'bad_repos', `repositories: ${name}`);
  }
  const bad = [['an event with no time', { ...event(1), created_at: 'soon' }], ['an event with no actor', { ...event(1), actor: null }], ['an event with no id', { ...event(1), id: undefined }], ['an empty entry', null]];
  eq((await count([{ ...push(300), actor: null }], [event(61)])).complete, true, 'an old entry with no actor stops nothing');
  for (const [name, x] of bad) eq((await caught(count([], [x, event(61)]))).code, 'bad_answer', name);
  eq((await caught(count([{ activity_type: 'push', actor: { login: 'ABlueAgent' } }], [event(61)]))).code, 'bad_answer', 'a push with no time');
  eq((await caught(count({ no: 'list' }, [event(61)]))).code, 'bad_answer', 'an answer that is no list');

  console.log('--- a refusal reaches the gate whole ---');
  answer = () => ({ status: 403, headers: { 'Retry-After': '60' }, body: { message: 'You have exceeded a secondary rate limit.' } });
  for (const [name, f] of [['login', () => make().login()], ['countWrites', () => make().countWrites()]]) {
    e = await caught(f());
    assert(e.status === 403 && e.headers.get('retry-after') === '60' && /secondary rate limit/.test(e.message), `${name} throws GitHub's status, headers and message`);
  }
  seen = [];
  answer = (url) => (url.includes('/events') ? { status: 429 } : { status: 200, body: [] });
  e = await caught(make({ repos: () => [REPO, 'a/b'] }).countWrites());
  assert(e.status === 429 && seen.length === 2 && e.where === `${REPO} events`, 'the first refusal ends the count, and says where: no further call');

  console.log('--- a comment ---');
  const c = { repo: 'ABlueAI/AgentCommandCenter', number: 12, body: 'Tests pass.\n"ü" 🦈' };
  seen = [];
  answer = () => ({ status: 201, body: { html_url: 'https://github.com/ABlueAI/AgentCommandCenter/pull/12#issuecomment-1' } });
  let r = await make().send(c);
  assert(r.status === 201 && r.url.endsWith('#issuecomment-1'), 'the answer carries the status and the link');
  assert(seen.length === 1 && seen[0].method === 'POST' && seen[0].url === '/repos/ABlueAI/AgentCommandCenter/issues/12/comments', 'one POST, to that PR');
  eq(JSON.parse(seen[0].body), { body: c.body }, 'the text goes as it was given');
  for (const [status, message] of [[403, 'Resource not accessible'], [404, 'Not Found'], [422, 'Validation Failed'], [500, 'Server Error']]) {
    seen = [];
    answer = () => ({ status, body: { message } });
    r = await make().send(c);
    assert(r.status === status && r.message === message && r.url === null && seen.length === 1, `HTTP ${status} is handed back, and nothing is sent again`);
  }
  seen = [];
  answer = () => ({ status: 403, headers: { 'Retry-After': '60' }, body: { message: 'secondary rate limit' } });
  r = await make().send(c);
  assert(r.headers.get('retry-after') === '60' && r.message === 'secondary rate limit' && seen.length === 1, 'a rate limit on the comment itself comes back with its headers');
  seen = [];
  answer = (url) => (url === '/elsewhere' ? { status: 201, body: {} } : { status: 307, headers: { Location: '/elsewhere' } });
  r = await make().send(c);
  assert(r.status === 307 && seen.length === 1, 'a redirect is not followed');
  answer = () => ({ breakOff: true, status: 201 });
  r = await make().send(c);
  assert(r.status === 201 && r.url === null, 'a 201 whose text breaks off is still a comment that was posted');
  answer = () => ({ hang: true });
  e = await caught(make({ callMs: 100 }).send(c));
  assert(e.code === 'no_answer' && e.detail === 'timeout' && e.status === undefined, 'no answer in time: thrown without a status, so the outcome counts as unknown');
  seen = [];
  for (const [name, x] of [['a repository that is a path', { repo: '../user' }], ['a name of dots', { repo: 'a/..' }], ['a repository Mako doesn\'t count', { repo: 'other/one' }], ['no number', { number: undefined }], ['number 0', { number: 0 }], ['a number as text', { number: '12' }], ['an empty text', { body: ' \n' }]]) {
    eq((await caught(make().send({ ...c, ...x }))).code, 'bad_target', name);
  }
  eq((await caught(make().send())).code, 'bad_target', 'nothing at all');
  eq(seen.length, 0, 'and none of those reached GitHub');

  console.log('--- set-up ---');
  for (const missing of ['token', 'repos', 'fetchImpl']) {
    let threw = false;
    try { make({ [missing]: undefined }); } catch { threw = true; }
    assert(threw, `it is not built without ${missing}`);
  }
  let threw = false;
  try { make({ callMs: '100' }); } catch { threw = true; }
  assert(threw, 'nor with a time limit that is no number');
  assert(Object.values(REASONS).every((x) => x.length > 10), 'every refusal has its words');

  assert(asked.length > 40 && asked.every((u) => u.startsWith('https://api.github.com/')), 'every call of this file was addressed to api.github.com');

  server.closeAllConnections();
  await new Promise((done) => { server.close(done); });
  console.log(`\ncomposer-app-github: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exit(1); });
