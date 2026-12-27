'use strict';
// Run: node app/library-ipc.test.js
// Plain Node.js — exercises the ACTUAL V5b2 main-side library boundary (library-ipc.js): the shared
// sender gate, the OPAQUE handle table (issuance + wholesale invalidation on refresh), the path-free
// renderer projection, the Read passthrough, and the pane->report resolution through the injected
// V5b1 registry. The PowerShell subprocess is stubbed via the injected runLibraryAction, so this
// tests the real boundary logic without touching disk.

const { createLibraryIpc } = require('./library-ipc');
const { randomUUID } = require('node:crypto');
const { runAsyncSuite } = require('./test-helpers/run-async-suite');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const ENTRY = 'file:///D:/Workspace/agent-command-center/app/renderer/index.html';
function makeWindow() {
  const mainFrame = { url: ENTRY };
  const wc = { mainFrame };
  return { win: { isDestroyed() { return false; }, webContents: wc }, wc, mainFrame };
}
const evt = (w) => ({ sender: w.wc, senderFrame: w.mainFrame });
const untrustedEvt = () => ({ sender: { mainFrame: {} }, senderFrame: {} });

// A List payload the PS boundary would return (two valid entries + one invalid record).
function listPayload() {
  return {
    ok: true, rootExists: true, total: 3, capExceeded: false,
    entries: [
      { runId: 'run-20260718-170359-368-59496-a5e6070a', title: 'Alpha', date: '2026-07-18T17:03:59.368Z', dateKind: 'exact', sortMs: 1784394239368, mode: 'transcript', route: 'cli', outcome: 'completed', totalTokens: 17, startOffsetSeconds: null, endOffsetSeconds: null, reportStatus: 'available' },
      { runId: 'run-20260708-150835-583-44172', title: 'Legacy', date: '2026-07-08T15:08:35.583', dateKind: 'approximate', sortMs: 1783689215583, mode: null, route: 'cli', outcome: null, totalTokens: null, startOffsetSeconds: null, endOffsetSeconds: null, reportStatus: 'incomplete' },
    ],
    invalid: [{ runLabel: '(unrecognized run directory)', reason: 'manifest-schema-invalid' }],
  };
}

function makeIpc(overrides) {
  const o = overrides || {};
  const calls = [];
  const runLibraryAction = o.runLibraryAction || (async (a) => { calls.push(a); return listPayload(); });
  const ipc = createLibraryIpc({
    entryUrl: ENTRY,
    getTrustedWindow: () => makeWindow().win,   // fresh trusted window; the event uses its own wc below
    runLibraryAction,
    getRunIdForPane: o.getRunIdForPane || (() => undefined),
    logRefusal: () => {},
  });
  return { ipc, calls };
}

// constructor validation
{
  let threw = 0;
  for (const bad of [
    () => createLibraryIpc({ entryUrl: ENTRY, getTrustedWindow: () => ({}), getRunIdForPane: () => {} }),   // no runLibraryAction
    () => createLibraryIpc({ entryUrl: ENTRY, getTrustedWindow: () => ({}), runLibraryAction: async () => ({}) }), // no getRunIdForPane
    () => createLibraryIpc({ getTrustedWindow: () => ({}), runLibraryAction: async () => ({}), getRunIdForPane: () => {} }), // no entryUrl (gate throws)
  ]) { try { bad(); } catch { threw++; } }
  assert(threw === 3, 'constructor rejects missing runLibraryAction / getRunIdForPane / entryUrl');
}

// helper: an ipc whose trusted window matches the event we pass
function trustedIpc(overrides) {
  const o = overrides || {};
  const w = makeWindow();
  const calls = [];
  const runLibraryAction = o.runLibraryAction || (async (a) => { calls.push(a); return listPayload(); });
  const ipc = createLibraryIpc({
    entryUrl: ENTRY, getTrustedWindow: () => w.win, runLibraryAction,
    getRunIdForPane: o.getRunIdForPane || (() => undefined), logRefusal: () => {},
    ...('runRoot' in o ? { runRoot: o.runRoot } : { runRoot: 'D:\\Gemini_Video_Review\\downloads' }),
  });
  return { ipc, calls, ev: evt(w) };
}

