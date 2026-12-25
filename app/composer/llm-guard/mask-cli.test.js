'use strict';

// S93, the routines half (issue #653, part 1): the secret-masking command (mask-cli.js). The fake
// keys are built at run time from repeated characters, plainly test data, as in secrets.test.js.

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { run, EXIT } = require('./mask-cli');
const { MaskerError, MAX_MASK_CHARS } = require('./secrets');

const CLI = path.join(__dirname, 'mask-cli.js');
const fakeGh = () => `ghp_${'A'.repeat(36)}`;
const fakeAnt = () => `sk-ant-api03-${'A'.repeat(93)}AA`;

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

// Drives run() with in-memory input; returns { code, out, err }.
function drive(argv, { stdin, files = {}, tty = false, masker, makeMasker } = {}) {
  let out = '';
  let err = '';
  const code = run(argv, {
    readFile: (p) => {
      if (!(p in files)) { const e = new Error(`ENOENT: no such file, open '${p}'`); e.code = 'ENOENT'; throw e; }
      return Buffer.from(files[p]);
    },
    readStdin: () => (Buffer.isBuffer(stdin) ? stdin : Buffer.from(stdin == null ? '' : stdin)),
    stdinIsTTY: tty,
    out: (s) => { out += s; },
    err: (s) => { err += s; },
    makeMasker: makeMasker || (masker ? () => masker : undefined),
  });
  return { code, out, err };
}

test('a planted fake GitHub token in a comment draft is masked before it is printed', () => {
  const draft = `Fixed in abc123.\nThe token was ${fakeGh()} in the log.\n`;
  const r = drive([], { stdin: draft });
  assert.equal(r.code, EXIT.OK);
  assert.ok(!r.out.includes(fakeGh()), r.out);
  assert.match(r.out, /\[secret masked: [^\]]*GitHub[^\]]*\]/);
  assert.ok(r.out.startsWith('Fixed in abc123.\nThe token was '), r.out);
  assert.match(r.err, /^mask-cli: masked 1 secret \(.*GitHub.*\)\n$/);
});

test('an Anthropic key and a GitHub token are both masked, and the count says 2', () => {
  const r = drive([], { stdin: `a ${fakeAnt()}\nb ${fakeGh()}\n` });
  assert.equal(r.code, EXIT.OK);
  assert.ok(!r.out.includes(fakeAnt()) && !r.out.includes(fakeGh()), r.out);
  assert.match(r.err, /^mask-cli: masked 2 secrets \(/);
  assert.match(r.err, /Anthropic API Key/);
});

test('clean text passes through byte for byte and says clean', () => {
  const body = '## Independent review (Opus)\n\nNo findings. CI green on 62ea6e8.\n\n- [x] done\n';
  const r = drive([], { stdin: body });
  assert.equal(r.code, EXIT.OK);
  assert.equal(r.out, body);
  assert.equal(r.err, 'mask-cli: clean\n');
});

test('empty or whitespace-only input is clean, prints itself, and says empty input', () => {
  for (const body of ['', '  \n\t\n']) {
    const r = drive([], { stdin: body });
    assert.equal(r.code, EXIT.OK);
    assert.equal(r.out, body);
    assert.equal(r.err, 'mask-cli: clean (empty input)\n');
  }
});

test('CRLF line ends and a leading UTF-8 BOM pass through unchanged', () => {
  const crlf = 'line one\r\nline two\r\n';
  const r1 = drive([], { stdin: crlf });
  assert.equal(r1.out, crlf);
  assert.equal(r1.err, 'mask-cli: clean\n');
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\r\n')]);
  const r2 = drive([], { stdin: bom });
  assert.equal(r2.code, EXIT.OK);
  assert.ok(Buffer.from(r2.out, 'utf8').equals(bom), JSON.stringify(r2.out));
  const r3 = drive([], { stdin: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`k ${fakeGh()}\r\n`)]) });
  assert.ok(r3.out.startsWith('\ufeffk [secret masked: ') && r3.out.endsWith('\r\n') && !r3.out.includes(fakeGh()), r3.out);
});

test('a masker that fails while it is built refuses with exit 2 and its reason', () => {
  const r = drive([], { stdin: `key ${fakeGh()}`, makeMasker: () => { throw new MaskerError('a pattern failed to compile'); } });
  assert.equal(r.code, EXIT.REFUSED);
  assert.equal(r.out, '');
  assert.equal(r.err, 'mask-cli: refused (secret masking refused: a pattern failed to compile)\n');
});

test('a file argument is read instead of stdin', () => {
  const r = drive(['body.md'], { files: { 'body.md': `key ${fakeGh()}` }, stdin: 'ignored' });
  assert.equal(r.code, EXIT.OK);
  assert.ok(!r.out.includes(fakeGh()) && !r.out.includes('ignored'), r.out);
});

