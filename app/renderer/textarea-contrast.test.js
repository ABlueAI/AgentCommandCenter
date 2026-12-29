'use strict';
// Run: node app/renderer/textarea-contrast.test.js
//
// Plain Node.js, no framework. Measures, from styles.css itself, that a textarea in a dialog (today
// only Video Scout's "Analysis focus / instructions" box) is visible in every theme Mako ships: the
// colours the `.modal textarea` rules name are resolved per theme and the WCAG contrast ratios computed.
// The rules are scoped to `.modal` so xterm's hidden helper textarea and the Library follow-up box
// (`.lib-followup-q`, which has its own surface) keep their own styles.
//   - box edge against the dialog (--panel): at least 3:1   (WCAG 1.4.11)
//   - focus ring against the dialog:         at least 3:1   (WCAG 1.4.11)
//   - text and placeholder on the box:       at least 4.5:1 (WCAG 1.4.3)
// It also pins that the box takes the look of `input` and that every theme in the picker is measured.

const fs = require('fs');
const path = require('path');
const { stripCssComments } = require('../test-helpers/strip-comments');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// Comments go, strings stay whole (a '/*' inside a string hides no rule; #1011).
const css = stripCssComments(fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8').replace(/\r\n/g, '\n'));
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

// --- the CSS, read as rules ---------------------------------------------------------------------
function declarations(body) {
  const out = {};
  for (const part of body.split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
// Every rule whose selector list contains exactly `selector`, merged in source order.
function rule(selector) {
  const out = {}; let found = false;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].split(',').map((s) => s.trim()).includes(selector)) { Object.assign(out, declarations(m[2])); found = true; }
  }
  return found ? out : null;
}

