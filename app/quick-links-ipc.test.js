'use strict';

const { createQuickLinksIpc, IPC_REASON } = require('./quick-links-ipc');
const { SCHEMA_VERSION, REASON } = require('./quick-links-policy');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function eq(actual, expected, label) { assert(actual === expected, `${label} (got ${JSON.stringify(actual)})`); }
function config(url = 'https://fixture.test.invalid/path?secret=query#fragment', label = 'SENTINEL_LABEL') {
  return { schemaVersion: SCHEMA_VERSION, entries: [{ id: 'ql-fixture', label, url }] };
}

function harness(overrides = {}) {
  const mainFrame = { url: 'file:///trusted/index.html' };
  const webContents = { mainFrame };
  const win = { webContents, isDestroyed: () => false };
  const logs = [];
  const opens = [];
  let stored = config();
  const store = {
    load: () => ({ ok: true, config: stored }),
    saveText: (text) => {
      stored = JSON.parse(text);
      return { ok: true, config: stored };
    },
  };
  const deps = {
    entryUrl: 'file:///trusted/index.html',
    getTrustedWindow: () => win,
    store,
    openExternal: async (url) => { opens.push(url); },
    presets: { list: () => ({ ok: true, presets: [] }), open: async () => ({ ok: true }) },
    log: (line) => logs.push(line),
    ...overrides,
  };
  const ipc = createQuickLinksIpc(deps);
  return {
    ipc, logs, opens, store, win, webContents, mainFrame,
    trustedEvent: { sender: webContents, senderFrame: mainFrame },
    setStored: (value) => { stored = value; },
  };
}

