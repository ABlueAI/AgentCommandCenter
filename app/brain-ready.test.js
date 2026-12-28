'use strict';
// Run: node app/brain-ready.test.js
//
// S18: the brain tab's "Ready to merge" list (brain-ready.js). Fixture GitHub answers only; nothing
// here reaches the network.

const { createBrainReady, readyList, EVERY_MS, MAX_LISTED } = require('./brain-ready');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function eq(a, b, label) { assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`); }
function section(t) { process.stdout.write('\n' + t + '\n'); }

const REPO = 'ABlueAI/AgentCommandCenter';
const NOW = Date.UTC(2026, 11, 25, 22, 0, 0);
function pr(number, over) {
  return Object.assign({
    number, title: `PR ${number}`, draft: false, user: { login: 'ABlueAgent' }, labels: [],
    head: { ref: `claude/x-${number}`, repo: { full_name: REPO } }, base: { ref: 'main' },
    body: '- **Ready to merge:** no: NOT READY: anything',
  }, over || {});
}
function fakeFetch(answer) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts });
    const a = typeof answer === 'function' ? answer(url) : answer;
    if (a instanceof Error) throw a;
    return { status: a.status || 200, ok: (a.status || 200) < 400, headers: { get: () => null }, json: async () => a.body, text: async () => JSON.stringify(a.body) };
  };
  f.calls = calls;
  return f;
}

(async () => {
  section('which PRs count as ready');
  {
    const open = [
      pr(950),
      pr(935, { title: 'Read aloud: \u202ewhole <b>sentences</b>' }),
      pr(901, { draft: true }),
      pr(979, { labels: [{ name: 'needs-blue' }] }),
      pr(990, { labels: [{ name: 'builds-ahead' }] }),
      pr(984, { labels: [{ name: 'waits-for-merge' }] }),
      pr(970, { labels: [{ name: 'hold' }] }),
      pr(931, { labels: [{ name: 'runner-status' }] }),
      pr(800, { user: { login: 'ABlueAI' } }),
      pr(801, { user: { login: 'someone-else' } }),
      pr(802, { head: { ref: 'patch-1', repo: { full_name: 'someone/fork' } } }),
      pr(803, { base: { ref: 'claude/other' } }),
      pr(804, { user: { login: 'mako-agents[bot]' }, labels: [{ name: 'sensitive' }] }),
    ];
    const r = readyList(open);
    eq(r.items.map((i) => i.number), [804, 935, 950], 'marked-ready agent PRs into main from this repository, lowest first; a sensitive label still counts');
    eq(r.total, 3, 'and they are counted');
    eq(r.items[1].title, 'Read aloud: whole b sentences /b', 'titles are cleaned to one plain line (no hidden direction marks or tags)');
    // The body is never read: a body that says READY TO MERGE makes a draft no more ready.
    const lie = readyList([pr(1, { draft: true, body: '**Ready to merge:** yes, READY TO MERGE' })]);
    eq(lie.total, 0, 'a PR\'s own text never makes it ready: only its state and labels count');
    const many = readyList(Array.from({ length: MAX_LISTED + 7 }, (_, i) => pr(100 + i)));
    eq([many.total, many.items.length], [MAX_LISTED + 7, MAX_LISTED], `past ${MAX_LISTED} PRs are counted, not listed`);
  }

  section('reading GitHub');
  {
    let t = NOW;
    const logs = [];
    const fetch = fakeFetch({ body: [pr(950), pr(901, { draft: true })] });
    const r = createBrainReady({ fetch, now: () => t, log: (l) => logs.push(l) });
    const out = await r.read();
    eq([out.ok, out.total, out.items.map((i) => i.number), out.at], [true, 1, [950], new Date(NOW).toISOString()], 'a read lists the ready PRs, with when');
    assert(/\/repos\/ABlueAI\/AgentCommandCenter\/pulls\?state=open&base=main&per_page=100&page=1$/.test(fetch.calls[0].url), 'it asks for open PRs into main');
    assert(!/authorization/i.test(JSON.stringify(fetch.calls[0].opts.headers)), 'with no Authorization header (public API, no token)');
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      assert(fetch.calls[0].opts.signal instanceof AbortSignal, 'and with a time limit');
    }
    t += EVERY_MS - 1000;
    await r.read();
    eq(fetch.calls.length, 1, `GitHub is not read again within ${EVERY_MS / 60000} minutes`);
    t += 1000;
    await r.read();
    eq(fetch.calls.length, 2, `and is read again after ${EVERY_MS / 60000} minutes`);
    eq(logs.length, 0, 'good reads log nothing');
  }
  {
    // A failed read keeps the last good list, marked with its time and the reason.
    let t = NOW;
    let fail = false;
    const logs = [];
    const fetch = fakeFetch(() => (fail ? { status: 500, body: {} } : { body: [pr(950)] }));
    const r = createBrainReady({ fetch, now: () => t, log: (l) => logs.push(l) });
    await r.read();
    fail = true;
    t += EVERY_MS;
    const out = await r.read();
    eq([out.ok, out.reason, out.items.map((i) => i.number), out.at], [false, 'http-error', [950], new Date(NOW).toISOString()], 'a failed read keeps the last list, its time and the reason');
    eq(logs.length, 1, 'the failure is logged');
    assert(/REFUSED: the PRs ready to merge could not be read from GitHub \(http-error\)/.test(logs[0]), 'by name and reason');
    t += EVERY_MS;
    await r.read();
    eq(logs.length, 1, 'the same failure again is not logged again');
    fail = false;
    t += EVERY_MS;
    const back = await r.read();
    eq([back.ok, back.reason, back.at], [true, undefined, new Date(t).toISOString()], 'a good read after a failure clears it and shows the new time');
  }
  {
    // A fault in Mako's own code is named by its kind, never only "GitHub".
    const odd = await createBrainReady({ fetch: fakeFetch({ body: [null, pr(5, { labels: 'not-a-list' })] }), now: () => NOW, log: () => {} }).read();
    assert(odd.ok === true || /^internal-error \([A-Za-z]+\)$/.test(odd.reason) || odd.reason === 'bad-response', 'an odd PR shape is listed or named, never a bare internal-error');
  }
  {
    const r = createBrainReady({ fetch: fakeFetch(new TypeError('fetch failed')), now: () => NOW });
    const out = await r.read();
    eq([out.ok, out.at, out.total, out.reason], [false, null, 0, 'network-error'], 'no network on the first read: an error, never "nothing ready"');
    const rl = await createBrainReady({ fetch: fakeFetch({ status: 429, body: {} }), now: () => NOW }).read();
    eq(rl.reason, 'rate-limited', 'GitHub\'s rate limit is named');
    const none = await createBrainReady({ now: () => NOW }).read();
    eq([none.ok, none.reason], [false, 'no-fetch'], 'no fetch at all is named');
  }
  {
    // A second call while a read runs gets the same answer, and GitHub is asked once.
    let release;
    const gate = new Promise((res) => { release = res; });
    let calls = 0;
    const slow = async () => { calls += 1; await gate; return { status: 200, ok: true, headers: { get: () => null }, json: async () => [pr(1)] }; };
    const r = createBrainReady({ fetch: slow, now: () => NOW });
    const a = r.read();
    const b = r.read();
    release();
    const [x, y] = await Promise.all([a, b]);
    eq([calls, x.total, y.total], [1, 1, 1], 'two reads at once ask GitHub once');
  }

  {
    // peek() answers at once and reads in the background, so a slow GitHub never holds the panel.
    let release;
    const gate = new Promise((res) => { release = res; });
    let calls = 0;
    const slow = async () => { calls += 1; await gate; return { status: 200, ok: true, headers: { get: () => null }, json: async () => [pr(1)] }; };
    const r = createBrainReady({ fetch: slow, now: () => NOW });
    const first = r.peek();
    eq([first.ok, first.at, first.total, first.reason], [false, null, 0, 'not-read-yet'], 'peek() answers at once with "not read yet" while GitHub has not answered');
    await new Promise((res) => setImmediate(res));
    eq(calls, 1, 'and starts the read');
    eq(r.peek().reason, 'not-read-yet', 'a second peek during the read neither waits nor asks again');
    eq(calls, 1, 'GitHub is still asked once');
    release();
    await r.read();
    const later = r.peek();
    eq([later.ok, later.total], [true, 1], 'once the read is done, peek() gives the list');
    const never = createBrainReady({ fetch: () => new Promise(() => {}), now: () => NOW });
    const t0 = Date.now();
    eq(never.peek().reason, 'not-read-yet', 'a read that never ends still gets an answer from peek()');
    assert(Date.now() - t0 < 1000, 'at once');
    const logs = [];
    const failing = createBrainReady({ fetch: fakeFetch(new TypeError('fetch failed')), now: () => NOW, log: (l) => logs.push(l) });
    failing.peek();
    await new Promise((res) => setTimeout(res, 20));
    eq(failing.peek().reason, 'network-error', 'a failed background read is named at the next peek');
  }

  section('the wiring in main.js and app.js (read as text: they need Electron to run)');
  {
    const fs = require('fs');
    const path = require('path');
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
    const handler = main.slice(main.indexOf("handleTrustedIpc('brain-right-read'"));
    assert(handler.length > 0 && /createBrainReady\(\{ fetch: globalThis\.fetch/.test(handler.slice(0, 3000)), 'main.js builds the list with the real fetch');
    assert(/return Object\.assign\(\{\}, right, \{ ready \}\);/.test(handler.slice(0, 3000)), 'and adds it to the brain-right-read reply as `ready`');
    const body = handler.slice(0, handler.indexOf('\n});'));
    assert(/const ready = brainReady\.peek\(\);/.test(body) && !/await[^;]*brainReady/.test(body) && !/brainReady\.read\(/.test(body), 'the reply takes peek(), never waits on the GitHub read, so a slow or failed read holds back nothing');
    assert(/Number\.isInteger\(n\) && n > 0\s*\? cc\.openExternal\(`https:\/\/github\.com\/ABlueAI\/AgentCommandCenter\/pull\/\$\{n\}`\)/.test(app), 'app.js opens https://github.com/ABlueAI/AgentCommandCenter/pull/<n>, only for a whole positive number');
    assert(/ready: \{ ok: false, at: null, total: 0, items: \[\], reason \} \}\);/.test(app), 'a failed brain-right-read in app.js marks the ready list as failed too');
  }

  process.stdout.write(`\nbrain-ready: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
