'use strict';
// S18: the data behind the brain tab's right panel ("Right now"): the morning brief's own words and
// what merged this week, plus S62's merged-work history by plan session. Main process only; the page gets it through the trusted `brain-right-read`
// channel (main.js) and draws it with textContent (brain-stage.js setRight).
//
// The brief: S84's note, Mako/Briefs/<date>.md in Blue's vault (daily-notes.js writes it at 7:30).
// Today's note, else the newest of the last BRIEF_DAYS days, so before 7:30 the panel shows
// yesterday's with its date. Its first BRIEF_HEAD lines are shown (fewer when the last would be a
// bare heading), with the note's own ran_at time; the rest (up to BRIEF_REST
// lines) is one click away. Every folder from the vault down is checked to be a real folder, not a
// link or junction, and the note itself a regular file under BRIEF_MAX_BYTES, as vault-knows.js
// reads notes.
//
// This week's merges: app/merge-history.js's store (S62), kept beneath userData so a merge stays
// listed after a restart. Two sources fill it, both readable with gh signed out:
//   * git: this checkout's `origin/main` first-parent merge commits (no fetch, no network), at most
//     once every GIT_EVERY_MS. The first read after a start takes the whole merge log, so a merge
//     older than the week, or one made while Mako was closed, is still recorded once (issue #877);
//     later reads take only the merges after the newest commit the last good read saw
//     (`<commit>..origin/main`), so a merge fetched late is recorded too, whatever its date;
//   * GitHub's public REST API with no token (commander-read.js getJson, as daily-notes.js reads it):
//     one page of recently closed PRs, at most once every GITHUB_EVERY_MS, so the 60-an-hour
//     unauthenticated limit is never near. A clone that hasn't fetched still sees the newest merges.
//     Older merges that git recorded without a title get it from the same listing, read further back
//     in the background until none is missing (fillTitles; issue #878).
// A failed source is named in the result with its reason, never dropped; the store's own refusal
// (a damaged file) is shown as one, and the list is then empty with that reason.
//
// Dependencies are passed in (fs, openVault, runGit, fetch, store, clock), so brain-right.test.js
// runs it against a temporary vault, fake git output and fixture GitHub data.

const nodePath = require('path');
const { GIT_LOG_FORMAT, parseGitMergeLog, buildTree } = require('./merge-history');
const commander = require('./commander-read');
const { safeTitle } = require('./composer/daily-notes');
const { sliceWhole } = require('./slice-whole');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const WEEK_MS = 7 * DAY;
const BRIEF_DIR = 'Mako/Briefs';
const BRIEF_DAYS = 7;
const BRIEF_HEAD = 3;
const BRIEF_REST = 120;
const BRIEF_MAX_BYTES = 64 * 1024;
const MAX_LINE = 300;
const MAX_MERGES = 200; // a week's list; more than this is counted, not listed
// S62's tree (issue #878): every recorded merge of this repository, by plan session. The store keeps
// up to 5,000 merges (MAX_RECORDS); each read sends all of a session's, so Blue can open the older ones
// and Ctrl+F finds them, for at most HISTORY_SESSIONS sessions; the counts always cover all of them.
const HISTORY_SESSIONS = 300;
const GIT_EVERY_MS = 5 * MINUTE;
const GITHUB_EVERY_MS = 30 * MINUTE;
const GITHUB_PAGES = 3; // at most 3 of the 60 unauthenticated requests an hour, every 30 minutes
// Merges recorded with no title (this repository's older merge commits carry none, and the week's
// reading above never reaches them) get theirs from the same listing, walked back to its first page
// in the background: at most this many pages every GITHUB_EVERY_MS, so both readings together stay
// under half of the 60 requests an hour.
const TITLE_PAGES = 10;
const FETCH_TIMEOUT_MS = 20 * 1000;
const GIT_TIMEOUT_MS = 30 * 1000; // a git that hangs (a slow drive, a stuck helper) becomes a named failure

// A promise that refuses with code ETIMEDOUT after `ms`, so a hung call can't hold every later read.
function withLimit(ms, promise) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), ms); });
  return Promise.race([Promise.resolve(promise), limit]).finally(() => clearTimeout(timer));
}

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

