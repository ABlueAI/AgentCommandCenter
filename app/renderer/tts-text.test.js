// Run: node app/renderer/tts-text.test.js
// Plain Node.js, no framework. Read-aloud's text cleaning and sentence chunks (tts-text.js), the
// exact functions tts.js speaks with: wrapped terminal lines join into one sentence, and a dot
// inside "Mako 1.1" or "app/main.js" never cuts it.

import { cleanText, chunksOf, spokenCost, MAX_SPOKEN_COST } from './tts-text.js';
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
eq(speak('Results:\n✓ first check\n✗ second check\n☐ to do\n→ next step'), ['Results:', 'first check', 'second check', 'to do', 'next step'],
  'a line-leading check mark, cross, box or arrow starts a new piece and is not spoken');
eq(speak('a mid ● marker'), ['a mid marker'], 'a marker inside a line is dropped, not spoken');

eq(speak('Said:\n> quoted line that wraps\n> onto a second quoted line\nAfter the quote.'),
  ['Said:', 'quoted line that wraps onto a second quoted line', 'After the quote.'],
  'a quote is its own piece and its wrapped lines join');
eq(speak('Some prose that wraps\n— an aside that goes on.'), ['Some prose that wraps an aside that goes on.'],
  'a wrapped line starting with an em dash joins the line above');
eq(speak('The plan for Mako\n1.1 is ready and PR\n#934 merged.'), ['The plan for Mako 1.1 is ready and PR 934 merged.'],
  'a wrapped line starting "1.1" or "#934" (no space after the mark) joins the line above');
eq(speak('It ran (twice.) Then "it stopped." Done.'), ['It ran (twice.)', 'Then "it stopped."', 'Done.'],
  'a sentence ending in .) or ." is cut after the closing mark');

// Blue's audit fix (a), 2026-12-27 ("57 yes"): "a. Merge now" and "b. Wait" ran together, so
// "Merge now b." was one spoken sentence and the letter was heard with the wrong choice.
process.stdout.write('\nlettered choices are their own sentences, like numbered ones\n');
eq(speak('Pick one:\na. Merge now\nb. Wait'), ['Pick one:', 'a. Merge now', 'b. Wait'],
  'a lettered choice with a dot starts its own sentence and keeps its letter');
eq(speak('Pick one:\n  a) Merge now\n  b) Wait for CI'), ['Pick one:', 'a) Merge now', 'b) Wait for CI'],
  'an indented lettered choice with a bracket starts its own sentence');
eq(speak('Pick one:\n(a) Merge now\n(b) Wait'), ['Pick one:', '(a) Merge now', '(b) Wait'],
  'a choice written "(a)" starts its own sentence');
eq(speak('Options:\nA. Merge now. It is safe.\nB. Wait'), ['Options:', 'A. Merge now.', 'It is safe.', 'B. Wait'],
  'capital letters work the same, and a choice\'s own sentences still split after its first');
eq(speak('Do this:\n1. Merge #935\n   a. check CI\n   b. read the summary\n2. Wait'),
  ['Do this:', '1. Merge #935', 'a. check CI', 'b. read the summary', '2. Wait'],
  'a mixed list (numbers with lettered sub-items) gives each item its own sentence');
eq(speak('a. Merge now, the checks\n   are green\nb. Wait'), ['a. Merge now, the checks are green', 'b. Wait'],
  'a lettered choice that wraps joins its own continuation line');

process.stdout.write('\n"e.g.", "i.e." and initials are not cut\n');
eq(speak('Use a flag, e.g. the dry run.'), ['Use a flag, e.g. the dry run.'], '"e.g." followed by a space does not end the sentence');
eq(speak('One way, i.e. the slow one. Then stop.'), ['One way, i.e. the slow one.', 'Then stop.'], '"i.e." does not end the sentence; the dot after it does');
eq(speak('Written by J. R. Tolkien in 1937.'), ['Written by J. R. Tolkien in 1937.'], 'initials are not cut');
eq(speak('The book is by\nJ. R. Tolkien and it is long.'), ['The book is by J. R. Tolkien and it is long.'],
  'a wrapped line that starts with an initial and a capital letter joins the line above');
eq(speak('Take plan B. Then stop.'), ['Take plan B. Then stop.'],
  'a sentence ending in one capital letter runs into the next (the cost of keeping initials whole), and every word is spoken');
eq(speak('Take plan b. Then stop.'), ['Take plan b.', 'Then stop.'], 'a lower-case single letter mid-text still ends a sentence');
eq(speak('The book is by\nJ. R.\nTolkien'), ['The book is by J. R. Tolkien'], 'a wrapped line that ends at the second initial is still prose');
eq(speak('The book is by\nJ. Smith and it is long.'), ['The book is by', 'J. Smith and it is long.'],
  'a wrapped line starting with one initial is taken for a choice (the known cost; every word is spoken)');
