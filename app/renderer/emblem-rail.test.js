'use strict';
// Run: node app/renderer/emblem-rail.test.js
// S66: the repo emblem rail's colour slot, letter and DOM (a small DOM stub, no jsdom dependency).

const E = require('./emblem-rail');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

process.stdout.write('\ncolour slot and letter\n');
eq(E.colourSlot('AgentCommandCenter'), E.colourSlot('AgentCommandCenter'), 'the same repo always gets the same slot');
const slots = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].map(E.colourSlot));
assert([...slots].every((s) => s >= 1 && s <= 8), 'slots are 1 to 8');
assert(slots.size >= 4, `different repos spread over the slots (${slots.size} slots for 12 names)`);
eq(E.emblemLetter('agentCommandCenter'), 'A', 'the first letter, upper-cased');
eq(E.emblemLetter('_2026-notes'), '2', 'a leading symbol is skipped');
eq(E.emblemLetter('ölkartan'), 'Ö', 'a non-English letter works');
eq(E.emblemLetter('---'), '?', 'no letter or digit gives "?"');
eq(E.emblemLetter(''), '?', 'an empty name gives "?"');

process.stdout.write('\nthe rail\n');
class Node {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; this.type = ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn(); }
  fire(type, ev) { const e = Object.assign({ prevented: false, preventDefault() { this.prevented = true; } }, ev); for (const fn of this.listeners[type] || []) fn(e); return e; }
  focus() { focused = this; }
  all(pred, out) { out = out || []; for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
let focused = null;
const doc = { createElement: (tag) => new Node(tag) };
const host = new Node('nav');
const picked = [];
const logs = [];
const rail = E.createEmblemRail({ doc, host, onSelect: (v) => { picked.push(v); if (v === 'boom') throw new Error('x'); }, log: (l) => logs.push(l) });
eq([host.getAttribute('role'), host.getAttribute('aria-label')], ['navigation', 'Repos'], 'the rail is a labelled navigation region');
rail.render([{ value: 'D:\\W\\alpha', name: 'alpha' }, { value: 'D:\\W\\<img src=x>', name: '<img src=x>' }, { value: 'boom', name: 'boom' }], 'D:\\W\\alpha');
const btns = host.all((n) => n.tagName === 'BUTTON');
eq(btns.map((b) => b.textContent), ['A', 'I', 'B'], 'one emblem per repo, with its letter');
eq(btns.map((b) => b.getAttribute('aria-current')), ['true', 'false', 'false'], 'the repo in use is marked current');
eq(btns[1].getAttribute('aria-label'), '<img src=x>', 'a hostile repo name is an attribute value, never markup');
assert(btns[0].className === `mk-emblem mk-emblem-${E.colourSlot('alpha')}`, 'the emblem uses its colour slot class');
btns[1].click();
eq(picked, ['D:\\W\\<img src=x>'], 'a click selects that repo');
btns[2].click();
assert(logs.some((l) => l.includes('select-failed')), 'a failing select is logged with a bounded reason');
rail.setNeedsYou('D:\\W\\alpha', true);
const again = host.all((n) => n.tagName === 'BUTTON');
assert(again[0].all((n) => n.className === 'mk-emblem-dot').length === 1, 'a repo that needs you gets the red dot');
eq(again[0].getAttribute('aria-label'), 'alpha, needs you', 'and says so in words');
rail.setNeedsYou('D:\\W\\alpha', false);
assert(host.all((n) => n.className === 'mk-emblem-dot').length === 0, 'the dot clears');
rail.render(Array.from({ length: 100 }, (_, i) => ({ value: `r${i}`, name: `r${i}` })), '');
eq(host.all((n) => n.tagName === 'BUTTON').length, 64, 'at most 64 emblems');
let threw = false;
try { E.createEmblemRail({ doc, host: null, onSelect: () => {} }); } catch { threw = true; }
assert(threw, 'a missing rail element is refused');


process.stdout.write('\nS73: favourites and their order (pure)\n');
assert(E.validFavourites([]) && E.validFavourites(['a', 'b']), 'an empty or plain list is valid');
for (const [v, what] of [['a', 'a string'], [['a', 'a'], 'a repeated repo'], [[''], 'an empty value'], [[1], 'a number'],
  [['x'.repeat(1025)], 'a value over 1024 characters'], [Array.from({ length: 65 }, (_, i) => `r${i}`), '65 favourites'], [null, 'null']]) {
  assert(!E.validFavourites(v), `refused: ${what}`);
}
const R = (names) => names.map((n) => ({ value: `D:\\W\\${n}`, name: n }));
const V = (n) => `D:\\W\\${n}`;
eq(E.orderRepos(R(['a', 'b', 'c', 'd']), [V('c'), V('a')]).map((r) => [r.name, r.favourite]),
  [['c', true], ['a', true], ['b', false], ['d', false]], 'favourites first in the saved order, then the rest in picker order');
eq(E.orderRepos(R(['a', 'b']), [V('gone'), V('b')]).map((r) => r.name), ['b', 'a'], 'a favourite that is not listed is skipped');
eq(E.orderRepos(R(['a', 'b']), 'junk').map((r) => r.name), ['a', 'b'], 'an invalid favourites list changes nothing');
eq(E.toggleFavourite([V('a')], V('b')).list, [V('a'), V('b')], 'a new favourite goes at the end');
eq(E.toggleFavourite([V('a'), V('b')], V('a')).list, [V('b')], 'toggling a favourite removes it');
eq(E.toggleFavourite(Array.from({ length: 64 }, (_, i) => `r${i}`), 'r99').reason, 'too-many-favourites', 'a 65th favourite is refused with a reason');
eq(E.toggleFavourite([], '').reason, 'invalid-repo', 'an empty repo value is refused');
eq(E.moveFavourite([V('a'), V('b'), V('c')], V('c'), -1).list, [V('a'), V('c'), V('b')], 'move up swaps with the one above');
eq(E.moveFavourite([V('a'), V('b')], V('a'), 1).list, [V('b'), V('a')], 'move down swaps with the one below');
eq(E.moveFavourite([V('a'), V('b')], V('a'), -1).reason, 'at-the-end', 'the first cannot move up');
eq(E.moveFavourite([V('a')], V('z'), 1).reason, 'not-a-favourite', 'only a favourite moves');
eq(E.moveFavourite([V('a'), V('gone'), V('b')], V('b'), -1, [V('a'), V('b')]).list, [V('b'), V('gone'), V('a')],
  'a move skips a favourite that is not drawn, which keeps its place');

process.stdout.write('\nS73: favourites on the rail\n');
{
  const host2 = new Node('nav');
  const saves = [];
  const logs2 = [];
  const rail2 = E.createEmblemRail({ doc, host: host2, onSelect: () => {}, log: (l) => logs2.push(l), onFavouritesChange: (l) => saves.push(l) });
  const many = Array.from({ length: 80 }, (_, i) => ({ value: `r${String(i).padStart(2, '0')}`, name: `r${String(i).padStart(2, '0')}` }));
  rail2.render(many, 'r00');
  const names = () => host2.all((n) => n.tagName === 'BUTTON').map((b) => b.getAttribute('aria-label'));
  assert(!names().some((l) => l.startsWith('r70')), 'without favourites, repo 71 of 80 is past the 64-emblem cap');
  rail2.setFavourites(['r70', 'r75']);
  eq(names().slice(0, 2), ['r70, favourite', 'r75, favourite'], 'a favourite past the cap always stays on the rail, first, in the saved order');
  eq(names().length, 64, 'the rail still draws at most 64 emblems');
  eq(saves.length, 0, 'loading the saved favourites saves nothing');
  const btn = (label) => host2.all((n) => n.tagName === 'BUTTON').find((b) => b.getAttribute('aria-label').split(',')[0] === label);
  assert(btn('r70').all((n) => n.className === 'mk-emblem-star').length === 1, 'a favourite carries the star');
  assert(btn('r01').all((n) => n.className === 'mk-emblem-star').length === 0, 'another repo does not');
  const ev = btn('r03').fire('contextmenu');
  assert(ev.prevented, 'right-click on an emblem does not open the browser menu');
  eq(saves.at(-1), ['r70', 'r75', 'r03'], 'right-click favourites a repo and saves the new list');
  eq(names().slice(0, 3), ['r70, favourite', 'r75, favourite', 'r03, favourite'], 'the new favourite joins the end of the favourites');
  btn('r03').fire('keydown', { key: 'ArrowUp', altKey: true });
  eq(saves.at(-1), ['r70', 'r03', 'r75'], 'Alt+Up moves a favourite up and saves the order');
  assert(focused && focused.getAttribute('aria-label').startsWith('r03'), 'the moved emblem keeps the keyboard focus');
  btn('r70').fire('keydown', { key: 'ArrowUp', altKey: true });
  eq(saves.length, 2, 'moving the first favourite up does nothing and saves nothing');
  assert(!logs2.some((l) => l.includes('at-the-end')), 'and logs nothing');
  btn('r70').fire('keydown', { key: 'ArrowDown', altKey: true });
  eq(saves.at(-1), ['r03', 'r70', 'r75'], 'Alt+Down moves a favourite down');
  btn('r75').fire('keydown', { key: 'f' });
  eq(saves.at(-1), ['r03', 'r70'], 'F on a focused favourite unfavourites it');
  btn('r10').fire('keydown', { key: 'f', ctrlKey: true });
  eq(saves.length, 4, 'Ctrl+F is left alone (the brain tab\'s find)');
  btn('r10').fire('keydown', { key: 'ArrowUp', altKey: true });
  assert(logs2.some((l) => l.includes('not-a-favourite')), 'moving a repo that is not a favourite is refused with a reason');
  eq(rail2.getFavourites(), ['r03', 'r70'], 'getFavourites gives the current list');
  rail2.setFavourites(['dup', 'dup']);
  assert(logs2.some((l) => l.includes('railFavourites not recognised')), 'a bad saved list is refused visibly');
  eq(rail2.getFavourites(), [], 'and the rail goes on with no favourites');
}
{
  const host4 = new Node('nav');
  const logs4 = [];
  const r4 = E.createEmblemRail({ doc, host: host4, onSelect: () => {}, log: (l) => logs4.push(l), onFavouritesChange: () => { throw new Error('x'); } });
  r4.render(R(['a']), '');
  host4.all((n) => n.tagName === 'BUTTON')[0].fire('contextmenu');
  assert(logs4.some((l) => l.includes('save-failed')), 'a failing save is logged with a bounded reason');
  const fullHost = new Node('nav');
  const full = E.createEmblemRail({ doc, host: fullHost, onSelect: () => {}, log: (l) => logs4.push(l), onFavouritesChange: () => {} });
  const sixtyFour = Array.from({ length: 64 }, (_, i) => `r${i}`);
  full.setFavourites(sixtyFour);
  full.render([{ value: 'x', name: 'x' }, ...sixtyFour.map((v) => ({ value: v, name: v }))], '');
  const drawnLabels = fullHost.all((n) => n.tagName === 'BUTTON').map((b) => b.getAttribute('aria-label'));
  assert(drawnLabels.length === 64 && drawnLabels.every((l) => l.endsWith(', favourite')),
    'with 64 favourites the rail draws exactly those 64');
  assert(!drawnLabels.includes('x'), 'a repo listed before them in the picker is not drawn');
}

// Codex's P2 on 5491197: a repo past the 64-emblem cap can still be favourited, because the repo
// selected in the picker is always drawn.
{
  const eighty = Array.from({ length: 80 }, (_, i) => ({ value: `r${String(i).padStart(2, '0')}`, name: `r${String(i).padStart(2, '0')}` }));
  const ordered = E.orderRepos(eighty, ['r05']);
  const capped = E.capRepos(ordered, 'r75', 64);
  eq(capped.length, 64, 'capRepos keeps the cap');
  eq(capped[63].value, 'r75', 'a selected repo past the cap takes the last slot');
  assert(capped[0].value === 'r05' && capped[0].favourite, 'favourites stay first');
  eq(E.capRepos(ordered, 'r10', 64).map((r) => r.value), ordered.slice(0, 64).map((r) => r.value), 'a selected repo already drawn changes nothing');
  eq(E.capRepos(ordered, 'gone', 64).length, 64, 'an unknown selection changes nothing');
  const allFav = E.orderRepos(eighty, eighty.slice(0, 64).map((r) => r.value));
  assert(E.capRepos(allFav, 'r70', 64).every((r) => r.favourite), 'with 64 favourites none is pushed off for the selection');
  const hostP = new Node('nav');
  const saved = [];
  const rail = E.createEmblemRail({ doc, host: hostP, onSelect: () => {}, log: () => {}, onFavouritesChange: (l) => saved.push(l) });
  rail.render(eighty, 'r75');
  const b75 = hostP.all((n) => n.tagName === 'BUTTON').find((b) => b.getAttribute('aria-label').startsWith('r75'));
  assert(b75 && b75.getAttribute('aria-current') === 'true', 'the selected repo past the cap is drawn on the rail');
  b75.fire('contextmenu');
  eq(saved[saved.length - 1], ['r75'], 'and can be favourited there');
  rail.render(eighty, 'r00');
  assert(hostP.all((n) => n.tagName === 'BUTTON').some((b) => b.getAttribute('aria-label').startsWith('r75')), 'once favourited it stays on the rail after the selection moves');
}


process.stdout.write(`\nemblem-rail: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
