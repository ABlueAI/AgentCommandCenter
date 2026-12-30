'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createLibraryIpc } = require('../library-ipc');

const { runAsyncSuite } = require('../test-helpers/run-async-suite');
const appSource = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const noop = () => {};
const cases = [];
const test = (name, run) => cases.push({ name, run });

class Element {
  constructor(document) {
    this.ownerDocument = document;
    this.children = [];
    this.classes = new Set();
    this.listeners = {};
    this.dataset = {};
    this.value = '';
    this.scrollTop = 0;
    this.clientHeight = 10;
    this.writes = 0;
    // S73: the agent list sets its row cap as a CSS custom property.
    this.style = { props: {}, setProperty: (name, value) => { this.style.props[name] = value; } };
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (...names) => names.forEach((name) => this.classes.delete(name)),
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
      contains: (name) => this.classes.has(name),
    };
  }
  set className(value) { this.classes = new Set(value.split(' ')); }
  setAttribute(name, value) { if (name === 'data-act') this.dataset.act = value; (this.attrs ||= {})[name] = value; }
  getAttribute(name) { return this.attrs && name in this.attrs ? this.attrs[name] : null; }
  removeAttribute(name) { if (this.attrs) delete this.attrs[name]; }
  set innerHTML(value) { this.textContent = value; }
  set textContent(value) {
    this.children = [];
    this.firstChild = value ? { data: value } : null;
    this.writes++;
  }
  get textContent() { return this.firstChild?.data ?? this.children.map((child) => child.textContent).join(''); }
  get scrollHeight() { return this.textContent.split('\n').length; }
  appendChild(child) { this.children.push(child); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  removeEventListener() {}
  querySelectorAll(selector) {
    const matches = (child) => selector === '[data-act]'
      ? !!child.dataset.act : child.classes.has(selector.slice(1));
    return this.children.flatMap((child) => [
      ...(matches(child) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  focus() { this.ownerDocument.activeElement = this; }
}

class Terminal {
  // xterm keeps its options on `term.options`; main's paste policy (#334) sets one there.
  constructor(options = {}) { this.options = { ...options }; }
  selection = '';
  writes = [];
  // xterm's parser: main's OSC 52 clipboard refusal (#334) registers a handler on it.
  parser = { registerOscHandler: (ident, handler) => { this.oscHandlers = { ...this.oscHandlers, [ident]: handler }; return { dispose: noop }; } };
  buffer = { active: {
    length: 1,
    getLine: () => ({ isWrapped: false, translateToString: () => 'current buffer output' }),
  } };

  loadAddon() {}
  open() {}
  onData() {}
  // #510: xterm's key event, which the pane subscribes to. The custom key handler below is stored on
  // the instance as `onKey` too, which shadows this once it is attached (the tests call that one).
  onKey() { return { dispose: noop }; }
  onResize() {}
  write(data) { this.writes.push(data); }
  // xterm's marker on the cursor's line: S18's brain tab places one when a pane goes back to working.
  registerMarker() { return { line: 0, isDisposed: false, dispose: noop }; }
  onSelectionChange(handler) { this.onSelect = handler; return { dispose: noop }; }
  attachCustomKeyEventHandler(handler) { this.onKey = handler; }
  getSelection() { return this.selection; }
  clearSelection() { this.selection = ''; this.onSelect(); }
}

function setup(overrides = {}, windowExtras = {}) {
  const elements = new Map();
  const frames = [];
  const clipboard = [];
  const spoken = [];
  const pty = {};
  const document = {
    activeElement: null,
    querySelector(selector) {
      if (selector === '#termEmpty') return null;
      if (!elements.has(selector)) elements.set(selector, new Element(document));
      return elements.get(selector);
    },
    documentElement: { setAttribute: noop, removeAttribute: noop },
    querySelectorAll: () => [],
    // S19's needs-you strip looks for its host by ID; this harness has none, so the strip stays off.
    getElementById: () => null,
    createElement: () => new Element(document),
    createTextNode(text) {
      const node = new Element(document);
      node.textContent = text;
      return node;
    },
    addEventListener: noop,
    createRange() {
      let top;
      return {
        setStart(node, offset) { top = node.data.slice(0, offset).split('\n').length - 1; },
        collapse: noop,
        getBoundingClientRect() { return { top: top - document.querySelector('#logView').scrollTop }; },
      };
    },
  };
  const window = {
    addEventListener: noop,
    ccAgentTokenView: require('./agent-token-view'),
    ccAudioModuleHealth: require('./audio-module-health'),
    ccAuthorityChoice: require('./authority-choice'),
    ccClipboardConsumer: require('./clipboard-consumer'),
    ccLibraryView: require('./library-view'),
    ccPaneMaximize: require('./pane-maximize'),
    ccReportFollowup: require('./report-followup'),
    ccTermCopy: require('./term-copy'),
    ccTermKeys: require('./term-keys'),
    ccTTSSelection: require('./tts-selection'),
    ccVideoScoutUsage: require('./video-scout-usage-line'),
    ccAgentList: require('./agent-list'),
    ccBrainStage: require('./brain-stage'),
    ccQuickLinksView: { createQuickLinksView: () => ({ load: noop }) },
    ccAppsView: { createAppsView: () => ({ mount: noop, refresh: noop, paneClosed: noop }) },
    ccUsageView: { createUsageView: () => ({}) },
    ...windowExtras,
  };
  let reserved = 0;
  const cc = {
    getSettings: async () => ({}),
    getGeminiKeyStatus: async () => ({ ok: true }),
    getAgentTokenStatus: async () => ({ ok: true }),
    listRepos: async () => ({ repos: [] }),
    saveSettings: async () => ({}),
    repoGithubUrl: async (repo) => 'https://example.test/' + repo,
    listWorktrees: async () => [],
    // Main reserves each pane ID before the pane is built (PR #325's ptyReserve), then starts it.
    ptyReserve: async () => ({ ok: true, id: 'pty' + (++reserved) }),
    ptyRelease: noop,
    ptyResize: noop,
    ptyStart: async (id) => ({ ok: true, id }),
    onPtyData: (handler) => { pty.data = handler; },
    onPtyExit: (handler) => { pty.exit = handler; },
    onClaudeVideoScoutEvent: noop,
    onMainError: noop,
    onMainInfo: noop,
    onWindowAway: noop,
    clipboardWrite: async (text) => { clipboard.push(text); return { ok: true }; },
    ...overrides,
  };
  const addon = class {};
  // The pane-ID sequence lives in session storage so a renderer reload never reuses an ID (#331).
  const session = new Map();
  const sessionStorage = {
    getItem: (key) => (session.has(key) ? session.get(key) : null),
    setItem: (key, value) => { session.set(key, String(value)); },
  };
  const intervals = [];
  const context = vm.createContext({
    window, document, cc, Terminal, sessionStorage, PtyParser: require('./pty-parser').PtyParser,
    crypto: require('node:crypto').webcrypto,
    agentDom: require('./agent-dom'),
    branchStatusView: require('./branch-status-view'),
    videoModelPolicy: require('./video-model-policy'),
    FitAddon: { FitAddon: class { fit() {} } },
    WebLinksAddon: { WebLinksAddon: addon },
    Unicode11Addon: { Unicode11Addon: addon },
    WebglAddon: { WebglAddon: class { onContextLoss() {} } },
    ResizeObserver: class { observe() {} },
    requestAnimationFrame(fn) { return frames.push(fn); },
    setTimeout: noop,
    clearTimeout: noop,
    // Recorded, never run on their own: a test fires one when it wants to.
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: noop,
    alert(message) { assert.fail(message); },
  });
  // Boot on demand so each test can drive the production handlers with its own IPC.
  assert.match(appSource, /\nboot\(\);\s*$/);
  vm.runInContext(appSource.replace(/\nboot\(\);\s*$/, ''), context);
  const evaluate = (source) => vm.runInContext(source, context);
  const flushFrames = () => frames.splice(0).forEach((fn) => fn());
  const start = () => evaluate('wireUi = () => {}; offerResume = () => {}; startLayoutEngine = async () => {}; boot()');
  return { cc, clipboard, document, evaluate, flushFrames, frames, intervals, pty, start, spoken, window };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const event = (extra = {}) => ({ preventDefault: noop, stopPropagation: noop, ...extra });

test('#234 late repository responses cannot replace the current cards or link', async () => {
  const slowTrees = deferred();
  const slowUrl = deferred();
  // Git lists the primary checkout first (this PR's rule, #356), then the agents.
  const worktrees = (repo) => [{ path: repo, branch: 'main' }, { path: repo + '/agent', branch: 'agent' }];
  const env = setup({
    listWorktrees: async (repo) => repo === 'A' ? slowTrees.promise : worktrees(repo),
  });

  const first = env.evaluate("onRepoChange('A')");
  await nextTurn();
  await env.evaluate("onRepoChange('B')");
  slowTrees.resolve(worktrees('A'));
  await first;
  assert.equal(env.evaluate('state.worktrees[0].path'), 'B/agent');
  assert.equal(env.document.querySelector('#agentGrid').querySelector('.meta').textContent, 'B/agent');

  env.cc.repoGithubUrl = async (repo) => repo === 'A' ? slowUrl.promise : 'https://example.test/' + repo;
  const second = env.evaluate("onRepoChange('A')");
  await nextTurn();
  assert.equal(env.evaluate('state.githubUrl'), '', 'changing repos clears the old link while loading');
  await env.evaluate("onRepoChange('B')");
  slowUrl.resolve('https://example.test/A');
  await second;
  assert.equal(env.evaluate('state.githubUrl'), 'https://example.test/B');

  const slowSameRepo = deferred();
  env.cc.listWorktrees = () => slowSameRepo.promise;
  const oldRefresh = env.evaluate('refreshAgents()');
  env.cc.listWorktrees = async () => [{ path: 'B', branch: 'main' }, { path: 'B/new', branch: 'new' }];
  await env.evaluate('refreshAgents()');
  slowSameRepo.resolve(worktrees('B'));
  await oldRefresh;
  assert.equal(env.evaluate('state.worktrees[0].path'), 'B/new', 'only the newest refresh of B can update the cards');
});

test('S73 the agent list groups by status, keeps groups closed, and re-renders when PR data lands', async () => {
  const sha = (c) => c.repeat(40);
  const trees = [{ path: 'R', branch: 'main' }];
  for (let i = 0; i < 11; i++) trees.push({ path: `W/live-${i}`, branch: `agent/l${i}`, head: sha('a') });
  trees.push({ path: 'W/sweep', branch: 'claude/sweeper-status-2026-12-01', head: sha('b') });
  trees.push({ path: 'W/.codex/worktrees/x', branch: 'codex/x', head: sha('c') });
  trees.push({ path: 'W/done', branch: 'claude/s1-done', head: sha('d') });
  trees.push({ path: 'W/named', branch: 'agent/abcdefgh', head: sha('e'), record: { id: 'abcdefgh', name: 'My <b>agent</b>', taskText: null, provider: 'codex', createdAt: '2026-12-01T10:00:00Z', automatic: false } });
  const prs = deferred();
  const saved = [];
  let prCalls = 0;
  const removedById = [];
  const env = setup({
    listWorktrees: async () => trees,
    agentPrs: () => { prCalls++; return prs.promise; },
    saveSettings: async (patch) => { saved.push(patch); return { ok: true }; },
    removeAgent: async (req) => { removedById.push(req); return { ok: true }; },
  });
  await env.evaluate("onRepoChange('R')");
  const list = env.document.querySelector('#agentList');
  const grid = env.document.querySelector('#agentGrid');
  const live = list.children[0];
  assert.equal(prCalls, 1, 'one PR request per refresh, not awaited');
  assert.equal(live.style.props['--agent-live-max'], '8', 'the sidebar live area is capped at 8 rows');
  assert.equal(grid.style.props['--agent-live-max'], '8', 'the grid is capped at 8 cards');
  assert.equal(live.querySelectorAll('.agent-row').length, 13, 'all 13 live rows are in the list (the rest scroll)');
  assert.equal(grid.children.length, 13, 'the grid shows only live agents');
  assert.match(list.textContent, /“My <b>agent<\/b>”/, 'a typed name shows in quotation marks, as text');
  // Issue #405: an agent with a record (Mako's own worktrees folder, not <repo>-<task>) can be removed,
  // from its row and its card, and Remove sends only its id.
  const namedRow = live.querySelectorAll('.agent-row').find((r) => /My <b>agent/.test(r.textContent));
  const namedX = namedRow.querySelector('.x');
  assert.equal(namedX.getAttribute('disabled'), null, 'a recorded agent\'s row has a working Remove');
  namedX.onclick();
  assert.notEqual(namedX.getAttribute('disabled'), null, 'Remove is disabled while it runs');
  namedX.onclick();   // a second click while the first runs sends nothing
  await nextTurn();
  const namedCard = grid.querySelectorAll('.card').find((c) => /My <b>agent/.test(c.textContent));
  const namedRm = namedCard.querySelectorAll('[data-act]').find((b) => b.dataset.act === 'rm');
  assert.equal(namedRm.getAttribute('disabled'), null, 'and so does its card');
  namedRm.onclick();
  await nextTurn();
  assert.equal(JSON.stringify(removedById), JSON.stringify([{ repo: 'R', id: 'abcdefgh' }, { repo: 'R', id: 'abcdefgh' }]),
    'Remove sends { repo, id } for a recorded agent, from the row and the card');
  const heads = list.querySelectorAll('.agent-group-head');
  assert.deepEqual(heads.map((h) => h.textContent), ['▸Automatic1', '▸Other apps1'], 'collapsed groups with counts; empty groups are not shown');
  assert.equal(list.querySelectorAll('.agent-group-body').length, 0, 'closed groups render no rows');

  prs.resolve({ ok: true, prs: [{ number: 1, title: 'Done work', state: 'MERGED', isDraft: false, headRefName: 'claude/s1-done', headRefOid: sha('d') },
    { number: 2, title: 'Ready one', state: 'OPEN', isDraft: false, headRefName: 'agent/l3', headRefOid: sha('a') }] });
  await nextTurn();
  env.flushFrames();
  const heads2 = list.querySelectorAll('.agent-group-head').map((h) => h.textContent);
  assert.deepEqual(heads2, ['▸Automatic1', '▸Other apps1', '▸Finished1'], 'PR data moves merged work to Finished once it lands');
  const firstHeading = list.children[0].children[0];
  assert.match(firstHeading.textContent, /Needs you1/, 'an open, non-draft PR puts its agent under "Needs you"');
  assert.match(list.children[0].children[1].textContent, /Ready one/, 'titled from the PR');

  list.querySelectorAll('.agent-group-head')[2].onclick();
  assert.equal(list.querySelectorAll('.agent-group-body').length, 1, 'a click opens the group');
  assert.match(list.querySelectorAll('.agent-group-body')[0].textContent, /Done work/, 'and renders its rows');
  await nextTurn();
  assert.equal(JSON.stringify(saved.at(-1)), JSON.stringify({ agentGroupsOpen: ['finished'] }), 'the open state is saved through settings');
});

test('S73 a list preference saved through main counts as saved (main replies with a copy of the settings)', async () => {
  // main's save-settings returns the merged settings, which ipcRenderer.invoke hands back as a copy,
  // so a list value is never the same array the renderer sent.
  const env = setup({ saveSettings: async (patch) => JSON.parse(JSON.stringify({ projectsRoot: 'D:\\Workspace', ...patch })) });
  const banner = env.document.querySelector('#preferenceSaveErrors');
  await env.evaluate("savePreference('railFavourites', ['D:\\\\W\\\\a', 'D:\\\\W\\\\b'], 'the rail favourites')");
  await env.evaluate("savePreference('agentGroupsOpen', ['finished'], 'which agent groups are open')");
  assert.ok(banner.classList.contains('hidden'), 'no "could not save" banner after a save main accepted');
  assert.equal(banner.textContent, '', 'and no banner text');
  const bad = setup({ saveSettings: async () => ({ projectsRoot: 'D:\\Workspace', railFavourites: ['other'] }) });
  const badBanner = bad.document.querySelector('#preferenceSaveErrors');
  await bad.evaluate("savePreference('railFavourites', ['D:\\\\W\\\\a'], 'the rail favourites')");
  assert.ok(!badBanner.classList.contains('hidden'), 'a reply holding a different list still shows the banner');
  assert.match(badBanner.textContent, /Could not save the rail favourites/, 'naming what was not saved');
});

test('S73 a pane-status push moves its agent under "Needs you"', async () => {
  const views = [];
  const paneStatus = {
    ccPaneStatus: { onView: (fn) => views.push(fn), onSetupState: noop },
    ccPaneStatusBadge: {
      createPaneStatusBadge: () => ({ update: () => null, updateAndDiff: () => null }),
      createSetupControl: () => ({ render: noop, refresh: async () => ({}) }),
    },
  };
  const trees = [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head: 'a'.repeat(40) }, { path: 'W/two', branch: 'agent/two', head: 'b'.repeat(40) }];
  const env = setup({ listWorktrees: async () => trees, agentPrs: async () => ({ ok: true, prs: [] }) }, paneStatus);
  await env.start();
  assert.equal(views.length, 1, 'the agent list listens to pane-status views');
  await env.evaluate("onRepoChange('R')");
  await env.evaluate("openInAppTerminal({ worktree: 'W/two', cli: 'claude' })");
  env.flushFrames();
  const list = env.document.querySelector('#agentList');
  assert.match(list.children[0].children[0].textContent, /Working1/, 'a live pane on the agent: working');
  views[0]({ paneId: 'pty1', state: 'attention' });
  env.flushFrames();
  assert.match(list.children[0].children[0].textContent, /Needs you1/, 'after the push, the first heading is "Needs you"');
  assert.match(list.children[0].children[1].textContent, /agent\/two/, 'with that agent under it');
});

test('S47 x S73 a rebuilt row and card keep their branch status without a new git read', async () => {
  const views = [];
  const paneStatus = {
    ccPaneStatus: { onView: (fn) => views.push(fn), onSetupState: noop },
    ccPaneStatusBadge: {
      createPaneStatusBadge: () => ({ update: () => null, updateAndDiff: () => null }),
      createSetupControl: () => ({ render: noop, refresh: async () => ({}) }),
    },
  };
  const asked = [];
  const trees = [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head: 'a'.repeat(40) }];
  const env = setup({
    listWorktrees: async () => trees,
    agentPrs: async () => ({ ok: true, prs: [] }),
    worktreeBranchStatus: async (paths) => {
      asked.push(paths.slice());
      return paths.map(() => ({ ok: true, head: 'agent/one', upstream: 'origin/agent/one', ahead: 2, behind: 0,
        staged: 0, unstaged: 1, untracked: 0, conflicted: 0, changed: 1 }));
    },
  }, paneStatus);
  await env.start();
  await env.evaluate("onRepoChange('R')");
  await env.evaluate("openInAppTerminal({ worktree: 'W/one', cli: 'claude' })");
  for (let i = 0; i < 5; i++) await nextTurn();
  env.flushFrames();
  const statusText = () => [
    env.document.querySelector('#agentList').querySelector('.branch-status'),
    env.document.querySelector('#agentGrid').querySelector('.branch-status'),
  ].map((node) => (node ? node.textContent : null));
  const before = statusText();
  assert.ok(before.every((text) => /↑2/.test(text)), `the row and the card show the branch status (${before})`);
  const reads = asked.length;
  views[0]({ paneId: 'pty1', state: 'attention' });
  env.flushFrames();
  const after = statusText();
  assert.match(env.document.querySelector('#agentList').children[0].children[0].textContent, /Needs you1/,
    'the push rebuilt the list');
  assert.ok(after.every((text) => /↑2/.test(text)), `the rebuilt row and card still show it (${after})`);
  assert.equal(asked.length, reads, 'a status rebuild asks git nothing new');
});

test('S73 a repeated pane-status view rebuilds nothing, and a real change keeps keyboard focus', async () => {
  const views = [];
  const paneStatus = {
    ccPaneStatus: { onView: (fn) => views.push(fn), onSetupState: noop },
    ccPaneStatusBadge: {
      createPaneStatusBadge: () => ({ update: () => null, updateAndDiff: () => null }),
      createSetupControl: () => ({ render: noop, refresh: async () => ({}) }),
    },
  };
  const trees = [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head: 'a'.repeat(40) },
    { path: 'W/sweep', branch: 'claude/sweeper-status-2026-12-01', head: 'b'.repeat(40) },
    { path: 'W/R-two', branch: 'agent/two', head: 'c'.repeat(40) }];
  const env = setup({ listWorktrees: async () => trees, agentPrs: async () => ({ ok: true, prs: [] }) }, paneStatus);
  await env.start();
  await env.evaluate("onRepoChange('R')");
  await env.evaluate("openInAppTerminal({ worktree: 'W/one', cli: 'claude' })");
  await env.evaluate("openInAppTerminal({ worktree: 'W/R-two', cli: 'claude' })");
  env.flushFrames();
  views[0]({ paneId: 'pty1', state: 'working' });
  env.flushFrames();
  const list = env.document.querySelector('#agentList');
  const grid = env.document.querySelector('#agentGrid');
  // Codex's finding on #402: the heartbeat republishes unchanged views every few seconds.
  const listWrites = list.writes;
  const gridWrites = grid.writes;
  views[0]({ paneId: 'pty1', state: 'working' });
  views[0]({ paneId: 'pty1', state: 'working' });
  assert.equal(env.frames.length, 0, 'an unchanged state schedules no render');
  env.flushFrames();
  assert.equal(list.writes, listWrites, 'and the list is not rebuilt');
  assert.equal(grid.writes, gridWrites, 'nor the cards');
  // A real change rebuilds both, and focus moves to the same control in the new ones.
  const card = () => grid.querySelectorAll('.card').find((c) => c.querySelectorAll('[data-act]').some((b) => b.getAttribute('data-act') === 'code'));
  const before = card().querySelectorAll('[data-act]').find((b) => b.getAttribute('data-act') === 'code');
  before.focus();
  views[0]({ paneId: 'pty1', state: 'attention' });
  env.flushFrames();
  const after = card().querySelectorAll('[data-act]').find((b) => b.getAttribute('data-act') === 'code');
  assert.ok(grid.writes > gridWrites && after !== before, 'a changed state rebuilds the cards');
  assert.equal(env.document.activeElement, after, 'focus is on the same card\'s same button after the rebuild');
  const head = () => list.querySelectorAll('.agent-group-head').find((h) => h.getAttribute('data-group') === 'automatic');
  const oldHead = head();
  oldHead.focus();
  views[0]({ paneId: 'pty1', state: 'working' });
  env.flushFrames();
  assert.ok(head() !== oldHead && env.document.activeElement === head(), 'focus on a group header moves to the same header after the rebuild');
  // Issue #479: focus on a sidebar row's Remove button moves to the same row's Remove button.
  const rowX = (name) => {
    const row = list.querySelectorAll('.agent-row').find((r) => r.querySelector('.name').getAttribute('title') === name);
    return row ? row.querySelector('.x') : null;
  };
  const oldX = rowX('W/R-two');
  assert.ok(oldX && oldX.getAttribute('disabled') === null, 'the <repo>-<task> row has a working Remove');
  oldX.focus();
  views[0]({ paneId: 'pty1', state: 'attention' });
  env.flushFrames();
  assert.ok(rowX('W/R-two') !== oldX && env.document.activeElement === rowX('W/R-two'), 'focus on a row\'s Remove moves to the same row\'s Remove after the rebuild');
  // A row whose Remove is disabled takes no focus back (a disabled button can't hold focus).
  const offX = rowX('W/one');
  assert.ok(offX && offX.getAttribute('disabled') !== null, 'the non-<repo>-<task> row has Remove disabled');
  offX.focus();
  views[0]({ paneId: 'pty1', state: 'working' });
  env.flushFrames();
  assert.notEqual(env.document.activeElement, rowX('W/one'), 'a disabled Remove is not focused after the rebuild');
});

test('#1277 Open in VS Code, Open Terminal and Remove say on screen why they refuse, and nothing when they work', async () => {
  let answer;
  const alerts = [];
  const env = setup({
    listWorktrees: async () => [{ path: 'R & D', branch: 'main' }, { path: 'W/live', branch: 'agent/live', head: 'a'.repeat(40) }],
    agentPrs: async () => ({ ok: true, prs: [] }),
    openVscode: async () => answer, openTerminal: async () => answer, removeAgent: async () => answer,
  });
  env.evaluate('globalThis.alerts = []; alert = (m) => { alerts.push(m); };');
  const said = () => { alerts.push(...env.evaluate('alerts.splice(0)')); return alerts.splice(0); };
  await env.evaluate("onRepoChange('R & D')");
  const card = env.document.querySelector('#agentGrid').querySelectorAll('.card')[0];
  const press = async (act) => { card.querySelectorAll('[data-act]').find((b) => b.dataset.act === act).onclick(); await nextTurn(); await nextTurn(); return said(); };
  for (const [act, name] of [['code', 'VS Code'], ['term', 'Terminal']]) {
    answer = { ok: true };
    assert.deepEqual(await press(act), [], `${name} opened: no message`);
    answer = { ok: false, reason: 'forbidden-char', folder: true };
    const [m, ...rest] = await press(act);
    assert.ok(m.startsWith(`${name} did not open.`) && /a character Mako refuses/.test(m) && m.includes('W/live') && rest.length === 0, `${name} refused: one message with the folder`);
  }
  const removeSays = async (res) => { answer = res; await env.evaluate("removeAgent({ id: 'abcdefgh' }, null)"); return said(); };
  const [folder] = await removeSays({ ok: false, error: 'remove-agent refused: forbidden-char', folderReason: 'forbidden-char' });
  assert.ok(/a character Mako refuses/.test(folder) && folder.includes('R & D') && /git worktree repair/.test(folder), 'Remove names the project folder and what to do');
  const [work] = await removeSays({ ok: false, error: 'Not removed: 2 files' });
  assert.equal(work, 'Could not remove the worktree:\n\nNot removed: 2 files', 'any other refusal keeps its own words');
});

test('S73 an open group\'s worktrees get full cards with working actions after the live cards; a closed group gets none', async () => {
  const trees = [{ path: 'R', branch: 'main' },
    { path: 'W/live', branch: 'agent/live', head: 'a'.repeat(40) },
    { path: 'W/sweep', branch: 'claude/sweeper-status-2026-12-01', head: 'b'.repeat(40) },
    { path: 'W/.codex/worktrees/x/R', branch: 'codex/x', head: 'c'.repeat(40) },
    { path: 'W/.claude/worktrees/y', branch: 'claude/y', head: 'd'.repeat(40) },
    { path: 'W/R-nightly', branch: 'claude/routine-nightly', head: 'e'.repeat(40) }];
  const opened = [];
  const removed = [];
  const env = setup({
    listWorktrees: async () => trees,
    agentPrs: async () => ({ ok: true, prs: [] }),
    saveSettings: async () => ({ ok: true }),
    openVscode: async (dir) => { opened.push(['code', dir]); return { ok: true }; },
    openTerminal: async (dir) => { opened.push(['term', dir]); return { ok: true }; },
    removeAgent: async (req) => { removed.push(req); return { ok: true }; },
  });
  await env.evaluate("onRepoChange('R')");
  const grid = env.document.querySelector('#agentGrid');
  const list = env.document.querySelector('#agentList');
  const cardPaths = () => grid.querySelectorAll('.card').map((c) => c.querySelector('.meta').textContent);
  assert.deepEqual(cardPaths(), ['W/live'], 'groups closed: only the live card');
  assert.equal(grid.querySelectorAll('.agent-grid-heading').length, 0, 'and no group heading');

  // Open Other apps, then Automatic, from the sidebar.
  list.querySelectorAll('.agent-group-head').find((h) => h.getAttribute('data-group') === 'other').onclick();
  assert.deepEqual(cardPaths(), ['W/live', 'W/.codex/worktrees/x/R', 'W/.claude/worktrees/y'], 'the open group\'s cards follow the live card');
  assert.deepEqual(grid.querySelectorAll('.agent-grid-heading').map((h) => h.textContent), ['Other apps2', 'Codex1', 'Claude1'], 'under the group\'s name, with Codex and Claude sub-headings');
  list.querySelectorAll('.agent-group-head').find((h) => h.getAttribute('data-group') === 'automatic').onclick();
  assert.deepEqual(cardPaths(), ['W/live', 'W/sweep', 'W/R-nightly', 'W/.codex/worktrees/x/R', 'W/.claude/worktrees/y'], 'groups in their sidebar order');
  const nightly = grid.querySelectorAll('.card')[2];
  const rm = nightly.querySelectorAll('[data-act]').find((b) => b.dataset.act === 'rm');
  assert.equal(rm.getAttribute('disabled'), null, 'a grouped <repo>-<task> folder keeps a working Remove');
  rm.onclick();
  await nextTurn();
  assert.equal(JSON.stringify(removed), JSON.stringify([{ repo: 'R', task: 'nightly' }]), 'and Remove sends the same request as before');
  const sweep = grid.querySelectorAll('.card')[1];
  assert.equal(sweep.getAttribute('data-group'), 'automatic');
  const act = (card, name) => card.querySelectorAll('[data-act]').find((b) => b.dataset.act === name);
  assert.equal(typeof act(sweep, 'code').onclick, 'function', 'every action button is wired');
  act(sweep, 'code').onclick();
  act(sweep, 'term').onclick();
  assert.deepEqual(opened, [['code', 'W/sweep'], ['term', 'W/sweep']], 'VS Code and Terminal open the grouped worktree');
  assert.equal(act(sweep, 'rm').getAttribute('disabled'), '', 'Remove keeps its rule: disabled for a folder that is not <repo>-<task>');
  assert.equal(env.evaluate("agentCards.has('W/sweep')"), true, 'the palette\'s Agent: command finds the grouped card');

  // Opening an agent terminal on it makes it live: one card, now among the live ones.
  act(sweep, 'claude').onclick();
  await nextTurn(); await nextTurn();
  env.flushFrames();
  const paths = cardPaths();
  assert.equal(paths.filter((p) => p === 'W/sweep').length, 1, 'no duplicate card');
  assert.ok(paths.indexOf('W/sweep') < paths.indexOf('W/.codex/worktrees/x/R') && grid.querySelectorAll('.card')[paths.indexOf('W/sweep')].getAttribute('data-group') === null,
    'the worktree with a live pane moved to the live cards');
  assert.match(list.children[0].textContent, /claude\/sweeper-status-2026-12-01/, 'and to the sidebar\'s live list');

  // Closing the groups again removes their cards.
  for (const id of ['automatic', 'other']) list.querySelectorAll('.agent-group-head').find((h) => h.getAttribute('data-group') === id)?.onclick();
  assert.deepEqual(cardPaths().sort(), ['W/live', 'W/sweep'], 'closed groups: no cards');
  assert.equal(grid.querySelectorAll('.agent-grid-heading').length, 0, 'and no headings');
  assert.equal(env.evaluate("agentCards.has('W/.codex/worktrees/x/R')"), false, 'and the palette no longer finds them');
});

test('S73 PR data is asked for again just past main\'s cache, so a PR that becomes ready or merges reaches the list', async () => {
  const sha = 'a'.repeat(40);
  const trees = [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head: sha }];
  const answers = [{ ok: true, prs: [] },
    { ok: true, prs: [{ number: 7, title: 'Now ready', state: 'OPEN', isDraft: false, headRefName: 'agent/one', headRefOid: sha }] }];
  const asked = [];
  const env = setup({ listWorktrees: async () => trees, agentPrs: async (repo) => { asked.push(repo); return answers[Math.min(asked.length - 1, 1)]; } });
  await env.start();
  await env.evaluate("onRepoChange('R')");
  await nextTurn();
  env.flushFrames();
  const list = env.document.querySelector('#agentList');
  assert.doesNotMatch(list.textContent, /Now ready/, 'before the refresh the list has no PR for the agent');
  const timer = env.intervals.find((t) => t.ms === 5 * 60 * 1000 + 15000);
  assert.ok(timer, 'boot starts one timer just past main\'s 5-minute cache');
  const before = asked.length;
  timer.fn();
  await nextTurn();
  env.flushFrames();
  assert.deepEqual(asked.slice(before), ['R'], 'the timer asks for the selected repository\'s PR data');
  assert.match(list.children[0].children[0].textContent, /Needs you1/, 'a PR that became ready moves its agent under "Needs you"');
  assert.match(list.textContent, /Now ready/, 'titled from the new PR data');
  env.document.hidden = true;
  timer.fn();
  await nextTurn();
  assert.equal(asked.length, before + 1, 'a hidden window does not ask');
  env.document.hidden = false;
});

test('S73 the PR-data timer also refreshes worktree heads, so an agent that committed again and merged reaches Finished (Codex P2 on bd702dd)', async () => {
  const first = 'a'.repeat(40);
  const later = 'b'.repeat(40);
  let head = first;
  let prs = [];
  let listed = 0;
  const env = setup({
    listWorktrees: async () => { listed++; return [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head }]; },
    agentPrs: async () => ({ ok: true, prs }),
  });
  await env.start();
  await env.evaluate("onRepoChange('R')");
  await nextTurn();
  env.flushFrames();
  const list = env.document.querySelector('#agentList');
  assert.doesNotMatch(list.textContent, /Finished/, 'before: no finished agent');
  // The agent commits again and its PR merges at the new head while the repository stays open.
  head = later;
  prs = [{ number: 9, title: 'Merged later', state: 'MERGED', isDraft: false, headRefName: 'agent/one', headRefOid: later }];
  const timer = env.intervals.find((t) => t.ms === 5 * 60 * 1000 + 15000);
  const before = listed;
  await timer.fn();
  await nextTurn();
  env.flushFrames();
  assert.equal(listed, before + 1, 'the timer lists the worktrees again');
  assert.equal(env.evaluate('state.worktrees[0].head'), later, 'and takes the new head');
  assert.match(list.textContent, /Finished1/, 'so the agent whose PR merged at its new head moves to Finished');
  env.document.hidden = true;
  await timer.fn();
  assert.equal(listed, before + 1, 'a hidden window lists nothing');
  env.document.hidden = false;
});

