'use strict';
// S47 piece 1: launch-crew presets (docs/CREW-PRESETS.md; docs/decisions/OSS-symvibe.md, BUILD FRESH,
// the general idea of named launch profiles that the record cites from Claude Squad; Claude Squad is
// AGPL, and this build read none of its code or text, so no commit is pinned and nothing is borrowed).
//
// A crew is a saved set of worktree panes that one click starts, each with its role, CLI and model
// choice. Blue writes them in `crew-presets.json` in Mako's settings folder; the file is optional and
// Mako never writes it. This module only reads and checks it. Every pane in a crew is then launched by
// the renderer through the same path a hand-made pane takes (new-agent, then pty-start), so main runs
// all its usual checks on each one: the repository authorization, the name and task checks, the
// authority level, the admission budget and Pause all. Nothing here spawns anything.
//
// Refusals are bounded reason constants, never text from the file, so a log line can't be spoofed.

const fs = require('node:fs');
const path = require('node:path');
const { validateDisplayName, validateTaskText, hasControlOrBidi } = require('./task-name');
// Fix four, item 4: a Builder pane's task is its opening message, so it must pass the one rule for an
// opening prompt (opening-prompt.js, a security path: never widened here). A task it refuses is not
// a bad file: the crew is listed, and its check names the pane and the first character it refuses,
// before anything starts (launch-crew.js).
const { isSafeOpeningPrompt } = require('./opening-prompt');
// The first character of `text` the opening-prompt rule refuses, as '"$" (U+0024)', or null. Found by
// asking the rule itself about each longer start of the text (the rule holds for every start of a
// text it allows), so this never keeps a second copy of the allowed characters.
function refusedOpeningChar(text) {
  if (isSafeOpeningPrompt(text)) return null;
  const chars = Array.from(text);
  let start = '';
  for (let i = 0; i < chars.length; i++) {
    start += chars[i];
    if (!isSafeOpeningPrompt(start)) {
      const c = chars[i];
      const code = c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
      return `${c === ' ' ? 'a space' : `"${c}"`} (U+${code})${i === 0 ? ' at the start' : ''}`;
    }
  }
  return 'its length'; // within task-name's own cap this can't happen; said, never hidden
}

const FILE = 'crew-presets.json';
const MAX_FILE_BYTES = 64 * 1024;
const MAX_CREWS = 12;
const MAX_PANES = 6;
const MAX_LABEL_LEN = 60;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Only worktree roles: each pane gets its own worktree, as the New Agent dialog's Builder and Plain
// choices do. Read-only and fenced roles need a target or a fence check of their own, so a crew
// refuses them rather than launching them a different way.
const ROLES = Object.freeze(['builder', 'plain']);
const PLAIN_CLIS = Object.freeze(['claude', 'codex', 'gemini']);
const CREW_KEYS = new Set(['id', 'label', 'panes']);
const PANE_KEYS = new Set(['role', 'cli', 'hard', 'name', 'task']);

const REASON = Object.freeze({
  FILE_NOT_REGULAR: 'crews-file-not-regular',
  FILE_UNREADABLE: 'crews-file-unreadable',
  FILE_TOO_LARGE: 'crews-file-too-large',
  INVALID_UTF8: 'crews-invalid-utf8',
  INVALID_JSON: 'crews-invalid-json',
  INVALID: 'crews-invalid',
  CREW_INVALID: 'crew-invalid',
  CREW_ID_INVALID: 'crew-id-invalid',
  CREW_ID_DUPLICATE: 'crew-id-duplicate',
  CREW_LABEL_INVALID: 'crew-label-invalid',
  CREW_PANES_INVALID: 'crew-panes-invalid',
  PANE_INVALID: 'crew-pane-invalid',
  PANE_ROLE_INVALID: 'crew-pane-role-invalid',
  PANE_CLI_INVALID: 'crew-pane-cli-invalid',
  PANE_HARD_INVALID: 'crew-pane-hard-invalid',
  PANE_NAME_INVALID: 'crew-pane-name-invalid',
  PANE_TASK_INVALID: 'crew-pane-task-invalid',
});

function refuse(reason) { return { ok: false, reason }; }
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.getPrototypeOf(v) === Object.prototype;
const onlyKeys = (obj, allowed) => Object.keys(obj).every((k) => allowed.has(k));