function pad(n) { return String(n).padStart(2, '0'); }
function localDate(ms) { const t = new Date(ms); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; }
function errCode(e) { return String((e && e.code) || (e && e.name) || 'error').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'error'; }
function oneLine(v, max) {
  const s = String(v == null ? '' : v).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${sliceWhole(s, max - 1)}…` : s;
}

// A note line as the panel shows it: no heading marks or bullets, no control or invisible
// characters, one line, capped. Blank lines are dropped.
const HEADING_RE = /^\s*#+\s/;
const RAN_AT_RE = /^ran_at: (\d{4}-\d{2}-\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d)[ \t]*$/m;

// The note's front matter block (between its first two --- lines), or ''.
function frontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(String(text).replace(/^\ufeff/, ''));
  return m ? m[1].replace(/\r/g, '') : '';
}

function noteLine(raw) {
  const s = String(raw).replace(/^\s*#+\s*/, '').replace(/^\s*[-*]\s+/, '');
  return oneLine(s, MAX_LINE);
}

function stripFrontMatter(text) {
  const t = String(text).replace(/^\ufeff/, '');
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(t);
  return m ? t.slice(m[0].length) : t;
}

function createBrainRight(deps) {
  const d = deps || {};
  for (const name of ['fs', 'openVault', 'runGit', 'store']) {
    if (!d[name]) throw new Error(`brain-right: ${name} is required.`);
  }
  const fs = d.fs;
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};
  const fetchImpl = typeof d.fetch === 'function' ? withTimeout(d.fetch) : null;
  const src = {
    git: { ok: null, at: null, reason: null, lastTry: -Infinity },
    github: { ok: null, at: null, reason: null, lastTry: -Infinity },
  };
  let busy = null;
  // fillTitles: the pass in flight, when it last ran, the next page of the listing, why it stopped
  // (null while it is still going), and the merges a whole pass found no title for.
  const titles = { busy: null, lastTry: -Infinity, page: 1, reason: null, gaveUpOn: null };
  // The newest commit of the last git read that recorded everything it found; null until then, so
  // the first read (and the next one after any failure) takes the whole merge log.
  let gitSeen = null;
  // The last conflict git's reads found (a PR kept under another commit), named until a whole-log read.
  let gitConflict = null;

  // Each folder from the vault root down must be a real folder: lstat looks only at the last part.
  function linkFree(root, rel) {
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      const p = nodePath.join(root, ...parts.slice(0, i));
      let st;
      try { st = fs.lstatSync(p); } catch (e) { return e && e.code === 'ENOENT' ? 'missing' : errCode(e); }
      if (st.isSymbolicLink()) return `${parts.slice(0, i).join('/')} is a link, not followed`;
      if (!st.isDirectory()) return `${parts.slice(0, i).join('/')} is not a folder`;
    }
    return null;
  }

  // -> { state: 'ok', date, head, rest, cut } | { state: 'none', days } | { state: 'error', reason, detail, date? }
  function readBrief() {
    let v;
    try { v = d.openVault(); } catch (e) { return { state: 'error', reason: 'vault-not-readable', detail: errCode(e) }; }
    if (!v || v.ok !== true) return { state: 'error', reason: oneLine((v && v.reason) || 'vault-not-readable', 60), detail: oneLine((v && v.detail) || '', 160) };
    const chain = linkFree(v.root, BRIEF_DIR);
    if (chain === 'missing') return { state: 'none', days: BRIEF_DAYS };
    if (chain) return { state: 'error', reason: 'brief-not-readable', detail: oneLine(chain, 160) };
    const t = new Date(now());
    for (let back = 0; back < BRIEF_DAYS; back += 1) {
      // Calendar days, not 24-hour steps, so a clock change can't skip or repeat a day.
      const date = localDate(new Date(t.getFullYear(), t.getMonth(), t.getDate() - back, 12).getTime());
      const file = nodePath.join(v.root, ...BRIEF_DIR.split('/'), `${date}.md`);
      let st;
      try { st = fs.lstatSync(file); } catch (e) {
        if (e && e.code === 'ENOENT') continue;
        return { state: 'error', reason: 'brief-not-readable', date, detail: errCode(e) };
      }
      if (st.isSymbolicLink()) return { state: 'error', reason: 'brief-not-readable', date, detail: 'a link, not followed' };
      if (!st.isFile()) return { state: 'error', reason: 'brief-not-readable', date, detail: 'not a file' };
      if (st.size > BRIEF_MAX_BYTES) return { state: 'error', reason: 'brief-too-large', date, detail: `${st.size} bytes, over ${BRIEF_MAX_BYTES}` };
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'error', reason: 'brief-not-readable', date, detail: errCode(e) }; }
      const raw = stripFrontMatter(text).split(/\r?\n/)
        .map((r) => ({ text: noteLine(r), heading: HEADING_RE.test(r) }))
        // The note's own title repeats the date the panel already shows.
        .filter((l) => l.text && !/^Morning brief, \d{4}-\d{2}-\d{2}$/.test(l.text));
      // A heading never ends the head with nothing under it (Mako main's look on aeea7b4: a bare
      // "Merged overnight" as the third line): it moves to the rest with its lines.
      let headLen = Math.min(BRIEF_HEAD, raw.length);
      while (headLen > 0 && raw[headLen - 1].heading) headLen -= 1;
      const lines = raw.map((l) => l.text);
      const rest = lines.slice(headLen);
      const out = { state: 'ok', date, head: lines.slice(0, headLen), rest: rest.slice(0, BRIEF_REST), cut: Math.max(0, rest.length - BRIEF_REST) };
      // When the note was written (daily-notes.js front matter `ran_at`), so the panel can say how
      // old its advice is; a note without it (Blue's own) has none.
      const ran = RAN_AT_RE.exec(frontMatter(text));
      if (ran && ran[1] === date) out.ranAt = `${ran[1]} ${ran[2]}`;
      return out;
    }
    return { state: 'none', days: BRIEF_DAYS };
  }

  // -> null when every merge is recorded, else { reason, settled }. `settled` is true when every
  // merge the store refused is a conflict (the same PR under another commit), which a retry can't
  // change: the rest are recorded, so git's next read may start after them.
  function record(merges, source) {
    if (!merges.length) return null;
    let r;
    try { r = d.store.recordMerges(merges); } catch (e) { return { reason: `${source}: store-failed (${errCode(e)})`, settled: false }; }
    if (r && r.ok) return null;
    // One merge recorded under another commit refuses the whole batch: record the rest, and name
    // how many were refused.
    if (r && r.reason === 'merge-history-conflicting-merge') {
      // Each refusal is counted under its own reason, so a store that can't be written is never
      // reported as a commit mismatch.
      const reasons = new Map();
      const count = (why) => reasons.set(why, (reasons.get(why) || 0) + 1);
      // The store's own list sorts the batch first: a merge already kept under the same commit is
      // left out, one kept under another commit is counted as a conflict, and the rest (none of
      // which can conflict) go in as one batch, one read and one write, so a lasting conflict
      // doesn't cost one store write per merge in the whole log. A list that can't be read leaves
      // every merge to the one-by-one path below, which names the store's reason.
      const kept = new Map();
      try {
        const cur = d.store.list();
        if (cur && cur.ok === true) for (const x of cur.records) kept.set(`${x.repo.toLowerCase()}#${x.number}`, x);
      } catch (e) { log(`[brain] the merge store's list could not be read (${errCode(e)}); recording one by one`); }
      const rest = [];
      for (const m of merges) {
        const had = kept.get(`${String(m.repo).toLowerCase()}#${m.number}`);
        if (had && had.mergeSha !== m.mergeSha) count('merge-history-conflicting-merge');
        else if (!had || (had.title === null && m.title !== null)) rest.push(m);
      }
      let batch = null;
      if (rest.length && rest.length < merges.length) {
        try { batch = d.store.recordMerges(rest); } catch (e) { batch = null; }
      }
      const oneByOne = rest.length && !(batch && batch.ok) ? rest : [];
      for (const m of oneByOne) {
        let why = null;
        try {
          const one = d.store.recordMerge(m);
          if (!one || !one.ok) why = oneLine((one && one.reason) || 'store-failed', 60);
        } catch (e) { why = `store-failed (${errCode(e)})`; }
        if (why) count(why);
      }
      if (!reasons.size) return null;
      const refused = Array.from(reasons.values()).reduce((a, b) => a + b, 0);
      const list = Array.from(reasons, ([why, count]) => `${why} x${count}`).join(', ');
      const settled = reasons.size === 1 && reasons.has('merge-history-conflicting-merge');
      return { reason: `${source}: ${refused} merge${refused === 1 ? '' : 's'} not recorded (${list})`, settled };
    }
    return { reason: `${source}: not recorded (${oneLine((r && r.reason) || 'store-failed', 60)})`, settled: false };
  }

  async function fromGit() {
    let text;
    const from = gitSeen;
    // A failed read starts over from the whole log next time, so a merge is never skipped.
    gitSeen = null;
    // A whole-log read finds any conflict again, so only a range read carries the last one on.
    if (!from) gitConflict = null;
    try {
      text = await withLimit(GIT_TIMEOUT_MS, d.runGit(['log', '-z', '--first-parent', '--merges', `--format=${GIT_LOG_FORMAT}`, from ? `${from}..origin/main` : 'origin/main']));
    } catch (e) {
      // git's own first line (main.js runHelper keeps it as stderrExcerpt) says why, such as no origin/main.
      const said = e && typeof e.stderrExcerpt === 'string' ? oneLine(e.stderrExcerpt.split(/\r?\n/).find((l) => l.trim()) || '', 120) : '';
      return { ok: false, reason: `git-failed (${errCode(e)}${said ? `: ${said}` : ''})` };
    }
    const parsed = parseGitMergeLog(commander.REPO, String(text == null ? '' : text));
    if (!parsed.ok) return { ok: false, reason: oneLine(parsed.reason, 60) };
    const bad = record(parsed.merges.map((m) => Object.assign({}, m, { title: m.title === null ? null : oneLine(m.title, 512) || null })), 'git');
    // git log lists the newest first: its first commit is where the next read starts. A read that
    // found nothing new keeps the commit it started from. A merge the store refused for a reason a
    // retry might fix (a write that failed) keeps the next read on the whole log.
    if (!bad || bad.settled) {
      const newest = String(text == null ? '' : text).split('\0', 1)[0];
      gitSeen = /^[0-9a-f]{40}$/.test(newest) ? newest : from;
    }
    // A conflict stays named on every later read, though the range has moved past it, until a
    // whole-log read (the next start) finds it again or finds it gone.
    if (bad && bad.settled) gitConflict = bad.reason;
    if (bad) return { ok: false, reason: bad.reason };
    return gitConflict ? { ok: false, reason: gitConflict } : { ok: true };
  }

  async function fromGitHub(since) {
    if (!fetchImpl) return { ok: false, reason: 'no-fetch' };
    // Newest update first, page by page, until a page reaches a PR updated before `since` (a merge
    // in the week was updated in it too) or runs short; past GITHUB_PAGES the listing is partial and
    // says so (Codex P2 on b507ce0; daily-notes.js readGitHub reads the same way).
    const batch = [];
    let reached = false;
    try {
      for (let page = 1; page <= GITHUB_PAGES && !reached; page += 1) {
        const got = await commander.getJson(fetchImpl, `${commander.API}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`);
        if (!Array.isArray(got)) return { ok: false, reason: 'bad-response' };
        batch.push(...got);
        if (got.length < 100 || got.some((pr) => pr && Date.parse(pr.updated_at) < since)) reached = true;
      }
    } catch (e) {
      const code = e instanceof commander.ReadError ? e.code : 'internal-error';
      return { ok: false, reason: code };
    }
    const merges = [];
    for (const pr of batch) {
      if (!pr || typeof pr.merged_at !== 'string' || !(Date.parse(pr.merged_at) >= since)) continue;
      // Only merges into main: a PR merged into another PR's branch (issue #35) never reached it.
      if (!pr.base || pr.base.ref !== 'main') continue;
      merges.push({
        repo: commander.REPO,
        number: pr.number,
        mergeSha: pr.merge_commit_sha,
        mergedAt: pr.merged_at,
        // PR titles are text anyone with a PR can write: one line, cleaned (daily-notes.js safeTitle).
        title: typeof pr.title === 'string' ? safeTitle(pr.title) : null,
        branch: pr.head && typeof pr.head.ref === 'string' ? oneLine(pr.head.ref, 255) || null : null,
      });
    }
    const bad = record(merges, 'GitHub');
    if (bad) return { ok: false, reason: bad.reason };
    // Merges found are kept, but an incomplete listing is never shown as a complete read.
    return reached ? { ok: true } : { ok: false, reason: `partial (the listing stopped after ${GITHUB_PAGES} pages; older merges may be missing)` };
  }

  // This repository's stored merges that still have no title; [] when the store can't be read (the
  // history then names that itself).
  function untitled(cur) {
    if (!cur || cur.ok !== true) return [];
    const repo = commander.REPO.toLowerCase();
    return cur.records.filter((r) => r.title === null && r.repo.toLowerCase() === repo);
  }
  function untitledKey(list) { return list.map((r) => r.number).sort((a, b) => a - b).join(','); }

  // Gives stored merges without a title the one GitHub has. Only the title of a merge already
  // stored under the same merge commit is filled in: this never adds a merge or changes another
  // field. Newest PR first; a pass that stops at TITLE_PAGES, or on a failure, goes on from that
  // page next time. A PR closed meanwhile only moves later ones further down, so none is skipped.
  // Merges a whole pass found nothing for are not asked about again until another one is missing.
  // Never rejects; resolves when this round is over.
  function fillTitles(cur = storeList()) {
    if (titles.busy) return titles.busy;
    const t = now();
    const missing = untitled(cur);
    if (!missing.length || untitledKey(missing) === titles.gaveUpOn) return Promise.resolve();
    if (t - titles.lastTry < GITHUB_EVERY_MS) return Promise.resolve();
    titles.lastTry = t;
    titles.busy = (async () => {
      const stop = (reason) => {
        if (titles.reason !== reason) log(`[brain] REFUSED: older merges' titles could not be read from GitHub (${reason})`);
        titles.reason = reason;
      };
      if (!fetchImpl) { stop('no-fetch'); return; }
      const want = new Map(missing.map((r) => [r.number, r]));
      try {
        for (let i = 0; i < TITLE_PAGES && want.size; i += 1) {
          const got = await commander.getJson(fetchImpl, `${commander.API}/pulls?state=closed&base=main&sort=created&direction=desc&per_page=100&page=${titles.page}`);
          if (!Array.isArray(got)) { stop('bad-response'); return; }
          const found = [];
          for (const pr of got) {
            const had = pr && want.get(pr.number);
            if (!had || pr.merge_commit_sha !== had.mergeSha || typeof pr.title !== 'string') continue;
            const title = safeTitle(pr.title);
            if (title) found.push({ repo: had.repo, number: had.number, mergeSha: had.mergeSha, mergedAt: had.mergedAt, branch: had.branch, title });
          }
          const bad = record(found, 'GitHub');
          if (bad) { stop(bad.reason); return; }
          for (const f of found) want.delete(f.number);
          if (got.length < 100) {
            // The listing's end: what is still missing has no title there.
            titles.page = 1;
            titles.gaveUpOn = untitledKey(Array.from(want.values()));
            break;
          }
          titles.page += 1;
        }
        if (!want.size) titles.page = 1;
        titles.reason = null;
      } catch (e) { stop(e instanceof commander.ReadError ? e.code : `internal-error (${errCode(e)})`); }
    })().finally(() => { titles.busy = null; });
    return titles.busy;
  }

  // What the panel says about missing titles: how many, and whether Mako is still asking.
  function titlesLeft(cur) {
    const missing = untitled(cur);
    if (!missing.length) return { missing: 0, state: 'done' };
    if (titles.reason) return { missing: missing.length, state: 'failed', reason: oneLine(titles.reason, 80) };
    return { missing: missing.length, state: untitledKey(missing) === titles.gaveUpOn ? 'none' : 'asking' };
  }

  async function refresh(kind, every, fn, since) {
    const s = src[kind];
    const t = now();
    if (t - s.lastTry < every) return;
    s.lastTry = t;
    let r;
    try { r = await fn(since); } catch (e) { r = { ok: false, reason: `internal-error (${errCode(e)})` }; }
    s.ok = r.ok;
    if (r.ok) { s.at = new Date(t).toISOString(); s.reason = null; }
    else {
      if (s.reason !== r.reason) log(`[brain] REFUSED: this week's merges could not be read from ${kind === 'git' ? 'git' : 'GitHub'} (${r.reason})`);
      s.reason = r.reason;
    }
  }

  function storeList() {
    try { return d.store.list(); } catch (e) { return { ok: false, reason: `store-failed (${errCode(e)})` }; }
  }

  function weekMerges(since, cur) {
    if (!cur || cur.ok !== true) return { ok: false, reason: oneLine((cur && cur.reason) || 'store-failed', 60), items: [], total: 0 };
    const repo = commander.REPO.toLowerCase();
    const week = cur.records
      .filter((r) => r.repo.toLowerCase() === repo && Date.parse(r.mergedAt) >= since)
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt) || b.number - a.number);
    return {
      ok: true,
      total: week.length,
      items: week.slice(0, MAX_MERGES).map((r) => ({ number: r.number, title: r.title === null ? null : oneLine(r.title, 200), session: r.session, mergedAt: r.mergedAt })),
    };
  }

  // The merged-work history (S62's tree, app/merge-history.js buildTree): this repository's sessions,
  // newest first, each with its count and merges. A store that can't be read is named.
  function history(cur) {
    if (!cur || cur.ok !== true) return { ok: false, reason: oneLine((cur && cur.reason) || 'store-failed', 60), total: 0, sessions: [] };
    const repo = commander.REPO.toLowerCase();
    let node;
    try { node = buildTree(cur.records.filter((r) => r.repo.toLowerCase() === repo))[0]; } catch (e) { return { ok: false, reason: `tree-failed (${errCode(e)})`, total: 0, sessions: [] }; }
    if (!node) return { ok: true, total: 0, sessions: [] };
    return {
      ok: true,
      total: node.count,
      titles: titlesLeft(cur),
      sessionCount: node.sessions.length,
      sessions: node.sessions.slice(0, HISTORY_SESSIONS).map((s) => ({
        id: s.id,
        count: s.count,
        lastMergedAt: s.lastMergedAt,
        // A title that is only blanks or control characters is sent as unknown (null), never as ''.
        merges: s.merges.map((m) => ({ number: m.number, title: m.title === null ? null : oneLine(m.title, 200) || null, mergedAt: m.mergedAt })),
      })),
    };
  }

  function sources() {
    const out = {};
    for (const k of Object.keys(src)) out[k] = { ok: src[k].ok, at: src[k].at, reason: src[k].reason };
    return out;
  }

  // -> { ok: true, brief, merges: { ok, total, items, since, sources, reason? },
  //      history: { ok, total, titles?: { missing, state, reason? }, sessionCount?, sessions: [{ id, count, lastMergedAt, merges }], reason? } }. One read at a time:
  // a second call while one runs gets the same answer.
  function read() {
    if (busy) return busy;
    busy = (async () => {
      // The brief is a local file, read first so a git or network failure can't stop it. The answer
      // still waits for both sources, at most GIT_TIMEOUT_MS and FETCH_TIMEOUT_MS, and the panel
      // shows "not read yet" until then.
      let brief;
      try { brief = readBrief(); } catch (e) { brief = { state: 'error', reason: 'internal-error', detail: errCode(e) }; }
      const since = now() - WEEK_MS;
      await refresh('git', GIT_EVERY_MS, fromGit, since);
      await refresh('github', GITHUB_EVERY_MS, fromGitHub, since);
      const cur = storeList();
      // Not waited for: the panel shows now, and a later read shows the titles found.
      fillTitles(cur);
      const merges = Object.assign(weekMerges(since, cur), { since: new Date(since).toISOString(), sources: sources() });
      return { ok: true, brief, merges, history: history(cur) };
    })().finally(() => { busy = null; });
    return busy;
  }

  return { read, readBrief, fillTitles };
}

// fetch with a time limit: a stalled connection aborts, and getJson reports it as network-error.
function withTimeout(fetchImpl) {
  return (url, opts) => {
    const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
    return fetchImpl(url, timeout ? { ...(opts || {}), signal: timeout } : opts);
  };
}

module.exports = {
  createBrainRight, stripFrontMatter, noteLine,
  BRIEF_DIR, BRIEF_DAYS, BRIEF_HEAD, BRIEF_REST, BRIEF_MAX_BYTES, MAX_MERGES, HISTORY_SESSIONS, GIT_EVERY_MS, GIT_TIMEOUT_MS, GITHUB_PAGES, TITLE_PAGES, withLimit, GITHUB_EVERY_MS, WEEK_MS,
};
