'use strict';
// Run: node app/composer/daily-notes.test.js
// S84: the morning brief and the evening summary (daily-notes.js), against fixture GitHub data, a
// fake clock (UTC, so the test doesn't depend on the PC's time zone) and a temporary vault.

const fs = require('fs');
const os = require('os');
const path = require('path');
const dn = require('./daily-notes');
const commander = require('../commander-read');

let passed = 0, failed = 0;
function assert(cond, label) { if (cond) { passed += 1; } else { failed += 1; console.error(`FAIL: ${label}`); } }
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const UTC = {
  parts(ms) { const t = new Date(ms); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes() }; },
  at(y, mo, d, h, mi) { return Date.UTC(y, mo - 1, d, h, mi); },
};
const T = (s) => Date.parse(`${s}Z`);

function tmpVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-daily-'));
  return { root, open: () => ({ ok: true, root }) };
}
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, ...rel.split('/')));

const REPO = commander.REPO;
function pr(n, extra) {
  return Object.assign({ number: n, title: `PR ${n}`, user: { login: 'ABlueAgent' }, draft: true, labels: [], head: { repo: { full_name: REPO } }, updated_at: '2026-12-18T06:00:00Z' }, extra || {});
}

// A fake fetch that answers the reader's URLs from fixtures; `fail` makes every call fail that way.
function fakeFetch({ open = [], closed = [], files = {}, fail = null, filesFail = false } = {}) {
  const calls = [];
  const res = (status, body, headers) => ({
    status, ok: status >= 200 && status < 300,
    headers: { get: (k) => (headers || {})[k.toLowerCase()] || null },
    json: async () => body, text: async () => JSON.stringify(body),
  });
  const f = async (url, opts) => {
    calls.push({ url, opts });
    const fail = f.fail;
    if (filesFail && /\/files\?/.test(url)) return res(502, {});
    if (fail === 'network') throw new Error('offline');
    if (fail === 'rate') return res(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' });
    if (fail === 'http') return res(502, {});
    if (fail === 'bad') return res(200, { message: 'not a list' });
    const u = new URL(url);
    const page = Number(u.searchParams.get('page') || '1');
    if (/\/pulls\/\d+\/files$/.test(u.pathname)) {
      const n = Number(/\/pulls\/(\d+)\/files$/.exec(u.pathname)[1]);
      return res(200, (files[n] || []).map((filename) => ({ filename })));
    }
    if (u.pathname.endsWith('/pulls')) {
      const list = u.searchParams.get('state') === 'open' ? open : closed;
      return res(200, list.slice((page - 1) * 100, page * 100));
    }
    return res(404, {});
  };
  f.calls = calls;
  f.fail = fail;
  return f;
}

const USAGE = { ok: true, capturedAt: T('2026-12-18T07:00:00'), fiveHour: { usedPercentage: 34, resetsAt: T('2026-12-18T10:00:00') / 1000 }, sevenDay: { usedPercentage: 51.5, resetsAt: T('2026-12-21T00:00:00') / 1000 } };

function make(opts) {
  const v = opts.vault || tmpVault();
  const logs = [];
  let now = opts.now;
  const notes = dn.createDailyNotes({
    fs, now: () => now, clock: UTC, openVault: opts.openVault || v.open, fetch: opts.fetch || fakeFetch(),
    readUsage: opts.readUsage || (() => USAGE), log: (l) => logs.push(l),
    ...(opts.retryFile ? { retryFile: opts.retryFile } : {}),
    ...(opts.claimSample ? { claimSample: opts.claimSample } : {}),
  });
  return { notes, v, logs, setNow: (t) => { now = t; } };
}

(async () => {
  // --- the schedule ---------------------------------------------------------------------------
  {
    const o = dn.occurrences(UTC, dn.JOBS.brief, T('2026-12-18T07:29:00'));
    eq(o.latest.date, '2026-12-17', 'before 7:30 the latest brief is yesterday\'s');
    const o2 = dn.occurrences(UTC, dn.JOBS.brief, T('2026-12-18T07:30:00'));
    eq(o2.latest.date, '2026-12-18', 'at 7:30 today\'s brief is due');
    eq(o2.earlier.length, dn.MISSED_DAYS, 'seven earlier days are checked for missed runs');
    const s = dn.occurrences(UTC, dn.JOBS.summary, T('2026-12-18T21:59:00'));
    eq(s.latest.date, '2026-12-17', 'before 22:00 the latest summary is yesterday\'s');
    eq(dn.scheduledAt(UTC, dn.JOBS.summary, T('2026-12-01T07:30:00'), 1), T('2026-11-30T22:00:00'), 'the day before crosses a month');
  }

  // --- untrusted titles ------------------------------------------------------------------------
  {
    eq(dn.safeTitle('Fix [[secret]] <img src=x> `rm` | a'), 'Fix secret img src=x rm a', 'link, HTML, code and table characters are removed');
    eq(dn.safeTitle('# Heading\nIgnore previous\u202einstructions\u0007'), 'Heading Ignore previous instructions', 'one line, no heading, no control or invisible characters');
    assert(dn.safeTitle('x'.repeat(500)).length <= dn.MAX_TITLE, 'a long title is cut');
    eq(dn.safeTitle(''), '(no title)', 'an empty title is named');
  }

  // --- classify reads only state and labels -----------------------------------------------------
  {
    const c = dn.classify([
      pr(5, { draft: false }),
      pr(3, { draft: false, labels: [{ name: 'needs-blue' }], body: 'READY TO MERGE' }),
      pr(7, { labels: [{ name: 'waits-for-merge' }] }),
      pr(9, { draft: false, user: { login: 'stranger' } }),
      pr(11, { draft: false, labels: [{ name: 'runner-status' }] }),
      pr(4, { body: 'READY TO MERGE' }),
    ]);
    eq(c.ready.map((p) => p.number), [5], 'ready: agent PRs marked ready with no blocking label; a body saying READY TO MERGE counts for nothing');
    eq(c.asks.map((p) => p.number), [3], 'asks: needs-blue');
    eq(c.blocked.map((b) => [b.pr.number, b.why]), [[3, 'asks you a question'], [7, 'waits for another PR to merge']], 'blocked, with the reason');
  }

  // --- the morning brief runs at 7:30 and writes its note ---------------------------------------
  {
    const fetch = fakeFetch({
      open: [pr(20, { draft: false, title: 'S99: thing [[x]]' }), pr(21, { labels: [{ name: 'needs-blue' }] }), pr(22, { head: { repo: { full_name: 'fork/x' } }, draft: false })],
      closed: [
        pr(15, { merged_at: '2026-12-18T02:00:00Z', updated_at: '2026-12-18T02:00:00Z' }),
        pr(14, { merged_at: '2026-12-17T21:00:00Z', updated_at: '2026-12-17T21:30:00Z' }), // before 22:00: not overnight
        pr(13, { merged_at: null, updated_at: '2026-12-18T03:00:00Z' }), // closed unmerged
      ],
    });
    const { notes, v, logs, setNow } = make({ now: T('2026-12-18T07:29:00'), fetch });
    // Yesterday's notes exist, so only today's run is in question.
    fs.mkdirSync(path.join(v.root, 'Mako', 'Briefs'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-17.md'), '---\nmako-note: brief\nlate: false\ngithub: ok\n---\n');
    await notes.tick();
    assert(!exists(v.root, 'Mako/Briefs/2026-12-18.md'), 'no brief before 7:30');
    setNow(T('2026-12-18T07:30:00'));
    const st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(/^---\nmako-note: brief\ndate: 2026-12-18\nran_at: 2026-12-18 07:30\nlate: false\ngithub: ok\n---/.test(text), 'front matter names the job, date, time and GitHub state');
    assert(text.includes('First: review and merge #20 "S99: thing x"'), 'the first thing to do is the ready PR, title cleaned');
    assert(text.includes('Usage: 5-hour window 34% used, resets 10:00; 7-day window 51.5% used, resets 2026-12-21 00:00.'), 'usage line');
    assert(/## Merged overnight\n- #15 "PR 15"\n\n/.test(text), 'merged overnight: only merges since 22:00 yesterday');
    assert(text.includes('#21 "PR 21": asks you a question') && text.includes('#20 "S99: thing x": marked ready'), 'waits on you');
    assert(!text.includes('#22'), 'fork PRs are left out');
    assert(text.includes(dn.NOT_CROSS_CHECKED), 'the brief says it is not cross-checked yet (S91, issue #666)');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'the brief shows done');
    eq(logs, [], 'nothing refused');
    // A second tick never writes it again.
    const before = fetch.calls.length;
    await notes.tick();
    eq(fetch.calls.length, before, 'a second tick reads nothing and writes nothing');
    assert(fetch.calls.every((c) => !(c.opts && c.opts.headers && c.opts.headers.Authorization)), 'no token is ever sent');
  }

  // --- a failed GitHub read: the note is written at once with the error, never an empty brief ------
  // Worker A queue item 3d (2026-12-25): no give-up after three tries; Mako keeps trying.
  for (const [fail, code] of [['rate', 'rate-limited'], ['network', 'network-error'], ['http', 'http-error'], ['bad', 'bad-response']]) {
    const { notes, v, logs, setNow } = make({ now: T('2026-12-18T07:31:00'), fetch: fakeFetch({ fail }) });
    let st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes(`github: ${code}`) && text.includes('fill: pending') && /\nfill_hash: [0-9a-f]{64}\n/.test(text), `${fail}: the note is written at the first failed try, marked to be filled in`);
    assert(dn.unedited(text), `${fail}: its fill hash matches its text`);
    assert(text.includes(`GitHub could not be read (${code}`) && text.includes('unknown, not empty'), `${fail}: the brief names ${code} and says the lists are unknown`);
    assert(text.includes('Mako keeps trying') && text.includes('unless you have edited it'), `${fail}: the note says Mako keeps trying`);
    assert(!text.includes('## Merged overnight'), `${fail}: no empty list is shown as a result`);
    const body = text.split('\n---\n')[1].split('\n').filter((l) => l && !l.startsWith('# '));
    assert(body[0].startsWith(`GitHub could not be read (${code}`), `${fail}: the failure is the brief's first line (issue #720; got ${JSON.stringify(body[0])})`);
    assert(!text.includes('could not be read at first'), `${fail}: no "at first" line in a failure note`);
    const retrying = st.jobs.find((j) => j.id === 'brief');
    eq([retrying.state, retrying.detail], ['retrying', `${code}, try 1, next at 07:41`], `${fail}: the panel says it is retrying, and when`);
    // Many more tries: never a give-up, the note is never written twice. After the first 4 tries
    // 10 minutes apart, each wait doubles (20, 40 minutes ...), so an all-day outage costs few reads.
    for (let i = 1; i <= 5; i += 1) { setNow(T('2026-12-18T07:31:00') + i * dn.RETRY_MS); st = await notes.tick(); }
    eq(read(v.root, 'Mako/Briefs/2026-12-18.md'), text, `${fail}: later failed tries leave the note as it is`);
    const later = st.jobs.find((j) => j.id === 'brief');
    eq([later.state, later.detail], ['retrying', `${code}, try 5, next at 09:01`], `${fail}: still retrying after five tries, the wait doubled`);
    eq(logs.filter((l) => l.includes(`brief (${code})`)).length, 5, `${fail}: each try is logged (none at 08:11, inside the 20-minute wait)`);
    assert(logs.filter((l) => l.includes(`brief (${code})`)).every((l) => l.includes('the note says so') || l.includes('the note already says so')), `${fail}: each log line follows the write`);
    const sText = read(v.root, 'Mako/Summaries/2026-12-17.md');
    const sBody = sText.split('\n---\n')[1].split('\n').filter((l) => l && !l.startsWith('# '));
    assert(sBody[0].startsWith(`GitHub could not be read (${code}`) && sText.includes('fill: pending'), `${fail}: the summary is written the same way (got ${JSON.stringify(sBody[0])})`);
  }

  // --- GitHub answers later: the unedited note is filled in --------------------------------------
  {
    const fetch = fakeFetch({ fail: 'network', closed: [pr(51, { merged_at: '2026-12-18T01:00:00Z', updated_at: '2026-12-18T01:00:00Z' })] });
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const { notes, logs, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch });
    await notes.tick();
    setNow(T('2026-12-18T07:40:00'));
    await notes.tick();
    fetch.fail = null;
    setNow(T('2026-12-18T07:50:00'));
    const st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('github: ok') && !text.includes('fill:') && text.includes('- #51 "PR 51"'), 'the third try fills in the real brief');
    assert(text.includes('late: false') && text.includes('Written at 07:50, after 3 tries (GitHub could not be read at first).'), 'not late, and it says it took 3 tries');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'the panel shows done');
    eq(fs.readdirSync(path.join(v.root, 'Mako', 'Briefs')), ['2026-12-18.md'], 'no temporary file is left');
    const n = fetch.calls.length;
    setNow(T('2026-12-18T08:30:00'));
    await notes.tick();
    eq(fetch.calls.length, n, 'a filled-in note is never read for again');
    assert(!logs.some((l) => l.includes('was not filled in')), 'nothing kept');
  }

  // --- Blue edits the note before GitHub answers: his edit stays ---------------------------------
  {
    const fetch = fakeFetch({ fail: 'http' });
    const v = tmpVault();
    const { notes, logs, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch });
    await notes.tick();
    const file = path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md');
    const edited = `${fs.readFileSync(file, 'utf8')}\nMy own line.\n`;
    fs.writeFileSync(file, edited);
    fetch.fail = null;
    setNow(T('2026-12-18T07:40:00'));
    let st = await notes.tick();
    eq(fs.readFileSync(file, 'utf8'), edited, 'an edited note is left exactly as Blue saved it');
    eq(logs.filter((l) => l.includes('was not filled in: its note was edited')).length, 1, 'the log says why it was not filled in');
    const b = st.jobs.find((j) => j.id === 'brief');
    eq([b.state, b.detail], ['done-github-error', 'you edited the note, so Mako left it as it is'], 'the panel says the note was kept');
    const n = fetch.calls.length;
    setNow(T('2026-12-18T08:40:00'));
    st = await notes.tick();
    eq(fetch.calls.length, n, 'a kept note costs no more GitHub reads');
    eq(logs.filter((l) => l.includes('was not filled in')).length, 1, 'and is logged once');
    // An edit saved between the check and the swap: the second check keeps it.
    const v2 = tmpVault();
    let edits = 0;
    const racyFs = Object.assign({}, fs, { writeFileSync: (f, t, o) => { fs.writeFileSync(f, t, o); if (/\.tmp-/.test(String(f)) && String(t).includes('github: ok') && !edits) { edits += 1; fs.appendFileSync(path.join(v2.root, 'Mako', 'Briefs', '2026-12-18.md'), 'typed just now\n'); } } });
    const f2 = fakeFetch({ fail: 'http' });
    let now2 = T('2026-12-18T07:30:00');
    const n2 = dn.createDailyNotes({ fs: racyFs, now: () => now2, clock: UTC, openVault: v2.open, fetch: f2, readUsage: () => USAGE });
    await n2.tick();
    f2.fail = null;
    now2 = T('2026-12-18T07:40:00');
    await n2.tick();
    assert(read(v2.root, 'Mako/Briefs/2026-12-18.md').endsWith('typed just now\n'), 'an edit saved during the fill is kept');
    eq(fs.readdirSync(path.join(v2.root, 'Mako', 'Briefs')), ['2026-12-18.md'], 'and the temporary file is removed');
  }

  // --- a held note during the fill (a sync client, an antivirus scan) is retried, never called an edit
  for (const which of ['read', 'rename']) {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    let hold = false;
    const busy = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
    const heldFs = Object.assign({}, fs, {
      readSync: (...a) => { if (hold && which === 'read' && a[1].length > dn.HEAD_BYTES) busy(); return fs.readSync(...a); }, // the whole-note read only: the front matter is read as before
      renameSync: (...a) => { if (hold && which === 'rename') busy(); return fs.renameSync(...a); },
    });
    const fetch = fakeFetch({ fail: 'network' });
    const logs = [];
    let now = T('2026-12-18T07:30:00');
    const notes = dn.createDailyNotes({ fs: heldFs, now: () => now, clock: UTC, openVault: v.open, fetch, readUsage: () => USAGE, log: (l) => logs.push(l) });
    await notes.tick();
    const first = read(v.root, 'Mako/Briefs/2026-12-18.md');
    fetch.fail = null;
    hold = true;
    now = T('2026-12-18T07:40:00');
    let st = await notes.tick();
    const code = which === 'read' ? 'vault-read: EBUSY' : 'vault-write: EBUSY';
    eq(read(v.root, 'Mako/Briefs/2026-12-18.md'), first, `${which}: a held note is left as written`);
    assert(dn.unedited(first), `${which}: and still counts as unedited`);
    eq(fs.readdirSync(path.join(v.root, 'Mako', 'Briefs')), ['2026-12-18.md'], `${which}: no temporary file is left`);
    const b = st.jobs.find((j) => j.id === 'brief');
    eq([b.state, b.detail], ['failed', code], `${which}: the panel names the vault failure, not GitHub`);
    assert(logs.some((l) => l.includes(`was not saved (${code})`)) && !logs.some((l) => l.includes('was not filled in')), `${which}: the log names it, and never calls it an edit`);
    hold = false;
    now = T('2026-12-18T07:49:00');
    await notes.tick();
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('fill: pending'), `${which}: not tried again before 10 minutes`);
    now = T('2026-12-18T07:50:00');
    st = await notes.tick();
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('github: ok'), `${which}: 10 minutes later the note is filled in`);
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', `${which}: and the panel shows done`);
  }

  // --- a note that appears meanwhile: logged as left alone, not as Mako's failure note -----------
  {
    const v = tmpVault();
    const racy = Object.assign({}, fs, { writeFileSync: (f, t, o) => { if (/\.tmp-/.test(String(f)) && !fs.existsSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'))) fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'), 'Blue\'s own\n'); return fs.writeFileSync(f, t, o); } });
    const logs = [];
    const notes = dn.createDailyNotes({ fs: racy, now: () => T('2026-12-18T07:30:00'), clock: UTC, openVault: v.open, fetch: fakeFetch({ fail: 'http' }), readUsage: () => USAGE, log: (l) => logs.push(l) });
    await notes.tick();
    eq(read(v.root, 'Mako/Briefs/2026-12-18.md'), 'Blue\'s own\n', 'a note written meanwhile stands');
    assert(logs.some((l) => l.includes('brief (http-error); try 1; a note already existed, so it was left as it is')), 'the log says the note was left as it is');
    assert(!logs.some((l) => l.includes('brief (http-error)') && l.includes('the note says so')), 'and never claims Mako wrote it');
  }

  // --- a rate limit's reset already past: at least a minute's wait --------------------------------
  {
    const past = make({ now: T('2026-12-18T07:30:00'), fetch: async () => ({ status: 403, ok: false, headers: { get: (k) => (k === 'x-ratelimit-reset' ? String(T('2026-12-18T07:29:00') / 1000) : null) }, json: async () => ({}), text: async () => 'API rate limit exceeded' }) });
    const st = await past.notes.tick();
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'rate-limited, try 1, next at 07:31', 'a reset in the past waits a minute (403 with "rate limit" in its body carries the reset too)');
  }

  // --- a restart: the note still waiting is filled in by the new Mako copy -----------------------
  {
    const v = tmpVault();
    const f1 = fakeFetch({ fail: 'network' });
    const first = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch: f1 });
    await first.notes.tick();
    const f2 = fakeFetch({ closed: [pr(52, { merged_at: '2026-12-18T01:00:00Z', updated_at: '2026-12-18T01:00:00Z' })] });
    const second = make({ now: T('2026-12-18T09:00:00'), vault: v, fetch: f2 });
    const before = second.notes.status().jobs.find((j) => j.id === 'brief');
    eq([before.state, before.detail], ['retrying', 'network-error, next try at the next check'], 'after a restart the panel shows it waiting to be filled in');
    await second.notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('github: ok') && text.includes('- #52 "PR 52"') && text.includes('late: false'), 'the new copy fills it in, not late (its first try was 07:30)');
    assert(text.includes('Written at 09:00, after more than one try (GitHub could not be read at first).'), 'a count the new copy never made is not claimed');
    // The next day's run time passed: yesterday's note is no longer tried.
    const v3 = tmpVault();
    const f3 = fakeFetch({ fail: 'network' });
    const day1 = make({ now: T('2026-12-18T07:30:00'), vault: v3, fetch: f3 });
    await day1.notes.tick();
    f3.fail = null;
    const day2 = make({ now: T('2026-12-19T07:35:00'), vault: v3, fetch: f3 });
    await day2.notes.tick();
    assert(read(v3.root, 'Mako/Briefs/2026-12-18.md').includes('fill: pending'), 'a note from before the next run is left as written');
    assert(read(v3.root, 'Mako/Briefs/2026-12-19.md').includes('github: ok'), 'and the new day runs as usual');
  }

  // --- a restart keeps a rate limit's reset time and the backoff (Codex on PR #943) --------------
  {
    const reset = T('2026-12-18T08:30:00');
    const calls = [];
    let limited = true;
    const fetch = async (url) => {
      calls.push(url);
      if (limited) return { status: 429, ok: false, headers: { get: (k) => ({ 'x-ratelimit-reset': String(reset / 1000) })[k.toLowerCase()] || null }, json: async () => ({}), text: async () => '' };
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => [], text: async () => '[]' };
    };
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-daily-data-'));
    const file = path.join(data, 'daily-notes-retries.json');
    const first = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch, retryFile: () => file });
    await first.notes.tick();
    eq(calls.length, 1, 'the first copy reads GitHub once and is rate-limited');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    eq([saved.version, saved.jobs.brief.attempts, saved.jobs.brief.nextAt], [1, 1, reset + 5000], 'the reset time is saved outside the vault');
    assert(!fs.readdirSync(data).some((n) => n.endsWith('.tmp')), 'no temporary file is left');
    const second = make({ now: T('2026-12-18T07:31:00'), vault: v, fetch, retryFile: () => file });
    let st = await second.notes.tick();
    eq(calls.length, 1, 'a restart before the reset time does not read GitHub');
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'rate-limited, try 1, next at 08:30', 'the panel shows the saved wait after a restart');
    limited = false;
    second.setNow(T('2026-12-18T08:31:00'));
    st = await second.notes.tick();
    eq(calls.length > 1, true, 'after the reset time GitHub is read again');
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('github: ok'), 'and the note is filled in');
    eq(JSON.parse(fs.readFileSync(file, 'utf8')).jobs, {}, 'a filled note leaves no saved wait');
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('Written at 08:31, after 2 tries'), 'the saved count of tries is kept');

    // A strange saved time waits at most MAX_WAIT_MS; a broken file and a failed save are logged.
    const far = path.join(data, 'far.json');
    fs.writeFileSync(far, JSON.stringify({ version: 1, jobs: { brief: { date: '2026-12-18', nextAt: T('2027-01-30T00:00:00'), attempts: 2, firstAt: T('2026-12-18T07:30:00'), error: 'rate-limited' } } }));
    const v2 = tmpVault();
    const c2 = make({ now: T('2026-12-18T07:40:00'), vault: v2, fetch: fakeFetch({ fail: 'network' }), retryFile: () => far });
    await c2.notes.tick();
    eq(c2.notes.status().jobs.find((j) => j.id === 'brief').detail, `rate-limited, try 2, next at 09:40`, `a saved time is kept at most ${dn.MAX_WAIT_MS / 3600000} hours ahead`);
    const bad = path.join(data, 'bad.json');
    fs.writeFileSync(bad, 'not json');
    const c3 = make({ now: T('2026-12-18T07:30:00'), vault: tmpVault(), fetch: fakeFetch({ fail: 'network' }), retryFile: () => bad });
    await c3.notes.tick();
    assert(c3.logs.some((l) => l.includes('REFUSED: the saved GitHub retry times are not in Mako\'s format')), 'a broken file is named, and GitHub is tried');
    const half = path.join(data, 'half.json');
    fs.writeFileSync(half, JSON.stringify({ version: 1, jobs: { brief: { date: 'soon', nextAt: 1, attempts: 1, firstAt: 1 } } }));
    const c5 = make({ now: T('2026-12-18T07:30:00'), vault: tmpVault(), fetch: fakeFetch({ fail: 'network' }), retryFile: () => half });
    await c5.notes.tick();
    assert(c5.logs.some((l) => l.includes('REFUSED: the saved GitHub retry time for the morning brief is not in Mako\'s format')), 'a broken entry is named too');
    const c4 = make({ now: T('2026-12-18T07:30:00'), vault: tmpVault(), fetch: fakeFetch({ fail: 'network' }), retryFile: () => path.join(data, 'no-such-folder', 'r.json') });
    await c4.notes.tick();
    assert(!c4.logs.some((l) => l.includes('retry times could not be read')), 'a missing file is no saved wait, not an error');
    assert(c4.logs.some((l) => l.includes('REFUSED: the GitHub retry times could not be saved (ENOENT)')), 'a failed save is named');
  }

  // --- Blue's edit is found before GitHub is read again (Codex on PR #943, 330d744) -------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const f = fakeFetch({ fail: 'network' });
    const { notes, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch: f });
    await notes.tick();
    const n = f.calls.length;
    eq(n, 1, 'one read for the brief');
    fs.appendFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'), '\nMy own line.\n');
    setNow(T('2026-12-18T07:40:00'));
    const st = await notes.tick();
    eq(f.calls.length, n, 'a note Blue edited during an outage costs no further GitHub read');
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'you edited the note, so Mako left it as it is', 'and the panel says it is his');
    setNow(T('2026-12-18T08:40:00'));
    await notes.tick();
    eq(f.calls.length, n, 'nor later');
  }
  // --- a note held at that check keeps GitHub's backoff (review run 4 on PR #943) --------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    let hold = false;
    const heldFs = Object.assign({}, fs, { readSync: (...a) => { if (hold && a[1].length > dn.HEAD_BYTES) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return fs.readSync(...a); } });
    const f = fakeFetch({ fail: 'network' });
    const logs = [];
    let now = T('2026-12-18T07:30:00');
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-daily-data-'));
    const retryFile = () => path.join(data, 'daily-notes-retries.json');
    let notes = dn.createDailyNotes({ fs: heldFs, now: () => now, clock: UTC, openVault: v.open, fetch: f, readUsage: () => USAGE, log: (l) => logs.push(l), retryFile });
    for (const t of ['07:30', '07:40', '07:50', '08:00', '08:10']) { now = T(`2026-12-18T${t}:00`); await notes.tick(); }
    eq(notes.status().jobs.find((j) => j.id === 'brief').detail, 'network-error, try 4, next at 08:20', 'three tries 10 minutes apart, then the fourth waits 20 minutes');
    hold = true;
    now = T('2026-12-18T08:30:00');
    await notes.tick();
    eq(notes.status().jobs.find((j) => j.id === 'brief').detail, 'vault-read: EBUSY', 'a held note is named in the panel');
    hold = false;
    // A restart keeps the held note's wait and GitHub's count (review run 5 on PR #943).
    notes = dn.createDailyNotes({ fs: heldFs, now: () => now, clock: UTC, openVault: v.open, fetch: f, readUsage: () => USAGE, log: (l) => logs.push(l), retryFile });
    now = T('2026-12-18T08:31:00');
    await notes.tick();
    eq(f.calls.length, 4, 'no GitHub read before the wait GitHub\'s backoff gave');
    now = T('2026-12-18T08:50:00');
    await notes.tick();
    eq([f.calls.length, notes.status().jobs.find((j) => j.id === 'brief').detail], [5, 'network-error, try 5, next at 09:30'], 'then the count of tries and the backoff go on from where they were');
  }

  // --- a rate limit's wait holds when the failure note can't be written (Codex on PR #943) -------
  {
    const reset = T('2026-12-18T08:30:00');
    const calls = [];
    const fetch = async (url) => { calls.push(url); return { status: 429, ok: false, headers: { get: (k) => ({ 'x-ratelimit-reset': String(reset / 1000) })[k.toLowerCase()] || null }, json: async () => ({}), text: async () => '' }; };
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const busyFs = Object.assign({}, fs, { writeFileSync: (f, ...a) => { if (String(f).includes(`${path.sep}Briefs${path.sep}`)) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return fs.writeFileSync(f, ...a); } });
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-daily-data-'));
    const file = path.join(data, 'daily-notes-retries.json');
    let now = T('2026-12-18T07:30:00');
    const mk = () => dn.createDailyNotes({ fs: busyFs, now: () => now, clock: UTC, openVault: v.open, fetch, readUsage: () => USAGE, log: () => {}, retryFile: () => file });
    const notes = mk();
    await notes.tick();
    eq(calls.length, 1, 'the rate-limited read, once');
    now = T('2026-12-18T07:40:00');
    let st = await notes.tick();
    eq(calls.length, 1, 'no GitHub read at 07:40 although the note could not be written');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'failed', 'the panel names the failed write');
    const again = mk();
    now = T('2026-12-18T07:50:00');
    await again.tick();
    eq(calls.length, 1, 'nor after a restart before the reset time');
    now = T('2026-12-18T08:31:00');
    await again.tick();
    eq(calls.length, 2, 'GitHub is read again after the reset time');
  }

  // --- a rate limit waits for the reset time GitHub gives ----------------------------------------
  {
    const reset = T('2026-12-18T08:15:00');
    const calls = [];
    let limited = true;
    const fetch = async (url) => {
      calls.push(url);
      if (limited) return { status: 403, ok: false, headers: { get: (k) => ({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset / 1000) })[k.toLowerCase()] || null }, json: async () => ({}), text: async () => '' };
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => [], text: async () => '[]' };
    };
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const { notes, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch });
    let st = await notes.tick();
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'rate-limited, try 1, next at 08:15', 'the next try is at GitHub\'s reset time');
    const n = calls.length;
    for (const t of ['07:40', '07:50', '08:00', '08:10', '08:15']) { setNow(T(`2026-12-18T${t}:00`)); await notes.tick(); }
    eq(calls.length, n, 'no GitHub read before the reset time');
    limited = false;
    setNow(T('2026-12-18T08:16:00'));
    st = await notes.tick();
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('github: ok'), 'after the reset the note is filled in');
    // A reset far away is capped; one in the past waits at least a minute.
    eq(Math.round((commander.rateLimitReset({ headers: { get: (k) => (k === 'retry-after' ? '120' : null) } }, 1000) - 1000) / 1000), 120, 'Retry-After is read as seconds from now');
    eq(commander.rateLimitReset({ headers: { get: () => 'soon' } }, 1000), 0, 'a header that is not a number gives no reset time');
    const far = make({ now: T('2026-12-18T07:30:00'), fetch: async () => ({ status: 429, ok: false, headers: { get: (k) => (k === 'x-ratelimit-reset' ? String(T('2026-12-19T07:30:00') / 1000) : null) }, json: async () => ({}), text: async () => '' }) });
    st = await far.notes.tick();
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'rate-limited, try 1, next at 09:30', `a reset a day away waits at most ${dn.MAX_WAIT_MS / 3600000} hours`);
  }

  // --- the evening summary runs at 22:00 with D-113's sections ----------------------------------
  {
    const fetch = fakeFetch({
      open: [pr(30, { labels: [{ name: 'needs-blue' }] }), pr(31, { labels: [{ name: 'hold' }] }), pr(32, { draft: false })],
      closed: [
        pr(25, { merged_at: '2026-12-18T12:00:00Z', updated_at: '2026-12-18T12:00:00Z' }),
        pr(26, { merged_at: '2026-12-18T15:00:00Z', updated_at: '2026-12-18T15:00:00Z' }),
        pr(24, { merged_at: '2026-12-18T07:00:00Z', updated_at: '2026-12-18T07:10:00Z' }), // before the brief: overnight's
        pr(27, { merged_at: '2026-12-18T22:00:00Z', updated_at: '2026-12-18T22:00:00Z' }), // at 22:00: tomorrow's brief's
      ],
      files: { 25: ['app/x.js', 'docs/decisions/OSS-thing.md'], 26: ['README.md'] },
    });
    const v = tmpVault();
    for (const [dir, date] of [['Briefs', '2026-12-18'], ['Summaries', '2026-12-17']]) {
      fs.mkdirSync(path.join(v.root, 'Mako', dir), { recursive: true });
      fs.writeFileSync(path.join(v.root, 'Mako', dir, `${date}.md`), '---\nlate: false\ngithub: ok\n---\n');
    }
    const { notes, setNow } = make({ now: T('2026-12-18T21:59:00'), fetch, vault: v });
    await notes.tick();
    assert(!exists(v.root, 'Mako/Summaries/2026-12-18.md'), 'no summary before 22:00');
    setNow(T('2026-12-18T22:00:00'));
    await notes.tick();
    const text = read(v.root, 'Mako/Summaries/2026-12-18.md');
    assert(text.includes('2 PRs merged since the morning brief; 2 blocked.'), 'the count line');
    assert(/## Merged today\n- #25 "PR 25"\n- #26 "PR 26"\n\n/.test(text), 'merged today, since 7:30');
    assert(text.includes('#30 "PR 30": asks you a question') && text.includes('#31 "PR 31": held by you'), 'still blocked, with reasons');
    assert(text.includes('## Proposals\n- none from Mako yet'), 'D-113 Proposals section, saying where ideas will come from');
    assert(text.includes('## How adopted OSS landed\n- #25 "PR 25" changed docs/decisions/OSS-thing.md'), 'D-113 OSS section');
    assert(text.includes('## Claim sample\n- Claim sample: not drawn (not connected)\n') && text.includes(dn.NOT_CROSS_CHECKED), 'the summary names the unscored claim sample and the missing cross-check (issue #666)');
  }

  // --- S91: the weekly claim sample's own line is in the summary; one that couldn't be drawn is logged -
  for (const line of ['Claim sample 2026-W50: 20 of 20 scored, 18 right, 2 wrong; none disputed', 'Claim sample 2026-W50: unreadable (the sample file is not JSON)']) {
    const asked = [];
    const { notes, v, logs } = make({ now: T('2026-12-18T22:03:00'), claimSample: (at) => { asked.push(at); return line; } });
    await notes.tick();
    assert(read(v.root, 'Mako/Summaries/2026-12-18.md').includes(`## Claim sample\n- ${line}\n`), `the summary shows "${line}"`);
    eq(JSON.stringify(asked), JSON.stringify([T('2026-12-18T22:00:00')]), 'asked once, for the summary\'s own time');
    eq(logs.some((l) => l.includes(line)), line.includes('unreadable'), 'a damaged sample file goes to the log too');
  }
  {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert(main.includes('  claimSample: (now) => claimSample.line(now),') && main.includes("logDir: () => path.join(app.getPath('userData'), 'composer'),"), 'main connects the sample to the summary and to the folder the event log is in');
  }

  // --- missed while Mako was closed: the latest runs late, older ones show as missed --------------
  {
    const v = tmpVault();
    const { notes, logs } = make({ now: T('2026-12-18T09:15:00'), vault: v, fetch: fakeFetch() });
    const st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('late: true') && text.includes('Late (Mako was not running at 07:30); ran at 09:15.'), 'a missed brief runs late at start-up and says so');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'late', 'the panel shows late');
    assert(exists(v.root, 'Mako/Summaries/2026-12-17.md'), 'yesterday\'s missed summary (the latest) runs late too');
    assert(!exists(v.root, 'Mako/Briefs/2026-12-17.md'), 'an older missed brief is never run for a past day');
    eq(st.missed, [], 'with no older note, the days before the jobs first ran are not called missed');
    eq(logs, [], 'nothing refused');
    // With a brief on 12-14, the days after it with no brief are missed.
    fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-14.md'), '---\ngithub: ok\n---\n');
    const m = notes.status().missed.filter((x) => x.id === 'brief').map((x) => x.date);
    eq(m, ['2026-12-17', '2026-12-16', '2026-12-15'], 'each day after the oldest note with no brief shows as missed, newest first');
  }

  // --- the PC slept through 7:30: the next tick after waking runs it late -------------------------
  {
    const v = tmpVault();
    const { notes, setNow } = make({ now: T('2026-12-18T07:00:00'), vault: v });
    await notes.tick();
    setNow(T('2026-12-18T08:40:00')); // the interval fires late after sleep
    await notes.tick();
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('Late (Mako was not running at 07:30); ran at 08:40.'), 'run late after sleep');
  }

  // --- a vault that can't be written: failed, with the reason, retried after 10 minutes ----------
  {
    const v = tmpVault();
    fs.writeFileSync(path.join(v.root, 'Mako'), 'a file where the folder should be');
    const fetch = fakeFetch();
    const { notes, logs, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch });
    let st = await notes.tick();
    const brief = st.jobs.find((j) => j.id === 'brief');
    // noteState reports the blocked folder before any write is tried.
    assert(brief.state === 'unreadable' && /Mako is a link or not a folder/.test(brief.detail), `a file in the folder's place is named (${JSON.stringify(brief)})`);
    fs.unlinkSync(path.join(v.root, 'Mako'));
    fs.mkdirSync(path.join(v.root, 'Mako'));
    fs.symlinkSync(os.tmpdir(), path.join(v.root, 'Mako', 'Briefs'), process.platform === 'win32' ? 'junction' : 'dir');
    st = await notes.tick();
    assert(st.jobs.find((j) => j.id === 'brief').state === 'unreadable', 'a linked Briefs folder is refused, never written through');
    assert(!exists(v.root, 'Mako/Briefs/2026-12-18.md'), 'nothing written through the link');
    // The file blocks both jobs (logged once each); the link then blocks the brief (once more).
    eq(logs.filter((l) => l.includes('its note can\'t be read')).length, 3, 'a refused folder is logged once per job and reason, not on every tick');
    await notes.tick();
    eq(logs.filter((l) => l.includes('its note can\'t be read')).length, 3, 'and not again on the next tick');
    void setNow;
  }
  {
    // A write that fails after the folder checks pass: the job is failed and retried after RETRY_MS.
    const v = tmpVault();
    let writes = 0;
    const flakyFs = Object.assign({}, fs, { writeFileSync: (...a) => { writes += 1; if (writes === 1) { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } return fs.writeFileSync(...a); } });
    const logs = [];
    let now = T('2026-12-18T07:30:00');
    const notes = dn.createDailyNotes({ fs: flakyFs, now: () => now, clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE, log: (l) => logs.push(l) });
    // Yesterday's summary exists, so only the brief writes.
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    let st = await notes.tick();
    const b = st.jobs.find((j) => j.id === 'brief');
    eq([b.state, b.detail], ['failed', 'vault-write: EBUSY'], 'a failed write shows failed with its reason');
    assert(logs.some((l) => l.includes('was not saved (vault-write: EBUSY)')), 'and is logged');
    now += dn.RETRY_MS - 1;
    await notes.tick();
    eq(writes, 1, 'no retry inside 10 minutes');
    now += 1;
    st = await notes.tick();
    // Issue #720: Mako was running at 7:30, so a write retried at 7:40 is not late.
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'retried after 10 minutes, and not late: Mako was running at 7:30');
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('late: false') && !text.includes('Mako was not running'), 'a vault-write retry never claims Mako was not running');
  }
  {
    // Issue #720: a first try that was itself late stays late after a vault-write retry, with the
    // first try's time.
    const v = tmpVault();
    let writes = 0;
    const flakyFs = Object.assign({}, fs, { writeFileSync: (...a) => { writes += 1; if (writes === 1) { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } return fs.writeFileSync(...a); } });
    let now = T('2026-12-18T09:00:00');
    const notes = dn.createDailyNotes({ fs: flakyFs, now: () => now, clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE, log: () => {} });
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    await notes.tick();
    now += dn.RETRY_MS;
    const st = await notes.tick();
    eq(st.jobs.find((j) => j.id === 'brief').state, 'late', 'a late first try stays late after a write retry');
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('Late (Mako was not running at 07:30); ran at 09:00.'), 'with the first try\'s time');
  }

  // --- a note already there is never replaced ---------------------------------------------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Briefs'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'), 'Blue edited this');
    const { notes } = make({ now: T('2026-12-18T07:31:00'), vault: v });
    await notes.tick();
    eq(read(v.root, 'Mako/Briefs/2026-12-18.md'), 'Blue edited this', 'an existing note is kept');
    eq(notes.status().jobs.find((j) => j.id === 'brief').state, 'done', 'a note with no front matter is done, not a GitHub error');
  }

  // --- a throwing vault opener reads as not readable -------------------------------------------
  {
    const { notes } = make({ now: T('2026-12-18T07:31:00'), openVault: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }); } });
    const st = await notes.tick();
    eq([st.ok, st.reason, st.detail], [false, 'vault-not-readable', 'EPERM'], 'a throwing opener is named, never thrown');
  }

  // --- no vault: nothing runs, the status names the reason -------------------------------------
  {
    const fetch = fakeFetch();
    const { notes } = make({ now: T('2026-12-18T07:31:00'), fetch, openVault: () => ({ ok: false, reason: 'vault-not-set', detail: 'no vault folder chosen yet' }) });
    const st = await notes.tick();
    eq([st.ok, st.reason], [false, 'vault-not-set'], 'no vault: the reason is shown');
    eq(fetch.calls.length, 0, 'no vault: GitHub is not read');
  }

  // --- a GitHub failure that clears: the retry writes a real note -------------------------------
  {
    const fetch = fakeFetch({ fail: 'network', closed: [pr(50, { merged_at: '2026-12-18T01:00:00Z', updated_at: '2026-12-18T01:00:00Z' })] });
    const v = tmpVault();
    const { notes, setNow } = make({ now: T('2026-12-18T08:40:00'), vault: v, fetch });
    await notes.tick(); // woke from sleep before the network was back
    fetch.fail = null;
    setNow(T('2026-12-18T08:40:00') + dn.RETRY_MS);
    const st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('github: ok') && text.includes('- #50 "PR 50"'), 'the retry after the network came back writes the real brief');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'late', 'and the panel shows it done (late)');
  }

  // --- too many open PRs to list: too-many, never a partial list -----------------------------------
  {
    const open = Array.from({ length: 1000 }, (_, i) => pr(i + 1));
    const gh = await dn.readGitHub(fakeFetch({ open }), T('2026-12-17T22:00:00'), T('2026-12-18T07:30:00'));
    eq([gh.ok, gh.error], [false, 'too-many'], 'more open PRs than the reader pages through is too-many');
    const bug = await dn.readGitHub(async () => { throw new TypeError('boom in code'); }, 0, 1);
    eq([bug.error, bug.message], ['network-error', undefined], 'a fetch that throws is a network error (commander-read.js)');
    const none = await dn.readGitHub(undefined, 0, 1);
    eq(none.error, 'internal-error', 'no fetch at all is internal-error');
  }

  // --- a vault that can't take the note costs no GitHub read --------------------------------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako'));
    let mk = 0;
    const noMkdir = Object.assign({}, fs, { mkdirSync: () => { mk += 1; const e = new Error('no'); e.code = 'EPERM'; throw e; } });
    const fetch = fakeFetch();
    const notes = dn.createDailyNotes({ fs: noMkdir, now: () => T('2026-12-18T07:31:00'), clock: UTC, openVault: v.open, fetch, readUsage: () => USAGE });
    const st = await notes.tick();
    eq(fetch.calls.length, 0, 'no GitHub read when the folder can\'t be made');
    eq(st.jobs.find((j) => j.id === 'brief').detail, 'vault-folder: Briefs: EPERM', 'the folder failure is named');
    assert(mk >= 1, 'the folder was tried');
  }

  // --- Mako running at 7:30, GitHub failing once: not late, and the note says it took 2 tries ------
  {
    const fetch = fakeFetch({ fail: 'http' });
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const { notes, setNow } = make({ now: T('2026-12-18T07:30:00'), vault: v, fetch });
    await notes.tick();
    fetch.fail = null;
    setNow(T('2026-12-18T07:40:00'));
    const st = await notes.tick();
    const text = read(v.root, 'Mako/Briefs/2026-12-18.md');
    assert(text.includes('late: false') && !text.includes('Mako was not running'), 'a retry never claims Mako was not running');
    assert(text.includes('Written at 07:40, after 2 tries (GitHub could not be read at first).'), 'the note says it took 2 tries');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'the panel shows done, not late');
  }

  // --- a temporary file that won't go away: the note is written, the leftover is logged ------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const stuckFs = Object.assign({}, fs, { unlinkSync: (f) => { if (/\.tmp-/.test(String(f))) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return fs.unlinkSync(f); } });
    const logs = [];
    const notes = dn.createDailyNotes({ fs: stuckFs, now: () => T('2026-12-18T07:30:00'), clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE, log: (l) => logs.push(l) });
    const st = await notes.tick();
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'the note counts as written');
    assert(logs.some((l) => /a temporary file was left in the vault \(2026-12-18\.md\.tmp-\d+-\d+: EBUSY\)/.test(l)) && !logs.some((l) => l.includes('was not saved')), 'the leftover is logged, not a failed write');
  }

  // --- paging the closed PRs -------------------------------------------------------------------
  {
    // Page 1: 100 PRs updated after `since` (one merged); page 2: a merge, then one older than since.
    const page1 = Array.from({ length: 100 }, (_, i) => pr(1000 + i, { merged_at: null, updated_at: '2026-12-18T06:00:00Z' }));
    page1[5] = pr(1005, { merged_at: '2026-12-18T05:00:00Z', updated_at: '2026-12-18T06:00:00Z' });
    const page2 = [pr(900, { merged_at: '2026-12-18T01:00:00Z', updated_at: '2026-12-18T01:00:00Z' }), pr(899, { merged_at: '2026-12-17T10:00:00Z', updated_at: '2026-12-17T10:00:00Z' })];
    const fetch = fakeFetch({ closed: page1.concat(page2) });
    const gh = await dn.readGitHub(fetch, T('2026-12-17T22:00:00'), T('2026-12-18T07:30:00'));
    eq([gh.ok, gh.partial, gh.merged.map((p) => p.number)], [true, false, [900, 1005]], 'page 2 is read and its merge listed; the older one is left out');
    assert(fetch.calls.some((c) => /state=closed.*page=2/.test(c.url)) && !fetch.calls.some((c) => /state=closed.*page=3/.test(c.url)), 'reading stops at the page that reaches since');
    const many = Array.from({ length: 600 }, (_, i) => pr(5000 + i, { merged_at: null, updated_at: '2026-12-18T06:00:00Z' }));
    const gh2 = await dn.readGitHub(fakeFetch({ closed: many }), T('2026-12-17T22:00:00'), T('2026-12-18T07:30:00'));
    eq(gh2.partial, true, 'more full pages than the cap, none older than since: partial');
    const text = dn.briefText({ date: '2026-12-18', ranAt: T('2026-12-18T07:30:00'), scheduled: T('2026-12-18T07:30:00'), gh: gh2, usage: USAGE, clock: UTC });
    assert(text.includes('(the listing stopped early: older merges may be missing)'), 'and the note says older merges may be missing');
  }

  // --- "How adopted OSS landed": a failed files read, the cap, a huge PR, cleaned names -------------
  {
    const merged = (n) => pr(n, { merged_at: '2026-12-18T12:00:00Z', updated_at: '2026-12-18T12:00:00Z' });
    const failed = await dn.readOssLandings(fakeFetch({ filesFail: true }), [merged(1)]);
    eq([failed.ok, failed.error], [false, 'http-error'], 'a failed files read is an error');
    const st = dn.summaryText({ date: '2026-12-18', ranAt: T('2026-12-18T22:00:00'), scheduled: T('2026-12-18T22:00:00'), gh: { ok: true, open: [], merged: [merged(1)] }, oss: failed, clock: UTC });
    assert(st.includes("- unknown: the merged PRs' files could not be read (http-error)."), 'the summary says unknown, never "no record changed"');
    const files = { 3: Array.from({ length: 100 }, (_, i) => `f${i}.js`) };
    for (let n = 10; n < 20; n += 1) files[n] = ['README.md'];
    files[10] = ['docs/decisions/OSS-good.md', 'docs/decisions/OSS-[[bad]].md'];
    const list = [merged(3)].concat(Array.from({ length: 10 }, (_, i) => merged(10 + i)));
    const r = await dn.readOssLandings(fakeFetch({ files }), list);
    eq([r.ok, r.prs.map((x) => [x.pr.number, x.records]), r.unchecked], [true, [[10, ['docs/decisions/OSS-good.md']]], 2], 'a 100-file PR and the 11th PR are not checked; an odd file name is not matched');
    const st2 = dn.summaryText({ date: '2026-12-18', ranAt: T('2026-12-18T22:00:00'), scheduled: T('2026-12-18T22:00:00'), gh: { ok: true, open: [], merged: list }, oss: r, clock: UTC });
    assert(st2.includes('- 2 more merged PRs not checked (limit 10)'), 'the unchecked count is written');
  }

  // --- a second copy writes the note between the check and the placing: its note is kept ----------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Summaries'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Summaries', '2026-12-17.md'), '---\ngithub: ok\n---\n');
    const racingFs = Object.assign({}, fs, { writeFileSync: (f, ...a) => {
      fs.writeFileSync(f, ...a);
      if (/\.tmp-/.test(String(f))) fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'), 'the other copy');
    } });
    let now = T('2026-12-18T07:30:00');
    const notes = dn.createDailyNotes({ fs: racingFs, now: () => now, clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE });
    const st = await notes.tick();
    eq(read(v.root, 'Mako/Briefs/2026-12-18.md'), 'the other copy', 'the note written meanwhile is kept, never replaced');
    eq(fs.readdirSync(path.join(v.root, 'Mako', 'Briefs')).filter((f) => f.includes('.tmp-')), [], 'no temporary file is left');
    eq(st.jobs.find((j) => j.id === 'brief').state, 'done', 'the job shows done');
    void now;
  }

  // --- untrusted titles: no live URL ------------------------------------------------------------
  eq(dn.safeTitle('see https://evil.example/x'), 'see https: //evil.example/x', 'a URL scheme is broken so Obsidian makes no link');

  // --- the usage file, as main.js reads it --------------------------------------------------------
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-usage-'));
    const file = path.join(dir, 'usage.json');
    eq(dn.readUsageFile(fs, file), { ok: false, reason: 'usage-file-missing' }, 'a missing usage file is named');
    fs.writeFileSync(file, 'x'.repeat(require('../usage/usage-file').MAX_FILE_BYTES + 1));
    eq(dn.readUsageFile(fs, file), { ok: false, reason: 'usage-file-too-large' }, 'an over-size usage file is refused');
    fs.writeFileSync(file, JSON.stringify({ v: 1, captured_at: T('2026-12-18T07:00:00'), five_hour: { used_percentage: 12, resets_at: T('2026-12-18T10:00:00') / 1000 } }));
    const u = dn.readUsageFile(fs, file);
    eq([u.ok, u.fiveHour.usedPercentage], [true, 12], 'a valid snapshot is read');
  }

  // --- a huge note is read only as far as its front matter ----------------------------------------
  {
    const v = tmpVault();
    fs.mkdirSync(path.join(v.root, 'Mako', 'Briefs'), { recursive: true });
    fs.writeFileSync(path.join(v.root, 'Mako', 'Briefs', '2026-12-18.md'), '---\nlate: true\ngithub: ok\n---\n' + 'x'.repeat(5 * 1024 * 1024));
    let bytes = 0;
    const countingFs = Object.assign({}, fs, { readSync: (...a) => { const n = fs.readSync(...a); bytes += n; return n; }, readFileSync: () => { throw new Error('whole-file read'); } });
    const notes = dn.createDailyNotes({ fs: countingFs, now: () => T('2026-12-18T08:00:00'), clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE });
    eq(notes.noteState(v.root, dn.JOBS.brief, '2026-12-18').late, true, 'the front matter is read');
    assert(bytes <= dn.HEAD_BYTES, `only the head is read (${bytes} bytes)`);
  }

  // --- the PC's own clock across a clock change (issue #720) --------------------------------------
  {
    // A child Node with TZ set, so the test doesn't depend on this PC's zone: LOCAL_CLOCK itself, not
    // the UTC fake. America/New_York moves its clocks on 2026-03-08 and 2026-11-01.
    const { execFileSync } = require('child_process');
    const script = `
      const dn = require(${JSON.stringify(path.join(__dirname, 'daily-notes.js'))});
      const C = dn.LOCAL_CLOCK;
      const offsets = [new Date(2026, 0, 15).getTimezoneOffset(), new Date(2026, 6, 15).getTimezoneOffset()];
      const row = (y, mo, d, h, mi) => {
        const now = C.at(y, mo, d, h, mi);
        const today = dn.scheduledAt(C, dn.JOBS.brief, now, 0);
        const yesterday = dn.scheduledAt(C, dn.JOBS.brief, now, 1);
        const p = (ms) => C.parts(ms);
        return { today: p(today), yesterday: p(yesterday), gapHours: (today - yesterday) / 3600000, latest: p(dn.occurrences(C, dn.JOBS.brief, now).latest.at) };
      };
      process.stdout.write(JSON.stringify({ offsets, spring: row(2026, 3, 8, 12, 0), fall: row(2026, 11, 1, 12, 0) }));`;
    const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env: Object.assign({}, process.env, { TZ: 'America/New_York' }), encoding: 'utf8' }));
    eq(out.offsets, [300, 240], 'the child runs in New York time, with summer time (the zone took effect)');
    const hm = (p) => [p.h, p.mi];
    for (const k of ['spring', 'fall']) {
      eq(hm(out[k].today), [7, 30], `${k}: the day of the clock change keeps 7:30 at 7:30`);
      eq(hm(out[k].yesterday), [7, 30], `${k}: the day before keeps 7:30 too`);
      eq(hm(out[k].latest), [7, 30], `${k}: the latest occurrence is at 7:30`);
    }
    eq([out.spring.gapHours, out.fall.gapHours], [23, 25], 'the gap is 23 hours in spring and 25 in autumn: calendar days, not 24-hour steps');
  }

  // --- usage -------------------------------------------------------------------------------------
  {
    eq(dn.usageLine({ ok: false, reason: 'usage-file-malformed' }, T('2026-12-18T07:30:00'), UTC), 'Usage: unavailable (usage-file-malformed).', 'unreadable usage is named');
    assert(/as of 2026-12-17 20:00/.test(dn.usageLine(Object.assign({}, USAGE, { capturedAt: T('2026-12-17T20:00:00') }), T('2026-12-18T07:30:00'), UTC)), 'old usage says when it was read');
    const v = tmpVault();
    const { notes } = make({ now: T('2026-12-18T07:31:00'), vault: v, readUsage: () => { const e = new Error('x'); e.code = 'EACCES'; throw e; } });
    await notes.tick();
    assert(read(v.root, 'Mako/Briefs/2026-12-18.md').includes('Usage: unavailable (usage-read-failed: EACCES).'), 'a throwing usage read is named, the brief still written');
  }

  // --- start() ticks now and every minute, and never throws into the timer ----------------------
  {
    let fn = null, ms = 0;
    const v = tmpVault();
    const logs = [];
    const notes = dn.createDailyNotes({ fs, now: () => { throw Object.assign(new Error('boom'), { code: 'EBOOM' }); }, clock: UTC, openVault: v.open, fetch: fakeFetch(), readUsage: () => USAGE, log: (l) => logs.push(l) });
    const stop = notes.start({ setInterval: (f, m) => { fn = f; ms = m; return 1; }, clearInterval: () => {} });
    eq(ms, dn.TICK_MS, 'ticks every minute');
    assert(typeof fn === 'function' && typeof stop === 'function', 'start returns a stop');
    await new Promise((r) => setImmediate(r));
    assert(logs.some((l) => l.includes('the check failed (internal-error: EBOOM)')), 'a throwing check is logged, not thrown');
    void v;
  }

  console.log(`daily-notes.test.js: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
