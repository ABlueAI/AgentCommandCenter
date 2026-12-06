'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async () => {
    try {
      await run();
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`launch-dialogs: ${passed} passed, ${failed} failed\n`));

const source = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const noop = () => {};

class Element {
  constructor(tag = 'div') {
    this.tag = tag;
    this.children = [];
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
    };
  }
  appendChild(child) { this.children.push(child); }
  append(...children) { this.children.push(...children); }
  querySelector(selector) { return this.children.find((child) => child.selector === selector); }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return [this.text, ...this.children.map((child) => child.textContent)].filter(Boolean).join(' '); }
  addEventListener() {}
  setAttribute(name, value) { this[name] = value; }
  focus() { this.focused = true; }
  remove() {}
  button(text) {
    if (this.tag === 'button' && this.textContent === text) return this;
    return this.children.map((child) => child.button(text)).find(Boolean);
  }
}

class Terminal {
  options = {};
  parser = { registerOscHandler: noop };

  loadAddon() {}
  open() {}
  onData() {}
  onResize() {}
  attachCustomKeyEventHandler() {}
  onSelectionChange() { return { dispose: noop }; }
  dispose() {}
}

function terminalPane() {
  const pane = new Element();
  for (const selector of ['.term-body', '.spk', '.copy-out', '.max', '.chat-body', '.x']) {
    const child = new Element();
    child.selector = selector;
    pane.appendChild(child);
  }
  return pane;
}