(async () => {
  {
    const h = harness({
      store: { load: () => null, saveText: () => ({ ok: false }) },
      presets: { list: () => null, open: async () => ({ ok: false }) },
    });
    for (const result of [
      h.ipc.handleList(h.trustedEvent),
      h.ipc.handleSave(h.trustedEvent, '{}'),
      await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture'),
      h.ipc.handleListPresets(h.trustedEvent),
      await h.ipc.handleOpenPreset(h.trustedEvent, 'ql-fixture'),
    ]) {
      eq(result.error, IPC_REASON.STORE_FAILURE, 'missing adapter failure details map to a bounded refusal');
    }
    eq(h.opens.length, 0, 'store failure prevents an OS open');
    eq(h.logs.length, 5, 'all five adapter failures are visible');
  }

  {
    const h = harness({ presets: {
      list: () => { throw new Error('fixture list failure'); },
      open: async () => ({ ok: true }),
    } });
    eq(h.ipc.handleListPresets(h.trustedEvent).error, IPC_REASON.STORE_FAILURE,
      'a throwing preset list returns a bounded refusal');
  }

  process.stdout.write('\ntrusted sender on every operation\n');
  {
    const h = harness();
    const wrong = { sender: {}, senderFrame: h.mainFrame };
    eq(h.ipc.handleList(wrong).error, 'untrusted-sender', 'list rejects wrong webContents');
    eq(h.ipc.handleSave(wrong, JSON.stringify(config())).error, 'untrusted-sender', 'save rejects wrong webContents');
    eq((await h.ipc.handleOpen(wrong, 'ql-fixture')).error, 'untrusted-sender', 'open rejects wrong webContents');
    eq(h.opens.length, 0, 'no untrusted operation reaches shell');
  }
  {
    const h = harness({ getTrustedWindow: () => null });
    eq(h.ipc.handleList({}).error, 'no-trusted-window', 'missing trusted window refuses');
  }
  {
    const h = harness();
    eq(h.ipc.handleList({ sender: h.webContents, senderFrame: { url: h.mainFrame.url } }).error,
      'not-main-frame', 'subframe refuses even with matching URL');
    h.mainFrame.url = 'file:///wrong/index.html';
    eq(h.ipc.handleList(h.trustedEvent).error, 'untrusted-document', 'wrong document refuses');
  }
  {
    const h = harness();
    h.win.isDestroyed = () => true;
    eq(h.ipc.handleList(h.trustedEvent).error, 'no-trusted-window', 'destroyed window refuses');
  }
  {
    const mainFrame = {};
    Object.defineProperty(mainFrame, 'url', { get: () => { throw new Error('torn-down frame sentinel'); } });
    const webContents = {};
    Object.defineProperty(webContents, 'mainFrame', { get: () => mainFrame });
    const win = { webContents, isDestroyed: () => false };
    const h = harness({ getTrustedWindow: () => win });
    eq(h.ipc.handleList({ sender: webContents, senderFrame: mainFrame }).error,
      'untrusted-document', 'torn-down frame URL getter refuses without throw');
  }
  {
    const webContents = {};
    Object.defineProperty(webContents, 'mainFrame', { get: () => { throw new Error('torn-down webContents'); } });
    const win = { webContents, isDestroyed: () => false };
    const h = harness({ getTrustedWindow: () => win });
    eq(h.ipc.handleList({ sender: webContents, senderFrame: {} }).error,
      'not-main-frame', 'torn-down mainFrame getter refuses without throw');
  }

  {
    let accesses = 0;
    const h = harness({ presets: {
      list: () => { accesses++; return { ok: true, presets: [] }; },
      open: async () => { accesses++; return { ok: false, reason: 'firefox-profile-missing' }; },
    } });
    const wrong = { sender: {}, senderFrame: h.mainFrame };
    eq(h.ipc.handleListPresets(wrong).error, 'untrusted-sender', 'preset listing checks the sender');
    for (const id of [null, {}, 'two words', 'x'.repeat(70)]) {
      eq((await h.ipc.handleOpenPreset(h.trustedEvent, id)).error, 'invalid-id', 'invalid preset ID refuses at IPC');
    }
    eq((await h.ipc.handleOpenPreset(wrong, 'preset-one')).error, 'untrusted-sender', 'preset launch checks the sender');
    eq(accesses, 0, 'a rejected sender cannot access the preset service');
    assert(h.ipc.handleListPresets(h.trustedEvent).ok, 'trusted sender can list presets');
    eq((await h.ipc.handleOpenPreset(h.trustedEvent, 'preset-one')).error,
      'firefox-profile-missing', 'trusted sender gets the preset refusal reason');
    assert(h.logs.some((l) => l === '[quick-links] operation=preset-open result=refused reason=firefox-profile-missing'),
      'a preset refusal is logged through emit()');
    assert(h.logs.some((l) => l === '[quick-links] operation=presets-list result=ok count=0'),
      'a preset listing is logged through emit()');
  }
  {
    const h = harness({ presets: {
      list: () => ({ ok: false, reason: 'C:\\Users\\example\\secret-path' }),
      open: async () => { throw new Error('boom C:\\Users\\example\\secret'); },
    } });
    eq(h.ipc.handleListPresets(h.trustedEvent).error, 'store-failure', 'an unlisted preset reason is bounded to store-failure');
    eq((await h.ipc.handleOpenPreset(h.trustedEvent, 'preset-one')).error, 'firefox-launch-failed',
      'a throwing preset open becomes firefox-launch-failed');
    assert(!h.logs.some((l) => l.includes('secret')), 'no unbounded reason or exception text reaches the log');
  }
  {
    const h = harness({ presets: { list: () => ({ ok: true, presets: [{ id: 'preset-one', label: 'L' }] }),
      open: async () => ({ ok: true }) } });
    eq((await h.ipc.handleOpenPreset(h.trustedEvent, 'preset-one')).ok, true, 'a successful preset launch returns ok');
    assert(h.logs.includes('[quick-links] operation=preset-open result=ok'), 'a successful preset launch is logged');
    const { PRESET_REASONS, ALLOWED_REASONS } = require('./quick-links-ipc');
    assert(PRESET_REASONS.every((r) => ALLOWED_REASONS.has(r)), 'every preset reason is in the IPC allowlist');
  }
  for (const presets of [undefined, {}, { list: () => {} }, { open: async () => {} }]) {
    let threw = false;
    try { harness({ presets }); } catch { threw = true; }
    assert(threw, `construction refuses presets=${JSON.stringify(presets && Object.keys(presets))}`);
  }

  process.stdout.write('\nlist/save boundary\n');
  {
    const h = harness();
    const listed = h.ipc.handleList(h.trustedEvent);
    assert(listed.ok && listed.config.entries.length === 1, 'trusted list returns bounded config');
    const saved = h.ipc.handleSave(h.trustedEvent, JSON.stringify(config('https://second.test.invalid', 'Second')));
    assert(saved.ok && saved.config.entries[0].label === 'Second', 'trusted save delegates raw text to store');
  }
  {
    const h = harness({ store: { load: () => ({ ok: false, reason: 'https://RAW-SENTINEL.invalid/?q=SECRET' }), saveText: () => ({ ok: false, reason: 'LABEL_SENTINEL' }) } });
    eq(h.ipc.handleList(h.trustedEvent).error, IPC_REASON.STORE_FAILURE, 'unknown store list reason is bounded');
    eq(h.ipc.handleSave(h.trustedEvent, '{}').error, IPC_REASON.STORE_FAILURE, 'unknown store save reason is bounded');
    assert(!h.logs.join('\n').includes('RAW-SENTINEL') && !h.logs.join('\n').includes('LABEL_SENTINEL'),
      'unknown store details never enter logs');
  }

  process.stdout.write('\nopen-by-stored-ID only and immediate URL revalidation\n');
  {
    const h = harness();
    eq((await h.ipc.handleOpen(h.trustedEvent)).error, IPC_REASON.INVALID_ID, 'missing ID refuses');
    eq((await h.ipc.handleOpen(h.trustedEvent, '../url')).error, IPC_REASON.INVALID_ID, 'malformed ID refuses');
    eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-missing')).error, IPC_REASON.UNKNOWN_ID, 'unknown ID refuses');
    eq(h.opens.length, 0, 'shell is not called on missing/malformed/unknown ID');
    const opened = await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture');
    assert(opened.ok, 'known stored ID opens');
    eq(h.opens.length, 1, 'shell called exactly once for explicit accepted click');
    eq(h.opens[0], 'https://fixture.test.invalid/path?secret=query#fragment', 'main resolved the stored URL');
  }
  {
    let loads = 0;
    const h = harness({
      store: {
        load: () => {
          loads += 1;
          return { ok: true, config: loads === 1 ? config('https://first.test.invalid') : config('javascript:alert(1)') };
        },
        saveText: () => ({ ok: false, reason: 'write-failed' }),
      },
    });
    assert((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).ok, 'first currently stored valid URL opens');
    eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).error, REASON.URL_PROTOCOL,
      'stored URL is re-read and immediately revalidated on the next open');
    eq(h.opens.length, 1, 'shell is not called for revalidation refusal');
  }

  {
    const h = harness();
    const appLink = 'claude://claude.ai/new';
    h.setStored(config(appLink));
    assert((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).ok, 'an exact app link opens by stored ID');
    eq(h.opens[0], appLink, 'the app link reaches the shell unchanged');
  }
  {
    const h = harness();
    h.setStored(config('claude://claude.ai/new?q=x'));
    eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).error, REASON.URL_PROTOCOL,
      'an app link with a query is refused at open time');
    eq(h.opens.length, 0, 'the refused app link never reaches the shell');
  }

  process.stdout.write('\nshell failure is bounded and visible\n');
  {
    const h = harness({ openExternal: () => { throw new Error('https://THROW-SENTINEL.invalid/?secret=1'); } });
    eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).error, IPC_REASON.OPEN_FAILED,
      'synchronous shell throw becomes bounded failure');
    assert(!h.logs.join('\n').includes('THROW-SENTINEL'), 'thrown raw URL never reaches logs');
  }
  {
    const h = harness({ openExternal: () => Promise.reject(new Error('REJECT_SENTINEL_LABEL')) });
    eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture')).error, IPC_REASON.OPEN_FAILED,
      'shell promise rejection becomes bounded failure');
    assert(!h.logs.join('\n').includes('REJECT_SENTINEL'), 'rejection detail never reaches logs');
  }

  process.stdout.write('\nmetadata-only log contract\n');
  {
    const rawUrl = 'https://userinfo-sentinel:password@raw-sentinel.invalid/path?q=query-sentinel#fragment-sentinel';
    const label = 'label-sentinel';
    const h = harness();
    h.setStored(config('https://safe.test.invalid/path?q=query-sentinel#fragment-sentinel', label));
    h.ipc.handleList(h.trustedEvent);
    await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture');
    const text = h.logs.join('\n');
    for (const sentinel of [rawUrl, label, 'safe.test.invalid', '/path', 'query-sentinel', 'fragment-sentinel', 'userinfo-sentinel']) {
      assert(!text.includes(sentinel), `logs exclude raw destination/label sentinel ${sentinel}`);
    }
    assert(text.includes('operation=list result=ok count=1'), 'success log contains bounded list metadata');
    assert(text.includes('operation=open result=ok'), 'success log contains bounded open metadata');
  }

  process.stdout.write('\na damaged file is named, a refused link is numbered (worker D item 3d)\n');
  {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { createQuickLinksStore } = require('./quick-links-store');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-damaged-'));
    try {
      const file = path.join(dir, 'quick-links.json');
      const damaged = '{ "schemaVersion": 1, "entries": [ oops';
      fs.writeFileSync(file, damaged);
      const store = createQuickLinksStore({ userDataDir: dir });
      const h = harness({ store });
      const listed = h.ipc.handleList(h.trustedEvent);
      eq(listed.error, REASON.INVALID_JSON, 'a damaged file is refused as invalid JSON');
      eq(listed.file && listed.file.name, 'quick-links.json', 'the reply names the file');
      eq(listed.file && listed.file.folder, dir, 'the reply names its folder');
      const opened = await h.ipc.handleOpen(h.trustedEvent, 'ql-fixture');
      eq(opened.file && opened.file.folder, dir, 'an open refused by the damaged file names it too');
      const good = JSON.stringify(config('https://fine.test.invalid/'));
      const saved = h.ipc.handleSave(h.trustedEvent, good);
      eq(saved.error, 'existing-config-invalid', 'Save refuses to overwrite the damaged file');
      eq(saved.file && saved.file.folder, dir, 'the save refusal names the damaged file');
      eq(fs.readFileSync(file, 'utf8'), damaged, 'the damaged file is left byte for byte');
      eq(fs.readdirSync(dir).join(','), 'quick-links.json', 'no repaired or replacement file appears');
      assert(!h.logs.join('\n').includes(dir), 'the folder never reaches the log');

      const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-fresh-'));
      try {
        const h2 = harness({ store: createQuickLinksStore({ userDataDir: fresh }) });
        const badSave = h2.ipc.handleSave(h2.trustedEvent, JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries: [
          { id: 'ql-one', label: 'One', url: 'https://one.test.invalid/' },
          { id: 'ql-two', label: 'Two', url: 'javascript:alert(1)' },
        ] }));
        eq(badSave.error, REASON.URL_PROTOCOL, 'a bad link is refused with its reason');
        eq(badSave.index, 1, 'the refusal says which link');
        eq(badSave.file, undefined, 'a refused draft does not blame the file');
        eq(fs.readdirSync(fresh).length, 0, 'nothing is written for a refused draft');
      } finally { fs.rmSync(fresh, { recursive: true, force: true }); }

      fs.writeFileSync(file, JSON.stringify({ schemaVersion: SCHEMA_VERSION, entries: [
        { id: 'ql-one', label: 'One', url: 'https://one.test.invalid/' },
        { id: 'ql-two', label: 'Two', url: 'javascript:alert(1)' },
      ] }));
      const oneBad = h.ipc.handleList(h.trustedEvent);
      eq(oneBad.index, 1, 'a stored file with one bad link names that link on list');
      eq(oneBad.file && oneBad.file.folder, dir, 'and names the file');
      eq((await h.ipc.handleOpen(h.trustedEvent, 'ql-one')).index, 1, 'and on open');
      const untrusted = h.ipc.handleList({ sender: {}, senderFrame: {} });
      eq(untrusted.file, undefined, 'a refused sender is told nothing about the file');
      const forged = harness({ store: { load: () => ({ ok: true, config: config() }),
        saveText: () => ({ ok: false, reason: REASON.URL_EMPTY, index: 99 }) } });
      eq(forged.ipc.handleSave(forged.trustedEvent, '{}').index, undefined, 'an out-of-range index is dropped');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  process.stdout.write(`\nquick-links-ipc: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  process.stderr.write(`quick-links-ipc test harness failed: ${error && error.stack}\n`);
  process.exit(1);
});
