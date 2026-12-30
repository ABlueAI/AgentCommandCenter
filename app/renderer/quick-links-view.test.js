'use strict';

const fs = require('fs');
const { createQuickLinksView, BUNDLE_ENTRIES, MAX_ENTRIES } = require('./quick-links-view');
const policy = require('../quick-links-policy');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function eq(actual, expected, label) { assert(actual === expected, `${label} (got ${JSON.stringify(actual)})`); }

const bundleSource = fs.readFileSync(require.resolve('./quick-links-view'), 'utf8');
assert(/Starboard Platform.*may already open/.test(bundleSource),
  'the bundle comment leaves the Starboard Platform login unconfirmed');

class Classes {
  constructor(owner) { this.owner = owner; }
  values() { return this.owner.className.split(/\s+/).filter(Boolean); }
  toggle(name, force) {
    const set = new Set(this.values());
    const add = force === undefined ? !set.has(name) : force;
    if (add) set.add(name); else set.delete(name);
    this.owner.className = [...set].join(' ');
  }
  contains(name) { return this.values().includes(name); }
}
class Element {
  constructor(tag, id = '') {
    this.tagName = String(tag).toUpperCase(); this.id = id; this.children = []; this.attributes = {};
    this.className = ''; this.classList = new Classes(this); this._text = ''; this.value = ''; this.disabled = false;
  }
  set textContent(value) { this._text = String(value == null ? '' : value); this.children = []; }
  get textContent() { return this.children.length ? this.children.map((child) => child.textContent).join('') : this._text; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] || null; }
  appendChild(child) { this.children.push(child); return child; }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
  focus() { if (!this.disabled) this.doc.activeElement = this; }
  walk() { return this.children.flatMap((child) => [child, ...child.walk()]); }
  click() { if (!this.disabled) return this.onclick?.(); }
  input(value) {
    if (this.disabled) return;
    this.value = value;
    this.oninput?.();
  }
}
function makeDocument() {
  const ids = {};
  for (const [id, tag] of Object.entries({
    quickLinksPresets: 'div', quickLinksPresetsStatus: 'div',
    quickLinksStatus: 'div', quickLinksList: 'div', quickLinksManage: 'button', quickLinksEditor: 'div',
    quickLinksRows: 'div', quickLinksAdd: 'button', quickLinksAddBundle: 'button', quickLinksSave: 'button', quickLinksCancel: 'button',
  })) ids[id] = new Element(tag, id);
  const doc = {
    ids,
    activeElement: null,
    getElementById: (id) => ids[id] || null,
    createElement: (tag) => Object.assign(new Element(tag), { doc }),
  };
  for (const node of Object.values(ids)) node.doc = doc;
  doc.body = Object.assign(new Element('body'), { doc });
  // As in index.html: the rows and the editor's buttons sit inside the editor.
  for (const id of ['quickLinksRows', 'quickLinksAdd', 'quickLinksAddBundle', 'quickLinksCancel', 'quickLinksSave']) ids.quickLinksEditor.appendChild(ids[id]);
  return doc;
}
function defaults() {
  return {
    schemaVersion: 1,
    entries: [
      { id: 'ql-seed-a', label: 'Starboard Platform', url: 'https://starboard.test.invalid/login' },
      { id: 'ql-seed-b', label: 'Outlook Web', url: 'https://outlook.test.invalid/mail' },
    ],
  };
}
function harness(overrides = {}) {
  const document = makeDocument();
  const calls = { list: 0, save: [], open: [] };
  const logs = [];
  let current = defaults();
  const api = {
    list: async () => { calls.list += 1; return { ok: true, config: current }; },
    save: async (text) => { calls.save.push(text); current = JSON.parse(text); return { ok: true, config: current }; },
    open: async (id) => { calls.open.push(id); return { ok: true }; },
    ...(overrides.api || {}),
  };
  const timers = [];
  const view = createQuickLinksView({
    document, api, log: (line) => logs.push(line), makeId: overrides.makeId || (() => 'ql-random-fixture'),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (handle) => { if (timers[handle - 1]) timers[handle - 1].fn = () => {}; },
  });
  view.mount();
  const runTimers = () => { for (const timer of timers.splice(0)) timer.fn(); };
  return { document, calls, logs, api, view, timers, runTimers, setCurrent: (value) => { current = value; } };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

(async () => {
  process.stdout.write('\ndefault rendering and explicit-click-only open\n');
  {
    const h = harness();
    eq(h.calls.open.length, 0, 'mount causes no automatic open');
    assert(await h.view.load(), 'list load succeeds');
    eq(h.calls.list, 1, 'load invokes list once');
    eq(h.calls.open.length, 0, 'load/render causes no automatic open');
    const buttons = h.document.ids.quickLinksList.children;
    eq(buttons.length, 2, 'exactly two default buttons render');
    eq(buttons[0].textContent, 'Starboard Platform', 'first exact default label renders');
    eq(buttons[1].textContent, 'Outlook Web', 'second exact default label renders');
    buttons[0].onclick();
    await new Promise((resolve) => setImmediate(resolve));
    eq(h.calls.open.join(','), 'ql-seed-a', 'only explicit button click requests open by ID');
  }

  {
    const requests = [];
    const h = harness({ api: {
      listPresets: async () => ({ ok: true, presets: [{ id: 'preset-one', label: 'Example preset' }] }),
      openPreset: async (id) => { requests.push(id); return { ok: false, error: 'firefox-profile-missing' }; },
    } });
    await h.view.load();
    eq(requests.length, 0, 'listing presets does not launch Firefox');
    const [button] = h.document.ids.quickLinksPresets.children;
    eq(button.textContent, 'Example preset', 'the local label renders as button text');
    await button.onclick();
    eq(requests.join(','), 'preset-one', 'clicking the preset requests launch by ID');
    assert(h.document.ids.quickLinksPresetsStatus.textContent.includes('firefox-profile-missing'),
      'the preset refusal is visible');
    assert(h.logs.includes('[quick-links-ui] operation=preset-open result=refused reason=firefox-profile-missing\n'),
      'the preset refusal is logged');
  }
  {
    const h = harness({ api: { listPresets: async () => ({ ok: false, error: 'presets-file-missing' }) } });
    await h.view.load();
    assert(h.logs.includes('[quick-links-ui] operation=presets-list result=refused reason=presets-file-missing\n'),
      'a preset listing refusal is logged');
    const raw = harness({ api: { listPresets: async () => ({ ok: false, error: 'C:\\raw path' }) } });
    await raw.view.load();
    assert(raw.logs.includes('[quick-links-ui] operation=presets-list result=refused reason=unknown-error\n'),
      'an unbounded preset reason is logged as unknown-error');
  }

  process.stdout.write('\nediting waits for a successful list\n');
  {
    const list = deferred();
    const h = harness({ api: { list: () => list.promise } });
    const { quickLinksManage, quickLinksSave, quickLinksStatus } = h.document.ids;
    assert(quickLinksManage.disabled, 'Manage is disabled when mounted');
    const loading = h.view.load();
    assert(quickLinksManage.disabled, 'Manage is disabled while the list is pending');
    assert(quickLinksStatus.textContent.includes('Loading'), 'the pending load is visible');
    quickLinksManage.click();
    assert(!h.view.snapshot().managing, 'Manage cannot open an empty draft while loading');
    assert(quickLinksSave.disabled, 'Save is disabled while the list is pending');
    assert(!(await h.view.save()), 'a direct Save is refused while the list is pending');
    eq(h.calls.save.length, 0, 'the pending list cannot cause a write');
    list.resolve({ ok: true, config: defaults() });
    assert(await loading, 'the delayed list succeeds');
    assert(!quickLinksManage.disabled, 'Manage is enabled when the list succeeds');
    quickLinksManage.click();
    eq(h.view.snapshot().draft.map(({ id }) => id).join(','), 'ql-seed-a,ql-seed-b',
      'the draft starts from the saved links');
  }
  for (const [reason, list] of [
    ['read-failed', async () => ({ ok: false, error: 'read-failed' })],
    ['unknown-error', async () => ({ ok: true, config: {} })],
    ['ipc-failed', async () => { throw new Error('list failed'); }],
  ]) {
    const h = harness({ api: { list } });
    const { quickLinksManage, quickLinksList, quickLinksStatus } = h.document.ids;
    assert(!(await h.view.load()), `list returns false for ${reason}`);
    assert(quickLinksManage.disabled, `Manage stays disabled after ${reason}`);
    assert(!h.view.snapshot().loaded, `the list stays unloaded after ${reason}`);
    assert(!quickLinksList.textContent.includes('No Quick Links configured'), 'a failed read is distinct from an empty list');
    eq(quickLinksStatus.getAttribute('role'), 'alert', 'list failure is announced as an alert');
    assert(quickLinksStatus.textContent.startsWith('List refused') && quickLinksStatus.textContent.includes(`${reason}`),
      `list failure shows the bounded reason (got ${JSON.stringify(quickLinksStatus.textContent)})`);
    assert(!(await h.view.save()), 'a failed list still prevents a direct Save');
    eq(h.calls.save.length, 0, 'the failed list cannot cause a write');
  }
  {
    const h = harness();
    h.setCurrent({ schemaVersion: 1, entries: [] });
    assert(await h.view.load(), 'a successful empty list is loaded');
    h.document.ids.quickLinksManage.click();
    assert(h.view.snapshot().managing, 'a successful empty list can be edited');
    eq(h.view.snapshot().draft.length, 0, 'an empty list starts with an empty draft');
  }

  process.stdout.write('\nadd/edit/remove with Save and Cancel\n');
  {
    const h = harness(); await h.view.load();
    h.view.startManage();
    assert(h.view.snapshot().managing, 'Manage enters edit mode');
    assert(h.view.add(), 'Add creates a draft entry');
    assert(h.view.updateDraft('ql-random-fixture', { label: 'Docs', url: 'https://docs.test.invalid' }),
      'new entry can be edited');
    assert(await h.view.save(), 'Save persists edited draft');
    eq(h.calls.save.length, 1, 'Save invokes persistence exactly once');
    eq(h.view.snapshot().entries.length, 3, 'saved added entry becomes visible');
    eq(h.view.snapshot().entries[2].label, 'Docs', 'saved edit is retained');
    h.view.startManage();
    assert(h.view.removeDraft('ql-seed-a'), 'Remove deletes an entry from the draft');
    assert(await h.view.save(), 'Save persists removal');
    eq(h.view.snapshot().entries.length, 2, 'removed entry is absent after Save');
    h.view.startManage();
    h.view.removeDraft('ql-seed-b');
    h.view.cancel();
    eq(h.view.snapshot().entries.length, 2, 'Cancel discards an unpersisted removal');
    eq(h.calls.save.length, 2, 'Cancel performs no save');
  }

  process.stdout.write('\nthe editor is locked while Save is pending\n');
  for (const outcome of ['success', 'refusal', 'rejection']) {
    const pending = deferred();
    const saves = [];
    const h = harness({ api: { save: (text) => {
      saves.push(JSON.parse(text));
      if (saves.length === 1) return pending.promise;
      return Promise.resolve({ ok: true, config: saves.at(-1) });
    } } });
    await h.view.load();
    const { quickLinksManage, quickLinksRows, quickLinksAdd, quickLinksAddBundle, quickLinksCancel,
      quickLinksSave, quickLinksStatus } = h.document.ids;
    quickLinksManage.click();
    const [label, url, remove] = quickLinksRows.children[0].children;
    label.input('Submitted label');
    const saving = h.view.save();
    const controls = [label, url, remove, quickLinksAdd, quickLinksAddBundle, quickLinksCancel, quickLinksSave];
    assert(controls.every((control) => control.disabled), 'all editor controls are disabled during Save');
    eq(quickLinksStatus.textContent, 'Saving Quick Links…', 'pending Save is visible');
    label.input('Later label');
    url.input('https://later.test.invalid');
    remove.click();
    quickLinksAdd.click();
    quickLinksAddBundle.click();
    quickLinksCancel.click();
    assert(!(await h.view.save()), 'a duplicate direct Save is refused');
    eq(saves.length, 1, 'only one write is sent');
    assert(h.view.snapshot().managing, 'the editor stays open while Save is pending');
    eq(JSON.stringify(h.view.snapshot().draft), JSON.stringify(saves[0].entries),
      'the pending draft still matches the submitted links');

    if (outcome === 'success') {
      pending.resolve({ ok: true, config: saves[0] });
      assert(await saving, 'Save succeeds');
      assert(!h.view.snapshot().managing, 'successful Save closes the editor');
      eq(h.view.snapshot().entries[0].label, 'Submitted label', 'the submitted edit is kept');
      assert(!quickLinksManage.disabled, 'Manage can reopen after successful Save');
    } else {
      if (outcome === 'refusal') pending.resolve({ ok: false, error: 'write-failed' });
      else pending.reject(new Error('save failed'));
      assert(!(await saving), `Save returns false on ${outcome}`);
      const reason = outcome === 'refusal' ? 'write-failed' : 'ipc-failed';
      assert(quickLinksStatus.textContent.startsWith('Save refused') && quickLinksStatus.textContent.includes(reason),
        `Save failure is visible (got ${JSON.stringify(quickLinksStatus.textContent)})`);
      assert(h.view.snapshot().managing, 'failed Save keeps the editor open');
      const [retryLabel, retryUrl, retryRemove] = quickLinksRows.children[0].children;
      assert([retryLabel, retryUrl, retryRemove, quickLinksAdd, quickLinksAddBundle, quickLinksCancel, quickLinksSave]
        .every((control) => !control.disabled), 'editor controls recover after a failed Save');
      eq(retryLabel.value, 'Submitted label', 'the submitted draft survives a failed Save');
      retryLabel.input('Retried label');
      assert(await h.view.save(), 'the edited draft can be retried');
      eq(saves[1]?.entries[0]?.label, 'Retried label', 'retry submits the corrected draft');
    }
  }

  process.stdout.write('\nvisible bounded refusal and metadata-only renderer logs\n');
  {
    const label = 'LABEL_SENTINEL';
    const url = 'https://raw-sentinel.invalid/path?q=query-sentinel#fragment-sentinel';
    const h = harness({ api: {
      list: async () => ({ ok: true, config: { schemaVersion: 1, entries: [{ id: 'ql-safe', label, url }] } }),
      save: async () => ({ ok: false, error: 'url-protocol-not-allowed' }),
      open: async () => ({ ok: false, error: 'open-failed' }),
    } });
    await h.view.load();
    assert(!(await h.view.openById('ql-safe')), 'open refusal returns false');
    assert(h.document.ids.quickLinksStatus.classList.contains('ql-error'), 'open refusal is visibly styled as error');
    assert(h.document.ids.quickLinksStatus.textContent.includes('open-failed'), 'visible refusal names bounded reason');
    h.view.startManage();
    assert(!(await h.view.save()), 'save refusal returns false and keeps editor open');
    assert(h.view.snapshot().managing, 'save refusal does not discard the draft');
    const logText = h.logs.join('\n');
    for (const sentinel of [label, url, 'raw-sentinel.invalid', '/path', 'query-sentinel', 'fragment-sentinel']) {
      assert(!logText.includes(sentinel), `renderer logs exclude destination/label sentinel ${sentinel}`);
    }
  }
  {
    const h = harness({ api: { list: async () => ({ ok: false, error: 'https://raw-error.invalid/?secret=1' }) } });
    assert(!(await h.view.load()), 'list refusal returns false');
    eq(h.document.ids.quickLinksStatus.textContent, 'List refused — unknown-error.',
      'unbounded/raw refusal text is replaced by a constant');
    assert(!h.logs.join('').includes('raw-error'), 'raw refusal never enters renderer log');
  }
  {
    const h = harness({ makeId: () => '../bad' }); await h.view.load(); h.view.startManage();
    assert(!h.view.add(), 'bad generated ID refuses visibly');
    assert(h.document.ids.quickLinksStatus.textContent.includes('id-generation-failed'),
      'ID generation failure is visible');
  }

  process.stdout.write('\nMako bundle (S12)\n');
  {
    eq(BUNDLE_ENTRIES.map((link) => link.label).join(', '),
      'Claude desktop, Codex app, Mako PRs, Project board, Obsidian vault, Hermes docs, Dodaios docs',
      'the bundle holds the S12 links in order');
    for (const link of BUNDLE_ENTRIES) {
      assert(policy.validateEntry({ ...link }).ok, `bundle link ${link.id} passes main's policy`);
    }
    assert(policy.validateConfigObject({ schemaVersion: 1, entries: BUNDLE_ENTRIES.map((l) => ({ ...l })) }).ok,
      'the whole bundle passes main\'s config policy (unique IDs, within the cap)');
    assert(!BUNDLE_ENTRIES.some((link) => /hexona/i.test(link.url)), 'no guessed Hexona URL is bundled');
    eq(policy.MAX_ENTRIES, MAX_ENTRIES, 'renderer and policy share the entry cap');
  }
  {
    const h = harness(); await h.view.load(); h.view.startManage();
    eq(h.view.addBundle(), BUNDLE_ENTRIES.length, 'Add Mako bundle adds every bundle link');
    eq(h.calls.save.length, 0, 'adding the bundle stores nothing before Save');
    assert(await h.view.save(), 'Save persists the bundle');
    eq(h.view.snapshot().entries.length, 2 + BUNDLE_ENTRIES.length, 'seeds plus bundle are visible after Save');
    h.view.startManage();
    eq(h.view.addBundle(), 0, 'adding the bundle again adds nothing');
    assert(h.document.ids.quickLinksStatus.textContent.includes('already'), 'a repeat add says the bundle is there');
    h.view.cancel();
  }
  {
    const h = harness(); await h.view.load(); h.view.startManage();
    h.view.add();
    h.view.updateDraft('ql-random-fixture', { label: 'My PRs', url: BUNDLE_ENTRIES[2].url });
    eq(h.view.addBundle(), BUNDLE_ENTRIES.length - 1, 'a link with the same URL under another ID is not added twice');
  }
  {
    let n = 0;
    const ids = () => `ql-fill-${n += 1}`;
    const filler = harness({ makeId: ids }); await filler.view.load(); filler.view.startManage();
    for (let i = 0; i < 6; i += 1) filler.view.add();
    eq(filler.view.addBundle(), MAX_ENTRIES - 8, 'only the links that fit under the cap are added');
    assert(filler.document.ids.quickLinksStatus.classList.contains('ql-error'), 'a partial add is shown as an error');
    assert(filler.document.ids.quickLinksAddBundle.disabled, 'the bundle button is disabled at the cap');
    assert(filler.logs.join('').includes('operation=add-bundle result=refused reason=too-many-entries'),
      'a partial add is logged with a bounded reason');
  }

  process.stdout.write('\ninert DOM rendering\n');
  {
    const hostile = '<img src=x onerror=alert(1)><script>steal()</script>';
    const h = harness({ api: { list: async () => ({
      ok: true,
      config: { schemaVersion: 1, entries: [{ id: 'ql-hostile', label: hostile, url: 'https://fixture.test.invalid' }] },
    }) } });
    await h.view.load();
    eq(h.document.ids.quickLinksList.children[0].textContent, hostile, 'hostile label survives only as literal text');
    assert(h.document.ids.quickLinksList.children[0].children.length === 0, 'hostile label creates no child element');
  }

  process.stdout.write('\nQuick Links says what is wrong (worker D item 3d)\n');
  {
    const folder = 'C:\\Users\\example\\AppData\\Roaming\\made-up-app';
    const h = harness({ api: { list: async () => ({ ok: false, error: 'invalid-json',
      file: { name: 'quick-links.json', folder } }) } });
    await h.view.load();
    const text = h.document.ids.quickLinksStatus.textContent;
    assert(text.includes('quick-links.json') && text.includes(folder), 'a damaged file is named with its folder');
    assert(text.includes('not valid JSON'), 'the reason is in plain words');
    assert(text.includes('Nothing was changed'), 'it says nothing was changed');
    assert(h.document.ids.quickLinksStatus.classList.contains('ql-error'), 'it is shown as an error');
    assert(!h.logs.join('').includes(folder), 'the folder is not logged');
    h.runTimers();
    assert(h.document.ids.quickLinksStatus.textContent === text, 'an error stays after the timers run');
  }
  {
    const h = harness({ api: { save: async () => ({ ok: false, error: 'url-protocol-not-allowed', index: 1 }) } });
    await h.view.load(); h.view.startManage();
    h.view.updateDraft('ql-seed-b', { label: '<b>Mail</b>', url: 'ftp://mail.test.invalid' });
    assert(!(await h.view.save()), 'the refused save reports failure');
    const node = h.document.ids.quickLinksStatus;
    assert(node.textContent.includes('link 2') && node.textContent.includes('"<b>Mail</b>"'),
      'the refused link is named by number and label');
    eq(node.children.length, 0, 'the label is plain text, not markup');
    assert(node.textContent.includes('only https://'), 'the refusal gives the reason');
    assert(h.view.snapshot().managing, 'the editor stays open with the draft');
    eq(h.view.snapshot().draft[1].url, 'ftp://mail.test.invalid', 'the draft keeps what Blue typed');
  }
  {
    const h = harness({ api: { save: async () => ({ ok: false, error: 'url-empty', index: 0 }) } });
    await h.view.load(); h.view.startManage(); h.view.updateDraft('ql-seed-a', { label: '   ' });
    await h.view.save();
    assert(h.document.ids.quickLinksStatus.textContent.includes('link 1 (with no label)'), 'a link with no label is still named');
  }
  {
    const h = harness();
    await h.view.load(); h.view.startManage();
    assert(await h.view.save(), 'a good save succeeds');
    eq(h.document.ids.quickLinksStatus.textContent, 'Quick Links saved.', 'the saved message shows');
    assert(h.timers.some((timer) => timer.ms >= 2000 && timer.ms <= 6000), 'it is set to clear after a few seconds');
    h.runTimers();
    eq(h.document.ids.quickLinksStatus.textContent, '', '"Quick Links saved." goes away');
    await h.view.openById('ql-seed-a');
    eq(h.document.ids.quickLinksStatus.textContent, 'Opened.', 'the opened message shows');
    h.view.startManage();
    eq(h.document.ids.quickLinksStatus.textContent, 'Edit links, then Save Changes or Cancel.', 'a later message replaces it');
    h.runTimers();
    eq(h.document.ids.quickLinksStatus.textContent, 'Edit links, then Save Changes or Cancel.',
      'an old timer never clears a newer message');
  }

  process.stdout.write('\nreview run 1 follow-ups (worker D item 3d)\n');
  {
    const { REASON_WORDS } = require('./quick-links-view');
    const { ALLOWED_REASONS } = require('../quick-links-ipc');
    for (const key of Object.keys(REASON_WORDS)) assert(ALLOWED_REASONS.has(key), `plain words exist only for a real reason: ${key}`);
  }
  {
    const h = harness({ api: { list: async () => ({ ok: false, error: 'label-too-long', index: 3,
      file: { name: 'quick-links.json', folder: 'D:\\made-up' } }) } });
    await h.view.load();
    assert(h.document.ids.quickLinksStatus.textContent.includes('link 4 in it was refused'), 'a damaged file names the bad link in it');
  }
  {
    const h = harness({ api: { save: async () => ({ ok: false, error: 'url-empty', index: 9 }) } });
    await h.view.load(); h.view.startManage(); await h.view.save();
    eq(h.document.ids.quickLinksStatus.textContent, 'Save refused: the address is empty (url-empty).',
      'an index outside the draft falls back to the general message');
  }
  {
    const h = harness({ api: { save: async () => ({ ok: false, error: 'label-bidi-character', index: 0 }) } });
    await h.view.load(); h.view.startManage(); h.view.updateDraft('ql-seed-a', { label: 'Ma\u202Eil\u0007' });
    await h.view.save();
    assert(h.document.ids.quickLinksStatus.textContent.includes('("Mail")'), 'invisible marks are left out of the quoted label');
  }
  {
    const h = harness();
    await h.view.load(); h.view.startManage();
    const added = h.view.addBundle();
    assert(added > 0, 'the bundle adds links');
    h.runTimers();
    assert(h.document.ids.quickLinksStatus.textContent.startsWith('Added '), '"Added N bundle links" stays: it is an instruction');
    h.view.addBundle();
    eq(h.document.ids.quickLinksStatus.textContent, 'The Mako bundle is already in your links.', 'the repeat message shows');
    h.runTimers();
    eq(h.document.ids.quickLinksStatus.textContent, '', 'the repeat message goes away');
  }
  {
    let answer = { ok: true };
    const h = harness({ api: {
      listPresets: async () => ({ ok: true, presets: [{ id: 'preset-one', label: 'Example preset' }] }),
      openPreset: async () => answer,
    } });
    await h.view.load();
    const [button] = h.document.ids.quickLinksPresets.children;
    const status = h.document.ids.quickLinksPresetsStatus;
    await button.onclick();
    eq(status.textContent, 'Firefox launch requested.', 'a preset launch is reported');
    await button.onclick();
    const live = h.timers.filter((timer) => timer.ms === 4000);
    live[0].fn();
    eq(status.textContent, 'Firefox launch requested.', 'the first click\'s timer does not clear the second click\'s message');
    h.runTimers();
    eq(status.textContent, '', 'the launch message goes away');
    await button.onclick();
    answer = { ok: false, error: 'firefox-not-found' };
    await button.onclick();
    h.runTimers();
    assert(status.textContent.includes('firefox-not-found'), 'a preset refusal stays after the timers run');
  }

  for (const [error, expected] of [
    ['write-failed', "can't be used, because the file could not be written"],
    ['read-failed', "can't be used, because it could not be read"],
    ['existing-config-invalid', "can't be used, because it is damaged, so Save will not write over it"],
  ]) {
    const h = harness({ api: { save: async () => ({ ok: false, error, file: { name: 'quick-links.json', folder: 'D:\\made-up' } }) } });
    await h.view.load(); h.view.startManage(); await h.view.save();
    const text = h.document.ids.quickLinksStatus.textContent;
    assert(text.includes(expected), `${error} says what happened (got ${JSON.stringify(text)})`);
    assert(error === 'existing-config-invalid' || !text.includes('damaged'), `${error} does not call a possibly healthy file damaged`);
  }
  {
    const h = harness({ api: { list: async () => ({ ok: false, error: 'invalid-json', file: { name: 'quick-links.json', folder: 'D:\\made-up' } }) } });
    await h.view.load();
    assert(h.document.ids.quickLinksStatus.textContent.includes('is damaged: it is not valid JSON.'), 'a file that is not JSON is called damaged');
  }

  process.stdout.write('\nthe cursor and Enter in the editor\n');
  {
    let refusal = null;
    let saves = 0;
    let n = 0;
    const h = harness({ makeId: () => `ql-new-${n += 1}`, api: { save: async (text) => { saves += 1; return refusal || { ok: true, config: JSON.parse(text) }; } } });
    const { document } = h;
    const elsewhere = new Element('textarea');
    const rows = () => document.ids.quickLinksRows.children;
    const key = async (node, more) => {
      const event = { key: 'Enter', prevented: false, preventDefault() { this.prevented = true; }, ...more };
      node.onkeydown(event);
      await new Promise((resolve) => setImmediate(resolve));
      return event.prevented;
    };
    await h.view.load(); h.view.startManage();
    h.view.add(); h.view.add();
    assert(document.activeElement === rows()[3].children[0], 'Add puts the cursor in the new link\'s label');
    for (const [at, next] of [[3, 2], [0, 0]]) {
      rows()[at].children[2].focus();
      rows()[at].children[2].click();
      assert(document.activeElement === rows()[next].children[2], `Remove on link ${at + 1} moves to the Remove button in its place`);
    }
    rows()[0].children[0].focus();
    h.view.removeDraft('ql-new-1');
    assert(document.activeElement.tagName === 'INPUT', 'a removal from elsewhere does not take the cursor');
    rows()[0].children[2].focus(); rows()[0].children[2].click();
    assert(rows().length === 0 && document.activeElement === document.ids.quickLinksAdd, 'after the last link the cursor goes to Add');
    h.view.add();
    const [label, url] = rows()[0].children;
    label.input('Mail'); url.input('nope');
    assert(!(await key(label, { key: 'a' })) && saves === 0, 'another key saves nothing');
    assert(!(await key(label, { isComposing: true })) && saves === 0, 'Enter that ends a composed character saves nothing');
    assert((await key(label, { repeat: true })) && saves === 0, 'a held Enter saves nothing more');
    refusal = { ok: false, error: 'url-malformed', index: 0 };
    await key(label);
    assert(saves === 1 && document.activeElement === url && !url.disabled, 'a refused address gets the cursor');
    refusal = { ok: false, error: 'label-invalid', index: 0 };
    await key(url);
    assert(saves === 2 && document.activeElement === label, 'a refused label gets the cursor');
    for (const at of [url, document.ids.quickLinksSave]) {
      at.focus();
      refusal = { ok: false, error: 'write-failed' };
      const saving = h.view.save();
      document.activeElement = document.body; // what a browser does when the field is locked
      await saving;
      assert(document.activeElement === at && h.view.snapshot().draft[0].url === 'nope', 'a file that can\'t be written: the cursor goes back where it was, and the draft stays');
    }
    for (const answer of [{ ok: false, error: 'url-malformed', index: 0 }, { ok: false, error: 'write-failed' }]) {
      refusal = answer;
      const saving = h.view.save();
      document.activeElement = elsewhere;
      await saving;
      assert(document.activeElement === elsewhere, `${answer.error}: a cursor Blue put elsewhere meanwhile stays there`);
    }
    refusal = null;
    saves = 2;
    url.focus();
    await key(url);
    assert(saves === 3 && !h.view.snapshot().managing && document.activeElement === document.ids.quickLinksManage, 'Enter saves, and the cursor goes to Manage');
    h.view.startManage();
    rows()[0].children[0].focus();
    const late = h.view.save();
    document.activeElement = elsewhere;
    await late;
    assert(!h.view.snapshot().managing && document.activeElement === elsewhere, 'a saved list does not take the cursor from elsewhere either');
    h.view.startManage();
    for (const button of [document.ids.quickLinksManage, document.ids.quickLinksAdd, document.ids.quickLinksSave, rows()[0].children[2]]) {
      assert((await key(button, { repeat: true })) && !(await key(button)), 'a held Enter does not press the button the cursor moved to; a new Enter does');
    }
    rows()[0].children[0].focus(); h.view.cancel();
    assert(document.activeElement === document.ids.quickLinksManage, 'Cancel puts the cursor on Manage');
  }

  process.stdout.write(`\nquick-links-view: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  process.stderr.write(`quick-links-view test harness failed: ${error && error.stack}\n`);
  process.exit(1);
});
