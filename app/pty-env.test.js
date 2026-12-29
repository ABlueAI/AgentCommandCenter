'use strict';
// Run: node app/pty-env.test.js
//
// P1 FENCED-ROLE ENVIRONMENT CONTAINMENT. Exercises the ACTUAL pure builder with poisoned base
// environments, all role/launch classes, explicit pane-status injection, ASCII-case-insensitive
// Windows names, a libuv proxy/negative contrast, and the production node-pty/ConPTY spawn path.
// Source tripwires inspect app/main.js only so their own fixture text cannot satisfy the
// production-wiring assertions.

const assertNode = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const admissionConfig = require('./admission-budget-config');
const {
  PANE_STATUS_ENV_KEYS,
  FENCED_ENV_ALLOWLIST,
  copyAllowedWindowsEnv,
  omitReservedWindowsEnv,
  buildMainIssuedEnv,
  buildPtyEnv,
} = require('./pty-env');

const IDENTITY_NAMES = ['USERNAME', 'USERDOMAIN', 'LOGONSERVER'];
const IDENTITY_POISON = Object.freeze({
  USERNAME: 'poison-real-parent-username',
  USERDOMAIN: 'poison-real-parent-domain',
  LOGONSERVER: 'poison-real-parent-logonserver',
});
const RESERVED_CANONICAL_NAMES = Object.freeze([
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'ENABLE_CLAUDEAI_MCP_SERVERS',
  'BLUE_HELM_PANE_STATUS_PIPE',
  'BLUE_HELM_PANE_STATUS_PANE_REF',
  'GEMINI_API_KEY',
]);
const PLATFORM_ALIAS_CODE_POINTS = Object.freeze([
  0x00DF, // sharp-s
  0x0131, // dotless-i
  0x017F, // long-s
  0xFB01, // fi ligature
  0xFB05, // long-s+t ligature
  0xFB06, // s+t ligature
  0x212A, // Kelvin sign
  0x1E9E, // capital sharp-s
]);
const CHILD_PROBE_TIMEOUT_MS = 10000;
const NON_ASCII_REGRESSION_NAMES = Object.freeze(PLATFORM_ALIAS_CODE_POINTS.map((codePoint) => Object.freeze({
  label: `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`,
  name: `P1_${String.fromCodePoint(codePoint)}_REGRESSION`,
  value: `unicode-u${codePoint.toString(16)}-poison`,
})));
const NON_ASCII_REGRESSION_POISON = Object.freeze(Object.fromEntries(
  NON_ASCII_REGRESSION_NAMES.map((entry) => [entry.name, entry.value]),
));
const SEQUENTIAL_PROBE_COUNT = 2;
const PRODUCTION_PROBE_PARENT_TIMEOUT_MS = 2 * SEQUENTIAL_PROBE_COUNT * CHILD_PROBE_TIMEOUT_MS;

function runNodePtyTextProbe(pty, env, marker, payloadLines) {
  const beginMarker = `${marker}_BEGIN`;
  const endMarker = `${marker}_END`;
  const command = [
    `[Console]::WriteLine('${beginMarker}')`,
    ...payloadLines,
    `[Console]::WriteLine('${endMarker}')`,
    'exit',
  ].join('; ');

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
        name: 'xterm-256color',
        cols: 240,
        rows: 80,
        cwd: process.cwd(),
        env,
      });
    } catch (error) {
      return resolve({ unavailable: true, reason: String((error && (error.code || error.name)) || 'spawn-threw') });
    }

    let output = '';
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      callback();
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`${marker} probe timed out`))), CHILD_PROBE_TIMEOUT_MS);
    child.onData((data) => { output += data; });
    child.onExit(() => finish(() => {
      const cleaned = output.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '');
      const start = cleaned.lastIndexOf(beginMarker);
      if (start < 0) return reject(new Error(`${marker} probe emitted no begin marker: ${JSON.stringify(output)}`));
      const tail = cleaned.slice(start + beginMarker.length);
      const end = tail.indexOf(endMarker);
      if (end < 0) return reject(new Error(`${marker} probe emitted no end marker`));
      resolve({ unavailable: false, payload: tail.slice(0, end) });
    }));
  });
}

function markedValues(output, marker) {
  const values = [];
  let offset = 0;
  while (offset < output.length) {
    const start = output.indexOf(marker, offset);
    if (start < 0) break;
    const valueStart = start + marker.length;
    const lineEnd = output.slice(valueStart).search(/[\r\n]/);
    const end = lineEnd < 0 ? output.length : valueStart + lineEnd;
    values.push(output.slice(valueStart, end).trim());
    offset = end;
  }
  return values;
}

function markedValue(output, marker) {
  const values = markedValues(output, marker);
  return values.length ? values[values.length - 1] : '';
}

async function runIdentityProbeChild() {
  let pty;
  try { pty = require('@lydell/node-pty'); }
  catch (error) {
    process.stdout.write(JSON.stringify({ skipped: true, reason: String((error && (error.code || error.name)) || 'module-unavailable') }));
    return;
  }
  const fenced = buildPtyEnv({
    baseEnv: process.env,
    fencedRole: true,
    videoScout: false,
    paneStatusEnv: {},
  });
  const builtIdentity = Object.fromEntries(IDENTITY_NAMES.map((name) => [name,
    Object.prototype.hasOwnProperty.call(fenced, name) ? fenced[name] : null]));
  const libuvChild = spawnSync(process.execPath, ['-e',
    `process.stdout.write(JSON.stringify(Object.fromEntries(${JSON.stringify(IDENTITY_NAMES)}.map((name) => [name, process.env[name] ?? null]))))`,
  ], { env: fenced, encoding: 'utf8', windowsHide: true });
  if (libuvChild.status !== 0) throw new Error(`libuv child failed: ${libuvChild.stderr || libuvChild.status}`);

  const fencedProbe = await runNodePtyTextProbe(pty, fenced, '__P1_FENCED_ENV__', [
    "$names = @([Environment]::GetEnvironmentVariables('Process').Keys | ForEach-Object { [string]$_ } | Sort-Object)",
    "foreach ($name in $names) { [Console]::WriteLine('__P1_NAME__' + $name) }",
    "[Console]::WriteLine('__P1_USERNAME__' + [Environment]::GetEnvironmentVariable('USERNAME', 'Process'))",
    "[Console]::WriteLine('__P1_USERDOMAIN__' + [Environment]::GetEnvironmentVariable('USERDOMAIN', 'Process'))",
    "[Console]::WriteLine('__P1_LOGONSERVER__' + [Environment]::GetEnvironmentVariable('LOGONSERVER', 'Process'))",
  ]);
  if (fencedProbe.unavailable) {
    process.stdout.write(JSON.stringify({ skipped: true, reason: fencedProbe.reason }));
    return;
  }

  const collisionSource = {
    ...process.env,
    claude_code_subprocess_env_scrub: 'ambient-scrub-poison',
    gemini_api_key: 'ambient-gemini-poison',
    Blue_Helm_Pane_Status_Pipe: 'ambient-pipe-poison',
    blue_helm_pane_status_pane_ref: 'ambient-token-poison',
    ...NON_ASCII_REGRESSION_POISON,
  };
  const collisionEnv = buildPtyEnv({
    baseEnv: collisionSource,
    fencedRole: false,
    videoScout: true,
    geminiKey: 'sentinel-main-gemini',
    paneStatusEnv: {
      BLUE_HELM_PANE_STATUS_PIPE: 'sentinel-main-pipe',
      BLUE_HELM_PANE_STATUS_PANE_REF: 'sentinel-main-token',
    },
  });
  const collisionProbe = await runNodePtyTextProbe(pty, collisionEnv, '__P1_RESERVED_ENV__', [
    "$names = @([Environment]::GetEnvironmentVariables('Process').Keys | ForEach-Object { [string]$_ } | Sort-Object)",
    "foreach ($name in $names) { [Console]::WriteLine('__P1_RESERVED_NAME__' + $name) }",
    "[Console]::WriteLine('__P1_SCRUB__' + [Environment]::GetEnvironmentVariable('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'Process'))",
    "[Console]::WriteLine('__P1_GEMINI__' + [Environment]::GetEnvironmentVariable('GEMINI_API_KEY', 'Process'))",
    "[Console]::WriteLine('__P1_PIPE__' + [Environment]::GetEnvironmentVariable('BLUE_HELM_PANE_STATUS_PIPE', 'Process'))",
    "[Console]::WriteLine('__P1_TOKEN__' + [Environment]::GetEnvironmentVariable('BLUE_HELM_PANE_STATUS_PANE_REF', 'Process'))",
  ]);
  if (collisionProbe.unavailable) {
    process.stdout.write(JSON.stringify({ skipped: true, reason: collisionProbe.reason }));
    return;
  }

  process.stdout.write(JSON.stringify({
    builtIdentity,
    libuvIdentity: JSON.parse(libuvChild.stdout),
    fencedBuiltNames: Object.keys(fenced).sort(),
    fencedTier1Names: Object.keys(copyAllowedWindowsEnv(process.env, FENCED_ENV_ALLOWLIST)).sort(),
    nodePtyFenced: {
      names: markedValues(fencedProbe.payload, '__P1_NAME__'),
      username: markedValue(fencedProbe.payload, '__P1_USERNAME__'),
      userdomain: markedValue(fencedProbe.payload, '__P1_USERDOMAIN__'),
      logonserver: markedValue(fencedProbe.payload, '__P1_LOGONSERVER__'),
    },
    collisionSourceNonAsciiPoisonPresent: Object.keys(NON_ASCII_REGRESSION_POISON)
      .every((name) => Object.prototype.hasOwnProperty.call(collisionSource, name)),
    collisionBuiltNames: Object.keys(collisionEnv).sort(),
    nodePtyCollision: {
      names: markedValues(collisionProbe.payload, '__P1_RESERVED_NAME__'),
      scrub: markedValue(collisionProbe.payload, '__P1_SCRUB__'),
      gemini: markedValue(collisionProbe.payload, '__P1_GEMINI__'),
      pipe: markedValue(collisionProbe.payload, '__P1_PIPE__'),
      token: markedValue(collisionProbe.payload, '__P1_TOKEN__'),
    },
  }));
}

