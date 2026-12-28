'use strict';
// S89: is every vault note of the window accounted for in the brain? "Every note from the last 3
// months is filed under a topic in the new format, or listed as 'unfiled: <reason>' (a note it
// can't date or source is never dropped)" (docs/PLAN-1.1.md, S89's "Done when"). The checker
// (brain-format.js) reads only the brain folder, so a note the pass left out entirely would not show
// there. This compares the vault with the brain and names each vault note nothing in the brain
// points back to. It returns paths and counts only, never a note's text.
//
// A vault note is accounted for when a fact in any brain note (`type: "brain-note"`) cites it as its source (`[[name]]`,
// `[[folder/name]]`, or the path itself), or an Unfiled note names it in `original:`
// (docs/BRAIN-FORMAT.md). A bare name shared by two notes, of the vault or the brain, points to neither: only
// the path counts then, so one note can't hide another's absence. What F.listNotes doesn't look into (a linked
// folder, a hidden one, a .markdown file) is named, so a note there isn't left out without a word.

const fs = require('fs');
const path = require('path');
const F = require('./brain-format.js');
const { brainPrefix } = require('./brain-recall.js');

const NAME_DATE = /^(\d{4}-\d{2}-\d{2})/;

/** YYYY-MM-DD minus n calendar months, the day clamped to the shorter month's end (UTC). */
function monthsBefore(day, n) {
  if (!F.isRealDate(day)) throw new Error(`not a date: ${day}`);
  const [y, m, d] = day.split('-').map(Number);
  const total = y * 12 + (m - 1) - n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The day a vault note is from: its file name's leading date, else its front matter's `date` or `created`; null when it has none. */
function noteDay(rel, text) {
  const base = rel.split('/').pop();
  const m = NAME_DATE.exec(base);
  if (m && F.isRealDate(m[1])) return m[1];
  if (typeof text !== 'string') return null;
  const fm = F.frontMatter(F.splitLines(text));
  if (!fm.ok) return null;
  for (const k of ['date', 'created']) {
    const v = (fm.fields[k] || '').slice(0, 10);
    if (F.isRealDate(v)) return v;
  }
  return null;
}

/** A source or `original:` value as the key it names: `[[a/b|alias]]` -> 'a/b'; a path keeps its folders; `.md` and a leading `./` dropped; '\' read as '/'; lower case, as Obsidian's links and Windows' file names ignore case; an accent in one form (NFC), however it was typed or stored. */
function targetKey(raw) {
  let s = String(raw || '').trim();
  const link = /^\[\[([^\]]+)\]\]$/.exec(s);
  if (link) s = link[1].split('|')[0].split('#')[0];
  s = s.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  s = s.normalize('NFC').toLowerCase();
  if (s.endsWith('.md')) s = s.slice(0, -3);
  return s;
}

