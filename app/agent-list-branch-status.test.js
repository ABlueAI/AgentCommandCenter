'use strict';
// Run: node app/agent-list-branch-status.test.js
// Plain Node.js, no framework (the renderer-slice technique of task-name.test.js). Issue #635: every
// redraw of the agent list must track its .branch-status nodes afresh, so the branch-status poller
// (S47 piece 3) never keeps polling worktrees that are no longer on screen. It runs the REAL
// onRepoChange, refreshAgents, renderAgents, renderAgentList, renderAgentGrid and the poller wiring
// from app/renderer/app.js in a vm context, with stand-ins only for the DOM and main's IPC.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { runAsyncSuite } = require('./test-helpers/run-async-suite');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const APP_JS = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');

// A part of app.js between two markers, each found exactly once and in that order, so a move or
// rename fails here with its name instead of testing the wrong (or a cut-short) part of the code.
const once = (marker) => APP_JS.indexOf(marker) >= 0 && APP_JS.indexOf(marker) === APP_JS.lastIndexOf(marker);
function slice(from, to) {
  const start = APP_JS.indexOf(from);
  const end = APP_JS.indexOf(to);
  if (!once(from) || !once(to) || end < start) {
    throw new Error(`app.js no longer has one "${from}" followed by one "${to}"; update this test's slice`);
  }
  return APP_JS.slice(start, end);
}

function fakeElement() {
  const children = [];
  return {
    children, disabled: false, onclick: null, className: '', textContent: '',
    style: { setProperty() {} }, classList: { add() {} }, setAttribute() {},
    set innerHTML(v) { children.length = 0; },
    get innerHTML() { return ''; },
    appendChild(child) { children.push(child); return child; },
    querySelector() { return fakeElement(); },
    querySelectorAll() { return []; },
  };
}

// An agent row or card: its own .branch-status node, which the test can find again by worktree.
function fakeAgentNode(kind, wtPath, built) {
  const node = fakeElement();
  const status = { kind, wtPath, applied: [] };
  built.push(status);
  node.querySelector = (sel) => (sel === '.branch-status' ? status : fakeElement());
  return node;
}

function makeApp(worktreesByRepo) {
  const asked = [];             // each poll's list of worktree paths, in order
  const listing = { ...worktreesByRepo };
  const elements = new Map();
  const built = [];             // every row's and card's .branch-status stand-in, on screen or not
  const context = vm.createContext({
    console, setTimeout, Promise, Map, Set, Array, String, JSON, Error,
    // S73: the list and the cards come from the real agent-list model, with no pane open and no PR
    // data, so every worktree here is a live "Idle" row and card.
    window: { ccAgentList: require('./renderer/agent-list.js') },
    requestAnimationFrame: (fn) => setTimeout(fn, 0), terms: new Map(),
    state: { repo: '', githubUrl: '', worktrees: [], agentPrs: null, agentGroupsOpen: new Set() },
    repoChangeGeneration: 0, worktreeRefreshGeneration: 0, agentRefreshFailedFor: '',
    shell: null, refreshEmblemRail() {}, aquariumSync() {}, savePreference: async () => {},
    appsView: { refresh: async () => {} }, // S96: the Connected apps screen follows the project (not under test here)
    buildModeSwitch: null, // S95: app.js refreshes the top-bar switch on a repository change; not mounted here
    appendLog() {},
    $: (sel) => { if (!elements.has(sel)) elements.set(sel, fakeElement()); return elements.get(sel); },
    document: { createElement: () => fakeElement() },
    taskOf: (wt) => wt.path.split('/').pop(), displayNameOf: (wt) => wt.path, agentColorOf: () => 'c0',
    agentDom: {
      buildAgentRow: (doc, o) => fakeAgentNode('row', o.path, built),
      buildAgentCard: (doc, o) => fakeAgentNode('card', o.path, built),
      buildListHeading: () => fakeElement(),
      buildGroupHeader: () => fakeElement(),
      applyBranchStatus: (node, view) => node.applied.push(view),
    },
    branchStatusView: require('./renderer/branch-status-view.js'),
    cc: {
      repoGithubUrl: async () => '',
      listWorktrees: async (repo) => {
        const result = await listing[repo];   // a promise stands for a refresh still running
        if (result instanceof Error) throw result;
        return result.map((p) => ({ path: p }));
      },
      worktreeBranchStatus: async (paths) => { asked.push([...paths]); return paths.map(() => ({ ok: true })); },
    },
  });
  vm.runInContext(slice('async function onRepoChange(repo) {', '// The task slug for an app-created worktree'), context);
  vm.runInContext(slice('function agentRefreshFailedNote(className) {', 'async function removeAgent(target, button) {'), context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    asked, listing, settle, built,
    // The .branch-status stand-ins of the rows and cards now in the sidebar and the Agents view.
    // S73 puts the sidebar rows inside a live box, so this walks every element below each root.
    onScreen: () => {
      const out = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          const status = child.querySelector('.branch-status');
          if (status && status.wtPath) out.push(status);
          walk(child);
        }
      };
      ['#agentList', '#agentGrid'].forEach((sel) => walk(elements.get(sel)));
      return out;
    },
    run: (code) => vm.runInContext(code, context),
    // The 20-second tick in app.js calls refreshBranchStatuses(); the test calls it directly.
    tick: async () => { await vm.runInContext('refreshBranchStatuses()', context); await settle(); },
    tracked: () => vm.runInContext('[...branchStatusNodes.entries()].map(([p, l]) => [p, l.length])', context),
  };
}

