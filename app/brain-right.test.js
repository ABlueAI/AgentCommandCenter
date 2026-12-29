'use strict';
// Run: node app/brain-right.test.js
//
// S18: the brain tab's right panel data (brain-right.js): the morning brief's own words from the
// vault, and this week's merges from git and GitHub's public API, kept in S62's store. Every case
// uses a temporary vault and userData, fake git output and fixture GitHub answers; nothing here
// starts git or reaches the network.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBrainRight, stripFrontMatter, BRIEF_HEAD, BRIEF_REST, GIT_EVERY_MS, GITHUB_EVERY_MS, HISTORY_SESSIONS } = require('./brain-right');
const { createMergeHistoryStore, FILENAME } = require('./merge-history');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function eq(a, b, label) { assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`); }
function section(t) { process.stdout.write('\n' + t + '\n'); }

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-brain-right-'));
let n = 0;
function freshDir() { const d = path.join(ROOT, 'd' + (++n)); fs.mkdirSync(d); return d; }
const pad = (x) => String(x).padStart(2, '0');
const localDate = (ms) => { const t = new Date(ms); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
// Noon local time, so the day arithmetic never lands near midnight.
const NOW = new Date(2026, 11, 22, 12, 0, 0).getTime();
const DAY = 86400000;
const sha = (c) => c.repeat(40);
const REPO = 'ABlueAI/AgentCommandCenter';

function vault() {
  const root = freshDir();
  return { root, open: () => ({ ok: true, root }) };
}
function writeBrief(root, date, text) {
  fs.mkdirSync(path.join(root, 'Mako', 'Briefs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Mako', 'Briefs', `${date}.md`), text);
}
function gitLog(merges) {
  return merges.map((m) => [m.sha, m.at, `Merge pull request #${m.number} from ABlueAI/${m.branch}`, `${m.title}\n`].join('\0') + '\0').join('');
}
function fakeFetch(answer) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts });
    const a = typeof answer === 'function' ? answer() : answer;
    return { status: a.status || 200, ok: (a.status || 200) < 400, headers: { get: () => null }, json: async () => a.body, text: async () => JSON.stringify(a.body) };
  };
  f.calls = calls;
  return f;
}
function make(over) {
  const v = over.vault || vault();
  const store = over.store || createMergeHistoryStore({ userDataDir: freshDir() });
  let t = over.now || NOW;
  const gitCalls = [];
  const logs = [];
  const r = createBrainRight(Object.assign({
    fs,
    openVault: v.open,
    runGit: async (args) => { gitCalls.push(args); if (over.gitError) throw over.gitError; return over.gitText || ''; },
    fetch: over.fetch || fakeFetch({ body: [] }),
    store,
    now: () => t,
    log: (l) => logs.push(l),
  }, over.deps || {}));
  return { r, v, store, gitCalls, logs, advance: (ms) => { t += ms; } };
}