test('a file that can\'t be read refuses with its reason and prints nothing', () => {
  const r = drive(['missing.md']);
  assert.equal(r.code, EXIT.REFUSED);
  assert.equal(r.out, '');
  assert.match(r.err, /^mask-cli: refused \(the text could not be read: ENOENT/);
});

test('a masker that throws refuses visibly and prints nothing, never the unmasked text', () => {
  const body = `key ${fakeGh()}`;
  for (const boom of [new MaskerError('a pattern failed to compile'), new TypeError('oops')]) {
    const r = drive([], { stdin: body, masker: { mask: () => { throw boom; } } });
    assert.equal(r.code, EXIT.REFUSED);
    assert.equal(r.out, '');
    assert.match(r.err, /^mask-cli: refused \(/);
  }
  const r2 = drive([], { stdin: body, masker: { mask: () => { throw new TypeError('oops'); } } });
  assert.match(r2.err, /secret masking failed \(oops\)/);
});

test('a masker that answers without text refuses, never prints the input', () => {
  const r = drive([], { stdin: `key ${fakeGh()}`, masker: { mask: () => ({ valid: true }) } });
  assert.equal(r.code, EXIT.REFUSED);
  assert.equal(r.out, '');
  assert.match(r.err, /the masker gave no text/);
});

test('text over the masker\'s cap refuses and prints nothing', () => {
  const r = drive([], { stdin: 'x'.repeat(MAX_MASK_CHARS + 1) });
  assert.equal(r.code, EXIT.REFUSED);
  assert.equal(r.out, '');
  assert.match(r.err, /over 262144 characters/);
  const huge = drive([], { stdin: Buffer.alloc(MAX_MASK_CHARS * 4 + 1, 0x61) });
  assert.equal(huge.code, EXIT.REFUSED);
  assert.equal(huge.out, '');
});

test('bytes that are not valid UTF-8 refuse, so no swapped character hides a key', () => {
  const bytes = Buffer.concat([Buffer.from('ghp_'), Buffer.from([0xff]), Buffer.from('A'.repeat(36))]);
  const r = drive([], { stdin: bytes });
  assert.equal(r.code, EXIT.REFUSED);
  assert.equal(r.out, '');
  assert.match(r.err, /not valid UTF-8/);
});

test('a terminal on stdin with no file, two arguments, or --help is a usage error with no output', () => {
  for (const [argv, opts] of [[[], { tty: true }], [['a', 'b'], {}], [['--help'], {}], [['-h'], {}]]) {
    const r = drive(argv, opts);
    assert.equal(r.code, EXIT.USAGE, JSON.stringify(argv));
    assert.equal(r.out, '');
    assert.match(r.err, /usage: node app\/composer\/llm-guard\/mask-cli\.js/);
  }
});

test('the real command, piped as a routine would, masks the key and exits 0', () => {
  const draft = `Run by: worker\n${fakeGh()}\n`;
  const p = spawnSync(process.execPath, [CLI], { input: draft, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(!p.stdout.includes(fakeGh()), p.stdout);
  assert.ok(p.stdout.startsWith('Run by: worker\n[secret masked: '), p.stdout);
  assert.match(p.stderr, /^mask-cli: masked 1 secret/);
});

test('the real command reads a file argument, and refuses a missing one with exit 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mask-cli-'));
  try {
    const f = path.join(dir, 'body.md');
    fs.writeFileSync(f, `token ${fakeGh()}\n`);
    const ok = spawnSync(process.execPath, [CLI, f], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(!ok.stdout.includes(fakeGh()), ok.stdout);
    const bad = spawnSync(process.execPath, [CLI, path.join(dir, 'nope.md')], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /^mask-cli: refused \(the text could not be read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the command loads with no npm packages: its whole require graph is Node\'s own modules and repo files', () => {
  // A cloud routine runs it from a fresh clone, with no `npm install`. Walks every require from
  // mask-cli.js, resolving relative ones from the requiring file.
  const { builtinModules } = require('node:module');
  const seen = new Set();
  let requires = 0;
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/^\s*import\s/m.test(src) && !/require\(\s*[^'"\s)]/.test(src), `${file} loads a module some other way`);
    for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      requires++;
      const spec = m[1];
      if (spec.startsWith('node:') || builtinModules.includes(spec)) continue;
      assert.ok(spec.startsWith('.'), `${path.relative(__dirname, file)} requires the package ${spec}`);
      walk(require.resolve(spec, { paths: [path.dirname(file)] }));
    }
  };
  walk(CLI);
  assert.ok(seen.size >= 5 && requires >= 7, `the walk reached ${seen.size} files and ${requires} requires`);
  for (const f of ['secrets.js', 'secret-patterns.js']) assert.ok(seen.has(path.join(__dirname, f)), f);
});

// The real command, fed a large body in pauses as a slow producer writes it (the case where a plain
// readFileSync(0) fails with EAGAIN on Linux).
function chunkedRun() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CLI], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    const line = `${'word '.repeat(2000)}\n`; // 10,001 characters
    let i = 0;
    const t = setInterval(() => {
      p.stdin.write(i === 10 ? `token ${fakeGh()}\n` : line);
      if (++i >= 20) { clearInterval(t); p.stdin.end(); }
    }, 25);
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

chunkedRun().then((r) => {
  test('the real command reads a large body written in pauses, to the end, and masks it', () => {
    assert.equal(r.code, 0, r.err);
    assert.ok(!r.out.includes(fakeGh()), 'the token is masked');
    assert.equal(r.out.split('\n').length, 21, 'every line arrived');
    assert.match(r.err, /^mask-cli: masked 1 secret/);
  });
}, (e) => test('the chunked spawn starts', () => { throw e; })).then(() => {
  console.log(`mask-cli: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
});
