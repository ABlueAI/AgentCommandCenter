'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// A plain runner, not node:test: test-summary-formats.test.js counts only the repo's summary
// shapes, and node:test's TAP output would add this suite to the run as zero.
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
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
  icon = path.join(__dirname, 'assets', 'mako.ico'), appDir = __dirname, missing, wrongTarget,
  buildMode = { visible: true, text: 'Build mode: not readable', disabled: true, dialogs: 1 } } = {}) {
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
      if (id === '#makoStatusSlot #makoBuildMode') {
        return {
          waitFor: async ({ state }) => {
            assert.equal(state, 'visible');
            if (!buildMode.visible) throw new Error('Timeout 10000ms exceeded waiting for #makoBuildMode');
          },
          textContent: async () => buildMode.text,
          isDisabled: async () => buildMode.disabled,
        };
      }
      if (id === '#makoBuildModeDialog') return { count: async () => buildMode.dialogs };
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
  assert.deepEqual(steps.map((name) => name.split(' ')[1]), ['97', '29', '45', 'S95']);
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

// S95: the build mode switch in the top bar. With no repository selected it must say it can't read
// a mode and stay disabled; each regression below fails only that step, with the reason.
test('step S95 refuses a missing, enabled, mislabelled or doubled build mode switch', async () => {
  const good = { visible: true, text: 'Build mode: not readable', disabled: true, dialogs: 1 };
  for (const [change, why] of [
    [{ visible: false }, /Timeout/],
    [{ text: 'Full tilt until 2026-12-16' }, /must read "Build mode: not readable", saw "Full tilt until 2026-12-16"/],
    [{ text: 'Steady' }, /saw "Steady"/],
    [{ text: null }, /saw ""/],
    [{ disabled: false }, /must be disabled/],
    [{ dialogs: 0 }, /one build mode dialog, found 0/],
    [{ dialogs: 2 }, /found 2/],
  ]) {
    const { failures } = await runWith({ buildMode: Object.assign({}, good, change) });
    assert.equal(failures.length, 1, JSON.stringify(change));
    assert.match(failures[0], /^Step S95 /);
    assert.match(failures[0], why);
  }
});

// The guards that keep the smoke off a real Mako profile (app/e2e/smoke-profile.js): each must
// refuse, or a weakened guard would let Step 29's Save write into a real dev copy.
test('the smoke profile guard accepts only a real mako-first-window-* folder in the temp folder', () => {
  const { isSmokeProfile } = require('./e2e/smoke-profile');
  const tmp = fs.realpathSync(os.tmpdir());
  const good = fs.mkdtempSync(path.join(tmp, 'mako-first-window-'));
  const otherName = fs.mkdtempSync(path.join(tmp, 'mako-other-'));
  const nested = fs.mkdtempSync(path.join(good, 'mako-first-window-'));
  const file = path.join(tmp, `mako-first-window-file-${process.pid}`);
  fs.writeFileSync(file, '');
  let link = null;
  try {
    link = path.join(tmp, `mako-first-window-link-${process.pid}`);
    fs.symlinkSync(good, link, 'dir');
  } catch { link = null; } // symbolic links can need extra rights on Windows
  try {
    assert.equal(isSmokeProfile(good), true);
    assert.equal(isSmokeProfile(undefined), false, 'unset');
    assert.equal(isSmokeProfile(''), false, 'empty');
    assert.equal(isSmokeProfile(path.basename(good)), false, 'relative path'); // always relative, even across drives
    assert.equal(isSmokeProfile(otherName), false, 'wrong prefix');
    assert.equal(isSmokeProfile(nested), false, 'not directly in the temp folder');
    assert.equal(isSmokeProfile(good, { tmpdir: otherName }), false, 'outside the given temp folder');
    assert.equal(isSmokeProfile(file), false, 'a file, not a folder');
    assert.equal(isSmokeProfile(path.join(tmp, 'mako-first-window-missing-x')), false, 'missing');
    if (link) assert.equal(isSmokeProfile(link), false, 'its real path differs');
    const fakeFs = { realpathSync: (p) => (p === good ? `${good}-real` : p), statSync: fs.statSync };
    assert.equal(isSmokeProfile(good, { fsImpl: fakeFs }), false, 'real path differs (injected)');
  } finally {
    if (link) fs.rmSync(link, { force: true });
    fs.rmSync(file, { force: true });
    fs.rmSync(good, { recursive: true, force: true });
    fs.rmSync(otherName, { recursive: true, force: true });
  }
});

test('the isolation check refuses a dev copy outside the smoke fixture', () => {
  const { isIsolated } = require('./e2e/smoke-profile');
  const profile = path.join(os.tmpdir(), 'mako-first-window-x');
  const userData = path.join(profile, 'command-center-dev');
  const ok = { marker: true, home: profile, appData: profile, userData };
  assert.equal(isIsolated(ok, { profile, userData }), true);
  assert.equal(isIsolated(null, { profile, userData }), false, 'nothing observed');
  assert.equal(isIsolated({ ...ok, marker: false }, { profile, userData }), false, 'fixture not loaded');
  assert.equal(isIsolated({ ...ok, home: os.homedir() }, { profile, userData }), false, 'real home');
  assert.equal(isIsolated({ ...ok, appData: path.dirname(profile) }, { profile, userData }), false, 'other appData');
  assert.equal(isIsolated({ ...ok, userData: path.join(profile, 'command-center') }, { profile, userData }), false,
    'mismatched userData');
});

(async () => {
  let passed = 0, failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      process.stdout.write(`  \u2713 ${name}\n`);
    } catch (e) {
      failed++;
      process.stdout.write(`  \u2717 FAIL: ${name}\n      ${e && e.message ? e.message.split('\n').join('\n      ') : String(e)}\n`);
    }
  }
  process.stdout.write(`\nfirst-window-pc-checks: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
