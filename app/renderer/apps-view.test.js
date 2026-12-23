'use strict';
// Run: node app/renderer/apps-view.test.js
//
// S96: the Connected apps screen (apps-view.js) and the header's apps tag (pane-header.js), with a
// fake DOM and a fake main. The window sends only the repository to open a pane; labels from main
// reach the DOM only as text.

const { createAppsView, DRIVE_FOLDER_URL } = require('./apps-view');
const H = require('./pane-header');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

class Element {
  constructor(tag, id = '') {
    this.tagName = String(tag).toUpperCase(); this.id = id; this.children = []; this.attributes = {};
    this.className = ''; this._text = ''; this.value = ''; this.disabled = false; this.checked = false; this.type = '';
    this.listeners = {};
  }
  set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set innerHTML(_v) { throw new Error('innerHTML is never used'); }
  setAttribute(n, v) { this.attributes[n] = String(v); }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attributes, n) ? this.attributes[n] : null; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...event }); }
  walk() { return this.children.flatMap((c) => [c, ...c.walk()]); }
  querySelectorAll(sel) {
    if (sel === 'input[type="checkbox"]') return this.walk().filter((e) => e.tagName === 'INPUT' && e.type === 'checkbox');
    return [];
  }
}
function makeDocument() {
  const ids = {};
  for (const [id, tag] of Object.entries({ appsProject: 'div', appsList: 'div', appsDriveLink: 'input', appsPaneOpen: 'button', appsStatus: 'div' })) ids[id] = new Element(tag, id);
  return { ids, getElementById: (id) => ids[id] || null, createElement: (tag) => new Element(tag) };
}
const settle = () => new Promise((r) => setImmediate(r));
const FOLDER = '1AbCdEfGhIjKlMnOpQrStUv';

function harness(over = {}) {
  const document = makeDocument();
  const calls = { get: [], save: [], open: [] };
  const main = {
    choice: { ok: true, state: 'ok', notice: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: true }], driveFolderId: FOLDER },
    saveResult: null,
    openResult: { ok: true, id: 5, apps: ['Google Drive'] },
  };
  let repo = 'C:\\Projects\\shop';
  const view = createAppsView({
    document,
    api: {
      get: async (r) => { calls.get.push(r); return main.choice; },
      save: async (req) => { calls.save.push(req); return main.saveResult || { ok: true, apps: main.choice.apps.map((a) => ({ ...a, ticked: req.apps.includes(a.id) })), driveFolderId: req.driveFolderLink ? FOLDER : null }; },
    },
    getRepo: () => repo,
    openPane: async (r) => { calls.open.push(r); return main.openResult; },
    log: () => {},
    ...over,
  });
  // index.html starts the controls disabled.
  document.ids.appsPaneOpen.disabled = true; document.ids.appsDriveLink.disabled = true;
  view.mount();
  return { view, document, calls, main, setRepo: (r) => { repo = r; } };
}

