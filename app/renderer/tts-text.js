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

// A line that starts a new item: a bullet, quote or heading mark, or a numbered item ("1." / "2)").
// En and em dashes are left out: wrapped prose can start a line with one ("— an aside").
const LIST_MARK = /^\s*(?:[#•*\-]+\s|\d{1,3}[.)]\s)/;
const QUOTE = /^\s*>/;
// The voice model reads at most 510 sound tokens of one call and drops the rest without a word
// (vendor/kokoro.web.js truncates its input). A token is one phoneme, so the cap is on spoken
// length, not characters: one digit is several sounds ("7" is "seven"), a letter about one.
// spokenCost() estimates it from above, and no chunk's estimate passes this budget.
export const MAX_SPOKEN_COST = 400;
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

// An upper estimate of how many sound tokens the voice model makes of `text`, from measurements
// with its own phonemizer (tts-text.test.js checks it on real lines): an ASCII digit at most about
// 12 ("777777" is 72), a letter in a word with a vowel about 1 to 2, a letter of a run with no
// vowel up to 10 (it is spelled out: "w", "xcxc"), a letter of another script up to about 16 (CJK), a symbol up to 10 ("*"), a space or plain
// punctuation 1. Each estimate is rounded up from the worst measured.
const CHEAP = new Set([...',.;:!?\'"()[]-_`']);
// A lone ASCII letter, or a run of them with no vowel ("w", "xcxc", "TLDR"), is read letter by letter.
function spelled(cps, i) {
  let a = i, b = i;
  while (a > 0 && /[A-Za-z]/.test(cps[a - 1])) a--;
  while (b < cps.length - 1 && /[A-Za-z]/.test(cps[b + 1])) b++;
  return a === b || !/[aeiouyAEIOUY]/.test(cps.slice(a, b + 1).join(''));
}
function charCost(cps, i) {
  const c = cps[i];
  if (/\s/.test(c)) return 1;
  if (c >= '0' && c <= '9') return 12;
  if (/[A-Za-z]/.test(c)) return spelled(cps, i) ? 10 : 2;
  if (/\p{Script=Latin}/u.test(c)) return 2;
  if (/[\p{L}\p{N}]/u.test(c)) return 16;
  if (CHEAP.has(c)) return 1;
  return 10;
}
export function spokenCost(text) {
  const cps = Array.from(String(text || ''));
  let cost = 0;
  for (let i = 0; i < cps.length; i++) cost += charCost(cps, i);
  return cost;
}

// The longest start of `text` whose estimate fits the budget, in whole code points (never half
// an emoji). At least one code point, so a cut always moves on.
function fittingPrefix(text) {
  const cps = Array.from(text);
  let cost = 0, n = 0, len = 0;
  while (n < cps.length) {
    cost += charCost(cps, n);
    if (cost > MAX_SPOKEN_COST && n > 0) break;
    len += cps[n].length; n++;
  }
  return text.slice(0, len);
}

// Cuts a piece whose spoken estimate passes MAX_SPOKEN_COST at the last , ; or : that fits, else
// at the last space, else where the budget ends, so every word is spoken and no call passes the
// model's limit.
function capped(piece) {
  const out = [];
  let rest = piece.trim();
  while (spokenCost(rest) > MAX_SPOKEN_COST) {
    const fit = fittingPrefix(rest);
    const head = rest.slice(0, fit.length + 1); // a space right after the fitting part may cut
    let cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '));
    if (cut > 0) cut += 1; // keep the comma with the words before it
    else cut = head.lastIndexOf(' ');
    if (cut <= 0) cut = fit.length;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