function checkPane(raw) {
  if (!isPlainObject(raw) || !onlyKeys(raw, PANE_KEYS)) return refuse(REASON.PANE_INVALID);
  if (!ROLES.includes(raw.role)) return refuse(REASON.PANE_ROLE_INVALID);
  const pane = { role: raw.role };
  if (raw.role === 'plain') {
    // A plain pane names its CLI (the dialog's CLI choice); it has no model choice.
    if (!PLAIN_CLIS.includes(raw.cli)) return refuse(REASON.PANE_CLI_INVALID);
    if (raw.hard !== undefined) return refuse(REASON.PANE_HARD_INVALID);
    pane.cli = raw.cli;
  } else {
    // A builder is always Claude, as in the dialog; `hard` is the dialog's "Hard task" box.
    if (raw.cli !== undefined && raw.cli !== 'claude') return refuse(REASON.PANE_CLI_INVALID);
    if (raw.hard !== undefined && typeof raw.hard !== 'boolean') return refuse(REASON.PANE_HARD_INVALID);
    pane.cli = 'claude';
    pane.hard = raw.hard === true;
  }
  // The same checks new-agent runs on a hand-typed name and task (main runs them again on launch).
  if (raw.name !== undefined) {
    const check = validateDisplayName(raw.name);
    if (!check.ok) return refuse(REASON.PANE_NAME_INVALID);
    pane.name = check.name;
  }
  if (raw.task !== undefined) {
    const check = validateTaskText(raw.task);
    if (!check.ok) return refuse(REASON.PANE_TASK_INVALID);
    pane.task = check.taskText;
    if (pane.role === 'builder') {
      const refused = refusedOpeningChar(pane.task);
      if (refused) pane.openingRefused = refused;
    } else {
      // A plain pane can't take an opening message (main's pty-start refuses one for a plain CLI).
      pane.opensWithoutTask = true;
    }
  }
  return { ok: true, pane };
}

function checkCrew(raw) {
  if (!isPlainObject(raw) || !onlyKeys(raw, CREW_KEYS)) return refuse(REASON.CREW_INVALID);
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) return refuse(REASON.CREW_ID_INVALID);
  if (typeof raw.label !== 'string' || raw.label.trim().length === 0 || raw.label !== raw.label.trim()
      || raw.label.length > MAX_LABEL_LEN || hasControlOrBidi(raw.label)) return refuse(REASON.CREW_LABEL_INVALID);
  if (!Array.isArray(raw.panes) || raw.panes.length < 1 || raw.panes.length > MAX_PANES) {
    return refuse(REASON.CREW_PANES_INVALID);
  }
  const panes = [];
  for (const p of raw.panes) {
    const checked = checkPane(p);
    if (!checked.ok) return checked;
    panes.push(checked.pane);
  }
  return { ok: true, crew: { id: raw.id, label: raw.label, panes } };
}

// Parses and checks the file's text. One bad crew refuses the whole file: a half-loaded list would
// hide a typo instead of showing it.
function parseCrews(text) {
  let config;
  try { config = JSON.parse(text); } catch { return refuse(REASON.INVALID_JSON); }
  if (!isPlainObject(config) || config.schemaVersion !== 1 || !Array.isArray(config.crews)
      || config.crews.length > MAX_CREWS || !onlyKeys(config, new Set(['schemaVersion', 'crews']))) {
    return refuse(REASON.INVALID);
  }
  const crews = [];
  const seen = new Set();
  for (const raw of config.crews) {
    const checked = checkCrew(raw);
    if (!checked.ok) return checked;
    if (seen.has(checked.crew.id)) return refuse(REASON.CREW_ID_DUPLICATE);
    seen.add(checked.crew.id);
    crews.push(checked.crew);
  }
  return { ok: true, crews };
}

function loadCrews(file) {
  let bytes;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return refuse(REASON.FILE_NOT_REGULAR);
    if (stat.size > MAX_FILE_BYTES) return refuse(REASON.FILE_TOO_LARGE);
    bytes = fs.readFileSync(file);
  } catch (error) {
    // A missing file is the normal case: no crews yet.
    if (error && error.code === 'ENOENT') return { ok: true, crews: [] };
    // Keep the error's code (a fixed shape such as EACCES or EBUSY), so Blue can tell a permissions
    // problem from a locked file; never the message, which can carry the path.
    const code = error && typeof error.code === 'string' && /^E[A-Z]{1,15}$/.test(error.code) ? error.code : undefined;
    return code ? { ok: false, reason: REASON.FILE_UNREADABLE, code } : refuse(REASON.FILE_UNREADABLE);
  }
  if (bytes.length > MAX_FILE_BYTES) return refuse(REASON.FILE_TOO_LARGE);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return refuse(REASON.INVALID_UTF8); }
  return parseCrews(text);
}

function createCrewPresets({ settingsDir }) {
  if (typeof settingsDir !== 'string' || !path.isAbsolute(settingsDir)) {
    throw new Error('crew-presets: an absolute settingsDir is required');
  }
  const file = path.join(settingsDir, FILE);
  // Read fresh on every request, so an edit to the file shows the next time the dialog opens.
  return { list: () => loadCrews(file), file };
}

module.exports = {
  refusedOpeningChar,
  FILE, MAX_FILE_BYTES, MAX_CREWS, MAX_PANES, MAX_LABEL_LEN, ID_PATTERN, ROLES, PLAIN_CLIS, REASON,
  parseCrews, loadCrews, createCrewPresets,
};
