'use strict';
// Rule register parser (R6). Reads docs/RULE-REGISTER.md, the one table of every rule in AGENTS.md
// with what enforces it, and its "Gate cards" table, which says which rules the rule gate
// (.claude/hooks/rule-gate.js) shows for each guarded action. Also reads AGENTS.md's sections and
// list items, so app/rule-register.test.js can prove every rule there has a register entry and
// every entry's anchor is still word for word in AGENTS.md.
//
// No dependencies; a parse problem throws, so the gate refuses visibly instead of showing no rules.

const fs = require('fs');
const path = require('path');

const REGISTER_PATH = path.join('docs', 'RULE-REGISTER.md');
const SKIPPED_SECTIONS = new Set(['Mako (Agent Command Center): rules for every agent', 'What this project is', 'History']);
const ITEM_LINE = /^ *(?:\d+\. |- )|^\*\*[A-Z]/;
const ANCHOR_WORDS = 8;
const MAX_CARD_RULES = 6;
const MAX_CARD_WORDS = 150;

const norm = (s) => s.replace(/\s+/g, ' ').trim();
// Windows checkouts get CRLF line endings (.gitattributes text=auto), so every reader splits on this.
const lf = (text) => String(text).replace(/\r\n?/g, '\n');
const words = (s) => norm(s).split(' ').filter(Boolean);

function headingText(line) {
  const m = /^(#{1,6}) +(.*)$/.exec(line);
  return m ? m[2].trim() : null;
}

// Sections of AGENTS.md: heading text -> the text under it, up to the next heading of any level.
function sections(text) {
  const out = new Map();
  let current = null;
  for (const line of lf(text).split('\n')) {
    const h = headingText(line);
    if (h !== null) {
      if (out.has(h)) throw new Error(`AGENTS.md has two headings named "${h}"`);
      current = h;
      out.set(h, '');
    } else if (current !== null) {
      out.set(current, out.get(current) + line + '\n');
    }
  }
  return out;
}

// The anchor of a list item or bold-led paragraph: its first eight words, marker removed.
function itemAnchor(lines, idx) {
  let section = null;
  for (let i = idx; i >= 0; i--) {
    const h = headingText(lines[i]);
    if (h !== null) { section = h; break; }
  }
  const body = lines[idx].replace(/^ *(?:\d+\. |- )/, '');
  return { section, anchor: words(body).slice(0, ANCHOR_WORDS).join(' ') };
}

// Every list item and bold-led paragraph in a rule section of AGENTS.md (code fences skipped).
function listItems(text) {
  const lines = lf(text).split('\n');
  const items = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^ *```/.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced || !ITEM_LINE.test(lines[i])) continue;
    const it = itemAnchor(lines, i);
    if (it.section === null || SKIPPED_SECTIONS.has(it.section)) continue;
    items.push({ line: i + 1, ...it });
  }
  return items;
}

function splitRow(line) {
  const cells = [];
  let cur = '';
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') { cur += '|'; i++; continue; }
    if (body[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += body[i];
  }
  cells.push(cur.trim());
  return cells;
}

// The first table after a "## <name>" heading, as arrays of cells (header and divider removed).
function tableAfter(text, name) {
  const lines = lf(text).split('\n');
  const start = lines.findIndex((l) => headingText(l) === name);
  if (start === -1) throw new Error(`${REGISTER_PATH} has no "${name}" heading`);
  const rows = [];
  let seenTable = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (headingText(l) !== null) break;
    if (!l.trim().startsWith('|')) { if (seenTable) break; continue; }
    seenTable = true;
    rows.push(splitRow(l));
  }
  if (rows.length < 3) throw new Error(`${REGISTER_PATH} "${name}" has no table rows`);
  return { header: rows[0], rows: rows.slice(2) };
}

const RULE_COLUMNS = ['ID', 'Rule (short form)', 'Section', 'Anchor (word for word)', 'Applies to', 'Enforced by'];

function parseRegister(text) {
  const { header, rows } = tableAfter(text, 'Register');
  if (header.join('|') !== RULE_COLUMNS.join('|')) {
    throw new Error(`${REGISTER_PATH} Register columns must be: ${RULE_COLUMNS.join(', ')}`);
  }
  const rules = new Map();
  for (const r of rows) {
    if (r.length !== RULE_COLUMNS.length) throw new Error(`${REGISTER_PATH}: row "${r[0]}" has ${r.length} cells`);
    const [id, short, section, anchor, applies, enforcedBy] = r;
    if (!/^[A-Z]{2}-\d+$/.test(id)) throw new Error(`${REGISTER_PATH}: bad rule ID "${id}"`);
    if (rules.has(id)) throw new Error(`${REGISTER_PATH}: rule ID ${id} is listed twice`);
    rules.set(id, { id, short, section, anchor, applies: applies.split(/;\s*/), enforcedBy });
  }
  const cardsTable = tableAfter(text, 'Gate cards');
  const cards = new Map();
  for (const [action, ids] of cardsTable.rows) {
    const list = ids.split(/,\s*/).filter(Boolean);
    // An empty or repeated card would let the gate pass an action after showing no rules, or
    // show the wrong ones, so both throw like any other parse problem.
    if (!action || list.length === 0) throw new Error(`${REGISTER_PATH}: gate card "${action}" names no rules`);
    if (cards.has(action)) throw new Error(`${REGISTER_PATH}: gate card "${action}" is listed twice`);
    for (const id of list) if (!rules.has(id)) throw new Error(`${REGISTER_PATH}: gate card "${action}" names unknown rule ${id}`);
    cards.set(action, list);
  }
  return { rules, cards };
}

function readRegister(projectDir) {
  return parseRegister(fs.readFileSync(path.join(projectDir, REGISTER_PATH), 'utf8'));
}

// The text the gate shows for one action: at most 6 rules and 150 words, or it throws.
function cardText(register, action) {
  const ids = register.cards.get(action);
  if (!ids) throw new Error(`${REGISTER_PATH} has no gate card for "${action}"`);
  if (ids.length > MAX_CARD_RULES) throw new Error(`gate card "${action}" names ${ids.length} rules (max ${MAX_CARD_RULES})`);
  const lines = ids.map((id) => `${id}: ${register.rules.get(id).short}`);
  const count = words(lines.join(' ')).length;
  if (count > MAX_CARD_WORDS) throw new Error(`gate card "${action}" is ${count} words (max ${MAX_CARD_WORDS})`);
  return { ids, lines };
}

module.exports = {
  REGISTER_PATH, MAX_CARD_RULES, MAX_CARD_WORDS, RULE_COLUMNS,
  norm, lf, words, sections, itemAnchor, listItems, parseRegister, readRegister, cardText,
};
