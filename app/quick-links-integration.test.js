'use strict';

// Source/lifecycle tripwires for the branch invariant. These tests compare the legacy launcher
// handler and dependency manifests directly with the dispatched base, then prove Quick Links uses
// only its dedicated policy/store/IPC/preload/renderer route.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { bootRenderer } = require('./test-fixtures/renderer-boot');
const { getTestFiles } = require('./run-tests');

const BASE = 'a2121ca36727bbb3294fd61a057f13730b8a1d17';
const APP = __dirname;
const REPO = path.resolve(APP, '..');
let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function read(rel) { return fs.readFileSync(path.join(APP, rel), 'utf8'); }
function fromBase(rel, encoding = 'utf8') {
  return execFileSync('git', ['show', `${BASE}:app/${rel}`], { cwd: REPO, encoding });
}
// S06 (docs/PLAN-1.1.md) deliberately changes the legacy open-external handler: it now routes
// through the trusted-sender gate and this policy's validateUrl (open-external-ipc.js). Until S06 the
// assertion here pinned the old 141-byte handler as byte-identical to the dispatched base; it now
// pins the new route instead, so the handler can't quietly drift back to a bare prefix check.
function legacyHandler(source) {
  const start = source.indexOf("ipcMain.handle('open-external'");
  if (start < 0) return null;
  const end = source.indexOf('\n', start);
  // Windows CI checks the file out with CRLF; drop the line's own '\r'.
  return end < 0 ? null : source.slice(start, end).replace(/\r$/, '');
}

process.stdout.write('\nlegacy external-launcher routed through the URL policy (S06)\n');
const currentMain = read('main.js');
const baseMain = fromBase('main.js');
const oldCurrent = legacyHandler(currentMain);
assert(legacyHandler(baseMain) !== null, 'the dispatched base still has the legacy open-external handler');
assert(oldCurrent === "ipcMain.handle('open-external', async (e, url) => openExternalIpc.handleOpenExternal(e, url));",
  'open-external is a one-line delegation to open-external-ipc');
assert(!/\^https\?:\\\/\\\/\/i\.test\(url\)\) shell\.openExternal\(url\)/.test(currentMain),
  'the old prefix-only check calling shell.openExternal is gone');
const oeStart = currentMain.indexOf('const openExternalIpc = createOpenExternalIpc({');
const oeBlock = oeStart < 0 ? '' : currentMain.slice(oeStart, currentMain.indexOf('\n});', oeStart));
assert(oeBlock.includes('assessSender: (e) => launcherGate.assess(e)'), 'open-external uses the canonical trusted-sender gate');
assert(oeBlock.includes('validateUrl: validateQuickLinkUrl'), 'open-external uses the Quick Links validateUrl');
assert(currentMain.includes("validateUrl: validateQuickLinkUrl } = require('./quick-links-policy')"),
  'validateQuickLinkUrl is the Quick Links policy export');

const featureSources = [
  'quick-links-policy.js', 'quick-links-store.js', 'quick-links-ipc.js', 'quick-links-presets.js',
  'renderer/quick-links-view.js',
].map((rel) => `${rel}\n${read(rel)}`).join('\n');
for (const forbidden of [
  "ipcRenderer.invoke('open-external'", 'cc.openExternal(', '.handleOpenExternal(',
]) assert(!featureSources.includes(forbidden), `Quick Links feature source does not reuse ${forbidden}`);
assert(!/\bwebview\b|BrowserView|new BrowserWindow/.test(featureSources), 'Quick Links creates no embedded browser/window');