function renderer(ipc = {}) {
  const controls = new Map();
  const control = (id) => {
    if (!controls.has(id)) controls.set(id, new Element());
    return controls.get(id);
  };
  control('#taskName').value = 'https://www.youtube.com/watch?v=synthetic';
  control('#videoProviderSelect').value = 'gemini';
  const launches = [];
  const alerts = [];
  // Unused by the renderer since main issues pane IDs (ptyReserve); kept so a stray read is visible.
  const stored = new Map();
  const sessionStorage = { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => { stored.set(k, String(v)); } };
  const context = vm.createContext({
    URL,
    sessionStorage,
    Terminal,
    FitAddon: { FitAddon: class { fit() {} } },
    WebLinksAddon: { WebLinksAddon: class {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    PtyParser: class {},
    setTimeout: noop, // Skip the unrelated post-launch terminal refit.
    // main's log view (#308) batches writes per frame; flush at once so the tests read the log.
    requestAnimationFrame: (fn) => { fn(); return null; },
    document: { addEventListener: noop, querySelector: control, querySelectorAll: () => [], createElement: (tag) => new Element(tag) },
    alert: (message) => alerts.push(message),
    window: {
      addEventListener: noop,
      ccAuthorityChoice: require('./authority-choice'),
      ccAgentTokenView: require('./agent-token-view'),
      ccAudioModuleHealth: { createAudioModuleHealth: noop },
      ccQuickLinksView: { createQuickLinksView: noop },
      ccUsageView: { createUsageView: noop },
      ccPaneMaximize: { createPaneMaximizer: () => ({ handlePaneClosed: noop }) },
      ccClipboardConsumer: require('./clipboard-consumer'),
      ccReportFollowup: { createReportFollowup: noop },
      ccSessionResumeView: require('./session-resume-view'),
      ccTaskName: { validateTask: require('../task-name').validateTask },
      ccTTSSelection: { createSelectionMemory: noop, installMouseTrackingSelectionFallback: noop },
      ccVideoScoutUsage: require('./video-scout-usage-line'),
    },
    cc: { tlogReset: async () => {}, ...ipc },
    agentDom: { buildTermPane: terminalPane },
    analysisFocus: require('./analysis-focus'),
    videoModelPolicy: require('./video-model-policy'),
    videoRangeUi: require('./video-range-ui'),
    videoUrlCheck: require('./video-url-check'),
  });
  // Run the renderer with synthetic controls and IPC, without starting unrelated boot work.
  vm.runInContext(source.replace(/\nboot\(\);\s*$/, ''), context, { filename: 'app.js' });
  const run = (code) => vm.runInContext(code, context);
  control('#terminalGrid').style = {};
  Object.assign(context, {
    switchTab: noop,
    buildClaudeVideoSettings: noop,
    fillClaudeVideoSettings: noop,
    loadClaudeVideoSettings: noop,
    readVideoAnalysisFocus: () => ({}),
    readClaudeVideoSettings: () => ({}),
    refreshAgents: async () => {},
  });
  if (!ipc.ptyStart) context.openInAppTerminal = (options) => launches.push(options);
  run("Object.assign(state, { repo: '/synthetic/repo', chosenRole: 'video-scout' });");
  return { run, control, launches, alerts };
}

test('Gemini Video Scout hands off a double submission only once', async () => {
  const key = deferred();
  let keyChecks = 0;
  const app = renderer({ getGeminiKeyStatus: () => { keyChecks++; return key.promise; } });
  const first = app.run('createAgent()');
  const second = app.run('createAgent()');
  await tick();
  assert.equal(app.control('#modalCreate').disabled, true);
  key.resolve({ ok: true, hasKey: true });
  await Promise.all([first, second]);
  assert.equal(app.launches.length, 1, 'one user submission starts one pane');
  assert.equal(keyChecks, 1);
  assert.equal(app.control('#modalCreate').disabled, false);
});

test('a refused Gemini key check keeps the dialog open and allows a retry', async () => {
  let attempts = 0;
  const app = renderer({ getGeminiKeyStatus: async () => ++attempts === 1
    ? { ok: false, error: 'synthetic refusal' } : { ok: true, hasKey: true } });
  await app.run('createAgent()');
  assert.equal(app.launches.length, 0);
  assert.equal(app.control('#modal').classList.contains('hidden'), false);
  assert.equal(app.control('#modalCreate').disabled, false);
  assert.match(app.alerts[0], /could not check the Gemini key status/i);
  await app.run('createAgent()');
  assert.equal(app.launches.length, 1);
});

test('a cancelled Gemini key check cannot launch or reset the next submission', async () => {
  const cancelled = deferred();
  const current = deferred();
  let attempts = 0;
  const app = renderer({ getGeminiKeyStatus: () => (++attempts === 1 ? cancelled : current).promise });
  const first = app.run('createAgent()');
  await tick();
  app.run('closeModal()');
  app.run("openModal(); state.chosenRole = 'video-scout';");
  app.control('#taskName').value = 'https://www.youtube.com/watch?v=second';
  const second = app.run('createAgent()');
  await tick();
  cancelled.resolve({ ok: true, hasKey: true });
  await first;
  assert.equal(app.launches.length, 0);
  assert.equal(app.control('#modal').classList.contains('hidden'), false);
  assert.equal(app.control('#modalCreate').disabled, true);
  current.resolve({ ok: true, hasKey: true });
  await second;
  assert.equal(app.launches.length, 1);
  assert.match(app.launches[0].videoUrl, /v=second$/);
});

for (const provider of ['gemini', 'claude']) {
  test(provider + ' shows a field error for a malformed Video Scout URL before starting', async () => {
    let keyChecks = 0;
    const app = renderer({ getGeminiKeyStatus: async () => { keyChecks++; return { ok: true, hasKey: true }; } });
    app.control('#videoProviderSelect').value = provider;
    const input = app.control('#taskName');
    input.value = 'https://[invalid';
    const result = await Promise.allSettled([app.run('createAgent()')]);
    assert.equal(app.control('#modal').classList.contains('hidden'), false, provider + ' leaves the dialog open');
    assert.equal(result[0].status, 'fulfilled');
    assert.equal(input.focused, true);
    assert.match(app.control('#videoUrlError').textContent, /valid video URL/i);
    assert.equal(app.control('#videoUrlError').classList.contains('hidden'), false);
    assert.equal(app.launches.length, 0);
    assert.equal(keyChecks, 0);
  });
}

// Blue, 2026-12-05: an x.com link "just disappeared entirely". A site main.js would refuse is now
// refused in the dialog, under the URL field, before any pane or key check. (X itself is supported
// since his "Add it in 1.1" the same day; an unknown site still gets this refusal.)
for (const provider of ['gemini', 'claude']) {
  test(provider + ' refuses a link on an unsupported site in the dialog, naming the supported sites', async () => {
    let keyChecks = 0;
    const app = renderer({ getGeminiKeyStatus: async () => { keyChecks++; return { ok: true, hasKey: true }; } });
    app.control('#videoProviderSelect').value = provider;
    const input = app.control('#taskName');
    input.value = 'https://www.tiktok.com/@someone/video/1234567890';
    await app.run('createAgent()');
    assert.equal(app.control('#modal').classList.contains('hidden'), false, 'the dialog stays open');
    assert.equal(input.focused, true);
    const error = app.control('#videoUrlError');
    assert.equal(error.classList.contains('hidden'), false);
    assert.match(error.textContent, /www\.tiktok\.com/);
    assert.match(error.textContent, /YouTube, Vimeo or X/);
    assert.equal(input['aria-invalid'], 'true');
    assert.equal(app.launches.length, 0, 'no pane is created');
    assert.equal(keyChecks, 0);
    assert.equal(app.control('#modalCreate').disabled, false, 'a corrected link can be submitted');
    input.value = 'https://vimeo.com/123456';
    await app.run('createAgent()');
    assert.equal(app.launches.length, 1);
    assert.equal(error.classList.contains('hidden'), true, 'the error clears on a good launch');
  });
}

for (const provider of ['gemini', 'claude']) {
  test(provider + ' launches an X video post from the dialog (Blue, 2026-12-05: "Add it in 1.1")', async () => {
    const app = renderer({ getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }) });
    app.control('#videoProviderSelect').value = provider;
    app.control('#taskName').value = 'https://x.com/someone/status/1234567890';
    await app.run('createAgent()');
    assert.equal(app.control('#videoUrlError').classList.contains('hidden'), true, 'no field error');
    assert.equal(app.launches.length, 1);
    assert.equal(app.launches[0].videoUrl, 'https://x.com/someone/status/1234567890');
    assert.match(app.launches[0].title, /· x\.com$/);
    assert.equal(app.launches[0][provider === 'claude' ? 'claudeVideoScout' : 'videoScout'], true);
  });
}