(async () => {
  {
    const t = harness();
    assert(t.document.ids.appsPaneOpen.disabled && t.document.ids.appsDriveLink.disabled, 'mount: the controls stay off until the choice is read');
    {
      // Boot can mount after the first refresh: the controls stay on.
      const lateDoc = makeDocument();
      lateDoc.ids.appsPaneOpen.disabled = true;
      const late = createAppsView({ document: lateDoc, api: { get: async () => ({ ok: true, state: 'none', apps: [], driveFolderId: null }), save: async () => ({ ok: true, apps: [] }) },
        getRepo: () => 'C:\\Projects\\shop', openPane: async () => ({ ok: true }), log: () => {} });
      await late.refresh();
      late.mount();
      assert(!lateDoc.ids.appsPaneOpen.disabled, 'mount: a mount after the first refresh leaves the controls on');
    }
    await t.view.refresh();
    const boxes = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]');
    assert(boxes.length === 1 && boxes[0].checked && boxes[0].getAttribute('data-app') === 'google-drive', 'refresh: one tick box per known app, ticked as saved');
    assert(t.document.ids.appsList.textContent === 'Google Drive', 'refresh: the app\'s name');
    assert(t.document.ids.appsDriveLink.value === DRIVE_FOLDER_URL + FOLDER, 'refresh: the saved folder as a link');
    assert(t.document.ids.appsProject.textContent === 'For shop' && !t.document.ids.appsPaneOpen.disabled, 'refresh: names the selected project and enables the button');

    // Open: the window sends the repository only.
    t.document.ids.appsPaneOpen.fire('click');
    await settle(); await settle();
    assert(t.calls.open.length === 1 && t.calls.open[0] === 'C:\\Projects\\shop' && t.calls.save.length === 0, 'open: only the repository goes to main, and an unchanged link is not saved again');
    assert(/Apps pane open/.test(t.document.ids.appsStatus.textContent) && /ok/.test(t.document.ids.appsStatus.className), 'open: the status says the pane is open');

    // An edited link is saved first, then the pane opens.
    t.document.ids.appsDriveLink.value = `https://drive.google.com/drive/folders/${FOLDER}x`;
    t.document.ids.appsPaneOpen.fire('click');
    await settle(); await settle(); await settle();
    assert(t.calls.save.length === 1 && t.calls.open.length === 2, 'open: an edited link is saved, then the pane opens');

    // A refusal from main is shown in plain words.
    t.main.openResult = { ok: false, error: 'Claude Code 2.1.300 is older than 2.1.352. Update Claude Code to open the apps pane.' };
    t.document.ids.appsPaneOpen.fire('click');
    await settle(); await settle();
    assert(/older than 2\.1\.352/.test(t.document.ids.appsStatus.textContent) && /error/.test(t.document.ids.appsStatus.className), 'open: main\'s refusal is shown');

    // Unticking saves.
    boxes[0].checked = false;
    boxes[0].fire('change');
    await settle(); await settle();
    assert(t.calls.save.at(-1).apps.length === 0 && /Apps are off/.test(t.document.ids.appsStatus.textContent), 'tick: unticking saves apps off');
    // Enter in the link saves.
    t.document.ids.appsDriveLink.value = FOLDER;
    t.document.ids.appsDriveLink.fire('keydown', { key: 'Enter' });
    await settle(); await settle();
    assert(t.calls.save.at(-1).driveFolderLink === FOLDER, 'link: Enter saves it');
    // While a save runs, every control is disabled, so a second change can't be made and dropped
    // (Codex's P2 on PR #750); they come back once main answers.
    {
      let finish;
      const slow = harness({ api: { get: async () => t.main.choice, save: () => new Promise((r) => { finish = r; }) } });
      await slow.view.refresh();
      const slowBoxes = slow.document.ids.appsList.querySelectorAll('input[type="checkbox"]');
      slowBoxes[0].checked = false;
      slowBoxes[0].fire('change');
      await settle();
      assert(slowBoxes[0].disabled && slow.document.ids.appsDriveLink.disabled && slow.document.ids.appsPaneOpen.disabled,
        'save: the boxes, the link and the button are disabled while a save runs');
      finish({ ok: true, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: FOLDER });
      await settle(); await settle();
      assert(!slowBoxes[0].disabled && !slow.document.ids.appsDriveLink.disabled && !slow.document.ids.appsPaneOpen.disabled,
        'save: the controls come back once main answers');
    }
    // A save still waiting for project A when project B is selected never touches B's screen
    // (Codex's P2 on 8d7e8ee2: B's folder link turned into A's, and B's next save sent A's folder).
    {
      const B_FOLDER = '1ZyXwVuTsRqPoNmLkJiHgFe';
      let finish;
      const choices = {
        'C:\\Projects\\shop': { ok: true, state: 'ok', apps: [{ id: 'google-drive', label: 'Google Drive', ticked: true }], driveFolderId: FOLDER },
        'C:\\Projects\\other': { ok: true, state: 'ok', apps: [{ id: 'google-drive', label: 'Google Drive', ticked: true }], driveFolderId: B_FOLDER },
      };
      const sent = [];
      const two = harness({ api: {
        get: async (r) => choices[r],
        save: (req) => { sent.push(req); if (sent.length === 1) return new Promise((r) => { finish = r; }); return Promise.resolve({ ok: true, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: req.apps.length > 0 }], driveFolderId: B_FOLDER }); },
      } });
      await two.view.refresh();
      const boxA = two.document.ids.appsList.querySelectorAll('input[type="checkbox"]')[0];
      boxA.checked = false;
      boxA.fire('change');
      await settle();
      two.setRepo('C:\\Projects\\other');
      await two.view.refresh(); await settle();
      const boxB = two.document.ids.appsList.querySelectorAll('input[type="checkbox"]')[0];
      assert(!boxB.disabled && two.document.ids.appsDriveLink.value.endsWith(B_FOLDER), 'project change: B gets its own controls and folder while A\'s save waits');
      finish({ ok: true, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: FOLDER });
      await settle(); await settle();
      assert(two.document.ids.appsDriveLink.value.endsWith(B_FOLDER) && !/Saved/.test(two.document.ids.appsStatus.textContent),
        'project change: A\'s late answer leaves B\'s folder link and status alone');
      boxB.checked = false;
      boxB.fire('change');
      await settle(); await settle();
      assert(sent.length === 2 && sent[1].repo === 'C:\\Projects\\other' && sent[1].driveFolderLink.endsWith(B_FOLDER),
        'project change: B\'s next save sends B\'s own folder');
    }
    // A refused save says why and reads the choice again.
    t.main.saveResult = { ok: false, error: 'Only your own click in Mako changes which apps a project may use.' };
    const before = t.calls.get.length;
    boxes[0].fire('change');
    await settle(); await settle(); await settle();
    assert(t.calls.get.length === before + 1, 'save: a refusal reloads the saved choice');
    assert(/Only your own click/.test(t.document.ids.appsStatus.textContent) && /error/.test(t.document.ids.appsStatus.className),
      'save: the refusal is still shown after the reload');
  }
  {
    const t = harness();
    t.main.choice = { ok: true, state: 'damaged', notice: 'The saved apps choice for this project is damaged.', apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: null };
    await t.view.refresh();
    assert(/damaged/.test(t.document.ids.appsStatus.textContent) && /warn/.test(t.document.ids.appsStatus.className), 'refresh: a damaged choice says so');
    t.main.choice = { ok: false, error: 'The apps pane opens only for the project selected in Mako.' };
    await t.view.refresh();
    assert(t.document.ids.appsPaneOpen.disabled && /selected in Mako/.test(t.document.ids.appsStatus.textContent), 'refresh: a refused read disables the button');
    t.setRepo('');
    await t.view.refresh();
    assert(t.document.ids.appsPaneOpen.disabled && t.document.ids.appsProject.textContent === 'Select a project first.', 'refresh: no project, no button');
  }
  {
    // Labels from main are text, never markup; an odd id is dropped.
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', apps: [{ id: 'google-drive', label: '<img src=x onerror=alert(1)>', ticked: false }, { id: 'Bad Id', label: 'x', ticked: true }], driveFolderId: null };
    await t.view.refresh();
    const boxes = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]');
    assert(boxes.length === 1 && t.document.ids.appsList.textContent === '<img src=x onerror=alert(1)>', 'render: labels are plain text; a malformed id is skipped');
  }

  // ---- the header tag -----------------------------------------------------------------------------
  {
    const off = H.describeAppsTag({});
    assert(off.text === 'apps off' && /apps-off/.test(off.cls), 'header: every ordinary pane says "apps off"');
    const starting = H.describeAppsTag({ appsPane: true });
    assert(starting.text === 'apps: starting' && /apps-on/.test(starting.cls), 'header: an apps pane says it is starting');
    const on = H.describeAppsTag({ appsPane: true, apps: ['Google Drive'] });
    assert(on.text === 'apps: Google Drive', 'header: an apps pane names its apps');
    assert(H.describeAppsTag({ appsPane: 'true', apps: ['Google Drive'] }).text === 'apps off', 'header: only a strict apps pane shows apps on');
    const tag = new Element('span'); tag.className = 'pane-tag apps-tag apps-on'; tag.textContent = 'apps: starting';
    const head = { querySelector: (sel) => (sel === '.apps-tag' ? tag : null) };
    assert(H.markApps(head, ['Google Drive']) && tag.textContent === 'apps: Google Drive' && /apps-on/.test(tag.className), 'header: main\'s answer names the apps');
    assert(H.markApps(head, []) && tag.textContent === 'apps off' && /apps-off/.test(tag.className), 'header: no apps from main reads "apps off"');
    assert(H.markApps(head, ['a\u001b[31mb']) && tag.textContent === 'apps: a [31mb', 'header: control characters never reach the tag');
  }

  process.stdout.write(`\napps-view: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  failed += 1;
  process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
  process.stdout.write(`\napps-view: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
});