process.stdout.write('\ndedicated narrow IPC/preload/main route\n');
const preload = read('preload.js');
for (const line of [
  "quickLinksList: () => ipcRenderer.invoke('quick-links-list')",
  "quickLinksSave: (text) => ipcRenderer.invoke('quick-links-save', text)",
  "quickLinksOpen: (id) => ipcRenderer.invoke('quick-links-open', id)",
  "quickLinksPresetsList: () => ipcRenderer.invoke('quick-links-presets-list')",
  "quickLinksPresetOpen: (id) => ipcRenderer.invoke('quick-links-preset-open', id)",
]) assert(preload.includes(line), `preload exposes exact narrow method: ${line.split(':')[0]}`);
assert(!/quickLinks\w+:[^\n]*ipcRenderer\.send\(/.test(preload), 'Quick Links preload exposes no generic/send channel');
for (const channel of ['quick-links-list', 'quick-links-save', 'quick-links-open']) {
  assert(currentMain.includes(`ipcMain.handle('${channel}'`), `main registers dedicated ${channel} handler`);
}
assert(currentMain.includes("ipcMain.handle('quick-links-presets-list', (e) => quickLinksIpc.handleListPresets(e));"),
  'main registers the quick-links-presets-list handler');
assert(currentMain.includes("ipcMain.handle('quick-links-preset-open', (e, id) => quickLinksIpc.handleOpenPreset(e, id));"),
  'main registers the quick-links-preset-open handler');
assert(currentMain.includes('presets: createQuickLinksPresets({'),
  'main injects the Firefox preset service into the Quick Links IPC boundary');
{
  // Include the errors produced by the real Firefox resolver as well as the preset service.
  const { ALLOWED_REASONS } = require('./quick-links-ipc');
  const { createHelperPrograms } = require('./helper-programs');
  const resolve = (isExecutable) => createHelperPrograms({
    platform: 'win32', env: { ProgramFiles: 'X:\\Programs' }, isExecutable,
  }).resolve('firefox').reason;
  const reasons = [...read('quick-links-presets.js').matchAll(/refuse\('([a-z0-9-]+)'/g)]
    .map((m) => m[1]);
  reasons.push(resolve(() => false), resolve(() => { throw new Error('unreadable'); }));
  assert(reasons.length >= 15, `preset reason scan found the refusal literals (${reasons.length})`);
  const missing = reasons.filter((r) => !ALLOWED_REASONS.has(r));
  assert(missing.length === 0, `every preset and Firefox refusal reason is allowlisted (missing: ${missing.join(',') || 'none'})`);
}
assert(currentMain.includes('createQuickLinksIpc({') && currentMain.includes('getTrustedWindow: () => win'),
  'main constructs Quick Links IPC with the canonical late-bound trusted window');
assert(currentMain.includes('entryUrl: ENTRY_URL'), 'main supplies the canonical entry URL to Quick Links IPC');
assert(currentMain.includes('openExternal: (url) => shell.openExternal(url)'),
  'shell.openExternal is injected only behind the Quick Links IPC boundary');

process.stdout.write('\nUI source and production-data checkpoint\n');
const html = read('renderer/index.html');
const view = read('renderer/quick-links-view.js');
const appJs = read('renderer/app.js');
assert(html.includes('id="quickLinksList"') && html.includes('id="quickLinksSave"') && html.includes('id="quickLinksCancel"'),
  'visible Quick Links list and Save/Cancel controls are in shipped markup');
assert(html.includes('<script src="quick-links-view.js"></script>'), 'renderer controller is loaded before app wiring');
assert(!/\.openById\([^)]*\)/.test(appJs), 'app boot/wiring never auto-opens a Quick Link');
assert(view.includes("button.onclick = () => { openById(entry.id); }"),
  'the only renderer open trigger is an explicit rendered button click by stored ID');
const mainQuickStart = currentMain.indexOf('const quickLinksDefaults = buildQuickLinksDefaultConfig');
const mainQuickEnd = currentMain.indexOf('// EXPERIMENT A', mainQuickStart);
const mainQuickBlock = currentMain.slice(mainQuickStart, mainQuickEnd);
const productionQuickLinks = [read('quick-links-policy.js'), read('quick-links-store.js'), read('quick-links-ipc.js'), view, mainQuickBlock]
  .join('\n');
assert(mainQuickBlock.includes("starboardUrl: 'https://jlautomationsystems.com/'"),
  'production seed uses Blue-approved exact Starboard Platform URL');
assert(mainQuickBlock.includes("outlookUrl: 'https://outlook.office365.com/'"),
  'production seed uses Blue-approved exact Outlook Web URL');
assert(/defaultConfig:\s*quickLinksDefaults\.config/.test(mainQuickBlock),
  'validated approved defaults are passed to the fixed userData store');
assert(!/defaultConfig:\s*null/.test(mainQuickBlock),
  'the completed production checkpoint no longer leaves defaults unavailable');
for (const forbidden of ['https://example.com', 'http://example.com', 'test.invalid', 'placeholder.example']) {
  assert(!productionQuickLinks.includes(forbidden), `production Quick Links source contains no ${forbidden} URL`);
}
for (const forbiddenLabel of ['Starboard CRM', 'GoHighLevel', 'Hexona']) {
  assert(!productionQuickLinks.includes(forbiddenLabel), `production Quick Links source contains no forbidden label ${forbiddenLabel}`);
}

process.stdout.write('\nno dependency delta and npm test reachability\n');
const currentPkg = JSON.parse(read('package.json'));
const basePkg = JSON.parse(fromBase('package.json'));
// S15 (PR #130, Blue's verdict 2026-11-03: ADOPT Playwright MCP) adds exactly one runtime dependency,
// pinned exactly; it is set aside here and pinned below. Any other change still fails.
const S15_DEPENDENCY = ['@playwright/mcp', '0.0.86'];
assert(currentPkg.dependencies[S15_DEPENDENCY[0]] === S15_DEPENDENCY[1],
  `S15: ${S15_DEPENDENCY[0]} is pinned exactly to ${S15_DEPENDENCY[1]}`);
// Issue #162 adds ipaddr.js (MIT), pinned exactly, for the page reader's host check.
const IP_DEPENDENCY = ['ipaddr.js', '2.5.0'];
assert(currentPkg.dependencies[IP_DEPENDENCY[0]] === IP_DEPENDENCY[1], '#162: ipaddr.js is pinned exactly to 2.5.0');
// S75 (PR #437, docs/decisions/OSS-composer.md) adds the MCP TypeScript SDK and its schema library
// zod, both pinned exactly, for the Composer's contracts and stand-in server.
const S75_DEPENDENCIES = [['@modelcontextprotocol/sdk', '1.32.2'], ['zod', '4.6.7']];
for (const [name, version] of S75_DEPENDENCIES) {
  assert(currentPkg.dependencies[name] === version, `S75: ${name} is pinned exactly to ${version}`);
}
// S93 (D-170; Blue, 2026-12-22: "S93: swap the detector to Defender") adds StackOne's Defender,
// pinned exactly, as the Composer's injection detector (docs/decisions/OSS-llm-guard.md).
const S93_DEPENDENCY = ['@stackone/defender', '0.9.9'];
assert(currentPkg.dependencies[S93_DEPENDENCY[0]] === S93_DEPENDENCY[1], 'S93: @stackone/defender is pinned exactly to 0.9.9');
// PR #815 ("Closing Mako with several agents open can crash it"): @lydell/node-pty moves from
// ^1.2.0-beta.12 to exactly 1.2.0-beta.19, whose conpty locks the pane list two exiting panes
// raced on. Pinned here (and in pty-close-race.test.js), then set back to the base's range.
const NODE_PTY_DEPENDENCY = ['@lydell/node-pty', '1.2.0-beta.19'];
assert(currentPkg.dependencies[NODE_PTY_DEPENDENCY[0]] === NODE_PTY_DEPENDENCY[1], '#815: @lydell/node-pty is pinned exactly to 1.2.0-beta.19');
const depsWithoutS15 = Object.assign({}, currentPkg.dependencies);
if (basePkg.dependencies[NODE_PTY_DEPENDENCY[0]] !== undefined) depsWithoutS15[NODE_PTY_DEPENDENCY[0]] = basePkg.dependencies[NODE_PTY_DEPENDENCY[0]];
delete depsWithoutS15[S93_DEPENDENCY[0]];
delete depsWithoutS15[S15_DEPENDENCY[0]];
delete depsWithoutS15[IP_DEPENDENCY[0]];
for (const [name] of S75_DEPENDENCIES) delete depsWithoutS15[name];
assert(JSON.stringify(depsWithoutS15) === JSON.stringify(basePkg.dependencies), 'runtime dependencies unchanged from base apart from S15\'s, #162\'s and S93\'s one addition each, S75\'s two and #815\'s node-pty pin');
// S36 pins Electron's certificate-advisory fix; S72 (the e2e smoke test, docs/decisions/OSS-e2e-playwright.md)
// adds playwright-core, pinned exactly, as a dev dependency. Every other dev dependency stays unchanged.
const S72_DEV_DEPENDENCY = ['playwright-core', '1.65.1'];
assert(currentPkg.devDependencies.electron === '42.11.16', 'S36: electron is pinned exactly to 42.11.16');
assert(currentPkg.devDependencies[S72_DEV_DEPENDENCY[0]] === S72_DEV_DEPENDENCY[1], 'S72: playwright-core is pinned exactly to 1.65.1');
// The no-undef test (app/no-undef.test.js, docs/decisions/OSS-no-undef.md) adds eslint and globals,
// pinned exactly, as dev dependencies; their 68 lockfile entries are listed in app/no-undef-pins.json.
const NO_UNDEF_DEV_DEPENDENCIES = [['eslint', '10.17.0'], ['globals', '17.15.0']];
for (const [name, version] of NO_UNDEF_DEV_DEPENDENCIES) {
  assert(currentPkg.devDependencies[name] === version, `no-undef: ${name} is pinned exactly to ${version}`);
}
const devWithoutNoUndef = Object.assign({}, currentPkg.devDependencies);
for (const [name] of NO_UNDEF_DEV_DEPENDENCIES) delete devWithoutNoUndef[name];
assert(JSON.stringify(devWithoutNoUndef) === JSON.stringify({ ...basePkg.devDependencies, electron: '42.11.16', [S72_DEV_DEPENDENCY[0]]: S72_DEV_DEPENDENCY[1] }),
  'devDependencies unchanged from base apart from S36\'s Electron pin, S72\'s playwright-core pin and the no-undef test\'s eslint and globals');
// Compared as JSON with the app's OWN version fields set aside: the 1.0.0 release bump (2026-10-16)
// changes those two fields and nothing else, and the point here is that no dependency changed.
// Also set aside: the 1.1 S02 `npm audit fix` (docs/DEPENDENCY-ADVISORIES.md), which moved exactly
// four packages to patched versions inside their existing ranges, and the root hasInstallScript
// flag npm writes for the app's postinstall. Every entry in AUDIT_FIX below must match its audited
// version, registry tarball and integrity exactly; any other lockfile change still fails here, and
// so does any later move of one of them until this list is updated with it.
// S36 advances Electron to 42.11.16 and pins its root manifest entry exactly. Issue #807 adds semver,
// moved to 7.8.6 inside its existing ranges (Dependabot's #794 bump; 7.8.5 has advisory GHSA-rfgr-cjwv-66j6,
// moderate), recorded in docs/DEPENDENCY-ADVISORIES.md.
const AUDIT_FIX = {
  'node_modules/electron': ['42.11.16', 'sha512-CHCEsZbWm9zspEnYsro+g8FFllh0e82A1Jtofi/XqPs/XqlrpDPdLP0OhzfhG/IkxNXQ8iHEoYms+wVepZNzZA=='],
  'node_modules/semver': ['7.8.6', 'sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw=='],
  'node_modules/protobufjs': ['7.6.6', 'sha512-dYDWdjSl5RNb7SgPxGQcRU+GtvP7s2fpkrY0r432PcOIaZ0/rBcxEZnQN67iJhFuQiVw754JDoPruPCNdGsbjg=='],
  'node_modules/tar': ['7.5.22', 'sha512-MFO/QzvtAOmJbkhOaCTvbGcFN9L9b+JunIsDwaKljSOdcLMea3NJ1k9Usz/rjdfSXTq4dfzfeS7W4p4YOAAHeA=='],
  'node_modules/undici': ['7.30.1', 'sha512-03KrMbjIFDWQR5RNPrSw3bd1r12JpyFQl9/yxjUbJtqkjmllqC5lFjZh6ujeuJCKr8EOQvRW872Oy/az+nLYxg=='],
};
// S15's three new lockfile entries (the server and the Playwright it depends on, a pinned pre-release).
// Each must match this version, registry tarball and integrity exactly, and is then set aside.
// Since S72 put its own playwright-core at the top level, npm keeps S15's pre-release copy nested
// under the two packages that need it, so that one entry now appears at two keys, unchanged.
const S15_CORE = ['1.66.0-alpha-2026-11-18', 'sha512-VQ60tKPjqhf/3tHJGKuQ8Qn6e28Ziorhpmh4DGBZThgQp5geZeyKmuoJF2o/OwQBs5K7LNkhxNbOclBoAicqPg=='];
const S15_LOCK = {
  'node_modules/@playwright/mcp': ['0.0.86', 'sha512-4SL9OSINmik3+EObCYJIxH8BkhcqqGU6CM8XIgztW015iBVR9WR6Q0xF180Ery+xuEVyyK5r6nC2bOg3zjgCoA=='],
  'node_modules/playwright': ['1.66.0-alpha-2026-11-18', 'sha512-otQ+PFujQwUSpcLjoZ1zocwpEEF/5WhsBKaOuZeRhJ3ifjyRJJskKeosaw55WYdJzwlmfugK7OMX/tey1ExhWQ=='],
  'node_modules/playwright/node_modules/playwright-core': S15_CORE,
  'node_modules/@playwright/mcp/node_modules/playwright-core': S15_CORE,
};
// S72's one new lockfile entry: the e2e smoke test's playwright-core, a dev dependency, pinned the
// same way and then set aside.
const S72_LOCK = {
  'node_modules/playwright-core': ['1.65.1', 'sha512-hqPpz7blSMPxWVdoeE1yiBSzXsKiVOd2k+kjCvmUywD2GPO2Dd9HfcWnq9NN0GHbNZDFgZ9JfBFr+X5/BLo0qw=='],
};
// #162's one new lockfile entry, pinned the same way and then set aside.
const IP_LOCK = {
  'node_modules/ipaddr.js': ['2.5.0', 'sha512-aq+t5NAc+cS6rZQQVWC2x98CPqGtKKTMDd4Gaodv0wShnItdKg/51djkGJ1hqH+Oy0ivDftCbSLCQob8zso01w=='],
};
// S93's two new lockfile entries (Defender and its one dependency), pinned the same way and then set aside.
const S93_LOCK = {
  'node_modules/@stackone/defender': ['0.9.9', 'sha512-/3P7dqzsOJUmt13KwRSE6MCAiKI/7CfOCCnaOPDo4xT+JwoMCGYsX5dvrAjRzt1+gGmmzzYqQXT8QgMnDr4cUA==', 'Apache-2.0'],
  'node_modules/nanoid': ['6.0.2', 'sha512-hIvVOb9Qr1p/9CNNLOe0OlWvgx/ziTsVwKN/GDSsuArN2K0wDiafP3s0SWmsm7o2BdnyS8Z9Z64NFBUbn6ziBg==', 'MIT'],
};
const currentLock = JSON.parse(read('package-lock.json'));
for (const [key, [version, integrity, licence]] of Object.entries(S93_LOCK)) {
  const entry = currentLock.packages[key] || {};
  const name = key.slice('node_modules/'.length);
  assert(entry.version === version && entry.integrity === integrity && entry.license === licence && !entry.dev
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz` && !entry.hasInstallScript,
    `S93: ${name} is ${version} (${licence}, no install script) from registry.npmjs.org with the pinned integrity`);
}
assert(currentLock.packages[''].devDependencies.electron === currentPkg.devDependencies.electron,
  'S36: lockfile root and manifest agree on the exact Electron pin');
for (const [key, [version, integrity]] of Object.entries(IP_LOCK)) {
  const entry = currentLock.packages[key] || {};
  const name = key.slice('node_modules/'.length);
  assert(entry.version === version && entry.integrity === integrity && entry.license === 'MIT'
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` && !entry.hasInstallScript,
    `#162: ${name} is ${version} (MIT, no install script) from registry.npmjs.org with the pinned integrity`);
}
for (const [key, [version, integrity]] of Object.entries(S72_LOCK)) {
  const entry = currentLock.packages[key] || {};
  const name = key.slice('node_modules/'.length);
  assert(entry.version === version && entry.integrity === integrity && entry.license === 'Apache-2.0' && entry.dev === true
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` && !entry.hasInstallScript
    && !entry.dependencies,
    `S72: ${name} is ${version} (Apache-2.0, dev only, no install script, no dependencies) from registry.npmjs.org with the pinned integrity`);
}
for (const [key, [version, integrity]] of Object.entries(S15_LOCK)) {
  const entry = currentLock.packages[key] || {};
  // The package name is what follows the last node_modules/ (a nested key keeps its parent's path).
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const file = name.split('/').pop();
  assert(entry.version === version && entry.integrity === integrity
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${file}-${version}.tgz`
    && !entry.hasInstallScript,
    `S15: ${name} is ${version} from registry.npmjs.org with the pinned integrity and no install script`);
}
for (const [key, [version, integrity]] of Object.entries(AUDIT_FIX)) {
  const entry = currentLock.packages[key] || {};
  const name = key.slice('node_modules/'.length);
  assert(entry.version === version && entry.integrity === integrity
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    `${name} is the audited ${version} from registry.npmjs.org with the audited integrity`);
}
// S75's lockfile entries: every one is listed in app/composer/dependency-pins.json with its version,
// integrity and licence, comes from registry.npmjs.org and has no install script; then all are set
// aside. A listed entry missing from the lockfile fails too, so the list can't rot. debug and ms were
// dev-only before S75; the SDK's express needs them at run time, so their "dev" flag is set aside.
const S75_PINS = JSON.parse(read('composer/dependency-pins.json')).packages;
const S75_NOW_RUNTIME = ['node_modules/debug', 'node_modules/ms'];
const S75_LICENCES = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause']);
assert(Object.keys(S75_PINS).length === 90, `S75: 90 pinned lockfile entries (${Object.keys(S75_PINS).length})`);
const s75Bad = Object.entries(S75_PINS).filter(([key, [version, integrity, licence]]) => {
  const entry = currentLock.packages[key] || {};
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
  return !(entry.version === version && entry.integrity === integrity && entry.license === licence
    && S75_LICENCES.has(licence) && !entry.hasInstallScript && !entry.dev
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`);
}).map(([key]) => key);
assert(s75Bad.length === 0, `S75: every pinned entry matches its version, integrity and licence, from registry.npmjs.org, no install script${s75Bad.length ? ' (bad: ' + s75Bad.join(', ') + ')' : ''}`);
// #815: the wrapper and its 6 platform packages, each at 1.2.0-beta.19 with the pinned integrity,
// from registry.npmjs.org and with no install script; then set aside with the root's request for it.
const NODE_PTY_LOCK = {
  'node_modules/@lydell/node-pty': 'sha512-/L5do6rkKDreqfWshbcVrb4U49hiGcl2NKe4wMn/XfukEqC209qLIcSdNdD76dZp3d++aHemO49TDIfBgUXsTQ==',
  'node_modules/@lydell/node-pty-darwin-arm64': 'sha512-EZd2PIxyYyweMQvku/Q0FR2HJ704MSET/fmIjmNmlSJL79Fpw9ZuL1HZfTK+EKKxj4hHuPp1XrESRUZz5aO5aw==',
  'node_modules/@lydell/node-pty-darwin-x64': 'sha512-8ZLQfpZrLHWjER80OJRV4WYgoO5q/uCGnO7X8q2flcx3bGJ+3U30MjVsTwLB7xltlQ9J/q5m7qah0vDvvONOtg==',
  'node_modules/@lydell/node-pty-linux-arm64': 'sha512-tT0r1Po/VgbZk2wHyBX5dTJZ+LNa6lkCKBPUYVU9FTU0o7JVL6RCxkAqA6EW+m7w9gTwrZWkwSCjWxPnb9NGkw==',
  'node_modules/@lydell/node-pty-linux-x64': 'sha512-b7S42RQA6Sh4TMu4gS7xqKngi0UyjV+MIyPKDOCEKGe7eaC7yeP+6pDM2mhg9pS7tp6KOkcl3849cQjZbR+60A==',
  'node_modules/@lydell/node-pty-win32-arm64': 'sha512-waEKwusRNjDhNaC4nEYcAjnCpcV/Z8rsXt1XHpLRUnMd5qdzhjiQTvFrBqy5oEpGjYFpILznfh0ktqQmNxf8xQ==',
  'node_modules/@lydell/node-pty-win32-x64': 'sha512-Uwmuo/roPYPa5iSxuW4nQZlSgGYjF+td6oOOgtQvv29VU3BLyT7FiBfflirNbEVAoasy+kdpNkoe4rUbnbPX7Q==',
};
for (const [key, integrity] of Object.entries(NODE_PTY_LOCK)) {
  const entry = currentLock.packages[key] || {};
  const name = key.slice('node_modules/'.length);
  assert(entry.version === NODE_PTY_DEPENDENCY[1] && entry.integrity === integrity && !entry.hasInstallScript
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${NODE_PTY_DEPENDENCY[1]}.tgz`,
    `#815: ${name} is ${NODE_PTY_DEPENDENCY[1]} from registry.npmjs.org with the pinned integrity and no install script`);
}
// The no-undef test's lockfile entries: each matches app/no-undef-pins.json (version, integrity, a
// permissive licence), is dev only, comes from registry.npmjs.org and has no install script; then all
// are set aside. A listed entry missing from the lockfile fails too.
const NO_UNDEF_PINS = JSON.parse(read('no-undef-pins.json')).packages;
const NO_UNDEF_LICENCES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BlueOak-1.0.0']);
assert(Object.keys(NO_UNDEF_PINS).length === 68, `no-undef: 68 pinned lockfile entries (${Object.keys(NO_UNDEF_PINS).length})`);
const noUndefBad = Object.entries(NO_UNDEF_PINS).filter(([key, [version, integrity, licence]]) => {
  const entry = currentLock.packages[key] || {};
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
  return !(entry.version === version && entry.integrity === integrity && entry.license === licence
    && NO_UNDEF_LICENCES.has(licence) && !entry.hasInstallScript && entry.dev === true
    && entry.resolved === `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`);
}).map(([key]) => key);
assert(noUndefBad.length === 0, `no-undef: every pinned entry matches its version, integrity and licence, dev only, from registry.npmjs.org, no install script${noUndefBad.length ? ' (bad: ' + noUndefBad.join(', ') + ')' : ''}`);
const withoutOwnVersion = (lockText) => {
  const lock = JSON.parse(lockText);
  delete lock.version;
  if (lock.packages && lock.packages['']) {
    delete lock.packages[''].version;
    delete lock.packages[''].hasInstallScript;
    if (lock.packages[''].dependencies) delete lock.packages[''].dependencies[S15_DEPENDENCY[0]];
    if (lock.packages[''].dependencies) delete lock.packages[''].dependencies[IP_DEPENDENCY[0]];
    if (lock.packages[''].dependencies) delete lock.packages[''].dependencies[S93_DEPENDENCY[0]];
    if (lock.packages[''].dependencies) delete lock.packages[''].dependencies[NODE_PTY_DEPENDENCY[0]];
    if (lock.packages[''].devDependencies) lock.packages[''].devDependencies.electron = basePkg.devDependencies.electron;
    if (lock.packages[''].devDependencies) delete lock.packages[''].devDependencies[S72_DEV_DEPENDENCY[0]];
    if (lock.packages[''].dependencies) for (const [name] of S75_DEPENDENCIES) delete lock.packages[''].dependencies[name];
    if (lock.packages[''].devDependencies) for (const [name] of NO_UNDEF_DEV_DEPENDENCIES) delete lock.packages[''].devDependencies[name];
  }
  for (const key of Object.keys(NO_UNDEF_PINS)) if (lock.packages) delete lock.packages[key];
  for (const key of Object.keys(S75_PINS)) if (lock.packages) delete lock.packages[key];
  for (const key of S75_NOW_RUNTIME) if (lock.packages && lock.packages[key]) delete lock.packages[key].dev;
  // S15's top-level playwright-core (before S72) and its nested copies (after S72) are both set
  // aside, so this comparison holds against a base on either side of S72.
  for (const key of [...Object.keys(S15_LOCK), ...Object.keys(S72_LOCK)]) if (lock.packages) delete lock.packages[key];
  for (const key of Object.keys(IP_LOCK)) if (lock.packages) delete lock.packages[key];
  for (const key of Object.keys(S93_LOCK)) if (lock.packages) delete lock.packages[key];
  for (const key of Object.keys(NODE_PTY_LOCK)) if (lock.packages) delete lock.packages[key];
  for (const key of Object.keys(AUDIT_FIX)) {
    if (lock.packages && lock.packages[key]) {
      delete lock.packages[key].version;
      delete lock.packages[key].resolved;
      delete lock.packages[key].integrity;
    }
  }
  return JSON.stringify(lock);
};
assert(withoutOwnVersion(read('package-lock.json')) === withoutOwnVersion(fromBase('package-lock.json')),
  'package-lock.json has no dependency delta from base beyond the S02 audit fix, S15\'s three entries, S36\'s Electron pin, #162\'s ipaddr.js, S72\'s playwright-core, S75\'s MCP SDK, S93\'s Defender, the no-undef test\'s ESLint and #815\'s node-pty pin');
const requiredTests = [
  'quick-links-policy.test.js', 'quick-links-store.test.js', 'quick-links-ipc.test.js',
  'quick-links-integration.test.js', 'renderer/quick-links-view.test.js',
];
const suites = getTestFiles();
for (const suite of requiredTests) {
  assert(suites.filter((file) => file === suite).length === 1,
    `${suite} is reachable exactly once from npm test`);
}

async function verifyQuickLinksBoot() {
  process.stdout.write('\nQuick Links loads saved links on renderer boot\n');
  const entries = [
    { id: 'saved-docs', label: 'Saved documentation', url: 'https://docs.example.org/' },
    { id: 'saved-board', label: 'Saved project board', url: 'https://board.example.org/' },
  ];
  let listCalls = 0;
  const document = await bootRenderer({
    cc: {
      quickLinksList: async () => {
        listCalls += 1;
        return { ok: true, config: { schemaVersion: 1, entries } };
      },
    },
  });
  assert(typeof document.getElementById('quickLinksManage').onclick === 'function', 'boot wires the Quick Links Manage button');
  assert(listCalls === 1, `boot requests the saved Quick Links once (got ${listCalls})`);
  const buttons = document.getElementById('quickLinksList').children.filter((node) => node.tagName === 'BUTTON');
  const labels = buttons.map((button) => button.textContent);
  assert(JSON.stringify(labels) === JSON.stringify(entries.map((entry) => entry.label)),
    `boot renders the saved Quick Link buttons in order (got ${JSON.stringify(labels)})`);
}

verifyQuickLinksBoot().then(() => {
  process.stdout.write(`\nquick-links-integration: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
}, (error) => {
  process.stderr.write(`quick-links-integration harness failed: ${error.stack}\n`);
  process.exitCode = 1;
});
