'use strict';
// Run: node app/renderer/pane-header.test.js
// S19: the pane header's branch and authority tags (a small DOM stub, no jsdom dependency).

const H = require('./pane-header');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const texts = (tags) => tags.map((t) => t.text);

process.stdout.write('\nwhat the header shows\n');
eq(texts(H.describeTags({ cli: 'claude', authority: 'medium', branch: 'agent/s19' })), ['agent/s19', 'Medium'], 'a Claude pane: branch, then authority');
eq(texts(H.describeTags({ cli: 'claude', authority: 'high' })), ['High'], 'no branch: authority only');
eq(texts(H.describeTags({ cli: 'claude', authority: 'minimum', readOnly: true, branch: 'b' })), ['b', 'read-only'], 'a read-only role says read-only, whatever the level');
eq(texts(H.describeTags({ cli: 'claude', authority: 'maximum' })), ['authority ?'], 'a level a pane never runs at is shown as unknown, never guessed');
eq(texts(H.describeTags({ cli: 'claude', authority: 'toString' })), ['authority ?'], 'an inherited property name is not a level');
eq(texts(H.describeTags({ cli: 'gemini', authority: 'medium', branch: 'b' })), ['b'], 'other CLIs carry no authority');
eq(texts(H.describeTags({ authority: 'medium' })), [], 'a shell with no branch shows nothing');
eq(texts(H.describeTags(null)), [], 'no options: nothing');
const long = H.describeTags({ branch: 'x'.repeat(100) })[0];
eq(long.text.length, H.MAX_BRANCH, 'a long branch name is cut');
assert(long.title.length > H.MAX_BRANCH, 'its full name is in the tooltip');
eq(H.describeTags({ branch: 'a\u001b[31mb' })[0].text, 'a [31mb', 'control characters become spaces');

process.stdout.write('\nmounting\n');
class Node {
  constructor(tag, cls) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = cls || ''; this._text = ''; this.parent = null; }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  get nextSibling() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); return this.parent.children[i + 1] || null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parent = this; const i = ref ? this.children.indexOf(ref) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  querySelector(sel) { const cls = sel.slice(1); return this.children.find((c) => c.className.split(' ').includes(cls)) || null; }
}
const doc = { createElement: (tag) => new Node(tag) };
const head = new Node('div', 'term-head');
head.appendChild(new Node('span', 'dot'));
head.appendChild(new Node('span', 'name'));
head.appendChild(new Node('button', 'copy-out'));
eq(H.mountTags(doc, head, H.describeTags({ cli: 'claude', authority: 'medium', branch: '<img src=x>' })), 2, 'two tags mounted');
eq(head.children.map((c) => c.className), ['dot', 'name', 'pane-tag branch-tag', 'pane-tag auth-tag auth-medium', 'copy-out'], 'after the name, in order, before the buttons');
eq(head.children[2].textContent, '<img src=x>', 'a hostile branch name is text, never markup');
eq(H.mountTags(null, head, []), 0, 'nothing to mount into: nothing');
const bare = new Node('div', 'term-head');
eq(H.mountTags(doc, bare, H.describeTags({ branch: 'b' })), 1, 'a header with no name still gets the tag');

// #503: Claude Code forces its default ("manual") mode while the env scrub is on, so no tooltip
// may claim a mode the pane isn't in. #510: Mako switches High and Medium itself after launch, and a
// mode tag next to the level shows the result.
process.stdout.write('\nthe scrub-forced manual mode (#503, #510)\n');
const titleOf = (authority) => H.describeTags({ cli: 'claude', authority })[0].title;
for (const level of ['minimum', 'medium', 'high']) {
  assert(!/^Started at \w+: (auto|plan) mode/.test(titleOf(level)), `${level}: the tooltip doesn't say the pane starts in auto or plan mode`);
}
assert(/manual mode while Mako's env scrub is on, then Mako switches it to auto with Shift\+Tab; the tag next to this one shows the result$/.test(titleOf('high')), 'the High tooltip says Mako switches it to auto and where the result shows');
assert(/switches it to accept edits with Shift\+Tab/.test(titleOf('medium')), 'the Medium tooltip says Mako switches it to accept edits');
assert(/edit tools are denied/.test(titleOf('minimum')) && !/Shift\+Tab/.test(titleOf('minimum')), 'the Minimum tooltip names what holds and promises no switch');
eq(texts(H.describeTags({ cli: 'claude', authority: 'high', fenced: true, branch: 'b' })), ['b', 'fenced'], 'a fenced role shows "fenced", not a level');
assert(/no permission mode at any level/.test(H.describeTags({ cli: 'claude', authority: 'high', fenced: true })[0].title), 'its tooltip says why');
assert(H.launchNotice === undefined && H.HIGH_LAUNCH_NOTICE === undefined, "#503's \"press Shift+Tab three times\" Logs notice is gone (the switch's own result line replaces it)");

process.stdout.write('\nthe mode tag (#510)\n');
const sw = H.describeModeTag('switching', 'auto');
eq([sw.cls, sw.text], ['mode-tag mode-switching', 'auto…'], 'while switching: "auto…"');
assert(/#510/.test(sw.title), 'its tooltip names the issue');
const ok = H.describeModeTag('ok', 'auto');
eq([ok.cls, ok.text], ['mode-tag mode-ok', 'auto'], 'done: "auto"');
assert(/env scrub is still on/.test(ok.title), 'its tooltip says the scrub is still on');
const bad = H.describeModeTag('refused', 'auto', 'Shift+Tab did not change the mode');
eq([bad.cls, bad.text], ['mode-tag mode-refused', 'not auto'], 'refused: "not auto", visibly');
assert(/could not switch this pane to auto mode: Shift\+Tab did not change the mode\. Press Shift\+Tab in the pane yourself; the Logs tab has the details/.test(bad.title), 'its tooltip gives the reason and what to do');
eq(H.describeModeTag('refused', 'auto', 'a\u001b[31mb').title.includes('\u001b'), false, 'control characters never reach the tooltip');
eq(H.describeModeTag('ok', 'acceptEdits').text, 'accept edits', 'Medium: "accept edits"');
for (const target of ['plan', 'default', 'bypassPermissions', 'toString', undefined]) {
  eq(H.describeModeTag('ok', target), null, `no tag for ${JSON.stringify(target)}`);
}
{
  const h2 = new Node('div', 'term-head');
  h2.appendChild(new Node('span', 'name'));
  H.mountTags(doc, h2, H.describeTags({ cli: 'claude', authority: 'high', branch: 'b' }));
  h2.appendChild(new Node('button', 'copy-out'));
  const span = H.setModeTag(doc, h2, H.describeModeTag('switching', 'auto'));
  eq(h2.children.map((c) => c.className), ['name', 'pane-tag branch-tag', 'pane-tag auth-tag auth-high', 'pane-tag mode-tag mode-switching', 'copy-out'], 'the mode tag goes right after the level');
  const again = H.setModeTag(doc, h2, H.describeModeTag('refused', 'auto', 'x'));
  assert(again === span && h2.children.filter((c) => /mode-tag/.test(c.className)).length === 1, 'the result updates the same tag; never a second one');
  eq([span.className, span.textContent], ['pane-tag mode-tag mode-refused', 'not auto'], 'it now shows the refusal');
  eq(H.setModeTag(doc, h2, null), null, 'no tag: nothing changes');
  const h3 = new Node('div', 'term-head');
  H.setModeTag(doc, h3, H.describeModeTag('ok', 'auto'));
  eq(h3.children.length, 1, 'a header with no level tag still gets it');
}

process.stdout.write(`\npane-header: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
