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
const LIST_MARK = /^\s*(?:[>#•*\-–—]+\s|\d{1,3}[.)]\s)/;
const HAS_WORD = /[A-Za-z0-9]/;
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
    .replace(/[⌀-⏿■-◿⬀-⯿]/g, ''); // technical/geometric markers (●⏺⎿…)
  const paragraphs = [];
  let current = [];
  const flush = () => { if (current.length) paragraphs.push(current.join(' ')); current = []; };
  for (const rawLine of stripped.split(/\r?\n/)) {
    const line = stripMarks(rawLine);
    if (!HAS_WORD.test(line)) { flush(); continue; } // blank, decoration or punctuation only: a break
    if (LIST_MARK.test(rawLine)) flush();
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
      const pieces = para.split(/(?<=[.!?])\s+/);
      // A numbered item's own "1." is not a sentence: keep it with its text.
      if (pieces.length > 1 && ITEM_NUMBER.test(pieces[0])) pieces.splice(0, 2, `${pieces[0]} ${pieces[1]}`);
      return pieces;
    })
    .map((s) => s.trim())
    .filter((s) => HAS_WORD.test(s));
}