test('S73 the PR-data timer does not re-ask for a repository whose PR data was unavailable (no repeated Logs line)', async () => {
  const trees = [{ path: 'R', branch: 'main' }, { path: 'W/one', branch: 'agent/one', head: 'a'.repeat(40) }];
  let answer = { ok: false, error: 'gh-not-signed-in' };
  const asked = [];
  const env = setup({ listWorktrees: async () => trees, agentPrs: async (repo) => { asked.push(repo); return answer; } });
  await env.start();
  await env.evaluate("onRepoChange('R')");
  await nextTurn();
  const timer = env.intervals.find((t) => t.ms === 5 * 60 * 1000 + 15000);
  const before = asked.length;
  timer.fn();
  await nextTurn();
  assert.equal(asked.length, before, 'unavailable PR data: the timer does not ask again');
  answer = { ok: true, prs: [] };
  await env.evaluate('refreshAgents()');
  await nextTurn();
  assert.equal(asked.length, before + 1, 'a refresh of the agents still asks, as before');
  timer.fn();
  await nextTurn();
  assert.equal(asked.length, before + 2, 'once PR data is available again, the timer asks again');
  // A passing failure after PR data worked (no network after sleep, an outage) doesn't stop the timer.
  answer = { ok: false, error: 'gh-failed' };
  timer.fn();
  await nextTurn();
  assert.equal(asked.length, before + 3, 'the failing ask');
  answer = { ok: true, prs: [] };
  timer.fn();
  await nextTurn();
  assert.equal(asked.length, before + 4, 'a repository that had PR data is asked again on the next tick after a failure');
});