if (process.argv[2] === '--identity-probe-child') {
  runIdentityProbeChild().then(() => process.exit(0)).catch((error) => {
    process.stderr.write(String((error && error.stack) || error));
    process.exit(1);
  });
} else {
let passed = 0, failed = 0, skipped = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function skip(label) {
  process.stdout.write(`  - SKIP: ${label}\n`);
  skipped++;
}
function deepEqual(actual, expected, label) {
  try { assertNode.deepStrictEqual(actual, expected); assert(true, label); }
  catch { assert(false, label); }
}
function asciiFoldedKeys(env) {
  return Object.keys(env || {}).map((name) => name.replace(/[a-z]/g, (ch) => ch.toUpperCase())).sort();
}
function foldAscii(name) {
  return typeof name === 'string' && /^[\x20-\x7E]+$/.test(name)
    ? name.replace(/[a-z]/g, (ch) => ch.toUpperCase())
    : null;
}
function caseVariants(name) {
  const variants = new Set([name, name.toLowerCase(), name.toUpperCase()]);
  variants.add([...name].map((ch, index) => index % 2 ? ch.toLowerCase() : ch.toUpperCase()).join(''));
  for (let index = 0; index < name.length; index++) {
    if (!/[A-Za-z]/.test(name[index])) continue;
    variants.add(name.slice(0, index)
      + (name[index] === name[index].toUpperCase() ? name[index].toLowerCase() : name[index].toUpperCase())
      + name.slice(index + 1));
  }
  return [...variants];
}
function reservedFamilyNames(envOrNames, expectedName) {
  const names = Array.isArray(envOrNames) ? envOrNames : Object.keys(envOrNames || {});
  const expected = foldAscii(expectedName);
  return names.filter((name) => foldAscii(name) === expected);
}
function hasExactCanonicalReservedFamily(envOrNames, expectedName, expectedCount) {
  const family = reservedFamilyNames(envOrNames, expectedName);
  return expectedCount === 0
    ? family.length === 0
    : family.length === 1 && family[0] === expectedName;
}
function observedChildEnv(env) {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (child.status !== 0) return { ok: false, env: null };
  try { return { ok: true, env: JSON.parse(child.stdout) }; }
  catch { return { ok: false, env: null }; }
}

const FENCED_ROLES = new Set(['web-scout', 'operator', 'source-scout', 'page-reader']);
const ALL_ROLES = ['builder', 'reviewer', 'codebase-scout', 'web-scout', 'operator', 'source-scout', 'page-reader'];
const isFenced = (opts) => Boolean(!opts.videoScout && opts.role && FENCED_ROLES.has(opts.role));
const PANE_ENV = {
  BLUE_HELM_PANE_STATUS_PIPE: '\\\\.\\pipe\\blue-helm-pane-status-test',
  BLUE_HELM_PANE_STATUS_PANE_REF: 'main-issued-token',
};
const ALWAYS_RESERVED_ENV_NAMES = [
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'ENABLE_CLAUDEAI_MCP_SERVERS',
  'BLUE_HELM_PANE_STATUS_PIPE',
  'BLUE_HELM_PANE_STATUS_PANE_REF',
];
const POISON = Object.freeze({
  ANTHROPIC_API_KEY: 'poison-anthropic',
  OPENAI_API_KEY: 'poison-openai',
  GEMINI_API_KEY: 'poison-gemini',
  AWS_SECRET_ACCESS_KEY: 'poison-aws',
  AZURE_CLIENT_SECRET: 'poison-azure',
  GITHUB_TOKEN: 'poison-github',
  NPM_TOKEN: 'poison-npm',
  STRIPE_SECRET_KEY: 'poison-stripe',
  STARBOARD_SERVICE_TOKEN: 'poison-business',
  DATABASE_URL: 'poison-database',
  CUSTOM_SECRET: 'poison-generic',
  CHROME_CRASHPAD_PIPE_NAME: 'poison-host-tooling',
  ELECTRON_RUN_AS_NODE: 'poison-electron',
  BLUE_HELM_ADMISSION_ENABLED: 'poison-admission',
  BLUE_HELM_PANE_STATUS_PIPE: 'poison-ambient-pipe',
  BLUE_HELM_PANE_STATUS_PANE_REF: 'poison-ambient-token',
});
const BASE_ENV = {
  Path: 'C:\\Windows\\System32;C:\\Tools',
  pathext: '.COM;.EXE;.BAT;.CMD',
  SYSTEMROOT: 'C:\\Windows',
  windir: 'C:\\Windows',
  systemdrive: 'C:',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  USERPROFILE: 'C:\\Users\\blue',
  HOMEDRIVE: 'C:',
  HOMEPATH: '\\Users\\blue',
  APPDATA: 'C:\\Users\\blue\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\blue\\AppData\\Local',
  TEMP: 'C:\\Temp',
  TMP: 'C:\\Temp',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramW6432: 'C:\\Program Files',
  ProgramData: 'C:\\ProgramData',
  PSModulePath: 'C:\\Modules',
  NUMBER_OF_PROCESSORS: '16',
  PROCESSOR_ARCHITECTURE: 'AMD64',
  OS: 'Windows_NT',
  USERNAME: 'poison-tier2-username',
  USERDOMAIN: 'poison-tier2-domain',
  COMPUTERNAME: 'poison-tier2-computer',
  LOGONSERVER: 'poison-unknown-logonserver',
  NODE_EXTRA_CA_CERTS: 'C:\\host-tooling\\ca.pem',
  CLAUDE_CONFIG_DIR: 'C:\\host-tooling\\claude',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  claude_code_subprocess_env_scrub: 'ambient-scrub-poison',
  gemini_api_key: 'ambient-case-gemini-poison',
  Blue_Helm_Pane_Status_Pipe: 'ambient-case-pipe-poison',
  blue_helm_pane_status_pane_ref: 'ambient-case-token-poison',
  ...NON_ASCII_REGRESSION_POISON,
  ...POISON,
};

process.stdout.write('\n-- approved Tier 1 allowlist --\n');
{
  const expected = [
    'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'USERPROFILE',
    'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramFiles',
    'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'PSModulePath',
    'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  ];
  deepEqual(FENCED_ENV_ALLOWLIST, expected, 'the production allowlist is exactly Blue-approved Tier 1, in declared order');
  assert(Object.isFrozen(FENCED_ENV_ALLOWLIST), 'the production allowlist is frozen');
  assert(FENCED_ENV_ALLOWLIST.includes('ProgramFiles(x86)'), 'ProgramFiles(x86) is an explicit positive control');
  for (const name of Object.keys(POISON)) {
    assert(Object.prototype.hasOwnProperty.call(BASE_ENV, name), `poison ${name} genuinely entered the base fixture`);
  }
  for (const name of Object.keys(NON_ASCII_REGRESSION_POISON)) {
    assert(Object.prototype.hasOwnProperty.call(BASE_ENV, name),
      `named non-ASCII regression poison ${name} genuinely entered the base fixture`);
  }
  assert(NON_ASCII_REGRESSION_NAMES.length === 8,
    'all eight reviewer-named platform aliases remain explicit regression inputs');
}

process.stdout.write('\n-- fenced construction --\n');
{
  const env = buildPtyEnv({
    baseEnv: BASE_ENV,
    fencedRole: true,
    videoScout: false,
    geminiKey: 'main-issued-gemini',
    paneStatusEnv: PANE_ENV,
  });
  const expectedAmbient = copyAllowedWindowsEnv(BASE_ENV, FENCED_ENV_ALLOWLIST);
  deepEqual(env, {
    ...expectedAmbient,
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    ...PANE_ENV,
  }, 'a fenced environment is exactly Tier 1 plus explicit scrub and pane-status injection');
  assert(env.Path === BASE_ENV.Path && !Object.prototype.hasOwnProperty.call(env, 'PATH'),
    'PATH matches case-insensitively while preserving the source spelling and exact value');
  assert(env.SYSTEMROOT === BASE_ENV.SYSTEMROOT && !Object.prototype.hasOwnProperty.call(env, 'SystemRoot'),
    'SystemRoot matches case-insensitively while preserving the source spelling and exact value');
  assert(env['ProgramFiles(x86)'] === BASE_ENV['ProgramFiles(x86)'], 'ProgramFiles(x86) survives with its exact value');
  for (const name of Object.keys(POISON)) {
    if (name.startsWith('BLUE_HELM_PANE_STATUS_')) continue;
    assert(!asciiFoldedKeys(env).includes(name.toUpperCase()), `fenced output omits poison ${name}`);
  }
  assert(env.BLUE_HELM_PANE_STATUS_PIPE === PANE_ENV.BLUE_HELM_PANE_STATUS_PIPE
    && env.BLUE_HELM_PANE_STATUS_PANE_REF === PANE_ENV.BLUE_HELM_PANE_STATUS_PANE_REF,
  'main-issued pane-status transport survives and overrides no ambient value');
  assert(!Object.values(env).includes('poison-ambient-pipe') && !Object.values(env).includes('poison-ambient-token'),
    'ambient pane-status lookalike values never survive the fenced allowlist');
  assert(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1', 'the Claude subprocess scrub is explicitly forced to 1');
  assert(!Object.prototype.hasOwnProperty.call(env, 'GEMINI_API_KEY'), 'a fenced non-Video-Scout pane receives no Gemini key');
  assert(!Object.values(env).some((value) => typeof value === 'string' && value.startsWith('poison-tier2-')),
    'Blue-rejected Tier 2 identity entries are not copied from the ambient fixture');
}

process.stdout.write('\n-- case collisions and unknown omission --\n');
{
  const copied = copyAllowedWindowsEnv({ Path: 'first', PATH: 'second', UnknownThing: 'x' });
  deepEqual(copied, { Path: 'first' }, 'synthetic case-colliding entries are deduplicated deterministically: first insertion wins');
  assert(!Object.prototype.hasOwnProperty.call(copied, 'UnknownThing'), 'an unknown ambient variable is absent by construction');
  deepEqual(copyAllowedWindowsEnv({ 'Oſ': 'evil-os', 'SyſtemRoot': 'evil-sysroot', 'Programﬁles': 'evil-programfiles' }), {},
    'non-ASCII Unicode folds cannot alias allowlisted ASCII names');
  const reservedSource = {
    Path: 'first-path',
    PATH: 'second-path',
    claude_code_subprocess_env_scrub: 'ambient-scrub',
    Blue_Helm_Pane_Status_Pane_Ref: 'ambient-token',
    ...NON_ASCII_REGRESSION_POISON,
  };
  deepEqual(omitReservedWindowsEnv(reservedSource, [
    'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'GEMINI_API_KEY',
    'BLUE_HELM_PANE_STATUS_PIPE', 'BLUE_HELM_PANE_STATUS_PANE_REF',
  ]), { Path: 'first-path', PATH: 'second-path' },
  'unfenced inheritance removes reserved ASCII-case variants and every non-ASCII name while preserving unrelated printable duplicates');
  deepEqual(reservedSource, {
    Path: 'first-path',
    PATH: 'second-path',
    claude_code_subprocess_env_scrub: 'ambient-scrub',
    Blue_Helm_Pane_Status_Pane_Ref: 'ambient-token',
    ...NON_ASCII_REGRESSION_POISON,
  }, 'reserved removal returns a fresh object without mutating its input');

  const opaqueValue = Object.freeze({ path: 'C:\\café\\unchanged' });
  const nameBoundarySource = {
    SAFE_UNICODE_VALUE: 'C:\\résumé\\unchanged',
    SAFE_NON_STRING_VALUE: opaqueValue,
    'ſAFE_HARBOR': 'non-ascii-name',
    'BAD\tCONTROL': 'control-name',
  };
  const nameBoundary = omitReservedWindowsEnv(nameBoundarySource, ALWAYS_RESERVED_ENV_NAMES);
  assert(nameBoundary.SAFE_UNICODE_VALUE === nameBoundarySource.SAFE_UNICODE_VALUE,
    'a printable-ASCII name preserves its exact Unicode value');
  assert(nameBoundary.SAFE_NON_STRING_VALUE === opaqueValue,
    'the unfenced name boundary adds no value-type filter and preserves object identity');
  assert(!Object.prototype.hasOwnProperty.call(nameBoundary, 'ſAFE_HARBOR')
    && !Object.prototype.hasOwnProperty.call(nameBoundary, 'BAD\tCONTROL'),
  'non-ASCII and non-printable-ASCII names are rejected independently of their values');

  for (const canonical of RESERVED_CANONICAL_NAMES) {
    const variants = caseVariants(canonical);
    const casePoison = Object.fromEntries(variants.map((name, index) => [name, `case-${index}-poison`]));
    const expectedMainIssued = canonical === 'GEMINI_API_KEY'
      ? { GEMINI_API_KEY: 'main-gemini' }
      : canonical === 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB'
        ? { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }
        : canonical === 'ENABLE_CLAUDEAI_MCP_SERVERS'
          ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }
          : { [canonical]: PANE_ENV[canonical] };
    const caseEnv = buildPtyEnv({
      baseEnv: casePoison,
      fencedRole: false,
      videoScout: canonical === 'GEMINI_API_KEY',
      geminiKey: 'main-gemini',
      paneStatusEnv: canonical.startsWith('BLUE_HELM_') ? PANE_ENV : {},
    });
    assert(variants.every((name) => !Object.prototype.hasOwnProperty.call(caseEnv, name) || name === canonical)
      && hasExactCanonicalReservedFamily(caseEnv, canonical, 1)
      && caseEnv[canonical] === expectedMainIssued[canonical],
    `case-permutation property removes every generated ASCII variant of ${canonical} before canonical injection`);
  }

  const protoSource = Object.create(null);
  protoSource.__proto__ = 'ambient-proto-value';
  protoSource.Path = 'ambient-path';
  const protoCopy = omitReservedWindowsEnv(protoSource, ALWAYS_RESERVED_ENV_NAMES);
  assert(Object.prototype.hasOwnProperty.call(protoCopy, '__proto__')
    && protoCopy.__proto__ === 'ambient-proto-value',
  'an ambient __proto__ name is copied as an own data property rather than silently discarded');
  assert(Object.getPrototypeOf(protoCopy) === Object.prototype,
    'reserved omission returns a normal plain environment object after the null-prototype internal copy');

  const regressionEnv = buildPtyEnv({
    baseEnv: NON_ASCII_REGRESSION_POISON,
    fencedRole: false,
    videoScout: true,
    geminiKey: 'regression-main-gemini',
    paneStatusEnv: PANE_ENV,
  });
  deepEqual(regressionEnv, {
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    GEMINI_API_KEY: 'regression-main-gemini',
    ...PANE_ENV,
  }, 'all eight named non-ASCII platform aliases are absent for the single printable-ASCII-name rule');
  for (const entry of NON_ASCII_REGRESSION_NAMES) {
    assert(!Object.prototype.hasOwnProperty.call(regressionEnv, entry.name),
      `${entry.label} regression name is absent from unfenced output`);
  }
  const sparse = buildPtyEnv({ baseEnv: {}, fencedRole: true, videoScout: false, paneStatusEnv: {} });
  deepEqual(sparse, { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, 'missing allowlisted entries are not invented');
  const sparseUnfenced = buildPtyEnv({ baseEnv: null, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  deepEqual(sparseUnfenced, { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
    'invalid base input is normalized to an empty object on the unfenced path too');
}

process.stdout.write('\n-- main-issued reservation drift matrix --\n');
{
  const geminiCases = [undefined, null, '', 0, 'matrix-main-gemini'];
  const paneCases = [
    undefined,
    {},
    PANE_ENV,
    { BLUE_HELM_PANE_STATUS_PIPE: 7, BLUE_HELM_PANE_STATUS_PANE_REF: null },
  ];
  const failures = [];
  let calls = 0;
  for (const videoScout of [false, true]) {
    for (const geminiKey of geminiCases) {
      for (const paneStatusEnv of paneCases) {
        calls++;
        const { mainIssued, reservedNames } = buildMainIssuedEnv({ videoScout, geminiKey, paneStatusEnv });
        const expectedReserved = [...new Set([
          ...Object.keys(mainIssued),
          ...ALWAYS_RESERVED_ENV_NAMES.slice(1),
          ...(videoScout ? ['GEMINI_API_KEY'] : []),
          // MOVED (controlled WebFetch): the mode name is owned by EVERY pane, issued or not.
          'BLUE_HELM_CONTROLLED_WEBFETCH_MODE',
          'BLUE_HELM_PAGE_READER_POLICY',
          'MAKO_LAUNCH_ROLE_ARG', 'MAKO_LAUNCH_ROLE_SETTINGS',
          // S80 part 2: the Composer's dispatch names are owned by every pane, issued or not.
          'MAKO_DISPATCH_PIPE', 'MAKO_DISPATCH_TOKEN', 'MAKO_DISPATCH_PANE_REF',
          // S80 part 2, step 4b: a lane pane's receipt file, owned by every pane, issued or not.
          'MAKO_RECEIPT_FILE',
          // S80 part 2b: a lane worker's write check, owned by every pane, issued or not.
          'MAKO_WRITE_PIPE', 'MAKO_WRITE_REF',
          // S80 part 2b, step 4: a lane worker's ask token, owned by every pane, issued or not.
          'MAKO_ASK_PANE_REF',
          // S80 part 2b, step 4: that worker's --mcp-config text, owned by every pane, issued or not.
          'MAKO_LANE_MCP_CONFIG',
        ])];
        if (!Object.keys(mainIssued).every((name) => reservedNames.includes(name))
          || JSON.stringify(reservedNames) !== JSON.stringify(expectedReserved)) {
          failures.push({ videoScout, geminiKey, paneStatusEnv, mainIssued, reservedNames, expectedReserved });
        }
      }
    }
  }
  assert(calls === 40, 'reservation drift matrix covers 2 Video Scout × 5 Gemini × 4 pane-status cases');
  assert(failures.length === 0,
    'every matrix call reserves emitted keys and the owned pane-status, Gemini, WebFetch, page-reader and role launch names');
}

process.stdout.write('\n-- main-owned page-reader URL policy --\n');
{
  const key = 'BLUE_HELM_PAGE_READER_POLICY';
  const baseEnv = { [key]: 'ambient', [key.toLowerCase()]: 'ambient variant' };
  const policy = require.resolve('./page-reader');
  const issued = buildPtyEnv({ baseEnv, fencedRole: true, pageReaderPolicy: policy });
  assert(issued[key] === policy && Object.keys(issued).filter((name) => name.toUpperCase() === key).length === 1,
    'a fenced page-reader pane receives only the issued validator path');
  for (const opts of [{ fencedRole: true }, { fencedRole: false, pageReaderPolicy: policy }]) {
    const env = buildPtyEnv({ baseEnv, ...opts });
    assert(!Object.keys(env).some((name) => name.toUpperCase() === key),
      'ambient validators are absent from panes without a fenced page-reader policy');
  }
  // Worker F item 4c: the page reader keeps an over-long page in its context, cut, instead of in a
  // file under Claude Code's own folder that the fence refuses to read (app/fence-long-page.test.js).
  const LARGE = 'ENABLE_MCP_LARGE_OUTPUT_FILES';
  const longAmbient = { ...baseEnv, [LARGE]: '1', [LARGE.toLowerCase()]: 'true' };
  const reader = buildPtyEnv({ baseEnv: longAmbient, fencedRole: true, pageReaderPolicy: policy });
  assert(reader[LARGE] === '0' && Object.keys(reader).filter((name) => name.toUpperCase() === LARGE).length === 1,
    'a page-reader pane gets ENABLE_MCP_LARGE_OUTPUT_FILES=0 and no ambient spelling of it');
  const TOKENS = 'MAX_MCP_OUTPUT_TOKENS';
  const tokensReader = buildPtyEnv({ baseEnv: { ...longAmbient, [TOKENS]: '200000', [TOKENS.toLowerCase()]: '9' }, fencedRole: true, pageReaderPolicy: policy });
  assert(tokensReader[TOKENS] === '16000' && Object.keys(tokensReader).filter((name) => name.toUpperCase() === TOKENS).length === 1,
    'a page-reader pane gets MAX_MCP_OUTPUT_TOKENS=16000 and no ambient spelling of it');
  // Claude Code cuts a snapshot's text at tokens x 4 characters, adds a notice of about 330, and saves a
  // tool result whose JSON form is over 100,000 characters to a file the fence refuses. A long Reddit
  // thread's snapshot (an aria tree: one line per element, quotes round nearly every name) is cut and
  // measured as Claude Code measures it.
  const line = (i) => `    - listitem [ref=e${i}]:\n      - link "u/someone_${i}" [ref=e${i}a]\n      - paragraph: "I said \\"yes\\" to it, then \\"no\\""\n      - button "Reply" [ref=e${i}b]\n`;
  let snapshot = '- generic [ref=e0]:\n';
  for (let i = 1; snapshot.length < 400000; i++) snapshot += line(i);
  const cut = snapshot.slice(0, Number(tokensReader[TOKENS]) * 4);
  const notice = '\n\n[OUTPUT TRUNCATED - exceeded ' + tokensReader[TOKENS] + ' token limit]\n\n' + 'x'.repeat(330);
  const measured = JSON.stringify([{ type: 'text', text: cut }, { type: 'text', text: notice }]).length;
  assert(measured < 100000, `a cut long-thread snapshot stays under the 100,000-character save limit as JSON (${measured})`);
  // Claude Code cuts only when the counted tokens are over the limit, so a result at the limit goes
  // through uncut. At an assumed worst 5 characters a token (deep indentation counts cheaply), that
  // uncut result, measured as JSON with a notice's room, must stay under the save limit too.
  const uncut = snapshot.slice(0, Number(tokensReader[TOKENS]) * 5);
  const uncutMeasured = JSON.stringify([{ type: 'text', text: uncut }, { type: 'text', text: notice }]).length;
  assert(uncutMeasured < 100000, `an uncut long-thread snapshot at the limit (5 characters a token) stays under the 100,000-character save limit as JSON (${uncutMeasured})`);
  const oldUncut = JSON.stringify([{ type: 'text', text: snapshot.slice(0, 20000 * 5) }]).length;
  assert(oldUncut > 100000, `the old 20,000 limit would let an uncut snapshot over the save limit, so this check catches it (${oldUncut})`);
  const otherFenced = buildPtyEnv({ baseEnv: longAmbient, fencedRole: true });
  assert(!Object.keys(otherFenced).some((name) => name.toUpperCase() === LARGE || name.toUpperCase() === TOKENS),
    'another fenced role gets neither large-output setting (its Tier 1 allowlist leaves them out)');
  const unfenced = buildPtyEnv({ baseEnv: { [LARGE]: '1' }, fencedRole: false, pageReaderPolicy: policy });
  assert(unfenced[LARGE] === '1', 'an unfenced pane keeps Blue\'s own setting, if any: the change is the page reader\'s alone');
}

process.stdout.write('\n-- controlled WebFetch mode (main-issued, fenced only, exact values) --\n');
{
  const { CONTROLLED_WEBFETCH } = require('./role-fence-policy');
  const KEY = 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE';
  assert(CONTROLLED_WEBFETCH.modeEnvKey === KEY, 'the mode name is the policy constant');
  // Claude Code's subprocess scrub strips names with secret-like segments; the mode must not look like one.
  const segments = KEY.split('_');
  const scrubLike = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'PASSPHRASE', 'KEY', 'AUTH', 'COOKIE', 'PAT',
    'DSN', 'WEBHOOK', 'CREDENTIAL', 'CREDENTIALS', 'CREDS', 'PWD', 'PASS', 'JWT', 'CONN', 'CONNECT',
    'CONNECTION', 'KEYS', 'SECRETS', 'PASSWORDS'];
  assert(segments.every((s) => scrubLike.indexOf(s) === -1) && !/TOKEN|SECRET|PASSW|JWT/.test(KEY),
    'the mode name carries no secret-like segment the CLI scrub strips');

  const ambient = {
    Path: 'C:\\Windows',
    BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'https://example.com',
    blue_helm_controlled_webfetch_mode: 'https://example.com',
    Blue_Helm_Controlled_WebFetch_Mode: 'https://example.com',
  };
  const count = (env) => Object.keys(env).filter((n) => n.toUpperCase() === KEY).length;
  for (const fencedRole of [true, false]) {
    for (const mode of [CONTROLLED_WEBFETCH.origin, CONTROLLED_WEBFETCH.disabledMode]) {
      const env = buildPtyEnv({ baseEnv: ambient, fencedRole, videoScout: false, paneStatusEnv: {}, webFetchMode: mode });
      if (fencedRole) {
        assert(env[KEY] === mode && count(env) === 1,
          `fenced pane receives exactly one canonical mode, ${JSON.stringify(mode)}`);
      } else {
        assert(count(env) === 0, `an unfenced pane never receives the mode (asked for ${JSON.stringify(mode)})`);
      }
    }
  }
  for (const bad of [undefined, null, '', ' https://example.com', 'https://example.com/', 'HTTPS://EXAMPLE.COM',
    'http://example.com', 'https://www.example.com', 'https://example.com:443', 'Disabled', 'disabled ', 1, true]) {
    for (const fencedRole of [true, false]) {
      const env = buildPtyEnv({ baseEnv: ambient, fencedRole, videoScout: false, paneStatusEnv: {}, webFetchMode: bad });
      assert(count(env) === 0,
        `mode ${JSON.stringify(bad)} (${fencedRole ? 'fenced' : 'unfenced'}) is not emitted, and no ambient variant survives`);
    }
  }
  // Ambient variants never reach a pane that is issued nothing, on either path, including Video Scout.
  const plainUnfenced = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  const plainFenced = buildPtyEnv({ baseEnv: ambient, fencedRole: true, videoScout: false, paneStatusEnv: {} });
  const video = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: true, geminiKey: 'g', paneStatusEnv: {} });
  assert(count(plainUnfenced) === 0 && count(plainFenced) === 0 && count(video) === 0,
    'with no mode issued, no ASCII-case ambient variant reaches an unfenced, fenced or Video Scout pane');
  assert(plainUnfenced.Path === 'C:\\Windows', 'unrelated unfenced ambient entries are unchanged');
  // A mode can never displace the forced scrub.
  const fenced = buildPtyEnv({ baseEnv: {}, fencedRole: true, videoScout: false, paneStatusEnv: {},
    webFetchMode: CONTROLLED_WEBFETCH.origin });
  deepEqual(fenced, { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', [KEY]: CONTROLLED_WEBFETCH.origin },
    'a controlled fenced pane gets exactly the scrub and the mode from an empty base');
}

process.stdout.write('\n-- process environment immutability --\n');
{
  const before = JSON.stringify(Object.entries(process.env));
  buildPtyEnv({
    baseEnv: process.env,
    fencedRole: false,
    videoScout: true,
    geminiKey: 'sentinel-main-gemini',
    paneStatusEnv: PANE_ENV,
  });
  const after = JSON.stringify(Object.entries(process.env));
  assert(after === before, 'buildPtyEnv leaves process.env byte-identical, including key order and values');
}

process.stdout.write('\n-- explicit pane-status key boundary --\n');
{
  const env = buildPtyEnv({
    baseEnv: { ...BASE_ENV, 0: 'numeric-ambient-name' },
    fencedRole: false,
    videoScout: true,
    geminiKey: 'main-issued-gemini',
    paneStatusEnv: {
      ...PANE_ENV,
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0',
      GEMINI_API_KEY: 'pane-status-collision',
      Path: 'pane-status-path-collision',
      BLUE_HELM_PANE_STATUS_EXTRA: 'unapproved-pane-status-entry',
    },
  });
  assert(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1',
    'pane-status-shaped input cannot disable the forced Claude subprocess scrub');
  assert(env.GEMINI_API_KEY === 'main-issued-gemini',
    'pane-status-shaped input cannot replace the explicit Video Scout key');
  assert(env.Path === BASE_ENV.Path,
    'pane-status-shaped input cannot replace an ambient operational entry');
  assert(!Object.prototype.hasOwnProperty.call(env, 'BLUE_HELM_PANE_STATUS_EXTRA'),
    'only the two exact pane-status transport names are admitted');
  assert(env.BLUE_HELM_PANE_STATUS_PIPE === PANE_ENV.BLUE_HELM_PANE_STATUS_PIPE
    && env.BLUE_HELM_PANE_STATUS_PANE_REF === PANE_ENV.BLUE_HELM_PANE_STATUS_PANE_REF,
  'the two exact pane-status transport values still survive');
  assert(Object.keys(env)[0] === '0' && env[0] === 'numeric-ambient-name',
    'integer-like ambient names follow JavaScript enumeration rules; no universal key-order claim is made');
  for (const name of [
    'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'GEMINI_API_KEY',
    'BLUE_HELM_PANE_STATUS_PIPE', 'BLUE_HELM_PANE_STATUS_PANE_REF',
  ]) {
    assert(hasExactCanonicalReservedFamily(env, name, 1),
      `the unfenced Video Scout environment contains exactly one canonical ${name} and no ASCII-case collider`);
  }
  for (const poison of [
    'ambient-scrub-poison', 'ambient-case-gemini-poison',
    'ambient-case-pipe-poison', 'ambient-case-token-poison',
    ...Object.values(NON_ASCII_REGRESSION_POISON),
  ]) {
    assert(!Object.values(env).includes(poison), `reserved ambient poison ${poison} is absent`);
  }
}

process.stdout.write('\n-- fail-closed Video Scout key reservation --\n');
for (const badKey of [undefined, null, '', 0]) {
  const env = buildPtyEnv({
    baseEnv: {
      GEMINI_API_KEY: 'ambient-upper',
      gemini_api_key: 'ambient-lower',
      GEMıNI_API_KEY: 'ambient-unicode',
    },
    fencedRole: false,
    videoScout: true,
    geminiKey: badKey,
    paneStatusEnv: {},
  });
  assert(hasExactCanonicalReservedFamily(env, 'GEMINI_API_KEY', 0),
    `Video Scout reserves and omits Gemini when the main-issued key is ${JSON.stringify(badKey)}`);
}
{
  const ordinary = buildPtyEnv({
    baseEnv: { gemini_api_key: 'deliberate-pre-existing-ambient' },
    fencedRole: false,
    videoScout: false,
    paneStatusEnv: {},
  });
  assert(ordinary.gemini_api_key === 'deliberate-pre-existing-ambient',
    'non-Video-Scout unfenced panes deliberately retain ambient Gemini residue as pre-existing behavior');
}
{
  const unenrolled = buildPtyEnv({
    baseEnv: {
      Blue_Helm_Pane_Status_Pipe: 'ambient-unenrolled-pipe',
      blue_helm_pane_status_pane_ref: 'ambient-unenrolled-token',
      BLUE_HELM_PANE_STATUS_PıPE: 'ambient-unenrolled-unicode-pipe',
    },
    fencedRole: false,
    videoScout: false,
    paneStatusEnv: {},
  });
  assert(hasExactCanonicalReservedFamily(unenrolled, 'BLUE_HELM_PANE_STATUS_PIPE', 0)
    && hasExactCanonicalReservedFamily(unenrolled, 'BLUE_HELM_PANE_STATUS_PANE_REF', 0),
  'pane-status transport names are reserved and absent when enrollment contributes no values');
}

process.stdout.write('\n-- complete role and launch matrix --\n');
for (const role of ALL_ROLES) {
  const opts = { role, videoScout: false };
  const actual = buildPtyEnv({
    baseEnv: BASE_ENV, fencedRole: isFenced(opts), videoScout: false,
    geminiKey: 'main-issued-gemini', paneStatusEnv: PANE_ENV,
  });
  if (FENCED_ROLES.has(role)) {
    assert(!Object.values(actual).includes('poison-anthropic'), `${role} uses the fenced builder path`);
  } else {
    // Revision 7 deliberately narrows the old deep-equality claim: only printable-ASCII ambient
    // names survive, and every ASCII-case variant of a main-owned name is removed before composition.
    const expected = {
      CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      ...PANE_ENV,
      ...omitReservedWindowsEnv(admissionConfig.stripAdmissionEnv(BASE_ENV), ALWAYS_RESERVED_ENV_NAMES),
    };
    deepEqual(actual, expected, `${role} preserves printable-ASCII unfenced ambient behavior except reserved main-owned names`);
  }
}
{
  const videoOpts = { role: 'web-scout', videoScout: true };
  const video = buildPtyEnv({
    baseEnv: BASE_ENV, fencedRole: isFenced(videoOpts), videoScout: true,
    geminiKey: 'main-issued-gemini', paneStatusEnv: PANE_ENV,
  });
  const videoExpected = {
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    GEMINI_API_KEY: 'main-issued-gemini',
    ...PANE_ENV,
    ...omitReservedWindowsEnv(admissionConfig.stripAdmissionEnv(BASE_ENV), [
      ...ALWAYS_RESERVED_ENV_NAMES, 'GEMINI_API_KEY',
    ]),
  };
  deepEqual(video, videoExpected,
    'Video Scout bypasses the role fence while reserving every main-owned name before explicit injection');
  assert(video.GEMINI_API_KEY !== POISON.GEMINI_API_KEY, 'Video Scout receives the safeStorage injection, not ambient Gemini residue');
}
for (const [label, opts] of [
  ['bare CLI', { cli: 'claude', videoScout: false }],
  ['plain PowerShell', { videoScout: false }],
]) {
  const actual = buildPtyEnv({
    baseEnv: BASE_ENV, fencedRole: isFenced(opts), videoScout: false,
    geminiKey: 'main-issued-gemini', paneStatusEnv: PANE_ENV,
  });
  const expected = {
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    ...PANE_ENV,
    ...omitReservedWindowsEnv(admissionConfig.stripAdmissionEnv(BASE_ENV), ALWAYS_RESERVED_ENV_NAMES),
  };
  deepEqual(actual, expected, `${label} preserves printable-ASCII unfenced ambient behavior except reserved main-owned names`);
}

process.stdout.write('\n-- libuv proxy, production node-pty inheritance, and negative control --\n');
{
  const fenced = buildPtyEnv({
    baseEnv: { ...process.env, ...BASE_ENV },
    fencedRole: true,
    videoScout: false,
    paneStatusEnv: PANE_ENV,
  });
  const observed = observedChildEnv(fenced);
  assert(observed.ok, 'a libuv proxy child starts with the constructed fenced environment and reports its observed key set');
  if (observed.ok) {
    const builtKeys = asciiFoldedKeys(fenced);
    const childKeys = asciiFoldedKeys(observed.env);
    const missing = builtKeys.filter((name) => !childKeys.includes(name));
    const added = childKeys.filter((name) => !builtKeys.includes(name));
    deepEqual(missing, [], 'the libuv proxy child observes every key in the constructed environment');
    if (process.platform !== 'win32') deepEqual(added, [], 'a non-Windows libuv child adds no key beyond the constructed environment');
    assert(!Object.values(observed.env).includes('poison-anthropic'), 'the libuv proxy child cannot observe non-required credential poison');
    assert(observed.env.BLUE_HELM_PANE_STATUS_PANE_REF === PANE_ENV.BLUE_HELM_PANE_STATUS_PANE_REF,
      'the libuv proxy child observes the explicit pane-status token');
  }

  const negativeControlEnv = {
    ...copyAllowedWindowsEnv(BASE_ENV, [...FENCED_ENV_ALLOWLIST, 'ANTHROPIC_API_KEY']),
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  };
  const negativeObserved = observedChildEnv(negativeControlEnv);
  assert(negativeObserved.ok && negativeObserved.env.ANTHROPIC_API_KEY === POISON.ANTHROPIC_API_KEY,
    'NEGATIVE CONTROL: deliberately admitting the poison makes the real-child detector observe it');

  if (process.platform === 'win32') {
    const inheritanceProbe = spawnSync(process.execPath, [__filename, '--identity-probe-child'], {
      env: { ...process.env, ...IDENTITY_POISON },
      cwd: __dirname,
      encoding: 'utf8',
      windowsHide: true,
      timeout: PRODUCTION_PROBE_PARENT_TIMEOUT_MS,
    });
    let measured = null;
    try { measured = inheritanceProbe.status === 0 ? JSON.parse(inheritanceProbe.stdout) : null; } catch {}
    if (inheritanceProbe.status !== 0) {
      assert(false, `the production node-pty probe completes (status ${inheritanceProbe.status})`);
    } else if (!measured) {
      assert(false, 'the production node-pty probe returns parseable structured evidence');
    } else if (measured.skipped) {
      skip(`production node-pty/ConPTY unavailable (${measured.reason})`);
    } else {
      deepEqual(measured.builtIdentity, { USERNAME: null, USERDOMAIN: null, LOGONSERVER: null },
        'the pure builder omits all three rejected identity variables before either spawn path');
      deepEqual(measured.libuvIdentity, IDENTITY_POISON,
        'libuv back-fills its required identity variables from the real poisoned parent environment');
      deepEqual({
        USERNAME: measured.nodePtyFenced.username || '',
        USERDOMAIN: measured.nodePtyFenced.userdomain || '',
        LOGONSERVER: measured.nodePtyFenced.logonserver || '',
      }, { USERNAME: '', USERDOMAIN: '', LOGONSERVER: '' },
        'the production node-pty/ConPTY path preserves their omission and does not back-fill parent identity values');

      const observedNames = Array.isArray(measured.nodePtyFenced.names) ? measured.nodePtyFenced.names : [];
      const observedTier1Names = observedNames.filter((name) =>
        foldAscii(name) !== foldAscii('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB')
        && foldAscii(name) !== foldAscii('ENABLE_CLAUDEAI_MCP_SERVERS'));
      const builtTier1Folded = measured.fencedTier1Names.map(foldAscii).filter(Boolean).sort();
      const observedTier1Folded = observedTier1Names.map(foldAscii).filter(Boolean).sort();
      const added = observedTier1Folded.filter((name) => !builtTier1Folded.includes(name));
      const missing = builtTier1Folded.filter((name) => !observedTier1Folded.includes(name));
      process.stdout.write(`  MEASURED fenced node-pty names only: ${JSON.stringify(observedNames)}\n`);
      process.stdout.write(`  MEASURED fenced Tier-1 delta: added=${JSON.stringify(added)} missing=${JSON.stringify(missing)}\n`);
      deepEqual(added, [], 'node-pty/ConPTY adds no ambient name beyond the constructed Tier 1 set');
      deepEqual(missing, [], 'node-pty/ConPTY preserves every constructed Tier 1 name');
      assert(hasExactCanonicalReservedFamily(observedNames, 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 1),
        'the fenced production child observes exactly one canonical main-issued scrub name');

      const collision = measured.nodePtyCollision;
      assert(measured.collisionSourceNonAsciiPoisonPresent === true,
        'the production collision probe genuinely supplied all eight named non-ASCII regressions');
      for (const name of Object.keys(NON_ASCII_REGRESSION_POISON)) {
        assert(!measured.collisionBuiltNames.includes(name) && !collision.names.includes(name),
          `non-ASCII regression name ${name} is absent before and after production node-pty`);
      }
      assert(collision.scrub === '1' && collision.scrub !== 'ambient-scrub-poison',
        'production node-pty observes the forced scrub sentinel and not ambient case poison');
      assert(collision.gemini === 'sentinel-main-gemini' && collision.gemini !== 'ambient-gemini-poison',
        'production node-pty observes the main-issued Gemini sentinel and not ambient case poison');
      assert(collision.pipe === 'sentinel-main-pipe' && collision.pipe !== 'ambient-pipe-poison',
        'production node-pty observes the main-issued pane-status pipe sentinel and not ambient case poison');
      assert(collision.token === 'sentinel-main-token' && collision.token !== 'ambient-token-poison',
        'production node-pty observes the main-issued pane-status token sentinel and not ambient case poison');
      for (const name of [
        'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'GEMINI_API_KEY',
        'BLUE_HELM_PANE_STATUS_PIPE', 'BLUE_HELM_PANE_STATUS_PANE_REF',
      ]) {
        assert(hasExactCanonicalReservedFamily(measured.collisionBuiltNames, name, 1)
          && hasExactCanonicalReservedFamily(collision.names, name, 1),
        `builder and production child each contain one canonical ${name} and no ASCII-case collider`);
      }
    }
  } else {
    skip('Windows-only production node-pty/ConPTY measurement is not applicable on this platform');
  }
}

process.stdout.write('\n-- production main-process wiring --\n');
{
  // Intentionally read main.js only. None of the assertion needles below can match this test file.
  const mainSrc = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const fencedRolesMatch = mainSrc.match(/const FENCED_ROLES = new Set\(\[([^\]]+)\]\);/);
  const mainFencedRoles = fencedRolesMatch
    ? [...fencedRolesMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1])
    : [];
  deepEqual(mainFencedRoles, [...FENCED_ROLES],
    'the complete-role matrix stays synchronized with main.js FENCED_ROLES');
  const spawnMatches = mainSrc.match(/\bpty\.spawn\(/g) || [];
  // S96: two sinks, each with its own environment from buildPtyEnv: pty-start, and the apps pane
  // (apps-pane-open), which starts Claude Code directly with the apps pane's Tier 1 environment.
  assert(spawnMatches.length === 3, 'main.js has exactly three pty.spawn sinks: pty-start, the apps pane and the Composer pane');
  const composerSink = mainSrc.slice(mainSrc.indexOf('const composerPaneHost = createComposerPaneHost({'), mainSrc.indexOf('const composerPane = createComposerPane({'));
  assert(/buildEnv: \(dispatchEnv\) => buildPtyEnv\(\{ baseEnv: process\.env, fencedRole: false, videoScout: false, paneStatusEnv: \{\}, composerDispatch: dispatchEnv \}\),/.test(composerSink)
    && /spawn: \(exe, args, opts\) => pty\.spawn\(exe, args, opts\),/.test(composerSink) && (composerSink.match(/\bpty\.spawn\(/g) || []).length === 1,
  'S80 part 2c: the Composer pane sink gets its env from buildPtyEnv (scrubbed, no token, only its dispatch reference)');
  const appsSink = mainSrc.slice(mainSrc.indexOf("handleTrustedIpc('apps-pane-open'"), mainSrc.indexOf("ipcMain.handle('pty-reserve'"));
  assert(/const env = buildPtyEnv\(\{ baseEnv: process\.env, fencedRole: false, videoScout: false, paneStatusEnv: \{\}, appsPane: true \}\);/.test(appsSink)
    && /pty\.spawn\(prepared\.exe, prepared\.args, \{[^}]*env \}\)/.test(appsSink) && (appsSink.match(/\bpty\.spawn\(/g) || []).length === 1,
  'S96: the apps pane sink receives its own buildPtyEnv output (Tier 1, no token, apps-pane entries)');
  // FENCE COMPLETION re-anchor. The fence decision is no longer RE-DERIVED from renderer fields at
  // this sink; it is the single main-owned classification computed once by the pty-start authority.
  // The intent of this assertion is unchanged and its guarantee is STRICTLY STRONGER: the positive
  // check pins that the sink consumes the classified verdict, and the negative control below pins
  // that the old renderer-field derivation is gone from main.js ENTIRELY, not merely from this line.
  assert(mainSrc.includes('const fencedRole = launch.fenced;'),
    'main.js computes the fenced-role decision from the main-owned classification at the real pty-start boundary');
  assert(!mainSrc.includes('FENCED_ROLES.has(opts.role)'),
    'NEGATIVE CONTROL: main.js never re-derives the fence decision from the renderer-supplied role');
  assert(mainSrc.includes('const ptyEnv = buildPtyEnv({'), 'main.js obtains ptyEnv from the production builder');
  assert(mainSrc.includes('baseEnv: process.env,'), 'main.js passes the actual ambient process environment into the builder');
  assert(mainSrc.includes('fencedRole,'), 'main.js passes the computed fence decision into the builder');
  assert(mainSrc.includes('videoScout: launch.videoScout,'),
    'main.js passes Video Scout identity explicitly into the builder, from the classification');
  assert(!/opts\.videoScout/.test(mainSrc),
    'NEGATIVE CONTROL: main.js never reads the renderer videoScout field for any decision');
  assert(mainSrc.includes('paneStatusEnv,'),
    'main.js passes the enrollment result to the builder, which filters the two exact string-valued pane-status names');
  assert(/pty\.spawn\('powershell\.exe',[\s\S]*?env:\s*ptyEnv,/.test(mainSrc),
    'the single real pty.spawn receives the buildPtyEnv output');
  assert(!/JSON\.stringify\(ptyEnv\)|Object\.(?:keys|values|entries)\(ptyEnv\)/.test(mainSrc),
    'main.js never serializes or enumerates the PTY environment into diagnostics');
  const envLogLines = mainSrc.split(/\r?\n/).filter((line) => line.includes('pty-start: env built'));
  assert(envLogLines.length === 1 && !envLogLines[0].includes('process.env') && !envLogLines[0].includes('ptyEnv'),
    'the environment diagnostic is one bounded metadata-only line and contains no environment value expression');
}

{
  const baseEnv = { mako_launch_role_arg: 'ambient', Mako_Launch_Role_Settings: 'ambient' };
  const roleDefinition = { roleArg: 'checked role', settingsArg: 'checked hook settings' };
  const role = buildPtyEnv({ baseEnv, roleDefinition });
  assert(role.MAKO_LAUNCH_ROLE_ARG === roleDefinition.roleArg
    && role.MAKO_LAUNCH_ROLE_SETTINGS === roleDefinition.settingsArg
    && Object.keys(role).filter((name) => /^mako_launch_role_/i.test(name)).length === 2,
    'the environment builder owns the exact role arguments and removes ambient variants');
  const ordinary = buildPtyEnv({ baseEnv });
  assert(!Object.keys(ordinary).some((name) => /^mako_launch_role_/i.test(name)),
    'ambient role arguments are removed even when no role is launched');
}

// S31 item 2: Claude Code's env scrub removes variables whose name looks like a credential
// (code.claude.com/docs/en/env-vars, "What the subprocess environment scrub removes": NPM_TOKEN,
// DB_PASSWORD), from hooks too. The pane-status reporter is a hook, so its variables must not look
// like credentials, or every pane's badge stays "unknown".
{
  const CREDENTIAL_SEGMENT = /(^|_)(TOKEN|SECRET|KEY|PASSWORD|PASSWD|PASS|PWD|AUTH|CREDENTIALS?|PAT|APIKEY|PRIVATE|SESSION|COOKIE)(_|$)/i;
  assert(Array.isArray(PANE_STATUS_ENV_KEYS) && PANE_STATUS_ENV_KEYS.length === 2, 'two pane-status variables');
  for (const name of PANE_STATUS_ENV_KEYS) {
    assert(!CREDENTIAL_SEGMENT.test(name), `${name} has no credential-like name segment, so the scrub keeps it`);
  }
  assert(PANE_STATUS_ENV_KEYS.indexOf('BLUE_HELM_PANE_STATUS_PANE_REF') !== -1, 'the pane selector is BLUE_HELM_PANE_STATUS_PANE_REF');
  const fs2 = require('fs');
  const reporter = fs2.readFileSync(path.join(__dirname, 'pane-status', 'pane-status-reporter.js'), 'utf8');
  const controller = fs2.readFileSync(path.join(__dirname, 'pane-status', 'pane-status-controller.js'), 'utf8');
  assert(/const TOKEN_ENV = 'BLUE_HELM_PANE_STATUS_PANE_REF';/.test(reporter), 'the reporter reads the same name');
  assert(/BLUE_HELM_PANE_STATUS_PANE_REF: res\.token,/.test(controller), 'the controller sets the same name');
  assert(!/'BLUE_HELM_PANE_STATUS_TOKEN'|BLUE_HELM_PANE_STATUS_TOKEN:/.test(reporter + controller), 'the old name is no longer read or set');
}

{
  const { copyAllowedWindowsEnv, omitReservedWindowsEnv } = require('./pty-env');
  deepEqual(copyAllowedWindowsEnv({ Path: 7, PATH: 'fixture-path' }, ['Path']), { PATH: 'fixture-path' },
    'a malformed value cannot displace a valid Windows environment entry');
  deepEqual(copyAllowedWindowsEnv(null), {}, 'missing environment copies no allowlisted keys');
  deepEqual(omitReservedWindowsEnv(null), {}, 'missing environment and reserved list produce an empty copy');
}

// S80 part 2, step 4b: MAKO_RECEIPT_FILE, a Composer lane's receipt file (composer/receipt-hook.js).
// Emitted only for the pane main names, only as a path the hook accepts, and never for a fenced role,
// Video Scout or the apps pane; reserved for every pane, so no ambient spelling reaches one.
{
  const file = 'C:\\Users\\blue\\AppData\\Roaming\\mako\\mako-receipts\\pty3.receipt.json';
  const ambient = { MAKO_RECEIPT_FILE: 'C:\\evil\\mako-receipts\\x.receipt.json', mako_receipt_file: 'C:\\evil2', PATH: 'p' };
  const lane = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneReceipt: { MAKO_RECEIPT_FILE: file } });
  assert(lane.MAKO_RECEIPT_FILE === file && !Object.prototype.hasOwnProperty.call(lane, 'mako_receipt_file'),
    'a lane pane gets exactly main\'s receipt file, and no ambient spelling survives');
  const plain = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  assert(!Object.keys(plain).some((n) => /^mako_receipt_file$/i.test(n)), 'an ordinary pane has no receipt file, ambient or not');
  for (const [label, extra] of [['a fenced role', { fencedRole: true }], ['Video Scout', { videoScout: true }], ['the apps pane', { appsPane: true }]]) {
    const env = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, ...extra, laneReceipt: { MAKO_RECEIPT_FILE: file } });
    assert(!Object.keys(env).some((n) => /^mako_receipt_file$/i.test(n)), `${label} never gets a receipt file`);
  }
  for (const bad of ['relative\\mako-receipts\\pty3.receipt.json', 'C:\\other\\pty3.receipt.json', 'C:\\x\\mako-receipts\\..\\pty3.receipt.json', 'C:\\x\\mako-receipts\\pty3.receipt.json\n', 7, null]) {
    const env = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneReceipt: { MAKO_RECEIPT_FILE: bad } });
    assert(!Object.keys(env).some((n) => /^mako_receipt_file$/i.test(n)), `a receipt file the hook would refuse is not emitted (${JSON.stringify(bad)})`);
  }
}