test('the Video URL field names the supported sites', () => {
  const app = renderer();
  app.run("setTaskInputMode('video')");
  assert.match(app.control('#taskNameLabel').textContent, /Video URL.*\(YouTube, Vimeo or X\)/);
  assert.match(app.control('#taskName').placeholder, /youtu.*vimeo.*x\.com/i);
  app.run('setTaskInputMode(false)');
  assert.equal(app.control('#taskName').placeholder, 'e.g. search-bar');
});

// If main still refuses a Gemini launch (a renderer bypassed, or a check only main makes), the
// refusal is shown at the launch, not only in the Logs tab, even though the pane closes.
for (const [name, reason, expected] of [
  ['an unsupported site', 'invalid video URL', /YouTube, Vimeo or X/],
  ['another reason', 'Invalid media resolution "X"', /did not start: Invalid media resolution "X"/],
]) {
  test('a Gemini Video Scout start main refuses for ' + name + ' is shown in an alert', async () => {
    const starts = [];
    const app = ptyRenderer(starts, { getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }) });
    await app.run('createAgent()');
    for (let i = 0; i < 4 && !starts.length; i++) await tick();
    assert.equal(starts.length, 1, 'the launch reached main');
    assert.equal(starts[0].options.videoScout, true);
    assert.equal(app.alerts.length, 0, 'nothing is shown before main answers');
    starts[0].d.resolve({ ok: false, error: reason });
    await tick();
    await tick();
    assert.equal(app.alerts.length, 1);
    assert.match(app.alerts[0], expected);
    assert.match(app.control('#logView').textContent, /\[video-scout\] did not start/);
  });
}

