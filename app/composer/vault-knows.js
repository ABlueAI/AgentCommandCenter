'use strict';
// S82: "What Mako knows" (docs/COMPOSER-V1.md "V9"). Clicking the shark opens a panel with today's
// brief, recent decisions with dates, recent session notes, a plain-text vault search and "What
// Mako is unsure of". Every line links to the real file. This module reads; it never writes the
// vault (Topics, topics.js, is the one writer, and only under Mako/Topics/).
//
// Where it reads (S48's layout, one folder per project, D-169; docs/VAULT-MEMORY.md):
//   Mako/Briefs/<YYYY-MM-DD>.md                      today's brief (S84 writes it; until then none yet)
//   Mako/Projects/<project>/Decisions.md             S48's rollup for this app's project:
//                                                    "- <date> · <decision> · [[note|title]]" lines
//   Mako/Projects/<project>/Tasks/<year-month>/*.md  one note per finished task (S48), newest first
//   Mako/Topics/*.md                                 topic notes (topics.js), read for "Unsure" lines
// <project> is the one S48 files this app's own repository under: the `projects` map in each PC's
// vault-memory.json, else the repository's name (AgentCommandCenter). No other project's folder is
// read for the panel's lists (D-169: "An agent reads Mako/Shared plus its own project's folder, and
// no other project's."). A project folder that isn't there yet says so ("no vault notes yet"), and a
// config that can't be read is named, never shown as an empty list (issue #743).
//   docs/DECISIONS.md             Mako's own decisions log, from the app's repo folder (its "## date:
//                                 title" headings), passed in as repoDecisionsFile
//
// "What Mako is unsure of" (🤖 builder's default): every bullet under an "## Unsure" heading in a
// task or topic note, and every line that says "not verified", so a guess is never shown as a fact.
//
// Failure paths (docs/PLAN-1.1.md "S51 details", S82): a vault folder that isn't set, missing,
// unreadable, not a folder, or a network or device path gives { ok: false, reason, path, detail }
// and the panel shows "vault not readable" with the path and reason, never an empty panel. A file
// inside a readable vault that can't be read is named in `problems`, never skipped silently.
//
// Guards:
//   * no path comes from the renderer: the vault folder is the app's own setting (main.js), and a
//     link the page asks to open must be one this module served (servedLink), resolved again inside
//     the vault's real path;
//   * the walk never follows a symlink or junction (lstat), skips dot folders (.obsidian, .git,
//     .trash), reads only .md files, and stops at fixed caps on files, depth, bytes and time, saying
//     so ("partial") rather than hanging the app on a large vault;
//   * every text value is cut to a fixed length and stripped of control characters; the renderer
//     shows it as text only.
//
// Dependencies are passed in (fs, path, now), so the tests run against a fixture vault and can
// simulate failing reads (vault-knows.test.js).

const nodePath = require('path');
const { sliceWhole } = require('../slice-whole');
const vaultCore = require('../../scripts/lib/vault-memory-core');

const MAX_WALK_FILES = 5000;
const MAX_DEPTH = 12;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_SEARCH_BYTES = 64 * 1024 * 1024;
const SEARCH_BUDGET_MS = 800; // search runs in the main process: a short budget keeps pane output flowing
const OVERVIEW_BUDGET_MS = 800; // the panel's walk of the project's Tasks runs in main too: same reason
const MAX_RESULTS = 50;
const MAX_QUERY = 200;
const MAX_TEXT = 300;
const RECENT_NOTES = 10;
const RECENT_DECISIONS = 12;
const UNSURE_NOTES = 30;
const MAX_UNSURE = 20;
// A safety limit far above real notes (a real evening summary had 45 lines). A note longer than
// this is cut, and the panel says how many lines were left out, with the note's link (`more`).
const NOTE_LINES = 400;
const MAX_SERVED = 2000;
const MAX_PROBLEMS = 20;

const REASON = Object.freeze({
  NOT_SET: 'vault-not-set',
  NOT_READABLE: 'vault-not-readable',
  NETWORK: 'vault-network-path',
  NOT_ABSOLUTE: 'vault-not-absolute',
  QUERY: 'search-query-invalid',
  LINK: 'link-not-served',
});

