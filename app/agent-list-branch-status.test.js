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

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const APP_JS = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');

// A part of app.js between two markers, each found exactly once, so a move or rename fails here
// with its name instead of testing the wrong code.
function slice(from, to) {
  const start = APP_JS.indexOf(from);
  const end = APP_JS.indexOf(to, start);
  if (start < 0 || APP_JS.indexOf(from, start + 1) >= 0 || end < 0) {
    throw new Error(`app.js no longer has one "${from}" followed by "${to}"; update this test's slice`);
  }
  return APP_JS.slice(start, end);
}

function fakeElement() {
  const children = [];
  return {
    children, disabled: false, onclick: null, className: '', textContent: '',
    set innerHTML(v) { children.length = 0; },
    get innerHTML() { return ''; },
    appendChild(child) { children.push(child); return child; },
    querySelector() { return fakeElement(); },
    querySelectorAll() { return []; },
  };
}

// An agent row or card: its own .branch-status node, which the test can find again by worktree.
function fakeAgentNode(kind, wtPath) {
  const node = fakeElement();
  const status = { kind, wtPath, applied: [] };
  node.querySelector = (sel) => (sel === '.branch-status' ? status : fakeElement());
  return node;
}

function makeApp(worktreesByRepo) {
  const asked = [];             // each poll's list of worktree paths, in order
  const listing = { ...worktreesByRepo };
  const elements = new Map();
  const context = vm.createContext({
    console, setTimeout, Promise, Map, Set, Array, String, JSON, Error,
    state: { repo: '', githubUrl: '', worktrees: [] },
    repoChangeGeneration: 0, worktreeRefreshGeneration: 0, agentRefreshFailedFor: '',
    shell: null, refreshEmblemRail() {}, aquariumSync() {}, savePreference: async () => {},
    appendLog() {},
    $: (sel) => { if (!elements.has(sel)) elements.set(sel, fakeElement()); return elements.get(sel); },
    document: { createElement: () => fakeElement() },
    taskOf: (wt) => wt.path.split('/').pop(), displayNameOf: (wt) => wt.path, agentColorOf: () => 'c0',
    agentDom: {
      buildAgentRow: (doc, o) => fakeAgentNode('row', o.path),
      buildAgentCard: (doc, o) => fakeAgentNode('card', o.path),
      applyBranchStatus: (node, view) => node.applied.push(view),
    },
    branchStatusView: require('./renderer/branch-status-view.js'),
    cc: {
      repoGithubUrl: async () => '',
      listWorktrees: async (repo) => {
        const result = listing[repo];
        if (result instanceof Error) throw result;
        return result.map((p) => ({ path: p }));
      },
      worktreeBranchStatus: async (paths) => { asked.push([...paths]); return paths.map(() => ({ ok: true })); },
    },
  });
  vm.runInContext(slice('async function onRepoChange(repo) {', '// The task slug for an app-created worktree'), context);
  vm.runInContext(slice('function agentRefreshFailedNote(className) {', 'async function removeAgent(task) {'), context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    asked, listing, settle,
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
    await app.tick();
    assert(JSON.stringify(app.asked) === JSON.stringify([['C:/p/one-a', 'C:/p/one-b']]),
      'the shown agents are still polled after a failed refresh');
  }
}

main().catch((error) => {
  assert(false, `agent-list branch status test crashed: ${error && error.stack ? error.stack : error}`);
}).finally(() => {
  process.stdout.write(`\nagent-list-branch-status: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
});
