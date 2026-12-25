// Run: node app/renderer/tts-text.test.js
// Plain Node.js, no framework. Read-aloud's text cleaning and sentence chunks (tts-text.js), the
// exact functions tts.js speaks with: wrapped terminal lines join into one sentence, and a dot
// inside "Mako 1.1" or "app/main.js" never cuts it.

import { cleanText, chunksOf } from './tts-text.js';
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0;
function eq(got, want, label) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}\n`); failed++; }
}
const speak = (raw) => chunksOf(cleanText(raw));

process.stdout.write('\nwrapped lines join into sentences\n');
eq(speak('The plan for Mako 1.1 is on main, and the change is in\napp/main.js, near the top.'),
  ['The plan for Mako 1.1 is on main, and the change is in app/main.js, near the top.'],
  'a sentence wrapped at the screen edge is one chunk, with "Mako 1.1" and "app/main.js" whole');
eq(speak('First sentence ends here. Second one\ncontinues on the next line. Third!'),
  ['First sentence ends here.', 'Second one continues on the next line.', 'Third!'],
  'a sentence is cut at a dot, ! or ? followed by a space, and wrapped parts join');
eq(speak('Is it done? Yes.'), ['Is it done?', 'Yes.'], 'a question mark followed by a space ends a sentence');

process.stdout.write('\nonly a dot followed by a space ends a sentence\n');
eq(speak('Version 1.2.3 of node.js runs e.g.the tests.'), ['Version 1.2.3 of node.js runs e.g.the tests.'],
  'dots inside numbers, file names and words never cut');
eq(speak('See PR #934. It merges.'), ['See PR #934.', 'It merges.'], 'a dot after a number and a space does cut');
eq(speak('Wait...'), ['Wait...'], 'trailing dots stay with their sentence');

process.stdout.write('\nblank lines and list marks start a new piece\n');
eq(speak('One paragraph\n\nAnother paragraph'), ['One paragraph', 'Another paragraph'], 'a blank line ends a paragraph');
eq(speak('Steps:\n- install the app\n- run it\n* or not\n• bullet'),
  ['Steps:', 'install the app', 'run it', 'or not', 'bullet'], 'each bullet is its own piece, never joined to the line before');
eq(speak('Do this:\n1. first step\n2) second step\n3. third'),
  ['Do this:', '1. first step', '2) second step', '3. third'], 'numbered items start new pieces');
eq(speak('- a bullet that wraps\n  onto a second line'), ['a bullet that wraps onto a second line'],
  'a wrapped bullet joins its own continuation line');
eq(speak('Above the rule\n────────────\nBelow the rule'), ['Above the rule', 'Below the rule'],
  'a box-drawing rule between lines is a break, not joined');
eq(speak('## Heading\nBody text'), ['Heading', 'Body text'], 'a heading is its own piece');

eq(speak('earlier output line\n⏺ The reply starts here and wraps\n  onto this line.\n  ⎿ a tool line'),
  ['earlier output line', 'The reply starts here and wraps onto this line.', 'a tool line'],
  'a line-leading marker (Claude Code\'s ⏺ or ⎿) starts a new piece; its block\'s wrapped lines join');
eq(speak('a mid ● marker'), ['a mid marker'], 'a marker inside a line is dropped, not spoken');

process.stdout.write('\npieces with no letter or digit are not spoken\n');
eq(speak('Done. ... !!! ?'), ['Done.'], 'punctuation-only pieces are dropped');
eq(speak('⠋⠙⠹\n───\n●'), [], 'spinner, rule and marker lines speak nothing');
eq(cleanText(''), '', 'empty text cleans to nothing');
eq(chunksOf(''), [], 'empty text has no chunks');
eq(speak('\x1b[32mGreen text.\x1b[0m Plain.'), ['Green text.', 'Plain.'], 'ANSI colour codes are removed');
eq(speak('Line one\r\nline two.'), ['Line one line two.'], 'Windows line endings join the same way');

process.stdout.write('\ntts.js speaks through these functions\n');
const ttsSource = readFileSync(new URL('./tts.js', import.meta.url), 'utf8');
eq(/import \{ cleanText, chunksOf \} from '\.\/tts-text\.js';/.test(ttsSource) && !/function (cleanText|chunksOf)\(/.test(ttsSource),
  true, 'tts.js imports cleanText and chunksOf from tts-text.js and keeps no copy of its own');

process.stdout.write(`\ntts-text: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