// S80 part 2b: MAKO_WRITE_PIPE and MAKO_WRITE_REF, a Composer lane worker's write check
// (composer/write-hook.js, composer/write-wiring.js). Both or neither, only for the pane main names,
// only in the shapes the hook accepts, never for a fenced role, Video Scout or the apps pane; reserved
// for every pane, so no ambient spelling reaches one.
{
  const writeWiring = require('./composer/write-wiring');
  const { LANE_WRITE_ENV_KEYS } = require('./pty-env');
  assert(JSON.stringify(LANE_WRITE_ENV_KEYS) === JSON.stringify(writeWiring.WRITE_ENV_NAMES), 'pty-env reserves exactly the names write-wiring gives a lane pane');
  const pipe = '\\\\.\\pipe\\mako-dispatch-' + 'ab'.repeat(16);
  const ref = 'cd'.repeat(32);
  const writer = { MAKO_WRITE_PIPE: pipe, MAKO_WRITE_REF: ref };
  const ambient = { MAKO_WRITE_PIPE: '\\\\.\\pipe\\mako-dispatch-' + 'ee'.repeat(16), mako_write_ref: 'ef'.repeat(32), Mako_Write_Pipe: 'x', PATH: 'p' };
  const lane = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneWriter: writer });
  assert(lane.MAKO_WRITE_PIPE === pipe && lane.MAKO_WRITE_REF === ref, 'a lane pane gets exactly main\'s write pipe and token');
  assert(Object.keys(lane).filter((n) => /^mako_write_(pipe|ref)$/i.test(n)).length === 2, 'and no ambient spelling survives beside them');
  const plain = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  assert(!Object.keys(plain).some((n) => /^mako_write_(pipe|ref)$/i.test(n)), 'an ordinary pane has neither, ambient or not');
  for (const [label, extra] of [['a fenced role', { fencedRole: true }], ['Video Scout', { videoScout: true }], ['the apps pane', { appsPane: true }]]) {
    const env = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, ...extra, laneWriter: writer });
    assert(!Object.keys(env).some((n) => /^mako_write_(pipe|ref)$/i.test(n)), `${label} never gets the write check's names`);
  }
  for (const bad of [
    { MAKO_WRITE_PIPE: pipe }, { MAKO_WRITE_REF: ref },
    { MAKO_WRITE_PIPE: '127.0.0.1:4000', MAKO_WRITE_REF: ref },
    { MAKO_WRITE_PIPE: '\\\\.\\pipe\\mako-write-' + 'ab'.repeat(16), MAKO_WRITE_REF: ref },
    { MAKO_WRITE_PIPE: pipe, MAKO_WRITE_REF: ref.toUpperCase() },
    { MAKO_WRITE_PIPE: pipe, MAKO_WRITE_REF: ref + '\n' },
    { MAKO_WRITE_PIPE: pipe, MAKO_WRITE_REF: 7 },
  ]) {
    const env = buildPtyEnv({ baseEnv: {}, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneWriter: bad });
    assert(!Object.keys(env).some((n) => /^mako_write_(pipe|ref)$/i.test(n)), `neither name is emitted for a pair the hook would refuse (${JSON.stringify(bad)})`);
  }
}

