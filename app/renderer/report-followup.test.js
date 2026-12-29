'use strict';
// Run: node app/renderer/report-followup.test.js
// Plain Node.js — exercises the ACTUAL V3b renderer follow-up controller (report-followup.js)
// with the REAL agent-dom `el` builder plus a DOM stub whose innerHTML throws, so the "answers
// render as inert text" claim is tested against production code. Covers: explicit-submission-only
// (mount/selection/open/refresh submit NOTHING), the exact request shapes, enable/disable rules,
// busy-state locking, the renderer-local epoch's stale-response suppression, clear-on-change, the
// error rendering, and the Open Report awaited-initial-scan ordering algorithm app.js runs
// (openPaneReportOrdered) — including the late-refresh-cannot-clear decision.

const RF = require('./report-followup');
const { el } = require('./agent-dom');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { webcrypto } = require('node:crypto');
const { Script, createContext } = require('node:vm');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// DOM stub: textContent-only; innerHTML THROWS (guards inertness); supports the property handlers
// (onclick/oninput), value/disabled, and classList add/remove/contains the controller uses.
function parseHtml() { throw new Error('innerHTML parsing must never be triggered by report-followup'); }
class StubEl {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.nodeType = 1; this.tagName = String(tag).toUpperCase();
    this.childNodes = []; this.attributes = {}; this._text = null; this._class = '';
    this.value = ''; this.disabled = false; this.onclick = null; this.oninput = null;
  }
  get className() { return this._class; } set className(v) { this._class = String(v); this.attributes['class'] = String(v); }
  get classList() {
    const s = this;
    return {
      add: (c) => { if (!s.classList.contains(c)) s._class = (s._class + ' ' + c).trim(); },
      remove: (c) => { s._class = s._class.split(/\s+/).filter((x) => x && x !== c).join(' '); },
      contains: (c) => s._class.split(/\s+/).includes(c),
    };
  }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'class') this._class = String(v); }
  set title(v) { this.setAttribute('title', v); } get title() { return this.attributes['title'] || ''; }
  set textContent(v) { this._text = v == null ? '' : String(v); this.childNodes = []; }
  get textContent() { return this._text !== null ? this._text : this.childNodes.map((c) => c.textContent).join(''); }
  set innerHTML(v) { this.childNodes = parseHtml(); }
  appendChild(n) { this._text = null; this.childNodes.push(n); return n; }
  addEventListener() {}
  walk(acc) { for (const c of this.childNodes) { if (c instanceof StubEl) { acc.push(c); c.walk(acc); } } return acc; }
}
class StubText { constructor(t) { this.nodeType = 3; this.tagName = '#text'; this._text = t == null ? '' : String(t); } get textContent() { return this._text; } }
const doc = { createElement: (t) => new StubEl(doc, t), createTextNode: (t) => new StubText(t) };

// Deferred submit stub: records requests, resolves when told to.
function makeCtl(opts) {
  const calls = [];
  const logs = [];
  let resolver = null;
  const ctl = RF.createReportFollowup({
    el, doc,
    submit: (req) => { calls.push(req); return new Promise((res) => { resolver = res; }); },
    log: (l) => logs.push(String(l)),
    ...(opts || {}),
  });
  const host = new StubEl(doc, 'div');
  const n = ctl.mount(host);
  return { ctl, calls, logs, host, n, resolve: (v) => resolver(v) };
}
const clickAsk = (n) => n.btn.onclick({ preventDefault() { } });

// Run the actual Library click, render, and report functions with controlled IPC replies.
const { runAsyncSuite } = require('../test-helpers/run-async-suite');
const appSource = readFileSync(join(__dirname, 'app.js'), 'utf8');
const libraryScript = new Script(appSource.slice(
  appSource.indexOf('const LV = window.ccLibraryView;'),
  appSource.indexOf('function showTermEmpty()'),
) + '\nsetupLibrary();', { filename: 'app.js (Library)' });

