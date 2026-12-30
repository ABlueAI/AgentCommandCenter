'use strict';
// Run: node app/renderer/brain-brief-cards.test.js
//
// S80 part 3: the card of a brief that waits for Blue's "start", on a small stand-in DOM. What it reads is
// tested with the real core in composer/waiting-briefs.test.js; the card in the real window, with real
// clicks, in brain-app-integration.test.js.

const fs = require('fs');
const path = require('path');
const { readBriefs, createBriefCards, start, MOVE_GUARD_MS, WHY } = require('./brain-brief-cards');
const { isBlueClick } = require('./brain-conversation');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
class Node {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.own = ''; this.parentNode = null; this.on = {}; }
  set textContent(t) { this.own = String(t); this.kids = []; }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join('\n'); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { n.remove(); this.kids.push(n); n.parentNode = this; return n; }
  insertBefore(n, ref) { this.kids.splice(this.kids.indexOf(ref), 0, n); n.parentNode = this; }
  replaceWith(n) { this.parentNode.kids[this.parentNode.kids.indexOf(this)] = n; n.parentNode = this.parentNode; this.parentNode = null; }
  remove() { if (this.parentNode) { this.parentNode.kids = this.parentNode.kids.filter((k) => k !== this); this.parentNode = null; } }
  replaceChildren() { this.kids = []; }
  addEventListener(t, fn) { this.on[t] = fn; }
  find(k, v) { for (const c of this.kids) { if (k in c.attrs && (v === undefined || c.attrs[k] === v)) return c; const f = c.find(k, v); if (f) return f; } return null; }
}
const doc = { createElement: (t) => new Node(t) };
const CLICK = { isTrusted: true, type: 'click' };
const ID = 'a'.repeat(64);
const BRIEF = (o) => ({ caller_id: 'composer-1', pane_id: 'pty1', plan_id: 'plan-1', lane_id: 'build', task_id: 'login-page', tier: 2, code: 'tier_needs_start', brief_id: ID, approved: false, asked: 1, holds: null, refused: null,
  text: { brief: 'Fix the <b>login</b> page', done_checks: ['tests pass', 'no new files'], blue_words: 'please fix it', evidence: 'the log says 500' },
  attached: [{ id: 'var_0123456789abcdef', what: 'report', source: 'receipt', text: 'I could not finish' }], ...o });
const settle = () => new Promise((r) => setImmediate(r));

function rig(o = {}) {
  const host = new Node('div');
  const clock = { t: 1000 }, sent = [], phrases = [], logs = [];
  const cards = createBriefCards(doc, host, {
    approve: (a) => { sent.push(a); return o.approve ? o.approve(a) : Promise.resolve({ ok: true }); },
    askPhrase: (scope, label) => { phrases.push({ scope, label }); return o.askPhrase ? o.askPhrase() : Promise.resolve({ ok: true }); },
    isBlueClick, log: (r) => logs.push(r), now: () => clock.t,
  });
  return { host, clock, sent, phrases, logs, cards,
    show: (...briefs) => cards.show(readBriefs({ ok: true, briefs })),
    card: (lane = 'build') => host.find('data-lane', lane),
    button: (lane = 'build') => { const c = host.find('data-lane', lane); return c && c.find('data-action', 'approveBrief'); },
    status: () => host.find('data-brief-status').textContent,
    later: () => { clock.t += MOVE_GUARD_MS; } };
}