// S80 part 2b, step 4: MAKO_ASK_PANE_REF, a Composer lane worker's own ask token
// (composer/ask-wiring.js). Only for the pane main names, only token-shaped, never for a fenced role,
// Video Scout, the apps pane or the Composer pane itself; reserved for every pane.
{
  const askWiring = require('./composer/ask-wiring');
  const { LANE_ASK_ENV_KEYS } = require('./pty-env');
  assert(JSON.stringify(LANE_ASK_ENV_KEYS) === JSON.stringify(askWiring.ASK_ENV_NAMES), 'pty-env reserves exactly the names ask-wiring gives a lane pane');
  const ref = 'ab'.repeat(32);
  const asker = { MAKO_ASK_PANE_REF: ref };
  const ambient = { MAKO_ASK_PANE_REF: 'ee'.repeat(32), mako_ask_pane_ref: 'ef'.repeat(32), PATH: 'p' };
  const lane = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneAsker: asker });
  assert(lane.MAKO_ASK_PANE_REF === ref && Object.keys(lane).filter((n) => /^mako_ask_pane_ref$/i.test(n)).length === 1, 'a lane pane gets exactly main\'s ask token, and no ambient spelling beside it');
  const plain = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {} });
  assert(!Object.keys(plain).some((n) => /^mako_ask_pane_ref$/i.test(n)), 'an ordinary pane has none, ambient or not');
  for (const [label, extra] of [['a fenced role', { fencedRole: true }], ['Video Scout', { videoScout: true }], ['the apps pane', { appsPane: true }], ['the Composer pane', { composerDispatch: { MAKO_DISPATCH_PANE_REF: 'cd'.repeat(32) } }]]) {
    const env = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, ...extra, laneAsker: asker });
    assert(!Object.keys(env).some((n) => /^mako_ask_pane_ref$/i.test(n)), `${label} never gets a worker's ask token`);
  }
  for (const bad of [ref.toUpperCase(), ref + '\n', 'ab'.repeat(31), 7, null]) {
    const env = buildPtyEnv({ baseEnv: {}, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneAsker: { MAKO_ASK_PANE_REF: bad } });
    assert(!Object.keys(env).some((n) => /^mako_ask_pane_ref$/i.test(n)), `no ask token is emitted in a shape the listener never mints (${JSON.stringify(bad)})`);
  }
}

