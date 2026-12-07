'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const store = /^const securePath = .*\n[\s\S]*?(?=^let geminiKey =)/m.exec(main);
assert.ok(store, 'main defines the secure store');

for (const [code, expected] of [['EACCES', 'EACCES'], ['private diagnostic', 'unknown error']]) {
  const logs = [];
  const originalFailure = new Error('write failed');
  const cleanupFailure = Object.assign(new Error('private cleanup message'), { code });
  const saveSecure = runInNewContext(store[0] + '\nsaveSecure', {
    app: { getPath: () => 'fixture' },
    path,
    crypto: { randomUUID: () => 'fixture-id' },
    fs: {
      openSync: () => 1,
      writeFileSync: () => {},
      closeSync: () => {},
      renameSync: () => { throw originalFailure; },
      rmSync: () => { throw cleanupFailure; },
    },
    tlog: (line, kind) => logs.push({ line, kind }),
  });
  assert.throws(() => saveSecure({ existing: true }), (error) => error === originalFailure);
  assert.deepEqual(logs, [{
    line: '[secure] could not remove the temporary secure.json file [' + expected + ']',
    kind: 'error',
  }]);
}

console.log('secure-cleanup passed');
