'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/\r\n/g, '\n');
const main = read('main.js');
const keys = main.match(/^const SETTING_KEYS = new Set\(\[[\s\S]*?^\]\);/m);
const handler = main.match(/^handleTrustedIpc\('save-settings', async \(partial\) => \{[\s\S]*?^\}\);/m);
assert.ok(keys && handler, 'main defines the setting keys and registers save-settings');

async function run() {
  const notices = [];
  let save;
  let fileAccesses = 0;
  const settingKeys = runInNewContext(keys[0] + '\n' + handler[0] + '\nArray.from(SETTING_KEYS)', {
    handleTrustedIpc: (channel, fn) => {
      assert.equal(channel, 'save-settings');
      save = fn;
    },
    reportIpcRefusal: (channel, reason) => {
      const message = channel + ' refused: ' + reason;
      notices.push(message);
      return message;
    },
    settingsPath: () => { fileAccesses++; throw new Error('invalid patch reached settings storage'); },
  });

  for (const patch of [undefined, null, [], ['theme'], 'theme', 42, true]) {
    await assert.rejects(save(patch), /invalid-settings-patch/);
    assert.match(notices.at(-1), /invalid-settings-patch/);
  }
  await assert.rejects(save({ theme: 'fixture', unusedPreference: true }), /unknown-setting.*unusedPreference/);
  assert.match(notices.at(-1), /unknown-setting/);
  await assert.rejects(save({ ['line\nbreak']: true }), (error) =>
    /unknown-setting/.test(error.message) && !error.message.includes('\n'));
  // The rejected key is renderer text: it reaches Logs only escaped to printable ASCII and cut to
  // 80 characters. A right-to-left override or a line separator survives JSON.stringify unescaped,
  // so these cases fail if the escaping step is removed.
  await assert.rejects(save({ ['a‮b c']: true }), (error) =>
    /^[\x20-\x7e]*$/.test(error.message) && error.message.includes('"a\\u202eb\\u2028c"')
    && !error.message.includes('(truncated)'));
  await assert.rejects(save({ ['k'.repeat(200)]: true }), (error) =>
    error.message.includes('"' + 'k'.repeat(80) + '" (truncated)') && !error.message.includes('k'.repeat(81)));
  await assert.rejects(save({ ['k'.repeat(80)]: true }), (error) =>
    error.message.includes('"' + 'k'.repeat(80) + '"') && !error.message.includes('(truncated)'));
  assert.equal(fileAccesses, 0, 'refused patches never access settings storage');

  const renderer = read('renderer/app.js');
  const shell = read('renderer/shell-nav.js');
  const rendererKeys = new Set([
    ...Array.from(renderer.matchAll(/\bsavePreference\('([A-Za-z][A-Za-z0-9]*)',/g), ([, key]) => key),
    ...Array.from(renderer.matchAll(/\bcc\.saveSettings\(\{\s*([A-Za-z][A-Za-z0-9]*)\s*:/g), ([, key]) => key),
    ...Array.from(shell.matchAll(/\bsave\(\{\s*([A-Za-z][A-Za-z0-9]*)\s*:/g), ([, key]) => key),
  ]);
  assert.deepEqual(Array.from(settingKeys).sort(), [...rendererKeys].sort(),
    'main recognizes exactly the settings written by the renderer and its shell');
}

// Count the case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
run().then(() => { passed++; }, (error) => {
  failed++;
  console.error(error);
  process.exitCode = 1;
}).finally(() => process.stdout.write(`settings-ipc: ${passed} passed, ${failed} failed\n`));
