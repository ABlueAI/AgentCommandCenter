// Read-aloud text: turn rendered terminal text into speakable prose, then into sentence chunks.
//
// A pure ES module (no DOM, no model), so tts-text.test.js runs it directly. tts.js speaks
// each chunk as one synthesis call.
//
// Terminal text is wrapped at the screen's width, so a sentence often spans several lines.
// Lines are joined back into paragraphs; a paragraph ends only at a blank line, at a line that
// starts a list item or heading, or at a line of pure decoration (a box-drawing rule). A
// paragraph is cut into sentences only where a ., ! or ? is followed by a space or the end, so
// "Mako 1.1" and "app/main.js" stay whole, and never after "e.g.", "i.e." or a capital initial
// ("J. R. Tolkien"). A piece with no letter or digit is not spoken.

// A line that starts a new item: a bullet, quote or heading mark, a numbered item ("1." / "2)"),
// or a lettered one ("a." / "b)" / "(c)"), so each choice is its own spoken sentence. A line
// starting with two capital initials ("J. R. Tolkien") is wrapped prose, not a choice.
// En and em dashes are left out: wrapped prose can start a line with one ("— an aside").
const LIST_MARK = /^\s*(?:[#•*\-]+\s|\d{1,3}[.)]\s|\(?[A-Za-z]\)\s|(?![A-Z]\.\s[A-Z]\.(?:\s|$))[A-Za-z]\.\s)/;
const QUOTE = /^\s*>/;
// The voice model reads at most 510 sound tokens of one call and drops the rest without a word
// (vendor/kokoro.web.js truncates its input). A token is one phoneme, so the cap is on spoken
// length, not characters: one digit is several sounds ("7" is "seven"), a letter about one.
// spokenCost() estimates it from above, and no chunk's estimate passes this budget.
export const MAX_SPOKEN_COST = 400;
const HAS_WORD = /[\p{L}\p{N}]/u; // any script's letters or digits, not only ASCII
const HEADING = /^\s*#{1,6}\s/;
const ITEM_NUMBER = /^(?:\d{1,3}|[A-Za-z])[.)]$/;
// A piece ending in one of these is not a sentence's end: the next piece joins it.
const NOT_AN_END = /(?:^|[\s(])(?:[A-Z]|[eE]\.[gG]|[iI]\.[eE])\.$/;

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
      const pieces = [];
      for (const piece of para.split(/(?<=[.!?][)\]"'`”’]*)\s+/)) {
        const last = pieces[pieces.length - 1];
        // A numbered or lettered item's own "1." or "a." is not a sentence: keep it with its
        // text. Nor is "e.g.", "i.e." or an initial ("J."): the words after it join it.
        if (last !== undefined && ((pieces.length === 1 && ITEM_NUMBER.test(last)) || NOT_AN_END.test(last))) {
          pieces[pieces.length - 1] = `${last} ${piece}`;
        } else pieces.push(piece);
      }
      return pieces;
    })
    .flatMap(capped)
    .map((s) => s.trim())
    .filter((s) => HAS_WORD.test(s));
}

// An upper estimate of how many sound tokens the voice model makes of `text`, from measurements
// with its own phonemizer (tts-text.test.js checks it on real lines): an ASCII digit at most about
// 12 ("777777" is 72), a letter in a word with a vowel about 1 to 2, a letter of a run with no
// vowel or in capitals up to 10 (it is spelled out: "w", "xcxc", "API"), a letter of another script up to about 16 (CJK), a symbol up to 10 ("*"), a space or plain
// punctuation 1. Each estimate is rounded up from the worst measured.
const CHEAP = new Set([...',.;:!?\'"()[]-_`']);
// A lone ASCII letter, a run of them with no vowel ("w", "xcxc", "TLDR"), or a run in capitals
// with a vowel, plural or not ("API", "IEEE", "APIs": initialisms are spelled too; Codex's finding
// on 369856a) is read letter by letter. Only SPELL_WINDOW letters each way are looked at, so a long run costs linear time; a
// vowel further away is missed, which only raises the estimate.
const SPELL_WINDOW = 32;
function letterRun(cps, i) {
  let a = i, b = i;
  while (a > 0 && i - a < SPELL_WINDOW && /[A-Za-z]/.test(cps[a - 1])) a--;
  while (b < cps.length - 1 && b - i < SPELL_WINDOW && /[A-Za-z]/.test(cps[b + 1])) b++;
  return cps.slice(a, b + 1).join('');
}
function spelled(cps, i) {
  const run = letterRun(cps, i);
  // Capitals with at most one lower-case letter ("API", "APIs", "UIs") are an initialism.
  const lower = (run.match(/[a-z]/g) || []).length;
  return run.length === 1 || !/[aeiouyAEIOUY]/.test(run) || lower === 0 || (lower === 1 && run.length - lower >= 2);
}
function charCost(cps, i) {
  const c = cps[i];
  if (/\s/.test(c)) return 1;
  if (c >= '0' && c <= '9') return 12;
  // A word of at most 4 letters may be a lower-case initialism the phonemizer spells ("api" 10,
  // "uuid" 15, "url" 12, "ui" 7: measured 2026-12-25 with phonemizer 1.2.1; Codex's finding on
  // 8a5d18a), so its letters cost 4; a longer word is read as a word.
  if (/[A-Za-z]/.test(c)) return spelled(cps, i) ? 10 : (letterRun(cps, i).length <= 4 ? 4 : 2);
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

// Cuts a piece whose spoken estimate passes MAX_SPOKEN_COST at the last , ; or : that fits, else
// at the last space, else where the budget ends, so every word is spoken and no call passes the
// model's limit. It walks the piece once, in whole code points (never half an emoji), so a huge
// selection costs linear time. Each cut piece is checked again on its own: a cut inside a word can
// leave a run with no vowel, which is spelled out and costs more than it did in the whole word.
function capped(piece) {
  const cps = Array.from(piece.trim());
  const out = [];
  let start = 0;
  while (start < cps.length) {
    let cost = 0, end = start;
    while (end < cps.length) {
      const c = charCost(cps, end);
      if (cost + c > MAX_SPOKEN_COST && end > start) break;
      cost += c; end++;
    }
    // The last part is checked on its own too: its estimate in the walk saw the letters before it.
    if (end >= cps.length && spokenCost(cps.slice(start).join('')) <= MAX_SPOKEN_COST) {
      out.push(cps.slice(start).join('')); break;
    }
    let cut = -1; // a space right after the fitting part may cut
    for (let i = end; i > start && cut < 0; i--) if (/\s/.test(cps[i]) && /[,;:]/.test(cps[i - 1])) cut = i;
    for (let i = end; i > start && cut < 0; i--) if (/\s/.test(cps[i])) cut = i;
    if (cut < 0) cut = end;
    while (cut > start + 1 && spokenCost(cps.slice(start, cut).join('')) > MAX_SPOKEN_COST) cut--;
    out.push(cps.slice(start, cut).join(''));
    start = cut;
    while (start < cps.length && /\s/.test(cps[start])) start++;
  }
  return out.map((c) => c.trim()).filter(Boolean);
}