// --- colours ------------------------------------------------------------------------------------
function parseHex(value) {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) throw new Error(`not a 6-digit hex colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}
// Resolves the forms the textarea rules use: a hex colour, var(--token), and
// color-mix(in srgb, A P%, B). Anything else throws, so a rule this test can't measure fails it.
function resolveColour(value, tokens) {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) {
    if (!(ref[1] in tokens)) throw new Error(`unknown token ${ref[1]}`);
    return resolveColour(tokens[ref[1]], tokens);
  }
  const mix = /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%\s*,\s*(.+?)\)$/.exec(v);
  if (mix) {
    const a = resolveColour(mix[1], tokens), b = resolveColour(mix[3], tokens), p = Number(mix[2]) / 100;
    return a.map((c, i) => c * p + b[i] * (1 - p));
  }
  return parseHex(v);
}
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
// The colour in a `border` / `outline` shorthand: its last word-or-function.
function shorthandColour(value) {
  const m = /((?:var|color-mix)\(.*\)|#[0-9a-f]{6})\s*$/i.exec(value.trim());
  if (!m) throw new Error(`no colour in shorthand: ${value}`);
  return m[1];
}

// The helpers themselves, against known values, so a broken formula can't pass everything.
assert(Math.abs(contrast([0, 0, 0], [255, 255, 255]) - 21) < 1e-9, 'black on white is 21:1');
assert(Math.abs(contrast(parseHex('#767676'), [255, 255, 255]) - 4.54) < 0.01, '#767676 on white is 4.54:1');
const grey = contrast(resolveColour('color-mix(in srgb, #ffffff 50%, #000000)', {}), [0, 0, 0]);
assert(grey > 5.2 && grey < 5.4, `a 50% white-black mix is mid grey (${grey.toFixed(2)}:1 on black, expected about 5.28)`);

// --- the themes ---------------------------------------------------------------------------------
const base = rule(':root');
const pickerThemes = [...html.matchAll(/<select id="themeSelect">([\s\S]*?)<\/select>/g)]
  .flatMap((m) => [...m[1].matchAll(/<option value="([^"]+)"/g)].map((o) => o[1]));
assert(pickerThemes.length >= 5, `the theme picker lists the themes (${pickerThemes.join(', ')})`);
const cssThemes = [...css.matchAll(/:root\[data-theme="([^"]+)"\]\s*\{/g)].map((m) => m[1]);
// "obsidian" is the default: the plain :root tokens, with no data-theme block of its own.
const themes = {};
for (const name of new Set([...pickerThemes, ...cssThemes])) {
  const own = rule(`:root[data-theme="${name}"]`);
  assert(own !== null || name === 'obsidian', `theme "${name}" has its tokens in styles.css`);
  themes[name] = { ...base, ...(own || {}) };
}

// --- the textarea rules -------------------------------------------------------------------------
const box = rule('.modal textarea');
const placeholder = rule('.modal textarea::placeholder');
const focus = rule('.modal textarea:focus');
const input = rule('input');
const invalid = rule('.modal textarea.invalid');
assert(box && placeholder && focus && input && invalid, 'styles.css styles textarea, its placeholder, its focus state and its refused state');

if (box && placeholder && focus && input && invalid) {
  for (const prop of ['background', 'color', 'border-radius', 'padding', 'font-family', 'font-size']) {
    assert(box[prop] === input[prop], `textarea ${prop} matches input (${input[prop]})`);
  }
  assert(box.width === '100%' && box.display === 'block', 'the box spans the dialog on its own line');
  assert(/^2px solid /.test(focus.outline || ''), 'focus draws a 2px outline ring');
  assert(placeholder.opacity === '1', 'the placeholder colour is not dimmed further by opacity');

  for (const [name, tokens] of Object.entries(themes)) {
    const dialog = resolveColour(tokens['--panel'], tokens);
    const surface = resolveColour(box.background, tokens);
    const edge = contrast(resolveColour(shorthandColour(box.border), tokens), dialog);
    const ring = contrast(resolveColour(shorthandColour(focus.outline), tokens), dialog);
    const focusEdge = contrast(resolveColour(focus['border-color'], tokens), dialog);
    const text = contrast(resolveColour(box.color, tokens), surface);
    const hint = contrast(resolveColour(placeholder.color, tokens), surface);
    assert(edge >= 3, `${name}: box edge vs dialog ${edge.toFixed(2)}:1 (needs 3:1)`);
    assert(ring >= 3 && focusEdge >= 3, `${name}: focus ring vs dialog ${ring.toFixed(2)}:1 (needs 3:1)`);
    const refused = contrast(resolveColour(invalid['border-color'], tokens), dialog);
    assert(refused >= 3, `${name}: refused-value edge vs dialog ${refused.toFixed(2)}:1 (needs 3:1)`);
    assert(text >= 4.5, `${name}: text on the box ${text.toFixed(2)}:1 (needs 4.5:1)`);
    assert(hint >= 4.5, `${name}: placeholder on the box ${hint.toFixed(2)}:1 (needs 4.5:1)`);
  }
}

// --- input and select (issue #408) --------------------------------------------------------------
// The same measures for every text box and drop-down: edge 3:1 on the dialog, text and placeholder
// 4.5:1 on the field.
const select = rule('select');
const inputHint = rule('input::placeholder');
assert(select && inputHint, 'styles.css styles select and the input placeholder');
if (select && input && inputHint) {
  assert(inputHint.opacity === '1', 'the input placeholder colour is not dimmed further by opacity');
  for (const [name, tokens] of Object.entries(themes)) {
    const dialog = resolveColour(tokens['--panel'], tokens);
    const inputSurface = resolveColour(input.background, tokens);
    const selectSurface = resolveColour(select.background, tokens);
    const inputEdge = contrast(resolveColour(shorthandColour(input.border), tokens), dialog);
    const selectEdge = contrast(resolveColour(shorthandColour(select.border), tokens), dialog);
    assert(inputEdge >= 3, `${name}: input edge vs dialog ${inputEdge.toFixed(2)}:1 (needs 3:1)`);
    assert(selectEdge >= 3, `${name}: select edge vs dialog ${selectEdge.toFixed(2)}:1 (needs 3:1)`);
    const inputText = contrast(resolveColour(input.color, tokens), inputSurface);
    const selectText = contrast(resolveColour(select.color, tokens), selectSurface);
    assert(inputText >= 4.5 && selectText >= 4.5, `${name}: field text ${inputText.toFixed(2)}:1 / ${selectText.toFixed(2)}:1 (needs 4.5:1)`);
    const hint = contrast(resolveColour(inputHint.color, tokens), inputSurface);
    assert(hint >= 4.5, `${name}: input placeholder on the field ${hint.toFixed(2)}:1 (needs 4.5:1)`);
  }
}
// #408's low: no later, more specific rule may give a field the faint --border edge again. A field
// rule names the element (input, select, textarea) or a class that a field carries in index.html
// (the Library bar's .lib-search and .lib-filter, for example), and every border property counts,
// --border as a var() fallback included. Two fields keep their own look on purpose:
// .lib-followup-q sits on its own #06090d surface (see the header), and .mk-palette-input has no
// box edge (border: 0), only the palette's divider line from the UI overhaul's --mk-line.
{
  const OWN_LOOK = new Set(['lib-followup-q', 'mk-palette-input']);
  const fieldClasses = new Set();
  for (const tag of html.matchAll(/<(?:input|select|textarea)\b[^>]*\bclass="([^"]+)"/g)) {
    for (const c of tag[1].split(/\s+/)) if (c && !OWN_LOOK.has(c)) fieldClasses.add(c);
  }
  assert(fieldClasses.has('lib-search') && fieldClasses.has('lib-filter'), `field classes are read from index.html (${[...fieldClasses].join(', ')})`);
  const isField = (s) => /(^|[\s>+~])(input|select|textarea)\b/.test(s)
    || [...s.matchAll(/\.([\w-]+)/g)].some((c) => fieldClasses.has(c[1]));
  const faint = [];
  let fieldRules = 0;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const fields = m[1].split(',').map((s) => s.trim()).filter(isField);
    if (!fields.length) continue;
    fieldRules++;
    for (const [prop, value] of Object.entries(declarations(m[2]))) {
      if (/^border(-(top|right|bottom|left))?(-color)?$/.test(prop) && /--border\b/.test(value)) faint.push(`${fields.join(', ')} { ${prop}: ${value} }`);
    }
  }
  assert(fieldRules >= 12, `the field rules are found (${fieldRules})`);
  assert(faint.length === 0, `no field rule uses the faint --border edge${faint.length ? ': ' + faint.join('; ') : ''}`);
  // The Library bar's fields sit on --bg, not the dialog: their edge is measured there too.
  for (const cls of ['lib-search', 'lib-filter']) {
    const r = rule(`.${cls}`);
    assert(r && r.border, `.${cls} sets its own edge`);
    if (!r || !r.border) continue;
    for (const [name, tokens] of Object.entries(themes)) {
      const edgeColour = resolveColour(shorthandColour(r.border), tokens);
      const onBg = contrast(edgeColour, resolveColour(tokens['--bg'], tokens));
      const onPanel = contrast(edgeColour, resolveColour(tokens['--panel'], tokens));
      assert(onBg >= 3 && onPanel >= 3, `${name}: .${cls} edge ${onBg.toFixed(2)}:1 on --bg, ${onPanel.toFixed(2)}:1 on --panel (needs 3:1)`);
    }
  }
}

// The dialog the box sits in really uses --panel, the surface measured above.
assert((rule('.modal') || {}).background === 'var(--panel)', 'the dialog surface is --panel');
// No inline style or class on the field overrides the shared rule.
const tag = (html.match(/<textarea\b[^>]*\bid="analysisFocusInput"[^>]*>/) || [''])[0];
assert(tag !== '' && !/\bstyle=/.test(tag), 'the Analysis focus textarea carries no inline style');
assert(!/#analysisFocusInput\b[^{]*\{/.test(css), 'no id rule restyles the box away from the shared textarea rule');
assert(rule('textarea') === null && rule('textarea:focus') === null, 'no bare textarea rule: other textareas (xterm helper, Library follow-up) are left alone');
assert(/<div[^>]*class="modal"[^>]*>[\s\S]*id="analysisFocusInput"/.test(html), 'the box sits inside a .modal dialog, where the rules apply');

process.stdout.write(`\ntextarea-contrast.test.js: ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
