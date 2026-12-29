'use strict';
// Run: node app/renderer/apps-view.test.js
//
// S96: the Connected apps screen (apps-view.js) and the header's apps tag (pane-header.js), with a
// fake DOM and a fake main. The window sends only the repository to open a pane; labels from main
// reach the DOM only as text.

const { createAppsView, APPS_OFF, DRIVE_FOLDER_URL, CONNECTORS_URL, NEXT_LINK, NO_PANE, PANE_CLOSED, PANE_RUNNING } = require('./apps-view');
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
  for (const [id, tag] of Object.entries({ appsProject: 'div', appsList: 'div', appsDriveLink: 'input', appsPaneOpen: 'button', appsStatus: 'div', appsConnectorsLink: 'button', appsDriveFolder: 'div' })) ids[id] = new Element(tag, id);
  ids.appsDriveFolder.hidden = true; // index.html starts it hidden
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
    t.main.openResult = { ok: false, error: 'Claude Code 2.1.300 is older than 2.1.357. Update Claude Code to open the apps pane.' };
    t.document.ids.appsPaneOpen.fire('click');
    await settle(); await settle();
    assert(/older than 2\.1\.357/.test(t.document.ids.appsStatus.textContent) && /error/.test(t.document.ids.appsStatus.className), 'open: main\'s refusal is shown');

    // Unticking saves.
    boxes[0].checked = false;
    boxes[0].fire('change');
    await settle(); await settle();
    assert(t.calls.save.at(-1).apps.length === 0 && /Apps are off/.test(t.document.ids.appsStatus.textContent), 'tick: unticking saves apps off');
    // Enter in the link saves. The field shows only while Google Drive is ticked, so tick it again
    // first (with Drive unticked the saved link is sent, never the hidden field's text).
    boxes[0].checked = true;
    boxes[0].fire('change');
    await settle(); await settle();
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
    // Worker F item 2: a wrong Drive link is refused, and Blue's ticks and the link he typed stay on
    // screen to correct; the saved choice in main is not changed.
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', notice: null, driveFolderId: null,
      apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }, { id: 'canva', label: 'Canva', ticked: false }] };
    await t.view.refresh();
    const list = t.document.ids.appsList;
    const box = (id) => list.querySelectorAll('input[type="checkbox"]').find((b) => b.getAttribute('data-app') === id);
    box('google-drive').checked = true; box('canva').checked = true;
    t.document.ids.appsDriveLink.value = 'https://example.com/not-a-drive-folder';
    t.main.saveResult = { ok: false, error: 'That is not a Google Drive folder link.', field: 'driveFolderLink' };
    box('canva').fire('change');
    await settle(); await settle(); await settle();
    assert(t.calls.save.length === 1 && t.calls.save[0].driveFolderLink === 'https://example.com/not-a-drive-folder', 'wrong link: the save sent what Blue typed');
    assert(box('google-drive').checked && box('canva').checked, 'wrong link: both ticks stay after the refusal (they were wiped before)');
    assert(t.document.ids.appsDriveLink.value === 'https://example.com/not-a-drive-folder', 'wrong link: the typed link stays to correct');
    assert(/not a Google Drive folder link/.test(t.document.ids.appsStatus.textContent) && /error/.test(t.document.ids.appsStatus.className), 'wrong link: the refusal is shown');
    assert(!t.document.ids.appsPaneOpen.disabled, 'wrong link: the controls are usable again');
  }
  {
    // A refusal that isn't about the link (a click that wasn't Blue's) shows the saved choice again:
    // the screen never keeps a tick main didn't save (the E2E's step 2 on Windows).
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', notice: null, driveFolderId: null,
      apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }, { id: 'canva', label: 'Canva', ticked: false }] };
    await t.view.refresh();
    const box = (id) => t.document.ids.appsList.querySelectorAll('input[type="checkbox"]').find((b) => b.getAttribute('data-app') === id);
    box('canva').checked = true;
    t.document.ids.appsDriveLink.value = `https://drive.google.com/drive/folders/${FOLDER}`;
    t.main.saveResult = { ok: false, error: 'Only your own click in Mako changes which apps a project may use.' };
    box('canva').fire('change');
    await settle(); await settle(); await settle();
    assert(!box('canva').checked && !box('google-drive').checked && t.document.ids.appsDriveLink.value === '',
      'not the link: a refused tick is undone and the link shows the saved one');
    assert(/Only your own click/.test(t.document.ids.appsStatus.textContent), 'not the link: the refusal is shown');
  }
  {
    // A wrong link refused, and the reload after it fails: its own "could not read" error stays, and
    // nothing is put back on boxes that were never redrawn.
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', notice: null, driveFolderId: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }] };
    await t.view.refresh();
    const box = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]')[0];
    box.checked = true;
    t.document.ids.appsDriveLink.value = 'https://example.com/x';
    t.main.saveResult = { ok: false, error: 'That is not a Google Drive folder link.', field: 'driveFolderLink' };
    t.main.choice = { ok: false, error: 'Mako could not read the saved choice.' };
    box.fire('change');
    await settle(); await settle(); await settle();
    assert(/could not read the saved choice/.test(t.document.ids.appsStatus.textContent), 'wrong link, failed reload: the reload\'s own error stays');
    assert(t.document.ids.appsPaneOpen.disabled, 'wrong link, failed reload: the controls stay off');
  }
  {
    // A wrong link refused, and another project selected while the reload waits: project B's boxes
    // and link never get project A's ticks or typed link.
    let hold = null;
    const B = { ok: true, state: 'ok', notice: null, driveFolderId: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }] };
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', notice: null, driveFolderId: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }] };
    await t.view.refresh();
    const boxA = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]')[0];
    boxA.checked = true;
    t.document.ids.appsDriveLink.value = 'https://example.com/a-typed-link';
    t.main.saveResult = { ok: false, error: 'That is not a Google Drive folder link.', field: 'driveFolderLink' };
    // The reload after the refusal is held; the screen switches to B (its own reload) meanwhile.
    t.main.choice = new Promise((r) => { hold = r; });
    boxA.fire('change');
    await settle(); await settle();
    t.setRepo('C:\\Projects\\other');
    t.main.choice = { ...B, apps: B.apps.map((a) => ({ ...a })) };
    await t.view.refresh(); await settle();
    hold({ ok: true, state: 'ok', notice: null, driveFolderId: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }] });
    await settle(); await settle(); await settle();
    const boxB = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]')[0];
    assert(boxB && boxB !== boxA && !boxB.checked && t.document.ids.appsDriveLink.value === '', 'project change: B never gets A\'s ticks or typed link');
    assert(!/not a Google Drive folder link/.test(t.document.ids.appsStatus.textContent), 'project change: A\'s refusal is not shown on B\'s screen');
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

  // ---- Blue's first use, in his order (2026-12-22): tick first, then paste, then Open -------------
  {
    const t = harness();
    t.main.choice = { ok: true, state: 'none', notice: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: null };
    await t.view.refresh();
    assert(/Any order works/.test(t.document.ids.appsStatus.textContent), 'first use: a new project says the steps work in any order');
    const [box] = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]');
    box.checked = true; box.fire('change');
    await settle(); await settle();
    assert(box.checked && t.calls.save.length === 0, 'first use: ticking Google Drive before the link keeps the tick and sends nothing yet');
    assert(/^Next: paste the link/.test(t.document.ids.appsStatus.textContent) && !/error/.test(t.document.ids.appsStatus.className),
      'first use: the screen says the next step, not a red refusal');
    t.document.ids.appsPaneOpen.fire('click');
    await settle(); await settle();
    assert(t.calls.open.length === 0 && t.calls.save.length === 0 && /^Next: paste the link/.test(t.document.ids.appsStatus.textContent),
      'first use: Open before the link says the next step and opens nothing');
    t.document.ids.appsDriveLink.value = `https://drive.google.com/drive/folders/${FOLDER}`; // pasted, no Enter
    t.document.ids.appsPaneOpen.fire('click');
    for (let i = 0; i < 5; i += 1) await settle();
    assert(t.calls.save.length === 1 && t.calls.save[0].apps.join() === 'google-drive' && t.calls.save[0].driveFolderLink.endsWith(FOLDER),
      'first use: Open saves the tick and the pasted link together');
    assert(t.calls.open.length === 1 && /Apps pane open/.test(t.document.ids.appsStatus.textContent), 'first use: then the pane opens');
  }
  // The other order: paste first, then tick, then Open.
  {
    const t = harness();
    t.main.choice = { ok: true, state: 'none', notice: null, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: null };
    await t.view.refresh();
    t.document.ids.appsDriveLink.value = `https://drive.google.com/drive/folders/${FOLDER}`;
    const [box] = t.document.ids.appsList.querySelectorAll('input[type="checkbox"]');
    box.checked = true; box.fire('change');
    for (let i = 0; i < 4; i += 1) await settle();
    assert(t.calls.save.length === 1 && t.calls.save[0].apps.join() === 'google-drive', 'other order: paste then tick saves both');
    t.document.ids.appsPaneOpen.fire('click');
    for (let i = 0; i < 4; i += 1) await settle();
    assert(t.calls.open.length === 1 && t.calls.save.length === 1, 'other order: Open opens without saving again');
  }
  // The screen's two lines about the Google account (index.html).
  {
    const html = require('fs').readFileSync(require('path').join(__dirname, 'index.html'), 'utf8');
    assert(/id="appsDriveFirst"[^>]*>First link each app you tick in your Claude account: <button id="appsConnectorsLink"[^>]*>claude\.ai\/customize\/connectors<\/button>/.test(html),
      'screen: says each ticked app must be linked in Claude first, with the address as a link');
    // Below the Agents block (Mako main's test, 2026-12-23), so "+ New" stays where it was.
    assert(html.indexOf('id="newAgent"') !== -1 && html.indexOf('id="appsTitle"') > html.indexOf('id="agentList"')
      && html.indexOf('id="quickLinksTitle"') < html.indexOf('id="newAgent"'), 'screen: Connected apps sits below the Agents block');
    assert(/id="appsDriveAccount"[^>]*>Link the agents' own Google and Canva accounts there, not yours: the pane can read everything in a linked account\.</.test(html),
      'screen: says to link the agents\' own Google and Canva accounts (D-180), because the pane can read everything in them');
    assert(!/Blue's own Canva|your own Canva/.test(html), 'screen: never sends designs to Blue\'s own Canva');
    assert(/<div id="appsDriveFolder"[^>]*\bhidden\b[^>]*>\s*<label class="apps-folder" for="appsDriveLink">[^<]*<\/label>\s*<input id="appsDriveLink"[^>]*>\s*<\/div>/.test(html),
      'screen: the Drive folder label and link sit in one box that starts hidden');
    const shown = ['appsDriveFirst', 'appsDriveAccount', 'appsProject'].map((id) => {
      const m = new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html);
      return m ? m[1] : '';
    });
    assert(shown.every((t) => !/checks|verif/i.test(t)), 'screen: never says Mako checks which account is linked');
  }

  // ---- the Drive folder field only while Google Drive is ticked (worker E's queue, 2026-12-24) ----
  {
    const t = harness();
    await t.view.refresh();
    assert(t.document.ids.appsDriveFolder.hidden === false, 'drive folder: shown when Google Drive is ticked');
    const box = t.document.ids.appsList.walk().find((e) => e.type === 'checkbox');
    box.checked = false; box.fire('change');
    await settle(); await settle();
    assert(t.document.ids.appsDriveFolder.hidden === true, 'drive folder: hidden once Google Drive is unticked');
    assert(t.document.ids.appsStatus.textContent === 'Saved. Apps are off for this project.', 'drive folder: unticking still saves');
    box.checked = true; box.fire('change');
    await settle(); await settle();
    assert(t.document.ids.appsDriveFolder.hidden === false, 'drive folder: shown again when Google Drive is ticked again');
    assert(t.calls.save.length === 2 && t.calls.save[0].driveFolderLink === `${DRIVE_FOLDER_URL}${FOLDER}`,
      'drive folder: the untick save sends the saved link, so it is kept');
    assert(t.document.ids.appsDriveLink.value === `${DRIVE_FOLDER_URL}${FOLDER}`, 'drive folder: the saved link comes back when Google Drive is ticked again');
  }
  {
    // Review run 1 on PR #926: a wrong link left in the field, then Drive unticked and Canva ticked,
    // never refuses the save for a field Blue can't see; the saved link is sent instead.
    const t = harness();
    t.main.choice = { ok: true, state: 'ok', notice: null, driveFolderId: FOLDER,
      apps: [{ id: 'google-drive', label: 'Google Drive', ticked: true }, { id: 'canva', label: 'Canva', ticked: false }] };
    await t.view.refresh();
    t.document.ids.appsDriveLink.value = 'not a folder link';
    const drive = t.document.ids.appsList.walk().find((e) => e.type === 'checkbox' && e.getAttribute('data-app') === 'google-drive');
    drive.checked = false; drive.fire('change');
    await settle(); await settle();
    const canva = t.document.ids.appsList.walk().find((e) => e.type === 'checkbox' && e.getAttribute('data-app') === 'canva');
    canva.checked = true; canva.fire('change');
    await settle(); await settle();
    assert(t.calls.save.length === 2 && t.calls.save.every((req) => req.driveFolderLink === `${DRIVE_FOLDER_URL}${FOLDER}`),
      'hidden link: with Drive unticked every save sends the saved link, never the hidden field\'s text');
    assert(t.calls.save[1].apps.join() === 'canva' && !/link|folder/i.test(t.document.ids.appsStatus.textContent) && t.document.ids.appsStatus.className !== 'error',
      'hidden link: the Canva tick is saved with no refusal about the hidden field');
    assert(t.document.ids.appsDriveLink.value === `${DRIVE_FOLDER_URL}${FOLDER}`, 'hidden link: the field holds the saved link again');
  }
  {
    // Canva alone: no Drive link is asked for, the tick saves at once and the pane opens.
    const t = harness();
    t.main.choice = { ok: true, state: 'none', notice: null, driveFolderId: null,
      apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }, { id: 'canva', label: 'Canva', ticked: false }] };
    await t.view.refresh();
    assert(t.document.ids.appsDriveFolder.hidden === true, 'canva only: with nothing ticked the Drive folder is hidden');
    assert(t.document.ids.appsStatus.textContent === APPS_OFF && !/paste/i.test(APPS_OFF) && /Google Drive also asks/.test(APPS_OFF),
      'canva only: apps off asks for a Drive link only for Google Drive');
    const canva = t.document.ids.appsList.walk().find((e) => e.type === 'checkbox' && e.getAttribute('data-app') === 'canva');
    canva.checked = true; canva.fire('change');
    await settle(); await settle();
    assert(t.calls.save.length === 1 && t.calls.save[0].apps.join() === 'canva', 'canva only: ticking Canva saves at once, with no link');
    assert(t.document.ids.appsStatus.textContent !== NEXT_LINK && !/Drive/.test(t.document.ids.appsStatus.textContent),
      'canva only: the screen never asks for the Drive folder');
    assert(t.document.ids.appsDriveFolder.hidden === true, 'canva only: the Drive folder stays hidden');
    t.main.openResult = { ok: true, id: 'pty70', apps: ['Canva'] };
    await t.view.open();
    assert(t.calls.open.length === 1 && t.calls.save.length === 1 && /Apps pane open/.test(t.document.ids.appsStatus.textContent),
      'canva only: Open apps pane opens with no Drive link');
    const drive = t.document.ids.appsList.walk().find((e) => e.type === 'checkbox' && e.getAttribute('data-app') === 'google-drive');
    drive.checked = true; drive.fire('change');
    await settle();
    assert(t.document.ids.appsDriveFolder.hidden === false && t.document.ids.appsStatus.textContent === NEXT_LINK && t.calls.save.length === 1,
      'canva then drive: ticking Google Drive shows the folder field and asks for its link, sending nothing');
  }

  // ---- off means off, and the screen says whether a pane is open (Mako main's test, 2026-12-23) ----
  {
    const closedCalls = [];
    const t = harness({ closePanes: (ids) => closedCalls.push(ids) });
    await t.view.refresh();
    assert(t.document.ids.appsStatus.textContent === NO_PANE, 'screen: a ticked app with no apps pane open says no pane has it (after a restart too)');
    t.main.openResult = { ok: true, id: 'pty5', apps: ['Google Drive'] };
    await t.view.open();
    assert(/Apps pane open/.test(t.document.ids.appsStatus.textContent), 'screen: an open pane says so');
    await t.view.refresh();
    assert(/Apps pane open/.test(t.document.ids.appsStatus.textContent), 'screen: a refresh with the pane still open keeps saying so');
    t.main.saveResult = { ok: true, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: false }], driveFolderId: null, closedPanes: ['pty5'] };
    t.document.ids.appsList.walk().find((e) => e.type === 'checkbox').checked = false;
    await t.view.save();
    assert(closedCalls.length === 1 && closedCalls[0].join() === 'pty5', 'off: the tiles of the panes main closed are closed');
    assert(t.document.ids.appsStatus.textContent === 'Saved. Apps are off for this project, and its open apps pane was closed.',
      'off: unticking the last app says the open pane was closed');
    assert(!t.view.paneClosed('pty5'), 'off: a pane main closed is no longer counted as open');
  }
  {
    const t = harness();
    await t.view.refresh();
    t.main.openResult = { ok: true, id: 'pty6', apps: ['Google Drive'] };
    await t.view.open();
    assert(t.view.paneClosed('pty6') && t.document.ids.appsStatus.textContent === `${PANE_CLOSED} ${NO_PANE}`,
      'screen: closing the last apps pane says its apps are off, never "Apps pane open"');
    assert(!t.view.paneClosed('pty6') && !t.view.paneClosed('pty99'), 'screen: a pane closed twice, or never an apps pane, changes nothing');
  }
  {
    // Review run 9's lows: a reloaded window has lost the tile of a pane main still runs, and a
    // link-only save with a pane open says the open pane keeps what it started with.
    const t = harness();
    t.main.choice = { ...t.main.choice, paneOpen: true };
    await t.view.refresh();
    assert(t.document.ids.appsStatus.textContent === PANE_RUNNING, 'screen: after a reload, a pane main still runs is named, never "no apps pane is open"');
    t.main.choice = { ...t.main.choice, paneOpen: false };
    t.main.openResult = { ok: true, id: 'pty7', apps: ['Google Drive'] };
    await t.view.open();
    t.main.saveResult = { ok: true, apps: [{ id: 'google-drive', label: 'Google Drive', ticked: true }], driveFolderId: 'ZyXwVuTsRqPoNmLkJiHg', closedPanes: [] };
    t.document.ids.appsDriveLink.value = `${DRIVE_FOLDER_URL}ZyXwVuTsRqPoNmLkJiHg`;
    await t.view.save();
    assert(t.document.ids.appsStatus.textContent === 'Saved. The open apps pane keeps the apps and Drive folder it started with; open a new one to use the change.',
      'screen: a save that changes only the folder link, with a pane open, says the pane keeps the folder it started with');
  }
  {
    const opened = [];
    const t = harness({ openLink: async (url) => { opened.push(url); return { ok: true }; } });
    t.document.ids.appsConnectorsLink.fire('click');
    await settle();
    assert(opened.length === 1 && opened[0] === CONNECTORS_URL && CONNECTORS_URL === 'https://claude.ai/customize/connectors', 'screen: the connectors address opens in the browser on a click');
    const bad = harness({ openLink: async () => ({ ok: false }) });
    bad.document.ids.appsConnectorsLink.fire('click');
    await settle(); await settle();
    assert(/couldn't open the link/.test(bad.document.ids.appsStatus.textContent), 'screen: a link that won\'t open says so');
  }

  // ---- the header tag -----------------------------------------------------------------------------
  {
    const off = H.describeAppsTag({ startsClaude: true });
    assert(off.text === 'apps off' && /apps-off/.test(off.cls), 'header: a pane that starts Claude Code says "apps off"');
    // Blue's first use, 2026-12-22: Codex panes said "apps off", though Mako turns nothing off there.
    assert(H.describeAppsTag({}) === null && H.describeAppsTag({ startsClaude: 'yes' }) === null, 'header: a pane that starts no Claude Code gets no apps tag');
    const sc = H.startsClaude;
    assert(sc({ cli: 'claude' }) && sc({ role: 'builder', cli: 'claude' }) && sc({ role: 'video-scout', claudeVideoScout: true }),
      'header: a bare Claude pane, a role and the Claude Video Scout start Claude Code');
    assert(!sc({ cli: 'codex' }) && !sc({ cli: 'gemini' }) && !sc({ cli: null }) && !sc({}) && !sc({ role: 'video-scout', videoScout: true }),
      'header: Codex, Gemini, a shell and the Gemini Video Scout do not (no "apps off" there)');
    {
      const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
      assert(/startsClaude: window\.ccPaneHeader\.startsClaude\(\{ cli, role, videoScout: opts\.videoScout === true, claudeVideoScout: !!claudeVideoScout \}\)/.test(appSrc)
        && /\.\.\.\(appsTag \? \[appsTag\] : \[\]\)/.test(appSrc), 'header: app.js asks startsClaude and mounts no tag when there is none');
    }
    const starting = H.describeAppsTag({ appsPane: true });
    assert(starting.text === 'apps: starting' && /apps-on/.test(starting.cls), 'header: an apps pane says it is starting');
    const on = H.describeAppsTag({ appsPane: true, apps: ['Google Drive'] });
    assert(on.text === 'apps: Google Drive (if linked)', 'header: an apps pane names its apps');
    assert(H.describeAppsTag({ appsPane: 'true', apps: ['Google Drive'], startsClaude: true }).text === 'apps off', 'header: only a strict apps pane shows apps on');
    const tag = new Element('span'); tag.className = 'pane-tag apps-tag apps-on'; tag.textContent = 'apps: starting';
    const head = { querySelector: (sel) => (sel === '.apps-tag' ? tag : null) };
    assert(H.markApps(head, ['Google Drive']) && tag.textContent === 'apps: Google Drive (if linked)' && /apps-on/.test(tag.className), 'header: main\'s answer names the apps');
    assert(H.markApps(head, []) && tag.textContent === 'apps off' && /apps-off/.test(tag.className), 'header: no apps from main reads "apps off"');
    assert(H.markApps(head, ['a\u001b[31mb']) && tag.textContent === 'apps: a [31mb (if linked)', 'header: control characters never reach the tag');
    // Worker F item 2: an ended apps pane no longer says its apps are linked.
    H.markApps(head, ['Google Drive']);
    assert(H.markAppsEnded(head) && tag.textContent === 'apps off (pane ended)' && /apps-off/.test(tag.className) && !/apps-on/.test(tag.className)
      && /has ended/.test(tag.getAttribute('title')), 'header: an ended apps pane says its apps are off');
    assert(!H.markAppsEnded({ querySelector: () => null }) && !H.markAppsEnded(null), 'header: a pane with no apps tag is left alone');
    {
      const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
      assert(/const wasApps = appsView\.paneClosed\(id\);[^\r\n]*\r?\n    const t = terms\.get\(id\);\r?\n[^\r\n]*\r?\n    if \(wasApps && t && !closed && window\.ccPaneHeader\) window\.ccPaneHeader\.markAppsEnded\(t\.pane\.querySelector\('\.term-head'\)\);/.test(appSrc),
        'wiring: a pane that exits on its own marks its apps tag ended (a pane being closed is left alone)');
    }
  }

  process.stdout.write(`\napps-view: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  failed += 1;
  process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
  process.stdout.write(`\napps-view: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
});
