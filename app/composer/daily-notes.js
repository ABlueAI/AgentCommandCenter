'use strict';
// S84: the morning brief and the evening summary (docs/COMPOSER-V1.md "V11"; docs/COMPOSER-BRIEFS.md).
//
// Two timed jobs, written as fixed code paths, never a model loop:
//   brief    7:30   what merged overnight, what waits on Blue, usage, the first thing to do
//   summary  22:00  each PR merged today, anything still blocked, and D-113's two sections
//                   ("Proposals" and "How adopted OSS landed")
// Each writes one vault note (Mako/Briefs/<date>.md, Mako/Summaries/<date>.md); vault-knows.js shows
// them in "What Mako knows" and the brain tab's "Right now" shows each job's state.
//
// The vault note is the record that a job ran: a tick runs a job only when its latest scheduled
// time has passed and that day's note is missing, so a second tick, a restart or two Mako copies
// never write it twice (the write refuses to replace an existing note).
//
// Failure paths (docs/PLAN-1.1.md "S51 details", S84), each tested in daily-notes.test.js:
//   * GitHub can't be read: the job is tried again every RETRY_MS (the panels say "retrying" with the
//     code); after GITHUB_TRIES failed tries the note is written and says so with the fixed error
//     code (commander-read.js's ERRORS) and how to run it again, never an empty brief;
//   * Mako closed or the PC asleep at the job's time: the one-minute tick (which also runs at
//     start-up and fires again when the PC wakes) runs the latest missed run late and the note says
//     "late (Mako was not running at 7:30)"; an older run with no note is shown as
//     "missed (Mako was not running)" (once an even older note shows the job was running by then),
//     never run for a past day;
//   * the vault can't be written: the job's state is "failed" with the reason, and it is tried again
//     at most once every RETRY_MS.
//
// Guards:
//   * GitHub is read through the public REST API with no token (commander-read.js's getJson), so
//     this module holds no credential and can't write to GitHub;
//   * PR titles are text anyone with a PR can write. Each is cut to one line, stripped of control
//     and invisible characters and of the characters Markdown and Obsidian turn into links, HTML or
//     code ([ ] < > ` | and a leading #), and written in quotes after its PR number;
//   * it writes only Mako/Briefs/<date>.md and Mako/Summaries/<date>.md, each folder checked to be a
//     real folder (not a link or junction) from the vault down, through a temporary file renamed
//     into place, and never over an existing note.
//
// Dependencies are passed in (fs, fetch, clock, vault, usage), so daily-notes.test.js runs both jobs
// against fixture GitHub data, a fake clock and a temporary vault.

const nodePath = require('path');
const { isAgentLogin } = require('../../.github/scripts/agent-logins.js');
const commander = require('../commander-read');
const { sliceWhole } = require('../slice-whole');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TICK_MS = MINUTE;
const RETRY_MS = 10 * MINUTE;
const LATE_AFTER_MS = 5 * MINUTE; // a run more than this after its time is marked late
const MISSED_DAYS = 7;
const MAX_TITLE = 100;
const MAX_LIST = 15; // PR lines per section; the rest are counted
const MAX_CLOSED_PAGES = 5;
const MAX_FILE_CHECKS = 10; // merged PRs whose files are read for "How adopted OSS landed"
const USAGE_STALE_MS = 6 * HOUR;
const GITHUB_TRIES = 3; // a failed GitHub read is tried again RETRY_MS later; the note names the failure only after this many
const FETCH_TIMEOUT_MS = 20 * 1000; // a stalled read becomes network-error instead of holding the job
const HEAD_BYTES = 1024; // noteState reads only this much of a note (its front matter)

const JOBS = Object.freeze({
  brief: Object.freeze({ id: 'brief', name: 'Morning brief', hour: 7, minute: 30, dir: 'Mako/Briefs' }),
  summary: Object.freeze({ id: 'summary', name: 'Evening summary', hour: 22, minute: 0, dir: 'Mako/Summaries' }),
});
const JOB_IDS = Object.freeze(['brief', 'summary']);

// Labels that hold an open PR, in the order the summary names them.
const BLOCKING_LABELS = Object.freeze([
  ['needs-blue', 'asks you a question'],
  ['hold', 'held by you'],
  ['waits-for-merge', 'waits for another PR to merge'],
  ['builds-ahead', 'builds ahead on an unmerged PR'],
]);