test('the alert for a rejected start waits until the pane has cancelled the start', async () => {
  const starts = [];
  const kills = [];
  const app = ptyRenderer(starts, { getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }) }, kills);
  // Record what main had been sent at the moment the alert came up.
  const seen = [];
  app.run('globalThis').alert = (message) => seen.push({ message, kills: [...kills] });
  await app.run('createAgent()');
  for (let i = 0; i < 4 && !starts.length; i++) await tick();
  starts[0].d.reject(new Error('synthetic IPC rejection'));
  await tick();
  await tick();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].kills, ['pty1'], 'the cancel reached main before the alert blocked the window');
  assert.match(seen[0].message, /could not confirm the start\. Try again/);
});

test('a Gemini Video Scout launch that gets no pane at all is shown in an alert', async () => {
  const starts = [];
  const app = ptyRenderer(starts, {
    getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }),
    ptyReserve: async () => ({ ok: false, error: 'pane-id-limit' }),
  });
  await app.run('createAgent()');
  assert.equal(starts.length, 0, 'no start was requested');
  assert.equal(app.alerts.length, 1);
  assert.match(app.alerts[0], /could not open a pane for it\. Try again/);
  assert.match(app.control('#logView').textContent, /Pane reservation refused: pane-id-limit/);
  assert.match(app.control('#logView').textContent, /\[video-scout\] did not start: no pane could be opened/);
});

test('an accepted Gemini Video Scout start shows no alert', async () => {
  const starts = [];
  const app = ptyRenderer(starts, { getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }) });
  await app.run('createAgent()');
  for (let i = 0; i < 4 && !starts.length; i++) await tick();
  starts[0].d.resolve({ ok: true, id: starts[0].id });
  await tick();
  await tick();
  assert.equal(app.alerts.length, 0);
});

for (const role of ['plain', 'builder']) {
  test('pending ' + role + ' worktree launch uses the submitted options', async () => {
    const worktree = deferred();
    const requests = [];
    const app = renderer({ newAgent: (request) => { requests.push(request); return worktree.promise; } });
    app.run("Object.assign(state, { chosenCli: 'codex', hardTask: true, chosenRole: " + JSON.stringify(role) + ' });');
    app.control('#taskName').value = 'first-task';
    const first = app.run('createAgent()');
    await tick();
    // S73: the typed text is the optional display name; main makes the folder and branch id.
    assert.deepEqual({ ...requests[0] }, { repo: requests[0].repo, provider: role === 'plain' ? 'codex' : 'claude', name: 'first-task' });
    app.run("openModal(); state.chosenCli = 'claude';");
    app.control('#taskName').value = 'second-task';
    worktree.resolve({ ok: true, worktree: '/synthetic/first-task' });
    await first;
    assert.equal(app.control('#modal').classList.contains('hidden'), false);
    assert.equal(app.launches[0].worktree, '/synthetic/first-task');
    if (role === 'plain') {
      assert.equal(app.launches[0].cli, 'codex');
    } else {
      assert.equal(app.launches[0].model, 'opus');
      assert.equal(app.launches[0].effort, 'xhigh');
    }
  });
}

test('S73: a worktree agent sends its optional name and task text as typed, and neither when blank', async () => {
  const requests = [];
  const app = renderer({ newAgent: async (request) => { requests.push({ ...request }); return { ok: true, worktree: '/synthetic/abcdefgh', id: 'abcdefgh' }; } });
  app.run("Object.assign(state, { chosenRole: 'builder', repo: '/synthetic/repo' });");
  app.control('#taskName').value = '  Search bar "v2"  ';
  app.control('#agentTaskText').value = ' Add a search bar to the Library ';
  await app.run('createAgent()');
  assert.deepEqual(requests[0], { repo: '/synthetic/repo', provider: 'claude', name: 'Search bar "v2"', taskText: 'Add a search bar to the Library' });
  app.run('openModal()');
  app.control('#taskName').value = '';
  app.control('#agentTaskText').value = '';
  await app.run('createAgent()');
  assert.deepEqual(requests[1], { repo: '/synthetic/repo', provider: 'claude' }, 'blank fields are left out, never sent empty');
  assert.equal(app.launches.length, 2, 'both launch a pane in the new worktree');
  assert.equal(app.launches[1].worktree, '/synthetic/abcdefgh');
});