eq(speak('Use a flag (e.g. the dry run). E.g. this one.'), ['Use a flag (e.g. the dry run).', 'E.g. this one.'],
  '"(e.g." and a capital "E.g." do not end the sentence either');
eq(speak('Pick one: a. Merge now b. Wait'), ['Pick one: a.', 'Merge now b.', 'Wait'],
  'a lettered list written on one line is spoken as before (only a choice at the start of a line counts)');
eq(speak('e.g. this line\nwraps'), ['e.g. this line wraps'], 'a line starting with "e.g." is not taken for a lettered choice');

process.stdout.write('\nno chunk passes the voice model\'s limit\n');
const fits = (cs) => cs.every((c) => spokenCost(c) <= MAX_SPOKEN_COST);
// Blue's evening merge line: on the 300-character cap this was one chunk past the model's 510
// sound tokens (599 measured 2026-12-25 with kokoro-js 1.2.1's own text preparation, 541 with the
// raw phonemizer below), so the last numbers were never spoken.
const prList = Array.from({ length: 20 }, (_, i) => `#${901 + i}`).join(', ');
const mergeLine = `Merge order: ${prList}`;
const hashes = Array.from({ length: 10 }, (_, i) => `${'fadef59531f7faf60ec835b5d3d36da9e6d8622'}${i}`).join(' ');
const dates = Array.from({ length: 20 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')} 09:${String(i * 3).padStart(2, '0')} UTC`).join(', ');
{
  const mc = speak(mergeLine);
  eq(mc.length > 1 && fits(mc), true, 'the merge-order line with 20 PR numbers is cut into chunks that fit the spoken budget');
  eq(mc.slice(0, -1).every((c) => c.endsWith(',')), true, 'and it is cut after a comma, between two numbers');
  eq(mc.join(' '), mergeLine, 'and every number is spoken, in order');
  const hc = speak(hashes);
  eq(fits(hc) && hc.join(' ') === hashes, true, 'commit hashes are cut at spaces, each chunk within the budget, nothing lost');
  const dc = speak(dates);
  eq(fits(dc) && dc.join(' ') === dates, true, 'dates with times are cut within the budget, nothing lost');
  eq(speak('Merge order: #901, then #902.'), ['Merge order: #901, then #902.'], 'a short line with numbers stays one chunk');
  const words = Array.from({ length: 400 }, (_, i) => `word${i}`);
  const long = words.join(' ');
  const chunks = speak(long);
  eq(fits(chunks) && chunks.length > 1, true, 'a long paragraph with no punctuation is cut into chunks that fit the budget');
  eq(chunks.join(' ').split(' '), words, 'and together the chunks hold every word, in order');
  const prose = 'The builder updates the summary and marks the change ready once the checks are green and no finding is open '.repeat(6).trim();
  const pc = speak(prose);
  eq(pc.every((c) => c.length >= 150) || pc.length === 1, true, 'plain prose still makes long chunks (no needless pauses)');
  const commas = Array.from({ length: 60 }, (_, i) => `item number ${i}`).join(', ');
  const cc = speak(commas);
  eq(cc.slice(0, -1).every((c) => c.endsWith(',')) && fits(cc), true, 'a long list is cut after a comma, not inside a phrase');
  const noSpace = '7'.repeat(100);
  const nc = speak(noSpace);
  eq(nc.join('') === noSpace && nc.length > 1 && fits(nc), true, 'digits with no space at all are cut where the budget ends, nothing lost');
  const vowelLast = 'bcd'.repeat(70) + 'a'; // cut inside the word, the part before the vowel is spelled out
  const vc = speak(vowelLast);
  eq(vc.join('') === vowelLast && fits(vc), true, 'a hard cut inside a long word is checked again on its own, so it still fits');
  const tailCut = 'a'.repeat(200) + 'w'.repeat(65); // the last part, after a hard cut, is a spelled-out run
  const tc = chunksOf(tailCut);
  eq(tc.join('') === tailCut && fits(tc), true, `the last part after a hard cut is checked again on its own, so it still fits (${tc.map(spokenCost).join(', ')})`);
  // Codex's finding on 369856a: "API" has a vowel but is spelled out (604 sounds measured with the
  // phonemizer for these five lines; the old estimate was 384, so they were one chunk).
  const caps = Array(5).fill(Array(11).fill('API').join(' ')).join('\n');
  const ac = speak(caps);
  eq(ac.length > 1 && fits(ac) && ac.join(' ') === caps.replace(/\n/g, ' '), true, `initialisms in capitals ("API") are costed as spelled out, so they are cut to fit (${ac.map(spokenCost).join(', ')})`);
  eq(spokenCost('API') >= 30 && spokenCost('Api') < 30, true, 'a word in capitals costs as spelled out; the same word in lower case does not');
  eq(spokenCost('APIs') >= 40 && spokenCost('UIs') >= 30 && spokenCost('GitHub') < 30, true, 'a plural initialism ("APIs", "UIs") costs as spelled out; a word like "GitHub" does not');
  // Codex's finding on 8a5d18a: lower-case initialisms ("api", "uuid") are spelled out too (604
  // sounds measured for these five lines; the estimate was 384, so they were one chunk).
  const lowers = Array(5).fill(Array(11).fill('api').join(' ')).join('\n');
  const lc = speak(lowers);
  eq(lc.length > 1 && fits(lc) && lc.join(' ') === lowers.replace(/\n/g, ' '), true, `short lower-case words ("api") are costed as if spelled out, so they are cut to fit (${lc.map(spokenCost).join(', ')})`);
  eq(spokenCost('uuid') >= 15 && spokenCost('url') >= 12 && spokenCost('ui') >= 7 && spokenCost('compute') < 20, true, 'a word of up to 4 letters costs at least its measured spelling ("uuid" 15, "url" 12, "ui" 7); a longer word ("compute") stays cheap');
  const code = Array.from({ length: 1250 }, (_, i) => `  const value${i} = compute(item${i}, 42);`).join('\n');
  const t0 = performance.now();
  const big = speak(code);
  const ms = performance.now() - t0;
  eq(fits(big) && ms < 2000, true, `a 50,000-character selection is cut in linear time (${Math.round(ms)} ms, under 2 s)`);
  const emoji = 'a' + '𝐀'.repeat(300); // a letter made of two code units
  const ec = chunksOf(emoji);
  eq(ec.join('') === emoji && ec.length > 1 && ec.every((c) => !/[\ud800-\udbff]$/.test(c) && !/^[\udc00-\udfff]/.test(c)), true, 'a hard cut never splits a two-unit character (an emoji or 𝐀) in two');
}

// The estimate checked against the voice model's own phonemizer (a kokoro-js dependency in
// app/node_modules; its tokens are the phoneme string's characters). In CI it must load.
process.stdout.write('\nmeasured with the phonemizer\n');
{
  let phonemize = null;
  try { ({ phonemize } = await import('phonemizer')); } catch (err) {
    if (process.env.CI) { process.stderr.write(`  ✗ FAIL: the phonemizer did not load in CI: ${err.message}\n`); failed++; }
    else process.stdout.write(`  - SKIPPED (not in CI): the phonemizer did not load (${err.message}); run npm ci in app/\n`);
  }
  if (phonemize) {
    const all = [mergeLine, hashes, dates, 'The plan for Mako 1.1 is on main, and the change is in app/main.js.',
      Array(5).fill(Array(11).fill('API').join(' ')).join('\n'), 'The IEEE API and the USB NASA TLDR UTC JSON HTTP API. '.repeat(8),
      'APIs '.repeat(60), 'CPUs GPUs UIs '.repeat(30), 'The APIs, CPUs, GPUs and UIs. '.repeat(10),
      Array(5).fill(Array(11).fill('api').join(' ')).join('\n'), 'the api, uuid, url, ui and id of each io json row. '.repeat(10)]
      .flatMap((t) => speak(t));
    let worst = 0, under = [];
    for (const c of all) {
      const tokens = (await phonemize(c, 'en-us')).join(' ').length;
      worst = Math.max(worst, tokens);
      if (tokens > spokenCost(c)) under.push(`${tokens} > ${spokenCost(c)}: ${c}`);
    }
    eq(worst < 500, true, `every chunk of the merge line, hashes and dates is under 500 sound tokens (worst ${worst})`);
    eq(under, [], 'the estimate is never below the measured count on these lines');
    const whole = (await phonemize(mergeLine, 'en-us')).join(' ').length;
    eq(whole > 510, true, `the whole merge line is past the model's 510 (${whole}), so the cut is needed`);
  }
}

process.stdout.write('\npieces with no letter or digit are not spoken\n');
eq(speak('Done. ... !!! ?'), ['Done.'], 'punctuation-only pieces are dropped');
eq(speak('⠋⠙⠹\n───\n●'), [], 'spinner, rule and marker lines speak nothing');
eq(speak('Hello. Привет мир. 你好。'), ['Hello.', 'Привет мир.', '你好。'], 'a sentence in another script is spoken, not dropped');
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