test('S73 a late PR reply for the previous repo leaves the current repo unchanged', async () => {
  const sha = (c) => c.repeat(40);
  const slowA = deferred();
  const trees = (repo) => [{ path: repo, branch: 'main' }, { path: repo + '/w', branch: 'claude/s1-x', head: sha('d') }];
  const env = setup({
    listWorktrees: async (repo) => trees(repo),
    agentPrs: (repo) => (repo === 'A' ? slowA.promise : Promise.resolve({ ok: true, prs: [] })),
  });
  await env.evaluate("onRepoChange('A')");
  await env.evaluate("onRepoChange('B')");
  await nextTurn();
  env.flushFrames();
  const before = env.document.querySelector('#agentList').textContent;
  slowA.resolve({ ok: true, prs: [{ number: 1, title: 'From A', state: 'MERGED', isDraft: false, headRefName: 'claude/s1-x', headRefOid: sha('d') }] });
  await nextTurn();
  env.flushFrames();
  assert.equal(JSON.stringify(env.evaluate('state.agentPrs')), '[]', 'B keeps its own PR data');
  assert.equal(env.document.querySelector('#agentList').textContent, before, 'and its list is unchanged');
  assert.doesNotMatch(before, /Finished|From A/, 'nothing from A shows');
});

test('#234 a late repository list cannot switch back to the old repo', async () => {
  const slowList = deferred();
  const env = setup({ listRepos: () => slowList.promise });
  const refresh = env.evaluate('refreshRepos()');
  await nextTurn();
  await env.evaluate("onRepoChange('B')");
  slowList.resolve({ repos: ['A', 'B'], selectedRepo: 'A' });
  await refresh;
  assert.equal(env.evaluate('state.repo'), 'B', 'the repo picked during the scan stays selected');
});

