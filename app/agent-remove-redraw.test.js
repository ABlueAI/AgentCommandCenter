'use strict';
// Run: node app/agent-remove-redraw.test.js
// Plain Node.js, no framework (the renderer-slice technique of agent-list-branch-status.test.js).
// Issue #817 item 4: while an agent's Remove runs, a redraw of the agent list builds new Remove
// buttons; they must stay grey (disabled) until the remove ends, and be clickable again after it.
// It runs the REAL refreshAgents, renderAgentList, renderAgentGrid, agentRowFor, the card builder,
// removeKeyOf and removeAgent from app/renderer/app.js in a vm context, with stand-ins only for the
// DOM and main's IPC.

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

// A part of app.js between two markers, each found exactly once and in that order.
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
  const attrs = new Map();
  return {
    children, attrs, onclick: null, className: '', textContent: '', dataset: {},
    style: { setProperty() {} }, classList: { add() {} },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    set innerHTML(v) { children.length = 0; },
    get innerHTML() { return ''; },
    appendChild(child) { children.push(child); return child; },
    querySelector() { return fakeElement(); },
    querySelectorAll() { return []; },
  };
}

// Every Remove button built, by worktree path, in build order: the row's ".x" and the card's rm.
function makeApp(paths) {
  const removeButtons = [];
  const removeCalls = [];
  let pendingRemove = null;
  const elements = new Map();
  const row = (o) => {
    const node = fakeElement();
    const x = fakeElement();
    removeButtons.push({ kind: 'row', path: o.path, button: x });
    node.querySelector = (sel) => (sel === '.x' ? x : fakeElement());
    return node;
  };
  const card = (o) => {
    const node = fakeElement();
    const rm = fakeElement();
    rm.dataset.act = 'rm';
    const code = fakeElement();
    code.dataset.act = 'code';
    removeButtons.push({ kind: 'card', path: o.path, button: rm });
    node.querySelectorAll = (sel) => (sel === '[data-act]' ? [code, rm] : []);
    return node;
  };
  const context = vm.createContext({
    console, setTimeout, Promise, Map, Set, Array, String, JSON, Error, Object,
    window: { ccAgentList: require('./renderer/agent-list.js') },
    requestAnimationFrame: (fn) => setTimeout(fn, 0), terms: new Map(),
    state: { repo: 'C:/p/one', githubUrl: '', worktrees: [], agentPrs: null, agentGroupsOpen: new Set() },
    repoChangeGeneration: 0, worktreeRefreshGeneration: 0, agentRefreshFailedFor: '',
    shell: null, refreshEmblemRail() {}, aquariumSync() {}, savePreference: async () => {},
    appsView: { refresh: async () => {} }, buildModeSwitch: null,
    appendLog() {}, alert() {},
    $: (sel) => { if (!elements.has(sel)) elements.set(sel, fakeElement()); return elements.get(sel); },
    document: { createElement: () => fakeElement() },
    taskOf: (wt) => wt.path.split('/').pop(), displayNameOf: (wt) => wt.path, agentColorOf: () => 'c0',
    agentDom: {
      buildAgentRow: (doc, o) => row(o),
      buildAgentCard: (doc, o) => card(o),
      buildListHeading: () => fakeElement(),
      buildGroupHeader: () => fakeElement(),
      applyBranchStatus() {},
    },
    branchStatusView: require('./renderer/branch-status-view.js'),
    cc: {
      repoGithubUrl: async () => '',
      listWorktrees: async () => paths.map((p) => ({ path: p })),
      worktreeBranchStatus: async (ps) => ps.map(() => ({ ok: true })),
      removeAgent: (req) => { removeCalls.push(req); return new Promise((resolve) => { pendingRemove = resolve; }); },
    },
  });
  vm.runInContext(slice('async function onRepoChange(repo) {', '// The task slug for an app-created worktree'), context);
  vm.runInContext(slice('function agentRefreshFailedNote(className) {', '// Launch the read-only Reviewer against a checkout'), context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  // The newest row and card Remove button built for a worktree.
  const latest = (p) => ['row', 'card'].map((kind) => removeButtons.filter((b) => b.path === p && b.kind === kind).pop());
  return {
    run: (code) => vm.runInContext(code, context), settle, latest, removeButtons, removeCalls,
    finishRemove: (res) => pendingRemove(res),
  };
}

async function main() {
  const PATHS = ['C:/p/one', 'C:/p/one-a', 'C:/p/one-b'];

  // 1. A redraw while one agent's Remove runs keeps its new row and card buttons grey; the other
  //    agent's buttons are not greyed.
  {
    const app = makeApp(PATHS);
    await app.run('refreshAgents()');
    await app.settle();
    const [rowA, cardA] = app.latest('C:/p/one-a');
    assert(rowA && cardA && !rowA.button.hasAttribute('disabled') && !cardA.button.hasAttribute('disabled'),
      'before any remove, agent one-a has a clickable Remove on its row and its card');
    rowA.button.onclick();
    await app.settle();
    assert(app.removeCalls.length === 1 && app.removeCalls[0].task === 'one-a',
      'clicking the row\'s Remove asks main to remove one-a');
    assert(rowA.button.hasAttribute('disabled'), 'the clicked button turns grey at once');

    const built = app.removeButtons.length;
    await app.run('refreshAgents()');   // the list redraws while the remove still runs
    await app.settle();
    assert(app.removeButtons.length > built, 'the redraw built new Remove buttons');
    const [rowA2, cardA2] = app.latest('C:/p/one-a');
    assert(rowA2 !== rowA && rowA2.button.hasAttribute('disabled'),
      'after the redraw, one-a\'s new row Remove is still grey');
    assert(cardA2 !== cardA && cardA2.button.hasAttribute('disabled'),
      'after the redraw, one-a\'s new card Remove is still grey');
    const [rowB, cardB] = app.latest('C:/p/one-b');
    assert(!rowB.button.hasAttribute('disabled') && !cardB.button.hasAttribute('disabled'),
      'the other agent\'s Remove buttons stay clickable');

    rowA2.button.onclick();
    cardA2.button.onclick();
    await app.settle();
    assert(app.removeCalls.length === 1, 'a click on a new grey button starts no second remove');

    // 2. Once the remove ends (here refused), the next redraw makes one-a's Remove clickable again.
    app.finishRemove({ ok: false, error: 'held by an open pane' });
    await app.settle();
    await app.settle();
    const [rowA3, cardA3] = app.latest('C:/p/one-a');
    assert(rowA3 !== rowA2 && !rowA3.button.hasAttribute('disabled') && !cardA3.button.hasAttribute('disabled'),
      'after the remove ends, the redraw it starts shows one-a\'s Remove clickable again');
    rowA3.button.onclick();
    await app.settle();
    assert(app.removeCalls.length === 2, 'and a click on it starts a new remove');
  }
}

runAsyncSuite('agent-remove-redraw', async () => {
  try { await main(); }
  catch (error) { assert(false, `agent-remove redraw test crashed: ${error && error.stack ? error.stack : error}`); }
  process.stdout.write(`\nagent-remove-redraw: ${passed} passed, ${failed} failed\n`);
  return { passed, failed };
});