function makeLibrary({ accept = () => ({ ok: true }), openReport = null, globals = {} } = {}) {
  const scans = [];
  const accepted = [];
  const logs = [];
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, new StubEl(doc, 'div'));
    return elements.get(id);
  };
  const ctx = createContext({
    window: {
      ccLibraryView: require('./library-view'),
      ccClipboardConsumer: { createClipboardConsumer() {} },
      ccReportFollowup: RF,
    },
    cc: {
      libraryList: (generation) => {
        const scan = { generation, ...Promise.withResolvers() };
        scans.push(scan);
        return scan.promise;
      },
      libraryAcceptList: (generation) => {
        accepted.push(generation);
        return accept(generation);
      },
      libraryRead: async () => ({ ok: true, status: 'available', text: 'Stored report' }),
      libraryOpenReport: openReport || (async () => { throw new Error('unexpected open report'); }),
    },
    crypto: webcrypto,
    document: doc,
    agentDom: { el },
    appendLog: (line) => logs.push(line),
    $,
    ...globals,
  });
  libraryScript.runInContext(ctx);
  const nodes = new Script('libFollowup._nodes()').runInContext(ctx);
  return { $, ctx, nodes, scans, logs, accepted, refresh: () => $('#libRefresh').onclick() };
}

function listResult(title) {
  return { ok: true, total: 1, invalidCount: 0, entries: [
    { handle: 'lib_' + title, title, reportStatus: 'available' },
  ] };
}