async function listAndAccept(ipc, ev) {
  const generation = randomUUID();
  const list = await ipc.handleList(ev, generation);
  if (list.ok && !ipc.handleAcceptList(ev, generation).ok) throw new Error('List acceptance failed');
  return list;
}

runAsyncSuite('library-ipc', async () => {
  // --- sender gate on every handler ---
  {
    const { ipc } = trustedIpc();
    const l = await ipc.handleList(untrustedEvt());
    const r = await ipc.handleRead(untrustedEvt(), 'lib_whatever');
    const o = await ipc.handleOpenReport(untrustedEvt(), 'pty1');
    assert(l.ok === false && l.error === 'untrusted-sender', 'handleList denies an untrusted sender');
    assert(r.ok === false && r.error === 'untrusted-sender', 'handleRead denies an untrusted sender');
    assert(o.ok === false && o.error === 'untrusted-sender', 'handleOpenReport denies an untrusted sender');
  }

  {
    const cases = [
      [async () => { throw new Error('fixture subprocess failure'); }, 'library-subprocess-failed'],
      [async () => null, 'library-error'],
      [async () => ({ ok: false }), 'library-error'],
      [async () => ({ ok: false, reason: 'root-unavailable' }), 'root-unavailable'],
    ];
    for (const [runLibraryAction, reason] of cases) {
      const { ipc, ev } = trustedIpc({ runLibraryAction });
      const result = await ipc.handleList(ev, randomUUID());
      assert(result.ok === false && result.error === reason && !('entries' in result),
        `list subprocess refuses with ${reason} and omits entries`);
    }
  }

  {
    const cases = [
      [async () => { throw new Error('fixture read failure'); }, { ok: false, error: 'library-subprocess-failed' }],
      [async () => null, { ok: false, error: 'library-error' }],
      [async () => ({ ok: false }), { ok: false, status: 'unsafe', error: 'read-refused' }],
    ];
    for (const [runLibraryAction, expected] of cases) {
      const { ipc, ev } = trustedIpc({ runLibraryAction, getRunIdForPane: () => 'fixture-run' });
      const result = await ipc.handleOpenReport(ev, 'pty1');
      assert(JSON.stringify(result) === JSON.stringify(expected),
        `read subprocess failure returns ${expected.error} without report content`);
    }
  }

  {
    const { ipc, ev } = trustedIpc({
      runLibraryAction: async () => ({ ok: true, entries: [{ title: 'Missing identity' }, { runId: 'fixture-run' }] }),
    });
    const result = await ipc.handleList(ev, randomUUID());
    assert(result.ok && result.total === 1 && result.entries.length === 1 && result.invalidCount === 0,
      'a partial list drops unidentified entries and defaults the optional counts');
    const [entry] = result.entries;
    assert(entry.title === '(untitled run)' && entry.reportStatus === 'incomplete' && entry.dateKind === 'unknown',
      'sparse identified entries use explicit display defaults');
  }

  {
    const { ipc, ev } = trustedIpc({
      getRunIdForPane: () => 'fixture-run',
      runLibraryAction: async () => ({ ok: true, text: 'fixture report' }),
    });
    const result = await ipc.handleOpenReport(ev, 'pty1');
    assert(result.ok && result.status === 'incomplete' && result.reportStatus === 'incomplete' && result.text === null,
      'a read without an available status returns no report content');
  }

  // --- List: a missing Video Scout folder is named, with main's own fixed root (worker D 3c) ---
  {
    const missing = async () => ({ ok: true, rootExists: false, total: 0, capExceeded: false, entries: [], invalid: [] });
    const { ipc, ev } = trustedIpc({ runLibraryAction: missing });
    const res = await listAndAccept(ipc, ev);
    assert(res.ok === true && res.rootExists === false && res.entries.length === 0,
      'a missing folder is a successful, empty list that says rootExists false');
    assert(res.rootPath === 'D:\\Gemini_Video_Review\\downloads',
      'and carries main\'s fixed Video Scout folder, so the Library can name it');
    const noRoot = trustedIpc({ runLibraryAction: missing, runRoot: undefined });
    const r2 = await listAndAccept(noRoot.ipc, noRoot.ev);
    assert(r2.ok === true && r2.rootExists === false && r2.rootPath === null,
      'with no root given to it, the payload says the folder is missing without a path (never a guess)');
    const present = trustedIpc();
    const r3 = await listAndAccept(present.ipc, present.ev);
    assert(!('rootPath' in r3), 'a folder that exists sends no path at all');
    let threw = false;
    try { createLibraryIpc({ entryUrl: ENTRY, getTrustedWindow: () => ({}), runLibraryAction: async () => ({}), getRunIdForPane: () => {}, runRoot: 42 }); }
    catch { threw = true; }
    assert(threw, 'a runRoot that is not a string is refused when the boundary is built');
  }

  // --- List: path-free projection + opaque handles ---
  {
    const { ipc, ev } = trustedIpc();
    const res = await listAndAccept(ipc, ev);
    assert(res.ok === true && res.entries.length === 2, 'handleList returns the two valid entries');
    assert(res.invalidCount === 1 && res.invalid[0].reason === 'manifest-schema-invalid', 'invalid count + bounded reason surfaced');
    const e0 = res.entries[0];
    assert(typeof e0.handle === 'string' && e0.handle.startsWith('lib_'), 'each entry carries an opaque handle');
    assert(!('runId' in e0), 'entry does NOT expose a raw runId field');
    assert(e0.displayRunLabel === 'run-20260718-170359-368-59496-a5e6070a', 'entry carries a bounded display run label');
    const blob = JSON.stringify(res);
    assert(blob.indexOf('D:\\\\') === -1 && blob.toLowerCase().indexOf('gemini_video_review') === -1 && blob.indexOf(':/') === -1, 'the List payload contains no filesystem path');
  }

  // --- Read by handle: maps to the run, returns text; unknown/stale handles refuse ---
  {
    const reads = [];
    const runLibraryAction = async (a) => {
      if (a.action === 'List') return listPayload();
      reads.push(a.runId);
      return { ok: true, status: 'available', outcome: 'completed', reportStatus: 'available', title: 'Alpha', mode: 'transcript', route: 'cli', chars: 5, text: 'hello' };
    };
    const { ipc, ev } = trustedIpc({ runLibraryAction });
    const list = await listAndAccept(ipc, ev);
    const handle = list.entries[0].handle;
    const read = await ipc.handleRead(ev, handle);
    assert(read.ok === true && read.status === 'available' && read.text === 'hello', 'handleRead returns the report text for a valid handle');
    assert(reads[0] === 'run-20260718-170359-368-59496-a5e6070a', 'the handle resolved to the correct main-owned run ID');
    const unknown = await ipc.handleRead(ev, 'lib_deadbeef');
    assert(unknown.ok === false && unknown.error === 'unknown-handle', 'an unknown handle is refused');
    const nonString = await ipc.handleRead(ev, 42);
    assert(nonString.ok === false && nonString.error === 'unknown-handle', 'a non-string handle is refused');
    // Refresh the list -> the OLD handle must become stale.
    await listAndAccept(ipc, ev);
    const stale = await ipc.handleRead(ev, handle);
    assert(stale.ok === false && stale.error === 'unknown-handle', 'a handle from a previous list refresh is invalidated');
  }

  // --- Overlapping scans cannot replace the newest scan's handles ---
  {
    const olderScan = Promise.withResolvers();
    const newerScan = Promise.withResolvers();
    const scans = [olderScan, newerScan];
    const { ipc, ev } = trustedIpc({ runLibraryAction: () => scans.shift().promise });
    const older = ipc.handleList(ev, randomUUID());
    const newerGeneration = randomUUID();
    const newer = ipc.handleList(ev, newerGeneration);
    newerScan.resolve(listPayload());
    const latest = await newer;
    assert(ipc.handleAcceptList(ev, newerGeneration).ok, 'the newest list can be accepted');
    olderScan.resolve(listPayload());
    const stale = await older;
    assert(stale.ok === false && stale.error === 'refresh-superseded',
      'an older scan completing last refuses without publishing handles');
    assert(ipc.resolveHandle(latest.entries[0].handle) === listPayload().entries[0].runId,
      'the newest scan keeps its handle after the older scan finishes');
  }

  // Main can finish a scan before the next request reaches it, while the renderer already
  // knows the result is stale. A failed newer scan must leave the displayed handles usable.
  {
    const results = [listPayload(), listPayload(), { ok: false, reason: 'library-error' }];
    const { ipc, ev } = trustedIpc({ runLibraryAction: async () => results.shift() });
    const displayed = await listAndAccept(ipc, ev);
    const displayedHandle = displayed.entries[0].handle;
    const skippedGeneration = randomUUID();
    const skipped = await ipc.handleList(ev, skippedGeneration);
    assert(ipc.resolveHandle(displayedHandle) === listPayload().entries[0].runId &&
      ipc.resolveHandle(skipped.entries[0].handle) === undefined,
    'prepared handles cannot replace the displayed list before acceptance');
    const failed = await ipc.handleList(ev, randomUUID());
    assert(!failed.ok && failed.error === 'library-error', 'the newest scan reports its failure');
    assert(!ipc.handleAcceptList(ev, skippedGeneration).ok, 'a superseded prepared result cannot be accepted');
    assert(ipc.resolveHandle(displayedHandle) === listPayload().entries[0].runId,
      'the displayed handle remains valid after the failed scan');
  }

  {
    const { ipc, ev, calls } = trustedIpc();
    const invalid = await ipc.handleList(ev, { generation: randomUUID() });
    assert(!invalid.ok && invalid.error === 'invalid-refresh-generation' && calls.length === 0,
      'an invalid generation refuses before starting a scan');
    const generation = randomUUID();
    const pending = await ipc.handleList(ev, generation);
    const denied = ipc.handleAcceptList(untrustedEvt(), generation);
    assert(!denied.ok && denied.error === 'untrusted-sender' &&
      ipc.resolveHandle(pending.entries[0].handle) === undefined,
    'an untrusted sender cannot activate a prepared handle table');
    assert(ipc.handleAcceptList(ev, generation).ok && !ipc.handleAcceptList(ev, generation).ok,
      'a prepared table may be accepted once');
  }

  // --- Read passthrough shapes: not-persisted / incomplete / PS refusal ---
  {
    const shapes = {
      'run-a': { ok: true, status: 'not-persisted', outcome: 'completed', reportStatus: 'not-persisted' },
      'run-b': { ok: true, status: 'incomplete', outcome: null, reportStatus: 'incomplete' },
      'run-c': { ok: false, status: 'unsafe', reason: 'report-not-utf8' },
    };
    let listEntries = [
      { runId: 'run-a', title: 'A', dateKind: 'exact', reportStatus: 'not-persisted' },
      { runId: 'run-b', title: 'B', dateKind: 'exact', reportStatus: 'incomplete' },
      { runId: 'run-c', title: 'C', dateKind: 'exact', reportStatus: 'available' },
    ];
    const runLibraryAction = async (a) => (a.action === 'List' ? { ok: true, entries: listEntries, invalid: [], total: 3 } : shapes[a.runId]);
    const { ipc, ev } = trustedIpc({ runLibraryAction });
    const list = await listAndAccept(ipc, ev);
    const byLabel = {}; for (const e of list.entries) byLabel[e.displayRunLabel] = e.handle;
    const np = await ipc.handleRead(ev, byLabel['run-a']);
    assert(np.ok === true && np.status === 'not-persisted' && np.text === null, 'not-persisted read returns no text');
    const inc = await ipc.handleRead(ev, byLabel['run-b']);
    assert(inc.ok === true && inc.status === 'incomplete' && inc.outcome === null && inc.text === null, 'incomplete read returns no text, outcome null');
    const unsafe = await ipc.handleRead(ev, byLabel['run-c']);
    assert(unsafe.ok === false && unsafe.status === 'unsafe' && unsafe.error === 'report-not-utf8' && !('text' in unsafe), 'a PS refusal surfaces bounded status+reason, no text');
  }

  // --- Open Report: resolves the pane through the injected V5b1 registry; never a path from the pane ---
  {
    const reads = [];
    const runLibraryAction = async (a) => { if (a.action === 'List') return listPayload(); reads.push(a.runId); return { ok: true, status: 'available', text: 'from-pane', chars: 9, reportStatus: 'available', outcome: 'completed' }; };
    const paneMap = { pty7: 'run-20260718-170359-368-59496-a5e6070a' };
    const { ipc, ev } = trustedIpc({ runLibraryAction, getRunIdForPane: (p) => paneMap[p] });
    const ok = await ipc.handleOpenReport(ev, 'pty7');
    assert(ok.ok === true && ok.text === 'from-pane', 'Open Report resolves a mapped pane to its report');
    assert(reads[0] === 'run-20260718-170359-368-59496-a5e6070a', 'Open Report used the run ID from the V5b1 registry, not from the pane');
    const none = await ipc.handleOpenReport(ev, 'pty-unknown');
    assert(none.ok === false && none.error === 'no-run-for-pane', 'a pane with no mapped run refuses (no-run-for-pane)');
    const bad = await ipc.handleOpenReport(ev, '');
    assert(bad.ok === false && bad.error === 'invalid-pane', 'an empty pane id refuses (invalid-pane)');
  }

  // --- subprocess failure fails closed ---
  {
    const runLibraryAction = async () => { throw new Error('powershell blew up'); };
    const { ipc, ev } = trustedIpc({ runLibraryAction });
    const l = await listAndAccept(ipc, ev);
    assert(l.ok === false && l.error === 'library-subprocess-failed', 'a thrown subprocess fails closed on List');
  }

  // ============================ V4 bounded multi-slice ==========================================
  // The IPC projection forwards only the two BOUNDED DERIVED numbers. The raw slice array and the
  // individual offsets must never cross the boundary, exactly like mediaCount/paths.
  {
    const v3Payload = () => ({
      ok: true, rootExists: true, total: 1, capExceeded: false,
      entries: [{
        runId: 'run-20260722-090000-000-5555-abcdef05', title: 'Sliced', date: '2026-07-22T09:00:00.000Z',
        dateKind: 'exact', sortMs: 1785790800000, mode: 'video', route: 'sdk', outcome: 'completed',
        totalTokens: 42, startOffsetSeconds: null, endOffsetSeconds: null, reportStatus: 'available',
        mediaCount: 0, sliceCount: 2, aggregateSliceSeconds: 50,
        // Hostile extras the PS layer would never send: they must be DROPPED by the projection.
        requestedSliceRanges: [{ startOffsetSeconds: 10, endOffsetSeconds: 30 }],
        runDir: 'D:\\Gemini_Video_Review\\downloads\\run-x',
      }],
      invalid: [],
    });
    const { ipc, ev } = trustedIpc({ runLibraryAction: async () => v3Payload() });
    const l = await listAndAccept(ipc, ev);
    assert(l.ok === true && l.entries.length === 1, 'a schema-v3 multi-slice run lists successfully');
    const e = l.entries[0];
    assert(e.sliceCount === 2 && e.aggregateSliceSeconds === 50,
      'the bounded derived slice count + aggregate are forwarded to the renderer');
    assert(e.requestedSliceRanges === undefined,
      'the RAW slice array never crosses the IPC boundary');
    assert(e.runDir === undefined, 'no filesystem path crosses the IPC boundary');
    assert(e.startOffsetSeconds === null && e.endOffsetSeconds === null,
      'a v3 run forwards null scalar offsets (the slice set is the scope)');
    assert(!JSON.stringify(e).includes('Gemini_Video_Review'), 'no path substring survives anywhere in the entry');
  }
  {
    // A legacy List payload with no slice fields must project them as null, never undefined-crash.
    const { ipc, ev } = trustedIpc();
    const l = await listAndAccept(ipc, ev);
    assert(l.entries.every((e) => e.sliceCount === null && e.aggregateSliceSeconds === null),
      'historical entries with no slice fields project null (num()) without error');
  }

  process.stdout.write(`\nlibrary-ipc: ${passed} passed, ${failed} failed\n`);
  return { passed, failed };
});
