'use strict';
// Run: node app/renderer/launch-crew.test.js
// S47 piece 1: starting a saved crew pane by pane (launch-crew.js), and app.js's wiring of it to the
// New Agent dialog's own worktree launch (launchWorktreeAgent), run in a vm with stand-ins for main.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('./launch-crew');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const CREW = {
  id: 'trio', label: 'Trio',
  panes: [
    { role: 'builder', cli: 'claude', hard: true, name: 'Lead' },
    { role: 'builder', cli: 'claude', hard: false },
    { role: 'plain', cli: 'codex' },
  ],
};

function setup(opts = {}) {
  const calls = [], logs = [], refusals = [];
  let active = 0, maxActive = 0;
  const launcher = L.createCrewLauncher({
    launchOne: async (pane) => {
      active += 1; maxActive = Math.max(maxActive, active);
      calls.push(pane);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      if (opts.throwAt === calls.length) throw new Error('boom');
      return opts.failAt === calls.length ? false : (opts.truthy ? 'yes' : true);
    },
    refuseStart: (what) => { refusals.push(what); return opts.pauseAt === refusals.length; },
    log: (l) => logs.push(l),
  });
  return { launcher, calls, logs, refusals, maxActive: () => maxActive };
}

async function main() {
  process.stdout.write('\nrunning a crew\n');
  {
    const t = setup();
    const r = await t.launcher.run(CREW);
    eq(r, { ok: true, started: 3, notStarted: [], reason: null }, 'every pane starts');
    eq(t.calls, CREW.panes, 'each pane is handed over exactly as main checked it, in order');
    eq(t.maxActive(), 1, 'panes start one after another, never in parallel');
    eq(t.refusals.length, 3, 'Pause all is asked before every pane');
    assert(t.logs.some((l) => l.includes('"Trio" started: 3 of 3')), 'Logs say the crew started');
  }
  {
    const t = setup({ failAt: 2 });
    const r = await t.launcher.run(CREW);
    eq(r, { ok: false, started: 1, notStarted: ['pane 2 (builder)', 'pane 3 (plain codex)'], reason: 'pane-failed' },
      'the first failed pane stops the crew and the rest are named');
    eq(t.calls.length, 2, 'no pane after the failed one is launched');
    assert(t.logs.some((l) => l.includes('stopped "Trio" after 1 of 3')), 'Logs say where it stopped');
  }
  {
    const t = setup({ throwAt: 1 });
    const r = await t.launcher.run(CREW);
    eq([r.ok, r.started, r.reason, t.calls.length], [false, 0, 'pane-failed', 1], 'a launch that throws stops the crew too');
    assert(t.logs.some((l) => l.includes('threw: boom')), 'and its error is in Logs');
  }
  {
    const t = setup({ truthy: true });
    const r = await t.launcher.run(CREW);
    eq([r.ok, t.calls.length], [false, 1], 'only a strict true counts as started (a truthy value does not)');
  }
  {
    const t = setup({ pauseAt: 2 });
    const r = await t.launcher.run(CREW);
    eq(r, { ok: false, started: 1, notStarted: ['pane 2 (builder)', 'pane 3 (plain codex)'], reason: 'paused' },
      'Pause all turned on mid-crew stops the rest');
    eq(t.calls.length, 1, 'nothing starts once Pause all refuses');
  }
  {
    const t = setup();
    const first = t.launcher.run(CREW);
    assert(t.launcher.isRunning(), 'a crew is marked running while it starts');
    const second = await t.launcher.run(CREW);
    eq([second.ok, second.reason, second.started], [false, 'crew-busy', 0], 'a second crew is refused while one is starting');
    await first;
    assert(!t.launcher.isRunning(), 'the mark clears when the crew ends');
    eq((await t.launcher.run(CREW)).ok, true, 'and a crew can start again after');
  }
  {
    const t = setup({ throwAt: 1 });
    await t.launcher.run(CREW);
    assert(!t.launcher.isRunning(), 'the mark clears after a failure too');
  }
  {
    const t = setup();
    for (const bad of [null, {}, { label: 'x', panes: [] }, { label: 'x', panes: new Array(7).fill(CREW.panes[0]) }, { panes: CREW.panes }]) {
      const r = await t.launcher.run(bad);
      assert(!r.ok && r.reason === 'crew-invalid', `a malformed crew ${JSON.stringify(bad && bad.panes && bad.panes.length)} is refused`);
    }
    eq(t.calls.length, 0, 'and nothing is launched for it');
  }
  {
    let threw = 0;
    try { L.createCrewLauncher({ refuseStart: () => false }); } catch { threw += 1; }
    try { L.createCrewLauncher({ launchOne: async () => true }); } catch { threw += 1; }
    eq(threw, 2, 'a launcher without launchOne or the Pause all check is refused');
  }
  eq(L.describeCrew(CREW), 'Builder (Opus) "Lead" · Builder · Plain codex', 'the picker hint names each pane');
  eq(L.describeCrew({ panes: [{ role: 'builder', task: 'x'.repeat(50) }] }), `Builder: ${'x'.repeat(39)}…`, 'and shows its task, cut to 40 characters');
  {
    const t = setup();
    const u = L.createCrewLauncher({ launchOne: async () => 'unconfirmed', refuseStart: () => false });
    const r = await u.run(CREW);
    eq([r.ok, r.reason, r.started, r.notStarted[0]], [false, 'pane-unconfirmed', 0, 'pane 1 (builder, opus/xhigh)'], 'an unconfirmed pane stops the crew under its own reason');
    void t;
  }
  {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
    const crewTag = html.indexOf('<script src="launch-crew.js"></script>');
    assert(crewTag > 0 && crewTag < html.indexOf('<script src="app.js"></script>'), 'index.html loads launch-crew.js before app.js');
  }

  process.stdout.write('\napp.js: a crew pane takes the New Agent dialog\'s own launch\n');
  {
    // Windows checks app.js out with CRLF; the slices below look for LF line ends.
    const js = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = js.indexOf('async function launchWorktreeAgent(');
    const end = js.indexOf('\n}\n', start) + 3;
    assert(start > 0 && end > start, 'launchWorktreeAgent is in app.js');
    const crewStart = js.indexOf('let crewList = [];');
    const crewEnd = js.lastIndexOf('boot();');
    const created = js.slice(js.indexOf('async function createAgent()'), start);
    assert(created.includes('await launchWorktreeAgent({ repo, role, cli: chosenCli, hardTask, name: input, taskText: agentTaskText });'),
      'the dialog\'s Builder and Plain choices launch through launchWorktreeAgent');
    function makeContext(opts = {}) {
      const requests = [], terminals = [], alerts = [], logs = [];
      const el = (extra) => {
        const e = { hidden: true, textContent: '', disabled: false, value: '', appendChild(c) { (this.kids = this.kids || []).push(c); }, ...extra };
        e.classList = { add(c) { if (c === 'hidden') e.hidden = true; }, remove(c) { if (c === 'hidden') e.hidden = false; } };
        return e;
      };
      const fields = { '#crewRow': el(), '#crewSelect': el({ value: 'trio' }), '#crewLaunch': el(), '#crewHint': el() };
      const context = vm.createContext({
        window: { ccLaunchCrew: L, ccAuthorityChoice: require('./authority-choice') }, $: (s) => fields[s] || null,
        document: { createElement: () => ({}) },
        state: { repo: 'fixture-repo', authority: 'medium' }, shell: null,
        ROLES: { builder: { label: 'Builder', cli: 'claude' } },
        pauseAll: opts.paused ? { refuseStart: () => true } : null,
        cc: {
          crewPresetsList: async () => (opts.list || { ok: true, crews: [CREW] }),
          claudeVersionCheck: async () => opts.claudeCheck || { ok: true, version: '2.1.358' },
          newAgent: async (req) => { requests.push(req); return opts.newAgentFails === requests.length ? { ok: false, error: 'fixture refusal' } : { ok: true, worktree: `W${requests.length}`, id: `id${requests.length}` }; },
        },
        openInAppTerminal: async (o) => {
          terminals.push(o);
          if (opts.terminalRefusedAt === terminals.length) return null;
          const id = `pty${terminals.length}`;
          if (opts.silentAt === terminals.length) {
            if (opts.lateAck) setTimeout(() => o.onStarted({ ok: true, id }), 120);
            return id;
          }
          setTimeout(() => o.onStarted && o.onStarted(opts.ptyRefusedAt === terminals.length ? { ok: false, error: 'fixture' } : { ok: true, id }), 1);
          return id;
        },
        refreshAgents: async () => {},
        appendLog: (l) => logs.push(l), alert: (m) => alerts.push(m), closeModal() {},
        // The 60-second wait for main's answer runs at 80 ms here (the stand-in answers in 1 ms); every other timer is real.
        setTimeout: (fn, ms) => setTimeout(fn, ms === 60000 ? 80 : ms), clearTimeout, Promise,
      });
      // app.js's own worktreeOk (it alerts with main's reason), so the test sees what Blue sees.
      const ok = js.slice(js.indexOf('function worktreeOk('), js.indexOf('\n}\n', js.indexOf('function worktreeOk(')) + 3);
      // Issue #1156: the version check's own two helpers, as app.js has them.
      const versionStart = js.indexOf('function noteClaudeVersionWait(');
      const version = js.slice(versionStart, js.indexOf('async function openInAppTerminal('));
      vm.runInContext(ok + version + js.slice(start, end) + js.slice(crewStart, crewEnd), context);
      return { context, requests, terminals, alerts, logs, fields };
    }
    {
      const t = makeContext();
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewSelect'].kids && t.fields['#crewSelect'].kids.length === 1 && t.fields['#crewSelect'].kids[0].textContent === 'Trio (3 panes)',
        'the picker lists main\'s crews by label and pane count');
      await vm.runInContext('launchPickedCrew()', t.context);
      eq(t.requests, [
        { repo: 'fixture-repo', provider: 'claude', name: 'Lead' },
        { repo: 'fixture-repo', provider: 'claude' },
        { repo: 'fixture-repo', provider: 'codex' },
      ], 'each pane asks main for its own worktree in the chosen repo, as the dialog does');
      eq(t.terminals.map((o) => [o.worktree, o.role || null, o.cli, o.model || null, o.effort || null]), [
        ['W1', 'builder', 'claude', 'opus', 'xhigh'],
        ['W2', 'builder', 'claude', null, null],
        ['W3', null, 'codex', null, null],
      ], 'each terminal opens with the dialog\'s role, CLI and Hard-task model and effort');
      eq(t.alerts, [], 'a crew that starts in full raises no alert');
      assert(t.fields['#crewRow'].hidden === false, 'the crew row shows when main lists a crew');
    }
    // Fix four, item 4: a Builder pane gets its task as its opening message; a Plain pane none.
    {
      const TASKED = { id: 'trio', label: 'Tasked', panes: [
        { role: 'builder', cli: 'claude', hard: false, name: 'Tests', task: 'Write the tests for the lead builder\'s change' },
        { role: 'plain', cli: 'codex', task: 'Second opinion on the diff', opensWithoutTask: true },
      ] };
      const t = makeContext({ list: { ok: true, crews: [TASKED] } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewHint'].textContent.includes('Plain codex: Second opinion on the diff (opens without its task)'), 'before launch, a Plain pane with a task says it opens without it');
      await vm.runInContext('launchPickedCrew()', t.context);
      eq(t.terminals.map((o) => [o.role || null, o.initialPrompt === undefined ? null : o.initialPrompt]), [
        ['builder', 'Write the tests for the lead builder\'s change'],
        [null, null],
      ], 'the Builder pane opens with its task as its opening message; the Plain pane with none');
      eq(t.requests.map((r) => r.taskText), ['Write the tests for the lead builder\'s change', 'Second opinion on the diff'], 'both keep their task as the worktree record\'s text, as before');
    }
    {
      const BAD = { id: 'trio', label: 'Bad', panes: [
        { role: 'builder', cli: 'claude', hard: false, name: 'Ok', task: 'Fine task' },
        { role: 'builder', cli: 'claude', hard: false, name: 'Cost', task: 'Check the $5 plan', openingRefused: '"$" (U+0024)' },
      ] };
      const t = makeContext({ list: { ok: true, crews: [BAD] } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewHint'].textContent.includes('(can\'t start: "$" (U+0024) in its task)'), 'before launch, the picker names the refused character');
      await vm.runInContext('launchPickedCrew()', t.context);
      eq([t.requests.length, t.terminals.length], [0, 0], 'a task the opening-prompt rule refuses stops the crew before anything starts');
      assert(t.alerts.some((m) => m.includes('pane 2 (builder): its task has "$" (U+0024)') && m.includes('Nothing was started')), 'and the alert names the pane and the character');
    }
    {
      const t = makeContext({ ptyRefusedAt: 1 });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      assert(t.alerts.some((m) => m.includes('Main refused pane 1 (builder, opus/xhigh): fixture.')), 'a launch main refuses shows main\'s reason in the alert');
    }
    {
      const OLD = require('../claude-switch-check').judge('2.1.200 (Claude Code)').message;
      const t = makeContext({ claudeCheck: { ok: false, reason: 'claude-too-old', message: OLD } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq([t.requests.length, t.terminals.length], [0, 0], 'a Claude Code that is too old stops the crew before any folder is made (#1156)');
      eq(t.alerts.length, 1, 'with one alert');
      assert(t.alerts[0].includes(`Main refused pane 1 (builder, opus/xhigh): ${OLD}`) && /claude update/.test(t.alerts[0]), 'that names the pane and what to do');
    }
    {
      const t = makeContext({ list: { ok: true, crews: [] } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewRow'].hidden === true && !t.fields['#crewSelect'].kids, 'with no saved crew the row stays hidden and empty');
    }
    {
      const t = makeContext({ terminalRefusedAt: 2 });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq([t.requests.length, t.terminals.length], [2, 2], 'a terminal that opens no pane (Pause all, reservation) stops the crew');
      assert(t.alerts.some((m) => m.includes('stopped after 1 of 3')), 'and Blue is told');
      assert(vm.runInContext('crewLauncherNow().isRunning()', t.context) === false, 'and the crew is no longer marked running');
    }
    {
      const t = makeContext({ silentAt: 1, lateAck: true });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq(t.terminals.length, 1, 'a pane main never confirms stops the crew after its wait');
      assert(t.alerts.some((m) => m.includes('may still be running') && m.includes('pane 1 (builder, opus/xhigh)') && !/Not started: pane 1/.test(m)),
        'Blue is told that pane may still be running, never that it did not start');
      assert(vm.runInContext('crewLauncherNow().isRunning()', t.context) === false, 'the crew is not left marked running');
      await new Promise((r) => setTimeout(r, 150));
      assert(t.logs.some((l) => l.includes('answered after its 60-second wait: started')), 'a late answer from main is written to Logs');
    }
    {
      const t = makeContext();
      await vm.runInContext('refreshCrewPicker()', t.context);
      const first = vm.runInContext('launchPickedCrew()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      await first;
      assert(t.alerts.some((m) => m.includes('A crew is still starting')), 'a second click while a crew starts is told, not silent');
    }
    {
      const t = makeContext();
      await vm.runInContext('refreshCrewPicker()', t.context);
      const run = vm.runInContext('launchPickedCrew()', t.context);
      t.context.state.repo = 'other-repo';
      await run;
      eq(t.requests.map((r) => r.repo), ['fixture-repo', 'fixture-repo', 'fixture-repo'], 'a repo picked mid-crew does not split the crew');
    }
    {
      const t = makeContext();
      await vm.runInContext('refreshCrewPicker()', t.context);
      const run = vm.runInContext('launchPickedCrew()', t.context);
      t.context.state.repo = 'other-repo';
      await vm.runInContext('launchPickedCrew()', t.context);
      await run;
      eq(t.requests.map((r) => r.repo), ['fixture-repo', 'fixture-repo', 'fixture-repo'], 'a refused second click in another repo does not move the running crew');
      assert(t.alerts.some((m) => m.includes('A crew is still starting')), 'and that click is told');
    }
    {
      const t = makeContext({ list: { ok: false, reason: 'crews-file-unreadable', code: 'EACCES' } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewHint'].textContent.includes('crews-file-unreadable (EACCES)'), 'an unreadable file shows its error code');
      const u = makeContext({ list: { ok: false, reason: 'crews-file-unreadable', code: 'EACCES: /secret/path' } });
      await vm.runInContext('refreshCrewPicker()', u.context);
      assert(!u.fields['#crewHint'].textContent.includes('secret'), 'a code that is not a bare error code is dropped');
    }
    {
      const t = makeContext();
      const slow = vm.runInContext('refreshCrewPicker()', t.context);
      t.context.cc.crewPresetsList = async () => ({ ok: true, crews: [CREW] });
      await Promise.all([slow, vm.runInContext('refreshCrewPicker()', t.context)]);
      eq(t.fields['#crewSelect'].kids.length, 1, 'two overlapping reads fill the picker once');
    }
    {
      const t = makeContext({ newAgentFails: 2 });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq([t.requests.length, t.terminals.length], [2, 1], 'a refused worktree stops the crew before the next pane');
      assert(t.alerts.some((m) => m.includes('fixture refusal')) && t.alerts.some((m) => m.includes('stopped after 1 of 3') && m.includes('pane 2 (builder), pane 3 (plain codex)')),
        'Blue is told why, and which panes did not start');
    }
    {
      const t = makeContext({ ptyRefusedAt: 1 });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq([t.requests.length, t.terminals.length], [1, 1], 'a pane whose PTY main refuses stops the crew (it waits for main\'s acknowledgement)');
      assert(t.alerts.some((m) => m.includes('stopped after 0 of 3')), 'and Blue is told');
    }
    {
      const t = makeContext({ paused: true });
      await vm.runInContext('refreshCrewPicker()', t.context);
      await vm.runInContext('launchPickedCrew()', t.context);
      eq(t.requests.length, 0, 'while Pause all is on, no worktree is asked for');
    }
    {
      const t = makeContext({ list: { ok: false, reason: 'crew-pane-role-invalid' } });
      await vm.runInContext('refreshCrewPicker()', t.context);
      assert(t.fields['#crewLaunch'].disabled === true && t.fields['#crewHint'].textContent.includes('crew-pane-role-invalid'),
        'a refused crew file shows main\'s reason and disables Launch crew');
      assert(t.logs.some((l) => l.includes('crew-presets.json refused: crew-pane-role-invalid')), 'and says so in Logs');
      await vm.runInContext('launchPickedCrew()', t.context);
      eq(t.requests.length, 0, 'and nothing launches from it');
    }
  }

}
main()
  .catch((e) => { failed += 1; process.stderr.write(`  ✗ FAIL: the suite crashed: ${e && e.stack}\n`); })
  .then(() => {
    process.stdout.write(`\nlaunch-crew: ${passed} passed, ${failed} failed\n`);
    if (failed) process.exit(1);
  });