// runAsyncSuite fails the run if a case never settles, instead of Node exiting 0 with no summary.
runAsyncSuite('report-followup', async () => {
  // One scan at a time (#237): a Refresh during a scan starts nothing, and the list and status
  // follow that one scan however it ends, including an IPC error that never arrives as a main reply.
  for (const end of ['success', 'error', 'refusal']) {
    const { $, scans, logs, accepted, refresh } = makeLibrary();
    const first = refresh();
    scans[0].resolve(listResult('First report'));
    await first;
    const running = refresh();
    const second = await refresh();
    assert(scans.length === 2 && second === 'superseded' && $('#libList').inert === true &&
      $('#libRefresh').disabled === true,
      'a Refresh during a scan starts no second scan, and the list and Refresh stay blocked');
    if (end === 'error') scans[1].reject(new Error('IPC unavailable'));
    else if (end === 'refusal') scans[1].resolve({ ok: false, error: 'refresh-superseded' });
    else scans[1].resolve(listResult('Second report'));
    const outcome = await running;
    assert(outcome === (end === 'success' ? 'ok' : 'failed'), `a scan ending in ${end} reports its outcome`);
    const expected = { success: ['Second report', '1 run(s)'], error: ['First report', 'Scan failed.'],
      refusal: ['First report', 'Scan refused.'] }[end];
    assert($('#libList').textContent.includes(expected[0]) && $('#libStatus').textContent.startsWith(expected[1]),
      `a scan ending in ${end} leaves the right list and status visible`);
    assert($('#libList').inert === false && $('#libRefresh').disabled === false,
      `the list and Refresh are usable again after a scan ending in ${end}`);
    assert(accepted.length === (end === 'success' ? 2 : 1) && accepted[0] === scans[0].generation &&
      scans[0].generation !== scans[1].generation,
      'each scan carries its own generation, and only a scan that succeeded is accepted');
    if (end === 'error') {
      assert(logs.some((line) => line.includes('list failed: ipc-failed (list: Error)')),
        'the IPC error is logged with the step and error name');
    }
  }

  // The real app.js Library code names a missing Video Scout folder (worker D 3c, review run 1).
  {
    const PATH = 'D:\\Gemini_Video_Review\\downloads';
    const { $, scans, logs, refresh } = makeLibrary();
    const run = refresh();
    scans[0].resolve({ ok: true, rootExists: false, rootPath: PATH, total: 0, invalidCount: 0, entries: [] });
    await run;
    assert($('#libList').textContent.includes('does not exist yet') && $('#libList').textContent.includes(PATH) &&
      !$('#libList').textContent.includes('No Video Scout runs found yet'),
      'a missing folder is named with its path in the real Library list');
    assert(logs.some((l) => l.includes('the Video Scout folder is missing')), 'and Logs says so, without the path');
    assert(!logs.some((l) => l.includes(PATH)), 'the path itself is not written to Logs');
    const again = refresh();
    scans[1].resolve({ ok: true, rootExists: true, total: 0, invalidCount: 0, entries: [] });
    await again;
    assert($('#libList').textContent === 'No Video Scout runs found yet.',
      'once the folder exists and is empty, the list reads "No Video Scout runs found yet." again');
  }

  {
    // Open Report on a Library that hasn't loaded: its first scan keeps the reader, so the pane's
    // report still shows once the scan finishes (audit renderer:22 moved the epoch bump to clearReader).
    const { $, ctx, nodes, scans } = makeLibrary({
      openReport: async () => ({ ok: true, status: 'available', text: 'Pane report', title: 'Pane run' }),
      globals: { focusLibrarySurface() {} },
    });
    const opening = new Script("openReportForPane('pty4')").runInContext(ctx);
    scans[0].resolve(listResult('Listed report'));
    await opening;
    assert($('#libReportText').textContent === 'Pane report' && !nodes.wrap.classList.contains('hidden'),
      'Open Report before the first scan shows the pane report and its Ask control after the scan');
  }

  // The report, question and Ask identity stay together if the newest refresh fails.
  for (const failure of ['refusal', 'rejection', 'accept refusal']) {
    let refuseAcceptance = false;
    const { $, nodes, scans, refresh } = makeLibrary({
      accept: () => refuseAcceptance ? { ok: false, error: 'refresh-not-pending' } : { ok: true },
    });
    const initial = refresh();
    scans[0].resolve(listResult('Selected report'));
    await initial;
    await $('#libList').childNodes[0].onclick();
    nodes.question.value = 'My unsent question';
    nodes.question.oninput();
    const failedRefresh = refresh();
    const draftWhilePending = nodes.question.value;
    if (failure === 'rejection') scans[1].reject(new Error('IPC unavailable'));
    else if (failure === 'refusal') scans[1].resolve({ ok: false, error: 'library-subprocess-failed' });
    else {
      refuseAcceptance = true;
      scans[1].resolve(listResult('Unaccepted report'));
    }
    await failedRefresh;
    const failureStatus = failure === 'rejection' ? 'Scan failed.' : 'Scan refused.';
    assert($('#libStatus').textContent === failureStatus && $('#libReportText').textContent === 'Stored report' &&
      $('#libList').textContent.includes('Selected report'), `a refresh ${failure} is visible alongside the old list and report`);
    assert(draftWhilePending === 'My unsent question' && nodes.question.value === 'My unsent question' &&
      !nodes.btn.disabled && !nodes.wrap.classList.contains('hidden'),
      `a refresh ${failure} preserves the draft question and Ask control`);
    refuseAcceptance = false;
    const retry = refresh();
    scans[2].resolve(listResult('Refreshed report'));
    await retry;
    assert($('#libList').textContent.includes('Refreshed report') && $('#libReportText').textContent === '' &&
      nodes.question.value === '' && nodes.wrap.classList.contains('hidden'),
      'a successful retry replaces the list and clears the old reader and Ask state together');
  }

  // ── mount + visibility/enable rules; nothing auto-submits ──────────────────────────────────
  {
    const { ctl, calls, n } = makeCtl();
    assert(n.wrap.classList.contains('hidden'), 'the section mounts hidden (no report yet)');
    assert(n.btn.disabled === true, 'Ask starts disabled');
    ctl.noteSelection(); ctl.noteOpenReportStart(); ctl.noteCleared();
    ctl.setSource({ kind: 'library', handle: 'lib_a' }, true);
    assert(calls.length === 0, 'mount + selection + open + refresh + clear + setSource submit NOTHING (submission is explicit only)');
    assert(!n.wrap.classList.contains('hidden'), 'the section shows once an available report + source exist');
    assert(n.btn.disabled === true, 'Ask stays disabled with an empty question');
    n.question.value = 'why?';
    n.question.oninput();
    assert(n.btn.disabled === false, 'Ask enables with a question + available report');
    assert(n.counter.textContent === '4 / 2,000', 'the character counter tracks the question length');
    ctl.setSource(null, false);
    assert(n.wrap.classList.contains('hidden'), 'controls hide again when no readable report is shown');
  }

  // ── metadata-only status shape for unavailable reports ─────────────────────────────────────
  {
    const { ctl, n } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_a' }, false);   // entry selected, report NOT available
    assert(n.wrap.classList.contains('hidden'), 'controls are hidden for a selection whose report is unavailable');
  }

  // ── submit: exact request shapes for both identity routes ──────────────────────────────────
  {
    const { ctl, calls, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_h1' }, true);
    n.question.value = 'What price?';
    clickAsk(n);
    assert(calls.length === 1, 'clicking Ask submits exactly once');
    assert(JSON.stringify(calls[0]) === JSON.stringify({ source: 'library', handle: 'lib_h1', question: 'What price?' }),
      'the library request carries EXACTLY source/handle/question');
    resolve({ ok: true, answer: 'A1', attempts: 1, usage: {} });
    await Promise.resolve(); await Promise.resolve();
    ctl.noteSelection();
    ctl.setSource({ kind: 'pane', paneId: 'pty9' }, true);
    n.question.value = 'From the pane?';
    clickAsk(n);
    assert(JSON.stringify(calls[1]) === JSON.stringify({ source: 'pane', paneId: 'pty9', question: 'From the pane?' }),
      'the pane request carries EXACTLY source/paneId/question (usable with NO Library handle minted)');
    resolve({ ok: true, answer: 'A2', attempts: 1, usage: {} });
    await Promise.resolve(); await Promise.resolve();
    assert(n.answer.textContent === 'A2', 'the pane-sourced answer displays');
  }

  // ── busy lock: double submission is locally impossible while in flight ─────────────────────
  {
    const { ctl, calls, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
    n.question.value = 'q';
    clickAsk(n);
    assert(n.btn.disabled === true && n.question.disabled === true, 'Ask and the question box disable while running');
    assert(n.busyNote.textContent === 'Asking…', 'the in-progress state is visible');
    clickAsk(n); clickAsk(n);
    assert(calls.length === 1, 'further clicks while busy submit nothing');
    resolve({ ok: true, answer: 'DONE', attempts: 1, usage: { promptTokens: 1, outputTokens: 2, totalTokens: 3 } });
    await Promise.resolve(); await Promise.resolve();
    assert(n.answer.textContent === 'DONE' && n.busyNote.textContent === '', 'the answer displays and the busy state clears');
    assert(n.btn.disabled === false, 'Ask re-enables after completion');
  }

  // ── why the answer ended (worker D 3c): a cut or unusual ending is said beside the answer ─────
  {
    assert(RF.followupFinishNote('STOP') === '', 'a normal ending adds no note');
    assert(RF.followupFinishNote('MAX_TOKENS') === 'Cut at the length limit.', 'MAX_TOKENS reads "Cut at the length limit."');
    assert(/may be incomplete/.test(RF.followupFinishNote('SAFETY')) && RF.followupFinishNote('SAFETY').includes('SAFETY'),
      'another known ending says the answer may be incomplete and names the ending');
    assert(/may be incomplete/.test(RF.followupFinishNote('UNRECOGNIZED')) && !RF.followupFinishNote('UNRECOGNIZED').includes('UNRECOGNIZED'),
      'an unrecognized ending says it may be incomplete without a made-up word');
    for (const missing of ['UNKNOWN', undefined, null, 42, '<b>x</b>']) {
      assert(/may be incomplete/.test(RF.followupFinishNote(missing)) && !RF.followupFinishNote(missing).includes('<b>'),
        `an ending of ${JSON.stringify(missing)} is never taken for a normal one`);
    }
    for (const [reason, shows] of [['MAX_TOKENS', true], ['OTHER', true], ['STOP', false]]) {
      const { ctl, n, resolve, logs } = makeCtl();
      ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
      n.question.value = 'q';
      clickAsk(n);
      resolve({ ok: true, answer: 'PART OF AN ANSWER', attempts: 1, usage: {}, finishReason: reason });
      await Promise.resolve(); await Promise.resolve();
      assert(n.answer.textContent === 'PART OF AN ANSWER', `(${reason}) the answer still shows`);
      assert(n.finish.classList.contains('hidden') === !shows &&
        n.finish.textContent === RF.followupFinishNote(reason),
        `(${reason}) the note beside the answer is ${shows ? 'shown' : 'hidden'}`);
      assert(logs.some((l) => l.includes(`finish=${reason}`)), `(${reason}) the Logs line names the ending, not the answer`);
      ctl.noteSelection();
      assert(n.finish.textContent === '' && n.finish.classList.contains('hidden'), `(${reason}) changing reports clears the note`);
    }
    // A second Ask on the same report clears an earlier note, whether it fails or ends normally.
    for (const second of [{ ok: false, error: 'network-error' }, { ok: true, answer: 'WHOLE', attempts: 1, usage: {}, finishReason: 'STOP' }]) {
      const { ctl, n, resolve } = makeCtl();
      ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
      n.question.value = 'q';
      clickAsk(n);
      resolve({ ok: true, answer: 'CUT', attempts: 1, usage: {}, finishReason: 'MAX_TOKENS' });
      await Promise.resolve(); await Promise.resolve();
      assert(!n.finish.classList.contains('hidden'), 'baseline: the cut note is showing');
      n.question.value = 'q2';
      clickAsk(n);
      resolve(second);
      await Promise.resolve(); await Promise.resolve();
      assert(n.finish.textContent === '' && n.finish.classList.contains('hidden'),
        `a second Ask ending ${second.ok ? 'normally' : 'in an error'} leaves no old note`);
    }
    {
      const { ctl, n, resolve, logs } = makeCtl();
      ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
      n.question.value = 'q';
      clickAsk(n);
      resolve({ ok: true, answer: 'A', attempts: 1, usage: {}, finishReason: '<b>x</b>' });
      await Promise.resolve(); await Promise.resolve();
      assert(logs.some((l) => l.includes('finish=UNKNOWN')) && !logs.some((l) => l.includes('<b>')),
        'a finish value that is not a plain word is logged as UNKNOWN');
    }
    // The renderer's endings and main's bounded set stay the same list.
    const { FOLLOWUP_FINISH_REASONS } = require('../followup-ipc');
    for (const w of FOLLOWUP_FINISH_REASONS) {
      if (w === 'STOP' || w === 'MAX_TOKENS') continue;
      assert(RF.followupFinishNote(w).includes(w), `main's ending ${w} is named by the renderer's note`);
    }
  }

  // ── inert answer rendering ─────────────────────────────────────────────────────────────────
  {
    const { ctl, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
    n.question.value = 'q';
    clickAsk(n);
    const HOSTILE = '<img src=x onerror=alert(1)><script>steal()</script> **markdown**';
    resolve({ ok: true, answer: HOSTILE, attempts: 1, usage: {} });
    await Promise.resolve(); await Promise.resolve();
    assert(n.answer.textContent === HOSTILE, 'a hostile answer renders VERBATIM as inert text');
    assert(n.answer.childNodes.length === 0, 'no element was ever created from answer content (textContent only; innerHTML would throw)');
  }

  // ── epoch: stale responses are discarded, never displayed, never logged ────────────────────
  {
    const { ctl, calls, logs, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_old' }, true);
    n.question.value = 'about the OLD report';
    clickAsk(n);
    assert(calls.length === 1, 'the submission went out');
    ctl.noteSelection();                                  // user changes reports while it runs
    ctl.setSource({ kind: 'library', handle: 'lib_new' }, true);
    resolve({ ok: true, answer: 'SECRET-STALE-ANSWER', attempts: 1, usage: {} });
    await Promise.resolve(); await Promise.resolve();
    assert(n.answer.textContent === '', 'a response that finishes after the report changed does NOT appear under the new report');
    assert(logs.join('\n').indexOf('SECRET-STALE-ANSWER') === -1, 'the discarded answer content is never logged');
    assert(logs.some((l) => l.indexOf('stale response discarded') !== -1), '(the discard itself is a visible metadata-only note)');
    assert(ctl._state().busy === false && n.question.disabled === false,
      'the busy lock still clears after a discarded response (Ask stays disabled only because the new question box is empty)');
  }

  // ── clear-on-change: question, answer, and errors reset ────────────────────────────────────
  {
    const { ctl, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
    n.question.value = 'q1';
    clickAsk(n);
    resolve({ ok: true, answer: 'OLD ANSWER', attempts: 1, usage: {} });
    await Promise.resolve(); await Promise.resolve();
    assert(n.answer.textContent === 'OLD ANSWER', 'baseline: an answer is showing');
    ctl.noteSelection();
    assert(n.question.value === '' && n.answer.textContent === '' && n.error.textContent === '',
      'changing reports clears the previous question, answer, and errors');
  }

  // ── visible errors ─────────────────────────────────────────────────────────────────────────
  {
    const { ctl, n, resolve } = makeCtl();
    ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
    n.question.value = 'q';
    clickAsk(n);
    resolve({ ok: false, error: 'follow-up-in-progress' });
    await Promise.resolve(); await Promise.resolve();
    assert(!n.error.classList.contains('hidden') && n.error.textContent.indexOf('already running') !== -1,
      'a refusal renders a visible human message');
  }
  {
    const { ctl, n } = makeCtl({ submit: () => Promise.reject(new Error('ipc broke')) });
    ctl.setSource({ kind: 'library', handle: 'lib_h' }, true);
    n.question.value = 'q';
    await ctl.submit();
    assert(n.error.textContent.indexOf('could not reach the main process') !== -1, 'a rejected IPC invoke shows the ipc-failed message');
  }
  {
    assert(RF.followupErrorMessage('report-too-large-for-follow-up').indexOf('200,000') !== -1, 'the oversize refusal names the limit');
    const claudeMsg = RF.followupErrorMessage('claude-report-not-sent-to-gemini');
    assert(/Claude made this report/.test(claudeMsg) && /Gemini/.test(claudeMsg) && /nothing was asked/.test(claudeMsg),
      'the Claude-report refusal says Claude made it, that the follow-up box uses Gemini, and that nothing was asked');
    assert(RF.followupErrorMessage('weird-new-code').indexOf('weird-new-code') !== -1, 'an unknown bounded code is still surfaced, not swallowed');
  }

  // ── epoch decision used by app.js: a late refresh must not clear ───────────────────────────
  {
    const { ctl } = makeCtl();
    const refreshEpoch = ctl.currentEpoch();
    assert(ctl.isCurrent(refreshEpoch), 'a refresh with no newer action is current (its completion MAY clear the reader)');
    ctl.noteOpenReportStart();
    assert(!ctl.isCurrent(refreshEpoch), 'after Open Report starts, that refresh is LATE — app.js skips its reader clear');
  }

  // ── openPaneReportOrdered: the production Open Report algorithm ────────────────────────────
  {
    // 1) Initial scan is AWAITED before the pane report displays.
    const { ctl } = makeCtl();
    const order = [];
    let loaded = false;
    const res = await RF.openPaneReportOrdered(ctl, {
      isLoaded: () => loaded,
      refresh: async () => { order.push('refresh-start'); loaded = true; order.push('refresh-done'); },
      beforeRead: () => order.push('before-read'),
      readPane: async () => { order.push('read'); return { ok: true, status: 'available', text: 'PANE REPORT' }; },
      display: () => order.push('display'),
      displayError: () => order.push('display-error'),
    }, 'pty4');
    assert(res === 'done', 'the ordered open completes');
    assert(order.join(' -> ') === 'refresh-start -> refresh-done -> before-read -> read -> display',
      'the initial Library refresh completes strictly BEFORE the pane report is read and displayed');
    assert(JSON.stringify(ctl._state().source) === JSON.stringify({ kind: 'pane', paneId: 'pty4' }),
      'the follow-up source recorded after the read is the PANE identity');
  }
  {
    // 2) A newer action during the awaited scan supersedes the open (no overwrite).
    const { ctl } = makeCtl();
    let displayed = 0;
    const res = await RF.openPaneReportOrdered(ctl, {
      isLoaded: () => false,
      refresh: async () => { ctl.noteSelection(); },
      readPane: async () => ({ ok: true, status: 'available', text: 'T' }),
      display: () => { displayed++; },
    }, 'pty4');
    assert(res === 'superseded' && displayed === 0, 'an action that takes the reader during the scan supersedes the open (nothing overwritten)');
  }
  {
    // 3) A read that resolves after a newer action is discarded.
    const { ctl } = makeCtl();
    let displayed = 0;
    let releaseRead;
    const readGate = new Promise((r) => { releaseRead = r; });
    const p = RF.openPaneReportOrdered(ctl, {
      isLoaded: () => true,
      readPane: async () => { await readGate; return { ok: true, status: 'available', text: 'T' }; },
      display: () => { displayed++; },
    }, 'pty4');
    ctl.noteSelection();          // newer action while the pane read runs
    releaseRead();
    const res = await p;
    assert(res === 'superseded' && displayed === 0, 'a pane read finishing after a newer action does not display');
  }
  {
    const { ctl } = makeCtl();
    let reads = 0;
    const deps = {
      isLoaded: () => false,
      readPane: async () => { reads++; return { ok: true, status: 'available', text: 'T' }; },
      display: () => {},
    };
    const stale = await RF.openPaneReportOrdered(ctl, { ...deps, refresh: async () => 'superseded' }, 'pty4');
    assert(stale === 'superseded' && reads === 0, 'a superseded initial scan cannot continue its pane read');
    const failedScan = await RF.openPaneReportOrdered(ctl, { ...deps, refresh: async () => 'failed' }, 'pty4');
    assert(failedScan === 'done' && reads === 1, 'a failed initial scan still allows the independent pane read');
  }
  {
    // 4) An unavailable pane read records NO follow-up source.
    const { ctl } = makeCtl();
    await RF.openPaneReportOrdered(ctl, {
      isLoaded: () => true,
      readPane: async () => ({ ok: true, status: 'incomplete', text: null }),
      display: () => { },
    }, 'pty4');
    const st = ctl._state();
    assert(st.source === null && st.reportAvailable === false, 'an unavailable pane report leaves the follow-up disabled');
  }
  {
    // 5) A throwing read reports failure visibly (when still current).
    const { ctl } = makeCtl();
    let errShown = 0;
    const res = await RF.openPaneReportOrdered(ctl, {
      isLoaded: () => true,
      readPane: async () => { throw new Error('ipc down'); },
      display: () => { },
      displayError: () => { errShown++; },
    }, 'pty4');
    assert(res === 'failed' && errShown === 1, 'a failing pane read surfaces the visible error path');
  }

  process.stdout.write(`\nreport-followup: ${passed} passed, ${failed} failed\n`);
  return { passed, failed };
});