// S91 (the claim check) says every claim that reaches Blue shows Codex's verdict or a visible "not
// cross-checked (reason)". Its live wiring for these notes is issue #666, so each note says so.
const NOT_CROSS_CHECKED = 'Not cross-checked (Codex\'s cross-check of these lines is wired by issue #666).';
const OSS_RECORD = /^docs\/decisions\/OSS-[A-Za-z0-9._-]+\.md$/;

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

function pad(n) { return String(n).padStart(2, '0'); }

// The PC's local time. Tests pass their own clock with the same two functions.
const LOCAL_CLOCK = Object.freeze({
  parts(ms) { const t = new Date(ms); return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), mi: t.getMinutes() }; },
  at(y, mo, d, h, mi) { return new Date(y, mo - 1, d, h, mi, 0, 0).getTime(); },
});

function dateOf(clock, ms) { const p = clock.parts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; }
function hhmm(clock, ms) { const p = clock.parts(ms); return `${pad(p.h)}:${pad(p.mi)}`; }
function jobTime(job) { return `${pad(job.hour)}:${pad(job.minute)}`; }

// The job's scheduled time on the local day `daysBack` days before `now`'s day.
function scheduledAt(clock, job, now, daysBack) {
  const p = clock.parts(now);
  // Day arithmetic on the calendar, not by subtracting 24 hours, so a clock change keeps 7:30 at 7:30.
  const base = new Date(Date.UTC(p.y, p.mo - 1, p.d) - daysBack * DAY);
  return clock.at(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), job.hour, job.minute);
}

// The latest scheduled time at or before now, and the earlier ones within MISSED_DAYS.
// -> { latest: { at, date }, earlier: [{ at, date }] }, newest first.
function occurrences(clock, job, now) {
  const out = [];
  for (let back = 0; back <= MISSED_DAYS + 1 && out.length < MISSED_DAYS + 1; back += 1) {
    const at = scheduledAt(clock, job, now, back);
    if (at <= now) out.push({ at, date: dateOf(clock, at) });
  }
  return { latest: out[0], earlier: out.slice(1, MISSED_DAYS + 1) };
}