(async () => {
  section('stripFrontMatter');
  eq(stripFrontMatter('---\njob: brief\n---\n# Morning brief\nline'), '# Morning brief\nline', 'front matter is taken off');
  eq(stripFrontMatter('no front matter\n---\n'), 'no front matter\n---\n', 'text without it is left alone');
  eq(stripFrontMatter('---\nnever closed\n'), '---\nnever closed\n', 'an unclosed block is left alone');

  section('the brief: its own first lines, the rest one click away');
  {
    const v = vault();
    const today = localDate(NOW);
    const rest = Array.from({ length: BRIEF_REST + 4 }, (_, i) => `- line ${i + 1}`);
    writeBrief(v.root, today, ['---', 'job: brief', `date: ${today}`, '---', `# Morning brief, ${today}`, '', 'First: merge #741, it is marked ready.', 'Usage: 41% \u202eof the week.', '## Merged overnight', ...rest].join('\n'));
    const { r } = make({ vault: v });
    const out = await r.read();
    eq(out.ok, true, 'the read answers');
    eq(out.brief.state, 'ok', 'today\'s brief is found');
    eq(out.brief.date, today, 'with its date');
    // The third line is a heading: it never ends the head bare, it opens the rest (Mako main's look).
    eq(out.brief.head.length, BRIEF_HEAD - 1, 'a heading as the last head line moves to the rest');
    eq(out.brief.head[0], 'First: merge #741, it is marked ready.', 'the note\'s own title line is not repeated');
    eq(out.brief.head[1], 'Usage: 41% of the week.', 'an invisible direction mark is taken out');
    eq(out.brief.rest[0], 'Merged overnight', 'heading marks are taken off, and the heading opens the rest');
    eq(out.brief.rest[1], 'line 1', 'bullets are taken off the rest');
    eq(out.brief.rest.length, BRIEF_REST, 'the rest is capped');
    eq(out.brief.cut, 5, 'and what was cut is counted');
    eq(out.brief.ranAt, undefined, 'a note with no ran_at has no time');
  }
  {
    const v = vault();
    const today = localDate(NOW);
    writeBrief(v.root, today, ['---', 'mako-note: brief', `date: ${today}`, `ran_at: ${today} 07:30`, 'late: false', '---', `# Morning brief, ${today}`, '', 'First: merge #741.', 'Usage: 41%.', 'Third line.', '## Merged overnight', '- none'].join('\r\n'));
    const out = await make({ vault: v }).r.read();
    eq(out.brief.ranAt, `${today} 07:30`, 'the note\'s own time comes from its front matter (ran_at)');
    eq(out.brief.head, ['First: merge #741.', 'Usage: 41%.', 'Third line.'], 'three plain lines stay the head');
    eq(out.brief.rest, ['Merged overnight', 'none'], 'the heading and its line are the rest');
  }
  {
    const v = vault();
    const today = localDate(NOW);
    writeBrief(v.root, today, ['---', `ran_at: ${localDate(NOW - DAY)} 07:30`, '---', 'ran_at: 2026-01-01 07:30', 'Second.', '## A heading last'].join('\n'));
    const out = await make({ vault: v }).r.read();
    eq(out.brief.ranAt, undefined, 'a ran_at from another day, or outside the front matter, is not taken');
    eq([out.brief.head, out.brief.rest], [['ran_at: 2026-01-01 07:30', 'Second.'], ['A heading last']], 'a heading as the third line goes to the rest');
    writeBrief(v.root, today, '## Only a heading\n');
    eq((await make({ vault: v }).r.read()).brief.head, [], 'a note that is only a heading has an empty head, never a bare heading');
  }
  {
    const v = vault();
    const yesterday = localDate(NOW - DAY);
    writeBrief(v.root, yesterday, '# Morning brief\nYesterday\'s first thing.');
    const out = await make({ vault: v }).r.read();
    eq([out.brief.state, out.brief.date], ['ok', yesterday], 'before today\'s is written, the newest earlier brief shows with its date');
    eq(out.brief.rest, [], 'a short note has no rest');
  }
  {
    const v = vault();
    writeBrief(v.root, localDate(NOW - 8 * DAY), 'too old');
    eq((await make({ vault: v }).r.read()).brief, { state: 'none', days: 7 }, 'a brief older than 7 days is not shown as the latest');
    eq((await make({}).r.read()).brief, { state: 'none', days: 7 }, 'no Briefs folder is "none", not an error');
  }
  {
    const out = await make({ vault: { open: () => ({ ok: false, reason: 'vault-not-set', detail: 'no vault folder chosen yet' }) } }).r.read();
    eq([out.brief.state, out.brief.reason], ['error', 'vault-not-set'], 'no vault folder is named as such');
  }
  {
    const v = vault();
    const today = localDate(NOW);
    writeBrief(v.root, today, 'x'.repeat(70 * 1024));
    eq((await make({ vault: v }).r.read()).brief.reason, 'brief-too-large', 'an oversized note is refused by name');
  }
  {
    const v = vault();
    const other = freshDir();
    fs.mkdirSync(path.join(v.root, 'Mako'));
    let linked = true;
    try { fs.symlinkSync(other, path.join(v.root, 'Mako', 'Briefs'), 'junction'); } catch { linked = false; }
    if (linked) {
      const out = await make({ vault: v }).r.read();
      assert(out.brief.state === 'error' && /link, not followed/.test(out.brief.detail), 'a Briefs folder that is a link is refused, not followed');
    } else {
      assert(true, 'a Briefs folder that is a link: links can\'t be made here, skipped on this machine');
    }
  }

  section('this week\'s merges: git, GitHub and the store');
  {
    const gitText = gitLog([
      { sha: sha('a'), at: new Date(NOW - DAY).toISOString(), number: 741, branch: 'claude/s19-restart-status', title: 'S19: pane status after a restart' },
      { sha: sha('b'), at: new Date(NOW - 2 * DAY).toISOString(), number: 745, branch: 'claude/s81-t12-tests', title: 'S81: T12 guard tests' },
    ]);
    const fetch = fakeFetch({ body: [
      { number: 751, merged_at: new Date(NOW - 3600000).toISOString(), merge_commit_sha: sha('c'), title: 'S47: goal loop [link](x) <b>', base: { ref: 'main' }, head: { ref: 'claude/s47-goal-loop' } },
      { number: 741, merged_at: new Date(NOW - DAY).toISOString(), merge_commit_sha: sha('a'), title: 'S19: pane status after a restart', base: { ref: 'main' }, head: { ref: 'claude/s19-restart-status' } },
      { number: 700, merged_at: null, merge_commit_sha: sha('d'), title: 'closed, never merged', base: { ref: 'main' }, head: { ref: 'x' } },
      { number: 610, merged_at: new Date(NOW - DAY).toISOString(), merge_commit_sha: sha('8'), title: 'merged into another PR', base: { ref: 'claude/other' }, head: { ref: 'z' } },
      { number: 600, merged_at: new Date(NOW - 9 * DAY).toISOString(), merge_commit_sha: sha('e'), title: 'too old', base: { ref: 'main' }, head: { ref: 'y' } },
    ] });
    const m = make({ gitText, fetch });
    const out = await m.r.read();
    eq(out.merges.ok, true, 'the merges are listed');
    eq(out.merges.items.map((i) => i.number), [751, 741, 745], 'git\'s and GitHub\'s merges, once each, newest first');
    eq(out.merges.total, 3, 'unmerged, older and not-into-main PRs are left out');
    assert(/[?&]base=main(&|$)/.test(fetch.calls[0].url), 'GitHub is asked for PRs into main only');
    assert(!/[[\]<>]/.test(out.merges.items[0].title), 'a GitHub title is cleaned of link and HTML characters');
    eq(out.merges.items[1].title, 'S19: pane status after a restart', 'a git merge keeps its PR title');
    eq(m.gitCalls[0].slice(0, 4), ['log', '-z', '--first-parent', '--merges'], 'git reads first-parent merges');
    eq(m.gitCalls[0][m.gitCalls[0].length - 1], 'origin/main', 'of origin/main, with no fetch');
    assert(!m.gitCalls[0].some((a) => /^(fetch|pull)$/.test(a)), 'git never fetches');
    eq(fetch.calls.length, 1, 'GitHub is read once');
    assert(!/authorization/i.test(JSON.stringify(fetch.calls[0].opts.headers)), 'with no Authorization header');
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      assert(fetch.calls[0].opts.signal instanceof AbortSignal, 'and with a time limit, so a stalled connection can\'t hold the panel');
    }
    eq([out.merges.sources.git.ok, out.merges.sources.github.ok], [true, true], 'both sources are named as read');
    const stored = JSON.parse(fs.readFileSync(m.store.filePath, 'utf8'));
    eq(stored.records.length, 3, 'the merges are kept in S62\'s store beneath userData');

    // Rarely: a second read within the intervals runs neither source again.
    m.advance(60 * 1000);
    await m.r.read();
    eq([m.gitCalls.length, fetch.calls.length], [1, 1], 'a read a minute later runs neither git nor GitHub again');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq([m.gitCalls.length, fetch.calls.length], [2, 1], `git again after ${GIT_EVERY_MS / 60000} minutes, GitHub not yet`);
    m.advance(GITHUB_EVERY_MS);
    await m.r.read();
    eq(fetch.calls.length, 2, `GitHub again after ${GITHUB_EVERY_MS / 60000} minutes`);

    // A restart (a new reader on the same store) still lists them while both sources fail.
    const again = make({ store: m.store, gitError: Object.assign(new Error('x'), { code: 'ENOENT' }), fetch: fakeFetch({ status: 500, body: {} }) });
    const after = await again.r.read();
    eq(after.merges.items.map((i) => i.number), [751, 741, 745], 'after a restart the stored merges still show');
    eq(after.merges.sources.git, { ok: false, at: null, reason: 'git-failed (ENOENT)' }, 'git\'s failure is named');
    eq([after.merges.sources.github.ok, after.merges.sources.github.reason], [false, 'http-error'], 'and GitHub\'s');
    eq(again.logs.length, 2, 'each failure is logged once');
    const noRef = make({ gitError: Object.assign(new Error('x'), { code: 128, stderrExcerpt: "\nfatal: bad revision 'origin/main'\n" }) });
    eq((await noRef.r.read()).merges.sources.git.reason, "git-failed (128: fatal: bad revision 'origin/main')", 'git\'s own reason is shown with its exit code');
    again.advance(GITHUB_EVERY_MS);
    await again.r.read();
    eq(again.logs.length, 2, 'the same failure again is not logged again');
  }
  {
    // Codex P2 on b507ce0: the listing is read page by page, and an incomplete one says so.
    const { GITHUB_PAGES } = require('./brain-right');
    const closedPage = (page, updatedAt) => Array.from({ length: 100 }, (_, i) => {
      const num = 1000 + page * 100 + i;
      return { number: num, updated_at: updatedAt, merged_at: i === 0 ? updatedAt : null, merge_commit_sha: (String(num) + 'a'.repeat(40)).slice(0, 40).replace(/[^0-9a-f]/g, 'b'), title: `PR ${num}`, base: { ref: 'main' }, head: { ref: 'x' } };
    });
    // Two full pages of recent closed PRs, then a page that reaches before the week.
    const pages = [closedPage(1, new Date(NOW - DAY).toISOString()), closedPage(2, new Date(NOW - 2 * DAY).toISOString()), closedPage(3, new Date(NOW - 9 * DAY).toISOString())];
    let calls = 0;
    const paged = async (url) => { const p = Number(/[?&]page=(\d+)/.exec(url)[1]); calls += 1; return { status: 200, ok: true, headers: { get: () => null }, json: async () => pages[p - 1] || [] }; };
    const out = await make({ fetch: paged }).r.read();
    eq([calls, out.merges.sources.github.ok], [3, true], 'pages are read until one reaches before the week');
    eq(out.merges.items.map((i) => i.number).sort(), [1100, 1200], 'a merge on the second page is listed');
    // Every page full and recent: the listing stops at the cap and says it is partial.
    let n2 = 0;
    const endless = async (url) => { n2 += 1; const p = Number(/[?&]page=(\d+)/.exec(url)[1]); return { status: 200, ok: true, headers: { get: () => null }, json: async () => closedPage(10 + p, new Date(NOW - DAY).toISOString()) }; };
    const part = await make({ fetch: endless }).r.read();
    eq(n2, GITHUB_PAGES, `at most ${GITHUB_PAGES} pages are read`);
    assert(part.merges.sources.github.ok === false && /^partial/.test(part.merges.sources.github.reason), 'an incomplete listing is named partial, never a complete read');
    eq(part.merges.total, GITHUB_PAGES, 'and the merges it found are still listed');
  }
  {
    // gh signed out and no network: git alone fills the list.
    const gitText = gitLog([{ sha: sha('f'), at: new Date(NOW - DAY).toISOString(), number: 736, branch: 'claude/s34', title: 'S34: verdict' }]);
    const out = await make({ gitText, fetch: async () => { throw new TypeError('fetch failed'); } }).r.read();
    eq(out.merges.items.map((i) => i.number), [736], 'with no network, git alone lists the week');
    eq(out.merges.sources.github.reason, 'network-error', 'and GitHub is named as not read');
  }
  {
    // A PR recorded under another commit refuses only itself; the rest are still recorded.
    const store = createMergeHistoryStore({ userDataDir: freshDir() });
    store.recordMerge({ repo: REPO, number: 741, mergeSha: sha('9'), mergedAt: new Date(NOW - DAY).toISOString(), title: null, branch: null });
    const gitText = gitLog([
      { sha: sha('a'), at: new Date(NOW - DAY).toISOString(), number: 741, branch: 'b', title: 'S19: x' },
      { sha: sha('b'), at: new Date(NOW - DAY).toISOString(), number: 745, branch: 'c', title: 'S81: y' },
    ]);
    const out = await make({ store, gitText }).r.read();
    eq(out.merges.items.map((i) => i.number).sort(), [741, 745], 'the other merge is still recorded');
    eq(out.merges.sources.git.reason, 'git: 1 merge not recorded (merge-history-conflicting-merge x1)', 'and the refused one is counted by name');
  }
  {
    // A damaged store is named, never shown as "nothing merged".
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, FILENAME), '{ not json');
    const out = await make({ store: createMergeHistoryStore({ userDataDir: dir }) }).r.read();
    eq([out.merges.ok, out.merges.total], [false, 0], 'a damaged store gives no list');
    assert(typeof out.merges.reason === 'string' && out.merges.reason.startsWith('merge-history-'), 'and names the store\'s reason');
    eq(fs.readFileSync(path.join(dir, FILENAME), 'utf8'), '{ not json', 'and the damaged file is left as it is');
  }
  {
    // The store outlives a week: older merges and other repositories' are left out of "this week".
    const store = createMergeHistoryStore({ userDataDir: freshDir() });
    store.recordMerges([
      { repo: REPO, number: 500, mergeSha: sha('1'), mergedAt: new Date(NOW - 8 * DAY).toISOString(), title: 'old', branch: null },
      { repo: 'someone/else', number: 501, mergeSha: sha('2'), mergedAt: new Date(NOW - DAY).toISOString(), title: 'other repo', branch: null },
      { repo: REPO, number: 502, mergeSha: sha('3'), mergedAt: new Date(NOW - DAY).toISOString(), title: 'this week', branch: null },
    ]);
    const out = await make({ store }).r.read();
    eq([out.merges.items.map((i) => i.number), out.merges.total], [[502], 1], 'a merge older than 7 days and another repository\'s are not listed or counted');
  }
  {
    // A fetch that aborts (the time limit) is named, and the brief still reads.
    const v = vault();
    writeBrief(v.root, localDate(NOW), 'Still here.');
    const out = await make({ vault: v, fetch: async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; } }).r.read();
    eq([out.merges.sources.github.reason, out.brief.head], ['network-error', ['Still here.']], 'an aborted GitHub read is network-error, and the brief still shows');
  }
  {
    // A note that is itself a link, or a folder, is refused; a link's target is never read.
    const v = vault();
    const today = localDate(NOW);
    const outside = path.join(freshDir(), 'secret.md');
    fs.writeFileSync(outside, 'OUTSIDE TEXT');
    fs.mkdirSync(path.join(v.root, 'Mako', 'Briefs'), { recursive: true });
    let linked = true;
    try { fs.symlinkSync(outside, path.join(v.root, 'Mako', 'Briefs', `${today}.md`), 'file'); } catch { linked = false; }
    if (linked) {
      const out = await make({ vault: v }).r.read();
      assert(out.brief.state === 'error' && out.brief.detail === 'a link, not followed' && !JSON.stringify(out).includes('OUTSIDE TEXT'), 'a brief note that is a link is refused, and its target is not read');
    } else {
      assert(true, 'a brief note that is a link: links can\'t be made here, skipped on this machine');
    }
    const w = vault();
    fs.mkdirSync(path.join(w.root, 'Mako', 'Briefs', `${today}.md`), { recursive: true });
    eq((await make({ vault: w }).r.read()).brief.detail, 'not a file', 'a folder named like a note is refused');
  }
  {
    // A store that refuses for another reason, and git output the parser refuses, are named.
    const store = { list: () => ({ ok: true, records: [] }), recordMerges: () => ({ ok: false, reason: 'merge-history-full' }), recordMerge: () => ({ ok: false }) };
    const gitText = gitLog([{ sha: sha('a'), at: new Date(NOW - DAY).toISOString(), number: 741, branch: 'b', title: 'x' }]);
    eq((await make({ store, gitText }).r.read()).merges.sources.git.reason, 'git: not recorded (merge-history-full)', 'a full store is named');
    eq((await make({ gitText: 'not a log' }).r.read()).merges.sources.git.ok, false, 'git output that does not parse is refused');
    const throws = { list: () => ({ ok: true, records: [] }), recordMerges: () => ({ ok: false, reason: 'merge-history-conflicting-merge' }), recordMerge: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } };
    eq((await make({ store: throws, gitText }).r.read()).merges.sources.git.reason, 'git: 1 merge not recorded (store-failed (EACCES) x1)', 'a write error after a conflict is named as itself, not as a conflict');
  }
  {
    // A note saved on Windows: CRLF and a byte-order mark.
    eq(stripFrontMatter('\ufeff---\r\njob: brief\r\n---\r\nFirst'), 'First', 'CRLF front matter after a BOM is taken off');
    const v = vault();
    const today = localDate(NOW);
    writeBrief(v.root, today, `\ufeff---\r\njob: brief\r\n---\r\n# Morning brief, ${today}\r\n\r\nFirst thing.\r\n`);
    eq((await make({ vault: v }).r.read()).brief.head, ['First thing.'], 'a CRLF note shows its first content line');
  }
  {
    // The whole-log read needs more than execFile's 1 MiB default (review run 1 on #879).
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const line = main.split(/\r?\n/).find((l) => /^\s*runGit: async \(args\) => \(await runHelper\('git'/.test(l)) || '';
    assert(/maxBuffer: 32 \* 1024 \* 1024/.test(line), 'main.js gives the brain tab\'s git reads a 32 MiB output buffer');
  }
  {
    // The page's bridge sends no arguments.
    const pre = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
    assert(pre.includes("brainRightRead: () => ipcRenderer.invoke('brain-right-read'),"), 'preload exposes brain-right-read with no argument');
  }
  {
    // Two reads at once share one run.
    const m = make({});
    const [a, b] = await Promise.all([m.r.read(), m.r.read()]);
    assert(a === b || JSON.stringify(a) === JSON.stringify(b), 'two reads at once get the same answer');
    eq(m.gitCalls.length, 1, 'and run git once');
  }

  section('every merge is recorded once, not only this week\'s (issue #877)');
  {
    // The first read after a start takes the whole merge log; later reads only what came after it.
    const old = { sha: sha('0'), at: new Date(NOW - 40 * DAY).toISOString(), number: 120, branch: 'claude/s04-old', title: 'S04: an old merge' };
    const recent = { sha: sha('1'), at: new Date(NOW - DAY).toISOString(), number: 760, branch: 'claude/s19', title: 'S19: recent' };
    // Fetched late: merged 10 days ago, but reaches origin/main only after the first read.
    const late = { sha: sha('2'), at: new Date(NOW - 10 * DAY).toISOString(), number: 765, branch: 'claude/late', title: 'S62: fetched late' };
    const answers = [gitLog([recent, old]), gitLog([late]), ''];
    const calls = [];
    const runGit = async (args) => { calls.push(args); return answers.shift() || ''; };
    const m = make({ deps: { runGit } });
    const out = await m.r.read();
    assert(!calls[0].some((a) => /^--since/.test(a)), 'the first read has no date limit');
    eq(calls[0][calls[0].length - 1], 'origin/main', 'and reads the whole of origin/main');
    eq(m.store.list().records.map((r) => r.number).sort(), [120, 760], 'a merge older than the week is recorded');
    eq([out.merges.items.map((i) => i.number), out.merges.total], [[760], 1], 'while the panel still lists only the week');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq(calls[1][calls[1].length - 1], `${sha('1')}..origin/main`, 'the next read starts after the newest commit the first one saw');
    assert(!calls[1].some((a) => /^--since/.test(a)), 'with no date limit either');
    eq(m.store.list().records.map((r) => r.number).sort(), [120, 760, 765], 'a merge fetched late is recorded, whatever its date');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq(calls[2][calls[2].length - 1], `${sha('2')}..origin/main`, 'the read after moves on to the newest merge seen');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq(calls[3][calls[3].length - 1], `${sha('2')}..origin/main`, 'a read that finds nothing new keeps where it started');

    // A restart, or Mako closed for weeks, starts from the whole log again.
    const restartCalls = [];
    const again = make({ store: m.store, deps: { runGit: async (args) => { restartCalls.push(args); return gitLog([recent, late, old]); } } });
    const after = await again.r.read();
    eq(restartCalls[0][restartCalls[0].length - 1], 'origin/main', 'after a restart git reads the whole log again');
    eq([after.merges.sources.git.ok, again.store.list().records.length], [true, 3], 'and records nothing twice');
  }
  {
    // A failed read is never skipped past: the next read takes the whole log again.
    const answers = [gitLog([{ sha: sha('3'), at: new Date(NOW - DAY).toISOString(), number: 770, branch: 'b', title: 'x' }]), null, ''];
    const calls = [];
    const runGit = async (args) => { calls.push(args); const a = answers.shift(); if (a === null) throw Object.assign(new Error('x'), { code: 128 }); return a; };
    const m = make({ deps: { runGit } });
    await m.r.read();
    m.advance(GIT_EVERY_MS);
    eq((await m.r.read()).merges.sources.git.ok, false, 'a git failure is named');
    eq(calls[1][calls[1].length - 1], `${sha('3')}..origin/main`, 'it was a read after the last commit seen');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq(calls[2][calls[2].length - 1], 'origin/main', 'the read after a failure takes the whole log');

    // A store that can't be written keeps git on the whole log; a conflict, which a retry can't change, doesn't.
    const merge = { sha: sha('4'), at: new Date(NOW - DAY).toISOString(), number: 771, branch: 'b', title: 'x' };
    const full = { list: () => ({ ok: true, records: [] }), recordMerges: () => ({ ok: false, reason: 'merge-history-write-failed' }), recordMerge: () => ({ ok: false }) };
    const fc = [];
    const f = make({ store: full, deps: { runGit: async (args) => { fc.push(args); return gitLog([merge]); } } });
    await f.r.read();
    f.advance(GIT_EVERY_MS);
    await f.r.read();
    eq(fc[1][fc[1].length - 1], 'origin/main', 'a store that refused the write: the next read takes the whole log again');
    const conflicted = { list: () => ({ ok: true, records: [] }), recordMerges: () => ({ ok: false, reason: 'merge-history-conflicting-merge' }), recordMerge: () => ({ ok: false, reason: 'merge-history-conflicting-merge' }) };
    const cc = [];
    const c = make({ store: conflicted, deps: { runGit: async (args) => { cc.push(args); return gitLog([merge]); } } });
    eq((await c.r.read()).merges.sources.git.reason, 'git: 1 merge not recorded (merge-history-conflicting-merge x1)', 'a conflict is still named');
    c.advance(GIT_EVERY_MS);
    await c.r.read();
    eq(cc[1][cc[1].length - 1], `${sha('4')}..origin/main`, 'but the next read moves on, since a retry would be refused the same way');
  }
  {
    // Every refusal a retry might fix keeps the next read on the whole log (review run 1).
    const merge = { sha: sha('5'), at: new Date(NOW - DAY).toISOString(), number: 772, branch: 'b', title: 'x' };
    const cases = [
      ['a conflict, then a write error for one merge', { list: () => ({ ok: true, records: [] }), recordMerges: () => ({ ok: false, reason: 'merge-history-conflicting-merge' }), recordMerge: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } }, gitLog([merge])],
      ['a store that throws on the batch', { list: () => ({ ok: true, records: [] }), recordMerges: () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); }, recordMerge: () => ({ ok: true }) }, gitLog([merge])],
      ['git output that does not parse', undefined, 'not a log'],
    ];
    for (const [label, store, text] of cases) {
      const calls = [];
      const m = make({ store, deps: { runGit: async (args) => { calls.push(args); return text; } } });
      eq((await m.r.read()).merges.sources.git.ok, false, `${label}: named as a failure`);
      m.advance(GIT_EVERY_MS);
      await m.r.read();
      eq(calls[1][calls[1].length - 1], 'origin/main', `${label}: the next read takes the whole log again`);
    }
  }
  {
    // A conflict mixed with a write error is not settled: the next read takes the whole log again.
    const kept = { repo: REPO, number: 741, mergeSha: sha('a'), mergedAt: new Date(NOW - DAY).toISOString(), title: 'kept', branch: null, session: null, recordedAt: new Date(NOW).toISOString() };
    const mixed = {
      list: () => ({ ok: true, records: [kept] }),
      recordMerges: () => ({ ok: false, reason: 'merge-history-conflicting-merge' }),
      recordMerge: () => ({ ok: false, reason: 'merge-history-write-failed' }),
    };
    const calls = [];
    const text = gitLog([
      { sha: sha('6'), at: new Date(NOW - 3600000).toISOString(), number: 780, branch: 'b', title: 'new' },
      { sha: sha('9'), at: new Date(NOW - DAY).toISOString(), number: 741, branch: 'b', title: 'other commit' },
    ]);
    const m = make({ store: mixed, deps: { runGit: async (args) => { calls.push(args); return text; } } });
    eq((await m.r.read()).merges.sources.git.reason, 'git: 2 merges not recorded (merge-history-conflicting-merge x1, merge-history-write-failed x1)', 'a conflict and a write error are both named');
    m.advance(GIT_EVERY_MS);
    await m.r.read();
    eq(calls[1][calls[1].length - 1], 'origin/main', 'and the next read takes the whole log, so the unwritten merge is tried again');
  }
  {
    // A lasting conflict: the other merges go in as one batch, and the conflict stays named (review run 1).
    const store = createMergeHistoryStore({ userDataDir: freshDir() });
    store.recordMerges([{ repo: REPO, number: 741, mergeSha: sha('a'), mergedAt: new Date(NOW - DAY).toISOString(), title: 'S19: kept', branch: null }]);
    const counted = { batches: 0, singles: 0 };
    const wrapped = {
      list: () => store.list(),
      recordMerges: (b) => { counted.batches += 1; return store.recordMerges(b); },
      recordMerge: (one) => { counted.singles += 1; return store.recordMerge(one); },
    };
    const log = gitLog([
      { sha: sha('6'), at: new Date(NOW - 3600000).toISOString(), number: 780, branch: 'b', title: 'new 1' },
      { sha: sha('7'), at: new Date(NOW - 7200000).toISOString(), number: 779, branch: 'b', title: 'new 2' },
      { sha: sha('9'), at: new Date(NOW - DAY).toISOString(), number: 741, branch: 'b', title: 'S19: under another commit' },
      { sha: sha('8'), at: new Date(NOW - 20 * DAY).toISOString(), number: 600, branch: 'b', title: 'old' },
    ]);
    const answers = [log, ''];
    const calls = [];
    const m = make({ store: wrapped, deps: { runGit: async (args) => { calls.push(args); return answers.shift() || ''; } } });
    const out = await m.r.read();
    const reason = 'git: 1 merge not recorded (merge-history-conflicting-merge x1)';
    eq(out.merges.sources.git.reason, reason, 'the conflict is named');
    eq(store.list().records.map((r) => r.number).sort(), [600, 741, 779, 780], 'every other merge is recorded');
    eq(store.list().records.find((r) => r.number === 741).mergeSha, sha('a'), 'and the kept merge is never overwritten');
    eq([counted.batches, counted.singles], [2, 0], 'in one more batch, never one store write per merge');
    m.advance(GIT_EVERY_MS);
    const next = await m.r.read();
    eq(calls[1][calls[1].length - 1], `${sha('6')}..origin/main`, 'the next read moves on past it');
    eq([next.merges.sources.git.ok, next.merges.sources.git.reason], [false, reason], 'and still names the conflict, so it never turns green unseen');
    const restart = make({ store: wrapped, deps: { runGit: async () => log } });
    eq((await restart.r.read()).merges.sources.git.reason, reason, 'a restart finds it again in the whole log');
  }
  {
    // Real size: more than 700 merges on main today (issue #877); 1,200 here, recorded in one read.
    const many = Array.from({ length: 1200 }, (_, i) => ({
      sha: (i.toString(16).padStart(8, '0') + 'c'.repeat(32)), at: new Date(NOW - i * 3600000).toISOString(),
      number: 2000 - i, branch: `claude/s${(i % 90) + 10}-x`, title: `S${(i % 90) + 10}: merge ${i}`,
    }));
    const m = make({ gitText: gitLog(many) });
    const t0 = Date.now();
    const out = await m.r.read();
    const ms = Date.now() - t0;
    eq([out.merges.sources.git.ok, m.store.list().records.length], [true, 1200], '1,200 merges are all recorded');
    eq(out.merges.total, 7 * 24 + 1, 'and the panel counts only the week\'s (one an hour, both ends counted)');
    assert(ms < 5000, `in one read of ${ms} ms (under 5 s)`);
  }

  section('the merged-work history: S62\'s tree, by plan session (issue #878)');
  {
    // Every recorded merge of this repository, older than a week too, grouped by session, newest first.
    const store = createMergeHistoryStore({ userDataDir: freshDir() });
    store.recordMerges([
      { repo: REPO, number: 600, mergeSha: sha('a'), mergedAt: new Date(NOW - 40 * DAY).toISOString(), title: 'S62: the store', branch: null },
      { repo: REPO, number: 601, mergeSha: sha('b'), mergedAt: new Date(NOW - 2 * DAY).toISOString(), title: 'S62: the tree', branch: null },
      { repo: REPO, number: 602, mergeSha: sha('c'), mergedAt: new Date(NOW - 10 * DAY).toISOString(), title: 'Fix #9: a typo', branch: null },
      { repo: 'someone/else', number: 603, mergeSha: sha('d'), mergedAt: new Date(NOW - DAY).toISOString(), title: 'S01: theirs', branch: null },
    ]);
    const h = (await make({ store }).r.read()).history;
    eq([h.ok, h.total, h.sessionCount], [true, 3, 2], 'all three of this repository\'s merges are counted, old ones included, and the other repository\'s is left out');
    eq(h.sessions.map((s) => [s.id, s.count]), [['S62', 2], ['other', 1]], 'sessions come newest first, a title with no "Sxx:" under "other"');
    eq(h.sessions[0].merges.map((m) => m.number), [601, 600], 'and each session\'s merges newest first');
    eq(h.sessions[0].lastMergedAt, new Date(NOW - 2 * DAY).toISOString(), 'a session says when its newest merge was');
  }
  {
    // At real size: every merge of a session is sent, the sessions are cut, and the counts cover everything.
    const store = createMergeHistoryStore({ userDataDir: freshDir() });
    const many = [];
    for (let i = 0; i < HISTORY_SESSIONS + 5; i++) many.push({ repo: REPO, number: 1000 + i, mergeSha: (1000 + i).toString(16).padStart(40, 'e'), mergedAt: new Date(NOW - (i + 1) * 60000).toISOString(), title: `S${100 + i}: row`, branch: null });
    for (let i = 0; i < 260; i++) many.push({ repo: REPO, number: 2000 + i, mergeSha: (2000 + i).toString(16).padStart(40, 'f'), mergedAt: new Date(NOW - i * 1000).toISOString(), title: 'S62: part', branch: null });
    store.recordMerges(many);
    const h = (await make({ store }).r.read()).history;
    eq([h.total, h.sessionCount, h.sessions.length], [many.length, HISTORY_SESSIONS + 6, HISTORY_SESSIONS], 'every merge and session is counted, at most HISTORY_SESSIONS sessions are sent');
    const s62 = (await make({ store }).r.read()).history.sessions.find((s) => s.id === 'S62');
    eq([s62 && s62.count, s62 && s62.merges.length, s62 && s62.merges[259].number], [260, 260, 2259], 'a long session sends every merge, the oldest last');
  }
  {
    // A damaged store or one that throws is named in the history too, never shown as empty.
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, FILENAME), '{ not json');
    const h = (await make({ store: createMergeHistoryStore({ userDataDir: dir }) }).r.read()).history;
    eq([h.ok, h.total, h.sessions], [false, 0, []], 'a damaged store gives no history');
    assert(typeof h.reason === 'string' && h.reason.startsWith('merge-history-'), 'and names the store\'s reason');
    const throws = { list: () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); }, recordMerges: () => ({ ok: true }), recordMerge: () => ({ ok: true }) };
    const t = (await make({ store: throws }).r.read()).history;
    eq([t.ok, t.reason], [false, 'store-failed (EBUSY)'], 'a store that throws is named as store-failed');
    const blank = { list: () => ({ ok: true, records: [{ repo: REPO, number: 7, mergeSha: sha('9'), mergedAt: new Date(NOW - 30 * DAY).toISOString(), title: '\u0007 \u200b', branch: null, session: null }] }), recordMerges: () => ({ ok: true }), recordMerge: () => ({ ok: true }) };
    eq((await make({ store: blank }).r.read()).history.sessions[0].merges[0].title, null, 'a title of only blanks and control characters is sent as unknown, not as an empty string');
    const none = (await make({ store: createMergeHistoryStore({ userDataDir: freshDir() }) }).r.read()).history;
    eq([none.ok, none.total, none.sessions], [true, 0, []], 'an empty store is an empty history, read ok');
  }

  section('older merges with no title get it from GitHub');
  {
    const { TITLE_PAGES } = require('./brain-right');
    const old = (number, over) => Object.assign({ repo: REPO, number, mergeSha: String(number).padStart(40, '0'), mergedAt: new Date(NOW - 40 * DAY).toISOString(), title: null, branch: null }, over);
    // GitHub's listing: `count` closed PRs, numbered down from count, 100 to a page. The week's
    // reading (sort=updated) finds nothing recent.
    const listing = (count, calls, over = {}) => async (url) => {
      calls.push(url);
      const page = Number(/[?&]page=(\d+)/.exec(url)[1]);
      if (/sort=updated/.test(url)) return { status: 200, ok: true, headers: { get: () => null }, json: async () => [] };
      if (over.fail && over.fail(page)) throw new TypeError('fetch failed');
      const body = [];
      for (let num = count - (page - 1) * 100; num > Math.max(0, count - page * 100); num -= 1) {
        body.push(Object.assign({ number: num, merged_at: new Date(NOW - 40 * DAY).toISOString(), merge_commit_sha: String(num).padStart(40, '0'), title: `S62: [title] ${num}`, base: { ref: 'main' }, head: { ref: 'x' } }, over.pr ? over.pr(num) : {}));
      }
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => body };
    };
    const titleCalls = (calls) => calls.filter((u) => /sort=created/.test(u));
    const storeWith = (...records) => { const s = createMergeHistoryStore({ userDataDir: freshDir() }); const r = s.recordMerges(records); if (!r.ok) throw new Error(r.reason); return s; };
    const byNumber = (s, num) => s.list().records.find((r) => r.number === num);

    const calls = [];
    const store = storeWith(old(5), old(205), old(250, { title: 'Kept as it is' }), old(150, { repo: 'someone/else' }));
    const m = make({ store, fetch: listing(250, calls) });
    const first = await m.r.read();
    eq(first.history.titles, { missing: 2, state: 'asking' }, 'the first read answers at once and says how many titles are missing');
    await m.r.fillTitles();
    eq([byNumber(store, 5).title, byNumber(store, 5).session], ['S62: title 5', 'S62'], 'an old merge gets its title, cleaned, and with it its plan session');
    eq(byNumber(store, 205).title, 'S62: title 205', 'on every page');
    eq([byNumber(store, 250).title, byNumber(store, 150).title], ['Kept as it is', null], 'a merge that has a title, and another repository\'s, are left alone');
    eq(store.list().records.length, 4, 'and no merge is added');
    eq(titleCalls(calls).length, 3, 'three pages were read');
    assert(titleCalls(calls).every((u) => /base=main/.test(u) && /state=closed/.test(u)), 'of closed PRs into main');
    eq((await m.r.read()).history.titles, { missing: 0, state: 'done' }, 'the next read says none is missing');
    m.advance(GITHUB_EVERY_MS); await m.r.read(); await m.r.fillTitles();
    eq(titleCalls(calls).length, 3, 'and GitHub is not asked again');

    // A different merge commit never gives its title; a whole pass that finds none stops asking.
    const c2 = [];
    const s2 = storeWith(old(7));
    const m2 = make({ store: s2, fetch: listing(50, c2, { pr: () => ({ merge_commit_sha: sha('f') }) }) });
    await m2.r.read(); await m2.r.fillTitles();
    eq([byNumber(s2, 7).title, (await m2.r.read()).history.titles], [null, { missing: 1, state: 'none' }], 'a PR under another merge commit gives no title, and the panel is told GitHub has none');
    m2.advance(GITHUB_EVERY_MS); await m2.r.read(); await m2.r.fillTitles();
    eq(titleCalls(c2).length, 1, 'the same merges are not asked about again');
    s2.recordMerge(old(8)); m2.advance(GITHUB_EVERY_MS); await m2.r.read(); await m2.r.fillTitles();
    eq(titleCalls(c2).length, 2, 'until another merge has no title');

    // At most TITLE_PAGES a round, then on from there; a failure is named and tried again.
    const c3 = [];
    const s3 = storeWith(old(5));
    let down = false;
    const m3 = make({ store: s3, fetch: listing((TITLE_PAGES + 2) * 100, c3, { fail: () => down }) });
    await m3.r.read(); await m3.r.fillTitles();
    eq([titleCalls(c3).length, (await m3.r.read()).history.titles.state], [TITLE_PAGES, 'asking'], `one round reads at most ${TITLE_PAGES} pages`);
    await m3.r.fillTitles();
    eq(titleCalls(c3).length, TITLE_PAGES, 'and the next waits for the interval');
    down = true; m3.advance(GITHUB_EVERY_MS); await m3.r.read(); await m3.r.fillTitles();
    eq((await m3.r.read()).history.titles, { missing: 1, state: 'failed', reason: 'network-error' }, 'a failed round is named with its reason');
    eq(m3.logs.filter((l) => /titles could not be read/.test(l)).length, 1, 'and logged');
    down = false; m3.advance(GITHUB_EVERY_MS); await m3.r.read(); await m3.r.fillTitles();
    eq([byNumber(s3, 5).title, (await m3.r.read()).history.titles.state], ['S62: title 5', 'done'], 'the next round goes on from the page it stopped at and finds it');
    eq(/[?&]page=(\d+)/.exec(titleCalls(c3)[TITLE_PAGES + 1])[1], String(TITLE_PAGES + 1), 'without starting over');

    // A store that can't be written keeps the title missing, and says so.
    const s4 = storeWith(old(5));
    const broken = { list: s4.list, recordMerge: () => ({ ok: false, reason: 'merge-history-write-failed' }), recordMerges: () => ({ ok: false, reason: 'merge-history-write-failed' }) };
    const m4 = make({ store: broken, fetch: listing(50, []) });
    await m4.r.read(); await m4.r.fillTitles();
    const t4 = (await m4.r.read()).history.titles;
    assert(t4.state === 'failed' && /merge-history-write-failed/.test(t4.reason), 'a title that could not be stored is a named failure');
  }

  section('time limits');
  {
    const { withLimit } = require('./brain-right');
    let code = null;
    try { await withLimit(20, new Promise(() => {})); } catch (e) { code = e.code; }
    eq(code, 'ETIMEDOUT', 'a call that never answers is refused as ETIMEDOUT');
    eq(await withLimit(1000, Promise.resolve('ok')), 'ok', 'a prompt answer passes through');
    // The brief is read before the sources: a stalled source can't hold it back.
    const v = vault();
    writeBrief(v.root, localDate(NOW), 'Read first.');
    let briefAt = null;
    const m = make({ vault: v, deps: { runGit: async () => { briefAt = briefAt === null ? 'after' : briefAt; return ''; } } });
    const origLstat = fs.lstatSync;
    fs.lstatSync = function (...a) { if (briefAt === null && String(a[0]).endsWith('.md')) briefAt = 'before'; return origLstat.apply(this, a); };
    try { await m.r.read(); } finally { fs.lstatSync = origLstat; }
    eq(briefAt, 'before', 'the brief is read before git runs');
  }

  section('dependencies');
  let threw = false;
  try { createBrainRight({ fs }); } catch { threw = true; }
  assert(threw, 'a missing dependency is refused at once');

  fs.rmSync(ROOT, { recursive: true, force: true });
  process.stdout.write(`\nbrain-right: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { process.stderr.write(`brain-right: crashed: ${e && e.stack}\n`); process.exitCode = 1; });