async function main() {
  process.stdout.write('Reading and clicking\n');
  {
    const r = rig();
    r.show();
    assert(r.host.textContent === '', 'nothing waits: nothing is drawn');
    r.show(BRIEF());
    const t = r.host.textContent;
    assert(['build (a worker on login-page, tier 2)', 'Fix the <b>login</b> page', '• tests pass\n• no new files', 'please fix it', 'the log says 500', 'the worker\'s own last report', 'I could not finish'].every((x) => t.includes(x)), 'every word that goes in is on the card, as text');
    assert(t.includes(WHY.tier_needs_start) && /nothing goes in/.test(r.status()), 'with why it waits, and that nothing goes in until he approves');
    const b = r.button();
    b.on.click(CLICK);
    assert(r.sent.length === 0 && /just moved/.test(r.status()), 'a click just after the cards moved does nothing and says so');
    r.later();
    b.on.click({ isTrusted: false, type: 'click' });
    assert(r.sent.length === 0 && /your own click/.test(r.status()), 'a click from code does nothing');
    b.on.click(CLICK); b.on.click(CLICK);
    await settle();
    assert(JSON.stringify(r.sent) === JSON.stringify([{ caller_id: 'composer-1', plan_id: 'plan-1', lane_id: 'build', brief_id: ID }]), 'his click approves that text by its fingerprint, once');
    assert(/^Approved, this text only\. Mako is giving it to the worker now/.test(r.status()) && r.button() === null, 'and the card says so, with no button left');
    const el = r.card();
    r.show(BRIEF({ approved: true }));
    assert(r.card() === el, 'the next read leaves the card as it is');
    r.show(BRIEF({ approved: true, holds: 'paused' }));
    assert(r.card() === el && /after you press Resume all/.test(r.status()), 'paused: the same card says it waits for Resume all');
    r.show(BRIEF({ approved: true, holds: 'receipt' }));
    assert(/once Mako has read the worker's last report/.test(r.status()), 'a report on its way is said');
    r.show(BRIEF({ approved: true, refused: 'the lane is held.' }));
    assert(r.status() === 'Approved, but it did not go in: the lane is held. Ask Mako to send it again.', 'a refusal is said with its reason');
    r.show(BRIEF({ asked: 2 }));
    assert(r.card() !== el && r.button() !== null, 'the same text asked for again: a new card with its button');
    r.show();
    assert(r.cards.size() === 0 && r.host.textContent === '', 'sent: the card goes');
  }
  process.stdout.write('The text changes under his hand\n');
  {
    const r = rig({ approve: () => Promise.resolve({ ok: false, code: 'brief_changed', reason: 'x' }) });
    r.show(BRIEF({ lane_id: 'docs' }), BRIEF());
    r.later();
    r.show(BRIEF({ lane_id: 'docs', brief_id: 'b'.repeat(64), text: { brief: 'Another text', done_checks: [] } }), BRIEF());
    assert(r.host.kids[0].textContent.includes('Another text') && r.cards.size() === 2, 'the new text takes the old one\'s place on the page');
    r.button('docs').on.click(CLICK);
    assert(r.sent.length === 0, 'and a click meant for the old one does nothing');
    r.later(); r.button('docs').on.click(CLICK); await settle();
    assert(/^Not approved: Mako has changed or already sent this text/.test(r.status()) && r.logs.join() === 'brief-changed', 'a refusal is on the card and in Logs');
    const same = r.card();
    r.show(BRIEF({ lane_id: 'docs', brief_id: 'b'.repeat(64), text: { brief: 'Another text', done_checks: [] } }), BRIEF({ asked: 9 }));
    assert(r.card() === same, 'the same unapproved text asked for again doesn\'t move the cards');
  }
  {
    let done = null;
    const r = rig({ approve: () => new Promise((res) => { done = res; }) });
    r.show(BRIEF()); r.later(); r.button().on.click(CLICK); await settle();
    const el = r.card();
    r.show(BRIEF({ approved: true }));
    assert(r.card() === el, 'a read between his click and the answer leaves the card');
    done({ ok: true }); await settle();
    assert(/^Approved/.test(r.status()), 'and the answer is shown');
  }
  {
    const r = rig({ approve: () => Promise.reject(new Error('x')) });
    r.show(BRIEF()); r.later(); r.button().on.click(CLICK); await settle();
    assert(/did not answer/.test(r.status()) && r.logs.join() === 'approve-failed' && !r.button().disabled, 'no answer is said, and he can click again');
  }
  process.stdout.write('The safe phrase\n');
  {
    let answer = { ok: false, code: 'cancelled', reason: 'cancelled' };
    const r = rig({ askPhrase: () => Promise.resolve(answer) });
    r.show(BRIEF({ code: 'tier_needs_phrase', tier: 3 }));
    r.later();
    assert(r.button().textContent === 'Approve with your safe phrase', 'a sensitive worker\'s retry asks for the phrase');
    r.button().on.click(CLICK); await settle();
    assert(JSON.stringify(r.phrases[0].scope) === JSON.stringify({ kind: 'rebrief', plan_id: 'plan-1', lane_id: 'build', brief_id: ID }) && r.sent.length === 0, 'in Mako\'s own phrase window, for this text only');
    assert(/closed the phrase window/.test(r.status()) && r.logs.length === 0 && !r.button().disabled, 'closing that window approves nothing');
    answer = { ok: true };
    r.button().on.click(CLICK); await settle();
    assert(/^Approved/.test(r.status()), 'the right phrase does');
    r.show(BRIEF({ code: 'tier_needs_phrase', tier: 3 }));
    assert(/^Approved/.test(r.status()), 'and the card keeps saying so while the text waits to be sent again');
    r.show(BRIEF({ code: 'runtime_mode_escalation_denied', tier: 3, asked: 2 }));
    assert(r.button().textContent === 'Approve this text' && r.host.textContent.includes(WHY.runtime_mode_escalation_denied), 'when it then also needs his "start", the card asks for that');
  }
  process.stdout.write('What can\'t be shown\n');
  {
    const r = rig();
    r.show(BRIEF({ attached: [{ id: 'var_0123456789abcdef', what: 'stored', unreadable: true }] }));
    assert(r.button() === null && /can't approve what Mako can't show/.test(r.status()), 'a part that can\'t be opened: no button, and why');
    r.show(BRIEF({ code: 'something_new' }), BRIEF({ lane_id: 'docs' }));
    assert(r.cards.size() === 1 && /1 waiting brief couldn't be shown/.test(r.host.textContent), 'a brief that doesn\'t fit is counted, never dropped without a word');
    r.cards.show(readBriefs({ ok: false, reason: 'read-failed' }));
    assert(/can't read which briefs wait/.test(r.host.textContent) && r.cards.size() === 1, 'a failed read is said, and the cards stay');
  }
  process.stdout.write('In the app\n');
  {
    const column = new Node('div'), log = new Node('div'), logs = [], every = [];
    column.appendChild(log);
    let onScreen = false, reads = 0, answer = () => ({ ok: true, briefs: [BRIEF()] });
    const s = start({ doc, logHost: log, read: async () => { reads++; return answer(); }, approve: async () => ({ ok: true }), askPhrase: async () => ({ ok: true }), isBlueClick, now: () => 0,
      onScreen: () => onScreen, every: (fn, ms) => every.push([fn, ms]), onShown: () => {}, log: (x) => logs.push(x) });
    assert(column.kids[0].id === 'makoWaitingBriefs', 'the cards sit right above the conversation');
    assert(reads === 0 && every[0][1] === 5000, 'off screen nothing is read; on screen every 5 seconds');
    onScreen = true;
    await s.refresh();
    assert(s.cards.size() === 1, 'shown, it reads and draws');
    answer = () => { throw new Error('x'); };
    await s.refresh(); await s.refresh();
    assert(logs.join() === 'read-failed', 'a lasting failure is logged once');
  }
  const src = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
  const html = src('index.html');
  assert(html.split('src="brain-brief-cards.js"').length === 2, 'index.html loads it exactly once');
  assert(html.indexOf('src="brain-conversation.js"') < html.indexOf('src="brain-brief-cards.js"') && html.indexOf('src="brain-brief-cards.js"') < html.indexOf('src="app.js"'), 'index.html loads it before app.js');
  assert(/window\.ccBrainBriefCards\.start\(\{[\s\S]{0,400}composerBriefsRead\(\)[\s\S]{0,200}composerApprove\(\{ \.\.\.names, kind: 'start' \}\)/.test(src('app.js')), 'app.js starts it on the brain tab');
  assert(!/innerHTML|insertAdjacentHTML/.test(src('brain-brief-cards.js')), 'nothing is drawn as HTML');
  const waits = /const BRIEF_WAITS = \[([^\]]+)\]/.exec(src('../composer/dispatch-server.js'))[1].match(/\w+/g);
  assert(JSON.stringify(waits.sort()) === JSON.stringify(Object.keys(WHY).sort()), 'every reason the core has for waiting has its words here');
  process.stdout.write(`\nbrain-brief-cards: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