// A PR title, safe to write in a note: one line, no control or invisible characters, nothing that
// Markdown or Obsidian would make a link, HTML, code or a heading.
function safeTitle(raw) {
  let s = String(raw == null ? '' : raw).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/[[\]<>`|]/g, ' ').replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
  // Obsidian links a bare URL by itself: break the scheme so a title can't carry a live link.
  s = s.replace(/([A-Za-z][A-Za-z0-9+.-]*):\/\//g, '$1: //');
  if (!s) return '(no title)';
  return s.length > MAX_TITLE ? `${sliceWhole(s, MAX_TITLE - 1)}…` : s;
}

const labelsOf = (pr) => (Array.isArray(pr && pr.labels) ? pr.labels : []).map((l) => String((l && l.name) || ''));
const time = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };
const prLine = (pr) => `#${Number(pr.number)} "${safeTitle(pr.title)}"`;
const fromThisRepo = (pr) => !!(pr && pr.head && pr.head.repo && pr.head.repo.full_name === commander.REPO);
const byNumber = (a, b) => Number(a.number) - Number(b.number);

function capped(lines, max = MAX_LIST) {
  if (lines.length <= max) return lines;
  return lines.slice(0, max).concat([`and ${lines.length - max} more`]);
}

// ---------------------------------------------------------------------------------------------
// GitHub

// -> { ok: true, open, merged, partial } or { ok: false, error, status }. merged: PRs merged at or
// after `since` and before `until` (the job's scheduled time, so a note run late doesn't take merges
// that belong to the next one). `since` bounds the closed-PR listing: pages (newest update first)
// are read until one reaches a PR updated before it.
async function readGitHub(fetchImpl, since, until) {
  fetchImpl = withTimeout(fetchImpl);
  try {
    const open = await commander.getAll(fetchImpl, `${commander.API}/pulls?state=open`);
    const closed = [];
    let reached = false;
    for (let page = 1; page <= MAX_CLOSED_PAGES && !reached; page += 1) {
      const batch = await commander.getJson(fetchImpl, `${commander.API}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
      closed.push(...batch);
      if (batch.length < 100 || batch.some((pr) => time(pr.updated_at) < since)) reached = true;
    }
    const merged = closed.filter((pr) => pr && typeof pr.merged_at === 'string' && time(pr.merged_at) >= since && time(pr.merged_at) < until).sort(byNumber);
    return { ok: true, open: open.filter(fromThisRepo), merged, partial: !reached };
  } catch (e) {
    return readFailure(e);
  }
}

// A ReadError keeps its fixed code; anything else (a bug here, no fetch at all) is internal-error
// with its message kept for the log, so a code fault never reads as a GitHub outage.
function readFailure(e) {
  if (e instanceof commander.ReadError && commander.ERRORS.includes(e.code)) return { ok: false, error: e.code, status: Number.isInteger(e.status) ? e.status : 0 };
  return { ok: false, error: 'internal-error', status: 0, message: oneLine(e && e.message ? e.message : String(e), 200) };
}

function oneLine(v, max) {
  const t = String(v == null ? '' : v).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${sliceWhole(t, max - 1)}…` : t;
}

// fetch with a time limit: a stalled connection aborts, and getJson reports it as network-error.
function withTimeout(fetchImpl) {
  if (typeof fetchImpl !== 'function') return fetchImpl;
  return (url, opts) => {
    const timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
    return fetchImpl(url, timeout ? { ...(opts || {}), signal: timeout } : opts);
  };
}

// Merged PRs that add or change a docs/decisions/OSS-*.md record. -> { ok, prs, unchecked } or
// { ok: false, error }.
async function readOssLandings(fetchImpl, merged) {
  fetchImpl = withTimeout(fetchImpl);
  const prs = [];
  const checked = merged.filter((_, i) => i < MAX_FILE_CHECKS);
  let unchecked = merged.length - checked.length;
  try {
    for (const pr of checked) {
      const files = await commander.getJson(fetchImpl, `${commander.API}/pulls/${Number(pr.number)}/files?per_page=100&page=1`);
      // A PR with more files than one page holds is counted as not checked, never read in part.
      if (files.length >= 100) { unchecked += 1; continue; }
      // Names are text from a merged PR: only plain record names are matched, and each is cleaned.
      const records = files.map((f) => String((f && f.filename) || '')).filter((f) => OSS_RECORD.test(f)).map(safeTitle);
      if (records.length) prs.push({ pr, records });
    }
  } catch (e) {
    return readFailure(e);
  }
  return { ok: true, prs, unchecked };
}

// ---------------------------------------------------------------------------------------------
// What the notes say (pure)

// Open agent PRs, sorted: { ready: marked ready (not a draft), asks: labelled needs-blue,
// blocked: [{ pr, why }] }. Only PR state and labels are read, never a PR's body, so no text on a PR
// decides what Mako says is ready.
function classify(open) {
  const agentPRs = open.filter((pr) => pr && isAgentLogin(pr.user && pr.user.login) && !labelsOf(pr).includes('runner-status')).sort(byNumber);
  const ready = agentPRs.filter((pr) => pr.draft === false && !BLOCKING_LABELS.some(([l]) => labelsOf(pr).includes(l)));
  const asks = agentPRs.filter((pr) => labelsOf(pr).includes('needs-blue'));
  const blocked = [];
  for (const pr of agentPRs) {
    const why = BLOCKING_LABELS.filter(([l]) => labelsOf(pr).includes(l)).map(([, w]) => w);
    if (why.length) blocked.push({ pr, why: why.join(', ') });
  }
  return { ready, asks, blocked };
}

function usageLine(usage, now, clock) {
  if (!usage || usage.ok !== true) return `Usage: unavailable (${(usage && usage.reason) || 'usage-file-unreadable'}).`;
  const parts = [];
  const when = (ms) => (dateOf(clock, ms) === dateOf(clock, now) ? hhmm(clock, ms) : `${dateOf(clock, ms)} ${hhmm(clock, ms)}`);
  const win = (name, w) => { if (w) parts.push(`${name} ${w.usedPercentage}% used, resets ${when(w.resetsAt * 1000)}`); };
  win('5-hour window', usage.fiveHour);
  win('7-day window', usage.sevenDay);
  const age = now - usage.capturedAt;
  const asOf = age > USAGE_STALE_MS ? ` (as of ${dateOf(clock, usage.capturedAt)} ${hhmm(clock, usage.capturedAt)}, the last Claude Code session's reading)` : '';
  return `Usage: ${parts.join('; ')}${asOf}.`;
}

function firstThing(c) {
  if (c.ready.length) return `First: review and merge ${prLine(c.ready[0])}, marked ready (check its TLDR's READY TO MERGE line first).`;
  if (c.asks.length) return `First: answer the question on ${prLine(c.asks[0])}.`;
  return 'First: no agent PR on GitHub waits on you (Dependabot and other non-agent PRs are not listed here).';
}

function front(job, date, ranAt, late, github, clock) {
  return [
    '---',
    `mako-note: ${job.id}`,
    `date: ${date}`,
    `ran_at: ${dateOf(clock, ranAt)} ${hhmm(clock, ranAt)}`,
    `late: ${late ? 'true' : 'false'}`,
    `github: ${github}`,
    '---',
    '',
  ];
}

const bullets = (lines, none) => (lines.length ? capped(lines).map((l) => `- ${l}`) : [`- ${none}`]);

function lateLine(job, clock, firstTry, ranAt) {
  return `Late (Mako was not running at ${jobTime(job)}); ran at ${hhmm(clock, Number.isFinite(firstTry) ? firstTry : ranAt)}.`;
}

// -> the note's text. gh: readGitHub's answer for merges since the last evening summary.
function briefText({ date, ranAt, scheduled, gh, usage, clock, firstTry, tries }) {
  const job = JOBS.brief;
  // Late only when the first try was late (Mako was closed or asleep), never because GitHub retries
  // pushed the write later.
  const late = (Number.isFinite(firstTry) ? firstTry : ranAt) - scheduled > LATE_AFTER_MS;
  const out = front(job, date, ranAt, late, gh.ok ? 'ok' : gh.error, clock);
  out.push(`# Morning brief, ${date}`, '');
  if (!gh.ok) {
    // Never an empty brief: the failure is the first line, with its code (issue #720: no "could not
    // be read at first" line before it, which would suggest a later try worked).
    out.push(`GitHub could not be read (${gh.error}${gh.status ? `, HTTP ${gh.status}` : ''}) after ${GITHUB_TRIES} tries ${RETRY_MS / MINUTE} minutes apart: what merged and what waits on you are unknown, not empty. Delete this note to run the brief again.`);
    if (late) out.push(lateLine(job, clock, firstTry, ranAt));
    out.push(usageLine(usage, ranAt, clock), '');
    return out.join('\n');
  }
  if (late) out.push(lateLine(job, clock, firstTry, ranAt), '');
  if (tries > 1) out.push(`Written at ${hhmm(clock, ranAt)}, after ${tries} tries (GitHub could not be read at first).`, '');
  const c = classify(gh.open);
  out.push(firstThing(c));
  out.push(usageLine(usage, ranAt, clock), '');
  out.push('## Merged overnight', ...bullets(gh.merged.map(prLine), 'none'));
  if (gh.partial) out.push('- (the listing stopped early: older merges may be missing)');
  out.push('', '## Waits on you');
  out.push(...bullets([
    ...c.ready.map((pr) => `${prLine(pr)}: marked ready, for your merge`),
    ...c.asks.map((pr) => `${prLine(pr)}: asks you a question`),
  ], 'nothing'));
  out.push('', 'PR titles are quoted as written on GitHub. Ready means marked ready on GitHub; each PR\'s TLDR says whether it is READY TO MERGE.');
  out.push(NOT_CROSS_CHECKED, '');
  return out.join('\n');
}

function summaryText({ date, ranAt, scheduled, gh, oss, clock, firstTry, tries }) {
  const job = JOBS.summary;
  // Late only when the first try was late (Mako was closed or asleep), never because GitHub retries
  // pushed the write later.
  const late = (Number.isFinite(firstTry) ? firstTry : ranAt) - scheduled > LATE_AFTER_MS;
  const out = front(job, date, ranAt, late, gh.ok ? 'ok' : gh.error, clock);
  out.push(`# Evening summary, ${date}`, '');
  if (!gh.ok) {
    // The failure is the first line, as in the brief (issue #720).
    out.push(`GitHub could not be read (${gh.error}${gh.status ? `, HTTP ${gh.status}` : ''}) after ${GITHUB_TRIES} tries ${RETRY_MS / MINUTE} minutes apart: what merged and what is blocked are unknown, not empty. Delete this note to run the summary again.`);
    if (late) out.push(lateLine(job, clock, firstTry, ranAt));
    out.push('');
    return out.join('\n');
  }
  if (late) out.push(lateLine(job, clock, firstTry, ranAt), '');
  if (tries > 1) out.push(`Written at ${hhmm(clock, ranAt)}, after ${tries} tries (GitHub could not be read at first).`, '');
  const c = classify(gh.open);
  out.push(`${gh.merged.length} PR${gh.merged.length === 1 ? '' : 's'} merged since the morning brief; ${c.blocked.length} blocked.`, '');
  out.push('## Merged today', ...bullets(gh.merged.map(prLine), 'none'));
  if (gh.partial) out.push('- (the listing stopped early: older merges may be missing)');
  out.push('', '## Still blocked', ...bullets(c.blocked.map((b) => `${prLine(b.pr)}: ${b.why}`), 'nothing'));
  out.push('', '## Proposals');
  // D-113: at most 3 ideas, each cross-checked by Codex. Ideas need a model, and this job is fixed
  // code by design (V11), so it says where they will come from instead of leaving the section out.
  out.push('- none from Mako yet: proposals come from the Composer (S80) with Codex\'s cross-check (S91\'s lane); this job writes no ideas itself.');
  out.push('', '## How adopted OSS landed');
  if (!oss || oss.ok !== true) {
    out.push(`- unknown: the merged PRs' files could not be read (${(oss && oss.error) || 'internal-error'}).`);
  } else {
    out.push(...bullets(oss.prs.map((x) => `${prLine(x.pr)} changed ${x.records.join(', ')}`), 'no open-source record (docs/decisions/OSS-*.md) changed in today\'s merges'));
    if (oss.unchecked > 0) out.push(`- ${oss.unchecked} more merged PR${oss.unchecked === 1 ? '' : 's'} not checked (limit ${MAX_FILE_CHECKS})`);
  }
  out.push('', '## Claim sample');
  out.push(`- not scored: the weekly sample's score (checklist step 107) is wired by issue #666.`);
  out.push('', 'PR titles are quoted as written on GitHub.');
  out.push(NOT_CROSS_CHECKED, '');
  return out.join('\n');
}

// S11's usage file (usage/usage-file.js), read as main.js's usage panel reads it: size-capped, then
// validated numbers only. -> parseSnapshot's answer, or { ok: false, reason } for a missing or
// unreadable file.
function readUsageFile(fs, filePath) {
  const usageFile = require('../usage/usage-file');
  let st;
  try { st = fs.statSync(filePath); } catch (e) {
    return { ok: false, reason: errCode(e) === 'ENOENT' ? 'usage-file-missing' : 'usage-file-unreadable' };
  }
  if (st.size > usageFile.MAX_FILE_BYTES) return { ok: false, reason: 'usage-file-too-large' };
  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch { return { ok: false, reason: 'usage-file-unreadable' }; }
  return usageFile.parseSnapshot(text);
}

// ---------------------------------------------------------------------------------------------
// The runner

function errCode(e) { return e && typeof e.code === 'string' ? e.code : 'unknown'; }

function createDailyNotes(deps) {
  const d = deps || {};
  for (const name of ['fs', 'now', 'openVault', 'readUsage']) {
    if (!d[name]) throw new Error(`daily-notes: ${name} is required.`);
  }
  const fs = d.fs;
  const path = d.path || nodePath;
  const clock = d.clock || LOCAL_CLOCK;
  const log = typeof d.log === 'function' ? d.log : () => {};
  const fetchImpl = d.fetch;
  const failures = new Map(); // job id -> { date, at, reason, detail, attempts, firstAt }
  const running = new Set();
  const loggedUnreadable = new Set();
  let seq = 0;
  let timer = null;

  // The vault, never thrown: a throwing opener reads as not readable, with its code.
  function vault() {
    try { return d.openVault(); } catch (e) { return { ok: false, reason: 'vault-not-readable', detail: errCode(e) }; }
  }

  // Every folder from the vault down to the job's folder must be a real folder. -> { ok, dir } |
  // { ok: true, missing } (create false) | { ok: false, detail }.
  function jobFolder(root, job, create) {
    let cur = root;
    for (const part of job.dir.split('/')) {
      cur = path.join(cur, part);
      let st = null;
      try { st = fs.lstatSync(cur); } catch (e) {
        if (errCode(e) !== 'ENOENT') return { ok: false, detail: `${part}: ${errCode(e)}` };
      }
      if (st && (st.isSymbolicLink() || !st.isDirectory())) return { ok: false, detail: `${part} is a link or not a folder` };
      if (!st) {
        if (!create) return { ok: true, missing: true };
        try { fs.mkdirSync(cur); } catch (e) { return { ok: false, detail: `${part}: ${errCode(e)}` }; }
      }
    }
    return { ok: true, dir: cur };
  }

  // The note for one job and day: { state: 'present', late, github } | { state: 'absent' } |
  // { state: 'unreadable', detail }.
  function noteState(root, job, date) {
    const folder = jobFolder(root, job, false);
    if (!folder.ok) return { state: 'unreadable', detail: folder.detail };
    if (folder.missing) return { state: 'absent' };
    const file = path.join(folder.dir, `${date}.md`);
    let st;
    try { st = fs.lstatSync(file); } catch (e) {
      return errCode(e) === 'ENOENT' ? { state: 'absent' } : { state: 'unreadable', detail: errCode(e) };
    }
    if (st.isSymbolicLink() || !st.isFile()) return { state: 'unreadable', detail: `${date}.md is a link or not a file` };
    let head = '';
    let fd = null;
    try {
      // Only the front matter: a bounded read, so a huge file never stalls the main process.
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(HEAD_BYTES);
      const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
      head = buf.toString('utf8', 0, n);
    } catch (e) { return { state: 'unreadable', detail: errCode(e) }; } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* a close error doesn't change what was read */ } }
    }
    const late = /^late: true$/m.test(head);
    const gh = /^github: ([a-z-]+)$/m.exec(head);
    const ran = /^ran_at: (\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/m.exec(head);
    // A note with no `github:` line (one Blue wrote himself) is done, not a GitHub error.
    return { state: 'present', late, github: gh ? gh[1] : null, ranAt: ran ? ran[1] : null };
  }

  function writeNote(root, job, date, text) {
    const folder = jobFolder(root, job, true);
    if (!folder.ok) return { ok: false, reason: 'vault-folder', detail: folder.detail };
    const file = path.join(folder.dir, `${date}.md`);
    seq += 1;
    const tmp = `${file}.tmp-${process.pid}-${seq}`;
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
      // Never over an existing note: the whole note is put in place by a step that fails if the
      // name already exists (a hard link, or an exclusive copy where the vault's drive has no hard
      // links), so a second Mako copy or Blue's own note written meanwhile is kept.
      let already = false;
      try { fs.linkSync(tmp, file); } catch (e) {
        if (errCode(e) === 'EEXIST') already = true;
        else {
          try { fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL); } catch (e2) {
            if (errCode(e2) === 'EEXIST') already = true;
            else throw e2;
          }
        }
      }
      // The note is in place: a temporary file that won't go away is logged, not a failed write.
      try { fs.unlinkSync(tmp); } catch (e) { log(`[daily-notes] REFUSED: a temporary file was left in the vault (${path.basename(tmp)}: ${errCode(e)})`); }
      return already ? { ok: true, already: true } : { ok: true };
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* the temporary file may not exist; the refusal names the write */ }
      return { ok: false, reason: 'vault-write', detail: errCode(e) };
    }
  }

  // -> writeNote's answer, or { ok: false, reason: 'github', detail, retry: true } when GitHub
  // failed and the job has tries left (the note is written with the failure only on the last one).
  async function runJob(root, job, occ, now, attempt, firstTry) {
    const ranAt = now;
    let text;
    // The folder first: a vault that can't take the note never costs a GitHub read.
    const folder = jobFolder(root, job, true);
    if (!folder.ok) return { ok: false, reason: 'vault-folder', detail: folder.detail };
    const giveUp = attempt >= GITHUB_TRIES;
    const failed = (gh) => {
      log(`[daily-notes] REFUSED: GitHub could not be read for the ${occ.date} ${job.name.toLowerCase()} (${gh.error}${gh.message ? `: ${gh.message}` : ''}); try ${attempt} of ${GITHUB_TRIES}${giveUp ? ', the note says so' : `, trying again in ${RETRY_MS / MINUTE} minutes`}`);
      return giveUp ? null : { ok: false, reason: 'github', detail: `${gh.error}, try ${attempt} of ${GITHUB_TRIES}, next in ${RETRY_MS / MINUTE} minutes`, retry: true };
    };
    if (job.id === 'brief') {
      // Overnight: since the latest evening summary time before this brief.
      const since = scheduledAt(clock, JOBS.summary, occ.at, 1);
      const gh = await readGitHub(fetchImpl, since, occ.at);
      if (!gh.ok) { const r = failed(gh); if (r) return r; }
      let usage;
      try { usage = d.readUsage(); } catch (e) { usage = { ok: false, reason: `usage-read-failed: ${errCode(e)}` }; }
      text = briefText({ date: occ.date, ranAt, scheduled: occ.at, gh, usage, clock, firstTry, tries: attempt });
    } else {
      // Today: since this morning's brief time.
      const since = scheduledAt(clock, JOBS.brief, occ.at, 0);
      const gh = await readGitHub(fetchImpl, since, occ.at);
      if (!gh.ok) { const r = failed(gh); if (r) return r; }
      const oss = gh.ok ? await readOssLandings(fetchImpl, gh.merged) : null;
      text = summaryText({ date: occ.date, ranAt, scheduled: occ.at, gh, oss, clock, firstTry, tries: attempt });
      if (oss && oss.ok !== true) log(`[daily-notes] REFUSED: the merged PRs' files could not be read for the ${occ.date} summary (${oss.error}${oss.message ? `: ${oss.message}` : ''})`);
    }
    return writeNote(root, job, occ.date, text);
  }

  // One check: run each job whose latest time has passed and whose note is missing.
  // -> Promise<status()>.
  async function tick() {
    const now = d.now();
    const v = vault();
    if (!v || v.ok !== true) return status();
    for (const id of JOB_IDS) {
      const job = JOBS[id];
      if (running.has(id)) continue;
      const occ = occurrences(clock, job, now).latest;
      if (!occ) continue;
      const prior = failures.get(id);
      const samePrior = prior && prior.date === occ.date ? prior : null;
      if (samePrior && now - samePrior.at < RETRY_MS) continue;
      const ns = noteState(v.root, job, occ.date);
      if (ns.state === 'unreadable') {
        // Logged once per job, day and reason; the panels show it on every read.
        const key = `${id}:${occ.date}:${ns.detail}`;
        if (!loggedUnreadable.has(key)) {
          if (loggedUnreadable.size >= 100) loggedUnreadable.clear();
          loggedUnreadable.add(key);
          log(`[daily-notes] REFUSED: the ${occ.date} ${job.name.toLowerCase()} can't run: its note can't be read (${ns.detail})`);
        }
        continue;
      }
      if (ns.state !== 'absent') { failures.delete(id); continue; }
      const retry = samePrior && samePrior.reason === 'github' ? samePrior : null;
      const attempt = retry ? retry.attempts + 1 : 1;
      // The day's first try, whatever failed before (issue #720): a vault write that fails at 7:30
      // and works at 7:40 is not late, because Mako was running at 7:30.
      const firstTry = samePrior && Number.isFinite(samePrior.firstAt) ? samePrior.firstAt : now;
      running.add(id);
      try {
        const r = await runJob(v.root, job, occ, now, attempt, firstTry);
        if (r.ok) failures.delete(id);
        else if (r.retry) failures.set(id, { date: occ.date, at: now, reason: r.reason, detail: r.detail, attempts: attempt, firstAt: firstTry });
        else {
          failures.set(id, { date: occ.date, at: now, reason: r.reason, detail: r.detail, attempts: 0, firstAt: firstTry });
          log(`[daily-notes] REFUSED: the ${occ.date} ${job.name.toLowerCase()} was not saved (${r.reason}: ${r.detail})`);
        }
      } catch (e) {
        failures.set(id, { date: occ.date, at: now, reason: 'internal-error', detail: errCode(e), attempts: 0, firstAt: firstTry });
        log(`[daily-notes] REFUSED: the ${occ.date} ${job.name.toLowerCase()} failed (internal-error: ${errCode(e)})`);
      } finally {
        running.delete(id);
      }
    }
    return status();
  }

  // Each job's state for the panels, read from the notes and this run's failures.
  // -> { ok: true, jobs: [{ id, name, time, date, state, ranAt?, github?, detail? }], missed: [{ id, name, date }] }
  //  | { ok: false, reason, detail } when the vault can't be opened.
  // state: 'done' | 'late' | 'done-github-error' | 'waiting' (no run yet) | 'due' (the next tick
  //        runs it) | 'running' | 'retrying' (GitHub failed; tried again RETRY_MS later) |
  //        'failed' | 'unreadable'.
  function status() {
    const now = d.now();
    const v = vault();
    if (!v || v.ok !== true) return { ok: false, reason: (v && v.reason) || 'vault-not-readable', detail: (v && v.detail) || '' };
    const jobs = [];
    const missed = [];
    for (const id of JOB_IDS) {
      const job = JOBS[id];
      const { latest, earlier } = occurrences(clock, job, now);
      const today = dateOf(clock, now);
      const base = { id, name: job.name, time: jobTime(job) };
      const fail = failures.get(id);
      if (!latest) { jobs.push({ ...base, date: today, state: 'waiting' }); continue; }
      const ns = noteState(v.root, job, latest.date);
      const waitingToday = latest.date !== today; // today's time has not come yet
      if (running.has(id)) jobs.push({ ...base, date: latest.date, state: 'running' });
      else if (ns.state === 'present') {
        const state = ns.github && ns.github !== 'ok' ? 'done-github-error' : (ns.late ? 'late' : 'done');
        jobs.push({ ...base, date: latest.date, state, ranAt: ns.ranAt, github: ns.github, ...(waitingToday ? { next: today } : {}) });
      } else if (ns.state === 'unreadable') jobs.push({ ...base, date: latest.date, state: 'unreadable', detail: ns.detail });
      else if (fail && fail.date === latest.date && fail.reason === 'github') jobs.push({ ...base, date: latest.date, state: 'retrying', detail: fail.detail });
      else if (fail && fail.date === latest.date) jobs.push({ ...base, date: latest.date, state: 'failed', detail: `${fail.reason}: ${fail.detail}` });
      else jobs.push({ ...base, date: latest.date, state: 'due' }); // the next tick runs it
      // A day with no note counts as missed only when an older day in the window has one, so the
      // days before S84 first ran (or before the vault was chosen) are not called missed.
      const absent = earlier.map((occ) => noteState(v.root, job, occ.date).state === 'absent');
      const oldestNote = absent.lastIndexOf(false);
      earlier.forEach((occ, i) => { if (absent[i] && i < oldestNote) missed.push({ id, name: job.name, date: occ.date }); });
    }
    return { ok: true, jobs, missed };
  }

  // Ticks now (start-up) and every TICK_MS; an interval that fires late after the PC sleeps runs the
  // missed job then. Errors are logged, never thrown into the timer.
  function start(timers) {
    const t = timers || { setInterval, clearInterval };
    const safe = () => { tick().catch((e) => log(`[daily-notes] REFUSED: the check failed (internal-error: ${errCode(e)})`)); };
    safe();
    timer = t.setInterval(safe, TICK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return () => { t.clearInterval(timer); timer = null; };
  }

  return { tick, status, start, noteState };
}

module.exports = {
  NOT_CROSS_CHECKED, JOBS, JOB_IDS, TICK_MS, RETRY_MS, LATE_AFTER_MS, MISSED_DAYS, MAX_TITLE, MAX_FILE_CHECKS, LOCAL_CLOCK,
  createDailyNotes, occurrences, scheduledAt, safeTitle, classify, usageLine, briefText, summaryText,
  readGitHub, readOssLandings, readUsageFile, dateOf, GITHUB_TRIES, HEAD_BYTES,
};