test('S73: a created agent whose record could not be saved shows main\'s warning in Logs and still starts', async () => {
  const warning = 'The agent was created, but its record could not be saved (agent-records-invalid), so its name and badge are not shown.';
  const app = renderer({ newAgent: async () => ({ ok: true, worktree: '/synthetic/abcdefgh', id: 'abcdefgh', warning }) });
  app.run("Object.assign(state, { chosenRole: 'builder', repo: '/synthetic/repo' });");
  app.control('#taskName').value = 'Warned';
  await app.run('createAgent()');
  assert.equal(app.launches.length, 1, 'the agent still starts');
  assert.match(app.control('#logView').textContent, /\[agent\] WARNING: The agent was created, but its record could not be saved \(agent-records-invalid\)/);
});

test('a rejected worktree request is logged with its reason and starts nothing', async () => {
  const app = renderer({ newAgent: async () => { throw new Error('synthetic IPC rejection'); } });
  app.run("Object.assign(state, { chosenRole: 'builder' });");
  app.control('#taskName').value = 'failed-task';
  await app.run('createAgent()');
  assert.equal(app.launches.length, 0);
  assert.equal(app.alerts.length, 1);
  assert.match(app.alerts[0], /could not create the worktree/i);
  assert.doesNotMatch(app.alerts[0], /may already exist/i, 'an IPC rejection is not reported as a name clash');
  assert.match(app.control('#logView').textContent, /could not create worktree for "failed-task": synthetic IPC rejection/);
});

test('a created worktree whose list refresh fails says so and starts nothing', async () => {
  const app = renderer({ newAgent: async () => ({ ok: true, worktree: '/synthetic/refresh-task' }) });
  app.run("Object.assign(state, { chosenRole: 'builder' });");
  app.run("refreshAgents = async () => { throw new Error('synthetic refresh failure'); };");
  app.control('#taskName').value = 'refresh-task';
  await app.run('createAgent()');
  assert.equal(app.launches.length, 0);
  assert.equal(app.alerts.length, 1);
  assert.match(app.alerts[0], /worktree was created/i);
  assert.match(app.control('#logView').textContent, /could not refresh the worktree list.*synthetic refresh failure/);
});

test('Gemini Video Scout with no stored key closes the dialog and points to the key field', async () => {
  const app = renderer({ getGeminiKeyStatus: async () => ({ ok: true, hasKey: false }) });
  await app.run('createAgent()');
  assert.equal(app.launches.length, 0);
  assert.equal(app.control('#modal').classList.contains('hidden'), true);
  assert.equal(app.control('#geminiKeyInput').focused, true);
  assert.match(app.control('#logView').textContent, /GEMINI_API_KEY not stored/);
  assert.equal(app.control('#modalCreate').disabled, false);
});

test('a Video Scout launch that throws is logged with its reason and can be retried', async () => {
  let resets = 0;
  const app = renderer({
    tlogReset: async () => { if (++resets === 1) throw new Error('synthetic timing failure'); },
    getGeminiKeyStatus: async () => ({ ok: true, hasKey: true }),
  });
  await app.run('createAgent()');
  assert.equal(app.launches.length, 0);
  assert.equal(app.alerts.length, 1);
  assert.match(app.alerts[0], /could not start Video Scout/i);
  assert.match(app.control('#logView').textContent, /\[video-scout\] launch failed: synthetic timing failure/);
  assert.equal(app.control('#modalCreate').disabled, false);
  await app.run('createAgent()');
  assert.equal(app.launches.length, 1, 'a second submission is accepted');
});

