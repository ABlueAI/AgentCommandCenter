'use strict';
// S95: the build mode reader for the daily main chat (docs/PLAN-1.1.md "S95
// details", "What S95 changes outside the app"). The app writes each repository's mode to
// `build-modes.json` in Mako's userData folder (build-mode-store.js); the PR sweeper and the
// all-day runner are claude.ai routines Mako can't change, so the main chat (the one Mako main, AGENTS.md
// "Who does what"; the H1 commander is dropped, D-129) reads the mode with this script and applies it, as D-114's end is applied today.
//
// Run: node app/build-mode-read.js --file <absolute path to build-modes.json> --repo <name>
//        [--repo <name> ...] [--applied <name>=<off|steady|full_tilt> ...]
//
// `--applied` is the mode the reader last applied to the sweeper and the lanes for that repository.
// Output: one line of JSON, the shape `report` returns, plus `ok`. Each repository gets a
// `mergeListLine` for the evening merge list:
//   - in force and applied agree:  "Build mode <repo>: Full tilt until 2026-12-16 (applied: full tilt)"
//   - they differ (an end date passed, or a mode never applied): a NOT READY line naming both
//   - the mode can't be read (no file at --file, a damaged file, an unknown mode, a mode with no
//     valid end date):
//     a NOT READY line, and `newLanes: false`, so the reader starts no new lane and never carries
//     on in the last mode it read. The app itself shows steady with a notice in that case
//     (build-mode.js effectiveMode); a reader outside the app refuses instead.
// Exit code 0 when every repository is readable and applied as in force, 1 when any line is
// NOT READY, 2 on a usage error (nothing read).

const fs = require('fs');
const path = require('path');
const bm = require('./build-mode');
const { createBuildModeStore } = require('./build-mode-store');

const cut = (s, n) => String(s).slice(0, n);
const labelOf = (id) => (bm.MODE_IDS.includes(id) ? bm.MODES[id].label.toLowerCase() : 'unknown');

// One repository. `stored` is what build-mode-store.js read() returned for it (undefined, a record,
// or { unreadable }); `applied` the mode id the reader last applied, or undefined.
function repoReport(repo, stored, applied, now) {
  const eff = bm.effectiveMode(stored, now);
  // effectiveMode shows steady with a notice for anything it can't trust. An expired end date is
  // a real reading (steady is the mode in force); every other notice means the mode can't be read.
  const unreadable = eff.notice !== null && eff.expired !== true;
  const out = {
    repo,
    stored: stored === undefined ? null : (stored && typeof stored.unreadable === 'string'
      ? { unreadable: cut(stored.unreadable, 200) } : { mode: stored && stored.mode, ends: stored && stored.ends }),
    readable: !unreadable,
    inForce: unreadable ? null : eff.mode,
    ends: unreadable ? null : eff.ends,
    lanes: unreadable ? null : eff.limits.lanes,
    sweeper: unreadable ? null : eff.limits.sweeper,
    expired: eff.expired === true,
    applied: applied === undefined ? null : applied,
    newLanes: !unreadable,
    notReady: false,
    mergeListLine: '',
  };
  if (unreadable) {
    out.notReady = true;
    // The app's notice ends "so it shows steady"; outside the app nothing is shown as steady.
    const why = eff.notice.replace(/,? so it shows steady\.$/, '');
    out.mergeListLine = `NOT READY: build mode for ${repo} not readable (${cut(why, 200)}): no new lane starts until it can be read.`;
    return out;
  }
  const line = bm.describe(eff);
  if (out.applied !== eff.mode) {
    out.notReady = true;
    const why = eff.expired ? ` (${cut(eff.notice, 120)})` : '';
    const was = out.applied === null ? 'no mode reported as applied' : `${labelOf(out.applied)} applied`;
    out.mergeListLine = `NOT READY: build mode mismatch for ${repo}: ${line} in force${why}, ${was} to the sweeper and lanes; apply ${labelOf(eff.mode)}.`;
    return out;
  }
  out.mergeListLine = `Build mode ${repo}: ${line} (applied: ${labelOf(out.applied)}).`;
  return out;
}

// readRepo(repo): build-mode-store.js read(); a throw counts as unreadable for that repository.
function report({ readRepo, repos, applied, now }) {
  const rows = repos.map((repo) => {
    let stored;
    try { stored = readRepo(repo); } catch (e) { stored = { unreadable: cut((e && e.message) || 'the read failed', 200) }; }
    return repoReport(repo, stored, applied[repo], now);
  });
  return {
    repos: rows,
    newLanes: rows.every((r) => r.newLanes),
    notReady: rows.some((r) => r.notReady),
    mergeListLines: rows.map((r) => r.mergeListLine),
  };
}

class UsageError extends Error {}

function parseArgs(argv) {
  const out = { file: null, repos: [], applied: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--file' || a === '--repo' || a === '--applied') {
      if (typeof v !== 'string' || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      i++;
      if (a === '--file') {
        if (out.file !== null) throw new UsageError('--file given twice');
        if (!path.isAbsolute(v)) throw new UsageError('--file must be an absolute path');
        out.file = v;
      } else if (a === '--repo') {
        if (!out.repos.includes(v)) out.repos.push(v);
      } else {
        const m = /^([^=]+)=(.+)$/.exec(v);
        if (!m || !bm.MODE_IDS.includes(m[2])) throw new UsageError(`--applied takes <repo>=<${bm.MODE_IDS.join('|')}>`);
        if (Object.prototype.hasOwnProperty.call(out.applied, m[1])) throw new UsageError(`--applied given twice for ${cut(m[1], 100)}`);
        out.applied[m[1]] = m[2];
      }
    } else {
      throw new UsageError(`unknown argument ${cut(a, 60)}`);
    }
  }
  if (out.file === null) throw new UsageError('--file is required');
  if (out.repos.length === 0) throw new UsageError('name at least one --repo');
  for (const r of Object.keys(out.applied)) {
    if (!out.repos.includes(r)) throw new UsageError(`--applied names ${cut(r, 100)}, which no --repo names`);
  }
  return out;
}

function main(argv, write, now) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    write(JSON.stringify({ ok: false, error: 'usage', message: e.message }) + '\n');
    return 2;
  }
  const store = createBuildModeStore({ file: opts.file, now: () => now });
  // The store reads a missing file as "nothing set" (steady), which is right inside the app. Here a
  // missing file is more often a wrong --file or the other Mako copy's folder, so it is not
  // readable: a reader that took it as steady could start lanes while Blue had set Off.
  let readRepo = store.read;
  try { fs.lstatSync(opts.file); } catch (e) {
    const why = e && e.code === 'ENOENT'
      ? 'no build-modes.json at that --file path: a wrong path, the other Mako copy\'s folder, or no mode ever set there (set one once with the top bar\'s switch)'
      : `the file can't be read (${e && e.code ? e.code : 'error'})`;
    readRepo = () => ({ unreadable: why });
  }
  const r = report({ readRepo, repos: opts.repos, applied: opts.applied, now });
  write(JSON.stringify({ ok: !r.notReady, ...r }) + '\n');
  return r.notReady ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), (s) => process.stdout.write(s), new Date());
}

module.exports = { repoReport, report, parseArgs, main, UsageError };