test('#568 an empty repo list says when the projects folder is missing or unreadable', async () => {
  const env = setup({ listRepos: async () => ({ repos: [], selectedRepo: '', error: 'unreadable' }) });
  const select = env.document.querySelector('#repoSelect');
  await env.evaluate('refreshRepos()');
  assert.match(select.textContent, /projects folder can't be read — see Logs/);
  assert.doesNotMatch(select.textContent, /no repos found/, 'an unreadable folder does not look like an empty one');

  env.cc.listRepos = async () => ({ repos: [], selectedRepo: '', error: 'missing' });
  await env.evaluate('refreshRepos()');
  assert.match(select.textContent, /projects folder not found — set projects root 📁; see Logs/);

  env.cc.listRepos = async () => ({ repos: [], selectedRepo: '' });
  await env.evaluate('refreshRepos()');
  assert.match(select.textContent, /no repos found — set projects root 📁/, 'a folder that reads but holds no repos says so');
});

test('#234 failed repository and agent refreshes are visible', async () => {
  const env = setup({
    listRepos: async () => { throw new Error('projects root unreadable'); },
    listWorktrees: async () => { throw new Error('git worktree list failed'); },
  });
  const log = env.document.querySelector('#logView');
  await env.evaluate('refreshRepos()');
  env.flushFrames();
  assert.match(log.textContent, /\[repositories\] list failed: projects root unreadable/);

  await env.evaluate("onRepoChange('A')");
  env.flushFrames();
  assert.match(log.textContent, /\[repositories\] could not refresh agents: git worktree list failed/);
  const list = env.document.querySelector('#agentList');
  const grid = env.document.querySelector('#agentGrid');
  assert.match(list.textContent, /Could not list agents for A; see Logs/, 'the sidebar does not look like an empty repo');
  assert.match(grid.textContent, /Could not list agents for A; see Logs/, 'the grid does not look like an empty repo');
  assert.doesNotMatch(list.textContent + grid.textContent, /No agents yet|No active agents/);

  env.cc.listWorktrees = async () => 'not a list';
  await env.evaluate('refreshAgents()');
  assert.match(list.textContent, /Could not list agents for A/, 'an invalid response is shown the same way');

  env.cc.listWorktrees = async () => [];
  await env.evaluate('refreshAgents()');
  assert.match(list.textContent, /No agents yet/, 'the next successful refresh clears the failure');
  assert.match(grid.textContent, /No active agents/);

  // Worker F queue item 8: a failure after a good list keeps that list and names the failure.
  env.cc.listWorktrees = async () => [{ path: 'A', branch: 'main' }, { path: 'W/one', branch: 'agent/one' }];
  await env.evaluate('refreshAgents()');
  assert.doesNotMatch(list.textContent, /Could not list agents/, 'a good list has no failure note');
  env.cc.listWorktrees = async () => { throw new Error('list-worktrees refused: exit-128'); };
  await env.evaluate('refreshAgents()');
  assert.match(list.textContent, /Could not list agents for A; see Logs/, 'the sidebar names the failure');
  assert.match(list.textContent, /agent\/one/, 'and keeps the last good list');
  assert.match(grid.textContent, /Could not list agents for A; see Logs/, 'the grid names the failure');
  assert.match(grid.textContent, /agent\/one/, 'and keeps the last good cards');
  assert.doesNotMatch(list.textContent + grid.textContent, /No agents yet|No active agents/);
  env.cc.listWorktrees = async () => [{ path: 'A', branch: 'main' }, { path: 'W/one', branch: 'agent/one' }];
  await env.evaluate('refreshAgents()');
  assert.doesNotMatch(list.textContent + grid.textContent, /Could not list agents/, 'the next good refresh clears the note');
});

test('#235 long-running terminals do not render hidden history and SDK usage still reaches Logs', async () => {
  const env = setup();
  await env.start();
  await env.evaluate('(async () => { await openInAppTerminal(); await openInAppTerminal({ role: "video-scout" }); })()');
  env.flushFrames();
  const output = 'ordinary terminal output\r\n'.repeat(10_000);
  env.pty.data({ id: 'pty1', data: output });
  env.pty.data({ id: 'pty2', data: output });
  assert.equal(env.evaluate('terms.get("pty1").term.writes[0].length'), output.length);
  assert.equal(env.frames.length, 0, 'completed lines schedule no hidden history render');
  assert.equal(env.evaluate('terms.get("pty1").usageParser'), null, 'ordinary panes skip parsing');
  assert.equal(env.evaluate('JSON.stringify(Object.keys(terms.get("pty1").brain).filter((k) => /line|tail|event/i.test(k)))'), '[]', 'the brain tab keeps no copy of a pane\'s output (it reads the screen when asked)');
  for (let i = 0; i < 10; i++) env.pty.data({ id: 'pty2', data: 'x'.repeat(5000) });
  assert.equal(env.evaluate('terms.get("pty2").usageParser._buf.length'), 4096);
  env.pty.data({ id: 'pty2', data: '\r\n' });
  env.pty.data({ id: 'pty2', data: '\x1b[32m[video-scout usa' });
  env.pty.data({ id: 'pty2', data: 'ge] prompt=13 (video=8 audio=2 text=3) output=10 total=23 model=stub mediaRes=LOW\x1b[0m' });
  env.pty.exit({ id: 'pty2' });
  env.flushFrames();
  assert.match(env.document.querySelector('#logView').textContent, /\[video-scout usage\] prompt=13 \(video=8 audio=2 text=3\) output=10 total=23 model=stub mediaRes=LOW\n/);
});

test('#236 Logs batches writes, keeps a bounded tail and preserves the reader position', () => {
  const env = setup();
  const log = env.document.querySelector('#logView');
  env.evaluate(`
    for (let i = 0; i < 9000; i++) appendLog(String(i).padStart(5, '0') + ': a log line\\n');
    appendLog('most recent line\\n');
  `);
  assert.equal(log.writes, 0);
  assert.equal(env.frames.length, 1);
  env.flushFrames();
  assert.equal(log.writes, 1);
  assert.match(log.textContent, /truncated/i);
  assert.match(log.textContent, /most recent line\n$/);
  assert.ok(log.textContent.length < 150_000);
  assert.ok(log.scrollTop >= log.scrollHeight - log.clientHeight, 'follows the tail when at the bottom');

  log.scrollTop = 80;
  const lineAtTop = log.textContent.split('\n')[log.scrollTop];
  env.evaluate("appendLog('a new line\\n'); appendLog('another new line\\n')");
  env.flushFrames();
  assert.equal(log.writes, 2);
  assert.equal(log.textContent.split('\n')[log.scrollTop], lineAtTop, 'keeps the same line in view after front eviction');
  assert.match(log.textContent, /another new line\n$/);
});

test('#236 Logs written while its tab is hidden opens at the tail, or where the reader left it', () => {
  const env = setup();
  const log = env.document.querySelector('#logView');
  log.clientHeight = 0; // Logs is its own tab, so it is usually hidden while lines arrive.
  env.evaluate("for (let i = 0; i < 50; i++) appendLog('hidden line ' + i + '\\n')");
  env.flushFrames();
  env.evaluate("switchTab('logs')");
  assert.equal(log.scrollTop, log.scrollHeight, 'opening Logs jumps to the tail');

  log.clientHeight = 10;
  log.scrollTop = 5;
  env.evaluate("switchTab('terminals')");
  log.clientHeight = 0;
  env.evaluate("appendLog('arrived while hidden\\n')");
  env.flushFrames();
  env.evaluate("switchTab('logs')");
  assert.equal(log.scrollTop, 5, 'a reader who scrolled up keeps their place');
  assert.match(log.textContent, /arrived while hidden\n$/);
});

test('#237 Refresh prevents a row from binding Ask to an expired Library handle', async () => {
  const scan = deferred();
  const run = { runId: 'run-20260718-170359-368-59496-a5e6070a', title: 'Report', reportStatus: 'available' };
  const list = { ok: true, entries: [run] };
  let lists = 0;
  const reads = [];
  const asks = [];
  const entryUrl = 'file:///app/renderer/index.html';
  const mainFrame = { url: entryUrl };
  const webContents = { mainFrame };
  const sender = { sender: webContents, senderFrame: mainFrame };
  const library = createLibraryIpc({
    entryUrl,
    getTrustedWindow: () => ({ isDestroyed: () => false, webContents }),
    getRunIdForPane: () => run.runId,
    logRefusal: noop,
    runLibraryAction: async ({ action, runId }) => {
      if (action === 'List') return ++lists === 1 ? list : scan.promise;
      reads.push(runId);
      return { ok: true, status: 'available', text: 'Saved report' };
    },
  });
  const env = setup({
    libraryList: (generation) => library.handleList(sender, generation),
    libraryAcceptList: (generation) => library.handleAcceptList(sender, generation),
    libraryRead: (handle) => library.handleRead(sender, handle),
    libraryFollowup: async (request) => {
      asks.push(library.resolveHandle(request.handle));
      return { ok: true, answer: 'An answer' };
    },
  });
  await env.evaluate('setupLibrary(); refreshLibrary()');
  const oldHandle = env.evaluate('libState.entries[0].handle');
  const oldRow = env.document.querySelector('#libList').children[0];
  const refresh = env.evaluate('refreshLibrary()');
  assert.equal(env.document.querySelector('#libList').inert, true);
  await env.evaluate('refreshLibrary()');
  assert.equal(lists, 2, 'a scan already in progress is the only scan');
  await oldRow.onclick?.();
  scan.resolve(list);
  await refresh;

  assert.equal(library.resolveHandle(oldHandle), undefined, 'main still invalidates old handles');
  const followup = env.document.querySelector('#libFollowupHost');
  const question = followup.querySelector('.lib-followup-q');
  question.value = 'What happened?';
  await env.evaluate('libFollowup.submit()');
  assert.deepEqual(asks, [], 'there is no Ask source from the old list');
  assert.deepEqual(reads, [], 'the old row did not cause a read');

  const freshRow = env.document.querySelector('#libList').children[0];
  await freshRow.onclick();
  question.value = 'What happened?';
  await env.evaluate('libFollowup.submit()');
  assert.deepEqual(asks, [run.runId], 'Ask uses the current list handle after selecting again');

  env.cc.libraryList = async () => { throw new Error('scan did not respond'); };
  await env.evaluate('refreshLibrary()');
  assert.equal(env.document.querySelector('#libStatus').textContent, 'Scan failed.');
  assert.equal(env.document.querySelector('#libRefresh').disabled, false);
  assert.equal(env.document.querySelector('#libList').inert, false);
  // A failed scan swaps nothing in main: its handles change only when this window accepts a new
  // list. So the list on screen still holds main's current handles, and Ask is never bound to an
  // expired one (`asks` records what main resolves each handle to).
  const readsBefore = reads.length;
  await env.document.querySelector('#libList').children[0].onclick();
  question.value = 'What happened?';
  await env.evaluate('libFollowup.submit()');
  assert.equal(reads.length, readsBefore + 1, 'a row kept after the failed refresh still reads its report');
  assert.deepEqual(asks, [run.runId, run.runId], 'after a rejected refresh Ask still reaches the run main holds');
});

test('#239 Copy Output ignores cleared selection memory but preserves live pointer selection', async () => {
  const env = setup();
  await env.evaluate('openInAppTerminal()');
  const pane = env.evaluate('terms.get("pty1")');
  const copy = pane.pane.querySelector('.copy-out');
  const speak = pane.pane.querySelector('.spk');
  env.window.ccTTS = { speak: (text) => env.spoken.push(text) };

  pane.term.selection = 'old selection';
  pane.term.onSelect();
  pane.term.onKey(event({ type: 'keydown', key: 'c', code: 'KeyC', ctrlKey: true }));
  assert.equal(pane.term.getSelection(), '');
  speak.onclick(event());
  assert.deepEqual(env.spoken, ['old selection'], 'read-aloud still remembers the selection');

  const pointer = event({ button: 0, detail: 1, pointerId: 1 });
  copy.listeners.pointerdown(pointer);
  copy.onclick(pointer);
  await nextTurn();
  assert.deepEqual(env.clipboard, ['old selection', 'current buffer output']);

  pane.term.selection = 'live selection';
  copy.listeners.pointerdown(pointer);
  pane.term.clearSelection();
  copy.onclick(pointer);
  await nextTurn();
  assert.equal(env.clipboard.at(-1), 'live selection', 'snapshot survives focus taking the live selection');

  pane.term.selection = 'abandoned press';
  copy.listeners.pointerdown(pointer);
  pane.term.clearSelection();
  copy.onclick(event({ detail: 0, pointerId: -1 }));
  await nextTurn();
  assert.equal(env.clipboard.at(-1), 'current buffer output', 'keyboard activation ignores an abandoned pointer snapshot');
});

test('worker D item 0 (c): a Claude Video Scout run saved to the Library shows there at once', async () => {
  const runs = [{ runId: 'run-20261227-120000-000-1-aaaaaaaa', title: 'Old run', reportStatus: 'available' }];
  let lists = 0;
  let hold = null;
  let reply = null;
  const env = setup({
    libraryList: async () => {
      lists++;
      if (hold) await hold.promise;
      // Each scan hands out new handles, as main does (library-ipc.js).
      const scan = lists;
      return { ok: true, entries: runs.map((r, i) => ({ ...r, handle: 'h' + scan + '-' + i })), total: runs.length, invalidCount: 0 };
    },
    libraryAcceptList: () => ({ ok: true }),
    libraryRead: async () => ({ ok: true, status: 'available', text: 'Saved report' }),
    claudeVideoScoutRun: async () => reply,
  });
  const writes = [];
  env.evaluate('terms').set('v1', { term: { write: (d) => writes.push(d) } });
  env.evaluate('setupLibrary()');

  // Library never opened: nothing is scanned now; its first open scans anyway.
  reply = { ok: true, report: 'Report text', saved: { ok: true } };
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  await nextTurn();
  assert.equal(lists, 0, 'a Library never opened is not scanned behind the user');

  await env.evaluate('refreshLibrary()');
  assert.equal(lists, 1);
  assert.equal(env.evaluate('libState.entries.length'), 1);

  // A finished, saved run appears without pressing Refresh.
  runs.push({ runId: 'run-20261227-130000-000-2-bbbbbbbb', title: 'New Claude run', reportStatus: 'available' });
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  await nextTurn();
  assert.equal(lists, 2, 'a saved run scans the Library again');
  assert.equal(env.evaluate('libState.entries.length'), 2, 'the new run is listed at once');

  // A failed run saved as an error is listed too; a run that was not saved scans nothing.
  reply = { ok: false, error: 'boom', saved: { ok: true } };
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  await nextTurn();
  assert.equal(lists, 3, 'a failed run saved to the Library is shown too');
  reply = { ok: false, error: 'boom', saved: { ok: false, error: 'disk full' } };
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  await nextTurn();
  assert.equal(lists, 3, 'a run that was not saved does not scan');

  // A save that lands while a scan is going on is followed by one more scan.
  hold = deferred();
  const scanning = env.evaluate('refreshLibrary()');
  assert.equal(lists, 4);
  reply = { ok: true, report: 'Report text', saved: { ok: true } };
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  assert.equal(lists, 4, 'no second scan starts while one is going on');
  const lastHold = hold;
  hold = null;
  lastHold.resolve();
  await scanning;
  await nextTurn();
  assert.equal(lists, 5, 'one more scan follows, so the run saved during the scan is listed');
  await nextTurn();
  assert.equal(lists, 5, 'and only one');
  assert.ok(writes.some((d) => d.includes('Saved to the Library.')));
  assert.ok(!writes.some((d) => d.includes('Press Refresh')), 'no Refresh note while nothing is open in the reader');

  // A Library report open in the reader: every scan replaces main's handles, so a scan behind
  // Blue's back would leave its Ask refused as stale. No scan; the pane says to press Refresh.
  await env.evaluate('selectLibraryEntry(libState.entries[0])');
  const handle = env.evaluate('libState.selectedHandle');
  assert.ok(handle, 'a Library report is open');
  assert.equal(env.document.querySelector('#libReportText').textContent, 'Saved report');
  await env.evaluate("runClaudeVideoInPane('v1', 'https://example.test/v', '', {})");
  await nextTurn();
  assert.equal(lists, 5, 'no scan while a Library report is open');
  assert.equal(env.evaluate('libState.selectedHandle'), handle, 'the open report keeps its handle');
  assert.ok(writes.some((d) => d.includes('Press Refresh in the Library to list it')), 'the pane says to press Refresh');

  // The same holds for a save that lands during a scan and then finds a report open.
  env.evaluate('libState.rescanAfter = true');
  await env.evaluate('refreshLibrary({ preserveReader: true })');
  await nextTurn();
  assert.equal(lists, 6, 'only the scan asked for; the follow-up scan skips an open Library report');
});

// runAsyncSuite fails the run if a case never settles, instead of Node exiting 0 with no summary.
runAsyncSuite('renderer-state', async () => {
  let passed = 0;
  let failed = 0;
  for (const { name, run } of cases) {
    try {
      await run();
      passed++;
      process.stdout.write(`  ✓ ${name}\n`);
    } catch (error) {
      failed++;
      process.stderr.write(`  ✗ FAIL: ${name}\n${error.stack}\n`);
    }
  }
  process.stdout.write(`\nrenderer-state: ${passed} passed, ${failed} failed\n`);
  return { passed, failed };
});
