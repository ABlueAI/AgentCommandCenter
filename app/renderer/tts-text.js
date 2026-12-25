// Read-aloud text: turn rendered terminal text into speakable prose, then into sentence chunks.
//
// A pure ES module (no DOM, no model), so tts-text.test.js runs it directly. tts.js speaks
// each chunk as one synthesis call.
//
// Terminal text is wrapped at the screen's width, so a sentence often spans several lines.
// Lines are joined back into paragraphs; a paragraph ends only at a blank line, at a line that
// starts a list item or heading, or at a line of pure decoration (a box-drawing rule). A
// paragraph is cut into sentences only where a ., ! or ? is followed by a space or the end, so
// "Mako 1.1" and "app/main.js" stay whole. A piece with no letter or digit is not spoken.

import { sliceWhole } from './slice-whole.js';

// A line that starts a new item: a bullet, quote or heading mark, or a numbered item ("1." / "2)").
// En and em dashes are left out: wrapped prose can start a line with one ("— an aside").
const LIST_MARK = /^\s*(?:[#•*\-]+\s|\d{1,3}[.)]\s)/;
const QUOTE = /^\s*>/;
// The voice model reads at most about 500 tokens of one call and drops the rest without a word
// (vendor/kokoro.web.js truncates its input), so no chunk is longer than this many characters.
export const MAX_CHUNK_CHARS = 300;
const HAS_WORD = /[\p{L}\p{N}]/u; // any script's letters or digits, not only ASCII
const HEADING = /^\s*#{1,6}\s/;
const ITEM_NUMBER = /^\d{1,3}[.)]$/;

function stripMarks(line) {
  return line.replace(/^[\s>#•*\-–—]+/, '').replace(/[ \t]+/g, ' ').trim();
}

// Strips ANSI, box-drawing, spinners and tool or bullet markers, and joins wrapped lines into
// paragraphs, one per line of the result (light cleaning: completeness over brevity).
export function cleanText(raw) {
  if (!raw) return '';
  const stripped = String(raw)
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')      // ANSI CSI escapes
    .replace(/[─-▟]/g, ' ')                 // box-drawing + block elements
    .replace(/[⠀-⣿]/g, '')                  // braille (spinner frames)
    // A marker that starts a line (Claude Code's ⏺ before each reply block) starts a new piece,
    // like a bullet; anywhere else it is dropped.
    .replace(/^([ \t]*)[⌀-⏿■-◿⬀-⯿]+/gm, '$1• ')
    // So does a line-leading arrow, check mark or other dingbat (→ ✓ ✗ ☐ ☒), as in test output
    // and checklists; inside a line these stay as they are.
    .replace(/^([ \t]*)[\u2190-\u21FF\u2600-\u27BF]+/gm, '$1• ')
    .replace(/[⌀-⏿■-◿⬀-⯿]/g, ''); // technical/geometric markers (●⏺⎿…)
  const paragraphs = [];
  let current = [];
  let quoting = false;
  const flush = () => { if (current.length) paragraphs.push(current.join(' ')); current = []; };
  for (const rawLine of stripped.split(/\r?\n/)) {
    const line = stripMarks(rawLine);
    if (!HAS_WORD.test(line)) { flush(); quoting = false; continue; } // blank, decoration or punctuation only: a break
    const quote = QUOTE.test(rawLine);
    // A quote starts a new piece, and its own wrapped lines join; text after it starts another.
    if (LIST_MARK.test(rawLine) || quote !== quoting) flush();
    quoting = quote;
    current.push(line);
    if (HEADING.test(rawLine)) flush(); // a heading never runs into the text under it
  }
  flush();
  return paragraphs.join('\n');
}

// Cuts cleaned text (one paragraph per line) into sentence chunks for gap-less playback.
export function chunksOf(text) {
  if (!text) return [];
  return String(text)
    .split(/\n+/)
    .flatMap((para) => {
      // A sentence ends at . ! or ? (with any closing quote, bracket or backtick) and a space.
      const pieces = para.split(/(?<=[.!?][)\]"'`”’]*)\s+/);
      // A numbered item's own "1." is not a sentence: keep it with its text.
      if (pieces.length > 1 && ITEM_NUMBER.test(pieces[0])) pieces.splice(0, 2, `${pieces[0]} ${pieces[1]}`);
      return pieces;
    })
    .flatMap(capped)
    .map((s) => s.trim())
    .filter((s) => HAS_WORD.test(s));
}

// Cuts a piece longer than MAX_CHUNK_CHARS at the last , ; or : before the cap, else at the last
// space, else at the cap itself, so every word is spoken and no call passes the model's limit.
function capped(piece) {
  const out = [];
  let rest = piece.trim();
  while (rest.length > MAX_CHUNK_CHARS) {
    const head = rest.slice(0, MAX_CHUNK_CHARS + 1);
    let cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '));
    if (cut > 0) cut += 1; // keep the comma with the words before it
    else cut = head.lastIndexOf(' ');
    if (cut <= 0) cut = sliceWhole(rest, MAX_CHUNK_CHARS).length; // never half an emoji
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