/** A link with no folder in its target: `[[name]]`, `[[name|a/b]]`, `[[name#heading]]`. */
function isBareName(raw) {
  const s = String(raw || '').trim();
  return /^\[\[[^\]/\\|#]+(?:[|#][^\]]*)?\]\]$/.test(s);
}

/**
 * A fact's `source` split at its commas, except inside a closed `[[link]]` or a web address, in one pass over the
 * text. An address (`https://...`) runs to the next white space or `,[[`; a comma that ends it splits as usual.
 */
function splitSources(s) {
  const parts = [];
  const address = /\s*[a-z][a-z0-9+.-]*:\/\//iy;
  const addressEnd = /,?(?:\s|$)|,(?=\[\[)/g;
  let start = 0, close = 0, seen = -1;
  for (let i = 0; i < s.length; i++) {
    if (seen !== start) {
      seen = start;
      address.lastIndex = start;
      if (address.test(s)) {
        addressEnd.lastIndex = address.lastIndex;
        const end = addressEnd.exec(s);
        i = end ? end.index : s.length;
      }
    }
    if (s[i] === ',') { parts.push(s.slice(start, i)); start = i + 1; }
    else if (close !== -1 && s.startsWith('[[', i)) {
      close = s.indexOf(']]', i + 2);
      if (close !== -1) i = close + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/**
 * Every key the brain points back to: fact sources in every brain note it can read, and Unfiled
 * notes' `original:`. A page that is not a brain note (one Blue kept in the folder before the pass)
 * points to nothing: it is not the pass's work. Returns { paths, names }: `names` holds bare links
 * (`[[name]]`, no folder), which stand for a note only when its name is unique in the vault; `paths`
 * holds the rest (a link with a folder, a path, an `original:`), which stand only for the note at
 * that very path. `vaultKeys`: the keys of the vault notes with a comma in their path.
 */
function brainTargets(brainDir, vaultKeys = new Set()) {
  const paths = new Set();
  const names = new Set();
  for (const rel of F.listNotes(brainDir)) {
    const text = F.readNote(brainDir, rel);
    if (typeof text !== 'string') continue;
    const lines = F.splitLines(text);
    const fm = F.frontMatter(lines);
    if (!fm.ok || fm.fields.type !== 'brain-note') continue;
    if (fm.fields.original && F.placeOf(rel).area === 'unfiled') paths.add(targetKey(fm.fields.original));
    // The body only, as checkNote reads it: an example fact inside the front matter is not a fact.
    for (const line of lines.slice(fm.bodyStart)) {
      const fact = F.readFact(line);
      if (!fact || !fact.fields.source) continue;
      // A path may have a comma in it (`Work/Boat, engine.md`): when a vault note has that whole path, it is
      // the one source. Otherwise the value is a list, split by commas outside a link.
      const whole = targetKey(fact.fields.source);
      if (!fact.fields.source.includes('[[') && vaultKeys.has(whole)) { paths.add(whole); continue; }
      for (const part of splitSources(fact.fields.source)) {
        const k = targetKey(part);
        if (k) (isBareName(part) ? names : paths).add(k);
      }
    }
  }
  return { paths, names };
}

// Hidden folders that programs keep for themselves: Obsidian's settings and bin, and git's records.
const PROGRAM_FOLDERS = new Set(['.obsidian', '.trash', '.git']);

/** Whether a folder holds a note file (.md or .markdown) at any depth; links are not followed. */
function holdsNote(abs) {
  const entries = fs.readdirSync(abs, { withFileTypes: true });
  return entries.some((e) => !e.isDirectory() && /\.(?:md|markdown)$/i.test(e.name))
    || entries.some((e) => e.isDirectory() && !PROGRAM_FOLDERS.has(e.name.toLowerCase()) && holdsNote(path.join(abs, e.name)));
}

/**
 * What F.listNotes passes over under dir that may hold a note: { skipped: [{ path, why }], hidden: [rel] }.
 * `skipped`: a linked folder (never followed), a link that can't be followed, a .markdown file.
 * `hidden`: a file or folder whose name starts with '.', which Obsidian doesn't show either, when it is or holds a note.
 */
function passedOver(dir) {
  const skipped = [];
  const hidden = [];
  (function walk(abs, rel) {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(abs, e.name);
      if (e.name.startsWith('.')) {
        if (e.isDirectory() ? !PROGRAM_FOLDERS.has(e.name.toLowerCase()) && holdsNote(full) : /\.(?:md|markdown)$/i.test(e.name)) hidden.push(r);
        else if (e.isSymbolicLink() && !PROGRAM_FOLDERS.has(e.name.toLowerCase())) hidden.push(r);
        continue;
      }
      if (e.isDirectory()) { walk(full, r); continue; }
      if (/\.markdown$/i.test(e.name)) { skipped.push({ path: r, why: 'a .markdown file' }); continue; }
      if (!e.isSymbolicLink()) continue;
      let st = null;
      try { st = fs.statSync(full); } catch { /* named below: a link that can't be followed */ }
      if (st && st.isDirectory()) skipped.push({ path: r, why: 'a linked folder' });
      else if (!st && !/\.md$/i.test(e.name)) skipped.push({ path: r, why: "a link that can't be followed" });
    }
  })(dir, '');
  return { skipped: skipped.sort((a, b) => (a.path < b.path ? -1 : 1)), hidden: hidden.sort() };
}

/**
 * Compare a vault with a brain. opts: { since: 'YYYY-MM-DD', only: [folder] }. `only` names folders by their path from
 * the vault's top: no other note is checked or named (`notChecked` counts them), but paths and unique names still
 * come from the whole vault. Loose pages in the brain folder are always checked. A note dated before `since` is out of
 * the window; an undated note is always in it (never dropped for lack of a date). Returns
 * { since, inWindow, accounted, missing, undated, unreadable, outOfWindow, olderChanged, notChecked, skipped, hidden,
 *   missingNotes: [rel], olderChangedNotes: [rel], skippedItems: [{ path, why }], hiddenItems: [rel] }.
 * `skipped` and `hidden` are what passedOver() found: a run with something skipped hasn't checked the whole vault.
 * `olderChangedNotes` are notes dated before the window whose file changed since its first day and
 * that nothing cites: named, but not missing, since a sync or a fresh copy changes a file's time too.
 * With the brain inside the vault (Brain/ beside Blue's notes), the pass's own notes there are its
 * output, not its input; a loose page there (checkNote 'loose': Blue's own) is a vault note like any
 * other, as in brain-recall.js's plainCandidates.
 * `unreadable` counts the notes in the window that couldn't be read as text (a link, over 1 MB, not
 * UTF-8, a read error); they are still checked by name.
 * Throws when either folder can't be read, the vault holds no note of its own, or the brain folder is the vault or holds it.
 */
function checkCoverage(vaultDir, brainDir, opts) {
  const since = opts && opts.since;
  if (!F.isRealDate(since)) throw new Error(`not a date: ${since}`);
  for (const d of [vaultDir, brainDir]) if (!fs.statSync(d).isDirectory()) throw new Error('not a folder');
  const prefix = brainPrefix(vaultDir, brainDir);
  const passNote = (rel) => {
    if (prefix === null || !(process.platform === 'win32' ? rel.toLowerCase() : rel).startsWith(prefix)) return false;
    const r = F.readNoteResult(vaultDir, rel);
    return F.checkNote(rel.slice(prefix.length), r.text, r.failure).status !== 'loose';
  };
  const notes = F.listNotes(vaultDir).filter((rel) => !passNote(rel));
  const over = passedOver(vaultDir);
  if (!notes.length && !over.skipped.length) throw new Error('the vault folder holds no note: is it the right folder?');
  // The brain's own notes count here too: `[[Engine]]` may mean the brain's Engine.md, not the vault's.
  const named = prefix !== null ? F.listNotes(vaultDir) : notes.concat(F.listNotes(brainDir));
  const byName = new Map();
  for (const rel of named) {
    const base = targetKey(rel.split('/').pop());
    byName.set(base, (byName.get(base) || 0) + 1);
  }
  const folders = ((opts && opts.only) || []).map((d) => {
    const key = `${String(d).trim().normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase()}/`;
    if (!notes.some((rel) => rel.normalize('NFC').toLowerCase().startsWith(key))) throw new Error(`no note in the folder given to --only: ${d}`);
    return key;
  });
  const inBrain = (rel) => prefix !== null && (process.platform === 'win32' ? rel.toLowerCase() : rel).startsWith(prefix);
  const checked = (rel) => !folders.length || inBrain(rel) || folders.some((key) => rel.normalize('NFC').toLowerCase().startsWith(key));
  const targets = brainTargets(brainDir, new Set(notes.filter((rel) => rel.includes(',')).map(targetKey)));
  const out = { since, inWindow: 0, accounted: 0, missing: 0, undated: 0, unreadable: 0, outOfWindow: 0, olderChanged: 0, notChecked: 0, skipped: 0, hidden: 0, missingNotes: [], olderChangedNotes: [], skippedItems: [], hiddenItems: [] };
  for (const item of over.skipped) {
    if (checked(item.path)) { out.skipped += 1; out.skippedItems.push(item); } else out.notChecked += 1;
  }
  for (const rel of over.hidden) if (checked(rel)) { out.hidden += 1; out.hiddenItems.push(rel); }
  for (const rel of notes) {
    if (!checked(rel)) { out.notChecked += 1; continue; }
    const r = F.readNoteResult(vaultDir, rel);
    const day = noteDay(rel, r.text);
    const full = targetKey(rel);
    const base = targetKey(rel.split('/').pop());
    // A bare link names a note only when no other note, of the vault or the brain, shares its name; a path always does.
    const found = targets.paths.has(full) || (byName.get(base) === 1 && targets.names.has(base));
    if (day && day < since) {
      out.outOfWindow += 1;
      if (!found && fs.lstatSync(path.join(vaultDir, ...rel.split('/'))).mtime.toISOString().slice(0, 10) >= since) { out.olderChanged += 1; out.olderChangedNotes.push(rel); }
      continue;
    }
    out.inWindow += 1;
    if (!day) out.undated += 1;
    if (typeof r.text !== 'string') out.unreadable += 1;
    if (found) out.accounted += 1;
    else { out.missing += 1; out.missingNotes.push(rel); }
  }
  return out;
}

module.exports = { monthsBefore, noteDay, targetKey, splitSources, brainTargets, passedOver, checkCoverage };
