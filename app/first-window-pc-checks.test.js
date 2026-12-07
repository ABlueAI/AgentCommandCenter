'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { entryUrlFor, runPcChecks } = require('./e2e/first-window-smoke');

const links = new Map([
  ['Claude desktop', 'claude://claude.ai/new'],
  ['Codex app', 'codex://threads/new'],
  ['Mako PRs', 'https://github.com/ABlueAI/AgentCommandCenter/pulls'],
  ['Project board', 'https://github.com/users/ABlueAI/projects'],
  ['Obsidian vault', 'obsidian://open'],
  ['Hermes docs', 'https://hermes-agent.nousresearch.com/docs/'],
  ['Dodaios docs', 'https://github.com/Dodaios/Dodaios/tree/main/docs'],
]);

async function runWith({ preferences = { sandbox: true, webviewTag: false },
  icon = path.join(__dirname, 'assets', 'mako.ico'), appDir = __dirname, missing, wrongTarget } = {}) {
  const visited = [];
  const clicked = [];
  const steps = [];
  const failures = [];
  const app = {
    [Symbol.for('mako.first-window-smoke')]: {
      icons: new Map([[1, icon]]),
      openedUrls: visited,
    },
  };
  const BrowserWindow = {
    getAllWindows: () => [{ id: 1, webContents: {
      getURL: () => entryUrlFor(appDir),
      getLastWebPreferences: () => preferences,
    } }],
  };
  const electronApp = { evaluate: async (callback, args) => callback({ app, BrowserWindow }, args) };
  const page = {
    locator(id) {
      return {
        click: async () => clicked.push(id),
        waitFor: async () => assert.equal(id, '#quickLinksEditor'),
        getByRole(role, { name, exact } = {}) {
          assert.equal(id, '#quickLinksList');
          assert.equal(role, 'button');
          if (!name) return { count: async () => links.size - (missing ? 1 : 0) };
          assert.equal(exact, true);
          assert(links.has(name), `unexpected link ${name}`);
          return {
            isVisible: async () => name !== missing,
            click: async () => visited.push(wrongTarget === name ? links.get('Mako PRs') : links.get(name)),
          };
        },
      };
    },
  };

  await runPcChecks({ electronApp, page, appDir, step: async (name, check) => {
    steps.push(name);
    try { await check(); } catch (e) { failures.push(`${name}: ${e.message}`); }
  } });
  return { steps, failures, clicked, visited };
}

test('runs the numbered PC checks in the requested order', async () => {
  const { steps, failures, clicked, visited } = await runWith();
  assert.deepEqual(steps.map((name) => name.split(' ')[1]), ['97', '29', '45']);
  assert.deepEqual(failures, []);
  assert.deepEqual(clicked, ['#quickLinksManage', '#quickLinksAddBundle', '#quickLinksSave']);
  assert.deepEqual(visited, [...links.values()]);
});

test('step 97 refuses either wrong window preference', async () => {
  for (const [name, preferences] of [
    ['sandbox', { sandbox: false, webviewTag: false }],
    ['webviewTag', { sandbox: true, webviewTag: true }],
  ]) {
    const { failures } = await runWith({ preferences });
    assert.equal(failures.length, 1);
    assert.match(failures[0], new RegExp(`^Step 97 .*${name}`));
  }
});

test('step 29 refuses a missing link or a wrong dispatch target', async () => {
  for (const regression of [{ missing: 'Codex app' }, { wrongTarget: 'Codex app' }]) {
    const { failures } = await runWith(regression);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /^Step 29 /);
  }
});

test('step 45 refuses a different icon path', async () => {
  const { failures } = await runWith({ icon: path.join(__dirname, 'assets', 'other.ico') });
  assert.equal(failures.length, 1);
  assert.match(failures[0], /^Step 45 .*mako\.ico/);
});

test('step 45 refuses changed icon bytes at the expected path', async () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-icon-test-'));
  try {
    const icon = path.join(appDir, 'assets', 'mako.ico');
    fs.mkdirSync(path.dirname(icon));
    fs.writeFileSync(icon, 'different icon bytes');
    const { failures } = await runWith({ appDir, icon });
    assert.equal(failures.length, 1);
    assert.match(failures[0], /^Step 45 .*SHA-256/);
  } finally {
    fs.rmSync(appDir, { recursive: true });
  }
});