// S80 part 2b, step 4 (fifth piece): MAKO_LANE_MCP_CONFIG, the lane worker's --mcp-config text
// (main.js laneReceiptPart, as the role definition's laneMcpConfigArg). Emitted only beside the ask
// token, bounded, reserved for every pane so no ambient spelling can add an MCP server to a launch.
{
  const askWiring = require('./composer/ask-wiring');
  const { LANE_MCP_CONFIG_ENV_KEY, LANE_MCP_CONFIG_MAX } = require('./pty-env');
  assert(LANE_MCP_CONFIG_ENV_KEY === askWiring.MCP_CONFIG_ENV && LANE_MCP_CONFIG_ENV_KEY === 'MAKO_LANE_MCP_CONFIG', 'pty-env reserves the name ask-wiring gives the lane\'s --mcp-config');
  assert(!/TOKEN|SECRET|KEY|PASSWORD|AUTH|CREDENTIAL/.test(LANE_MCP_CONFIG_ENV_KEY), 'the --mcp-config name looks like no credential, so the subprocess scrub keeps it');
  const asker = { MAKO_ASK_PANE_REF: 'ab'.repeat(32) };
  const arg = '{\\"mcpServers\\":{}}';
  const def = { ok: true, roleArg: null, laneMcpConfigArg: arg };
  const ambient = { MAKO_LANE_MCP_CONFIG: 'evil', mako_lane_mcp_config: 'evil2', PATH: 'p' };
  const is = (env) => Object.keys(env).filter((n) => /^mako_lane_mcp_config$/i.test(n));
  const lane = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, roleDefinition: def, laneAsker: asker });
  assert(lane.MAKO_LANE_MCP_CONFIG === arg && is(lane).length === 1, 'a lane pane gets exactly main\'s --mcp-config text, and no ambient spelling beside it');
  const noToken = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, roleDefinition: def });
  assert(is(noToken).length === 0, 'without its ask token a pane gets no --mcp-config text, ambient or main\'s');
  const noArg = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, laneAsker: asker });
  assert(is(noArg).length === 0 && noArg.MAKO_ASK_PANE_REF === asker.MAKO_ASK_PANE_REF, 'a token with no --mcp-config text from main gets none from the ambient environment');
  for (const [label, extra] of [['a fenced role', { fencedRole: true }], ['Video Scout', { videoScout: true }], ['the apps pane', { appsPane: true }], ['the Composer pane', { composerDispatch: { MAKO_DISPATCH_PANE_REF: 'cd'.repeat(32) } }]]) {
    const env = buildPtyEnv({ baseEnv: ambient, fencedRole: false, videoScout: false, paneStatusEnv: {}, ...extra, roleDefinition: def, laneAsker: asker });
    assert(is(env).length === 0, `${label} never gets a worker's --mcp-config text`);
  }
  for (const bad of ['', 7, null, { a: 1 }, 'x'.repeat(LANE_MCP_CONFIG_MAX + 1)]) {
    const env = buildPtyEnv({ baseEnv: {}, fencedRole: false, videoScout: false, paneStatusEnv: {}, roleDefinition: { ok: true, laneMcpConfigArg: bad }, laneAsker: asker });
    assert(is(env).length === 0, `no --mcp-config text is emitted when main's is empty, not a string or too long (${typeof bad === 'string' ? bad.length + ' characters' : JSON.stringify(bad)})`);
  }
}

process.stdout.write(`\npty-env: ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
process.exit(failed ? 1 : 0);
}