for (const action of ['Resume', 'Start fresh']) {
  test(action + ' keeps the recovery offer until a PTY acknowledges startup', async () => {
    const failed = deferred();
    const retry = deferred();
    const dismissals = [];
    const starts = [];
    const row = { sessionId: 'synthetic-session', worktree: '/synthetic/recovery' };
    let reserved = 0;
    const app = renderer({
      sessionResumeOffer: async () => ({ ok: true, rows: [row] }),
      sessionResumeDismiss: async (id) => { dismissals.push(id); return { ok: true }; },
      // Main reserves the pane id first (PR #325), then acknowledges the start for that id.
      ptyReserve: async () => ({ ok: true, id: 'pty' + (++reserved) }),
      ptyRelease: noop,
      ptyKill: noop,
      ptyResize: noop,
      ptyStart: (id, options) => { starts.push({ id, ...options }); return (starts.length === 1 ? failed : retry).promise; },
    });
    await app.run('offerResume()');
    const host = app.control('#resumeHost');
    const pending = host.button(action).onclick();
    await tick();
    assert.ok(host.button(action), 'the offer is still visible while startup is pending');
    assert.equal(host.button('Resume').disabled, true);
    assert.equal(host.button('Start fresh').disabled, true);
    assert.equal(starts.length, 1);
    assert.equal(starts[0].resumeSessionId, action === 'Resume' ? row.sessionId : undefined);
    assert.deepEqual(dismissals, []);
    if (action === 'Resume') failed.resolve({ ok: false, error: 'synthetic refusal' });
    else failed.reject(new Error('synthetic IPC rejection'));
    await pending;
    assert.ok(host.button(action), 'the offer is still available after startup fails');
    assert.match(host.textContent, /could not start this pane/i);
    assert.equal(host.button(action).disabled, false);
    const started = host.button(action).onclick();
    await tick();
    assert.deepEqual(dismissals, []);
    retry.resolve({ ok: true, id: starts[1].id });
    await started;
    assert.equal(host.button(action), undefined);
    assert.deepEqual(dismissals, action === 'Start fresh' ? [row.sessionId] : []);
  });
}

// PR #325 + #353: openInAppTerminal returns the pane id (the Dockview host's contract), and session
// recovery gets main's acknowledgement through the onStarted callback instead of the return value.
function ptyRenderer(starts, extra = {}, kills = []) {
  let reserved = 0;
  return renderer({
    ptyReserve: async () => ({ ok: true, id: 'pty' + (++reserved) }),
    ptyRelease: noop,
    ptyKill: (id) => kills.push(id),
    ptyResize: noop,
    ptyStart: (id, options) => { const d = deferred(); starts.push({ id, options, d }); return d.promise; },
    ...extra,
  });
}

test('the Dockview host gets the reserved pane id before main acknowledges the start', async () => {
  assert.match(source, /createTerminalPane: \(\) => openInAppTerminal\(\{\}\),/,
    'the Dockview host creates panes through openInAppTerminal and uses its return value');
  const starts = [];
  const app = ptyRenderer(starts);
  const id = await app.run('openInAppTerminal({})');
  assert.equal(id, 'pty1', 'the return value is the pane id, not the start result');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].id, 'pty1');
  starts[0].d.resolve({ ok: true, id: 'pty1' });
  await tick();
});

test('a refused reservation returns null and never calls onStarted', async () => {
  const starts = [];
  const app = ptyRenderer(starts, { ptyReserve: async () => ({ ok: false, error: 'synthetic refusal' }) });
  app.run('globalThis.acks = [];');
  const id = await app.run('openInAppTerminal({ onStarted: (r) => acks.push(r) })');
  assert.equal(id, null);
  assert.equal(starts.length, 0, 'no PTY is requested without a reservation');
  await tick();
  assert.equal(app.run('acks.length'), 0);
});

// The last column is the ptyKill calls expected: main already retired a refused start, but after a
// rejected invoke or an answer for another pane the renderer must close what main may have started.
for (const [name, settle, expected, expectedKills] of [
  ['an acknowledged start', (d) => d.resolve({ ok: true, id: 'pty1' }), { ok: true, id: 'pty1' }, []],
  ['a refused start', (d) => d.resolve({ ok: false, error: 'synthetic refusal' }), { ok: false, error: 'synthetic refusal' }, []],
  ['a start for another pane id', (d) => d.resolve({ ok: true, id: 'pty9' }), { ok: false, error: 'unexpected-response' }, ['pty1']],
  ['a rejected start', (d) => d.reject(new Error('synthetic IPC rejection')), { ok: false, error: 'ipc-rejected' }, ['pty1']],
]) {
  test('onStarted is called exactly once for ' + name, async () => {
    const starts = [];
    const kills = [];
    const app = ptyRenderer(starts, {}, kills);
    app.run('globalThis.acks = [];');
    const id = await app.run('openInAppTerminal({ onStarted: (r) => acks.push(r) })');
    assert.equal(id, 'pty1');
    assert.equal(app.run('acks.length'), 0, 'nothing is acknowledged before main answers');
    settle(starts[0].d);
    await tick();
    await tick();
    assert.equal(app.run('JSON.stringify(acks)'), JSON.stringify([expected]));
    assert.deepEqual(kills, expectedKills, 'ptyKill is sent exactly when main may hold an unowned process');
  });
}