const BRIEFS_DIR = 'Mako/Briefs';
const SUMMARIES_DIR = 'Mako/Summaries'; // S84's evening summaries (daily-notes.js)
const TOPICS_DIR = 'Mako/Topics';
// The app's own repository, and the project S48 files its notes under unless the config says
// otherwise (docs/VAULT-MEMORY.md "The vault's layout").
const APP_REPO = 'ABlueAI/AgentCommandCenter';
const DEFAULT_PROJECT = APP_REPO.split('/')[1];
const PROJECT_CONFIG = 'vault-memory.json';
const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/; // scripts/vault-memory.js REPO_RE

// eslint-disable-next-line no-control-regex
const INVISIBLE = [[0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]
  .map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join('');
const CONTROL_RE = new RegExp(`[\\x00-\\x08\\x0b-\\x1f\\x7f${INVISIBLE}]`, 'g');
// eslint-disable-next-line no-control-regex
const CONTROL_ANY = new RegExp(`[\\x00-\\x1f\\x7f${INVISIBLE}]`);

function clean(text, max = MAX_TEXT) {
  const s = String(text == null ? '' : text).replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${sliceWhole(s, max - 1)}…` : s;
}

function errCode(e) {
  return e && typeof e.code === 'string' ? e.code : (e && e.message ? clean(e.message, 120) : 'unknown error');
}

// "[[Mako/Projects/P/Tasks/x|Title]]" -> "Title"; "[[x]]" -> "x"; "[t](u)" -> "t".
// Three passes in this order: titled wiki links, plain ones, Markdown ones. The answers are those of
//   /\[\[([^\]|]*)\|([^\]]*)\]\]/g   /\[\[([^\]]*)\]\]/g   /\[([^\]]*)\]\([^)]*\)/g
// which start over at every "[" and so froze Mako on a long line of them (issue #1126). Every opening
// before the same "]" (or "|") ends the same way, so a miss goes on after that mark, never one on.
function plainLinks(text) {
  let s = String(text);
  s = relabel(s, '[[', (from, next) => {
    const bar = next('|', from), end = next(']', from);
    if (bar < 0 || end < 0) return null;
    if (end < bar) return { on: end + 1 };
    return s[end + 1] === ']' ? { label: s.slice(bar + 1, end), on: end + 2 } : { on: bar + 1 };
  });
  s = relabel(s, '[[', (from, next) => {
    const end = next(']', from);
    if (end < 0) return null;
    return s[end + 1] === ']' ? { label: s.slice(from, end), on: end + 2 } : { on: end + 1 };
  });
  return relabel(s, '[', (from, next) => {
    const end = next(']', from);
    if (end < 0) return null;
    if (s[end + 1] !== '(') return { on: end + 1 };
    const close = next(')', end + 2);
    return close < 0 ? null : { label: s.slice(from, end), on: close + 1 };
  });
}
// read(from, next) -> { label, on }: the link that opened just before `from` becomes its label;
// { on }: no link here, look again from there; null: no link in the rest of the line either.
function relabel(s, open, read) {
  const seen = {}; // each mark's last found place, so a far one is looked for once
  const next = (mark, from) => {
    if (seen[mark] === undefined || (seen[mark] >= 0 && seen[mark] < from)) seen[mark] = s.indexOf(mark, from);
    return seen[mark];
  };
  let out = '', kept = 0;
  for (let at = s.indexOf(open); at >= 0;) {
    const r = read(at + open.length, next);
    if (!r) break;
    if (r.label !== undefined) { out += s.slice(kept, at) + r.label; kept = r.on; }
    at = s.indexOf(open, r.on);
  }
  return out + s.slice(kept);
}

function isNetworkOrDevicePath(p, isWin) {
  if (/^[\\/]{2}/.test(p)) return true;
  return isWin && /^[\\/]\?\?[\\/]/.test(p);
}

// A YAML scalar written on one line: "double" (JSON-compatible escapes, as topics.js writes them),
// 'single' ('' is a quote), or plain. A double-quoted value that doesn't decode keeps its text.
function scalar(raw) {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try { const out = JSON.parse(v); if (typeof out === 'string') return out; } catch { /* not JSON-shaped: fall back to the text inside the quotes */ }
    return v.slice(1, -1);
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// Front matter between the first two "---" lines: "key: value" pairs only.
function frontMatter(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(t);
  const fields = {};
  if (!m) return { fields, body: t };
  for (const line of m[1].split(/\r?\n/)) {
    const kv = vaultCore.fieldLine(line);
    if (kv) fields[kv.key] = scalar(kv.value);
  }
  return { fields, body: t.slice(m[0].length) };
}

// Issue #1052: one line of a decisions list, in linear time. The single patterns these replace took
// cubic time on a long run of spaces before a lone line break, and froze Mako's main process.
// -> { date, text, link } or null; a line with no words after its date is left out.
const LINE_BREAK_RE = /[\n\r\u2028\u2029]/;
function datedText(line, head) {
  if (!head) return null;
  const text = line.slice(head[0].length).trimEnd();
  return text ? { date: head[1], text, link: '' } : null;
}

// The vault's rollup: "- <date> · <text>", with or without " · [[link]]" at its end.
function rollupLine(line) {
  const got = datedText(line, /^\s*-\s+(\d{4}-\d{2}-\d{2})\s+·\s+/.exec(line));
  if (got && got.text.endsWith(']]')) {
    // A link holds no "]", so it starts after the one before its own two; the first " · [[" wins.
    const from = got.text.lastIndexOf(']', got.text.length - 3) + 1;
    const sep = /\s·\s+(?=\[\[(?!\]\]))/.exec(got.text.slice(from));
    if (sep) {
      const at = from + sep.index;
      got.link = got.text.slice(at + sep[0].length);
      got.text = got.text.slice(0, at).trimEnd();
    }
  }
  return got && !LINE_BREAK_RE.test(got.text) ? got : null;
}

// The repository's log: "## <date>: <title>".
function logHeading(line) {
  const got = datedText(line, /^##\s+(\d{4}-\d{2}-\d{2}):\s+/.exec(line));
  return got && !LINE_BREAK_RE.test(got.text) ? got : null;
}

function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// The project this app's notes are filed under, from S48's config (scripts/vault-memory.js
// loadConfig reads the same file). -> { ok: true, name, from: 'config' | 'default' } or
// { ok: false, detail }. A missing file is the default; a file that can't be read or parsed, or whose
// `projects` map is malformed, is refused by name, never read as the default.
function projectFromConfig(fs, file, repo = APP_REPO) {
  const fallback = repo.split('/')[1];
  if (!file) return { ok: true, name: fallback, from: 'default' };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, name: fallback, from: 'default' };
    return { ok: false, detail: `${PROJECT_CONFIG}: ${errCode(e)}` };
  }
  let config;
  try { config = JSON.parse(text.replace(/^\ufeff/, '')); } catch { return { ok: false, detail: `${PROJECT_CONFIG}: not valid JSON` }; }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { ok: false, detail: `${PROJECT_CONFIG}: not a JSON object` };
  if (config.projects === undefined) return { ok: true, name: fallback, from: 'default' };
  const projects = config.projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return { ok: false, detail: `${PROJECT_CONFIG}: "projects" is not a map` };
  // S48's loadConfig refuses the whole file when any entry is bad (and then writes no notes), so the
  // panel does too, rather than saying "no vault notes yet" for a config S48 won't use.
  if (!Object.entries(projects).every(([r, n]) => REPO_RE.test(r) && typeof n === 'string' && vaultCore.isProject(n))) {
    return { ok: false, detail: `${PROJECT_CONFIG}: "projects" must map owner/name repositories to project folder names` };
  }
  if (!Object.prototype.hasOwnProperty.call(projects, repo)) return { ok: true, name: fallback, from: 'default' };
  const name = projects[repo];
  if (typeof name !== 'string' || !vaultCore.isProject(name)) return { ok: false, detail: `${PROJECT_CONFIG}: the project for ${repo} is not a folder name` };
  return { ok: true, name, from: 'config' };
}

// What main.js passes as getProject: S48's own config file (scripts/vault-memory.js
// defaultConfigPath: MAKO_VAULT_MEMORY_CONFIG, else %APPDATA%\\command-center\\vault-memory.json).
// Throws when that path can't be found (APPDATA unset); overview() names that as an error.
function projectFromDefaultConfig(fs, env = process.env, platform = process.platform) {
  const { defaultConfigPath } = require('../../scripts/vault-memory');
  return projectFromConfig(fs, defaultConfigPath(env, platform));
}

function createVaultKnows(deps) {
  const d = deps || {};
  for (const name of ['fs', 'getVaultDir', 'now']) {
    if (!d[name]) throw new Error(`vault-knows: ${name} is required.`);
  }
  const fs = d.fs;
  const path = d.path || nodePath;
  const isWin = d.isWin === undefined ? process.platform === 'win32' : !!d.isWin;
  const getRepoDecisionsFile = typeof d.getRepoDecisionsFile === 'function' ? d.getRepoDecisionsFile : () => null;
  const getProject = typeof d.getProject === 'function' ? d.getProject : () => ({ ok: true, name: DEFAULT_PROJECT, from: 'default' });
  const served = new Map(); // rel (forward slashes) -> true, the links this module has shown
  // The caps, overridable only by tests (vault-knows.test.js), so each limit is proved with small numbers.
  const lim = Object.assign({
    walkFiles: MAX_WALK_FILES, depth: MAX_DEPTH, fileBytes: MAX_FILE_BYTES, searchBytes: MAX_SEARCH_BYTES,
    results: MAX_RESULTS, searchMs: SEARCH_BUDGET_MS, overviewMs: OVERVIEW_BUDGET_MS,
  }, d.limits || {});

  function serve(rel) {
    if (served.size >= MAX_SERVED && !served.has(rel)) served.delete(served.keys().next().value);
    served.set(rel, true);
    return rel;
  }

  // -> { ok: true, root } or { ok: false, reason, path, detail }
  function openVault() {
    let dir;
    try { dir = d.getVaultDir(); } catch (e) { return { ok: false, reason: REASON.NOT_READABLE, path: '', detail: `settings: ${errCode(e)}` }; }
    if (typeof dir !== 'string' || !dir.trim()) return { ok: false, reason: REASON.NOT_SET, path: '', detail: 'no vault folder chosen yet' };
    const shown = clean(dir, 500);
    if (isNetworkOrDevicePath(dir, isWin)) return { ok: false, reason: REASON.NETWORK, path: shown, detail: 'a network or device path' };
    if (!path.isAbsolute(dir)) return { ok: false, reason: REASON.NOT_ABSOLUTE, path: shown, detail: 'not an absolute path' };
    let root;
    try { root = fs.realpathSync(dir); } catch (e) { return { ok: false, reason: REASON.NOT_READABLE, path: shown, detail: errCode(e) }; }
    if (isNetworkOrDevicePath(root, isWin)) return { ok: false, reason: REASON.NETWORK, path: shown, detail: 'its real path is a network or device path' };
    let st;
    try { st = fs.statSync(root); } catch (e) { return { ok: false, reason: REASON.NOT_READABLE, path: shown, detail: errCode(e) }; }
    if (!st.isDirectory()) return { ok: false, reason: REASON.NOT_READABLE, path: shown, detail: 'not a folder' };
    try { fs.readdirSync(root); } catch (e) { return { ok: false, reason: REASON.NOT_READABLE, path: shown, detail: errCode(e) }; }
    return { ok: true, root };
  }

  function abs(root, rel) { return path.join(root, ...rel.split('/')); }

  // Every folder from the vault root down to (and including) `dirRel` must be a real folder, not a
  // link or junction: lstat looks only at the last part of a path, so each part is checked on its
  // own, as topics.js topicsFolder does for writes. -> null when clean, or { missing } / { detail }.
  function linkFreeChain(root, dirRel) {
    if (!dirRel) return null;
    const parts = dirRel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      const rel = parts.slice(0, i).join('/');
      let st;
      try { st = fs.lstatSync(abs(root, rel)); } catch (e) {
        return e && e.code === 'ENOENT' ? { missing: true, at: rel } : { detail: errCode(e), at: rel };
      }
      if (st.isSymbolicLink()) return { detail: 'a link, not followed', at: rel };
      if (!st.isDirectory()) return { detail: 'not a folder', at: rel };
    }
    return null;
  }

  // Reads one file inside the vault. -> { ok: true, text } | { ok: false, missing } | { ok: false, detail }
  // Refuses a file that is a link, or one that is too large, by name.
  function readRel(root, rel) {
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const chain = linkFreeChain(root, dir);
    if (chain) return chain.missing ? { ok: false, missing: true } : { ok: false, detail: chain.at === dir ? chain.detail : `${chain.at}: ${chain.detail}` };
    const file = abs(root, rel);
    let st;
    try { st = fs.lstatSync(file); } catch (e) { return e && e.code === 'ENOENT' ? { ok: false, missing: true } : { ok: false, detail: errCode(e) }; }
    if (st.isSymbolicLink()) return { ok: false, detail: 'a link, not followed' };
    if (!st.isFile()) return { ok: false, detail: 'not a file' };
    if (st.size > lim.fileBytes) return { ok: false, detail: `larger than ${lim.fileBytes} bytes` };
    try { return { ok: true, text: fs.readFileSync(file, 'utf8'), mtimeMs: st.mtimeMs }; } catch (e) { return { ok: false, detail: errCode(e) }; }
  }

  // Lists .md files under rel (forward-slash relative paths), never following links, skipping dot
  // entries. -> { files: [{ rel, size }], problems, partial }
  // Newest first: S48's folders and notes are named by date, so each folder's entries are taken Z to
  // A and its subfolders are stacked so the newest is walked next. A cap then drops the oldest notes.
  function walk(root, startRel, limits) {
    const wl = limits || {};
    const maxFiles = wl.maxFiles || lim.walkFiles;
    const deadline = wl.deadline || Infinity;
    const files = [];
    const problems = [];
    let partial = null;
    const chain = linkFreeChain(root, startRel);
    if (chain) {
      if (!chain.missing) problems.push({ file: chain.at, detail: chain.detail });
      return { files, problems, partial };
    }
    const stack = [{ rel: startRel, depth: 0 }];
    while (stack.length) {
      if (d.now().getTime() > deadline) { partial = 'time limit'; break; }
      const { rel, depth } = stack.pop();
      let entries;
      try { entries = fs.readdirSync(rel ? abs(root, rel) : root, { withFileTypes: true }); } catch (e) {
        if (e && e.code === 'ENOENT' && rel === startRel) break; // the folder isn't there yet
        problems.push({ file: rel || '.', detail: errCode(e) });
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
      const subdirs = [];
      for (const ent of entries) {
        if (ent.name.startsWith('.')) continue;
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        // A link or junction may leave the vault: never followed, and named, never dropped silently.
        if (ent.isSymbolicLink()) { problems.push({ file: childRel, detail: 'a link, not followed' }); continue; }
        if (ent.isDirectory()) {
          if (depth + 1 > lim.depth) { partial = partial || 'folder depth limit'; continue; }
          subdirs.push({ rel: childRel, depth: depth + 1 });
        } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
          if (files.length >= maxFiles) { partial = 'file count limit'; break; }
          files.push({ rel: childRel });
        }
      }
      if (partial === 'file count limit') break;
      // subdirs is Z to A; the stack pops its last entry, so push A first and Z (the newest) last.
      for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
    }
    return { files, problems, partial };
  }

  // One dated note: the first of `dates` that exists. -> { state: 'ok', date, lines, link } |
  // { state: 'none', date } | { state: 'error', date, detail, link }.
  function datedNote(root, problems, dir, dates) {
    for (const date of dates) {
      const rel = `${dir}/${date}.md`;
      const r = readRel(root, rel);
      if (!r.ok) {
        if (r.missing) continue;
        problems.push({ file: rel, detail: r.detail });
        return { state: 'error', date, detail: r.detail, link: serve(rel) };
      }
      const { body } = frontMatter(r.text);
      // Every line of the note, in order. `heads` lists which of them were Markdown headings, so the
      // panel keeps them as headings; `more` counts the lines past NOTE_LINES, never silently dropped.
      const all = [];
      const heads = [];
      for (const raw of body.split(/\r?\n/)) {
        const head = /^#{1,6}\s+/.test(raw);
        const text = clean(plainLinks(raw.replace(/^#+\s*/, '').replace(/^\s*[-*]\s+/, '')));
        if (!text) continue;
        if (head && all.length < NOTE_LINES) heads.push(all.length);
        all.push(text);
      }
      const lines = all.slice(0, NOTE_LINES);
      return { state: 'ok', date, lines, heads, more: all.length - lines.length, link: serve(rel) };
    }
    return { state: 'none', date: dates[0] };
  }

  function brief(root, problems) {
    return datedNote(root, problems, BRIEFS_DIR, [localDate(d.now())]);
  }

  // The latest evening summary: today's (after 22:00), else yesterday's.
  function summary(root, problems) {
    const now = d.now();
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    return datedNote(root, problems, SUMMARIES_DIR, [localDate(now), localDate(y)]);
  }

  function decisions(root, problems, rollup) {
    const out = [];
    const r = rollup ? readRel(root, rollup) : { ok: false, missing: true };
    if (r.ok) {
      for (const line of r.text.split(/\r?\n/)) {
        if (/^\s*-\s*~~/.test(line)) continue; // struck: replaced by a newer decision
        const m = rollupLine(line);
        if (!m) continue;
        const note = m.link ? /^\[\[([^\]|]+)/.exec(m.link) : null;
        const noteRel = note ? `${note[1].trim()}.md` : null;
        out.push({ date: m.date, text: clean(plainLinks(m.text)), source: 'vault', link: serve(noteRel && safeRel(noteRel) ? noteRel : rollup) });
      }
    } else if (!r.missing) {
      problems.push({ file: rollup, detail: r.detail });
    }
    let repoFile = null;
    try { repoFile = getRepoDecisionsFile(); } catch (e) { problems.push({ file: 'docs/DECISIONS.md', detail: errCode(e) }); }
    if (repoFile) {
      try {
        const text = fs.readFileSync(repoFile, 'utf8');
        for (const line of text.split(/\r?\n/)) {
          const m = logHeading(line);
          if (m) out.push({ date: m.date, text: clean(m.text), source: 'repo', link: serve('repo:docs/DECISIONS.md') });
        }
      } catch (e) {
        problems.push({ file: 'docs/DECISIONS.md', detail: errCode(e) });
      }
    }
    out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return out.slice(0, RECENT_DECISIONS);
  }

  function taskNotes(root, problems, tasksRel) {
    if (!tasksRel) return { files: [], partial: null };
    const w = walk(root, tasksRel, { deadline: d.now().getTime() + lim.overviewMs });
    for (const p of w.problems) problems.push(p);
    // S48 names a note "<date> <repo>-<pr> <title>.md" inside "<year-month>/": newest first by name.
    const files = w.files.slice().sort((a, b) => {
      const an = a.rel.slice(a.rel.lastIndexOf('/') + 1);
      const bn = b.rel.slice(b.rel.lastIndexOf('/') + 1);
      return an < bn ? 1 : an > bn ? -1 : 0;
    });
    return { files, partial: w.partial };
  }

  function sessions(root, notes, problems) {
    const out = [];
    for (const f of notes.files.slice(0, RECENT_NOTES)) {
      const r = readRel(root, f.rel);
      if (!r.ok) { problems.push({ file: f.rel, detail: r.detail || 'gone' }); continue; }
      const { fields } = frontMatter(r.text);
      const name = f.rel.slice(f.rel.lastIndexOf('/') + 1).replace(/\.md$/i, '');
      out.push({
        date: /^\d{4}-\d{2}-\d{2}$/.test(fields.date || '') ? fields.date : (/^(\d{4}-\d{2}-\d{2})/.exec(name) || [])[1] || '',
        title: clean(fields.title || name, 160),
        status: clean(fields.status || '', 40),
        link: serve(f.rel),
      });
    }
    return out;
  }

  // Bullets under "## Unsure" and any line saying "not verified", from the newest task notes and
  // every topic note.
  function unsure(root, notes, problems, partials) {
    const out = [];
    const topics = walk(root, TOPICS_DIR, { maxFiles: 500 });
    for (const p of topics.problems) problems.push(p);
    if (topics.partial && partials) partials.push(`topic notes: ${topics.partial}`);
    const rels = notes.files.slice(0, UNSURE_NOTES).map((f) => f.rel).concat(topics.files.map((f) => f.rel));
    for (const rel of rels) {
      if (out.length >= MAX_UNSURE) break;
      const r = readRel(root, rel);
      if (!r.ok) { if (!r.missing) problems.push({ file: rel, detail: r.detail }); continue; }
      const { body } = frontMatter(r.text);
      let inUnsure = false;
      for (const raw of body.split(/\r?\n/)) {
        const h = vaultCore.headingName(raw, /^#{1,6}\s+/.exec(raw));
        if (h !== null) { inUnsure = /^unsure\b/i.test(h); continue; }
        const bullet = vaultCore.bulletText(raw);
        const text = bullet === null ? raw : bullet;
        if ((inUnsure && bullet !== null) || /\bnot verified\b/i.test(raw)) {
          const t = clean(plainLinks(text));
          if (t) out.push({ text: t, link: serve(rel) });
          if (out.length >= MAX_UNSURE) break;
        }
      }
    }
    return out;
  }

  // This app's project folder: { name, state: 'ok' | 'none' | 'error', detail, link }. 'none' when
  // S48 hasn't written it yet; 'error' when the config can't be read or a folder on the way is a
  // link or not a folder. Only an 'ok' folder is read.
  function projectFolder(root, problems) {
    let p;
    try { p = getProject(); } catch (e) { p = { ok: false, detail: `${PROJECT_CONFIG}: ${errCode(e)}` }; }
    if (!p || p.ok !== true || typeof p.name !== 'string' || !vaultCore.isProject(p.name)) {
      const named = p && p.ok === true && typeof p.name === 'string' && p.name;
      const detail = clean(named ? 'the project name is not one folder name' : ((p && p.detail) || 'no project name'), 160);
      // The panel prints a problem as "Couldn't read <file>: <detail>", so the file isn't named twice.
      problems.push({ file: PROJECT_CONFIG, detail: detail.startsWith(`${PROJECT_CONFIG}: `) ? detail.slice(PROJECT_CONFIG.length + 2) : detail });
      return { name: '', state: 'error', detail };
    }
    const dir = vaultCore.projectDir(p.name);
    const chain = linkFreeChain(root, dir);
    if (chain && chain.missing) return { name: p.name, state: 'none', detail: '' };
    if (chain) {
      const detail = chain.at === dir ? chain.detail : `${chain.at}: ${chain.detail}`;
      problems.push({ file: chain.at, detail: chain.detail });
      return { name: p.name, state: 'error', detail };
    }
    return { name: p.name, state: 'ok', detail: '' };
  }

  function overview() {
    const v = openVault();
    if (!v.ok) return v;
    const problems = [];
    const partials = [];
    const project = projectFolder(v.root, problems);
    const readable = project.state === 'ok';
    const notes = taskNotes(v.root, problems, readable ? vaultCore.tasksDir(project.name) : null);
    if (notes.partial) partials.push(notes.partial);
    const unsureLines = unsure(v.root, notes, problems, partials);
    const result = {
      ok: true,
      project: { name: clean(project.name, 64), state: project.state, detail: clean(project.detail, 160) },
      brief: brief(v.root, problems),
      summary: summary(v.root, problems),
      decisions: decisions(v.root, problems, readable ? vaultCore.decisionsFile(project.name) : null),
      sessions: sessions(v.root, notes, problems),
      unsure: unsureLines,
      problems: problems.slice(0, MAX_PROBLEMS).map((p) => ({ file: clean(p.file, 300), detail: clean(p.detail, 160) })),
      moreProblems: Math.max(0, problems.length - MAX_PROBLEMS),
      partial: partials.length ? partials.join('; ') : null,
    };
    return result;
  }

  // Plain-text, case-insensitive search over the vault's .md files. Bounded: at most MAX_RESULTS
  // hits, MAX_WALK_FILES files, MAX_SEARCH_BYTES read and SEARCH_BUDGET_MS; "partial" names the cap
  // that stopped it.
  function search(query) {
    if (typeof query !== 'string') return { ok: false, reason: REASON.QUERY, detail: 'not text' };
    const q = query.replace(CONTROL_RE, '').trim();
    if (q.length < 2 || q.length > MAX_QUERY) return { ok: false, reason: REASON.QUERY, detail: `between 2 and ${MAX_QUERY} characters` };
    const v = openVault();
    if (!v.ok) return v;
    const needle = q.toLowerCase();
    const deadline = d.now().getTime() + lim.searchMs;
    const w = walk(v.root, '', { deadline });
    const results = [];
    const problems = w.problems.slice();
    let partial = w.partial;
    let bytes = 0;
    let searched = 0;
    for (const f of w.files) {
      if (results.length >= lim.results) { partial = partial || 'result limit'; break; }
      if (d.now().getTime() > deadline) { partial = 'time limit'; break; }
      const r = readRel(v.root, f.rel);
      if (!r.ok) { if (!r.missing) problems.push({ file: f.rel, detail: r.detail }); continue; }
      bytes += r.text.length;
      if (bytes > lim.searchBytes) { partial = 'size limit'; break; }
      searched += 1;
      const lines = r.text.split(/\r?\n/);
      const nameHit = f.rel.toLowerCase().includes(needle);
      const idx = lines.findIndex((l) => l.toLowerCase().includes(needle));
      if (idx < 0 && !nameHit) continue;
      results.push({
        title: clean(f.rel.slice(f.rel.lastIndexOf('/') + 1).replace(/\.md$/i, ''), 160),
        folder: clean(f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '', 200),
        line: idx >= 0 ? idx + 1 : 0,
        snippet: idx >= 0 ? clean(plainLinks(lines[idx]), 200) : '',
        link: serve(f.rel),
      });
    }
    return {
      ok: true,
      query: clean(q, MAX_QUERY),
      results,
      searched,
      partial,
      problems: problems.slice(0, MAX_PROBLEMS).map((p) => ({ file: clean(p.file, 300), detail: clean(p.detail, 160) })),
      moreProblems: Math.max(0, problems.length - MAX_PROBLEMS),
    };
  }

  // Topic notes are listed by topics.js, not read here; the panel shows each with an Open button, so
  // each link it lists is served (shown) like any other. Only a plain relative path inside
  // Mako/Topics is served; servedLink still resolves it inside the vault before anything opens.
  function serveTopicLinks(list) {
    if (!list || list.ok !== true || !Array.isArray(list.topics)) return list;
    for (const t of list.topics) {
      if (t && typeof t.link === 'string' && t.link.startsWith(`${TOPICS_DIR}/`) && safeRel(t.link)) serve(t.link);
    }
    return list;
  }

  function safeRel(rel) {
    if (typeof rel !== 'string' || !rel || rel.length > 1000) return false;
    if (/[\\:]/.test(rel) || rel.startsWith('/') || CONTROL_ANY.test(rel)) return false;
    return rel.split('/').every((s) => s && s !== '.' && s !== '..' && !s.startsWith('.'));
  }

  // The page asks to open a link it was shown. -> { ok: true, file, root } with the file's absolute
  // path inside the vault's real path, or a refusal. "repo:docs/DECISIONS.md" opens the app's own
  // decisions log. The caller (main.js) opens it; this module only resolves it.
  function servedLink(link) {
    if (typeof link !== 'string' || !served.has(link)) return { ok: false, reason: REASON.LINK };
    if (link === 'repo:docs/DECISIONS.md') {
      let f = null;
      try { f = getRepoDecisionsFile(); } catch { f = null; }
      return f ? { ok: true, file: f, repo: true } : { ok: false, reason: REASON.LINK };
    }
    if (!safeRel(link)) return { ok: false, reason: REASON.LINK };
    const v = openVault();
    if (!v.ok) return v;
    const file = abs(v.root, link);
    let real;
    try { real = fs.realpathSync(file); } catch (e) { return { ok: false, reason: REASON.NOT_READABLE, path: clean(link, 300), detail: errCode(e) }; }
    const rootWithSep = v.root.endsWith(path.sep) ? v.root : v.root + path.sep;
    if (!real.startsWith(rootWithSep)) return { ok: false, reason: REASON.LINK };
    return { ok: true, file: real, root: v.root };
  }

  return { openVault, overview, search, servedLink, serveTopicLinks, _served: served };
}

// Obsidian opens a note by its absolute path (obsidian://open?path=...). docs/DESIGN-BRIEF-1.1.md
// "Opening a vault note | The Obsidian URI".
function obsidianUri(file) {
  return `obsidian://open?path=${encodeURIComponent(file)}`;
}

module.exports = {
  REASON, BRIEFS_DIR, SUMMARIES_DIR, TOPICS_DIR, APP_REPO, DEFAULT_PROJECT,
  MAX_RESULTS, MAX_QUERY, MAX_WALK_FILES, MAX_FILE_BYTES, SEARCH_BUDGET_MS, OVERVIEW_BUDGET_MS, RECENT_NOTES,
  createVaultKnows, projectFromConfig, projectFromDefaultConfig, obsidianUri, frontMatter, clean, plainLinks, localDate,
  rollupLine, logHeading, // for app/vault-line-readers-linear.test.js
};
