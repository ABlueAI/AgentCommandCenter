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
  onKey() { return { dispose: noop }; } // #510: the pane listens for Blue's keys to stop the mode switch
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
  const windowListeners = [];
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
      addEventListener: (type, fn, capture) => windowListeners.push({ type, fn, capture }),
      removeEventListener: (type, fn, capture) => {
        const at = windowListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture);
        if (at >= 0) windowListeners.splice(at, 1);
      },
      ccClickRefusal: require('./click-refusal'),
      ccAuthorityChoice: require('./authority-choice'),
      ccAgentTokenView: require('./agent-token-view'),
      ccAudioModuleHealth: { createAudioModuleHealth: noop },
      ccQuickLinksView: { createQuickLinksView: noop },
      ccAppsView: { createAppsView: () => ({ mount: noop, refresh: noop, paneClosed: noop }) },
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
    branchStatusView: require('./branch-status-view'),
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
  return { run, control, launches, alerts, windowListeners };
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

// Issue #1156: main holds a reservation back while it reads Claude Code's version, and the apps pane
// must open within 3 seconds of Blue's click, so only a pane that starts Claude Code says so.
test('only a pane that starts Claude Code with apps off asks main to check its version first', async () => {
  const asked = [];
  const app = ptyRenderer([], { ptyReserve: async (...args) => { asked.push(args); return { ok: false, error: 'synthetic refusal' }; } });
  for (const [opts, want] of [
    ["{ cli: 'claude' }", true],
    ["{ worktree: '/synthetic/wt', role: 'builder', cli: 'claude' }", true],
    [`{ cli: 'claude', title: 'Composer', laneRequestId: '${'a'.repeat(32)}' }`, true],
    ["{ appsPane: { repo: '/synthetic/repo' }, title: 'Apps pane' }", false],
    ['{}', false],
    ["{ cli: 'codex' }", false],
    ["{ cli: 'gemini' }", false],
    ["{ role: 'video-scout', cli: 'gemini', videoScout: true }", false],
    ["{ role: 'video-scout', cli: 'claude', claudeVideoScout: true }", false],
  ]) {
    await app.run(`openInAppTerminal(${opts})`);
    assert.deepEqual(asked.pop(), [want], opts);
  }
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

// #503 and #517: the High launch notice, through the real openInAppTerminal and pane-header.js. It
// reaches the Logs tab once main acknowledges the start, and only for a Claude pane that can edit or
// run commands: never for a read-only role, another level, or a start main refused.
const NOTICE = require('./pane-header').HIGH_LAUNCH_NOTICE.trim();
for (const [name, authority, opts, answer, expected] of [
  ['a High bare Claude pane, acknowledged', 'high', { cli: 'claude' }, { ok: true, id: 'pty1' }, 1],
  ['a High Builder pane, acknowledged', 'high', { role: 'builder', cli: 'claude' }, { ok: true, id: 'pty1' }, 1],
  ['a High Builder pane main refused', 'high', { role: 'builder', cli: 'claude' }, { ok: false, error: 'synthetic refusal' }, 0],
  ['a High Reviewer pane (read-only), acknowledged', 'high', { role: 'reviewer', cli: 'claude' }, { ok: true, id: 'pty1' }, 0],
  ['a High Codebase Scout pane (read-only), acknowledged', 'high', { role: 'codebase-scout', cli: 'claude' }, { ok: true, id: 'pty1' }, 0],
  ['a High Web Scout pane (fenced), acknowledged', 'high', { role: 'web-scout', cli: 'claude' }, { ok: true, id: 'pty1' }, 0],
  ['a Medium Builder pane, acknowledged', 'medium', { role: 'builder', cli: 'claude' }, { ok: true, id: 'pty1' }, 0],
  ['a High Codex pane, acknowledged', 'high', { cli: 'codex' }, { ok: true, id: 'pty1' }, 0],
]) {
  test(`the High launch notice: ${expected ? 'logged' : 'not logged'} for ${name}`, async () => {
    const starts = [];
    const app = ptyRenderer(starts);
    app.run('(header) => { window.ccPaneHeader = header; }')(require('./pane-header'));
    app.run(`state.authority = ${JSON.stringify(authority)};`);
    const id = await app.run(`openInAppTerminal(${JSON.stringify(opts)})`);
    assert.equal(id, 'pty1');
    assert.equal(starts[0].options.authority, authority, 'the start sends the level');
    const count = () => app.control('#logView').textContent.split(NOTICE).length - 1;
    assert.equal(count(), 0, 'nothing is logged before main answers');
    starts[0].d.resolve(answer);
    await tick();
    await tick();
    assert.equal(count(), expected);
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

// S19 (PR #321, merged with #353's launch dialogs): Pause all holds new panes back on every launch
// and resume path main now has. openInAppTerminal is the one funnel (New agent's launches, + Shell,
// the Agents list, the Reviewer, Video Scout and the Dockview host's createTerminalPane); Resume and
// Start fresh refuse in their own launch() first, so the recovery offer stays; and createAgent
// refuses before any launch step runs.
function pauseOn(app) {
  app.run('globalThis.refused = []; pauseAll = { refuseStart: (what) => { refused.push(what); return true; } };');
}

test('S19: while Pause all is on, openInAppTerminal refuses before a pane id is reserved', async () => {
  const starts = [];
  let reserves = 0;
  const app = ptyRenderer(starts, { ptyReserve: async () => { reserves += 1; return { ok: true, id: 'pty' + reserves }; } });
  pauseOn(app);
  app.run('globalThis.acks = [];');
  for (const [opts, label] of [
    ['{}', 'a shell'],
    ["{ worktree: '/synthetic/wt', cli: 'codex' }", 'a shell'],
    ["{ worktree: '/synthetic/wt', role: 'builder', cli: 'claude' }", 'Builder'],
    ["{ worktree: '/synthetic/wt', role: 'reviewer', cli: 'claude', initialPrompt: 'x' }", 'Reviewer'],
    ["{ role: 'video-scout', videoScout: true, videoUrl: 'https://www.youtube.com/watch?v=synthetic' }", 'Video Scout'],
    ["{ role: 'video-scout', claudeVideoScout: true, videoUrl: 'https://www.youtube.com/watch?v=synthetic' }", 'Video Scout'],
    ["{ worktree: '/synthetic/wt', role: 'builder', cli: 'claude', resumeSessionId: 'synthetic-session', onStarted: (r) => acks.push(r) }", 'Builder'],
  ]) {
    const id = await app.run(`openInAppTerminal(${opts})`);
    assert.equal(id, null, `refused launch returns no pane id: ${opts}`);
    assert.equal(app.run('refused[refused.length - 1]'), app.run(`(ROLES[(${opts}).role] || {}).label`) || label);
  }
  assert.equal(reserves, 0, 'no pane id is reserved while paused');
  assert.equal(starts.length, 0, 'no PTY is requested while paused');
  await tick();
  assert.equal(app.run('acks.length'), 0, 'a refused launch is never acknowledged');
  // The Dockview host's new pane goes through the same funnel, so it is refused the same way.
  assert.match(source, /createTerminalPane: \(\) => openInAppTerminal\(\{\}\),/);
  // The gate is the first statement, above the Maximum cloud route and the reservation.
  const body = source.slice(source.indexOf('async function openInAppTerminal('));
  const gate = body.indexOf('pauseAll.refuseStart(');
  assert.ok(gate > -1 && gate < body.indexOf('routeLaunch(') && gate < body.indexOf('cc.ptyReserve('));
  // Resume all: the same call now reserves and starts.
  app.run('pauseAll = null;');
  assert.equal(await app.run('openInAppTerminal({})'), 'pty1');
  assert.equal(starts.length, 1);
});

test('S19: Pause all turned on while the pane id is being reserved refuses and releases the id', async () => {
  const starts = [];
  const released = [];
  const reservation = deferred();
  const app = ptyRenderer(starts, { ptyReserve: () => reservation.promise, ptyRelease: (id) => released.push(id) });
  app.run('globalThis.acks = [];');
  const pending = app.run("openInAppTerminal({ worktree: '/synthetic/wt', role: 'builder', cli: 'claude', onStarted: (r) => acks.push(r) })");
  await tick();
  pauseOn(app); // Blue presses Pause all while main is still answering pty-reserve.
  reservation.resolve({ ok: true, id: 'pty7' });
  assert.equal(await pending, null, 'no pane id is returned');
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(refused)')), ['Builder']);
  assert.equal(starts.length, 0, 'no PTY is requested');
  assert.deepEqual(released, ['pty7'], 'the reserved id goes back to main');
  assert.equal(app.run('terms.has("pty7")'), false, 'no pane is built');
  await tick();
  assert.equal(app.run('acks.length'), 0, 'a refused launch is never acknowledged');
});

for (const action of ['Resume', 'Start fresh']) {
  test('S19: ' + action + ' while Pause all is on starts nothing and keeps the offer', async () => {
    const starts = [];
    const dismissals = [];
    let reserves = 0;
    const row = { sessionId: 'synthetic-session', worktree: '/synthetic/recovery' };
    const app = ptyRenderer(starts, {
      ptyReserve: async () => { reserves += 1; return { ok: true, id: 'pty' + reserves }; },
      sessionResumeOffer: async () => ({ ok: true, rows: [row] }),
      sessionResumeDismiss: async (id) => { dismissals.push(id); return { ok: true }; },
    });
    pauseOn(app);
    await app.run('offerResume()');
    const host = app.control('#resumeHost');
    await host.button(action).onclick();
    assert.deepEqual(JSON.parse(app.run('JSON.stringify(refused)')), [action === 'Resume' ? 'a resumed pane' : 'a fresh pane']);
    assert.equal(reserves, 0);
    assert.equal(starts.length, 0);
    assert.deepEqual(dismissals, [], 'the session is not dismissed');
    assert.ok(host.button(action), 'the row stays on offer');
    assert.equal(host.button(action).disabled, false);
    // After Resume all, the same row starts and (for Start fresh) is dismissed once started.
    app.run('pauseAll = null;');
    const started = host.button(action).onclick();
    await tick();
    assert.equal(starts.length, 1);
    assert.equal(starts[0].options.resumeSessionId, action === 'Resume' ? row.sessionId : undefined);
    starts[0].d.resolve({ ok: true, id: starts[0].id });
    await started;
    assert.deepEqual(dismissals, action === 'Start fresh' ? [row.sessionId] : []);
  });

  test('S19: ' + action + ' at Maximum starts nothing and keeps the offer', async () => {
    const starts = [];
    const dismissals = [];
    let reserves = 0;
    const row = { sessionId: 'synthetic-session', worktree: '/synthetic/recovery' };
    const app = ptyRenderer(starts, {
      ptyReserve: async () => { reserves += 1; return { ok: true, id: 'pty' + reserves }; },
      sessionResumeOffer: async () => ({ ok: true, rows: [row] }),
      sessionResumeDismiss: async (id) => { dismissals.push(id); return { ok: true }; },
      openExternal: async () => { throw new Error('a recovery launch must not open a cloud session'); },
    });
    app.run("state.authority = 'maximum'; globalThis.logs = []; appendLog = (line) => logs.push(line);");
    await app.run('offerResume()');
    const host = app.control('#resumeHost');
    await host.button(action).onclick();
    assert.equal(reserves, 0);
    assert.equal(starts.length, 0);
    assert.deepEqual(dismissals, []);
    assert.ok(host.button(action), 'the row stays on offer');
    assert.match(app.run("logs.join('')"), /Maximum starts no local Claude pane/);
  });
}

for (const role of ['builder', 'plain', 'reviewer', 'codebase-scout', 'web-scout', 'page-reader', 'video-scout']) {
  test('S19: New agent (' + role + ') while Pause all is on refuses before any launch step', async () => {
    const calls = [];
    const record = (name) => async () => { calls.push(name); return { ok: false, error: 'must not be called' }; };
    const app = renderer({
      tlogReset: record('tlogReset'), newAgent: record('newAgent'), verifyFence: record('verifyFence'),
      ensureOutputDir: record('ensureOutputDir'), pageReaderPrepare: record('pageReaderPrepare'),
      getGeminiKeyStatus: record('getGeminiKeyStatus'), reviewerPrepare: record('reviewerPrepare'),
    });
    app.control('#taskName').value = role === 'page-reader' ? 'https://example.com/page' : (role === 'video-scout' ? 'https://www.youtube.com/watch?v=synthetic' : 'synthetic-task');
    app.run(`state.chosenRole = ${JSON.stringify(role)};`);
    pauseOn(app);
    await app.run('createAgent()');
    assert.deepEqual(JSON.parse(app.run('JSON.stringify(refused)')), ['a new agent']);
    assert.deepEqual(calls, [], 'no IPC call runs: no log reset, worktree, fence, sandbox, page or key check');
    assert.equal(app.launches.length, 0, 'nothing is launched');
    assert.equal(app.run('videoSubmission'), null, 'no Video Scout submission is held');
  });
}

// Codex on 270eeef: a pause saved from the last run must hold before any launch control works. boot()
// builds Pause all and restores the saved pause (connectPauseAll) right after startShell(), with no
// await in between, so wireUi(), offerResume() and every later await come after it. Removing the move
// fails this test.
test('S19: a saved pause is restored before boot wires a launch control or awaits anything', () => {
  const boot = source.slice(source.indexOf('async function boot('));
  const shellAt = boot.indexOf('startShell(s);');
  const createAt = boot.indexOf('pauseAll = window.ccPauseAll');
  const connectAt = boot.indexOf('connectPauseAll();');
  assert.ok(shellAt > -1 && createAt > shellAt && connectAt > createAt, 'Pause all is built and connected after the shell starts');
  const firstAwaitAfterShell = boot.indexOf('await ', shellAt);
  assert.ok(connectAt < firstAwaitAfterShell, 'and before the first await after startShell()');
  assert.ok(connectAt < boot.indexOf('wireUi();'), 'before the launch controls are wired');
  assert.ok(connectAt < boot.indexOf('await offerResume();'), 'and before the Resume offer');
  assert.equal(source.split('pauseAll = window.ccPauseAll').length, 2, 'Pause all is built in one place only');
  assert.equal(source.split('connectPauseAll();').length, 2, 'and connected once');
});

// #836: the pause hold follows the shell's own state. A 'mako-shell-change' event anyone can dispatch,
// with pausedSince cleared in its detail, lifts nothing while the shell is still paused; Blue's own
// Resume all click (which changes the shell's state, shell-nav.js onBlueClick) still lifts it.
test('#836: a forged shell event cannot lift the pause hold; the shell state change does', () => {
  const app = renderer({});
  app.run(`
    globalThis.shellListeners = []; globalThis.pauseCalls = []; globalThis.fakeShellState = { pausedSince: '2026-12-24T10:00:00.000Z' };
    window.addEventListener = (type, fn) => { if (type === 'mako-shell-change') shellListeners.push(fn); };
    shell = { getState: () => ({ pausedSince: fakeShellState.pausedSince }), enableSwitch: () => {} };
    pauseAll = { setPaused: (since, opts) => { pauseCalls.push(since); } };
    connectPauseAll();
    for (const fn of shellListeners) fn({ detail: { pausedSince: null } });
  `);
  assert.deepEqual(app.run('JSON.stringify(pauseCalls)'), JSON.stringify(['2026-12-24T10:00:00.000Z', '2026-12-24T10:00:00.000Z']), 'the forged event keeps the hold on');
  app.run(`fakeShellState.pausedSince = null; for (const fn of shellListeners) fn({ detail: { pausedSince: '2026-12-24T10:00:00.000Z' } });`);
  assert.equal(app.run('pauseCalls[pauseCalls.length - 1]'), null, 'once the shell itself is resumed, the hold lifts, whatever the detail says');
});

// Codex on 270eeef: in the classic grid, another pane maximized keeps the jump's pane at display:none,
// so the Needs you chip and F8 give the grid back before focusing it.
function stripRenderer() {
  const app = renderer({});
  app.run(`
    globalThis.restores = []; globalThis.focused = [];
    paneMaximizer.maximizedId = null;
    paneMaximizer.restore = (why) => { restores.push(why); paneMaximizer.maximizedId = null; return true; };
    for (const id of ['pty1', 'pty2']) terms.set(id, { term: { focus: () => focused.push(id) }, pane: null });
  `);
  // focusPaneFromStrip lives inside boot(), which this harness doesn't run: load the real function.
  const start = source.indexOf('function focusPaneFromStrip(');
  app.run(source.slice(start, source.indexOf('\nconst needsYouHost', start)));
  const tab = app.control('.tab[data-tab="terminals"]');
  tab.onclick = noop;
  tab.click = noop;
  return app;
}

test('S19: the Needs you jump restores a classic grid maximized on another pane', () => {
  const app = stripRenderer();
  app.run("paneMaximizer.maximizedId = 'pty1';");
  assert.equal(app.run("focusPaneFromStrip('pty2')"), true);
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(restores)')), ['needs-you-jump'], 'the grid comes back');
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(focused)')), ['pty2'], 'and the pane is focused');
  assert.equal(app.run('activeTermId'), 'pty2');
});

test('S19: the Needs you jump keeps a maximize on the same pane, and nothing when none is maximized', () => {
  const app = stripRenderer();
  app.run("paneMaximizer.maximizedId = 'pty2';");
  assert.equal(app.run("focusPaneFromStrip('pty2')"), true);
  app.run('paneMaximizer.maximizedId = null;');
  assert.equal(app.run("focusPaneFromStrip('pty1')"), true);
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(restores)')), [], 'nothing is restored');
  assert.deepEqual(JSON.parse(app.run('JSON.stringify(focused)')), ['pty2', 'pty1']);
});

// The first screen's "N panes to resume" button (#resumeBanner; Blue, 2026-12-23: "there is
// nothing to resume"). Its click must focus a Resume button, never the offer's "Not now".
function resumeApp() {
  const app = renderer();
  app.run('globalThis.logs = []; appendLog = (line) => logs.push(line);');
  const tab = app.control('.tab[data-tab="terminals"]');
  let clicks = 0;
  tab.onclick = () => { clicks++; };
  tab.click = () => tab.onclick();
  const host = app.control('#resumeHost');
  const selectors = new Map();
  host.querySelector = (sel) => selectors.get(sel) || null;
  return { app, host, selectors, clicks: () => clicks };
}

test('the resume banner is hidden at 0 and names the count otherwise', () => {
  const { app } = resumeApp();
  app.run('showResumeBanner(0)');
  assert.equal(app.control('#resumeBanner').hidden, true);
  assert.equal(app.control('#resumeBannerBtn').textContent, '');
  app.run('showResumeBanner(1)');
  assert.equal(app.control('#resumeBanner').hidden, false);
  assert.equal(app.control('#resumeBannerBtn').textContent, '1 pane to resume');
  app.run('showResumeBanner(3)');
  assert.equal(app.control('#resumeBannerBtn').textContent, '3 panes to resume');
});

test('the resume banner opens Terminals and focuses the first enabled Resume button', () => {
  const { app, selectors, clicks } = resumeApp();
  const resume = new Element('button');
  resume.scrollIntoView = noop;
  selectors.set('.resume-row button.accent:not([disabled])', resume);
  assert.equal(app.run('openResumeOffer()'), true);
  assert.equal(clicks(), 1, 'the Terminals tab button is pressed');
  assert.equal(resume.focused, true);
});

test('the resume banner says why when no Resume button can be pressed', () => {
  const { app, selectors } = resumeApp();
  selectors.set('.resume-row button.accent', new Element('button'));
  assert.equal(app.run('openResumeOffer()'), false);
  assert.match(app.run('logs.join("")'), /\[resume\] a pane is still starting/);
  selectors.clear();
  assert.equal(app.run('openResumeOffer()'), false);
  assert.match(app.run('logs.join("")'), /\[resume\] nothing left to resume/);
});

// Item 3a (2026-12-25; docs/DESIGN-BRIEF-1.1.md 3.6): Esc closes the New agent window through the
// real openModal and closeModal, never reaches the pane behind, and does nothing mid-creation.
test('Esc closes the New agent window, but not while an agent is being created', async () => {
  const key = deferred();
  const app = renderer({ getGeminiKeyStatus: () => key.promise });
  const esc = () => {
    const e = { key: 'Escape', prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    for (const l of app.windowListeners.filter((x) => x.type === 'keydown' && x.capture === true)) l.fn(e);
    return e;
  };
  const before = app.windowListeners.length;
  app.run('openModal()');
  assert.equal(app.windowListeners.length, before + 1, 'one key listener, on window\'s capture phase');
  assert.equal(app.windowListeners.at(-1).type === 'keydown' && app.windowListeners.at(-1).capture, true);
  app.run('openModal()');
  assert.equal(app.windowListeners.length, before + 1, 'opening again adds no second listener');
  let e = esc();
  assert.equal(app.control('#modal').classList.contains('hidden'), true, 'Esc closes it');
  assert.equal(e.prevented && e.stopped, true, 'and stops there');
  assert.equal(app.windowListeners.length, before, 'closing removes the listener, so Esc reaches panes again');
  app.run("openModal(); state.chosenRole = 'video-scout';");
  app.control('#taskName').value = 'https://www.youtube.com/watch?v=synthetic';
  const creating = app.run('trackAgentCreate(createAgent())');
  await tick();
  assert.equal(app.control('#modal').classList.contains('hidden'), false, 'the window is open while the key check waits');
  e = esc();
  assert.equal(app.control('#modal').classList.contains('hidden'), false, 'mid-creation, Esc does nothing');
  assert.equal(e.stopped, true, 'and still never reaches the pane behind');
  key.resolve({ ok: true, hasKey: true });
  await creating;
  assert.equal(app.launches.length, 1);
});

const escKey = (app) => {
  const e = { key: 'Escape', prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
  for (const l of app.windowListeners.filter((x) => x.type === 'keydown' && x.capture === true)) l.fn(e);
  return e;
};

test('Esc waits for a Create click that keeps the window open, then closes it again', async () => {
  const timing = deferred();
  const app = renderer({ tlogReset: () => timing.promise });
  app.run('openModal()');
  app.run("state.chosenRole = 'page-reader';");
  app.control('#taskName').value = 'not a page link';
  const creating = app.run('trackAgentCreate(createAgent())');
  await tick();
  escKey(app);
  assert.equal(app.control('#modal').classList.contains('hidden'), false, 'mid-creation (no Video Scout), Esc does nothing');
  timing.resolve();
  await creating;
  assert.match(app.alerts.at(-1), /page URL/, 'the start refused with its reason, the window still open');
  assert.equal(app.control('#modal').classList.contains('hidden'), false);
  escKey(app);
  assert.equal(app.control('#modal').classList.contains('hidden'), true, 'once the click settles, Esc closes the window');
});

test('a start whose window already closed never holds Esc in the next opening', async () => {
  const timing = deferred();
  const app = renderer({ tlogReset: () => timing.promise });
  app.run('openModal()');
  app.run("state.chosenRole = 'builder';");
  app.control('#taskName').value = 'slow-task';
  const creating = app.run('trackAgentCreate(createAgent())');
  await tick();
  assert.equal(app.control('#modal').classList.contains('hidden'), true, 'a worktree agent closes the window at once');
  app.run('openModal()');
  escKey(app);
  assert.equal(app.control('#modal').classList.contains('hidden'), true, 'the reopened window closes on Esc while the earlier start still runs');
  timing.reject(new Error('synthetic timing stop'));
  await creating;
});

// Review run 2 (2026-12-25): an old refusal never comes back beside a row that is shown again.
test('a refusal line is cleared when its key or token row is shown again', () => {
  const app = renderer();
  const R = require('./click-refusal');
  for (const id of ['#geminiKeyStatus', '#geminiKeyClearStatus', '#agentTokenClearStatus']) R.show(app.control(id), 'Not cleared: synthetic refusal.');
  app.run('updateKeyBanner({ hasKey: false })');
  for (const id of ['#geminiKeyStatus', '#geminiKeyClearStatus']) {
    assert.equal(app.control(id).classList.contains('hidden'), true, `${id} is hidden after Change`);
    assert.equal(app.control(id).textContent, '', `${id} is empty after Change`);
  }
  assert.equal(app.control('#agentTokenClearStatus').classList.contains('hidden'), false, 'the token line waits for its own row');
  app.run('agentTokenStatusCheck.update({ ok: true, hasToken: true })');
  assert.equal(app.control('#agentTokenClearStatus').classList.contains('hidden'), true, 'the token line is hidden once its row is shown again');
  assert.equal(app.control('#agentTokenClearStatus').textContent, '');
});