test('large terminal input is sent in order, in chunks under main\'s 64 KB write bound', () => {
  const writes = [];
  const app = renderer({ ptyWrite: (id, data) => writes.push({ id, data }) });
  const ascii = 'a'.repeat(40000);
  app.run('ptyWriteChunked')('pty1', ascii);
  assert.ok(writes.length > 1, 'a 40,000-character paste is split');
  assert.equal(writes.map((w) => w.data).join(''), ascii, 'the chunks rebuild the input in order');
  assert.ok(writes.every((w) => w.id === 'pty1' && Buffer.byteLength(w.data, 'utf8') <= 64 * 1024));
  writes.length = 0;
  // A surrogate pair straddling a chunk boundary stays whole.
  const emoji = 'b'.repeat(16383) + '\u{1F600}' + 'c'.repeat(10);
  app.run('ptyWriteChunked')('pty1', emoji);
  assert.equal(writes.map((w) => w.data).join(''), emoji);
  assert.ok(writes.every((w) => Buffer.from(w.data, 'utf8').toString('utf8') === w.data), 'no chunk splits a surrogate pair');
  writes.length = 0;
  const wide = '\u20ac'.repeat(30000); // 3 UTF-8 bytes each, 90,000 bytes in all
  app.run('ptyWriteChunked')('pty1', wide);
  assert.ok(writes.every((w) => Buffer.byteLength(w.data, 'utf8') <= 64 * 1024), 'multi-byte input stays under the bound');
  assert.equal(writes.map((w) => w.data).join(''), wide);
  writes.length = 0;
  app.run('ptyWriteChunked')('pty1', 'ls\r');
  assert.deepEqual(writes, [{ id: 'pty1', data: 'ls\r' }], 'ordinary keystrokes go through as one write');
});

test('a recovery launch whose start answers for another pane keeps the offer', async () => {
  const starts = [];
  const dismissals = [];
  const row = { sessionId: 'synthetic-session', worktree: '/synthetic/recovery' };
  const app = ptyRenderer(starts, {
    sessionResumeOffer: async () => ({ ok: true, rows: [row] }),
    sessionResumeDismiss: async (id) => { dismissals.push(id); return { ok: true }; },
  });
  await app.run('offerResume()');
  const host = app.control('#resumeHost');
  const pending = host.button('Start fresh').onclick();
  await tick();
  starts[0].d.resolve({ ok: true, id: 'pty9' });
  await pending;
  assert.ok(host.button('Start fresh'), 'a mismatched acknowledgement does not count as started');
  assert.deepEqual(dismissals, []);
});

test('a recovery launch with no pane keeps the offer without waiting for an acknowledgement', async () => {
  const starts = [];
  const dismissals = [];
  const row = { sessionId: 'synthetic-session', worktree: '/synthetic/recovery' };
  const app = ptyRenderer(starts, {
    ptyReserve: async () => ({ ok: false, error: 'synthetic refusal' }),
    sessionResumeOffer: async () => ({ ok: true, rows: [row] }),
    sessionResumeDismiss: async (id) => { dismissals.push(id); return { ok: true }; },
  });
  await app.run('offerResume()');
  const host = app.control('#resumeHost');
  await host.button('Resume').onclick();
  assert.equal(starts.length, 0);
  assert.ok(host.button('Resume'), 'the offer is still available');
  assert.equal(host.button('Resume').disabled, false);
  assert.deepEqual(dismissals, []);
});