async function main() {
  // Git lists the primary checkout first; refreshAgents drops it.
  const ONE = ['C:/p/one', 'C:/p/one-a', 'C:/p/one-b'];
  const TWO = ['C:/p/two', 'C:/p/two-a'];

  // 1. A repo switch whose refresh fails: the old repo's worktrees are no longer polled.
  {
    const app = makeApp({ 'C:/p/one': ONE, 'C:/p/two': new Error('git failed') });
    await app.run("onRepoChange('C:/p/one')");
    await app.settle();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/one-a', 'C:/p/one-b']]),
      'baseline: after loading a repo, its two agents are polled once');
    await app.run("onRepoChange('C:/p/two')");
    await app.settle();
    app.asked.length = 0;
    await app.tick();
    const stale = app.asked.flat().filter((p) => p.startsWith('C:/p/one'));
    assert(stale.length === 0, `after switching to a repo whose refresh fails, no tick polls the old repo (polled: ${JSON.stringify(app.asked)})`);
    assert(app.tracked().length === 0, 'nothing is tracked while the failed repo shows no agents');
  }

  // 2. A repo switch that succeeds: only the new repo is polled from then on.
  {
    const app = makeApp({ 'C:/p/one': ONE, 'C:/p/two': TWO });
    await app.run("onRepoChange('C:/p/one')");
    await app.settle();
    await app.run("onRepoChange('C:/p/two')");
    await app.settle();
    app.asked.length = 0;
    await app.tick();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/two-a']]),
      `after a successful switch, a tick polls only the new repo's agent (polled: ${JSON.stringify(app.asked)})`);
  }

  // 3. A failed refresh of the same repo redraws the rows and cards still listed: each worktree keeps
  //    exactly its on-screen row and card, not the detached ones of every earlier redraw.
  {
    const app = makeApp({ 'C:/p/one': ONE });
    await app.run("onRepoChange('C:/p/one')");
    await app.settle();
    app.listing['C:/p/one'] = new Error('git failed');
    await app.run('refreshAgents()');
    await app.run('refreshAgents()');
    await app.settle();
    const counts = new Map(app.tracked());
    assert(counts.size === 2 && counts.get('C:/p/one-a') === 2 && counts.get('C:/p/one-b') === 2,
      `after two failed refreshes each worktree tracks only its current row and card (tracked: ${JSON.stringify(app.tracked())})`);
    app.asked.length = 0;
    const before = new Map(app.built.map((st) => [st, st.applied.length]));
    await app.tick();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/one-a', 'C:/p/one-b']]),
      'the shown agents are still polled after a failed refresh');
    const shown = new Set(app.onScreen());
    const gained = (st) => st.applied.length - before.get(st);
    assert(shown.size === 4 && [...shown].every((st) => gained(st) === 1),
      'each row and card on screen gets the poll\'s answer');
    assert(app.built.filter((st) => !shown.has(st)).every((st) => gained(st) === 0),
      'no row or card from an earlier redraw gets it');
  }

  // 4. A successful refresh of the same repo (as after Remove or New agent) tracks only what it
  //    redraws: the removed worktree is dropped and the others keep only their new row and card.
  {
    const app = makeApp({ 'C:/p/one': ONE });
    await app.run("onRepoChange('C:/p/one')");
    await app.settle();
    app.listing['C:/p/one'] = ['C:/p/one', 'C:/p/one-a'];
    await app.run('refreshAgents()');
    await app.settle();
    assert(JSON.stringify(app.tracked()) === JSON.stringify([['C:/p/one-a', 2]]),
      `after a refresh that drops a worktree, only the remaining one is tracked, once per row and card (tracked: ${JSON.stringify(app.tracked())})`);
    app.asked.length = 0;
    await app.tick();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/one-a']]),
      `a tick then polls only the remaining worktree (polled: ${JSON.stringify(app.asked)})`);
  }

  // 5. While the new repo's agent list is still loading, a tick polls nothing of the old repo.
  {
    let release;
    const loading = new Promise((resolve) => { release = resolve; });
    const app = makeApp({ 'C:/p/one': ONE, 'C:/p/two': loading });
    await app.run("onRepoChange('C:/p/one')");
    await app.settle();
    const switching = app.run("onRepoChange('C:/p/two')");
    await app.settle();
    app.asked.length = 0;
    await app.tick();
    assert(app.asked.flat().length === 0 && app.tracked().length === 0,
      `during the switch, before the new list arrives, nothing is tracked or polled (polled: ${JSON.stringify(app.asked)})`);
    release(TWO);
    await switching;
    await app.settle();
    app.asked.length = 0;
    await app.tick();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/two-a']]),
      'once it arrives, only the new repo is polled');
  }
}

// runAsyncSuite fails the run if a step never settles or no assertion ran, instead of Node exiting
// 0 with no summary line.
runAsyncSuite('agent-list-branch-status', async () => {
  try { await main(); }
  catch (error) { assert(false, `agent-list branch status test crashed: ${error && error.stack ? error.stack : error}`); }
  process.stdout.write(`\nagent-list-branch-status: ${passed} passed, ${failed} failed\n`);
  return { passed, failed };
});
